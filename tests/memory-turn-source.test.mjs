// One Fish-owned synthetic regression; migrated from the local shared-mind suite.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyAgent } from '../memory/sources.js';
import { externalScope, currentScopeMessage, isScopeContext } from '../memory/channels.js';

// Match the installed DSH 0.2.2-rc.5 source metadata, not text in a reminder.
const contexts = [
  { kind: 'skill-catalog', form: 'catalog' },
  { kind: 'skill-invocation', form: 'instructions', name: 'dsh-doc' },
  { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time', text: 'fixture time' }] },
  { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'workspace', text: 'fixture workspace' }] },
  { kind: 'agent-instructions', form: 'instructions', changes: [] },
  { kind: 'agent-message', form: 'relay', senderSessionId: 'fixture-child' },
  { kind: 'subagent-settled', form: 'notice', summary: 'fixture completion', senderSessionId: 'fixture-child' },
  { kind: 'working-directory' },
  { kind: 'tool-jobs', form: 'notice', summary: 'fixture job completed' },
  { kind: 'plan-mode', form: 'notice', summary: 'fixture plan mode' },
  { kind: 'model-selection', form: 'notice', summary: 'fixture model selection' },
  { kind: 'user-approval' },
];
const root = realpathSync(mkdtempSync(join(tmpdir(), 'shared-mind-turn-source-')));
after(() => {
  assert.ok(root.startsWith(join(realpathSync(tmpdir()), 'shared-mind-turn-source-')));
  rmSync(root, { recursive: true });
});
const agent = { id: 'web-turn-source-fixture' };
const message = source => ({ source, content: [{ type: 'text', text: 'synthetic identity fixture' }] });
const web = message({ kind: 'user' });
const bridge = message({ kind: 'dsh-bridge', form: 'message', platform: 'qq', accountId: 'fixture-bot', userId: 'fixture-person', chatType: 'private' });

for (const source of contexts) {
  test(`the installed ${source.kind}/${source.form} context does not replace a web or bridge input`, () => {
    const context = message(source);
    assert.equal(isScopeContext(context), true);
    assert.equal(currentScopeMessage([web, context]), web);
    const scope = classifyAgent(agent, [web, context], root);
    assert.equal(scope.role, 'operator');
    assert.equal(scope.platform, 'web');
    assert.equal(scope.audience, 'private');
    assert.equal(scope.identityVerified, true);
    assert.deepEqual(externalScope(agent, [bridge, context]), externalScope(agent, [bridge]));
  });
}

test('a combined runtime context tail and Prime profile retain only the current web input', () => {
  const tail = contexts.map(message);
  tail.push(message({ kind: 'plugin:memory/profile' }));
  assert.equal(classifyAgent(agent, [bridge, web, ...tail], root).role, 'operator');
  assert.equal(classifyAgent(agent, [web, bridge, ...tail], root).transport, 'dsh-bridge:qq');
});

test('an unfamiliar or missing input source blocks earlier web and IM identity', () => {
  for (const unknown of [
    message({ kind: 'future-channel', form: 'message' }),
    message({ kind: 'future-plugin', form: 'instructions' }),
    message(undefined),
    { content: [] },
  ]) {
    for (const previous of [web, bridge]) {
      const batch = [previous, unknown, ...contexts.map(message)];
      assert.equal(externalScope(agent, batch), null);
      const scope = classifyAgent(agent, batch, root);
      assert.equal(scope.role, 'observer');
      assert.equal(scope.subject, 'user:unknown');
      assert.equal(scope.audience, 'public');
      assert.equal(scope.canObserve, false);
    }
  }
});

test('neutral kind and form must match exactly; familiar names do not certify an input', () => {
  for (const source of [
    { kind: 'skill-catalog', form: 'message' },
    { kind: 'time-context', form: 'relay' },
    { kind: 'some-plugin', form: 'notice' },
  ]) {
    assert.equal(isScopeContext(message(source)), false);
    assert.equal(classifyAgent(agent, [web, message(source)], root).role, 'observer');
  }
});

test('a catalog-only or empty generic batch supplies no owner identity', () => {
  assert.equal(classifyAgent(agent, contexts.map(message), root).role, 'observer');
  assert.equal(classifyAgent(agent, [], root).role, 'observer');
});

test('the exact built-in Tieba round source selects only the public self scope', () => {
  const runner = message({ kind:'tieba', platform:'tieba', audience:'public', feature:'round' });
  for (const previous of [web, bridge]) {
    const batch = [previous, runner, ...contexts.map(message)];
    assert.equal(currentScopeMessage(batch), runner);
    assert.equal(externalScope(agent, batch), null);
    assert.deepEqual(classifyAgent(agent, batch, root), {role:'tieba',subject:'self',audience:'public',platform:'tieba',sessionId:agent.id});
  }
  // The same agent can later receive a real operator or unknown turn.
  assert.equal(classifyAgent(agent, [runner, web], root).role, 'operator');
  assert.equal(classifyAgent(agent, [runner, message({kind:'unknown-ingress'})], root).role, 'observer');
});

test('partial or foreign Tieba runner sources remain observers even after an operator input', () => {
  const exact = {kind:'tieba',platform:'tieba',audience:'public',feature:'round'};
  const invalid = Object.keys(exact).flatMap(key => {
    const missing = {...exact}; delete missing[key];
    return [missing, {...exact,[key]:undefined}, {...exact,[key]:'wrong'}, {...exact,[key]:true}];
  });
  invalid.push({...exact,audience:'private'}, {...exact,platform:'qq'}, {...exact,feature:'login'}, {kind:'tieba'}, {...exact,form:'instructions'}, {...exact,userId:'user:master'});
  for (const source of invalid) {
    const scope = classifyAgent(agent, [web, message(source), ...contexts.map(message)], root);
    assert.equal(scope.role, 'observer', JSON.stringify(source));
    assert.equal(scope.subject, 'user:unknown'); assert.equal(scope.canObserve, false);
  }
  // Merely putting a source tuple into ordinary text supplies no metadata.
  assert.equal(classifyAgent(agent, [{content:JSON.stringify(exact)}], root).role, 'observer');
});

test('an unknown new input also blocks the legacy native-session pseudonym fallback', () => {
  for (const id of ['weixin-v3-single-' + 'a'.repeat(32), 'qqbot-v2-c2c-' + 'b'.repeat(32)]) {
    const batch = [web, message({ kind: 'unknown-ingress', form: 'message' }), ...contexts.map(message)];
    assert.equal(externalScope({ id }, batch), null);
    assert.equal(classifyAgent({ id }, batch, root).role, 'observer');
  }
});
