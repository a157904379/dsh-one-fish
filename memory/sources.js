import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, statSync, readFileSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveMemoryPaths } from './paths.js';
import { externalScope, isConversationMessage, currentScopeMessage, isTiebaRoundMessage } from './channels.js';
import { syncStyleSources } from './style-sources.js';

// Read-only source adapters. Only the derived MindStore is written. In particular,
// no fish/Prime migration, import, pragma checkpoint, diary read or network call.
const PAGE = 256;
const SMALL = 512;
const MAX_TRACKED = 12000;
const RESCAN_MS = 60_000;
const MAX_TEXT = 6000;
const PREFIX = 'shared-mind:sources:v1:';
const FISH_SOURCES = new Set(['fish-soul/qq', 'fish-soul/bili', 'fish-soul/douyin', 'fish-soul/proactive']);
const RETIRE_REASONS = new Set(['conflict', 'superseded', 'manual', 'obsolete']);
const identityCache = new Map();
const hash = (x) => createHash('sha256').update(String(x)).digest('hex');
const txt = (x, max = MAX_TEXT) => String(x ?? '').replace(/\u0000/g, '').slice(0, max);
const json = (s, fallback = {}) => { try { return JSON.parse(s); } catch { return fallback; } };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const toMs = (v, fallback = 0) => {
  const n = typeof v === 'number' ? v : Date.parse(String(v ?? ''));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
function homeOf(home) { return resolveMemoryPaths({home}).home; }
function fishDirectory(home, explicit) { return explicit ? resolve(explicit) : join(home, 'social'); }
function fileStamp(file) {
  try { const s = statSync(file); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; }
  catch { return ''; }
}
function dbStamp(file) { return `${fileStamp(file)}|${fileStamp(`${file}-wal`)}`; }
function openReadOnly(file) {
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  return db;
}
function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}
function messageText(m) {
  if (typeof m?.content === 'string') return m.content;
  return Array.isArray(m?.content) ? m.content.filter((b) => b?.type === 'text').map((b) => txt(b.text, 12000)).join('\n') : '';
}
function groupAudience(channelId) {
  const c = txt(channelId, 240);
  return c.startsWith('group:') ? c : `group:${c || 'unknown'}`;
}
function groupChannel(channelId, chatType) {
  return chatType === 'group' || /^(group:|douyin-group:|bili-group:)/.test(channelId);
}
function unknownOwner(channelId, sessionId) {
  return `user:unknown:${hash(channelId || sessionId || 'unbound').slice(0, 20)}`;
}
function ownerFor(db, channelId, source = {}) {
  if (!db || !tableExists(db, 'person')) return '';
  const platform = String(source.kind ?? '').endsWith('/douyin') || channelId.startsWith('douyin') ? 'douyin'
    : String(source.kind ?? '').endsWith('/bili') || channelId.startsWith('bili:') ? 'bili' : 'qq';
  const column = platform === 'douyin' ? 'douyin_uid' : platform === 'bili' ? 'bili_uid' : 'qq_uin';
  const explicit = source.userId == null ? '' : String(source.userId);
  // In a group, group id is never evidence for a person's identity.
  const fromChannel = groupChannel(channelId, source.chatType) ? '' : channelId.slice(channelId.indexOf(':') + 1);
  const id = explicit || fromChannel;
  if (!id) return '';
  try {
    const p = db.prepare(`SELECT canonical_id FROM person WHERE ${column}=? AND deleted_at IS NULL LIMIT 1`).get(id);
    return p?.canonical_id ? `user:${p.canonical_id}` : '';
  } catch { return ''; }
}

