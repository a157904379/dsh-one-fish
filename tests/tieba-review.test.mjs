import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { apply } from '../channels/tieba/index.js'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../channels/tieba')
function fixture(t) {
  const home = fs.mkdtempSync(path.join(root, '.review-test-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const routes = [], effects = []
  const ctx = { tools: { register: () => () => {} }, get: () => null, provide() {}, effect(fn) { const off = fn(); if (typeof off === 'function') effects.push(off); return off }, inject(_names, fn) { return fn(ctx) }, webServer: { register(route) { routes.push(route); return () => {} } } }
  t.after(() => { for (const off of effects.reverse()) off() })
  return { home, ctx, routes }
}

test('initial apply and all status/config/capability actions register zero raw HTTP and execute zero processes', async t => {
  const f = fixture(t)
  let spawned = 0
  const spawn = childProcess.spawn, exec = childProcess.execFileSync
  childProcess.spawn = () => { spawned++; throw new Error('unexpected process') }
  childProcess.execFileSync = () => { spawned++; throw new Error('unexpected process') }
  syncBuiltinESMExports()
  try {
    const service = apply(f.ctx, { home: f.home })
    service.status(); service.actions(); service.capabilities()
    for (const action of ['status', 'actions', 'capabilities', 'config.get', 'tieba_settings', 'tieba_run_status']) assert.notEqual((await service.action(action)).ok, false)
    const actions = (await service.action('actions')).actions
    assert.ok(actions.find(x => x.action === 'cookie.set').parameters.cookie)
    assert.equal(f.routes.length, 0, 'no owner-authentication bypass through a legacy prefix')
    assert.equal(spawned, 0)
    assert.equal(fs.existsSync(path.join(f.home, 'tieba')), false)
  } finally { childProcess.spawn = spawn; childProcess.execFileSync = exec; syncBuiltinESMExports() }
})

test('status cleans lastRound metadata and never returns model body', async t => {
  const f = fixture(t)
  const service = apply(f.ctx, { home: f.home, runModelRound: async () => ({ ok: false, code: f.home + '/result BDUSS=fixture-secret', result: 'private-model-body' }) })
  await service.action('run', { confirm: true })
  const result = service.status()
  assert.equal(result.lastRound.ok, false)
  assert.deepEqual(Object.keys(result.lastRound).sort(), ['at', 'code', 'ok', 'roundId'])
  const text = JSON.stringify(result)
  assert.equal(text.includes(f.home), false)
  assert.equal(text.includes('fixture-secret'), false)
  assert.equal(text.includes('private-model-body'), false)
})

test('disabled channel still exposes capabilities and validates action args', async t => {
  const f = fixture(t), service = apply(f.ctx, { home: f.home, enabled: false })
  assert.ok((await service.action('capabilities')).actions.length > 39)
  assert.equal((await service.action('config.save', { patch: [] })).code, 'INVALID_ARGS')
  assert.equal((await service.action('tieba_list', { kw: 'fixture' })).code, 'DISABLED')
})
