/** Vendored Tieba 1.34.0 capabilities behind the independent one-fish service. */
import { EventEmitter } from 'node:events'
import { apply as applyHost } from './host.js'
import { createRuntime, withRuntime, socialContext } from './lib/runtime.mjs'
import { readConfig, writeConfig } from './lib/config.mjs'
import { readState, writeState } from './lib/state.mjs'
import * as tieba from './lib/tieba.js'
import { runnerAvailable, runRound, stopRound } from './lib/runner.mjs'
import { localToday } from './lib/time.mjs'

export const name = 'one-fish-tieba'
export const inject = ['tools']
export const VERSION = '2.0.0'
const PREFIX = '/api/one-fish/tieba'
const secretKeys = /^(?:cookie|bduss|stoken|tbs|jar|headers|authorization|password|token|secret|credential|cookieFile|jarFile|dataDir|home|source|file|path|abs|log|files|personaFile|dshBin)$/i
const CONFIG_KEYS = new Set(['enabled', 'bars', 'keywords', 'autoSign', 'autoFollow', 'signAllFollowed', 'evolvePersona', 'learnHotOnly', 'allowSoak', 'allowSubReply', 'allowChatRun', 'allowMentionReply', 'mentionMaxAgeMin', 'mentionPerDay', 'subReplyPerRound', 'subReplyPerDay', 'allowNewThread', 'newThreadPerDay', 'allowImages', 'imagePostExperimental', 'imagePerDay', 'autoReply', 'answerQuestions', 'toneGate', 'dedupeDays', 'breakerEnabled', 'breakerMin', 'requestGapMs', 'mention', 'mentionEvery', 'readPerRound', 'replyPerRound', 'replyPerDay', 'replyGapSec', 'signHour', 'personaText', 'personaFile', 'styleSamples', 'diaryEnabled', 'diaryPrivate'])
const AUTO_OFF = { autoRun: false, peakValley: false, autoSign: false }

/** Output never carries login material or server-local absolute paths. */
export function redact(value, roots = [], depth = 0) {
  if (depth > 16) return '[depth limit]'
  if (typeof value === 'string') {
    let text = value.replace(/\b(BDUSS|STOKEN|password|token|api_key)\s*[:=]\s*[^\s;,]+/gi, '$1=[redacted]')
    for (const root of roots.filter(Boolean)) text = text.split(root).join('[local]')
    return text
  }
  if (Array.isArray(value)) return value.map(v => redact(v, roots, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, val] of Object.entries(value)) {
      if (!secretKeys.test(key)) out[key] = redact(val, roots, depth + 1)
    }
    return out
  }
  return value
}

