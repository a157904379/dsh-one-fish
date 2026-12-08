// One Fish-owned regression fixtures; derived from the local 1.1.0 QQ runtime
// regression suite, with all old generator, resolver and profile dependencies removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { setImmediate as immediate } from 'node:timers/promises';
import { collectQQReply, QQTurnScope } from '../channels/native/qq-turn-runtime.js';
const own = createRequire(import.meta.url);
const dependencyRoot = realpathSync(new URL('../node_modules/', import.meta.url)) + sep;
for (const name of ['@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-commands', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools']) {
  assert.ok(realpathSync(own.resolve(name)).startsWith(dependencyRoot), `SDK_OUTSIDE_PROJECT: ${name}`);
}
const { QQHarnessBridge } = await import('../channels/native/qqbot.js');
const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
const deferred = () => Promise.withResolvers();
const text = value => ({ type: 'text', text: value });
const toolCall = () => ({ type: 'tool-call', toolCallId: 'fixture-call', toolName: 'fixture', arguments: '{}' });
const foreignMessage = label => createUserMessage({ content: [text(label)], source: { kind: 'fixture-other-client' } });
const qqMessage = (label, id = label) => ({
  kind: 'c2c', senderId: 'fixture-sender', messageId: id, content: label,
  replyTarget: { scope: 'c2c', targetId: 'fixture-sender', messageId: id },
});

// A scoped synchronous event bus plus the installed inbox/turn ordering. It has
// no provider, credential, Gateway or network implementation.
class MockAgent {
  constructor() {
    this.listeners = new Map();
    this.ctx = { on: (name, callback) => {
      const handlers = this.listeners.get(name) ?? new Set();
      this.listeners.set(name, handlers);
      handlers.add(callback);
      return () => handlers.delete(callback);
    } };
    this.session = { id: 'fixture-qq-session', seq: 0 };
    this.events = [];
    this.status = 'idle';
    this.options = {};
    this.turn = 0;
    this.current = undefined;
    this.driving = false;
    this.cancelCalls = [];
    this.nextTurn = [];
    this.nextStep = [];
    this.inbox = {
      get nextTurn() { return this.owner.nextTurn; },
      get nextStep() { return this.owner.nextStep; },
      owner: this,
      remove: id => {
        const index = this.nextTurn.findIndex(message => message.id === id);
        if (index < 0) return false;
        const [message] = this.nextTurn.splice(index, 1);
        this.emit('agent/inbox/discarded', { agent: this, message });
        return true;
      },
    };
    this.activity = deferred();
    this.activity.resolve();
    this.onTurn = async ({ assistant }) => { assistant('fixture final'); };
  }
  emit(name, ...args) {
    for (const listener of [...(this.listeners.get(name) ?? [])]) listener(...args);
  }
  append(type, data) {
    const event = { type, data, seq: this.session.seq++ };
    this.events.push(event);
    this.emit('session/event', this.session, event);
    return event;
  }
  followup(message) {
    this.nextTurn.push(message);
    this.emit('agent/inbox/inserted', { agent: this, message });
    if (this.driving) return;
    this.driving = true;
    this.activity = deferred();
    this.status = 'running';
    this.emit('agent/status', { agent: this, status: 'running' });
    queueMicrotask(() => { void this.drive(); });
  }
  async drive() {
    try {
      while (this.nextTurn.length) {
        const message = this.nextTurn.shift();
        const turn = ++this.turn;
        const controller = new AbortController();
        const current = { message, turn, controller };
        this.current = current;
        this.append('turn/start', { turn });
        this.emit('agent/inbox/claimed', { agent: this, message, turn });
        const api = {
          agent: this, message, turn, signal: controller.signal,
          assistant: (value, extra = {}) => this.append('assistant/message', {
            turn, step: 1, message: { content: Array.isArray(value) ? value : [text(value)] }, stream: [], ...extra,
          }),
          admit: () => this.append('user/message', message),
        };
        let reason;
        try { reason = await this.onTurn(api); }
        catch (error) {
          reason = controller.signal.aborted ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'error', error: { code: 'FIXTURE', message: String(error) } };
        }
        reason ??= controller.signal.aborted ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' };
        this.append('turn/end', { turn, reason });
        this.current = undefined;
        if (controller.signal.aborted) break;
      }
    } finally {
      this.status = 'idle';
      this.driving = false;
      this.emit('agent/status', { agent: this, status: 'idle' });
      this.activity.resolve();
    }
  }
  async whenIdle() {
    let activity;
    do { await (activity = this.activity).promise; } while (activity !== this.activity);
  }
  cancel(cause, options = {}) {
    this.cancelCalls.push({ cause, options });
    if (!options.keepInbox) {
      for (const message of this.nextTurn.splice(0)) this.emit('agent/inbox/discarded', { agent: this, message });
    }
    this.current?.controller.abort(cause);
  }
  listenerCount() { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}

function fixture({ timeoutMs = 1000, command } = {}) {
  const agent = new MockAgent();
  const imageReads = [];
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
    attachments: {
      imageLimits: { maxImagesPerMessage: 3, maxMessageImageBytes: 1000, maxImageBytes: 1000 },
      readImage: async attachment => {
        imageReads.push(attachment);
        return { data: Buffer.from(attachment), ref: { mediaType: 'image/png', name: `${attachment}.png` } };
      },
    },
    commands: { execute: command ?? (async () => undefined), list: () => [] },
  };
  const bridge = new QQHarnessBridge(ctx, {
    cwd: '/fixture', accountId: 'fixture-account', imageInputMode: 'never', responseTimeoutMs: timeoutMs,
    approvalTimeoutMs: timeoutMs, maxSeenMessageIds: 100,
  });
  const manager = bridge.conversations;
  manager.getOrCreate = async () => ({ agent, release: async () => {} });
  return { agent, manager, imageReads };
}

