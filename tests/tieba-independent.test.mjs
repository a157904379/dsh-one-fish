import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as moduleUnderTest from '../channels/tieba/index.js'
import { createRuntime, withRuntime, dataDir } from '../channels/tieba/lib/runtime.mjs'
import { parseList, parseThread } from '../channels/tieba/lib/tieba.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../channels/tieba')
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(root, '.test-data-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function context() {
  const services = new Map(), tools = new Map(), effects = [], routes = []
  const ctx = {
    tools: { register(spec) { tools.set(spec.name, spec); return () => tools.delete(spec.name) } },
    provide(name, value) { services.set(name, value) },
    get(name) { return services.get(name) },
    effect(fn) { const off = fn(); if (typeof off === 'function') effects.push(off); return off },
    inject(names, fn) { if (names.includes('webServer')) return fn(ctx) },
    webServer: { register(spec) { routes.push(spec); return () => routes.splice(routes.indexOf(spec), 1) } },
  }
  services.set('oneFishMind', { socialContext: () => '共享人格测试文本', personaText: () => '同一条鱼' })
  return { ctx, services, tools, routes, dispose() { for (const off of effects.splice(0).reverse()) off() } }
}

test('default apply starts no timer and writes no runtime files; owns service and unified route', t => {
  const home = fixture(t), c = context()
  const before = { ...process.env }, interval = globalThis.setInterval
  globalThis.setInterval = () => { throw new Error('unexpected startup interval') }
  try {
    const service = moduleUnderTest.apply(c.ctx, { home })
    assert.equal(moduleUnderTest.name, 'one-fish-tieba')
    assert.equal(c.services.get('oneFishTieba'), service)
    assert.equal(c.routes.length, 0, 'root authenticated action owns all external HTTP')
    assert.equal(fs.existsSync(path.join(home, 'tieba')), false)
    const status = service.status()
    assert.equal(status.ok, true)
    assert.equal(status.modelRunner, false)
    assert.deepEqual(status.automatic, { run: false, sign: false, network: false, reply: false })
    assert.equal(status.hasCredential, false)
    assert.equal(status.tools, 39)
    assert.equal(fs.existsSync(path.join(home, 'tieba')), false)
    assert.equal(JSON.stringify({ ...process.env }), JSON.stringify(before), 'Environment values changed')
    c.dispose()
    assert.equal(c.tools.size, 0)
    assert.equal(c.routes.length, 0)
  } finally { globalThis.setInterval = interval }
})

test('actions contain source capabilities and explicit model-run failure', async t => {
  const c = context(), service = moduleUnderTest.apply(c.ctx, { home: fixture(t), registerTools: false })
  t.after(() => c.dispose())
  const actions = service.actions()
  assert.deepEqual(service.capabilities().actions, actions)
  assert.deepEqual((await service.action('capabilities')).actions, actions)
  assert.ok(actions.find(x => x.action === 'cookie.set').parameters.cookie)
  assert.ok(actions.find(x => x.action === 'tieba_reply').parameters.properties.confirm)
  assert.ok(actions.find(x => x.action === 'tieba_thread'))
  assert.ok(actions.find(x => x.action === 'tieba_style_observe'))
  assert.equal((await service.action('run', { confirm: true })).code, 'RUNNER_UNAVAILABLE')
  assert.equal((await service.action('tieba_run_round', { confirm: true })).code, 'RUNNER_UNAVAILABLE')
  assert.equal((await service.action('missing')).code, 'UNKNOWN_ACTION')
  assert.equal((await service.action('tieba_reply', { content: '测试回复', confirm: false })).ok, false)
})

test('two instances keep config/credential paths isolated and never modify process.env', async t => {
  const a = context(), b = context(), dir = fixture(t)
  const sa = moduleUnderTest.apply(a.ctx, { dataDir: path.join(dir, 'A'), home: path.join(dir, 'homeA') })
  const sb = moduleUnderTest.apply(b.ctx, { dataDir: path.join(dir, 'B'), home: path.join(dir, 'homeB') })
  t.after(() => { a.dispose(); b.dispose() })
  await Promise.all([
    sa.action('config.save', { patch: { bars: ['测试甲'], autoSign: true, autoReply: false } }),
    sb.action('config.save', { patch: { bars: ['测试乙'], autoReply: false } }),
  ])
  assert.deepEqual((await sa.action('config.get')).cfg.bars, ['测试甲'])
  assert.deepEqual((await sb.action('config.get')).cfg.bars, ['测试乙'])
  const credential = 'X'.repeat(190)
  await sa.action('cookie.set', { cookie: credential })
  assert.equal(sa.status().hasCredential, true)
  assert.equal(sb.status().hasCredential, false)
  const status = JSON.stringify(sa.status())
  assert.equal(status.includes(credential), false)
  assert.equal(status.includes(dir), false)
  assert.equal(status.includes('cookie.txt'), false)
  assert.ok(fs.existsSync(path.join(dir, 'A', 'cookie.txt')))
  assert.equal(fs.existsSync(path.join(dir, 'B', 'cookie.txt')), false)
  assert.equal((await sa.action('config.get')).cfg.autoSign, false)
})

test('library scope is explicit and parsers remain usable without platform traffic', t => {
  assert.throws(() => dataDir(), /instance scope/)
  const rt = createRuntime({ home: fixture(t) })
  withRuntime(rt, () => assert.equal(dataDir(), path.join(rt.home, 'tieba')))
  assert.equal(parseList('<title>测试吧_百度贴吧</title><a href="/p/123">主题一</a>').threads[0].id, '123')
  assert.equal(parseThread('<title>离线主题</title><div class="content">正文</div>').floors[0], '正文')
})

test('vendored imports close locally; no original package, profile, client registration or dynamic install', () => {
  const seen = new Set()
  function walk(file) {
    const abs = path.resolve(file)
    if (seen.has(abs)) return
    seen.add(abs)
    const source = fs.readFileSync(abs, 'utf8')
    assert.doesNotMatch(source, /(?:import\s*\(|from\s*)['"]dsh-tieba-(?:dive|scroll)/)
    assert.doesNotMatch(source, /process\.env\.\w+\s*=/)
    assert.doesNotMatch(source, /(?:spawn|execFileSync)\(['"](?:npm|pnpm|npx|dsh|taskkill)['"]/) 
    for (const match of source.matchAll(/(?:from\s*|import\s*\()\s*['"]([^'"]+)['"]/g)) {
      const spec = match[1]
      if (spec.startsWith('.')) { const next = path.resolve(path.dirname(abs), spec); assert.ok(next.startsWith(root + path.sep)); walk(next) }
      else assert.ok(spec.startsWith('node:'), `unexpected dependency ${spec}`)
    }
  }
  walk(path.join(root, 'index.js'))
  assert.ok(seen.size >= 25)
  assert.equal(fs.existsSync(path.join(root, 'client.js')), false)
  assert.equal(fs.existsSync(path.join(root, 'package.json')), false)
})
