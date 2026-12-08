// One Fish service-only session catalog. No profile lookup or private-store fallback.
import { basename } from 'node:path';
export function peekCtxProperty(ctx, key) { try { return ctx?.get?.(key) ?? ctx?.[key]; } catch { return undefined; } }
export function getArchivedSessionIds(ctx) {
  const ids = peekCtxProperty(ctx, 'workspaceRegistry')?.archivedSessionIds;
  return new Set(Array.isArray(ids) ? ids.map(String) : []);
}
export function getSessionProjCache(ctx) { return peekCtxProperty(ctx, 'sessionProjCache') ?? Object.create(null); }
export async function getRegisteredWorkspaces(ctx) {
  const registry = peekCtxProperty(ctx, 'workspaceRegistry');
  if (!registry?.list) return [];
  const entries = await registry.list();
  return (Array.isArray(entries) ? entries : []).filter(row => typeof row?.path === 'string').map(row => ({ id: row.id || row.path, path: row.path, title: row.title || basename(row.path), sessionIds: Array.isArray(row.sessionIds) ? [...row.sessionIds] : [] }));
}