async function bounded(promise, timeoutMs = 500) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('fixture deadline')), timeoutMs); })]);
  } finally { clearTimeout(timer); }
}
const aborted = signal => signal.aborted ? Promise.resolve() : new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));

function finalTurn(turn, content, { interrupted, reason = { kind: 'completed' } } = {}) {
  return {
    turn,
    end: { type: 'turn/end', data: { turn, reason } },
    finalMessage: { type: 'assistant/message', data: { turn, message: { content }, ...(interrupted ? { interrupted: true } : {}) } },
  };
}

test('only the final complete assistant in the identified QQ turn is returned, including images', async () => {
  const { agent, manager, imageReads } = fixture();
  agent.onTurn = async ({ admit, assistant, agent, turn, message }) => {
    admit();
    assistant([text('internal tool commentary'), { type: 'image', attachment: 'hidden-tool-image' }, toolCall()]);
    agent.append('tool/call', { turn, callId: 'fixture-call' });
    agent.append('tool/result', { turn, content: [text('fixture tool result')] });
    assistant([text('interrupted draft'), { type: 'image', attachment: 'hidden-prefix' }], { interrupted: true });
    assistant([text(`final ${message.source.messageId}`), { type: 'image', attachment: 'visible-final' }]);
  };
  const first = await manager.process(qqMessage('one'));
  const second = await manager.process(qqMessage('two'));
  assert.equal(first.text, 'final one');
  assert.equal(second.text, 'final two');
  assert.deepEqual(imageReads, ['visible-final', 'visible-final']);
  assert.equal(first.images[0].name, 'visible-final.png');
  assert.equal(manager.activeTurns.size, 0);
  assert.equal(agent.listenerCount(), 0);
});

test('interrupted prefixes, terminal tool-call messages and empty attempts never become QQ output', async () => {
  const { agent, manager, imageReads } = fixture();
  for (const ending of ['interrupted', 'tool', 'attempt']) {
    agent.onTurn = async ({ admit, assistant, agent, turn }) => {
      admit();
      assistant('earlier step is not a final answer');
      if (ending === 'interrupted') assistant([text('partial secret'), { type: 'image', attachment: 'partial' }], { interrupted: true });
      if (ending === 'tool') assistant([text('tool prefix'), { type: 'image', attachment: 'tool' }, toolCall()]);
      if (ending === 'attempt') {
        assistant([], { interrupted: true });
        agent.append('assistant/attempt', { turn, step: 1, stream: [] });
      }
    };
    const reply = await manager.process(qqMessage(ending));
    assert.equal(reply.text, '处理完成，但没有生成可发送的内容。');
    assert.deepEqual(reply.images, []);
  }
  assert.deepEqual(imageReads, []);
});

