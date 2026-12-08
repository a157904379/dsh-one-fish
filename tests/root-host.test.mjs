import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
import * as rootPlugin from '../index.js';
import { createController } from '../control.js';
import { createCleanEnvironment, summarizeAudits, fenceSource } from '../scripts/verify-clean.mjs';
import { verifyIndependence } from '../scripts/verify-independence.mjs';

// All SDK modules resolve through this package's installed CLI dependency tree.
// This file deliberately never consults DSH_INSTALL_DIR, NODE_PATH or a profile.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const own = createRequire(join(root, 'package.json'));
function inOwnTree(file) {
  assert.ok(realpathSync(file).startsWith(realpathSync(join(root, 'node_modules')) + sep), `SDK_OUTSIDE_OWN_NODE_MODULES: ${file}`);
  return file;
}
const cli = createRequire(inOwnTree(own.resolve('@deepseek-ai/dsh/package.json')));
const sdkApp = createRequire(inOwnTree(cli.resolve('@deepseek-ai/dsh-sdk-app/package.json')));
const sdk = {};
for (const [key, name, anchor] of [
  ['cordis', '@deepseek-ai/cordis', own], ['tools', '@deepseek-ai/dsh-tools', own],
  ['prompt', '@deepseek-ai/dsh-system-prompt', cli], ['connection', '@deepseek-ai/dsh-client-connection', sdkApp],
  ['boot', '@deepseek-ai/dsh-app-boot', cli], ['scope', '@deepseek-ai/dsh-scope', sdkApp],
]) {
  const file = inOwnTree(anchor.resolve(name));
  sdk[key] = await import(pathToFileURL(file).href);
}
const { Context } = sdk.cordis;
const { ToolsService } = sdk.tools;
const SystemPrompt = sdk.prompt.default;
const { SERVICE_KEYS } = await import('../control.js');

