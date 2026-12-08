import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as social from '../channels/social/index.js';
import * as tieba from '../channels/tieba/index.js';

// Resolve only from this project's installed dependency tree, never a running profile.
const own = createRequire(import.meta.url);
const cli = createRequire(own.resolve('@deepseek-ai/dsh/package.json'));
const { Context } = await import(pathToFileURL(own.resolve('@deepseek-ai/cordis')).href);
const { ToolsService } = await import(pathToFileURL(own.resolve('@deepseek-ai/dsh-tools')).href);
const { default: SystemPrompt } = await import(pathToFileURL(cli.resolve('@deepseek-ai/dsh-system-prompt')).href);
const moduleRoot = fileURLToPath(new URL('../channels/social/', import.meta.url));

async function fixture(t) {
  const home = mkdtempSync(join(moduleRoot, '.cordis-test-'));
  const ctx = new Context();
  const previous = globalThis.fetch; let network = 0;
  globalThis.fetch = () => { network++; throw new Error('REAL_CORDIS_NETWORK_FORBIDDEN'); };
  t.after(async () => { try { await ctx.fiber.dispose(); } finally { globalThis.fetch = previous; rmSync(home, { recursive: true, force: true }); } });
  ctx.provide('agents', { list: () => [] });
  ctx.provide('workspaceRegistry', { list: () => [] });
  ctx.provide('llm', { listProviders: () => [], chat() { throw new Error('REAL_CORDIS_MODEL_FORBIDDEN'); } });
  const prompt = ctx.plugin(SystemPrompt, { includeHarnessIdentity: false }); await prompt.await();
  const tools = ctx.plugin(ToolsService); await tools.await();
  return { home, ctx, network: () => network };
}

test('social activates and disposes through real Cordis async plugin lifecycle', async t => {
  const f = await fixture(t);
  const fiber = f.ctx.plugin(social, { home: f.home });
  await fiber.await();
  assert.equal(fiber.state, 2, 'social must be ACTIVE after child.await()');
  const service = f.ctx.get('oneFishSocial');
  assert.equal(typeof service, 'function', 'apply result is a valid Cordis disposer');
  assert.equal(service.status().ready, true);
  assert.equal((await service.action('request', { method: 'GET', path: '/channels/state' })).ok, true);
  assert.ok(f.ctx.tools.definitions().some(tool => tool.name === 'recall'));
  assert.equal(f.network(), 0);
  await fiber.dispose();
  assert.equal(service.status().ready, false);
  assert.equal(f.ctx.get('oneFishSocial'), undefined);
  assert.equal(f.ctx.tools.definitions().some(tool => tool.name === 'recall'), false);
});

test('tieba activates and disposes through real Cordis sync plugin lifecycle', async t => {
  const f = await fixture(t);
  const fiber = f.ctx.plugin(tieba, { home: f.home });
  await fiber.await();
  assert.equal(fiber.state, 2, 'tieba must be ACTIVE after child.await()');
  const service = f.ctx.get('oneFishTieba');
  assert.equal(typeof service, 'function'); assert.equal(service.status().ready, true);
  assert.equal((await service.action('run', { confirm: true })).code, 'RUNNER_UNAVAILABLE');
  assert.equal(f.ctx.tools.definitions().filter(tool => tool.name.startsWith('tieba_')).length, 39);
  assert.equal(f.network(), 0);
  await fiber.dispose();
  assert.equal(service.status().ready, false);
  assert.equal(f.ctx.get('oneFishTieba'), undefined);
  assert.equal(f.ctx.tools.definitions().filter(tool => tool.name.startsWith('tieba_')).length, 0);
});