test('a cancelled or failed own turn cannot fall back to an earlier assistant', async () => {
  const attachments = { readImage() { throw new Error('unexpected read'); } };
  const partial = finalTurn(1, [text('must stay private')], { reason: { kind: 'aborted', reason: { kind: 'user' } } });
  assert.equal((await collectQQReply(attachments, [partial])).text, '本轮已中止，请重新发送消息。');
  assert.equal(await collectQQReply(attachments, [partial], false), undefined);
  const failed = finalTurn(2, [text('unfinished')], { reason: { kind: 'error', error: { code: 'FIXTURE_ERROR' } } });
  assert.equal((await collectQQReply(attachments, [failed])).text, '处理失败（FIXTURE_ERROR），请稍后重试。');
});

test('claimed but blocked input settles without needing a user/message event', async () => {
  const { agent, manager } = fixture();
  agent.onTurn = async () => ({ kind: 'blocked' });
  const reply = await bounded(manager.process(qqMessage('blocked')));
  assert.equal(reply.text, '处理完成，但没有生成可发送的内容。');
  assert.equal(agent.events.some(event => event.type === 'user/message'), false);
  assert.equal(manager.activeTurns.size, 0);
  assert.equal(agent.listenerCount(), 0);
});

test('a QQ turn resolves at its own turn/end while another client queued in the shared session keeps running', async () => {
  const { agent, manager } = fixture();
  const firstEntered = deferred();
  const releaseFirst = deferred();
  const foreignEntered = deferred();
  const releaseForeign = deferred();
  agent.onTurn = async ({ admit, assistant, message }) => {
    admit();
    if (message.source.kind === 'fixture-other-client') {
      foreignEntered.resolve();
      await releaseForeign.promise;
      assistant('foreign answer');
    } else {
      firstEntered.resolve();
      await releaseFirst.promise;
      assistant('owned QQ answer');
    }
  };
  const response = manager.process(qqMessage('owned'));
  await firstEntered.promise;
  assert.equal(manager.activeTurns.size, 1);
  agent.followup(foreignMessage('external'));
  releaseFirst.resolve();
  const reply = await bounded(response);
  await foreignEntered.promise;
  assert.equal(reply.text, 'owned QQ answer');
  assert.equal(agent.status, 'running');
  assert.equal(manager.activeTurns.size, 0);
  releaseForeign.resolve();
  await agent.whenIdle();
  assert.equal(agent.listenerCount(), 0);
});

test('the adapter queues two QQ requests and each preserves its own final response', async () => {
  const { agent, manager } = fixture();
  const firstEntered = deferred();
  const firstRelease = deferred();
  const seen = [];
  agent.onTurn = async ({ admit, assistant, message }) => {
    admit();
    seen.push(message.source.messageId);
    if (message.source.messageId === 'first') { firstEntered.resolve(); await firstRelease.promise; }
    assistant(message.source.messageId);
  };
  const first = manager.process(qqMessage('first'));
  await firstEntered.promise;
  const second = manager.process(qqMessage('second'));
  await immediate();
  assert.deepEqual(seen, ['first']);
  firstRelease.resolve();
  assert.equal((await first).text, 'first');
  assert.equal((await second).text, 'second');
  assert.deepEqual(seen, ['first', 'second']);
  assert.equal(agent.listenerCount(), 0);
});

