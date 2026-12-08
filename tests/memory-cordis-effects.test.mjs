import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as memory from '../memory/index.js';
import * as native from '../channels/native/index.js';
import * as bridge from '../channels/bridge/index.js';

// Use the same installed Cordis implementation as this project's declared SDKs.
// No resolver hooks, external installation anchors or running profile are used.
const own = createRequire(import.meta.url);
const dependencyRoot = realpathSync(new URL('../node_modules/', import.meta.url)) + sep;
const inOwnTree = file => {
  assert.ok(realpathSync(file).startsWith(dependencyRoot), `SDK_OUTSIDE_PROJECT: ${file}`);
  return file;
};
const cli = createRequire(inOwnTree(own.resolve('@deepseek-ai/dsh/package.json')));
const { Context } = await import(pathToFileURL(inOwnTree(own.resolve('@deepseek-ai/cordis'))).href);
const { ToolsService } = await import(pathToFileURL(inOwnTree(own.resolve('@deepseek-ai/dsh-tools'))).href);
const { default: SystemPrompt } = await import(pathToFileURL(inOwnTree(cli.resolve('@deepseek-ai/dsh-system-prompt'))).href);
const modules = [
  { plugin: memory, service: 'oneFishMind', aliases: ['sharedMind'] },
  { plugin: native, service: 'oneFishNative', aliases: ['oneFishWeixin', 'oneFishQqbot'] },
  { plugin: bridge, service: 'oneFishBridge', aliases: ['sharedMindBridgeTransport'] },
];

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'one-fish-module-effects-'));
  const ctx = new Context(); const errors = [];
  ctx.logger.exporter({ levels: { default: 4 }, export: event => {
    if (event.type === 'error') errors.push(event.args.map(String).join(' '));
  } });
  const counters = { fetch: 0, timers: 0, model: 0, secretReads: 0 };
  const unexpected = () => { throw new Error('UNEXPECTED_MODULE_FIXTURE_OPERATION'); };
  const secretRead = () => { counters.secretReads++; throw new Error('REAL_CREDENTIAL_READ_FORBIDDEN'); };
  for (const [key, value] of Object.entries({
    agents: { list: () => [], get: () => undefined, create: unexpected },
    sessions: { list: () => [], get: () => undefined },
    agentDefaultModel: { currentSelection: () => null }, agentPresets: { list: () => [] },
    approval: { request: unexpected }, attachments: {}, commands: { register: () => () => {} },
    credentials: { describe: async () => ({ configured: false, writable: true }), resolve: secretRead, readRecord: secretRead, modifyRecord: unexpected },
    llm: { listProviders: () => [], stream: () => { counters.model++; throw new Error('MODEL_FORBIDDEN'); } },
    permissionPresets: { list: () => [] }, sessionPersistence: { list: async () => [], load: unexpected },
    sessionQuery: { list: async () => [] },
  })) ctx.provide(key, value);
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
  await ctx.plugin(ToolsService);
  const saved = Object.fromEntries(['fetch','setTimeout','setInterval','clearTimeout','clearInterval'].map(key => [key, globalThis[key]]));
  const handles = new Set();
  globalThis.fetch = () => { counters.fetch++; throw new Error('PLATFORM_NETWORK_FORBIDDEN'); };
  const allocate = () => { counters.timers++; const value = { ref() { return value; }, unref() { return value; } }; handles.add(value); return value; };
  globalThis.setTimeout = globalThis.setInterval = allocate;
  globalThis.clearTimeout = globalThis.clearInterval = value => handles.delete(value);
  t.after(async () => {
    try { await ctx.fiber.dispose(); assert.deepEqual(errors, [], 'unexpected Cordis lifecycle error logs'); }
    finally { Object.assign(globalThis, saved); rmSync(home, { recursive: true, force: true }); }
  });
  return { home, ctx, counters, handles, errors };
}

