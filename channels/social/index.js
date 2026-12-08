import { Readable } from 'node:stream';
import { configureSocialPaths } from './db.js';
import { resolveSharedMind } from './shared-context.js';
export const name = 'one-fish-social';
export const inject = ['tools', 'systemPrompt', 'llm', 'agents', 'workspaceRegistry'];
export const API_PREFIX = '/api/one-fish/social';
const aliases = {
  'qq.config': ['POST', '/channels/qq-config'], 'douyin.config': ['POST', '/channels/douyin-config'], 'bili.config': ['POST', '/channels/bili-config'],
  'douyin.browser.start': ['POST', '/douyin/browser/start'], 'douyin.browser.close': ['POST', '/douyin/browser/close'],
  'douyin.screenshot': ['POST', '/douyin/screenshot'], 'douyin.click': ['POST', '/douyin/click'],
  'douyin.window': ['POST', '/douyin/window'], 'douyin.selfcheck': ['POST', '/douyin/self-check'],
  'douyin.browse': ['POST', '/douyin/browse-now'], 'douyin.post': ['POST', '/douyin/post-now'], 'douyin.video': ['POST', '/douyin/video-now'],
  'douyin.comments': ['POST', '/douyin/comments-now'], 'bili.qr.start': ['POST', '/bili/qr/start'], 'bili.qr.poll': ['POST', '/bili/qr/poll'],
  'bili.logout': ['POST', '/bili/logout'], 'bili.browse': ['POST', '/bili/browse-now'], 'bili.post': ['POST', '/bili/post-now'],
};
const sensitiveKey = /password|secret|token|cookie|credential|authorization|apiKey|appSecret|accessKey|privateKey/i;
export function redactState(value, key = '', depth = 0) {
  if (depth > 12) return null;
  if (sensitiveKey.test(key) && !/(?:Masked|has|configured|ready)$/i.test(key)) return typeof value === 'boolean' ? value : Boolean(value);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactState(item, '', depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([name]) => !/^(?:selfId|nickname|masterQqUin|masterUid|uid|uin|accountId|userId|channelId|path|dataDir|workspacePath)$/i.test(name)).map(([name, item]) => [name, redactState(item, name, depth + 1)]));
  if (typeof value === 'string') return value.replace(/(?:\/home\/[^\s,]+|\/Users\/[^\s,]+|[A-Z]:\\Users\\[^\s,]+)/g, '[path omitted]').replace(/\b(?:BDUSS|token|cookie|password)\s*[:=]\s*[^\s,;]+/gi, '[credential omitted]');
  return value;
}
export function offlineAllowed(method, path) { return method === 'GET' && /\/(?:state|status)$/.test(path) && !/cli|update/.test(path); }
export async function apply(ctx, config = {}) {
  const paths = configureSocialPaths(config);
  let runtime = null, disposed = false, failure = null;
  const routes = [];
  const effect = setup => ctx.effect(setup);
  const gate = async (req, res, handler) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname.slice(API_PREFIX.length) || '/';
    const method = String(req.method || 'GET').toUpperCase();
    if (path === '/storage/datadir') { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'UNIFIED_PATH_REQUIRED', error: 'Configure data paths on the unified bundle.' })); return; }
    if (path.startsWith('/update/')) { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'UNIFIED_UPDATE_REQUIRED', error: 'Update the unified bundle through DSH Plugin Manager.' })); return; }
    if (runtime && runtime.status().networkEnabled !== true && !offlineAllowed(method, path)) { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'SOCIAL_OFFLINE', error: 'Explicitly enable network access with online.set before this action.' })); return; }
    const response = new Proxy(res, { get(target, key) { if (key === 'end') return chunk => { let output = chunk; if (typeof chunk === 'string') { try { output = JSON.stringify(redactState(JSON.parse(chunk))); } catch {} } return target.end(output); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    return handler(req, response);
  };
  // These routes are private dispatch only; the root owns authenticated HTTP.
  const webProxy = { register(definition) {
    const route = { ...definition, handler: (req, res) => gate(req, res, definition.handler) };
    routes.push(route);
    return () => { const index = routes.indexOf(route); if (index >= 0) routes.splice(index, 1); };
  } };
  const proxy = new Proxy(ctx, { get(target, key) { if (key === 'webServer') return webProxy; if (key === 'get') return service => service === 'webServer' ? webProxy : service === 'sharedMind' || service === 'oneFishMind' ? resolveSharedMind(target, config) : target.get?.(service); const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
  // Cordis accepts a disposer function as an apply() result, including after await.
  const service = Object.assign(() => { disposed = true; }, {
    status() { return { ok: !failure, ...runtime?.status(), ready: !!runtime && !disposed, version: '2.0.0', component: name, ...(failure ? { error: failure } : {}) }; },
    capabilities() { return { actions: ['status', 'capabilities', 'config.get', 'config.patch', 'online.set', 'background.set', 'request', ...Object.keys(aliases)], request: { method: 'GET|POST|PUT|DELETE', path: 'relative endpoint; see UI-ACTIONS.json', body: 'object' }, defaultNetworkEnabled: false, defaultBackgroundEnabled: false }; },
    async action(action, args = {}) {
      if (action === 'status') return service.status(); if (action === 'capabilities') return service.capabilities();
      if (!runtime || disposed) return { ok: false, code: 'SOCIAL_NOT_READY', error: failure || 'Social host is not active.' };
      try {
        if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, code: 'INVALID_ARGS', error: 'Social action args must be an object.' };
        if (['online.set', 'background.set'].includes(action) && typeof args.enabled !== 'boolean') return { ok: false, code: 'INVALID_ARGS', error: 'enabled must be a boolean.' };
        if (action === 'config.get') return { ok: true, config: redactState(runtime.getConfig()) };
        if (action === 'config.patch') { if (!args.patch || typeof args.patch !== 'object' || Array.isArray(args.patch)) return { ok: false, code: 'INVALID_ARGS', error: 'patch must be an object.' }; const patch = { ...args.patch }; delete patch.home; delete patch.dataDir; delete patch.dataDirActive; delete patch.networkEnabled; delete patch.backgroundEnabled; runtime.patchConfig(patch); return { ok: true, config: redactState(runtime.getConfig()), restartRequired: true }; }
        if (action === 'background.set') return runtime.setBackground(args.enabled === true);
        if (action === 'online.set') return { ok: true, ...await runtime.setOnline(args.enabled === true) };
        const selected = aliases[action];
        if (action !== 'request' && !selected) return { ok: false, code: 'UNKNOWN_ACTION', action };
        const method = selected?.[0] || String(args.method || 'GET').toUpperCase();
        const path = selected?.[1] || String(args.path || '/channels/state');
        if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method) || !path.startsWith('/') || path.startsWith('//') || path.includes('..')) return { ok: false, code: 'INVALID_REQUEST' };
        const route = routes.findLast(route => route.path === API_PREFIX); if (!route) return { ok: false, code: 'ROUTE_UNAVAILABLE' };
        const body = selected ? args : args.body;
        const request = Readable.from(body === undefined ? [] : [JSON.stringify(body)]); Object.assign(request, { method, url: API_PREFIX + path, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, socket: { remoteAddress: '127.0.0.1' } });
        let status = 200, text = ''; const response = { writeHead(code) { status = code; return this; }, setHeader() {}, write(chunk) { text += String(chunk); }, end(chunk = '') { text += String(chunk); } };
        await route.handler(request, response);
        let value; try { value = JSON.parse(text); } catch { value = text; }
        const result = redactState(value);
        return { ok: status < 400 && value?.ok !== false, status, ...(result?.code ? { code: result.code } : {}), ...(result?.error ? { error: result.error } : {}), result };
      } catch (error) { return { ok: false, code: 'ACTION_FAILED', error: redactState(String(error?.message || error).slice(0, 300)) }; }
    },
  });
  ctx.provide('oneFishSocial', service);
  effect(() => () => { disposed = true; });
  try { const implementation = await import('./derived-host.js'); runtime = await implementation.apply(proxy, { ...config, home: paths.home, dataDir: paths.dataDir, networkEnabled: config.networkEnabled === true, backgroundEnabled: config.backgroundEnabled === true }); if (!runtime) throw new Error('Social runtime did not return its control interface'); }
  catch (error) { failure = String(error?.message || error).slice(0, 300); throw error; }
  return service;
}