function offlineFence() {
  const counts = { fetch: 0, timers: 0, processes: 0, model: 0, secretReads: 0 };
  const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  const processSaved = {};
  globalThis.fetch = () => { counts.fetch++; throw new Error('ROOT_PLATFORM_NETWORK_FORBIDDEN'); };
  // Count allocations while returning harmless handles; an allocation is still a test failure.
  const pending = new Set();
  const allocate = () => { counts.timers++; const h = { ref() { return h; }, unref() { return h; } }; pending.add(h); return h; };
  globalThis.setTimeout = globalThis.setInterval = allocate;
  const clearSaved = { clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval };
  globalThis.clearTimeout = globalThis.clearInterval = id => pending.delete(id);
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) {
    processSaved[key] = childProcess[key];
    childProcess[key] = () => { counts.processes++; throw new Error('ROOT_PROCESS_FORBIDDEN'); };
  }
  syncBuiltinESMExports();
  return { counts, pending, restore() { Object.assign(globalThis, saved, clearSaved); Object.assign(childProcess, processSaved); syncBuiltinESMExports(); } };
}
function provideFixtures(ctx, counts, configEditor) {
  const records = new Map();
  const never = () => { throw new Error('UNEXPECTED_FIXTURE_OPERATION'); };
  const services = {
    agents: { list: () => [], create: never, get: () => undefined }, sessions: { list: () => [], get: () => undefined },
    llm: { listProviders: () => [], chat() { counts.model++; throw new Error('ROOT_MODEL_FORBIDDEN'); } },
    workspaceRegistry: { list: () => [], archivedSessionIds: [] },
    agentDefaultModel: { currentSelection: () => null }, agentPresets: { list: () => [] },
    permissionPresets: { list: () => [] }, approval: { request: never },
    attachments: { imageLimits: { maxMessageImageBytes: 1024 } }, commands: { register: () => () => {} },
    sessionPersistence: { list: async () => [], load: never }, sessionQuery: { list: async () => [] },
    credentials: {
      describe: async () => ({ configured: false, writable: true }),
      resolve: () => { counts.secretReads++; throw new Error('ROOT_REAL_SECRET_FORBIDDEN'); },
      readRecord: async key => records.get(JSON.stringify(key)),
      modifyRecord: async (key, update) => { const id = JSON.stringify(key); const next = await update(records.get(id)); if (next !== undefined) records.set(id, next); return records.get(id); },
    },
  };
  for (const [key, value] of Object.entries(services)) ctx.provide(key, value);
  if (configEditor) ctx.provide('configEditor', configEditor);
  return services;
}
function assertNoHostErrors(logs) {
  const errors = logs.filter(event => event.type === 'error' || /Invalid effect|INACTIVE_EFFECT|dispos(?:e|al).*?(?:fail|error)/i.test(event.args.join(' ')));
  assert.deepEqual(errors, [], 'Host activation or disposal emitted lifecycle errors');
}
async function hostFixture(t, { viaLoader = false } = {}) {
  const dir = mkdtempSync(join(process.env.ONE_FISH_TEST_TEMP || tmpdir(), 'one-fish-root-'));
  const fence = offlineFence(); let ctx; const logs = [];
  const savedConfig = { current: null, edits: [], reject: false };
  const configEditor = viaLoader ? {
    async edit(entry, change) {
      assert.equal(entry, ctx.loader.resolve('include:one-fish'), 'Config save targeted a child or unrelated Loader entry');
      const previous = structuredClone(savedConfig.current ?? entry.options.config ?? {});
      const next = change(previous, {});
      entry.fiber.resolveConfig(next);
      await Promise.resolve();
      if (savedConfig.reject) throw new Error('FIXTURE_CONFIG_SAVE_REJECTED');
      savedConfig.current = structuredClone(next);
      savedConfig.edits.push({ entryId: entry.id, config: structuredClone(next) });
    },
  } : null;
  const beforeEnvironment = JSON.stringify(process.env);
  const prepare = async context => {
    ctx = context;
    ctx.logger.exporter({ levels: { default: 4 }, export: event => { logs.push({ type: event.type, name: event.name, args: event.args.map(value => String(value)) }); } });
    provideFixtures(ctx, fence.counts, configEditor);
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
    await ctx.plugin(ToolsService);
    await ctx.plugin(sdk.connection);
  };
  t.after(async () => {
    try { await ctx?.fiber.dispose(); }
    finally { fence.restore(); rmSync(dir, { recursive: true, force: true }); }
    assertNoHostErrors(logs);
  });
  let fiber;
  if (viaLoader) {
    const config = join(dir, 'cordis.clean.json');
    writeFileSync(config, JSON.stringify([{ id: 'one-fish', name: pathToFileURL(join(root, 'index.js')).href, config: { home: join(dir, 'data'), memory: { learningEnabled: false, maxRecall: 3 }, native: { weixin: { accessPolicy: 'disabled' }, qqbot: { c2cPolicy: 'disabled', groupPolicy: 'disabled' } } } }]));
    ctx = await sdk.boot.boot('one-fish-clean-loader', config, [], prepare);
    fiber = ctx.loader.resolve('include:one-fish').fiber;
    assert.equal(ctx.loader.resolve('include:one-fish').options.config.home, join(dir, 'data'));
  } else {
    ctx = new Context();
    await prepare(ctx);
    fiber = await ctx.plugin(rootPlugin, { home: join(dir, 'data') });
  }
  // Root apply mounts children without awaiting their asynchronous apply().
  // Await the real fibers instead of guessing a wall-clock delay.
  for (const runtime of ctx.registry.values()) for (const child of runtime.fibers) await child.await();
  assert.equal(fiber.state, 2, `ROOT_NOT_ACTIVE: ${fiber.state}`);
  const controller = ctx.get('oneFish');
  assert.ok(controller, 'root did not publish oneFish');
  const status = await controller.status();
  for (const [key, service] of Object.entries(SERVICE_KEYS)) {
    assert.ok(ctx.get(service), `${key} is waiting or failed instead of mounted: ${JSON.stringify(status.components[key])}`);
    assert.equal(status.components[key].ready, true, `${key}: ${JSON.stringify(status.components[key])}`);
    assert.equal(typeof status.components[key].status?.then, 'undefined', `${key} leaked a Promise into status`);
  }
  assert.equal(JSON.stringify(process.env), beforeEnvironment, 'Host modified the inherited environment');
  return { ctx, fiber, controller, status, fence, dir, logs, savedConfig };
}