/** Resolve this turn's audience. Current gateway metadata outranks a merged chat binding. */
export function classifyAgent(agent, messages = [], home, sourcePaths = {}) {
  const external=externalScope(agent,messages);
  if(external) return external;
  const root = homeOf(home);
  const sessionId = txt(agent?.id ?? agent?.session?.id ?? '', 240);
  const list = Array.isArray(messages) ? messages : [];
  const current = currentScopeMessage(list);
  const latestHuman = isConversationMessage(current) ? current : null;
  const liveFish = FISH_SOURCES.has(current?.source?.kind) ? current : null;
  const observer = {role:'observer',subject:'user:unknown',audience:'public',sessionId,platform:'other',canObserve:false};
  // Only the built-in round runner's complete source tuple grants this public
  // scope. Text, previous operator inputs and partial/foreign tuples do not.
  if (isTiebaRoundMessage(current)) {
    return {role:'tieba',subject:'self',audience:'public',platform:'tieba',sessionId};
  }
  if ((current && !latestHuman && !liveFish) || (list.length && !current)) return observer;
  if (!liveFish && (process.env.TIEBA_DUTY_NO_SCHEDULE === '1' || process.env.TIEBA_ROUND_ID)) {
    return { role: 'tieba', subject: 'self', audience: 'public', sessionId };
  }
  const tiebaTask = latestHuman?.source?.kind === 'user'
    && /^(?:你现在)?替(?:使用者|用户)刷一轮贴吧(?:[。！!\s]|$)/u.test(messageText(latestHuman).trim());
  if (!liveFish && tiebaTask) return { role: 'tieba', subject: 'self', audience: 'public', sessionId };
  const file = join(fishDirectory(root,sourcePaths.socialDir || sourcePaths.fishDir), 'soul.db');
  const stamp = dbStamp(file);
  const cacheKey = `${file}:${sessionId}`;
  let cached = identityCache.get(cacheKey);
  let binding = cached?.stamp === stamp ? cached.binding : undefined;
  let db;
  try {
    db = openReadOnly(file);
    if (binding === undefined && db && tableExists(db, 'chat_session')) {
      binding = db.prepare("SELECT channel,channel_id,status FROM chat_session WHERE session_id=? LIMIT 1").get(sessionId) ?? null;
      // Do not cache negative results: INSERT happens after agents.create().
      if (binding) {
        if (identityCache.size > 500) identityCache.clear();
        identityCache.set(cacheKey, { stamp, binding });
      }
    }
    if (liveFish || binding || sessionId.startsWith('fish-soul-')) {
      if(!liveFish && list.some(m=>m?.source?.kind==='user')) return {role:'fish',subject:'user:master',audience:'private',sessionId,platform:'web',identityVerified:true,canObserve:true};
      const source = liveFish?.source ?? {};
      const platform=String(source.kind || '').split('/')[1] || (binding?.channel==='qq'?'qq':binding?.channel) || 'fish';
      const actorKey=source.userId ? hash(`fish:${platform}:${source.userId}`) : '';
      const verified=Boolean(liveFish && source.kind!=='fish-soul/proactive' && source.userId && (platform!=='douyin' || /^douyin:\d+$/.test(String(source.userId))));
      const fallback=verified ? `user:channel:${platform}:${actorKey.slice(0,32)}` : '';
      const channelId = txt(source.channelId ?? (source.groupId ? `group:${source.groupId}` : ''), 240);
      if (liveFish && groupChannel(channelId, source.chatType)) {
        const audience = groupAudience(channelId || `group:${source.groupId ?? 'unknown'}`);
        const subject = (verified ? ownerFor(db,channelId,source) : '') || fallback || unknownOwner(channelId,sessionId);
        return { role:'fish',subject,audience,sessionId,channelId,platform,transport:'fish',actorKey,identityVerified:verified,canObserve:verified };
      }
      // Without a current gateway source, a binding may have been merged. Its
      // channel establishes the plugin, not the current speaker: fail closed.
      const owner = verified ? ownerFor(db,channelId,source) : '';
      return { role:'fish',subject:owner || fallback || unknownOwner(channelId,sessionId),audience:'private',sessionId,channelId,platform,transport:'fish',actorKey,identityVerified:verified,canObserve:verified };
    }
  } catch {
    if (liveFish || sessionId.startsWith('fish-soul-')) {
      const channelId = txt(liveFish?.source?.channelId, 240);
      const inGroup = groupChannel(channelId, liveFish?.source?.chatType);
      const audience = inGroup ? groupAudience(channelId) : 'private';
      return { role: 'fish', subject: inGroup ? audience : unknownOwner(channelId, sessionId), audience, sessionId, channelId };
    }
  } finally { db?.close(); }
  if(!current || current.source?.kind!=='user') return observer;
  return {role:'operator',subject:'user:master',audience:'private',sessionId,platform:'web',identityVerified:true,canObserve:true};
}

