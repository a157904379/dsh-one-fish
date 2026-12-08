import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../channels/tieba/index.js'
import { createRuntime, withRuntime, dataDir, sharedDir } from '../channels/tieba/lib/runtime.mjs'
import { runRound } from '../channels/tieba/lib/runner.mjs'

const root = fileURLToPath(new URL('../channels/tieba/', import.meta.url))
function fixture(t, config = {}) {
  const home = fs.mkdtempSync(path.join(root, '.runner-test-')), effects = [], services = new Map()
  const ctx = {
    tools: { register() { return () => {} } },
    provide(key, service) { services.set(key, service) }, get: key => services.get(key),
    effect(setup) { const off = setup(); if (typeof off === 'function') effects.push(off); return off },
  }
  const dispose = () => { for (const off of effects.splice(0).reverse()) off() }
  const service = apply(ctx, { home, ...config })
  t.after(() => { dispose(); fs.rmSync(home, { recursive: true, force: true }) })
  return { home, service, services, dispose }
}

test('root paths and explicit directory overrides are deterministic', () => {
  const rt = createRuntime({ home: '/synthetic/root' })
  withRuntime(rt, () => { assert.equal(dataDir(), '/synthetic/root/tieba'); assert.equal(sharedDir(), '/synthetic/root/shared') })
  const alternate = createRuntime({ home: '/synthetic/root', dataDir: '/synthetic/t', sharedDir: '/synthetic/s' })
  withRuntime(alternate, () => { assert.equal(dataDir(), '/synthetic/t'); assert.equal(sharedDir(), '/synthetic/s') })
  const defaults = createRuntime()
  assert.equal(defaults.home, path.resolve(process.env.DSH_HOME || path.join(process.env.HOME, '.dsh'), 'one-fish'))
})

test('injected synthetic runner receives shared context and scoped actions; run status and quota share lifecycle', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  let observed, calls = 0
  const f = fixture(t, { runModelRound: async input => {
    calls++; observed = input
    const persona = await input.action('tieba_persona')
    assert.equal(persona.sharedContext, 'Synthetic unified persona')
    const report = await input.action('tieba_report_write', { content: 'Synthetic runner fixture report' })
    assert.equal(report.ok, true)
    started.resolve()
    await release.promise
    return { ok: true, code: 'FIXTURE_DONE' }
  } })
  f.services.set('sharedMind', { personaText: () => 'Legacy fixture' })
  f.services.set('oneFishMind', { socialContext: () => 'Synthetic unified persona' })
  const pending = f.service.action('run', { confirm: true })
  await started.promise
  assert.equal(f.service.status().running, true)
  assert.equal((await f.service.action('tieba_run_status')).running, true)
  assert.equal((await f.service.action('run', { confirm: true })).code, 'ROUND_RUNNING')
  assert.equal(calls, 1)
  assert.deepEqual(observed.source, { kind: 'tieba', platform: 'tieba', audience: 'public', feature: 'round' })
  assert.ok(observed.signal instanceof AbortSignal)
  assert.ok(observed.prompt.includes('Synthetic unified persona'))
  const statePath = path.join(f.home, 'tieba', 'state.json')
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert.equal(String(state.round.id), observed.roundId); assert.equal(state.round.replies, 0)
  release.resolve()
  assert.equal((await pending).code, 'FIXTURE_DONE')
  assert.equal(f.service.status().running, false)
  assert.equal(f.service.status().lastRound.ok, true)
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).round, null)
  assert.equal((await observed.action('tieba_report_write', { content: 'late write' })).code, 'ROUND_CLOSED')
  assert.equal((await f.service.action('tieba_report_read', { latest: true })).text, 'Synthetic runner fixture report')
})

test('empty runner result is explicit failure, not simulated model completion', async t => {
  const f = fixture(t, { runModelRound: async () => undefined })
  const result = await f.service.action('run', { confirm: true })
  assert.equal(result.ok, false); assert.equal(result.code, 'RUNNER_INVALID_RESULT')
  assert.equal(f.service.status().lastRound.ok, false)
  assert.equal(f.service.status().lastRound.code, 'RUNNER_INVALID_RESULT')
})

