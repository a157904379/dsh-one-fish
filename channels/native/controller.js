import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const CREDENTIAL_REFS = Object.freeze({ weixin: 'ONE_FISH_WEIXIN_CREDENTIAL', qqbot: 'ONE_FISH_QQBOT_APP_SECRET' });
const CONFIG_FIELDS = {
  weixin: new Set(['cwd','agentPreset','permissionPreset','accessPolicy','allowFrom','imageInputMode','responseTimeoutMs','loginTimeoutMs']),
  qqbot: new Set(['appId','cwd','agentPreset','c2cPolicy','c2cAllowFrom','groupPolicy','groupAllowFrom','requireMentionInGroup','ignoreOtherMentions','imageInputMode','responseTimeoutMs','startupTimeoutMs']),
};
function failure(code, message) { return { ok: false, error: { code, message } }; }
function parse(schema, input) { return typeof schema === 'function' ? schema(input) : schema.parse(input); }
function validArgs(args) { return args !== null && typeof args === 'object' && !Array.isArray(args); }

/** The injected factories make the action contract testable without network access. */
export function createNativeController(ctx, raw = {}, deps) {
  const home = resolve(raw.home || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'one-fish'));
  const lifetime = new AbortController();
  let disposed = false;
  const slots = {
    weixin: { bridge: null, phase: 'offline', error: null, attempt: null, ready: false, busy: null },
    qqbot: { bridge: null, phase: 'offline', error: null, attempt: null, ready: false, busy: null },
  };
  let current = { weixin: { ...(raw.weixin || {}) }, qqbot: { ...(raw.qqbot || {}) } };
  const ref = kind => deps.credentialRef(CREDENTIAL_REFS[kind]);
  async function credentialInfo(kind) {
    try {
      const info = await ctx.credentials.describe(ref(kind));
      return { configured: info?.configured === true, writable: info?.writable === true, available: true };
    } catch { return { configured: false, writable: false, available: false }; }
  }
  function transportConfig(kind) {
    const input = { ...current[kind], cwd: current[kind].cwd || raw.cwd || process.cwd() };
    if (kind === 'weixin') return parse(deps.WeixinConfig, {
      ...input, credentialRef: CREDENTIAL_REFS.weixin, autoLogin: false,
      accessPolicy: input.accessPolicy || 'disabled',
      statePath: join(home, 'native', 'weixin', 'cursors'),
      controlSocketPath: join(home, 'native', 'weixin', 'control.sock'),
    });
    return parse(deps.QqbotConfig, {
      ...input, appId: String(input.appId || ''), appSecretRef: CREDENTIAL_REFS.qqbot,
      accountId: String(input.appId || 'one-fish-qqbot'),
      c2cPolicy: input.c2cPolicy || 'disabled', groupPolicy: input.groupPolicy || 'disabled',
    });
  }
  function ensure(kind) {
    const slot = slots[kind];
    if (!slot.bridge) {
      const Transport = kind === 'weixin' ? deps.WeixinBridge : deps.QqbotBridge;
      slot.bridge = new Transport(ctx, transportConfig(kind));
      if (kind === 'weixin') slot.bridge.readVerifyCode = signal => verificationInput(slot, signal);
    }
    return slot.bridge;
  }
  function verificationInput(slot, signal) {
    const attempt = slot.attempt;
    if (!attempt || disposed || signal?.aborted) return Promise.reject(new Error('OPERATION_CANCELLED'));
    attempt.verification?.reject(new Error('VERIFICATION_REPLACED'));
    const gate = Promise.withResolvers();
    const abort = () => gate.reject(new Error('OPERATION_CANCELLED'));
    signal?.addEventListener('abort', abort, { once: true });
    attempt.phase = 'verification-required'; slot.phase = 'verification-required';
    attempt.verification = gate;
    return gate.promise.finally(() => {
      signal?.removeEventListener('abort', abort);
      if (attempt.verification === gate) delete attempt.verification;
    });
  }
  function publicChannel(kind, info) {
    const slot = slots[kind];
    const connected = slot.bridge?.connected === true && slot.bridge?.stopping !== true;
    return {
      platform: kind === 'weixin' ? 'weixin' : 'qq', transport: kind === 'weixin' ? 'native-ilink' : 'native-qqbot',
      enabled: connected || ['starting','qr','verification-required'].includes(slot.phase), connected,
      configured: info.configured, credentialWritable: info.writable, credentialStoreAvailable: info.available,
      state: connected ? 'connected' : slot.phase === 'connected' ? 'offline' : slot.phase, loginPhase: kind === 'weixin' ? slot.attempt?.phase || 'idle' : 'not-applicable',
      ...(kind === 'qqbot' ? { appIdConfigured: Boolean(String(current.qqbot.appId || '').trim()) } : {}),
      errorCode: slot.error,
    };
  }
  async function status() {
    const [weixin, qqbot] = await Promise.all([credentialInfo('weixin'), credentialInfo('qqbot')]);
    return { ok: true, mounted: !disposed, defaultOffline: true, channels: { weixin: publicChannel('weixin', weixin), qqbot: publicChannel('qqbot', qqbot) } };
  }
  async function stop(kind) {
    const slot = slots[kind];
    if (slot.attempt) { slot.attempt.phase = 'cancelled'; slot.attempt.qrUrl = null; slot.attempt.verification?.reject(new Error('OPERATION_CANCELLED')); }
    const bridge = slot.bridge;
    slot.bridge = null; slot.ready = false; slot.phase = 'offline'; slot.error = null;
    if (bridge) await bridge.stop();
    if (slot.busy) await Promise.allSettled([slot.busy]);
    slot.busy = null;
    return { ok: true, state: 'offline' };
  }
  async function connect(kind) {
    const slot = slots[kind];
    if (slot.busy || slot.phase === 'qr') return failure('CHANNEL_BUSY', '该通道已有连接或登录操作正在进行');
    const info = await credentialInfo(kind);
    if (disposed) return failure('SERVICE_DISPOSED', '通道服务已卸载');
    if (!info.available) return failure('CREDENTIAL_STORE_UNAVAILABLE', '宿主凭据服务尚未就绪');
    if (!info.configured) return failure('CREDENTIAL_NOT_CONFIGURED', '请先在统一设置中完成该通道的登录或凭据配置');
    if (kind === 'qqbot' && !String(current.qqbot.appId || '').trim()) return failure('APP_ID_NOT_CONFIGURED', '请先在统一设置中填写 QQ Bot AppID');
    if ((kind === 'weixin' && slot.bridge?.connected) || (kind === 'qqbot' && slot.bridge?.connected === true)) return { ok: true, state: 'connected', reused: true };
    slot.phase = 'starting'; slot.error = null;
    let bridge;
    try { bridge = ensure(kind); } catch { slot.phase = 'error'; slot.error = 'INVALID_CHANNEL_CONFIG'; return failure(slot.error, '通道配置校验失败'); }
    const work = Promise.resolve().then(() => bridge.start());
    slot.busy = work;
    try {
      await work;
      if (disposed || slot.bridge !== bridge) return failure('OPERATION_CANCELLED', '连接操作已结束');
      if (bridge.connected !== true) throw new Error('CHANNEL_NOT_CONNECTED');
      slot.ready = true; slot.phase = 'connected';
      return { ok: true, state: 'connected' };
    } catch {
      if (disposed || slot.bridge !== bridge) return failure('OPERATION_CANCELLED', '连接操作已结束');
      slot.ready = false; slot.phase = 'error'; slot.error = 'CHANNEL_CONNECT_FAILED';
      try { await bridge.stop(); } catch { /* the generic error below does not expose native errors */ }
      if (slot.bridge === bridge) slot.bridge = null;
      return failure(slot.error, '通道连接未完成，请检查统一设置中的配置与网络状态');
    } finally { if (slot.busy === work) slot.busy = null; }
  }
  function loginSnapshot(attempt, includeQr = false) {
    return { ok: true, attempt: attempt.id, state: attempt.phase, needsVerification: attempt.phase === 'verification-required',
      ...(includeQr && attempt.phase === 'qr' && attempt.qrUrl ? { qrUrl: attempt.qrUrl } : {}),
      ...(attempt.error ? { error: { code: attempt.error, message: '微信扫码登录未完成，请重新发起' } } : {}),
    };
  }
  async function beginWeixinLogin(args) {
    const slot = slots.weixin;
    const info = await credentialInfo('weixin');
    if (disposed) return failure('SERVICE_DISPOSED', '通道服务已卸载');
    if (!info.available || !info.writable) return failure('CREDENTIAL_STORE_NOT_WRITABLE', '宿主凭据服务尚未可写');
    if (slot.attempt && ['starting','qr','verification-required'].includes(slot.attempt.phase)) {
      if (args.refresh !== true) return { ...loginSnapshot(slot.attempt), reused: true };
      await stop('weixin');
    }
    if (slot.busy) return failure('CHANNEL_BUSY', '微信连接操作正在进行');
    let bridge;
    try { bridge = ensure('weixin'); } catch { return failure('INVALID_CHANNEL_CONFIG', '微信通道配置校验失败'); }
    const attempt = { id: randomUUID(), phase: 'starting', qrUrl: null, error: null };
    slot.attempt = attempt; slot.phase = 'starting'; slot.error = null;
    const active = () => !disposed && slot.attempt === attempt && slot.bridge === bridge && attempt.phase !== 'cancelled';
    const task = Promise.resolve().then(() => bridge.requestLogin(lifetime.signal, false)).then(async result => {
      if (!active()) return;
      attempt.phase = 'qr'; attempt.qrUrl = result.url; slot.phase = 'qr';
      await result.completion; // credentials remain inside the native transport; never return them
      if (!active()) return;
      attempt.phase = 'connected'; attempt.qrUrl = null; slot.phase = 'connected'; slot.ready = true;
    }).catch(() => {
      if (!active()) return;
      attempt.phase = 'error'; attempt.qrUrl = null; attempt.error = 'WEIXIN_LOGIN_FAILED'; slot.error = attempt.error;
      slot.phase = bridge.connected ? 'connected' : 'error';
    });
    slot.busy = task;
    void task.finally(() => { if (slot.busy === task) slot.busy = null; });
    return loginSnapshot(attempt);
  }
  async function configure(kind, patch) {
    if (!validArgs(patch) || Object.keys(patch).some(key => !CONFIG_FIELDS[kind].has(key))) return failure('INVALID_CONFIG_FIELDS', '配置字段不受支持；秘密值请使用专用凭据动作');
    if (slots[kind].busy || slots[kind].ready || slots[kind].bridge?.connected) return failure('CHANNEL_BUSY', '请先停止该通道再保存连接配置');
    const candidate = { ...current[kind], ...patch };
    const previousChannel = current[kind]; current[kind] = candidate;
    try { transportConfig(kind); } catch { current[kind] = previousChannel; return failure('INVALID_CHANNEL_CONFIG', '通道配置校验失败'); }
    const editor = ctx.configEditor || ctx.get?.('configEditor');
    const persist = typeof raw.persistConfig === 'function' ? raw.persistConfig : editor?.edit && ctx.fiber?.entry ? async (channel, values) => {
      const section = raw.configSection || 'native';
      await editor.edit(ctx.fiber.entry, previous => ({ ...previous, [section]: { ...(previous[section] || {}), [channel]: { ...(previous[section]?.[channel] || {}), ...values } } }));
    } : null;
    if (!persist) { current[kind] = previousChannel; return failure('CONFIG_EDITOR_UNAVAILABLE', '当前宿主未提供该通道的配置编辑入口'); }
    try {
      await persist(kind, patch);
      return { ok: true, saved: true };
    } catch { current[kind] = previousChannel; return failure('CONFIG_SAVE_FAILED', '通道配置保存未完成'); }
  }
  async function action(name, args = {}) {
    if (disposed) return failure('SERVICE_DISPOSED', '通道服务已卸载');
    if (!validArgs(args)) return failure('INVALID_ARGUMENTS', '动作参数须为对象');
    if (name === 'status') return status();
    if (name === 'weixin.login.start') return beginWeixinLogin(args);
    if (name === 'weixin.login.poll') {
      const attempt = slots.weixin.attempt;
      if (!attempt || typeof args.attempt !== 'string' || attempt.id !== args.attempt) return failure('LOGIN_ATTEMPT_NOT_FOUND', '登录操作已结束或已更新');
      if (attempt.phase === 'qr') attempt.qrUrl = slots.weixin.bridge?.connectionAttempt?.qrUrl || attempt.qrUrl;
      const snapshot = loginSnapshot(attempt, true);
      if (!snapshot.qrUrl) return snapshot;
      let qr;
      try {
        const render = deps.renderQr ?? (async url => (await import('qrcode')).default.toDataURL(url, { width: 280, margin: 2 }));
        qr = await render(snapshot.qrUrl);
      } catch {
        if (disposed || slots.weixin.attempt !== attempt) return failure('LOGIN_ATTEMPT_NOT_FOUND', '登录操作已结束或已更新');
        if (attempt.phase !== 'qr') return loginSnapshot(attempt);
        attempt.qrUrl = slots.weixin.bridge?.connectionAttempt?.qrUrl || attempt.qrUrl;
        if (attempt.qrUrl !== snapshot.qrUrl) return loginSnapshot(attempt, true);
        return { ...failure('QR_RENDER_FAILED', '二维码图片生成未完成，请重新查询登录状态'), qrUrl: snapshot.qrUrl };
      }
      if (disposed || slots.weixin.attempt !== attempt) return failure('LOGIN_ATTEMPT_NOT_FOUND', '登录操作已结束或已更新');
      if (attempt.phase === 'qr') attempt.qrUrl = slots.weixin.bridge?.connectionAttempt?.qrUrl || attempt.qrUrl;
      if (attempt.phase !== 'qr' || attempt.qrUrl !== snapshot.qrUrl) return loginSnapshot(attempt, true);
      return { ...snapshot, qr };
    }
    if (name === 'weixin.login.verify') {
      const attempt = slots.weixin.attempt;
      if (!attempt || args.attempt !== attempt.id || !attempt.verification || attempt.phase !== 'verification-required') return failure('VERIFICATION_NOT_PENDING', '当前没有待输入的微信验证数字');
      if (typeof args.value !== 'string' || !/^[0-9]{1,12}$/.test(args.value.trim())) return failure('INVALID_VERIFICATION_CODE', '请在登录界面输入手机微信显示的数字');
      const gate = attempt.verification;
      attempt.phase = 'qr'; slots.weixin.phase = 'qr';
      gate.resolve(args.value.trim());
      return { ok: true, state: 'verifying' };
    }
    if (name === 'weixin.login.cancel') { const result = await stop('weixin'); return { ...result, state: 'cancelled' }; }
    if (name === 'weixin.connect' || name === 'qqbot.connect') return connect(name.split('.')[0]);
    if (name === 'weixin.disconnect' || name === 'qqbot.disconnect') {
      try { return await stop(name.split('.')[0]); } catch { return failure('CHANNEL_STOP_FAILED', '通道停止尚未完成'); }
    }
    if (name === 'weixin.configure' || name === 'qqbot.configure') return configure(name.split('.')[0], args);
    if (name === 'qqbot.secret.set') {
      if (typeof args.value !== 'string' || !args.value.trim() || args.value.length > 16384) return failure('INVALID_CREDENTIAL_VALUE', '请填写有效的 QQ Bot Secret');
      try { await ctx.credentials.set(ref('qqbot'), args.value); return { ok: true, configured: true }; }
      catch { return failure('CREDENTIAL_SAVE_FAILED', '凭据保存未完成'); }
    }
    return failure('UNKNOWN_NATIVE_ACTION', '未识别的原生通道动作');
  }
  async function dispose() {
    if (disposed) return;
    disposed = true; lifetime.abort();
    await Promise.allSettled([stop('weixin'), stop('qqbot')]);
  }
  return { status, action, dispose, home };
}