async function verifyService(f, spec, service) {
  assert.equal(typeof service, 'function', 'plugin returns a callable Cordis disposer');
  for (const method of ['status', 'action', 'dispose']) assert.equal(typeof service[method], 'function', method);
  assert.equal(f.ctx.get(spec.service), service);
  for (const alias of spec.aliases) assert.ok(f.ctx.get(alias), alias);
  if (spec.plugin === memory) {
    assert.equal(service, f.ctx.get('sharedMind')); assert.equal(service.active, true);
    assert.equal(service.status().learningEnabled, false);
    assert.equal(await service.authorizeManagement(), false);
    assert.equal((await service.action('learning.run')).error.code, 'LEARNING_DISABLED');
    assert.equal(f.ctx.tools.definitions().filter(x => x.name.startsWith('shared_mind_')).length, 10);
  } else if (spec.plugin === native) {
    const status = await service.status(); assert.equal(status.mounted, true); assert.equal(status.defaultOffline, true);
    for (const channel of Object.values(status.channels)) assert.equal(channel.connected, false);
    assert.equal((await f.ctx.get('oneFishWeixin').action('qqbot.connect')).error.code, 'UNKNOWN_NATIVE_ACTION');
  } else {
    const status = await service.status(); assert.equal(status.state, 'offline'); assert.equal(status.autoStart, false);
    assert.deepEqual(status.slots, []); assert.equal((await service.action('list')).ok, true);
  }
  assert.deepEqual(f.counters, { fetch: 0, timers: 0, model: 0, secretReads: 0 });
}

async function verifyDisposed(f, spec, service, bindingsRemoved = true) {
  await service(); await service.dispose();
  if (spec.plugin === memory) {
    assert.equal(service.active, false); assert.equal(service.status().state, 'disposed');
    assert.equal(await service.authorizeManagement(), false);
    assert.equal((await service.action('sync')).error.code, 'SERVICE_DISPOSED');
    assert.equal(f.ctx.tools.definitions().some(x => x.name.startsWith('shared_mind_')), false);
  } else if (spec.plugin === native) {
    assert.equal((await service.status()).mounted, false);
    assert.equal((await service.action('status')).error.code, 'SERVICE_DISPOSED');
  } else {
    assert.equal((await service.status()).state, 'disposed');
    assert.equal((await service.action('list')).error.code, 'DISPOSED');
  }
  if (bindingsRemoved) for (const key of [spec.service, ...spec.aliases]) assert.equal(f.ctx.get(key), undefined, `${key} survived owning scope`);
  assert.equal(f.handles.size, 0); assert.deepEqual(f.errors, []);
}

for (const spec of modules) {
  test(`${spec.plugin.name} activates, unloads and reloads through real Cordis plugin fibers`, async t => {
    const f = await fixture(t);
    for (let cycle = 0; cycle < 2; cycle++) {
      const fiber = f.ctx.plugin(spec.plugin, { home: f.home });
      await fiber.await(); assert.equal(fiber.state, 2, 'child must be ACTIVE after awaiting startup');
      const service = f.ctx.get(spec.service); await verifyService(f, spec, service);
      await fiber.dispose(); await verifyDisposed(f, spec, service);
    }
    t.diagnostic(JSON.stringify({ plugin: spec.plugin.name, mode: 'real-cordis-plugin', cycles: 2, counters: f.counters, errorLogs: f.errors.length, unload: true }));
  });

  test(`${spec.plugin.name} direct apply is a valid real Cordis Effect with scope-owned cleanup`, async t => {
    const f = await fixture(t); let service;
    const off = f.ctx.effect(() => {
      service = spec.plugin.apply(f.ctx, { home: f.home });
      return service;
    }, `${spec.plugin.name}: direct apply`);
    await verifyService(f, spec, service);
    await off(); await off(); await verifyDisposed(f, spec, service, false);
    // ctx.provide() belongs to the context's fiber, independently of this outer
    // effect. Its bindings are removed when that real owning scope unloads.
    await f.ctx.fiber.dispose();
    for (const key of [spec.service, ...spec.aliases]) assert.equal(f.ctx.get(key), undefined, `${key} survived owning fiber`);
    assert.deepEqual(f.errors, []);
    t.diagnostic(JSON.stringify({ plugin: spec.plugin.name, mode: 'real-cordis-effect', counters: f.counters, errorLogs: f.errors.length, unload: true }));
  });
}

test('the installed real Cordis Effect validator rejects an ordinary service object', async t => {
  const f = await fixture(t);
  assert.throws(() => f.ctx.effect(() => ({ status() {} })), /Invalid effect/);
});