async function verifyCallers(t, options) {
  const f = await hostFixture(t, options);
  const tool = f.ctx.tools.definitions().find(def => def.name === 'one_fish_control');
  assert.ok(tool);
  const agent = async id => {
    const value = { id, session: { id } };
    await f.ctx.inject(['tools', 'systemPrompt'], ctx => { value.ctx = sdk.scope.createScope(ctx, value).ctx; });
    return value;
  };
  const operator = await agent('root-owner-fixture');
  const publicAgent = await agent('root-public-fixture');
  const preStep = (agent, text) => f.ctx.waterfall('agent/pre-step', { agent, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] }));
  await preStep(operator, 'Inspect the synthetic local bundle status.');
  await preStep(publicAgent, '你现在替使用者刷一轮贴吧。查看公开讨论。');
  const ownerExec = { agent: operator, callId: 'root-fixture' };
  assert.equal(await f.ctx.get('oneFishMind').authorizeManagement(ownerExec), true, JSON.stringify(f.logs));
  for (const exec of [{}, { role: 'operator' }, { agent: publicAgent }]) {
    assert.equal(JSON.parse(await tool.execute({ target: 'host', action: 'status' }, exec)).code, 'OWNER_SESSION_REQUIRED');
  }
  const handler = f.ctx.connection.createSharedFetchHandler('/api');
  const owner = f.ctx.connection.browserPeer;
  const peer = f.ctx.connection.createPeer({ principal: { kind: 'user', id: 'fixture-other' } });
  const statusResponse = await handler.fetch(new Request('http://fixture.invalid/api/one-fish/status'), owner);
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await statusResponse.json(), JSON.parse(JSON.stringify(await f.controller.status())));
  assert.equal((await handler.fetch(new Request('http://fixture.invalid/api/one-fish/status'), peer)).status, 403);
  assert.equal((await handler.fetch(new Request('http://fixture.invalid/api/one-fish/action', { method: 'POST', body: '{}' }), peer)).status, 403);
  const viaHttp = async input => {
    const response = await handler.fetch(new Request('http://fixture.invalid/api/one-fish/action', { method: 'POST', body: JSON.stringify(input), headers: { 'content-type': 'application/json' } }), owner);
    return { status: response.status, value: await response.json() };
  };
  for (const input of [
    { target: 'host', action: 'status' }, { target: 'native', action: 'status' },
    { target: 'tieba', action: 'config.save', args: { patch: { bars: ['Fixture'] } } },
    { target: 'social', action: 'config.patch', args: { patch: { voice: { enabled: false } } } },
    { target: 'social', action: 'douyin.browser.start' }, { target: 'native', action: 'qqbot.connect' },
    { target: 'tieba', action: 'missing' }, { target: 'bridge', action: 'missing' },
    { target: 'missing', action: 'status' }, { target: 'memory', action: 'status', args: [] },
  ]) {
    const http = await viaHttp(input);
    const agent = JSON.parse(await tool.execute(input, ownerExec));
    assert.deepEqual(agent, http.value, `caller mismatch: ${JSON.stringify(input)}`);
    assert.equal(http.status, agent?.ok === false ? 409 : 200);
  }
  if (options?.viaLoader) {
    const actions = [
      { caller: 'http', input: { target: 'memory', action: 'config.patch', args: { patch: { maxRecall: 5 } } } },
      { caller: 'tool', input: { target: 'memory', action: 'config.patch', args: { patch: { memoryChars: 900 } } } },
      { caller: 'http', input: { target: 'native', action: 'weixin.configure', args: { responseTimeoutMs: 63000 } } },
      { caller: 'tool', input: { target: 'native', action: 'qqbot.configure', args: { startupTimeoutMs: 32000 } } },
    ];
    for (const { caller, input } of actions) {
      const result = caller === 'http' ? await viaHttp(input) : { status: 200, value: JSON.parse(await tool.execute(input, ownerExec)) };
      assert.equal(result.status, 200);
      assert.equal(result.value.ok, true, JSON.stringify(result.value));
      assert.equal(result.value.saved, true);
    }
    assert.equal(f.savedConfig.edits.length, 4);
    const persisted = f.savedConfig.current;
    assert.equal(persisted.home, join(f.dir, 'data'));
    assert.deepEqual(persisted.memory, { learningEnabled: false, maxRecall: 5, memoryChars: 900 });
    assert.deepEqual(persisted.native.weixin, { accessPolicy: 'disabled', responseTimeoutMs: 63000 });
    assert.deepEqual(persisted.native.qqbot, { c2cPolicy: 'disabled', groupPolicy: 'disabled', startupTimeoutMs: 32000 });
    const beforeRejectedSave = structuredClone(persisted);
    f.savedConfig.reject = true;
    const rejectedMemory = await viaHttp({ target: 'memory', action: 'config.patch', args: { patch: { maxRecall: 7 } } });
    assert.equal(rejectedMemory.status, 409);
    assert.equal(rejectedMemory.value.error.code, 'CONFIG_SAVE_FAILED');
    const rejectedNative = JSON.parse(await tool.execute({ target: 'native', action: 'weixin.configure', args: { responseTimeoutMs: 99000 } }, ownerExec));
    assert.equal(rejectedNative.ok, false);
    assert.equal(rejectedNative.error.code, 'CONFIG_SAVE_FAILED');
    assert.deepEqual(f.savedConfig.current, beforeRejectedSave);
    assert.equal((await f.controller.action({ target: 'memory', action: 'config.get' })).config.maxRecall, 5);
    assert.equal(f.savedConfig.edits.length, 4);
    f.savedConfig.reject = false;
  }
  const malformed = await handler.fetch(new Request('http://fixture.invalid/api/one-fish/action', { method: 'POST', body: '{' }), owner);
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'INVALID_JSON');
  const wrongShape = await handler.fetch(new Request('http://fixture.invalid/api/one-fish/action', { method: 'POST', body: '[]' }), owner);
  assert.equal(wrongShape.status, 400);
  assert.deepEqual(f.fence.counts, { fetch: 0, timers: 0, processes: 0, model: 0, secretReads: 0 }, 'default Host side effect counters');
  await f.fiber.dispose();
  assert.equal((await f.controller.action({ target: 'host', action: 'status' })).code, 'DISPOSED');
  assert.equal((await handler.fetch(new Request('http://fixture.invalid/api/one-fish/status'), owner)).status, 404);
  for (const service of ['oneFish', ...Object.values(SERVICE_KEYS)]) assert.equal(f.ctx.get(service), undefined, `${service} survived root unload`);
  assert.equal(f.ctx.tools.definitions().some(def => def.name === 'one_fish_control'), false);
  assert.equal(f.fence.pending.size, 0, 'background handles survived unload');
  assert.equal(f.logs.some(event => event.type === 'error'), false, `Host emitted error diagnostics: ${JSON.stringify(f.logs.filter(event => event.type === 'error'))}`);
  assertNoHostErrors(f.logs);
  t.diagnostic(JSON.stringify({ tier: options?.viaLoader ? 'real-dsh-config-loader' : 'sdk-host', children: 5, configSaves: f.savedConfig.edits.length, lifecycleErrors: 0, counters: f.fence.counts, unload: true }));
}

