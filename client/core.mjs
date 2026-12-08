const TARGETS = ['memory', 'social', 'native', 'tieba', 'bridge'];
const SECRET_KEY = /password|secret|token|cookie|credential|authorization|api.?key|bduss|stoken|qrUrl|^qr$|^image$/i;

export class ClientError extends Error {
  constructor(code, message, details) { super(message || code); this.name = 'ClientError'; this.code = code; this.details = details; }
}

export function errorDetail(value, fallback = 'ACTION_FAILED') {
  if (typeof value === 'string' && value.trim()) return { code: fallback, message: value };
  if (!value || typeof value !== 'object') return { code: fallback, message: '' };
  const nested = value.error ?? value.result?.error ?? value.value?.error;
  const detail = typeof nested === 'string' ? { message: nested } : nested || {};
  return { code: detail.code || value.code || value.result?.code || fallback, message: detail.message || value.message || '' };
}

export function assertSuccess(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ClientError('INVALID_RESPONSE');
  const failed = [value, value.result, value.value].find(item => item?.ok === false);
  if (failed) { const detail = errorDetail(failed); throw new ClientError(detail.code, detail.message, failed); }
  if (value.ok !== true) throw new ClientError('INVALID_RESPONSE');
  // Some login protocols use ok:true while their terminal phase carries an error.
  const errored = [value, value.result, value.value].find(item => (item?.error || item?.errorCode) && ['error', 'failed'].includes(item.state || item.phase));
  if (errored) { const detail = errorDetail(errored, errored.errorCode || 'ACTION_FAILED'); throw new ClientError(detail.code, detail.message, errored); }
  return value;
}

export function publicResult(value, depth = 0) {
  if (depth > 10) return null;
  if (Array.isArray(value)) return value.slice(0, 100).map(item => publicResult(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SECRET_KEY.test(key))
    .map(([key, item]) => [key, publicResult(item, depth + 1)]));
  if (typeof value === 'string') return value.replace(/\b(?:BDUSS|STOKEN|token|cookie|password|secret)\s*[:=]\s*[^\s,;]+/gi, '[redacted]').slice(0, 8000);
  return value;
}

export function personaCatalog(response) {
  const value = resultValue(response);
  return { card: value?.current?.card ?? null, templates: Array.isArray(value?.templates) ? value.templates.filter(item => typeof item?.id === 'string' && item.card && typeof item.card === 'object') : [] };
}
export function updatePersonaCard(card, patch) {
  const previous = card?.data ?? card ?? {};
  return card?.data ? { ...card, data: { ...previous, ...patch } } : { spec: 'chara_card_v2', spec_version: '2.0', data: { ...previous, ...patch } };
}
export function resultValue(value) { return value?.result ?? value?.value ?? value; }
export function componentState(status, target) { return status?.components?.[target]?.status ?? {}; }
export function componentReady(status, target) { return status?.ok === true && status?.components?.[target]?.ready === true; }
export function lines(value) { return String(value || '').split(/[\n,，]+/).map(item => item.trim()).filter(Boolean); }
export function imageSource(value) { return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null; }
export function loginLink(value) {
  if (typeof value !== 'string') return null;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function screenshotPoint(event, width, height) {
  const box = event.currentTarget.getBoundingClientRect();
  if (!(width > 0 && height > 0 && box.width > 0 && box.height > 0)) throw new ClientError('INVALID_COORDINATES');
  return { x: Math.min(width - 1, Math.max(0, Math.round((event.clientX - box.left) * width / box.width))), y: Math.min(height - 1, Math.max(0, Math.round((event.clientY - box.top) * height / box.height))) };
}
export function parseObject(text) {
  let value;
  try { value = JSON.parse(text || '{}'); } catch { throw new ClientError('INVALID_JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ClientError('OBJECT_REQUIRED');
  return value;
}
export function containsSecret(value) {
  return value && typeof value === 'object' && Object.entries(value).some(([key, item]) => SECRET_KEY.test(key) || containsSecret(item));
}

export function formPatch(fields, draft) {
  const patch = {};
  for (const field of fields) {
    const value = draft[field.name];
    if (value === undefined || value === '' && ['boolean', 'number', 'select'].includes(field.type)) continue;
    let parsed = value;
    if (field.type === 'boolean') parsed = value === true || value === 'true';
    if (field.type === 'number') {
      parsed = Number(value);
      if (!Number.isInteger(parsed) || field.min !== undefined && parsed < field.min || field.max !== undefined && parsed > field.max) throw new ClientError('INVALID_NUMBER', field.name);
    }
    if (field.type === 'list') parsed = lines(value);
    const path = field.name.split('.');
    let node = patch;
    for (const key of path.slice(0, -1)) node = node[key] ??= {};
    node[path.at(-1)] = parsed;
  }
  return patch;
}
export function draftFrom(fields, config) {
  return Object.fromEntries(fields.filter(field => !field.secret).map(field => {
    let value = config;
    for (const key of field.name.split('.')) value = value?.[key];
    return [field.name, value === undefined ? undefined : Array.isArray(value) ? value.join('\n') : typeof value === 'boolean' ? String(value) : String(value)];
  }).filter(([,value]) => value !== undefined));
}

export function redactSubmitted(message, args) {
  let text = String(message || '');
  const visit = (value, sensitive = false) => {
    if (typeof value === 'string' && sensitive && value) text = text.split(value).join('[redacted]');
    else if (value && typeof value === 'object') for (const [key,item] of Object.entries(value)) visit(item, sensitive || SECRET_KEY.test(key) || key === 'value');
  };
  visit(args);
  return text;
}

export function createApi(send = (input, init) => globalThis.fetch(input, init)) {
  const reads = new Set();
  let disposed = false;
  async function request(route, body, read = false) {
    if (disposed) throw new ClientError('DISPOSED');
    const controller = new AbortController();
    if (read) reads.add(controller);
    try {
      const response = await send(`api/one-fish/${route}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(read ? { signal: controller.signal } : {}) });
      let value;
      try { value = await response.json(); } catch { throw new ClientError('INVALID_RESPONSE'); }
      if (!response.ok) { const detail = errorDetail(value, `HTTP_${response.status}`); throw new ClientError(detail.code, detail.message, value); }
      return assertSuccess(value);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new ClientError(error.code || 'NETWORK_ERROR', redactSubmitted(error.message, body?.args));
    } finally { reads.delete(controller); }
  }
  return {
    status: () => request('status', undefined, true),
    action(target, action, args = {}, read = false) {
      if (!TARGETS.includes(target) || typeof action !== 'string' || !action.trim() || !args || typeof args !== 'object' || Array.isArray(args)) return Promise.reject(new ClientError('INVALID_ARGUMENTS'));
      const reading = read || ['status','actions','capabilities','config.get','list','weixin.login.poll','login.poll'].includes(action) || target === 'social' && action === 'request' && args.method === 'GET';
      return request('action', { target, action, args }, reading);
    },
    dispose() { disposed = true; for (const controller of reads) controller.abort(); reads.clear(); },
  };
}

// Shared synchronous gate closes the double-click window before React re-renders.
export function createGate() {
  let active = false;
  return { get pending() { return active; }, async run(work) {
    if (active) throw new ClientError('ACTION_PENDING');
    active = true;
    try { return await work(); } finally { active = false; }
  } };
}