test('a command captures only its own next-turn input, not another turn in its command window', async () => {
  const commandHeld = deferred();
  const releaseCommand = deferred();
  let fixtureAgent;
  const { agent, manager } = fixture({ command: async (actualAgent, _line, _attachments, signal) => {
    assert.equal(actualAgent, fixtureAgent); // exact scoped command identity
    assert.equal(signal.aborted, false);
    actualAgent.followup(foreignMessage('command-owned'));
    commandHeld.resolve();
    await releaseCommand.promise;
    return { commandId: 'fixture-command', result: { kind: 'success', text: 'command done' } };
  } });
  fixtureAgent = agent;
  const releaseOwn = deferred();
  const foreignEntered = deferred();
  const releaseForeign = deferred();
  agent.onTurn = async ({ admit, assistant, message }) => {
    admit();
    if (message.content[0].text === 'command-owned') {
      await releaseOwn.promise;
      assistant([text('command tool prefix'), toolCall()]);
      assistant('command generated final');
    } else {
      foreignEntered.resolve();
      await releaseForeign.promise;
      assistant('foreign command-window reply');
    }
  };
  const response = manager.executeCommand(qqMessage('/fixture'), '/fixture');
  await commandHeld.promise;
  agent.followup(foreignMessage('unrelated'));
  releaseOwn.resolve();
  await foreignEntered.promise;
  assert.equal(manager.activeTurns.size, 0);
  releaseCommand.resolve();
  const reply = await bounded(response);
  assert.equal(reply.text, 'command done\n\ncommand generated final');
  assert.equal(agent.status, 'running');
  releaseForeign.resolve();
  await agent.whenIdle();
  assert.equal(agent.listenerCount(), 0);
});

test('a command that submits no prompt returns only its result despite foreign generation', async () => {
  const started = deferred();
  const release = deferred();
  const { agent, manager } = fixture({ command: async () => {
    started.resolve();
    await release.promise;
    return { commandId: 'fixture-status', result: { kind: 'success', text: 'status result' } };
  } });
  agent.onTurn = async ({ admit, assistant }) => { admit(); assistant('other client generated'); };
  const result = manager.executeCommand(qqMessage('/status'), '/status');
  await started.promise;
  agent.followup(foreignMessage('external'));
  await agent.whenIdle();
  release.resolve();
  assert.equal((await result).text, 'status result');
  assert.equal(agent.listenerCount(), 0);
});

test('ordinary response timeout cancels the owned turn, preserves unrelated inbox, then the next request recovers', async () => {
  const { agent, manager } = fixture({ timeoutMs: 25 });
  const entered = deferred();
  agent.onTurn = async ({ admit, assistant, message, signal }) => {
    admit();
    if (message.source.messageId === 'timeout') {
      entered.resolve();
      await aborted(signal);
      assistant('late partial prefix', { interrupted: true });
    } else assistant(message.source.messageId ?? 'foreign preserved');
  };
  const first = manager.process(qqMessage('timeout'));
  await entered.promise;
  agent.followup(foreignMessage('preserve-me'));
  await assert.rejects(first, /DeepSeek Harness response timed out after 25ms/);
  assert.deepEqual(agent.cancelCalls, [{ cause: { kind: 'user' }, options: { keepInbox: true } }]);
  assert.equal(agent.nextTurn.length, 1);
  assert.equal(agent.nextTurn[0].content[0].text, 'preserve-me');
  assert.equal(manager.activeTurns.size, 0);
  assert.equal(agent.listenerCount(), 0);
  assert.equal((await manager.process(qqMessage('recovered'))).text, 'recovered');
  assert.equal(agent.cancelCalls.length, 1);
  assert.equal(agent.listenerCount(), 0);
});

test('command response timeout cancels generated work and the next request recovers', async () => {
  const { agent, manager } = fixture({ timeoutMs: 25, command: async actualAgent => {
    actualAgent.followup(foreignMessage('hanging-command'));
    return { commandId: 'fixture-hang', result: { kind: 'success', text: 'started' } };
  } });
  agent.onTurn = async ({ admit, assistant, message, signal }) => {
    admit();
    if (message.source.kind === 'fixture-other-client') await aborted(signal);
    else assistant('recovered ordinary reply');
  };
  await assert.rejects(manager.executeCommand(qqMessage('/hang'), '/hang'), /command response timed out/);
  assert.equal(agent.cancelCalls.length, 1);
  assert.equal(manager.activeTurns.size, 0);
  assert.equal((await manager.process(qqMessage('next'))).text, 'recovered ordinary reply');
  assert.equal(agent.listenerCount(), 0);
});