test('root SDK Host: five real child plugins, two callers, async status, failures, owner-only Fetch and unload', async t => verifyCallers(t));
test('root real DSH app-boot Loader: temporary config, five children and unload without GUI or profile', async t => verifyCallers(t, { viaLoader: true }));

test('root controller reports waiting, disabled, async failure, thrown action and empty result honestly', async () => {
  const services = new Map([
    ['oneFishNative', { status: async () => ({ ready: true, channels: {} }), action: async () => { throw new Error('fixture action failed'); } }],
    ['oneFishBridge', { status: async () => { throw new Error('fixture status failed'); }, action: async () => undefined }],
  ]);
  const controller = createController({ get: key => services.get(key) }, { disabled: ['memory'] });
  const status = await controller.status();
  assert.equal(status.components.memory.reason, 'DISABLED');
  assert.equal(status.components.social.reason, 'WAITING_FOR_HOST_SERVICES');
  assert.equal(status.components.native.ready, true);
  assert.equal(status.components.bridge.reason, 'STATUS_FAILED');
  assert.equal((await controller.action({ target: 'social', action: 'status' })).code, 'COMPONENT_NOT_READY');
  assert.equal((await controller.action({ target: 'native', action: 'fixture' })).code, 'ACTION_FAILED');
  assert.equal((await controller.action({ target: 'bridge', action: 'fixture' })).code, 'EMPTY_RESULT');
  controller.dispose();
  assert.equal((await controller.status()).ok, false);
});