// Credentials never become memories, even in a private lane. Public imports also
// drop machine/account-bearing lines, instead of teaching the model those details.
function cleanText(value, audience) {
  let s = txt(value, 60000).replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]')
    .replace(/\b(?:BDUSS|STOKEN|authorization|access_token|api[_-]?key|password|passwd|cookie|secret)\s*[:=]\s*[^\s,，;；]+/gi, '[REDACTED]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]');
  if (audience === 'public') {
    s = s.split('\n').filter((line) => !/(?:\/(?:home|root|etc|tmp|var|Users)\/|[A-Z]:\\|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:ssh|BDUSS|STOKEN|cookie|api[_-]?key|password|hostname)\b|(?:主人|用户)的(?:账号|密码|住址|手机号|私事))/i.test(line)).join('\n');
  }
  return s.trim().slice(0, MAX_TEXT);
}
function retire(store, source, item, reason) {
  if (typeof store.retireExternal === 'function') store.retireExternal(source, item.sourceId, { reason });
  else store.upsertExternal({ ...item, source, state: 'retired', content: '' });
}
function retireAll(store, source, records, reason) {
  for (const item of Object.values(records ?? {}).slice(0, MAX_TRACKED)) retire(store, source, item, reason);
}
function publish(store, source, item, previous) {
  const evidence = hash(JSON.stringify([item.subject, item.audience, item.content, item.kind, item.state ?? 'active']));
  const fingerprint = hash(JSON.stringify([evidence, item.importance]));
  const old = previous[item.sourceId];
  if (!old || old.fingerprint !== fingerprint) {
    store.upsertExternal({ ...item, source,
      // Source importance may change, but a timestamp/recall-only change is not new evidence.
      updatedAt: old?.evidence === evidence ? old.updatedAt : (item.updatedAt ?? item.at),
    });
    if(item.state!=='retired' && item.content && ((source==='fish' && item.audience==='public') || source==='tieba-report' || source==='tieba-event')) {
      store.observe({source:source==='fish'?'reading:fish':'reading:'+source,sourceId:`${item.sourceId}:${evidence.slice(0,20)}`,subject:item.subject,audience:item.audience,text:item.content,at:item.updatedAt ?? item.at});
    }
  }
  return { sourceId: item.sourceId, subject: item.subject, audience: item.audience, kind: item.kind,
    importance: item.importance, at: item.at,
    updatedAt: old?.evidence === evidence ? old.updatedAt : (item.updatedAt ?? item.at), evidence, fingerprint };
}
function fishItem(row) {
  const channelId = txt(row.channel_id, 240);
  const owner = txt(row.owner_id, 240);
  let audience = 'private';
  if (row.visibility !== 'private' && groupChannel(channelId, row.channel)) audience = groupAudience(channelId);
  else if (row.visibility !== 'private' && owner === 'self' && /^(bili|douyin)$/.test(row.channel)
    && /^(bili|douyin):video:/.test(channelId)) audience = 'public';
  const subject = owner === 'self' || /^(?:user:|group:)/.test(owner) ? owner : unknownOwner(channelId, `fish:${row.id}`);
  const active = row.character_id === 'feiyu' && row.status === 'active' && row.valid_to == null && row.superseded_by == null;
  const content = cleanText(row.content, audience);
  return { sourceId: String(row.id), subject, audience, content, kind: txt(row.kind || 'event', 60),
    importance: Math.max(1, Math.min(5, Number(row.importance) || 1)),
    at: toMs(row.created_at, 1), updatedAt: toMs(row.updated_at, toMs(row.created_at, 1)), state: active && content ? 'active' : 'retired' };
}
function primeItem(row) {
  const metadata = typeof row.metadata_json === 'string' ? json(row.metadata_json, null) : row.metadata_json;
  const marker = metadata?.dsh_superseded;
  const validity = metadata?.dsh_validity;
  const retired = (marker && typeof marker.at === 'string' && marker.at && RETIRE_REASONS.has(marker.reason))
    || metadata?.retired === true || metadata?.deleted === true || metadata?.retired_at
    || ['retired', 'superseded', 'deleted', 'obsolete'].includes(metadata?.state)
    || (validity && ['retired', 'superseded'].includes(validity.state));
  const content = cleanText(row.content, 'private');
  // Historical valid_to is not a deletion. Do not silently rewrite the meaning
  // of Prime's source marker, nor promote work/tool observations to public facts.
  return { sourceId: String(row.record_id), subject: 'user:master', audience: 'private', content,
    kind: txt(row.type || 'fact', 80), importance: Math.max(1, Math.min(5, Math.round((Number(row.priority) || 50) / 20))),
    at: toMs(row.timestamp_str, toMs(row.created_time, 1)), updatedAt: toMs(row.updated_time, toMs(row.created_time, 1)), state: retired || !metadata || !content ? 'retired' : 'active' };
}
function syncDatabase(store, { source, file, table, mapper, now, force = false }) {
  const key = `${PREFIX}${source}`;
  const state = store.getMeta(key, {}) || {};
  const previous = state.records ?? {};
  const stamp = dbStamp(file);
  if (!fileStamp(file)) {
    if (Object.keys(previous).length) retireAll(store, source, previous, 'source-missing');
    store.setMeta(key, { records: {}, stamp, checkedAt: now });
    return { source, imported: 0, missing: true };
  }
  if (!force && !state.pending && !state.unavailable && stamp === state.stamp && now - (state.checkedAt || 0) < RESCAN_MS) return { source, skipped: true };
  let db;
  try {
    db = openReadOnly(file);
    if (!db || !tableExists(db, table)) throw new Error('schema-unavailable');
    db.exec('BEGIN');
    const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
    // Small databases get a full, consistent snapshot. Retirement metadata can
    // change without touching content or updated_time, so read it on each pass.
    if (count <= SMALL) {
      const rows = db.prepare(`SELECT * FROM ${table} LIMIT ?`).all(SMALL + 1);
      db.exec('ROLLBACK');
      const records = {};
      for (const row of rows) {
        const item = mapper(row);
        records[item.sourceId] = publish(store, source, item, previous);
      }
      for (const [id, item] of Object.entries(previous)) if (!own(records, id)) retire(store, source, item, 'source-record-removed');
      store.setMeta(key, { records, stamp, checkedAt: now, pending: false });
      return { source, rows: rows.length, imported: rows.length, pending: false };
    }
    // Keep a persistent rowid cursor even while the upstream WAL changes. Never
    // retire page-external rows: only a completed scan can identify missing ids.
    const scanStamp = state.pending ? state.scanStamp : stamp;
    const cursor = state.pending ? Number(state.cursor) || 0 : 0;
    const seen = state.pending ? { ...(state.seen ?? {}) } : {};
    const records = { ...previous };
    const rows = state.phase === 'verify' ? []
      : db.prepare(`SELECT rowid AS __source_rowid,* FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT ?`).all(cursor, PAGE);
    let nextCursor = cursor;
    for (const row of rows) {
      nextCursor = Number(row.__source_rowid);
      const item = mapper(row);
      if (Object.keys(records).length >= MAX_TRACKED && !own(records, item.sourceId)) continue;
      seen[item.sourceId] = true;
      records[item.sourceId] = publish(store, source, item, previous);
    }
    let verify = Array.isArray(state.verify) ? state.verify : null;
    const missing = new Set(Array.isArray(state.missing) ? state.missing : []);
    const phase = rows.length < PAGE ? 'verify' : 'scan';
    const idColumn = table === 'memory' ? 'id' : 'record_id';
    if (phase === 'verify' && !verify) verify = Object.keys(records).filter((id) => !own(seen, id));
    let checked = 0;
    if (phase === 'verify' && verify?.length) {
      const part = verify.slice(0, PAGE);
      verify = verify.slice(PAGE);
      const found = new Set(db.prepare(`SELECT ${idColumn} AS sourceId FROM ${table} WHERE ${idColumn} IN (${part.map(() => '?').join(',')})`).all(...part).map((x) => String(x.sourceId)));
      for (const id of part) if (!found.has(id)) missing.add(id);
      checked = part.length;
    }
    db.exec('ROLLBACK');
    const pending = phase === 'scan' || Boolean(verify?.length);
    const finalStamp = dbStamp(file);
    if (!pending && finalStamp !== scanStamp) {
      store.setMeta(key, { records, seen: {}, verify: null, missing: [], phase: 'scan', cursor: 0,
        pending: true, scanStamp: finalStamp, stamp: state.stamp || '', checkedAt: now });
      return { source, rows: rows.length, checked, pending: true, restarted: true, imported: rows.length };
    }
    if (!pending) {
      for (const id of missing) if (records[id]) { retire(store, source, records[id], 'source-record-removed'); delete records[id]; }
    }
    store.setMeta(key, { records, seen: pending ? seen : {}, verify: pending ? verify : null,
      missing: pending ? [...missing].slice(0, MAX_TRACKED) : [],
      phase: pending ? phase : 'scan', cursor: pending ? nextCursor : 0,
      pending, scanStamp, stamp: pending ? (state.stamp || '') : scanStamp, checkedAt: now });
    return { source, rows: rows.length, checked, pending, imported: rows.length, capped: Object.keys(records).length >= MAX_TRACKED };
  } catch (error) {
    // A read error is not evidence that every source record was deleted. Keep
    // existing imports, report the failure, and retry on the next bounded pass.
    store.setMeta(key, { ...state, checkedAt: now, unavailable: true });
    return { source, error: 'source-unavailable', code: String(error?.code ?? 'READ_FAILED').slice(0, 80) };
  } finally { db?.close(); }
}
function reportSummary(raw) {
  const text = raw.replace(/```[\s\S]*?```/g, '').split('\n');
  const selected = text.filter((line) => /^\s*(?:#{1,3}\s|[-*]\s|\d+[.)、]\s)/.test(line)).slice(0, 24);
  return (selected.length ? selected.join('\n') : text.filter(Boolean).slice(0, 12).join('\n')).slice(0, 3500);
}
function safeFiles(dir, matcher, max) {
  try {
    const all = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && (typeof matcher === 'function' ? matcher(e.name) : typeof matcher?.test === 'function' ? matcher.test(e.name) : false)).map((e) => e.name).sort();
    const selected = all.slice(-max);
    selected.all = all;
    return selected;
  } catch (error) {
    if (error?.code === 'ENOENT') { const empty = []; empty.all = []; return empty; }
    const failed = []; failed.all = null; return failed;
  }
}
function syncReports(store, tiebaDir, now, force = false) {
  const source = 'tieba-report';
  const key = `${PREFIX}${source}`;
  const state = store.getMeta(key, {}) || {};
  if (!force && now - (state.checkedAt || 0) < RESCAN_MS) return { source, skipped: true };
  const dir = join(tiebaDir, 'reports');
  const previous = state.records ?? {};
  const listing = safeFiles(dir, { test: (n) => n.length === 13 && n.endsWith('.md') && n[4] === '-' && n[7] === '-' && [...(n.slice(0, 4) + n.slice(5, 7) + n.slice(8, 10))].every((c) => c >= '0' && c <= '9') }, 120);
  if (listing.all === null) return { source, error: 'directory-unavailable' };
  const present = new Set(listing.all);
  const seen = Object.fromEntries(Object.entries(previous).filter(([id]) => present.has(id)));
  let imported = 0, errors = 0;
  for (const name of listing) {
    const file = join(dir, name);
    const stamp = fileStamp(file);
    const old = previous[name];
    if (old?.stamp === stamp) { seen[name] = old; continue; }
    try {
      const stat = statSync(file);
      if (stat.size > 256000) { errors++; if (old) seen[name] = old; continue; }
      const content = cleanText(reportSummary(readFileSync(file, 'utf8')), 'public');
      const item = { sourceId: name, subject: 'self', audience: 'public', content,
        kind: 'event', importance: 1, at: Date.parse(`${name.slice(0, 10)}T12:00:00+08:00`) || stat.mtimeMs,
        updatedAt: stat.mtimeMs, state: content ? 'active' : 'retired' };
      seen[name] = { ...publish(store, source, item, previous), stamp };
      imported++;
    } catch { errors++; if (old) seen[name] = old; }
  }
  for (const [id, item] of Object.entries(previous)) if (!present.has(id)) retire(store, source, item, 'source-file-removed');
  store.setMeta(key, { records: seen, checkedAt: now });
  return { source, imported, errors, tracked: Object.keys(seen).length };
}
function syncSharedEvents(store, sharedDir, now, force = false) {
  const source = 'tieba-event';
  const key = `${PREFIX}${source}`;
  const state = store.getMeta(key, {}) || {};
  if (!force && now - (state.checkedAt || 0) < RESCAN_MS) return { source, skipped: true };
  const dir = join(sharedDir, 'events');
  const listing = safeFiles(dir, { test: (n) => n.length === 16 && n.endsWith('.jsonl') && n[4] === '-' && n[7] === '-' && [...(n.slice(0, 4) + n.slice(5, 7) + n.slice(8, 10))].every((c) => c >= '0' && c <= '9') }, 31);
  if (listing.all === null) return { source, error: 'directory-unavailable' };
  const allNames = new Set(listing.all);
  const files = { ...(state.files ?? {}) };
  const previous = state.records ?? {};
  const records = { ...previous };
  let imported = 0, errors = 0;
  for (const [id, item] of Object.entries(records)) if (!allNames.has(item.file)) { retire(store, source, item, 'source-file-removed'); delete records[id]; }
  for (const name of listing) {
    const file = join(dir, name);
    let fd;
    try {
      const stat = statSync(file);
      const old = files[name] || {};
      let offset = old.ino === stat.ino && Number(old.offset) <= stat.size ? Number(old.offset) || 0 : 0;
      if (offset >= stat.size) continue;
      // At most 256 KiB from each append-only file per sync; retain an incomplete line.
      const buf = Buffer.alloc(Math.min(256000, stat.size - offset));
      fd = openSync(file, 'r');
      const n = readSync(fd, buf, 0, buf.length, offset);
      const data = buf.subarray(0, n);
      const end = data.lastIndexOf(10);
      if (end < 0) { files[name] = { ino: stat.ino, offset: offset + (n === 256000 ? n : 0) }; continue; }
      const base = offset;
      for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
        const row = line.length <= 16000 ? json(line, null) : null;
        offset += Buffer.byteLength(line) + 1;
        if (!row || !/^tieba\.(?:read\.summary|thread\.summary|learning\.summary|digest|summary)$/.test(String(row.type))) continue;
        // Lifecycle/sign/reply telemetry carries no learned fact: never ingest it.
        const body = typeof row.summary === 'string' ? row.summary : typeof row.digest === 'string' ? row.digest : '';
        const content = cleanText(body, 'public');
        if (content.length < 6) continue;
        const sourceId = `${name}:${hash(`${offset}:${line}`).slice(0, 24)}`;
        if (Object.keys(records).length >= MAX_TRACKED && !own(records, sourceId)) continue;
        const item = { sourceId, file: name, subject: 'self', audience: 'public', content,
          kind: 'event', importance: 1, at: toMs(row.at, Date.parse(`${name.slice(0, 10)}T12:00:00+08:00`)), state: 'active' };
        const evidence = hash(JSON.stringify([item.subject, item.audience, item.content, item.kind, item.state]));
        const fingerprint = hash(JSON.stringify([evidence, item.importance]));
        if (!previous[sourceId] || previous[sourceId].fingerprint !== fingerprint) imported++;
        records[sourceId] = publish(store, source, item, previous);
      }
      files[name] = { ino: stat.ino, offset: base + end + 1 };
    } catch { errors++; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  // Keep the cursor map bounded; events are append-only observations, unlike mutable DB rows.
  const keep = Object.keys(files).sort().slice(-62);
  store.setMeta(key, { files: Object.fromEntries(keep.map((x) => [x, files[x]])), records, checkedAt: now });
  return { source, imported, errors, tracked: Object.keys(records).length };
}

/** Idempotent, bounded cold-source refresh. Never opens private diary files. */
export function syncSources(store, options = {}) {
  const paths = resolveMemoryPaths(options);
  const now = Date.now(), force = options.force === true;
  const results = [
    syncDatabase(store, { source: 'fish', file: join(paths.socialDir, 'soul.db'), table: 'memory', mapper: fishItem, now, force }),
    ...(paths.primeDir ? [syncDatabase(store, { source: 'prime', file: join(paths.primeDir, 'memory.db'), table: 'l1_records', mapper: primeItem, now, force })] : []),
    syncReports(store, paths.tiebaDir, now, force),
    syncSharedEvents(store, paths.sharedDir, now, force),
    ...syncStyleSources(store,{...paths,ownerFor}),
  ];
  return { ok: !results.some((r) => r.error), sources: results };
}
