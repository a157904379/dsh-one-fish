import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as immediate } from 'node:timers/promises';
import { createNativeController, CREDENTIAL_REFS } from '../channels/native/controller.js';
import { nativePrivacyLogger } from '../channels/native/privacy.js';
import { collectQQReply, registerQQCommandInputGuard, QQTurnScope } from '../channels/native/qq-turn-runtime.js';

const settle = async () => { await immediate(); await immediate(); };
function fixture(raw = {}) {
  const credentials = new Map(), instances = { weixin: [], qqbot: [] }, saved = [];
  const parseConfig = value => {
    if (!value.cwd.startsWith('/')) throw new Error('fixture config detail');
    if (value.accessPolicy && !['open','allowlist','disabled'].includes(value.accessPolicy)) throw new Error('fixture policy detail');
    return value;
  };
  class Weixin {
    constructor(ctx, config) { this.ctx = ctx; this.config = config; this.connected = false; this.stopping = false; this.done = Promise.withResolvers(); this.done.promise.catch(() => {}); instances.weixin.push(this); }
    async requestLogin(signal, display) {
      assert.equal(display, false); assert.equal(signal.aborted, false);
      this.connectionAttempt = { qrUrl: 'https://fixture.invalid/ephemeral-qr' };
      return { url: this.connectionAttempt.qrUrl, completion: this.done.promise };
    }
    async start() { this.connected = true; }
    async stop() { this.stopping = true; this.connected = false; this.done.reject(new Error('fixture stop detail')); }
    approve() { this.connected = true; credentials.set(CREDENTIAL_REFS.weixin, '{fixture credential}'); this.done.resolve({ token: 'never-publish-token', accountId: 'never-publish-account' }); }
  }
  class Qqbot {
    constructor(ctx, config) { this.ctx = ctx; this.config = config; this.connected = false; this.stopping = false; instances.qqbot.push(this); }
    async start() { this.connected = true; }
    async stop() { this.stopping = true; this.connected = false; }
  }
  const ctx = {
    credentials: {
      describe: async key => ({ configured: credentials.has(key), writable: true, masked: 'never-publish-masked' }),
      set: async (key, value) => credentials.set(key, value),
    },
    fiber: { entry: { id: 'one-fish-fixture' } },
    configEditor: { edit: async (_entry, change) => saved.push(change({ untouched: 'keep', native: { other: { retained: true } } })) },
  };
  const deps = { credentialRef: value => value, WeixinConfig: parseConfig, QqbotConfig: parseConfig, WeixinBridge: Weixin, QqbotBridge: Qqbot };
  const controller = createNativeController(ctx, { home: '/fixture/one-fish', cwd: '/fixture/workspace', ...raw }, deps);
  return { controller, ctx, deps, credentials, instances, saved };
}

test('mount is default-offline with no transport construction, credential resolution or network', async () => {
  const f = fixture();
  const result = await f.controller.status();
  assert.equal(result.ok, true);
  assert.deepEqual(Object.values(f.instances).map(x => x.length), [0, 0]);
  assert.equal(result.channels.weixin.state, 'offline');
  assert.equal(result.channels.qqbot.state, 'offline');
  assert.equal(result.channels.weixin.configured, false);
  assert.doesNotMatch(JSON.stringify(result), /masked|token|accountId|sessionId|qrUrl|appId":"/);
  await f.controller.dispose();
});

test('connect reports missing credential without creating a transport', async () => {
  const f = fixture();
  assert.equal((await f.controller.action('weixin.connect')).error.code, 'CREDENTIAL_NOT_CONFIGURED');
  assert.equal((await f.controller.action('qqbot.connect')).error.code, 'CREDENTIAL_NOT_CONFIGURED');
  assert.equal(f.instances.weixin.length + f.instances.qqbot.length, 0);
  await f.controller.dispose();
});

test('QQ uses only the independent credential ref and requires AppID', async () => {
  const f = fixture();
  const secret = await f.controller.action('qqbot.secret.set', { value: 'fixture-secret' });
  assert.deepEqual(secret, { ok: true, configured: true });
  assert.equal(f.credentials.get('ONE_FISH_QQBOT_APP_SECRET'), 'fixture-secret');
  assert.equal((await f.controller.action('qqbot.connect')).error.code, 'APP_ID_NOT_CONFIGURED');
  assert.doesNotMatch(JSON.stringify(await f.controller.status()), /fixture-secret/);
  await f.controller.dispose();
});

