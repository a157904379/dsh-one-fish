// Independent One Fish bridge Host. No proxy/tunnel, old navigation, profile
// discovery, automatic login, default account import or ambient credentials.
import { homedir } from 'node:os';
import { resolve, join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { createIdentityRegistry } from './identity.js';
export const name = 'one-fish-bridge';
export const inject = ['agents', 'sessions', 'credentials'];
export const PLATFORM_IDS = Object.freeze(['wechat', 'qq', 'onebot', 'telegram', 'feishu']);
const SAFE_ERROR = Object.freeze({
  BAD_ARGUMENT: 'Invalid bridge action arguments', UNKNOWN_ACTION: 'Unknown bridge action', UNKNOWN_PLATFORM: 'Unsupported platform', NOT_FOUND: 'Bridge slot not found', CONFIG_REQUIRED: 'Required platform credentials or endpoint are missing', CREDENTIAL_STORE_UNAVAILABLE: 'One Fish credential store is unavailable', CONNECTOR_NOT_DISTRIBUTED: 'QQ scan connector is not distributed; configure bot credentials or use external OneBot', UNSUPPORTED_LOGIN: 'This platform uses manually configured credentials', PROXY_NEGOTIATE_UNSUPPORTED: 'Negotiate proxy authentication is not included', ACTION_FAILED: 'Bridge operation failed; inspect the redacted error code', CONNECT_FAILED: 'Platform did not report a connected state', ACTION_TIMEOUT: 'Bridge operation timed out', STOP_REQUIRED: 'Stop this bridge slot before changing configuration', DISPOSED: 'Bridge service is disposed', STORAGE_ERROR: 'Bridge configuration storage is unavailable', LOGIN_FAILED: 'Platform login failed', LOGIN_CANCELLED: 'Platform login cancelled', DEPENDENCY_MISSING: 'Required bridge transport dependency is missing', BUSY: 'Bridge action queue is full', CAPABILITY_UNSUPPORTED: 'This capability is not supported' });
const fail = code => ({ ok: false, error: { code: SAFE_ERROR[code] ? code : 'ACTION_FAILED', message: SAFE_ERROR[code] ?? SAFE_ERROR.ACTION_FAILED } });
const issue = code => Object.assign(new Error(SAFE_ERROR[code] ?? SAFE_ERROR.ACTION_FAILED), { code });
const ok = value => ({ ok: true, value });
const STATES = new Set(['idle', 'offline', 'starting', 'connected', 'online', 'reconnecting', 'error']);
const PHASES = new Set(['idle', 'starting', 'qr', 'scaned', 'confirmed', 'done', 'error', 'cancelled']);
const PUBLIC_SETTINGS = new Set(['replyEnabled', 'allowFrom', 'groupAutoApprove', 'alwaysNotifyAsk', 'changesDigest', 'showActivity', 'steerMode', 'streamReply', 'digestIntervalSec', 'approvalTimeoutSec', 'maxMessageChars', 'sendChunkDelayMs', 'cwd', 'agentPreset', 'agentProvider', 'agentModel', 'domain', 'wsUrl', 'requireMentionInGroup', 'markdownSupport']);
const SECRET_FIELDS = { wechat: ['token', 'accountId', 'baseUrl'], qq: ['appId', 'appSecret'], onebot: ['accessToken'], telegram: ['botToken', 'proxy'], feishu: ['appId', 'appSecret'] };
const BOOLS = new Set(['replyEnabled', 'groupAutoApprove', 'alwaysNotifyAsk', 'changesDigest', 'showActivity', 'steerMode', 'streamReply', 'requireMentionInGroup', 'markdownSupport']);
const NUMBERS = { digestIntervalSec: [5, 3600], approvalTimeoutSec: [5, 3600], maxMessageChars: [200, 10000], sendChunkDelayMs: [0, 10000] };
const object = value => value != null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
export function resolveBridgeRoots(config = {}, env = process.env) {
  const home = resolve(config.home || join(env.DSH_HOME || join(homedir(), '.dsh'), 'one-fish'));
  return Object.freeze({ home, bridge: join(home, 'bridge'), configFile: join(home, 'bridge', 'config.json') });
}
function cleanSettings(value) {
  if (!object(value)) throw issue('BAD_ARGUMENT');
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (!PUBLIC_SETTINGS.has(key)) throw issue('BAD_ARGUMENT');
    if (BOOLS.has(key)) { if (typeof v !== 'boolean') throw issue('BAD_ARGUMENT'); out[key] = v; }
    else if (NUMBERS[key]) { const [min, max] = NUMBERS[key]; if (!Number.isFinite(v) || v < min || v > max) throw issue('BAD_ARGUMENT'); out[key] = v; }
    else if (key === 'allowFrom') { if (!Array.isArray(v) || v.length > 200 || v.some(x => typeof x !== 'string' || !x.trim() || x.length > 256)) throw issue('BAD_ARGUMENT'); out[key] = [...new Set(v.map(x => x.trim()))]; }
    else { if (typeof v !== 'string' || v.length > 4096 || /\u0000/.test(v)) throw issue('BAD_ARGUMENT'); out[key] = v.trim(); }
  }
  if (out.cwd && !isAbsolute(out.cwd)) throw issue('BAD_ARGUMENT');
  if (out.domain && !['feishu', 'lark'].includes(out.domain)) throw issue('BAD_ARGUMENT');
  if (out.wsUrl) { let url; try { url = new URL(out.wsUrl); } catch { throw issue('BAD_ARGUMENT'); } if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw issue('BAD_ARGUMENT'); }
  return out;
}
function cleanSecrets(platform, value) {
  if (!object(value)) throw issue('BAD_ARGUMENT');
  const out = {};
  for (const [key, v] of Object.entries(value)) { if (!SECRET_FIELDS[platform]?.includes(key) || typeof v !== 'string' || v.length > 16384 || /\u0000/.test(v)) throw issue('BAD_ARGUMENT'); out[key] = v.trim(); }
  if (out.baseUrl) { let u; try { u = new URL(out.baseUrl); } catch { throw issue('BAD_ARGUMENT'); } if (u.protocol !== 'https:' || u.username || u.password) throw issue('BAD_ARGUMENT'); }
  if (out.proxy && /negotiate|kerberos/i.test(out.proxy)) throw issue('PROXY_NEGOTIATE_UNSUPPORTED');
  return out;
}
function credentialsReady(platform, secrets, settings) { return platform === 'wechat' ? Boolean(secrets.token && secrets.accountId) : platform === 'qq' || platform === 'feishu' ? Boolean(secrets.appId && secrets.appSecret) : platform === 'telegram' ? Boolean(secrets.botToken) : Boolean(settings.wsUrl); }
export async function createBuiltinRuntime({ ctx, slot, config, dataDir, logger, persist }) {
  // Imports are exclusively local or declared Host SDKs/ordinary dependencies.
  // Constructors are reached only by an explicit start/login action.
  const serviceName = `one-fish-bridge-${randomUUID()}`;
  const type = slot.platform;
  let gateway, Node;
  if (type === 'wechat') {
    const [a, b] = await Promise.all([import('./wechat/gateway.js'), import('./wechat/node.js')]);
    gateway = new a.WechatGateway({ ctx, logger, instanceId: slot.id, serviceName, config: { ...config, contextTokenPath: join(dataDir, 'context-tokens.json') } }); Node = b.WechatConversationNode;
  } else if (type === 'qq') {
    const [a, b] = await Promise.all([import('./qq/gateway.js'), import('./qq/node.js')]);
    gateway = new a.QqGateway({ ctx, logger, config, instanceId: slot.id, serviceName, dataDir }); Node = b.QqConversationNode;
  } else if (type === 'onebot') {
    const [a, b] = await Promise.all([import('./onebot.js'), import('./qq/node.js')]);
    gateway = new a.OneBotGateway(ctx, { ...config, instanceId: slot.id }); Node = b.QqConversationNode;
  } else if (type === 'telegram') {
    const [a, b] = await Promise.all([import('./telegram/gateway.js'), import('./telegram/node.js')]);
    gateway = new a.TelegramGateway(ctx, { ...config, instanceId: slot.id, serviceName }); Node = b.TelegramConversationNode;
  } else if (type === 'feishu') {
    const [a, b] = await Promise.all([import('./feishu/gateway.js'), import('./feishu/node.js')]);
    gateway = new a.FeishuGateway(ctx, { ...config, instanceId: slot.id, serviceName }); Node = b.FeishuConversationNode;
  } else throw issue('UNKNOWN_PLATFORM');
  let node;
  try {
    node = new Node(ctx, config, logger, { gateway, instanceId: slot.id, onFirstSender: () => persist({ allowFrom: [...node.config.allowFrom] }), onActiveSessionChange: id => persist({ activeSessionId: id }), onConfigChange: persist });
    node.mediaRoot = dataDir;
  } catch (error) { await gateway.stop?.(); gateway.dispose?.(); throw error; }
  return {
    gateway, node,
    status: () => ({ state: gateway.status, configured: gateway.configured, hasAccount: Boolean(gateway.accountId || gateway.botInfo?.openId), hasSession: Boolean(node.activeSessionId) }),
    async start() { await gateway.start(); return ['connected', 'online'].includes(gateway.status); },
    async stop() { await gateway.stop(); },
    async dispose() { node.dispose(); await gateway.stop?.(); gateway.dispose?.(); },
    login: type === 'wechat' ? options => gateway.loginQr(options) : type === 'feishu' ? options => gateway.registerApp(options) : null,
  };
}
function ownContext(ctx, slot, logger) {
  const owned = new Set(slot.sessionIds || []);
  if (slot.activeSessionId) owned.add(slot.activeSessionId);
  const fetch = key => { try { return ctx.get?.(key) ?? ctx[key]; } catch { return undefined; } };
  const services = new Map();
  const agents = fetch('agents'); const sessions = fetch('sessions'); const persistence = fetch('sessionPersistence');
  if (agents) services.set('agents', new Proxy(agents, { get(target, key) {
    if (key === 'create') return async options => { const handle = await target.create(options); owned.add(handle.agent?.session?.id ?? options.sessionId); return handle; };
    if (key === 'get') return id => owned.has(id) ? target.get(id) : undefined;
    if (key === 'resume') return options => { if (!owned.has(options.resumeSessionId)) throw issue('NOT_FOUND'); return target.resume(options); };
    const value = target[key]; return typeof value === 'function' ? value.bind(target) : value;
  } }));
  if (sessions) services.set('sessions', new Proxy(sessions, { get(target, key) { if (key === 'list') return () => [...target.list()].filter(s => owned.has(s.id)); if (key === 'get') return id => owned.has(id) ? target.get(id) : undefined; const v = target[key]; return typeof v === 'function' ? v.bind(target) : v; } }));
  if (persistence) services.set('sessionPersistence', new Proxy(persistence, { get(target, key) { if (key === 'list') return async () => (await target.list()).filter(s => owned.has(s.header?.id ?? s.id)); if (key === 'load') return id => { if (!owned.has(id)) throw issue('NOT_FOUND'); return target.load(id); }; const v = target[key]; return typeof v === 'function' ? v.bind(target) : v; } }));
  services.set('workspaceRegistry', { archivedSessionIds: [], list: async () => [] });
  return new Proxy(ctx, { get(target, key) { if (key === 'get') return k => services.has(k) ? services.get(k) : fetch(k); if (key === 'logger') return () => logger; if (services.has(key)) return services.get(key); let v; try { v = target[key]; } catch { v = fetch(key); } return typeof v === 'function' ? v.bind(target) : v; } });
}
export function createBridgeService(ctx, config = {}, dependencies = {}) {
  const roots = resolveBridgeRoots(config, dependencies.env);
  const runtimeFactory = dependencies.runtimeFactory ?? createBuiltinRuntime;
  const registry = dependencies.identityRegistry ?? createIdentityRegistry();
  const slots = new Map(); const runtimes = new Map(); const logins = new Map();
  let disposed = false, loading, tail = Promise.resolve(), saving = Promise.resolve(), queued = 0;
  // Transport/SDK log strings can contain provider response bodies, credentials,
  // account/session IDs and message text. Emit only a fixed event code.
  const targetLogger = (() => { try { return ctx.logger?.(name); } catch { return null; } })();
  const logger = Object.fromEntries(['info','warn','error','debug','trace'].map(level => [level, () => { try { targetLogger?.[level]?.('one-fish-bridge: transport-event'); } catch {} }]));
  const provider = () => { let v; try { v = ctx.get?.('credentials') ?? ctx.credentials; } catch {} if (!v?.modifyRecord || !v?.readRecord) throw issue('CREDENTIAL_STORE_UNAVAILABLE'); return v; };
  const keyFor = async slot => dependencies.credentialKey ? dependencies.credentialKey('one-fish-bridge', slot.id) : (await import('@deepseek-ai/dsh-credentials')).credentialKey('one-fish-bridge', slot.id);
  async function ready() {
    if (loading) return loading;
    loading = (async () => { try {
      const raw = await readFile(roots.configFile, 'utf8');
      if (raw.length > 1024 * 1024) throw issue('STORAGE_ERROR');
      const data = JSON.parse(raw);
      if (data.schemaVersion !== 1 || !Array.isArray(data.slots) || data.slots.length > 32) throw issue('STORAGE_ERROR');
      for (const s of data.slots) {
        if (!/^bridge-[a-f0-9-]{36}$/.test(s?.id) || !PLATFORM_IDS.includes(s.platform)) throw issue('STORAGE_ERROR');
        const settings = cleanSettings(s.settings ?? {});
        const sessionIds = Array.isArray(s.sessionIds) ? s.sessionIds.filter(x => typeof x === 'string' && x.startsWith('session-')).slice(-200) : [];
        const activeSessionId = sessionIds.includes(s.activeSessionId) ? s.activeSessionId : null;
        slots.set(s.id, { id: s.id, platform: s.platform, settings, sessionIds, activeSessionId, configured: s.configured === true, phase: 'idle', state: 'offline', errorCode: null });
      }
    } catch (error) { if (error.code !== 'ENOENT') throw issue('STORAGE_ERROR'); } })();
    return loading;
  }
  function save() {
    const task = saving.catch(() => {}).then(async () => {
      await mkdir(roots.bridge, { recursive: true, mode: 0o700 });
      if ((await lstat(roots.bridge)).isSymbolicLink()) throw issue('STORAGE_ERROR');
      const payload = { schemaVersion: 1, slots: [...slots.values()].map(s => ({ id: s.id, platform: s.platform, settings: s.settings, sessionIds: s.sessionIds || [], activeSessionId: s.activeSessionId || null, configured: s.configured === true })) };
      const file = join(roots.bridge, `.config-${randomUUID()}.tmp`);
      await writeFile(file, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); await rename(file, roots.configFile);
    });
    saving = task; return task;
  }
  async function secrets(slot) { const record = await provider().readRecord(await keyFor(slot)); return cleanSecrets(slot.platform, record?.kind === 'grant' && object(record.payload) ? record.payload : {}); }
  async function persistSecrets(slot, patch, stillCurrent = () => true) {
    const clean = cleanSecrets(slot.platform, patch); const key = await keyFor(slot);
    if (!stillCurrent()) return false;
    await provider().modifyRecord(key, old => stillCurrent() ? ({ kind: 'grant', payload: { ...(old?.kind === 'grant' && object(old.payload) ? cleanSecrets(slot.platform, old.payload) : {}), ...clean } }) : undefined);
    if (!stillCurrent()) return false;
    slot.configured = credentialsReady(slot.platform, await secrets(slot), slot.settings);
    return true;
  }
  const project = slot => {
    const rt = runtimes.get(slot.id); const runtime = rt?.status?.() ?? {};
    const state = STATES.has(runtime.state) && slot.state !== 'offline' ? runtime.state : slot.state;
    return { id: slot.id, platform: slot.platform, state: STATES.has(state) ? state : 'error', configured: slot.configured === true, connected: state === 'connected' || state === 'online', loginPhase: PHASES.has(slot.phase) ? slot.phase : 'error', errorCode: SAFE_ERROR[slot.errorCode] ? slot.errorCode : null, hasAccount: runtime.hasAccount === true, hasSession: Boolean(slot.activeSessionId || runtime.hasSession), replyEnabled: slot.settings.replyEnabled === true, allowFromCount: slot.settings.allowFrom?.length ?? 0, capabilities: { privateChat: true, groupChat: slot.platform !== 'wechat', media: true, qrLogin: ['wechat','feishu'].includes(slot.platform), qqScanConnector: false, externalGateway: slot.platform === 'onebot' } };
  };
  async function status() { await ready(); return { module: name, schemaVersion: 1, sourceVersion: '2.17.11', state: disposed ? 'disposed' : [...slots.values()].some(s => project(s).connected) ? 'connected' : 'offline', storageScope: 'one-fish/bridge', credentialScope: 'one-fish-bridge', autoStart: false, slots: [...slots.values()].map(project), supportedPlatforms: [...PLATFORM_IDS], constraints: { qqScanConnector: 'CONNECTOR_NOT_DISTRIBUTED', negotiateProxy: 'PROXY_NEGOTIATE_UNSUPPORTED' } }; }
  async function ensureRuntime(slot, credentialValues = {}) {
    let rt = runtimes.get(slot.id); if (rt) return rt;
    const dataDir = join(roots.bridge, slot.id); await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const settings = { cwd: dataDir, ...slot.settings, ...credentialValues, activeSessionId: slot.activeSessionId };
    const context = ownContext(ctx, slot, logger);
    rt = await runtimeFactory({ ctx: context, slot: { id: slot.id, platform: slot.platform }, config: settings, dataDir, logger, persist: async patch => {
      if (disposed) return;
      if (patch.activeSessionId) { slot.activeSessionId = patch.activeSessionId; slot.sessionIds = [...new Set([...(slot.sessionIds || []), patch.activeSessionId])].slice(-200); }
      const normal = Object.fromEntries(Object.entries(patch).filter(([k]) => PUBLIC_SETTINGS.has(k)));
      slot.settings = { ...slot.settings, ...cleanSettings(normal) }; await save();
    } });
    runtimes.set(slot.id, rt); return rt;
  }
  async function closeRuntime(slot) { const run = logins.get(slot.id); if (run) { run.controller.abort(); logins.delete(slot.id); } slot.phase = run ? 'cancelled' : 'idle'; slot.state = 'offline'; const rt = runtimes.get(slot.id); runtimes.delete(slot.id); if (rt) await rt.dispose(); }
  async function loginView(slot) {
    const run = logins.get(slot.id);
    let qr = null;
    if (run?.qrPayload && slot.phase === 'qr') {
      if (run.qrKind === 'img') { const v = run.qrPayload; if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) qr = v; else if (/^[A-Za-z0-9+/=]+$/.test(v)) qr = `data:image/png;base64,${v}`; }
      else qr = await (dependencies.renderQr ?? (async value => (await import('qrcode')).default.toDataURL(value, { width: 280, margin: 2 })))(run.qrPayload);
    }
    return { id: slot.id, phase: slot.phase, errorCode: SAFE_ERROR[slot.errorCode] ? slot.errorCode : null, qr };
  }
  async function perform(action, args) {
    if (disposed) return fail('DISPOSED');
    if (typeof action !== 'string' || !object(args)) return fail('BAD_ARGUMENT');
    if (!['list','add','config','login.start','login.poll','start','stop'].includes(action)) return fail('UNKNOWN_ACTION');
    await ready();
    if (action === 'list') return ok(await status());
    if (action === 'add') {
      if (!PLATFORM_IDS.includes(args.platform)) return fail('UNKNOWN_PLATFORM');
      if (slots.size >= 32) return fail('BUSY');
      if (Object.keys(args).some(k => !['platform','config','credentials'].includes(k))) return fail('BAD_ARGUMENT');
      const settings = cleanSettings(args.config ?? {}); const clean = cleanSecrets(args.platform, args.credentials ?? {});
      const slot = { id: `bridge-${randomUUID()}`, platform: args.platform, settings, sessionIds: [], activeSessionId: null, configured: credentialsReady(args.platform, {}, settings), state: 'offline', phase: 'idle', errorCode: null };
      if (Object.keys(clean).length) await persistSecrets(slot, clean);
      slots.set(slot.id, slot); try { await save(); } catch { slots.delete(slot.id); throw issue('STORAGE_ERROR'); }
      return ok(project(slot));
    }
    if (typeof args.id !== 'string' || !slots.has(args.id)) return fail('NOT_FOUND');
    const slot = slots.get(args.id);
    if (action === 'config') {
      if (Object.keys(args).some(k => !['id','config','credentials'].includes(k))) return fail('BAD_ARGUMENT');
      if (runtimes.has(slot.id) || logins.has(slot.id)) return fail('STOP_REQUIRED');
      const patch = cleanSettings(args.config ?? {}); const credentialPatch = cleanSecrets(slot.platform, args.credentials ?? {});
      if (Object.keys(credentialPatch).length) await persistSecrets(slot, credentialPatch);
      slot.settings = { ...slot.settings, ...patch }; if (slot.platform === 'onebot') slot.configured = Boolean(slot.settings.wsUrl);
      slot.errorCode = null; await save(); return ok(project(slot));
    }
    if (Object.keys(args).some(k => !['id','mode','refresh'].includes(k))) return fail('BAD_ARGUMENT');
    if (action === 'stop') { await closeRuntime(slot); return ok(project(slot)); }
    if (action === 'login.poll') return ok(await loginView(slot));
    if (action === 'login.start') {
      if (slot.platform === 'qq') return fail('CONNECTOR_NOT_DISTRIBUTED');
      if (!['wechat','feishu'].includes(slot.platform)) return fail('UNSUPPORTED_LOGIN');
      if (logins.has(slot.id) && args.refresh !== true) return ok(await loginView(slot));
      await closeRuntime(slot);
      const rt = await ensureRuntime(slot, {}); if (typeof rt.login !== 'function') return fail('UNSUPPORTED_LOGIN');
      const run = { controller: new AbortController(), qrPayload: null, qrKind: null }; logins.set(slot.id, run); slot.phase = 'starting'; slot.errorCode = null;
      const current = () => !disposed && logins.get(slot.id) === run && !run.controller.signal.aborted;
      const onQr = qr => { if (!current()) return; run.qrPayload = String(qr.imgContent || qr.scanData || qr.value || qr.url || '').slice(0, 200000); run.qrKind = qr.imgContent ? 'img' : 'text'; slot.phase = 'qr'; };
      run.task = Promise.resolve().then(() => rt.login({ signal: run.controller.signal, timeoutMs: 120000, onQr, onQRCodeReady: onQr, onStatus: value => { if (current() && ['scaned','confirmed'].includes(value)) slot.phase = value; }, source: name, appPreset: { name: 'One Fish', desc: 'One Fish IM bridge' } })).then(async result => {
        if (!current()) return;
        const values = slot.platform === 'wechat' ? { token: result?.credentials?.token, accountId: result?.credentials?.accountId, baseUrl: result?.credentials?.baseUrl } : { appId: result?.client_id, appSecret: result?.client_secret };
        if (slot.platform === 'wechat' && result?.success !== true || !values || Object.values(values).some(v => typeof v !== 'string' || !v.trim())) throw issue('LOGIN_FAILED');
        if (!await persistSecrets(slot, values, current) || !current()) return; slot.phase = 'done'; run.qrPayload = null; run.qrKind = null; await save();
      }).catch(() => { if (current()) { slot.phase = 'error'; slot.errorCode = 'LOGIN_FAILED'; run.qrPayload = null; } });
      await Promise.race([run.task, new Promise(resolve => setImmediate(resolve))]);
      return ok(await loginView(slot));
    }
    if (action === 'start') {
      if (logins.has(slot.id) && !['done','error'].includes(slot.phase)) return fail('BUSY');
      const values = await secrets(slot);
      slot.configured = credentialsReady(slot.platform, values, slot.settings);
      if (!slot.configured) return fail('CONFIG_REQUIRED');
      await closeRuntime(slot); const rt = await ensureRuntime(slot, values); slot.state = 'starting';
      let timer;
      try {
        const result = await Promise.race([Promise.resolve(rt.start()), new Promise((_, reject) => { timer = setTimeout(() => reject(issue('ACTION_TIMEOUT')), 15000); })]);
        if (result === false || !['connected','online'].includes(rt.status?.().state)) throw issue('CONNECT_FAILED');
        slot.state = 'connected'; slot.errorCode = null; return ok(project(slot));
      } catch (error) { await closeRuntime(slot); slot.state = 'error'; slot.errorCode = SAFE_ERROR[error.code] ? error.code : 'CONNECT_FAILED'; throw error; } finally { clearTimeout(timer); }
    }
    return fail('UNKNOWN_ACTION');
  }
  function action(verb, args = {}) {
    if (queued >= 64) return Promise.resolve(fail('BUSY')); queued++;
    const task = tail.catch(() => {}).then(() => perform(verb, args)).catch(error => fail(error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'MODULE_NOT_FOUND' ? 'DEPENDENCY_MISSING' : error.code));
    tail = task.finally(() => { queued--; }); return task;
  }
  async function dispose() { disposed = true; await tail.catch(() => {}); for (const slot of slots.values()) await closeRuntime(slot); await saving.catch(() => {}); registry.dispose(); }
  return { status, action, dispose, sourceForSession: registry.sourceForSession, markSession: registry.markSession };
}
export const apply = (ctx, config = {}) => {
  const identityRegistry = createIdentityRegistry();
  const controller = createBridgeService(ctx, config, { identityRegistry });
  const service = Object.assign(() => controller.dispose(), controller);
  ctx.provide('oneFishBridge', service);
  ctx.provide('sharedMindBridgeTransport', identityRegistry);
  ctx.effect(() => () => service.dispose());
  return service;
};