test('runner exception records failure without exposing injected exception text', async t => {
  const f = fixture(t, { runModelRound: async () => { throw new Error('BDUSS=fixture-secret private fixture') } })
  const result = await f.service.action('run', { confirm: true })
  assert.equal(result.code, 'RUNNER_FAILED')
  assert.equal(f.service.status().lastRound.code, 'RUNNER_FAILED')
  assert.equal(JSON.stringify(result).includes('fixture-secret'), false)
})

test('stop aborts a pending synthetic runner and closes late local writes', async t => {
  const started = Promise.withResolvers(); let observed
  const f = fixture(t, { runModelRound: async input => { observed = input; started.resolve(); return new Promise(() => {}) } })
  const pending = f.service.action('run', { confirm: true })
  await started.promise
  assert.equal((await f.service.action('stop')).ok, true)
  assert.equal((await pending).code, 'ROUND_ABORTED')
  assert.equal(observed.signal.aborted, true)
  assert.equal(f.service.status().running, false)
  assert.equal((await observed.action('tieba_report_write', { content: 'late aborted write' })).code, 'ROUND_CLOSED')
  assert.equal(fs.existsSync(path.join(f.home, 'tieba', 'reports')), false)
})

test('unload aborts the runner and invalidates both service and captured round actions', async t => {
  const started = Promise.withResolvers(); let observed
  const f = fixture(t, { runModelRound: async input => { observed = input; started.resolve(); return new Promise(() => {}) } })
  const pending = f.service.action('run', { confirm: true })
  await started.promise
  f.dispose()
  assert.equal((await pending).code, 'ROUND_ABORTED')
  assert.equal(f.service.status().ready, false)
  assert.equal((await f.service.action('config.get')).code, 'DISPOSED')
  assert.equal((await observed.action('config.get')).code, 'ROUND_CLOSED')
})

test('runner deadline aborts even when an injected fixture ignores its signal', async t => {
  const f = fixture(t); let signal
  const rt = createRuntime({ home: f.home, action: () => ({ ok: true }), runModelRound: async input => { signal = input.signal; return new Promise(() => {}) } })
  const keepAlive = setTimeout(() => {}, 1000)
  t.after(() => clearTimeout(keepAlive))
  const result = await withRuntime(rt, () => runRound({ timeoutMs: 100 }))
  assert.equal(result.code, 'ROUND_ABORTED'); assert.equal(signal.aborted, true)
  assert.equal(rt.runner.current, null); assert.equal(rt.runner.completed.code, 'ROUND_ABORTED')
})

test('private captured collect route remains callable without a web server', async t => {
  const f = fixture(t)
  const result = await f.service.action('collect')
  assert.equal(result.ok, true); assert.deepEqual(result.bars, [])
  assert.ok(fs.readdirSync(path.join(f.home, 'tieba', 'reports')).some(file => /^raw-.*\.json$/.test(file)))
})

test('explicit shared service injection works without any context service', async t => {
  const f = fixture(t, { getSharedMind: () => ({ personaText: () => 'Explicit synthetic persona' }) })
  assert.equal((await f.service.action('tieba_persona')).sharedContext, 'Explicit synthetic persona')
})

test('private request preserves former UI resources and reuses account/model controls', async t => {
  const f = fixture(t)
  assert.equal((await f.service.action('request', { method: 'GET', path: '/status' })).modelRunner, false)
  assert.ok((await f.service.action('request', { method: 'GET', path: '/actions' })).actions.find(x => x.action === 'cookie.set').parameters.cookie)
  assert.equal((await f.service.action('request', { method: 'POST', path: '/config', body: { bars: ['fixture-bar'] } })).ok, true)
  assert.deepEqual((await f.service.action('config.get')).cfg.bars, ['fixture-bar'])
  assert.equal((await f.service.action('request', { method: 'GET', path: '/images' })).ok, true)
  assert.equal((await f.service.action('request', { method: 'GET', path: '/diary?scope=private' })).code, 'CONFIRM_REQUIRED')
  assert.equal((await f.service.action('request', { method: 'POST', path: '/run-headless', body: { confirm: true } })).code, 'RUNNER_UNAVAILABLE')
  assert.equal((await f.service.action('request', { method: 'GET', path: '//fixture' })).code, 'INVALID_REQUEST')
  const credential = 'X'.repeat(190)
  assert.equal((await f.service.action('request', { method: 'POST', path: '/cookie', body: { cookie: credential } })).ok, true)
  assert.equal(f.service.status().hasCredential, true)
});