test('QQ connects with an independent namespace, default-denied reply policies and reflects real disconnect', async () => {
  const f = fixture({ qqbot: { appId: 'fixture-app' } });
  f.credentials.set(CREDENTIAL_REFS.qqbot, 'fixture-secret');
  assert.equal((await f.controller.action('qqbot.connect')).state, 'connected');
  const bridge = f.instances.qqbot[0];
  assert.equal(bridge.config.appSecretRef, CREDENTIAL_REFS.qqbot);
  assert.equal(bridge.config.c2cPolicy, 'disabled');
  assert.equal(bridge.config.groupPolicy, 'disabled');
  assert.equal((await f.controller.status()).channels.qqbot.connected, true);
  bridge.connected = false;
  assert.equal((await f.controller.status()).channels.qqbot.state, 'offline');
  await f.controller.dispose();
});

test('new UI starts and polls real login lifecycle without returning the credential', async () => {
  const f = fixture();
  const start = await f.controller.action('weixin.login.start');
  assert.equal(start.state, 'starting');
  assert.equal(typeof start.attempt, 'string');
  assert.equal('qrUrl' in start, false);
  await settle();
  const poll = await f.controller.action('weixin.login.poll', { attempt: start.attempt });
  assert.equal(poll.state, 'qr');
  assert.equal(poll.qrUrl, 'https://fixture.invalid/ephemeral-qr');
  assert.match(poll.qr,/^data:image\/png;base64,/);
  assert.equal(Buffer.from(poll.qr.split(',')[1],'base64').subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const rawStatus = JSON.stringify(await f.controller.status());
  assert.doesNotMatch(rawStatus, /qrUrl|ephemeral-qr|attempt/);
  const bridge = f.instances.weixin[0];
  assert.equal(bridge.config.credentialRef, CREDENTIAL_REFS.weixin);
  assert.equal(bridge.config.autoLogin, false);
  assert.equal(bridge.config.accessPolicy, 'disabled');
  assert.equal(bridge.config.statePath, '/fixture/one-fish/native/weixin/cursors');
  bridge.approve(); await settle();
  const complete = await f.controller.action('weixin.login.poll', { attempt: start.attempt });
  assert.equal(complete.state, 'connected');
  assert.equal('qrUrl' in complete, false); assert.equal('qr' in complete,false);
  assert.doesNotMatch(JSON.stringify(complete), /never-publish|accountId|token|credential/);
  assert.equal((await f.controller.status()).channels.weixin.connected, true);
  await f.controller.dispose();
});

test('verification code waits for the same private login action and never appears in status', async () => {
  const f = fixture(); const start = await f.controller.action('weixin.login.start'); await settle();
  const bridge = f.instances.weixin[0], abort = new AbortController();
  const input = bridge.readVerifyCode(abort.signal);
  const state = await f.controller.action('weixin.login.poll', { attempt: start.attempt });
  assert.equal(state.state, 'verification-required'); assert.equal(state.needsVerification, true);
  assert.equal((await f.controller.action('weixin.login.verify', { attempt: 'other', value: '123456' })).error.code, 'VERIFICATION_NOT_PENDING');
  assert.equal((await f.controller.action('weixin.login.verify', { attempt: start.attempt, value: 'not-digits' })).error.code, 'INVALID_VERIFICATION_CODE');
  assert.deepEqual(await f.controller.action('weixin.login.verify', { attempt: start.attempt, value: '123456' }), { ok: true, state: 'verifying' });
  assert.equal(await input, '123456');
  assert.doesNotMatch(JSON.stringify(await f.controller.status()), /123456/);
  const pending = bridge.readVerifyCode(abort.signal); const rejection = assert.rejects(pending, /OPERATION_CANCELLED/);
  await f.controller.action('weixin.login.cancel'); await rejection;
  await f.controller.dispose();
});

test('login refresh cancels the old attempt and stale attempt cannot expose the new QR', async () => {
  const f = fixture(); const old = await f.controller.action('weixin.login.start'); await settle();
  const next = await f.controller.action('weixin.login.start', { refresh: true }); await settle();
  assert.notEqual(old.attempt, next.attempt);
  assert.equal(f.instances.weixin[0].stopping, true);
  assert.equal((await f.controller.action('weixin.login.poll', { attempt: old.attempt })).error.code, 'LOGIN_ATTEMPT_NOT_FOUND');
  assert.equal((await f.controller.action('weixin.login.poll', { attempt: next.attempt })).state, 'qr');
  await f.controller.dispose();
});

test('login cancellation aborts owned connection and keeps status free of login materials', async () => {
  const f = fixture(); const start = await f.controller.action('weixin.login.start'); await settle();
  assert.equal((await f.controller.action('weixin.login.cancel')).state, 'cancelled');
  assert.equal((await f.controller.action('weixin.login.poll', { attempt: start.attempt })).state, 'cancelled');
  assert.equal((await f.controller.status()).channels.weixin.connected, false);
  await f.controller.dispose();
});

test('native errors are replaced by stable codes and never echo source identity or secret', async () => {
  const f = fixture();
  f.deps.WeixinBridge.prototype.requestLogin = async () => { throw new Error('token=fixture-secret accountId=fixture-account'); };
  const start = await f.controller.action('weixin.login.start'); await settle();
  const poll = await f.controller.action('weixin.login.poll', { attempt: start.attempt });
  assert.equal(poll.error.code, 'WEIXIN_LOGIN_FAILED');
  assert.doesNotMatch(JSON.stringify(poll), /fixture-secret|fixture-account|token=/);
  await f.controller.dispose();
});

test('configuration uses current entry native section without overwriting other config', async () => {
  const f = fixture();
  assert.deepEqual(await f.controller.action('qqbot.configure', { appId: 'fixture-app' }), { ok: true, saved: true });
  assert.equal(f.saved[0].untouched, 'keep');
  assert.deepEqual(f.saved[0].native.other, { retained: true });
  assert.equal(f.saved[0].native.qqbot.appId, 'fixture-app');
  assert.equal((await f.controller.action('weixin.configure', { token: 'forbidden' })).error.code, 'INVALID_CONFIG_FIELDS');
  assert.equal((await f.controller.action('weixin.configure', { accessPolicy: 'invalid' })).error.code, 'INVALID_CHANNEL_CONFIG');
  await f.controller.dispose();
});

test('configuration reports missing editor, preserves state and supports root persist callback', async () => {
  const f = fixture(); delete f.ctx.configEditor;
  assert.equal((await f.controller.action('qqbot.configure', { appId: 'fixture-app' })).error.code, 'CONFIG_EDITOR_UNAVAILABLE');
  assert.equal((await f.controller.status()).channels.qqbot.appIdConfigured, false);
  await f.controller.dispose();
  const saved = []; const g = fixture({ persistConfig: async (...args) => saved.push(args) });
  assert.equal((await g.controller.action('weixin.configure', { accessPolicy: 'disabled' })).saved, true);
  assert.deepEqual(saved, [['weixin', { accessPolicy: 'disabled' }]]);
  await g.controller.dispose();
});

test('disposed and unknown actions fail explicitly without transport work', async () => {
  const f = fixture();
  assert.equal((await f.controller.action('not-real')).error.code, 'UNKNOWN_NATIVE_ACTION');
  assert.equal((await f.controller.action('status', null)).error.code, 'INVALID_ARGUMENTS');
  await f.controller.dispose();
  assert.equal((await f.controller.action('weixin.login.start')).error.code, 'SERVICE_DISPOSED');
});

test('privacy logger discards arbitrary native SDK message and argument details', () => {
  const output = []; const log = nativePrivacyLogger({ logger: () => ({ error: line => output.push(line) }) }, 'qqbot');
  log.error('account fixture-id token=fixture-secret', { body: 'fixture-private' });
  assert.deepEqual(output, ['native:qqbot:error']);
});

test('all native relative modules are built in, never resolving a profile or original plugin', () => {
  const root = new URL('../channels/native/', import.meta.url);
  for (const file of readdirSync(root).filter(x => x.endsWith('.js'))) {
    const text = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(text, /resolveInstalledImport|DSH_PROFILE_DIR|profiles\/web\/node_modules|from\s*['"](?:deepseek-harness-weixin|deepseek-harness-qqbot|@wenbin_wb\/dsh-bridge)/);
    for (const match of text.matchAll(/from\s*['"](\.\/[^'"]+)['"]/g)) assert.doesNotThrow(() => readFileSync(new URL(match[1], new URL(file, root))));
  }
  assert.match(readFileSync(new URL('weixin-runtime.js', root), 'utf8'), /one-fish-weixin-v1/);
  assert.match(readFileSync(new URL('qqbot.js', root), 'utf8'), /one-fish-qqbot-v1/);
});

test('QQ final filter keeps only the final complete response and never an interrupted draft', async () => {
  const final = (text, interrupted = false) => ({ turn: 7, end: { type: 'turn/end', data: { reason: { kind: 'completed' } } }, finalMessage: { type: 'assistant/message', data: { turn: 7, message: { content: [{ type: 'text', text }] }, ...(interrupted ? { interrupted: true } : {}) } } });
  assert.equal((await collectQQReply({}, [final('visible')])).text, 'visible');
  assert.equal(await collectQQReply({}, [final('hidden', true)], false), undefined);
});

test('cancelled QQ command asynchronous input guard is retained for the scoped original agent', async () => {
  let handler; const removed = [];
  const agent = { ctx: { on: () => () => {} }, session: {}, inbox: { nextTurn: [], remove: id => removed.push(id) } };
  const off = registerQQCommandInputGuard({ on: (name, callback) => { assert.equal(name, 'agent/inbox/inserted'); handler = callback; return () => {}; } });
  const scope = new QQTurnScope(agent);
  scope.cancelled = true;
  await scope.captureCommand(async () => handler({ agent, message: { id: 'fixture-late' } }));
  assert.deepEqual(removed, ['fixture-late']);
  scope.dispose(); off();
});


test('native connection requires a real connected state after start resolves', async () => {
  const f=fixture({qqbot:{appId:'fixture-app'}}); f.credentials.set(CREDENTIAL_REFS.qqbot,'fixture-secret');
  f.deps.QqbotBridge.prototype.start=async function(){ this.connected=false; };
  assert.equal((await f.controller.action('qqbot.connect')).error.code,'CHANNEL_CONNECT_FAILED');
  assert.equal((await f.controller.status()).channels.qqbot.connected,false);
  await f.controller.dispose();
});

test('disconnect during a pending connection stays offline after a late transport failure', async () => {
  const f=fixture({qqbot:{appId:'fixture-app'}}); f.credentials.set(CREDENTIAL_REFS.qqbot,'fixture-secret');
  const gate=Promise.withResolvers(); f.deps.QqbotBridge.prototype.start=()=>gate.promise;
  const starting=f.controller.action('qqbot.connect'); await settle();
  const stopping=f.controller.action('qqbot.disconnect'); gate.reject(new Error('fixture late failure'));
  assert.equal((await starting).error.code,'OPERATION_CANCELLED'); assert.equal((await stopping).state,'offline');
  assert.equal((await f.controller.status()).channels.qqbot.state,'offline'); await f.controller.dispose();
});


test('QR image rendering never returns stale login material after cancellation or QR rotation', async () => {
  const f=fixture(); const start=await f.controller.action('weixin.login.start'); await settle();
  let render=Promise.withResolvers(); f.deps.renderQr=()=>render.promise;
  const pending=f.controller.action('weixin.login.poll',{attempt:start.attempt});
  await f.controller.action('weixin.login.cancel'); render.resolve('data:image/png;base64,STALE');
  const cancelled=await pending; assert.equal(cancelled.state,'cancelled'); assert.equal('qr' in cancelled,false); assert.equal('qrUrl' in cancelled,false);
  const next=await f.controller.action('weixin.login.start'); await settle();
  render=Promise.withResolvers(); const rotating=f.controller.action('weixin.login.poll',{attempt:next.attempt});
  f.instances.weixin[1].connectionAttempt.qrUrl='https://fixture.invalid/rotated-qr'; render.resolve('data:image/png;base64,OLD');
  const rotated=await rotating; assert.equal(rotated.qrUrl,'https://fixture.invalid/rotated-qr'); assert.equal('qr' in rotated,false);
  await f.controller.dispose();
});

test('QR image generation failures use fixed error text and preserve the active QR URL', async () => {
  const f=fixture(); f.deps.renderQr=async()=>{throw new Error('token=PRIVATE_FIXTURE');};
  const start=await f.controller.action('weixin.login.start'); await settle();
  const result=await f.controller.action('weixin.login.poll',{attempt:start.attempt});
  assert.equal(result.ok,false); assert.equal(result.error.code,'QR_RENDER_FAILED'); assert.equal(result.qrUrl,'https://fixture.invalid/ephemeral-qr');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_FIXTURE/); assert.equal('qr' in result,false); await f.controller.dispose();
});
