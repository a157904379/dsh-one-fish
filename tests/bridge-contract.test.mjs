import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { createBridgeService, createBuiltinRuntime, resolveBridgeRoots, apply, name } from '../channels/bridge/index.js';
import { captureInbound, freezeQueuedInput, bridgeMessageSource, transportSource, createIdentityRegistry } from '../channels/bridge/identity.js';
import { OneBotGateway } from '../channels/bridge/onebot.js';
const project = fileURLToPath(new URL('../', import.meta.url));
// Real Host SDKs resolve only from this project's installed dependency tree.
const own = createRequire(import.meta.url);
const dependencyRoot = realpathSync(new URL('../node_modules/', import.meta.url)) + sep;
const inOwnTree = file => { assert.ok(realpathSync(file).startsWith(dependencyRoot), `SDK_OUTSIDE_PROJECT: ${file}`); return file; };
const { Context } = await import(pathToFileURL(inOwnTree(own.resolve('@deepseek-ai/cordis'))).href);
for (const sdk of ['@deepseek-ai/dsh-credentials','@deepseek-ai/dsh-llm']) inOwnTree(own.resolve(sdk));
async function fixture(t, custom = {}) {
  const dir = await mkdtemp(join(project, 'channels/bridge/.fixture-'));
  const records = new Map(); const calls = { reads: 0, writes: 0, factories: 0, starts: 0, stops: 0 };
  const credentials = {
    async readRecord(key) { calls.reads++; return records.get(key); },
    async modifyRecord(key, mutate) { calls.writes++; const next = await mutate(records.get(key)); if (next !== undefined) records.set(key, next); },
  };
  const ctx = { credentials, get: key => key === 'credentials' ? credentials : undefined, logger: () => Object.fromEntries(['info','warn','error','debug'].map(k => [k, () => {}])) };
  const defaultRuntimeFactory = async options => {
    calls.factories++; let state = 'offline';
    return { status: () => ({ state, configured: true, hasAccount: true, hasSession: false, accountId: 'FIXTURE-ACCOUNT', sessionId: 'FIXTURE-SESSION', token: 'FIXTURE-SECRET' }), async start() { calls.starts++; state = 'connected'; return true; }, async dispose() { calls.stops++; state = 'offline'; }, ...custom.runtime };
  };
  const deps = { runtimeFactory: defaultRuntimeFactory, credentialKey: (scope, id) => `${scope}/${id}`, renderQr: async () => 'data:image/png;base64,UVJfRklYVFVSRS==', ...custom.dependencies };
  const service = createBridgeService(ctx, { home: dir }, deps); t.after(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  return { dir, records, calls, ctx, service };
}
const add = async (service, platform, extra = {}) => { const result = await service.action('add', { platform, ...extra }); assert.equal(result.ok, true, JSON.stringify(result)); return result.value.id; };

test('bridge defaults offline and status never initializes transports or reads credentials', async t => {
  const { service, calls } = await fixture(t); const status = await service.status();
  assert.equal(status.state, 'offline'); assert.equal(status.autoStart, false); assert.deepEqual(status.slots, []); assert.equal(calls.factories, 0); assert.equal(calls.reads, 0); assert.equal(calls.writes, 0);
  const id = await add(service, 'wechat'); assert.ok(id.startsWith('bridge-'));
  assert.equal((await service.status()).slots[0].state, 'offline'); assert.equal(calls.factories, 0); assert.equal(calls.reads, 0);
});
test('bridge root resolves One Fish namespace and explicit home consistently', () => {
  assert.deepEqual(resolveBridgeRoots({}, { DSH_HOME: '/fixture/dsh' }), { home: '/fixture/dsh/one-fish', bridge: '/fixture/dsh/one-fish/bridge', configFile: '/fixture/dsh/one-fish/bridge/config.json' });
  assert.equal(resolveBridgeRoots({ home: '/fixture/own' }, { DSH_HOME: '/ignored' }).bridge, '/fixture/own/bridge');
});
test('bridge Host registers a callable service and cleanup with no routes or navigation', async () => {
  const registered = new Map(); let cleanup;
  const ctx = { provide: (key, value) => registered.set(key, value), effect: effect => { cleanup = effect(); } };
  const service = apply(ctx, { home: '/fixture/offline-only' }); assert.equal(name, 'one-fish-bridge'); assert.equal(registered.get('oneFishBridge'), service); assert.ok(registered.get('sharedMindBridgeTransport')); assert.equal(typeof cleanup, 'function');
  assert.equal(typeof service, 'function'); assert.equal(typeof service.dispose, 'function');
  await service(); assert.equal((await service.status()).state, 'disposed');
  await cleanup(); await service.dispose();
});
test('bridge public status and persisted configuration exclude account/session/secret/QR payloads', async t => {
  const { service, records, dir, calls } = await fixture(t);
  const id = await add(service, 'qq', { config: { allowFrom: ['FIXTURE-USER'], cwd: dir }, credentials: { appId: 'FIXTURE-APP', appSecret: 'FIXTURE-SECRET' } });
  assert.equal(records.size, 1); assert.ok([...records.keys()][0].startsWith('one-fish-bridge/'));
  assert.equal(calls.starts, 0); const response = await service.action('start', { id }); assert.equal(response.ok, true);
  const text = JSON.stringify(await service.status()); for (const marker of ['FIXTURE-USER','FIXTURE-APP','FIXTURE-SECRET','FIXTURE-ACCOUNT','FIXTURE-SESSION','qrPayload','appSecret']) assert.ok(!text.includes(marker), marker);
  const stored = await readFile(join(dir, 'bridge/config.json'), 'utf8'); assert.ok(!stored.includes('FIXTURE-SECRET')); assert.ok(!stored.includes('FIXTURE-APP')); assert.equal((await stat(join(dir, 'bridge/config.json'))).mode & 0o777, 0o600);
});
test('bridge action failures are explicit, allowlisted and never reflect hostile error text', async t => {
  const { service } = await fixture(t, { runtime: { start: async () => { throw new Error('cookie=FIXTURE_SECRET accountId=FIXTURE_USER'); } } });
  assert.equal((await service.action('unknown')).error.code, 'UNKNOWN_ACTION'); assert.equal((await service.action('add', { platform: 'unknown' })).error.code, 'UNKNOWN_PLATFORM');
  const id = await add(service, 'telegram', { credentials: { botToken: 'FIXTURE:TOKEN' } });
  const error = await service.action('start', { id }); assert.equal(error.ok, false); assert.ok(!JSON.stringify(error).includes('FIXTURE'));
  assert.equal((await service.action('config', { id, config: { token: 'not-config' } })).error.code, 'BAD_ARGUMENT');
  assert.equal((await service.action('config', { id, config: { cwd: '../relative' } })).error.code, 'BAD_ARGUMENT');
});
test('bridge QQ connector is explicitly undistributed and manual-login platforms report contract errors', async t => {
  const { service, calls } = await fixture(t);
  for (const platform of ['qq','onebot','telegram']) { const id = await add(service, platform); const value = await service.action('login.start', { id }); assert.equal(value.error.code, platform === 'qq' ? 'CONNECTOR_NOT_DISTRIBUTED' : 'UNSUPPORTED_LOGIN'); }
  assert.equal(calls.factories, 0); assert.equal(calls.starts, 0);
});
test('bridge configuration never starts transport and restart restores only its own offline slots', async t => {
  const { service, ctx, dir, calls } = await fixture(t);
  const id = await add(service, 'onebot'); await service.action('config', { id, config: { wsUrl: 'ws://127.0.0.1:3001' } });
  assert.equal(calls.factories, 0); const next = createBridgeService(ctx, { home: dir }, { runtimeFactory: () => { throw new Error('unexpected transport'); } }); t.after(() => next.dispose());
  const status = await next.status(); assert.equal(status.slots[0].id, id); assert.equal(status.slots[0].state, 'offline'); assert.equal(status.slots[0].configured, true);
  assert.equal((await next.action('config', { id, config: { wsUrl: 'ws://user:pass@localhost/' } })).error.code, 'BAD_ARGUMENT');
});
test('bridge configured instance start stop lifecycle is separate from settings and rejects live edits', async t => {
  const { service, calls } = await fixture(t); const id = await add(service, 'qq', { credentials: { appId: 'APP', appSecret: 'SECRET' } });
  assert.equal((await service.action('start', { id })).value.connected, true); assert.equal(calls.starts, 1);
  assert.equal((await service.action('config', { id, config: { streamReply: false } })).error.code, 'STOP_REQUIRED');
  assert.equal((await service.action('stop', { id })).value.connected, false); assert.equal(calls.stops, 1);
  assert.equal((await service.action('config', { id, config: { streamReply: false } })).ok, true);
});
test('bridge QR is visible only in explicit login actions and completed login stays offline', async t => {
  let options, complete;
  const { service, calls } = await fixture(t, { runtime: { login: opts => { options = opts; opts.onQr({ value: 'FIXTURE-QR-PRIVATE' }); return new Promise(resolve => { complete = resolve; }); } } });
  const id = await add(service, 'wechat'); const start = await service.action('login.start', { id }); assert.equal(start.ok, true); assert.ok(start.value.qr.startsWith('data:image/'));
  assert.ok(!JSON.stringify(await service.status()).includes('data:image')); assert.ok(!JSON.stringify(await service.status()).includes('FIXTURE-QR'));
  complete({ success: true, credentials: { token: 'TOK', accountId: 'ACT', baseUrl: 'https://fixture.invalid', userId: 'EXTRA-IGNORED' } });
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await service.action('login.poll', { id })).value.qr, null); assert.equal((await service.status()).slots[0].configured, true); assert.equal(calls.starts, 0); assert.equal(options.signal.aborted, false);
});
test('bridge stop invalidates pending login and ignores late QR/credential completion', async t => {
  let options, complete;
  const { service, records } = await fixture(t, { runtime: { login: opts => { options = opts; return new Promise(resolve => { complete = resolve; }); } } });
  const id = await add(service, 'feishu'); await service.action('login.start', { id }); await service.action('stop', { id });
  options.onQRCodeReady({ url: 'LATE_PRIVATE_QR' }); complete({ client_id: 'LATE_APP', client_secret: 'LATE_SECRET' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(options.signal.aborted, true); assert.equal(records.size, 0); assert.equal((await service.action('login.poll', { id })).value.qr, null); assert.equal((await service.status()).slots[0].configured, false);
});
test('bridge identity snapshots survive overlapping media waits and serial queue handoff', async () => {
  const node = { instanceId: 'slot', platform: { id: 'qq', accountId: 'account' } }; let release; const wait = new Promise(r => { release = r; });
  const a = captureInbound(node, 'qq', { instanceId: 'slot', senderId: 'alice', groupId: 'g1', peerId: 'g1', scope: 'group', messageId: 'a' }, async () => { await wait; return freezeQueuedInput(node, { senderId: 'g1' }); });
  const b = await captureInbound(node, 'qq', { instanceId: 'slot', senderId: 'bob', groupId: 'g2', peerId: 'g2', scope: 'group', messageId: 'b' }, async () => freezeQueuedInput(node, { senderId: 'g2' })); release(); const av = await a;
  assert.equal(av[bridgeMessageSource].userId, 'alice'); assert.equal(av[bridgeMessageSource].groupId, 'g1'); assert.equal(b[bridgeMessageSource].userId, 'bob'); assert.equal(b[bridgeMessageSource].groupId, 'g2'); assert.equal(Object.isFrozen(av[bridgeMessageSource]), true);
  assert.equal(freezeQueuedInput(node, {})[bridgeMessageSource].userId, ''); assert.equal(transportSource(node, 'qq', { instanceId: 'foreign', senderId: 'attacker' }).userId, '');
});
test('bridge missing and foreign transport instances are dropped before any work', async () => {
  let work = 0; const node = { instanceId: 'slot' };
  for (const event of [{}, { instanceId: 'other' }]) assert.equal(await captureInbound(node, 'qq', event, () => { work++; }), 'ignored');
  assert.equal(work, 0);
});
test('bridge conservative session hint has no actor or account identity', () => {
  const registry = createIdentityRegistry(); registry.markSession('fixture-session', { platform: 'qq', accountId: 'account', userId: 'alice', chatType: 'group', groupId: 'g' });
  const hint = registry.sourceForSession('fixture-session'); assert.equal(hint.userId, ''); assert.equal(hint.accountId, ''); assert.equal(hint.groupId, ''); registry.dispose(); assert.equal(registry.sourceForSession('fixture-session'), undefined);
});
test('bridge real local QQ node freezes trusted actor before media and uses own queued source', async () => {
  const { QqConversationNode } = await import('../channels/bridge/qq/node.js');
  const outputs = []; const sent = []; const handlers = new Map();
  const agent = { session: { id: 'session-fixture' }, followup: value => outputs.push(value) };
  const ctx = { on: (key, fn) => { handlers.set(key, fn); return () => handlers.delete(key); }, get: () => undefined, sessions: { get: () => agent.session }, agents: { get: () => agent }, logger: () => ({}) };
  const gateway = { accountId: 'bot', status: 'connected', instanceId: 'slot', capabilities: { supportsGroup: true, maxMessageChars: 2000 }, sendTyping: async () => {}, sendText: async (...args) => sent.push(args) };
  const node = new QqConversationNode(ctx, { replyEnabled: true, allowFrom: ['g1','g2'], activeSessionId: 'session-fixture' }, {}, { gateway, instanceId: 'slot' });
  let release; const wait = new Promise(r => { release = r; }); node._processAttachments = async list => { if (list[0]?.tag === 'a') await wait; return []; };
  const first = node._handleInbound({ instanceId: 'slot', scope: 'group', senderId: 'alice', groupId: 'g1', peerId: 'g1', messageId: 'm1', text: 'fixture-a', attachments: [{ tag: 'a' }] });
  await node._handleInbound({ instanceId: 'slot', scope: 'group', senderId: 'bob', groupId: 'g2', peerId: 'g2', messageId: 'm2', text: 'fixture-b' }); release(); await first;
  assert.equal(outputs.length, 2); assert.deepEqual(outputs.map(x => x.source.userId), ['bob','alice']); assert.deepEqual(outputs.map(x => x.source.groupId), ['g2','g1']); assert.ok(outputs.every(x => x.source.accountId === 'bot')); node.dispose();
});
test('bridge external OneBot normalizes only its own account events and respects group actor', async () => {
  const events = []; const gateway = new OneBotGateway({ emit: (key, value) => events.push([key,value]) }, { instanceId: 'slot', wsUrl: 'ws://fixture.invalid', requireMentionInGroup: false }); gateway.accountId = 'bot'; gateway.status = 'connected';
  gateway.receive({ post_type: 'message', self_id: 'other', user_id: 'x', raw_message: 'drop' });
  gateway.receive({ post_type: 'message', self_id: 'bot', message_type: 'group', group_id: 'group', user_id: 'alice', message_id: 1, message: [{ type: 'text', data: { text: 'fixture' } }] });
  assert.equal(events.length, 1); assert.equal(events[0][1].senderId, 'alice'); assert.equal(events[0][1].groupId, 'group'); assert.equal(events[0][1].instanceId, 'slot'); await gateway.dispose();
});
test('bridge external OneBot handshake and actions use correlated protocol frames without network', async () => {
  const frames = [];
  class Socket extends EventEmitter {
    constructor(url, options) { super(); this.url = url; this.options = options; setImmediate(() => this.emit('open')); }
    send(text) { const request = JSON.parse(text); frames.push(request); setImmediate(() => this.emit('message', Buffer.from(JSON.stringify({ echo: request.echo, status: 'ok', retcode: 0, data: request.action === 'get_login_info' ? { user_id: 'fixture-bot' } : { message_id: 7 } })))); }
    close() { this.emit('close'); }
    terminate() {}
  }
  const gateway = new OneBotGateway({ emit() {} }, { instanceId: 'slot', wsUrl: 'ws://fixture.invalid', accessToken: 'FIXTURE-ONLY' }, { WebSocketClass: Socket });
  assert.equal(gateway.status, 'offline'); assert.equal(await gateway.start(), true); assert.equal(gateway.accountId, 'fixture-bot');
  await gateway.sendText('fixture-group', 'fixture-message', { scope: 'group' }); assert.deepEqual(frames.map(x => x.action), ['get_login_info','send_group_msg']); assert.equal(frames[1].params.group_id, 'fixture-group'); assert.equal(gateway.pending.size, 0);
  await gateway.stop(); assert.equal(gateway.status, 'offline');
});
for (const platform of ['wechat','qq','telegram','feishu']) {
  test(`bridge builtin ${platform} gateway and node construct under real Cordis with zero network`, async t => {
    const dir = await mkdtemp(join(project, 'channels/bridge/.fixture-'));
    const ctx = new Context(); let runtime; let networkCalls = 0; const previous = globalThis.fetch;
    globalThis.fetch = () => { networkCalls++; throw new Error('NETWORK_FORBIDDEN_IN_FIXTURE'); };
    t.after(async () => { await runtime?.dispose(); await ctx.fiber.dispose(); globalThis.fetch = previous; await rm(dir, { recursive: true, force: true }); });
    runtime = await createBuiltinRuntime({ ctx, slot: { id: `slot-${platform}`, platform }, config: { cwd: dir, allowFrom: [] }, dataDir: dir, logger: { info(){},warn(){},error(){},debug(){},trace(){} }, persist: async () => {} });
    assert.equal(runtime.status().state, 'idle'); assert.equal(runtime.status().configured, false); assert.equal(networkCalls, 0); assert.equal(runtime.node.mediaRoot, dir); assert.equal(runtime.node.config.replyEnabled,false);
    let work=0; runtime.node._handleInboundCaptured=()=>{work++;};
    assert.equal(await runtime.node._handleInbound({instanceId:`slot-${platform}`,senderId:'fixture-person',chatId:'fixture-chat',from_user_id:'fixture-person',text:'fixture'}),'ignored'); assert.equal(work,0);
    if (platform === 'wechat') { let restarts = 0; runtime.gateway.restart = () => { restarts++; }; runtime.gateway.setCredentials({ token: 'FIXTURE', accountId: 'FIXTURE' }); assert.equal(restarts, 0); assert.equal(runtime.gateway.contextTokenPath, join(dir, 'context-tokens.json')); }
    if (platform === 'qq') assert.equal(runtime.gateway.config.dataDir, dir);
  });
}
test('bridge session catalog context excludes unrelated desktop sessions and tracks only new bridge sessions', async t => {
  const f = await fixture(t); const sessions = new Map([['session-foreign', { id: 'session-foreign', private: true }]]);
  f.ctx.sessions = { list: () => [...sessions.values()], get: id => sessions.get(id) };
  f.ctx.agents = { get: id => ({ session: sessions.get(id) }), create: async () => { const session = { id: 'session-own' }; sessions.set(session.id, session); return { agent: { session } }; } };
  const service = createBridgeService(f.ctx, { home: f.dir }, { credentialKey: (s,id) => `${s}/${id}`, runtimeFactory: async options => {
    assert.deepEqual(options.ctx.sessions.list(), []); assert.equal(options.ctx.agents.get('session-foreign'), undefined);
    await options.ctx.agents.create({}); assert.deepEqual(options.ctx.sessions.list().map(x => x.id), ['session-own']);
    return { start: async () => true, status: () => ({ state: 'connected' }), dispose: async () => {} };
  } }); t.after(() => service.dispose());
  const id = await add(service, 'telegram', { credentials: { botToken: 'FIXTURE:TOKEN' } }); assert.equal((await service.action('start',{id})).ok, true);
});
test('bridge source closure has no old imports, package resolver, original application or connector dependency', async () => {
  const root = join(project,'channels/bridge'); const files = [];
  async function visit(dir) { for (const entry of await readdir(dir, { withFileTypes: true })) { if (entry.name.startsWith('.fixture-')) continue; const path = join(dir,entry.name); if (entry.isDirectory()) await visit(path); else if (/\.(?:m?js)$/.test(path)) files.push(path); } }
  await visit(root);
  for (const file of files) {
    const text = await readFile(file,'utf8');
    assert.ok(!/resolveInstalledImport|DSH_PROFILE_DIR|DSH_INSTALL_DIR|\.dsh\/profiles|\/home\/ubuntu/.test(text), file);
    assert.ok(!/(?:from\s*|import\s*\(\s*)['"](?:@wenbin_wb\/dsh-bridge|dsh-fish-soul|deepseek-harness-)/.test(text), file);
    assert.ok(!/import\s*\(\s*['"](?:@tencent-connect\/qqbot-connector|kerberos)['"]/.test(text), file);
    for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)) { if (!/\.(?:m?js)$/.test(m[1])) continue; assert.ok((await stat(resolve(file,'..',m[1]))).isFile(), `${file} -> ${m[1]}`); }
  }
  const data = JSON.parse(await readFile(join(root,'UPSTREAM.json'),'utf8')); assert.equal(data.version, '2.17.11'); assert.ok(!files.includes(join(root,'lib/index.js')));
});


test('bridge reply settings remain opt-in and require an explicit allowed peer before media work', async () => {
  let work=0; const node={instanceId:'slot',config:{replyEnabled:false,allowFrom:[]},isAllowed(peer){return this.config.allowFrom.includes(peer);}};
  const event={instanceId:'slot',senderId:'alice',peerId:'alice',text:'fixture'};
  assert.equal(await captureInbound(node,'qq',event,()=>{work++;}),'ignored');
  node.config.replyEnabled=true; assert.equal(await captureInbound(node,'qq',event,()=>{work++;}),'ignored');
  assert.deepEqual(node.config.allowFrom,[]); node.config.allowFrom=['alice'];
  assert.equal(await captureInbound(node,'qq',event,()=>{work++;return 'routed';}),'routed'); assert.equal(work,1);
  // Feishu direct chat IDs differ from actor open IDs; allowlisting uses actor.
  assert.equal(await captureInbound(node,'feishu',{instanceId:'slot',chatId:'chat-alice',senderId:'alice',isGroup:false},()=> 'routed'),'routed');
});
