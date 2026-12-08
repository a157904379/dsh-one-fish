import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { name, API_PREFIX, offlineAllowed, redactState } from '../channels/social/index.js';
import { configureSocialPaths, fishSoulDir, configPath, resolveSocialPaths } from '../channels/social/db.js';
import { 识别点名, 该收这条 } from '../channels/social/channels/vendor/qq-bridge.js';
import { resolveSharedMind } from '../channels/social/shared-context.js';
import { currentScopeMessage } from '../memory/channels.js';
const root = fileURLToPath(new URL('../channels/social/', import.meta.url));

test('social module owns its name, API, explicit paths and does not mutate launch environment', () => {
  const parent = join(root, '.test-tmp'); mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'paths-')); const before = JSON.stringify(process.env);
  try { configureSocialPaths({ home: dir }); assert.equal(fishSoulDir(), join(dir, 'social')); assert.equal(configPath(), join(dir, 'social/config.json')); assert.equal(JSON.stringify(process.env), before); assert.equal(name, 'one-fish-social'); assert.equal(API_PREFIX, '/api/one-fish/social'); }
  finally { rmSync(dir, { recursive: true }); }
});
test('offline network operations are denied and status omits credential values and raw actor fields', () => {
  assert.equal(offlineAllowed('GET', '/channels/state'), true); assert.equal(offlineAllowed('POST', '/douyin/post-now'), false); assert.equal(offlineAllowed('GET', '/douyin/cli/status'), false);
  const result = redactState({ accessToken: 'synthetic-token', apiKey: 'synthetic-key', selfId: 'synthetic-account', qq: { nickname: 'synthetic-name', connected: false }, password: 'fixture', hasToken: true });
  assert.equal(JSON.stringify(result).includes('synthetic-token'), false); assert.equal(JSON.stringify(result).includes('synthetic-account'), false); assert.equal(result.qq.connected, false); assert.equal(result.hasToken, true);
});
test('all static relative imports form an in-package source closure with no original plugin resolver or Client registration', () => {
  const files = [];
  const walk = dir => { for (const entry of readdirSync(dir, { withFileTypes: true })) { if (entry.name.startsWith('.')) continue; const path = join(dir, entry.name); if (entry.isDirectory()) walk(path); else if (/\.(?:m?js)$/.test(entry.name)) files.push(path); } }; walk(root);
  for (const file of files) {
    const text = readFileSync(file, 'utf8'); assert.doesNotMatch(text, /resolveInstalledImport|window\.__ModuleLoader__|\/api\/plugins\/fish-soul/);
    assert.doesNotMatch(text, /process\.env(?:\.[A-Z_]+|\[[^\]]+\])\s*=/);
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\(\s*)(["'])(\.[^"']+)\1/g)) { const target = resolve(dirname(file), match[2]); assert.ok(target.startsWith(root), match[2]); assert.ok(existsSync(target), `${file}: ${match[2]}`); }
  }
  assert.ok(files.length > 100); assert.ok(!existsSync(join(root, 'package.json'))); assert.ok(!existsSync(join(root, 'client.js')));
});
test('inbuilt QQ group gate and structured shared-memory source boundary retain their contracts', () => {
  assert.equal(识别点名([{ type: 'at', data: { qq: 'fixture-self' } }], 'fixture-self', new Set()), true);
  assert.equal(该收这条({ 全听: false, 点名: false, 现在: 1 }).收, false);
  const message = { source: { kind: 'fish-soul/qq', channelId: 'private:fixture-user', userId: 'fixture-user', chatType: 'private' }, content: [] };
  assert.equal(currentScopeMessage([message, { source: { kind: 'time-context', form: 'snapshot' }, content: [] }]), message);
});

test('default path resolution and unified shared service injection are explicit and lazy', () => {
  const expectedHome = resolve(process.env.DSH_HOME || join(process.env.HOME, '.dsh'), 'one-fish');
  assert.deepEqual(resolveSocialPaths(), { home: expectedHome, dataDir: join(expectedHome, 'social') });
  const unified = { active: true }, legacy = { active: false }, injected = { active: 'injected' };
  const services = new Map([['sharedMind', legacy]]), ctx = { get: key => services.get(key) };
  assert.equal(resolveSharedMind(ctx), legacy);
  services.set('oneFishMind', unified); assert.equal(resolveSharedMind(ctx), unified);
  assert.equal(resolveSharedMind(ctx, { getSharedMind: () => injected }), injected);
  assert.equal(resolveSharedMind({ get() { throw new Error('optional service absent'); } }), null);
});
