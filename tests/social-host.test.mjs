import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, inject } from '../channels/social/index.js';

const root = fileURLToPath(new URL('../channels/social/', import.meta.url));
function fixture(t) {
  const parent = join(root, '.test-tmp'); mkdirSync(parent, { recursive: true });
  const home = mkdtempSync(join(parent, 'host-'));
  const effects = [], routes = [], tools = new Map(), services = new Map();
  const events = new Map();
  const ctx = {
    webServer: { register(def) { routes.push(def); return () => routes.splice(routes.indexOf(def), 1); } },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name); }, definitions() { return [...tools.values()]; }, guard() { return () => {}; } },
    agents: { list() { return []; } }, workspaceRegistry: { list() { return []; } },
    systemPrompt: { section() { return () => {}; }, context() { return () => {}; } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect(setup) { const off = setup(); if (typeof off === 'function') effects.push(off); return off; },
    on(name, callback) { const handlers = events.get(name) || new Set(); events.set(name, handlers); handlers.add(callback); const off = () => handlers.delete(callback); effects.push(off); return off; },
    provide(key, value) { services.set(key, value); const off = () => services.delete(key); effects.push(off); return off; },
    get(key) { return services.get(key) || this[key]; },
  };
  const dispose = async () => { for (const off of effects.splice(0).reverse()) { try { await off(); } catch {} } };
  t.after(async () => { await dispose(); rmSync(home, { recursive: true, force: true }); });
  services.set('oneFishMind', { active: true, personaText() { return 'Synthetic shared persona'; }, decorateSocialPrompt(prompt) { return prompt; } });
  return { home, ctx, routes, tools, services, dispose };
}
function forbidSideEffects() {
  let network = 0, timers = 0, processes = 0; const traces = [];
  const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
  globalThis.fetch = () => { network++; throw new Error('Synthetic test forbids network'); };
  globalThis.setTimeout = globalThis.setInterval = () => { timers++; throw new Error('Unexpected default background timer'); };
  const originalProcess = {};
  for (const key of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync']) { originalProcess[key] = childProcess[key]; childProcess[key] = () => { processes++; traces.push(new Error('Unexpected ' + key).stack); throw new Error('Unexpected process'); }; }
  syncBuiltinESMExports();
  return { counts: () => ({ network, timers, processes }), traces, restore() { Object.assign(globalThis, saved); Object.assign(childProcess, originalProcess); syncBuiltinESMExports(); } };
}

test('full source host applies offline with zero network/processes/timers and keeps routes private', async t => {
  const f = fixture(t), fence = forbidSideEffects(), beforeEnvironment = JSON.stringify(process.env);
  try {
    const social = await apply(f.ctx, { home: f.home });
    assert.equal(f.services.get('oneFishSocial'), social);
    assert.equal(social.status().ready, true); assert.equal(social.status().networkEnabled, false);
    assert.equal(social.status().backgroundEnabled, false);
    assert.deepEqual(fence.counts(), { network: 0, timers: 0, processes: 0 }, fence.traces.join('\n'));
    assert.equal(JSON.stringify(process.env), beforeEnvironment);
    const state = await social.action('request', { method: 'GET', path: '/channels/state' });
    assert.equal(state.ok, true, JSON.stringify(state));
    const blocked = await social.action('douyin.browser.start');
    assert.equal(blocked.status, 409); assert.equal(blocked.code, 'SOCIAL_OFFLINE');
    assert.equal((await social.action('background.set', { enabled: true })).code, 'SOCIAL_OFFLINE');
    const config = await social.action('config.patch', { patch: { qq: { enabled: true }, douyin: { enabled: true }, networkEnabled: true, home: 'ignored' } });
    assert.equal(config.ok, true); assert.equal(social.status().networkEnabled, false);
    assert.equal((await social.action('request', { method: 'POST', path: '/storage/datadir', body: { dir: 'ignored' } })).code, 'UNIFIED_PATH_REQUIRED');
    assert.equal((await social.action('request', { method: 'POST', path: '/update/apply' })).code, 'UNIFIED_UPDATE_REQUIRED');
    assert.equal((await social.action('online.set', { enabled: 'true' })).code, 'INVALID_ARGS');
    assert.equal((await social.action('config.patch', { patch: [] })).code, 'INVALID_ARGS');
    assert.equal((await social.action('request', { path: '//elsewhere' })).code, 'INVALID_REQUEST');
    assert.equal(f.routes.length, 0); assert.equal(inject.includes('webServer'), false);
    assert.ok(f.tools.has('recall')); assert.ok(f.tools.has('remember'));
    assert.ok(existsSync(join(f.home, 'social', 'soul.db')));
    assert.equal(existsSync(join(f.home, 'one-fish')), false);
    await f.dispose(); assert.equal(social.status().ready, false);
    assert.equal((await social.action('config.get')).code, 'SOCIAL_NOT_READY');
    assert.equal(f.services.has('oneFishSocial'), false);
    assert.deepEqual(fence.counts(), { network: 0, timers: 0, processes: 0 }, fence.traces.join('\n'));
  } finally { fence.restore(); }
});

test('explicit dataDir beats persisted legacy paths and config saves retain offline controls', async t => {
  const f = fixture(t), fence = forbidSideEffects();
  const dataDir = join(f.home, 'explicit'), trap = join(f.home, 'legacy');
  mkdirSync(dataDir); mkdirSync(trap);
  writeFileSync(join(trap, 'marker.txt'), 'Synthetic migration trap');
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ networkEnabled: true, backgroundEnabled: true, dataDir: trap, dataDirActive: trap }));
  try {
    // No webServer is needed; all embedded handlers are captured privately.
    delete f.ctx.webServer;
    const social = await apply(f.ctx, { home: f.home, dataDir });
    assert.ok(existsSync(join(dataDir, 'soul.db')));
    assert.equal(existsSync(join(trap, 'soul.db')), false);
    await social.action('config.patch', { patch: { voice: { enabled: false } } });
    assert.equal(social.status().networkEnabled, false); assert.equal(social.status().backgroundEnabled, false);
    assert.equal(readFileSync(join(trap, 'marker.txt'), 'utf8'), 'Synthetic migration trap');
    assert.deepEqual(fence.counts(), { network: 0, timers: 0, processes: 0 }, fence.traces.join('\n'));
  } finally { fence.restore(); }
});