test('command execution timeout aborts its signal and any owned turn without orphaning capture', async () => {
  let capturedSignal;
  const { agent, manager } = fixture({ timeoutMs: 25, command: async (actualAgent, _line, _attachments, signal) => {
    capturedSignal = signal;
    actualAgent.followup(foreignMessage('command-before-handler-timeout'));
    await aborted(signal);
    throw signal.reason;
  } });
  agent.onTurn = async ({ signal }) => { await aborted(signal); };
  await assert.rejects(manager.executeCommand(qqMessage('/hang-handler'), '/hang-handler'), /timed out/);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(agent.cancelCalls.length, 1);
  assert.equal(manager.activeTurns.size, 0);
  assert.equal(agent.listenerCount(), 0);
});

test('a timed out handler late followup is discarded by one binding-owned guard while unrelated input survives', async () => {
  const handlerGate = deferred();
  const lateDelivered = deferred();
  const { agent, manager } = fixture({ timeoutMs: 25, command: async actualAgent => {
    await handlerGate.promise; // deliberately ignores the command AbortSignal
    actualAgent.followup(foreignMessage('late orphan must be removed'));
    lateDelivered.resolve();
    return { commandId: 'late-fixture', result: { kind: 'success', text: 'too late' } };
  } });
  let promptDisposed = false;
  agent.ctx.systemPrompt = { section: () => () => { promptDisposed = true; } };
  const disposeBinding = manager.registerQQInstructions(agent.ctx, 'fixture');
  assert.equal(agent.listenerCount(), 1);
  await assert.rejects(manager.executeCommand(qqMessage('/late'), '/late'), /timed out/);
  assert.equal(agent.listenerCount(), 1); // one binding registration, no scope listeners
  handlerGate.resolve();
  await lateDelivered.promise;
  await agent.whenIdle();
  assert.equal(agent.events.some(event => event.type === 'assistant/message'), false);
  agent.followup(foreignMessage('unrelated input still works'));
  await agent.whenIdle();
  assert.equal(agent.events.filter(event => event.type === 'assistant/message').length, 1);
  disposeBinding();
  assert.equal(promptDisposed, true);
  assert.equal(agent.listenerCount(), 0);
});

test('a foreign turn that wins the idle race is not cancelled when the QQ queued input times out', async () => {
  const { agent, manager } = fixture({ timeoutMs: 25 });
  const entered = deferred();
  const release = deferred();
  const original = agent.followup.bind(agent);
  let race = true;
  agent.followup = message => {
    if (race && message.source.kind === 'deepseek-harness-qqbot') {
      race = false;
      original(foreignMessage('wins-the-race'));
    }
    original(message);
  };
  agent.onTurn = async ({ admit, assistant, message }) => {
    admit();
    if (message.source.kind === 'fixture-other-client') { entered.resolve(); await release.promise; }
    assistant('foreign final');
  };
  const result = manager.process(qqMessage('queued-timeout'));
  await entered.promise;
  await assert.rejects(result, /response timed out/);
  assert.equal(agent.cancelCalls.length, 0);
  assert.equal(agent.nextTurn.length, 0);
  assert.equal(manager.activeTurns.size, 0);
  release.resolve();
  await agent.whenIdle();
  assert.equal(agent.listenerCount(), 0);
});

test('turn scopes ignore other session events and dispose all temporary registrations', async () => {
  const agent = new MockAgent();
  const scope = new QQTurnScope(agent);
  const message = foreignMessage('scoped');
  scope.track(message);
  scope.seal();
  agent.emit('session/event', { id: 'unrelated' }, { type: 'turn/end', data: { turn: 1 } });
  agent.emit('agent/inbox/claimed', { agent: {}, message, turn: 99 });
  agent.emit('agent/inbox/discarded', { agent, message });
  assert.deepEqual(await scope.settled(), []);
  scope.dispose();
  scope.dispose();
  assert.equal(agent.listenerCount(), 0);
});

