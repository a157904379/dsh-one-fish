const BOOLS = new Set(['learningEnabled', 'personaEverywhere']);
const LIMITS = Object.freeze({ contextChars: [400,12000], memoryChars: [100,8000], personaChars: [100,3000], maxRecall: [1,20], expressionChars: [0,800], maxExpressions: [0,4], maxDailyCalls: [0,100], learningCooldownMs: [1000,86400000], observationChars: [100,6000] });
const object = value => value != null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const fail = (code, message) => ({ ok: false, error: { code, message } });
export const MEMORY_ACTIONS = Object.freeze(['status','actions','config.get','config.patch','sync','maintain','learning.run']);
export function publicMemoryConfig(config = {}) {
  return Object.fromEntries([...BOOLS, ...Object.keys(LIMITS)].map(key => [key, config[key]]));
}

/** Owner-facing local management API. Identity-sensitive recall stays agent-scoped. */
export function createMemoryControl({ ctx, raw, store, config, sync, learnPending, disposed, onConfigChange = () => {} }) {
  function status() {
    if (disposed()) return { ok: false, module: 'one-fish-memory', state: 'disposed', error: { code: 'SERVICE_DISPOSED', message: '记忆服务已卸载' } };
    const value = store.status();
    return { ok: true, module: 'one-fish-memory', state: 'ready', defaultOffline: true, learningEnabled: config.learningEnabled === true, ...value, lastSocialContext: store.getMeta('lastSocialContext', null) };
  }
  async function patchConfig(patch) {
    if (!object(patch) || Object.keys(patch).some(key => !BOOLS.has(key) && !Object.hasOwn(LIMITS, key))) return fail('INVALID_MEMORY_CONFIG', '记忆配置字段不受支持');
    for (const [key, value] of Object.entries(patch)) {
      if (BOOLS.has(key)) { if (typeof value !== 'boolean') return fail('INVALID_MEMORY_CONFIG', '记忆开关须为布尔值'); }
      else { const [min, max] = LIMITS[key]; if (!Number.isInteger(value) || value < min || value > max) return fail('INVALID_MEMORY_CONFIG', '记忆预算超出允许范围'); }
    }
    const editor = ctx.configEditor || ctx.get?.('configEditor');
    const persist = typeof raw.persistConfig === 'function' ? raw.persistConfig : editor?.edit && ctx.fiber?.entry ? async values => {
      const section = raw.configSection || 'memory';
      await editor.edit(ctx.fiber.entry, previous => ({ ...previous, [section]: { ...(previous[section] || {}), ...values } }));
    } : null;
    if (!persist) return fail('CONFIG_EDITOR_UNAVAILABLE', '当前宿主未提供记忆配置编辑入口');
    try { await persist(patch); } catch { return fail('CONFIG_SAVE_FAILED', '记忆配置保存未完成'); }
    Object.assign(config, patch); Object.assign(store.config, patch); onConfigChange(patch);
    return { ok: true, saved: true, config: publicMemoryConfig(config) };
  }
  async function action(name, args = {}) {
    if (disposed()) return fail('SERVICE_DISPOSED', '记忆服务已卸载');
    if (!object(args)) return fail('INVALID_ARGUMENTS', '动作参数须为对象');
    try {
      if (name === 'status') return status();
      if (name === 'actions') return { ok: true, actions: [...MEMORY_ACTIONS] };
      if (name === 'config.get') return { ok: true, config: publicMemoryConfig(config) };
      if (name === 'config.patch') return patchConfig(args.patch);
      if (name === 'sync') { const result = sync(true); return { ok: result?.ok === true, result }; }
      if (name === 'maintain') return { ok: true, result: store.maintain() };
      if (name === 'learning.run') {
        if (config.learningEnabled !== true) return fail('LEARNING_DISABLED', '请先在统一设置中显式开启学习');
        await learnPending(); return status();
      }
      return fail('UNKNOWN_MEMORY_ACTION', '未识别的记忆管理动作');
    } catch { return fail('MEMORY_ACTION_FAILED', '记忆管理动作尚未完成'); }
  }
  return { status, action };
}