test('explicit online/background controls are idempotent and offline shutdown clears all jobs', async t => {
  const f = fixture(t), pending = new Set(); let allocated = 0, network = 0;
  const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval };
  globalThis.fetch = () => { network++; throw new Error('Synthetic test forbids network'); };
  globalThis.setTimeout = globalThis.setInterval = () => { allocated++; const id = { unref() {}, ref() {} }; pending.add(id); return id; };
  globalThis.clearTimeout = globalThis.clearInterval = id => pending.delete(id);
  try {
    const social = await apply(f.ctx, { home: f.home, qq: { enabled: false }, bili: { enabled: false }, douyin: { enabled: false }, embedding: { enabled: false } });
    assert.equal(allocated, 0);
    assert.equal((await social.action('online.set', { enabled: true })).networkEnabled, true);
    await social.action('config.patch', { patch: { voice: { enabled: false } } });
    assert.equal(social.status().networkEnabled, true);
    const background = await social.action('background.set', { enabled: true });
    assert.equal(background.ok, true); assert.equal(background.backgroundEnabled, true);
    assert.ok(pending.size > 0);
    const firstAllocation = allocated;
    await social.action('background.set', { enabled: true });
    assert.equal(allocated, firstAllocation);
    await social.action('online.set', { enabled: false });
    assert.equal(social.status().networkEnabled, false); assert.equal(social.status().backgroundEnabled, false);
    assert.equal(pending.size, 0);
    await social.action('online.set', { enabled: false });
    assert.equal(allocated, firstAllocation);
    await f.dispose(); assert.equal(pending.size, 0); assert.equal(network, 0);
  } finally { Object.assign(globalThis, saved); }
});
