export const VERSION = '2.0.0';
export const SERVICE_KEYS = Object.freeze({ memory: 'oneFishMind', social: 'oneFishSocial', native: 'oneFishNative', tieba: 'oneFishTieba', bridge: 'oneFishBridge' });
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = (code, error) => ({ ok: false, code, error });

/** UI and agent callers execute the same built-in service method. */
export function createController(ctx, { disabled = [] } = {}) {
  let disposed = false;
  const get = target => { try { return ctx.get(SERVICE_KEYS[target]); } catch { return undefined; } };
  const controller = {
    async status() {
      const components = {};
      for (const [target, key] of Object.entries(SERVICE_KEYS)) {
        const service = get(target);
        try {
          const status = await service?.status?.();
          components[target] = { ready: !!service && !disposed && status?.ready !== false, service: key, ...(status === undefined ? {} : { status }), ...(!service ? { reason: disabled.includes(target) ? 'DISABLED' : 'WAITING_FOR_HOST_SERVICES' } : {}) };
        } catch { components[target] = { ready: false, reason: 'STATUS_FAILED', error: 'The component status query failed.' }; }
      }
      return { ok: !disposed, version: VERSION, components, defaultNetworkEnabled: false, defaultBackgroundEnabled: false };
    },
    async action(input = {}) {
      if (disposed) return fail('DISPOSED', 'The unified host has been unloaded.');
      if (!isRecord(input)) return fail('INVALID_REQUEST', 'An action object is required.');
      const { target, action, args = {} } = input;
      if (target === 'host' && action === 'status') return controller.status();
      if (!Object.hasOwn(SERVICE_KEYS, target)) return fail('UNKNOWN_TARGET', 'Choose memory, social, native, tieba or bridge.');
      if (typeof action !== 'string' || !action || !isRecord(args)) return fail('INVALID_REQUEST', 'action must be a nonempty string and args must be an object.');
      const service = get(target);
      if (!service || typeof service.action !== 'function') return fail('COMPONENT_NOT_READY', `${target}: ${disabled.includes(target) ? 'disabled' : 'waiting for required DSH services'}`);
      try {
        const result = await service.action(action, args);
        if (result === undefined) return fail('EMPTY_RESULT', `${target}.${action} did not return an execution result.`);
        return result;
      } catch { return fail('ACTION_FAILED', 'The component action failed before returning a result.'); }
    },
    dispose() { disposed = true; },
  };
  return controller;
}

/** Register below DSH's shared API, inheriting its owner/credential/origin checks. */
export function registerHttp(ctx, controller) {
  const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/one-fish/status', methods: ['GET'], requestBody: 'buffered',
    fetch: async () => json(await controller.status()),
  }));
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/one-fish/action', methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let input;
      try { input = await request.json(); } catch { return json(fail('INVALID_JSON', 'Expected a JSON object.'), 400); }
      if (!isRecord(input)) return json(fail('INVALID_REQUEST', 'Expected a JSON object.'), 400);
      const result = await controller.action(input);
      return json(result, result?.ok === false ? 409 : 200);
    },
  }));
}
