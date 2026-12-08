import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTiebaModelRunner } from '../channels/tieba/model-runner.js';
import * as tieba from '../channels/tieba/index.js';

// Real installed SDK and driver, with a deterministic in-process provider fixture.
// No old profile, resolver hooks, model endpoint, browser or platform is used.
const own = createRequire(new URL('../package.json', import.meta.url));
const cli = createRequire(own.resolve('@deepseek-ai/dsh/package.json'));
const nodeModules = realpathSync(new URL('../node_modules', import.meta.url)) + sep;
async function sdk(name) {
  const file = realpathSync(cli.resolve(name));
  assert.ok(file.startsWith(nodeModules), `SDK_OUTSIDE_PACKAGE: ${name}`);
  return import(pathToFileURL(file).href);
}
const cordis = await sdk('@deepseek-ai/cordis');
const modules = await Promise.all(['dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-agent-loop'].map(name => sdk('@deepseek-ai/' + name)));
const { LlmAdapter } = modules[3];
const output = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] };
function* text(text = 'Fixture round complete') {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}
function* tool(name, args = {}) {
  const block = { type: 'tool-call', id: 'fixture-call', name, arguments: JSON.stringify(args) };
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments };
  yield { type: 'block-end', index: 0, block };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}
async function fixture(t, produce, options = {}) {
  const home = mkdtempSync(join(process.env.ONE_FISH_TEST_TEMP || tmpdir(), 'one-fish-model-'));
  const ctx = new cordis.Context();
  let runModelRound;
  t.after(async () => { await runModelRound?.dispose(); await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true }); });
  const events = [], calls = [], errors = [];
  ctx.logger.exporter({ levels: { default: 4 }, export: event => { if (event.type === 'error') errors.push(event.args.map(String)); } });
  ctx.on('session/event', (session, event) => events.push({ session, event }));
  let captured;
  ctx.on('agent/created', ({ agent }) => { captured = ctx.tools.get('tieba_report_write', agent); });
  for (let index = 0; index < modules.length; index++) {
    const mod = modules[index];
    const fiber = await ctx.plugin(mod.default || mod, index === 4 ? { includeHarnessIdentity: false } : {});
    await fiber.await();
    assert.equal(fiber.state, 2, `SDK_PLUGIN_NOT_ACTIVE: ${index} ${JSON.stringify(errors)}`);
  }
  class Adapter extends LlmAdapter {
    async *stream(input) { calls.push(input); yield* produce(input, calls.length); }
  }
  ctx.llm.registerAdapter(['one-fish-fixture'], new Adapter());
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'one-fish-fixture', model: 'fixture' }) });
  for (const name of ['read_file', 'one_fish_control', 'shared_mind_search']) ctx.tools.register({ name, description: 'Synthetic tool', parameters: {}, output, execute: () => ({ ok: true }) });
  runModelRound = createTiebaModelRunner(ctx, { cwd: join(home, 'workspace'), ...options });
  const fiber = await ctx.plugin(tieba, { home, runModelRound });
  await fiber.await();
  assert.equal(fiber.state, 2);
  return { ctx, home, runModelRound, service: ctx.get('oneFishTieba'), calls, events, errors, captured: () => captured };
}

test('model runner is lazy and reports missing model without creating an Agent', async () => {
  let created = 0;
  const run = createTiebaModelRunner({ get: key => key === 'agents' ? { create: () => { created++; } } : undefined });
  assert.equal(created, 0);
  assert.equal((await run({ prompt: 'Synthetic prompt', action() {} })).code, 'MODEL_NOT_CONFIGURED');
  assert.equal(created, 0);
  await run.dispose();
  assert.equal((await run({ prompt: 'Synthetic prompt', action() {} })).code, 'DISPOSED');
});

test('real DSH Agent loop executes round-scoped report tool, commits final turn and unloads its owned Agent', async t => {
  const f = await fixture(t, (_input, number) => number === 1 ? tool('tieba_report_write', { content: 'Synthetic SDK loop report' }) : text());
  assert.equal(f.calls.length, 0);
  assert.equal(f.ctx.agents.list().length, 0);
  assert.equal(f.service.status().modelRunner, true);
  const result = await f.service.action('run', { confirm: true });
  assert.equal(result.ok, true, JSON.stringify({ result, errors: f.errors }));
  assert.equal(result.code, 'ROUND_COMPLETED');
  assert.equal(result.steps, 2);
  assert.equal(f.calls.length, 2);
  const tools = f.calls[0].tools.map(def => def.name);
  assert.ok(tools.includes('tieba_report_write')); assert.ok(tools.includes('shared_mind_search'));
  for (const name of ['read_file', 'one_fish_control', 'tieba_run_round']) assert.equal(tools.includes(name), false, name);
  const input = f.calls[0].messages.find(message => message.source?.kind === 'tieba');
  assert.deepEqual(input.source, { kind: 'tieba', platform: 'tieba', audience: 'public', feature: 'round' });
  assert.equal(f.events.some(({ event }) => event.type === 'tool/result'), true);
  assert.equal(f.events.some(({ event }) => event.type === 'turn/end' && event.data.reason.kind === 'completed'), true);
  assert.equal((await f.service.action('tieba_report_read', { latest: true })).text, 'Synthetic SDK loop report');
  assert.equal(f.ctx.agents.list().length, 0);
  assert.equal(f.ctx.sessions.list().length, 0);
  assert.equal((await f.captured().execute({ content: 'late write' })).code, 'ROUND_CLOSED');
  t.diagnostic(JSON.stringify({ tier: 'real-dsh-agent-loop', provider: 'deterministic-in-process-fixture', requests: f.calls.length, platformRequests: 0, finalTurn: true, agentDisposed: true }));
});

test('explicit stop aborts the real model stream and drains the owned Agent before runner unload', async t => {
  const started = Promise.withResolvers();
  const f = await fixture(t, async function* (input) {
    started.resolve();
    await new Promise(resolve => input.signal.addEventListener('abort', resolve, { once: true }));
    input.signal.throwIfAborted();
    yield* text();
  });
  const pending = f.service.action('run', { confirm: true });
  await started.promise;
  assert.equal((await f.service.action('stop')).ok, true);
  assert.equal((await pending).code, 'ROUND_ABORTED');
  await f.runModelRound.dispose();
  assert.equal(f.ctx.agents.list().length, 0);
  assert.equal(f.ctx.sessions.list().length, 0);
  assert.equal((await f.captured().execute({ content: 'late cancelled report' })).code, 'ROUND_CLOSED');
});

test('runner unload aborts an active real Agent and invalidates future rounds', async t => {
  const started = Promise.withResolvers();
  const f = await fixture(t, async function* (input) {
    started.resolve();
    await new Promise(resolve => input.signal.addEventListener('abort', resolve, { once: true }));
    input.signal.throwIfAborted();
    yield* text();
  });
  const pending = f.service.action('run', { confirm: true });
  await started.promise;
  await f.runModelRound.dispose();
  assert.equal((await pending).code, 'ROUND_ABORTED');
  assert.equal(f.ctx.agents.list().length, 0);
  assert.equal(f.ctx.sessions.list().length, 0);
});

test('step budget produces a real failed round instead of calling an unfinished tool loop successful', async t => {
  const f = await fixture(t, () => tool('tieba_settings'), { maxSteps: 1 });
  const result = await f.service.action('run', { confirm: true });
  assert.equal(result.ok, false, JSON.stringify({ result, errors: f.errors }));
  assert.equal(result.code, 'ROUND_STEP_LIMIT');
  assert.equal(f.calls.length, 1);
  assert.equal(f.ctx.agents.list().length, 0);
});