test('clean gate replaces home/config/cache paths and fails closed on missing process audits', () => {
  const inherited = { PATH: '/fixture/bin', HOME: '/fixture/old-home', USERPROFILE: '/fixture/old-user', DSH_PROFILE: 'old', DSH_PROFILE_DIR: '/fixture/profile', DSH_INSTALL_DIR: '/fixture/runtime', DSH_HOME: '/fixture/old-dsh', NODE_PATH: '/fixture/old-modules', NODE_OPTIONS: '--import=/fixture/old.mjs', PNPM_HOME: '/fixture/old-pnpm', HTTP_PROXY: 'http://fixture.invalid', TOKEN: 'FIXTURE_TOKEN' };
  const before = structuredClone(inherited);
  const environment = createCleanEnvironment('/fixture/clean', inherited);
  assert.deepEqual(inherited, before);
  for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_INSTALL_DIR', 'NODE_PATH', 'NODE_OPTIONS', 'TOKEN', 'HTTP_PROXY']) assert.equal(environment[key], undefined, key);
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'DSH_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'NPM_CONFIG_USERCONFIG', 'NPM_CONFIG_GLOBALCONFIG', 'NPM_CONFIG_CACHE', 'PNPM_HOME']) assert.ok(environment[key].startsWith('/fixture/clean/'), key);
  const audit = { pid: 101, preloadLoaded: true, networkAttempts: [], oldPluginAttempts: [], outsidePackageImports: [], outsideFileImports: [] };
  assert.equal(summarizeAudits([], []).complete, false);
  assert.equal(summarizeAudits([], [101]).complete, false);
  assert.deepEqual(summarizeAudits([audit], [101, 102]).missingPids, [102]);
  assert.equal(summarizeAudits([audit], [101], [{ file: 'process-102.json', message: 'fixture malformed JSON' }]).complete, false);
  assert.equal(summarizeAudits([{ ...audit, preloadLoaded: false }], [101]).complete, false);
  assert.equal(summarizeAudits([audit], [101]).complete, true);
  const worker = { ...audit, pid: 102, parentPid: 101, entry: '/fixture/root.test.mjs' };
  const testStage = { pid: 101, testFiles: ['/fixture/root.test.mjs'] };
  assert.equal(summarizeAudits([worker], [testStage]).complete, true);
  assert.equal(summarizeAudits([{ ...worker, parentPid: 999 }], [testStage]).complete, false);
  assert.equal(summarizeAudits([worker], [{ ...testStage, testFiles: ['/fixture/missing.test.mjs'] }]).complete, false);
});

