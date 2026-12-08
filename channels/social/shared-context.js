/** Resolve the unified service lazily so root registration order stays irrelevant. */
export function resolveSharedMind(ctx, options = {}) {
  if (typeof options.getSharedMind === 'function') {
    try { const service = options.getSharedMind(); if (service) return service; } catch { /* service may not be registered yet */ }
  }
  for (const name of ['oneFishMind', 'sharedMind']) {
    try { const service = ctx.get?.(name); if (service) return service; } catch { /* optional service */ }
  }
  return null;
}