export function apply(ctx, config = {}) {
  const rt = createRuntime({ ...config, getSharedMind: () => {
    if (typeof config.getSharedMind === 'function') {
      try { const value = config.getSharedMind(); if (value) return value } catch { /* late root registration */ }
    }
    for (const name of ['oneFishMind', 'sharedMind']) {
      try { const value = ctx.get?.(name); if (value) return value } catch { /* optional shared service */ }
    }
    return null
  } })
  const toolMap = new Map()
  const disposers = []
  const keep = fn => { if (typeof fn === 'function') disposers.push(fn); return fn }
  const clean = value => redact(value, [rt.dataDir, rt.home])
  const scoped = (fn, networkAllowed = true) => withRuntime(Object.assign(Object.create(rt), { networkAllowed }), fn)
  let route
  const captureServer = { register(spec) { route = spec; return () => { route = null } } }
  const serviceContext = new Proxy(ctx, {
    get(target, key) {
      if (key === 'webServer') return captureServer
      if (key === 'get') return service => service === 'webServer' ? captureServer : target.get?.(service)
      if (key === 'inject') return (names, fn) => names.includes('webServer') ? fn({ webServer: captureServer }) : undefined
      if (key === 'tools') return { register(spec) {
        const execute = async (args = {}, execution) => scoped(async () => {
          if (rt.disposed) return { ok: false, code: 'DISPOSED', error: 'Tieba service is disposed' }
          if (readConfig(config).enabled === false && !['tieba_settings', 'tieba_run_status'].includes(spec.name)) return { ok: false, code: 'DISABLED', error: 'Tieba channel is disabled' }
          try {
            const value = await spec.execute(args, execution)
            if (spec.name === 'tieba_persona' && value && typeof value === 'object') value.sharedContext = socialContext('贴吧人设')
            if (spec.name === 'tieba_run_status' && value && typeof value === 'object') value.running = Boolean(rt.runner.current)
            return clean(value)
          } catch (error) { return { ok: false, code: 'ACTION_FAILED', error: clean(String(error?.message || error)) } }
        })
        const adapted = { ...spec, execute }
        toolMap.set(spec.name, adapted)
        if (config.registerTools !== false) {
          const off = target.tools.register(adapted)
          keep(off)
          return off
        }
        return () => toolMap.delete(spec.name)
      } }
      if (key === 'settings') return undefined
      if (key === 'effect') return (fn) => keep(fn())
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  withRuntime(rt, () => applyHost(serviceContext, { ...config, ...AUTO_OFF }))
  function status() {
    return withRuntime(rt, () => {
      const cfg = readConfig({ ...config, ...AUTO_OFF })
      const state = readState()
      return clean({
        ok: !rt.disposed, ready: !rt.disposed, channel: 'tieba', version: VERSION, enabled: cfg.enabled !== false,
        mode: 'explicit-actions', automatic: { run: false, sign: false, network: false, reply: false },
        hasCredential: tieba.hasCookie(), bars: cfg.bars.length,
        repliesToday: state.date === localToday() ? state.replies : 0,
        running: Boolean(rt.runner.current), modelRunner: runnerAvailable(),
        features: { reply: cfg.autoReply, newThread: cfg.allowNewThread, images: cfg.allowImages, subReply: cfg.allowSubReply, mentionReply: cfg.allowMentionReply, learning: cfg.evolvePersona },
        tools: toolMap.size, lastRound: rt.runner.completed ? { ok: rt.runner.completed.ok, roundId: rt.runner.completed.roundId, at: rt.runner.completed.at, code: rt.runner.completed.code } : null,
      })
    })
  }

  const localActions = {
    status: { parameters: {}, execute: status },
    actions: { parameters: {}, execute: () => ({ ok: true, actions: actionDefinitions() }) },
    capabilities: { parameters: {}, execute: () => ({ ok: true, actions: actionDefinitions() }) },
    'config.get': { parameters: {}, execute: () => ({ ok: true, cfg: readConfig({ ...config, ...AUTO_OFF }) }) },
    'config.save': { parameters: { patch: { type: 'object', required: true } }, execute: ({ patch = {} }) => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, code: 'INVALID_ARGS', error: 'patch must be an object' }
      const allowed = Object.fromEntries(Object.entries(patch).filter(([key]) => CONFIG_KEYS.has(key)))
      return { ok: true, cfg: writeConfig({ ...readConfig(config), ...allowed, ...AUTO_OFF }) }
    } },
    'cookie.set': { parameters: { cookie: { type: 'string', required: true } }, execute: ({ cookie }) => { tieba.setCookie(cookie); return { ok: true, hasCredential: true } } },
    'cookie.clear': { parameters: {}, execute: () => { tieba.clearCookie(); return { ok: true, hasCredential: false } } },
    request: { parameters: { method: { type: 'string', enum: ['GET', 'POST'], required: true }, path: { type: 'string', required: true }, body: { type: 'object' } }, execute: requestAction },
    collect: { parameters: {}, execute: () => callRoute('/run', 'POST', {}) },
    run: { parameters: { confirm: { type: 'boolean', required: true } }, execute: async ({ confirm }) => {
      if (confirm !== true) return { ok: false, code: 'CONFIRM_REQUIRED', error: 'A model round requires confirm: true' }
      if (!runnerAvailable()) return { ok: false, code: 'RUNNER_UNAVAILABLE', error: 'A unified model runner is not configured' }
      return runRound()
    } },
    stop: { parameters: {}, execute: () => { const result = stopRound(); const state = readState(); state.round = null; writeState(state); return result } },
  }
  const alias = { settings: 'config.get', configure: 'config.save', account_test: 'tieba_whoami', sign: 'tieba_sign', follow: 'tieba_follow', followed: 'tieba_followed', list: 'tieba_list', thread: 'tieba_thread', reply: 'tieba_reply', new_thread: 'tieba_new_thread', run_status: 'tieba_run_status', report: 'tieba_report_read', reports: 'tieba_reports', persona: 'tieba_persona' }
  function actionDefinitions() {
    return [...Object.entries(localActions).map(([action, spec]) => ({ action, parameters: spec.parameters })), ...[...toolMap.values()].map(spec => ({ action: spec.name, parameters: spec.parameters }))]
  }
  async function action(actionName, args = {}) {
    const requested = String(actionName || '')
    const key = alias[requested] || requested
    if (rt.disposed) return { ok: false, code: 'DISPOSED', error: 'Tieba service is disposed' }
    const spec = localActions[key] || toolMap.get(key)
    if (!spec) return { ok: false, code: 'UNKNOWN_ACTION', error: `Unknown Tieba action: ${requested}` }
    return scoped(async () => {
      if (!['status', 'actions', 'capabilities', 'config.get', 'config.save', 'cookie.clear', 'stop'].includes(key) && readConfig(config).enabled === false) return { ok: false, code: 'DISABLED', error: 'Tieba channel is disabled' }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, code: 'INVALID_ARGS', error: 'Tieba action args must be an object' }
      try { const value = await spec.execute(args); return ['actions', 'capabilities'].includes(key) || (key === 'request' && args.path === '/actions') ? value : clean(value) }
      catch (error) { return { ok: false, code: 'ACTION_FAILED', error: clean(String(error?.message || error)) } }
    })
  }
  rt.options.action = action
  const service = Object.assign(() => { for (const off of disposers.splice(0).reverse()) { try { off() } catch { /* effect-owned cleanup is idempotent */ } } }, { status, action, actions: actionDefinitions, capabilities: () => ({ ok: true, actions: actionDefinitions() }), version: VERSION })
  ctx.provide('oneFishTieba', service)

  async function requestAction({ method = 'GET', path: sub = '', body = {} }) {
    method = String(method).toUpperCase(); sub = String(sub)
    if (!['GET', 'POST'].includes(method) || !sub.startsWith('/') || sub.startsWith('//') || sub.includes('..')) return { ok: false, code: 'INVALID_REQUEST' }
    const url = new URL(sub, 'http://one-fish.internal'), pathname = url.pathname
    if (pathname === '/' || pathname === '/status') return status()
    if (pathname === '/actions') return { ok: true, actions: actionDefinitions() }
    if (pathname === '/config') return method === 'GET' ? action('config.get') : action('config.save', { patch: body.patch || body })
    if (pathname === '/cookie' && method === 'POST') return action('cookie.set', { cookie: body.cookie })
    if (pathname === '/run-headless' && method === 'POST') return action('run', { confirm: body.confirm })
    if (pathname === '/run/stop' && method === 'POST') return action('stop')
    if (pathname === '/diary' && url.searchParams.get('scope') === 'private' && url.searchParams.get('confirm') !== 'true') return { ok: false, code: 'CONFIRM_REQUIRED' }
    return callRoute(sub, method, body)
  }

  function callRoute(sub, method = 'GET', body) {
    if (!route) return Promise.resolve({ ok: false, code: 'ROUTE_UNAVAILABLE', error: 'Tieba route is unavailable' })
    return new Promise((resolve, reject) => {
      const request = new EventEmitter()
      request.url = PREFIX + sub; request.method = method; request.headers = { host: 'localhost' }
      const headers = {}
      const response = { statusCode: 200, setHeader(key, value) { headers[String(key).toLowerCase()] = value }, writeHead(code, values = {}) { this.statusCode = code; for (const [key, value] of Object.entries(values)) this.setHeader(key, value) }, end(text = '') {
        if (Buffer.isBuffer(text)) return resolve({ ok: this.statusCode < 400, mediaType: headers['content-type'] || 'application/octet-stream', base64: text.toString('base64') })
        try { const value = JSON.parse(String(text)); resolve(value) } catch { resolve({ ok: this.statusCode < 400, text: String(text) }) }
      } }
      Promise.resolve(route.handler(request, response)).catch(reject)
      queueMicrotask(() => { if (body) request.emit('data', JSON.stringify(body)); request.emit('end') })
    })
  }
  // No raw webServer route: the authenticated root action is the sole HTTP entry.
  keep(() => { rt.disposed = true; withRuntime(rt, () => { if (rt.runner.current) stopRound() }) })
  ctx.effect(() => () => { for (const off of disposers.splice(0).reverse()) { try { off() } catch { /* independent cleanup */ } } })
  return service
}