test('clean gate strict dependency scan rejects missing declared production packages', async t => {
  const dir = mkdtempSync(join(process.env.ONE_FISH_TEST_TEMP || tmpdir(), 'one-fish-strict-dependency-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const subdir of ['memory', 'channels', 'client', 'licenses']) mkdirSync(join(dir, subdir));
  const license = 'Synthetic fixture copyright. Permission is granted to reproduce this isolated regression fixture.';
  const files = { 'index.js': "import '@fixture/missing-one-fish';\n", 'control.js': 'export const fixture=true;', 'paths.js': 'export const fixture=true;', 'README.md': '# Synthetic fixture', 'LICENSE': license, 'THIRD-PARTY-NOTICES.md': license, 'pnpm-lock.yaml': 'lockfileVersion: 9.0\n' };
  for (let i = 0; i < 5; i++) files['licenses/' + i + '.txt'] = license;
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@fixture/strict-one-fish', version: '1.0.0', type: 'module', files: Object.keys(files).concat(['licenses']), dependencies: { '@fixture/missing-one-fish': '1.0.0' } }));
  const loose = await verifyIndependence({ root: dir });
  assert.equal(loose.ok, true, JSON.stringify(loose.problems));
  assert.ok(loose.warnings.some(item => item.code === 'DEPENDENCY_NOT_INSTALLED'));
  const strict = await verifyIndependence({ root: dir, requireInstalled: true });
  assert.equal(strict.ok, false);
  assert.ok(strict.problems.some(item => item.code === 'RUNTIME_DEPENDENCY_NOT_INSTALLED'));
  assert.equal(strict.requireInstalled, true);
});

test('clean gate real preload audits network APIs, old plugins and escaped file/package imports', t => {
  const sandbox = mkdtempSync(join(process.env.ONE_FISH_TEST_TEMP || tmpdir(), 'one-fish-fence-self-test-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  for (const subdir of ['package', 'audit', 'home', 'tmp', 'outside/node_modules/fixture']) mkdirSync(join(sandbox, subdir), { recursive: true });
  const preload = join(sandbox, 'network-fence.mjs'); writeFileSync(preload, fenceSource);
  const outsidePackage = join(sandbox, 'outside/node_modules/fixture/index.mjs');
  writeFileSync(outsidePackage, 'throw new Error("FIXTURE_MUST_NOT_LOAD");');
  const source = `import assert from 'node:assert/strict';import net from 'node:net';import tls from 'node:tls';import http from 'node:http';import https from 'node:https';import dns from 'node:dns';import dgram from 'node:dgram';import {homedir} from 'node:os';import {pathToFileURL} from 'node:url';assert.equal(homedir(),process.env.HOME);for(const key of ['DSH_PROFILE','DSH_PROFILE_DIR','DSH_INSTALL_DIR','NODE_PATH'])assert.equal(process.env[key],undefined);for(const call of [()=>fetch('https://fixture.invalid'),()=>net.connect(1,'fixture.invalid'),()=>tls.connect(1,'fixture.invalid'),()=>http.get('http://fixture.invalid'),()=>https.get('https://fixture.invalid'),()=>dgram.createSocket('udp4'),()=>dns.resolveTxt('fixture.invalid'),()=>dns.reverse('192.0.2.1'),()=>new dns.Resolver().resolveSrv('fixture.invalid'),()=>new dns.promises.Resolver().resolveMx('fixture.invalid')])assert.throws(call,/CLEAN_PLATFORM_NETWORK_FORBIDDEN/);await assert.rejects(import('dsh-shared-mind'),/CLEAN_OLD_PLUGIN_FORBIDDEN/);await assert.rejects(import(pathToFileURL(process.execPath).href),/CLEAN_FILE_IMPORT_OUTSIDE_SANDBOX/);await assert.rejects(import(process.env.ONE_FISH_OUTSIDE_PACKAGE),/CLEAN_DEPENDENCY_OUTSIDE_PACKAGE/);console.log('CLEAN_FENCE_OK');`;
  const child = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: join(sandbox, 'package'), encoding: 'utf8', timeout: 10000,
    env: { ...createCleanEnvironment(sandbox), ONE_FISH_CLEAN_ROOT: join(sandbox, 'package'), ONE_FISH_CLEAN_SANDBOX: sandbox, ONE_FISH_AUDIT_DIR: join(sandbox, 'audit'), ONE_FISH_OUTSIDE_PACKAGE: pathToFileURL(outsidePackage).href, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href },
  });
  assert.equal(child.status, 0, child.stdout + child.stderr + String(child.error || ''));
  assert.match(child.stdout, /CLEAN_FENCE_OK/);
  const audit = JSON.parse(readFileSync(join(sandbox, 'audit', 'process-' + child.pid + '.json'), 'utf8'));
  assert.equal(audit.preloadLoaded, true);
  assert.equal(audit.networkAttempts.length, 10);
  assert.equal(audit.oldPluginAttempts.length, 1);
  assert.equal(audit.outsideFileImports.length, 1);
  assert.equal(audit.outsidePackageImports.length, 1);
});
