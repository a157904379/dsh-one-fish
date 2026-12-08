import { AsyncLocalStorage } from 'node:async_hooks';

// Process-local command attribution: keep the real Agent object for scoped
// commands, and capture only input inserted by this command's async chain.
const commandScope = new AsyncLocalStorage();

// One registration per QQ binding, released alongside the channel prompt. The
// ALS store survives a signal-ignoring handler after CommandRuntime stops
// awaiting it, so its late input is discarded before the driver can claim it.
export function registerQQCommandInputGuard(agentCtx) {
  return agentCtx.on('agent/inbox/inserted', ({ agent, message }) => {
    const scope = commandScope.getStore();
    if (scope?.agent === agent && scope.cancelled) agent.inbox.remove(message.id);
  });
}

/** Follow identified next-turn input through claim, rejection and turn/end. */
export class QQTurnScope {
  constructor(agent, onActiveChange = () => {}) {
    this.agent = agent;
    this.onActiveChange = onActiveChange;
    this.messages = new Map();
    this.turns = new Map();
    this.closed = false;
    this.disposed = false;
    this.active = false;
    this.done = Promise.withResolvers();
    this.disposers = [
      agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return;
        if (event.type === 'turn/start') {
          this.currentTurn = event.data.turn;
          this.updateActive();
        } else if (event.type === 'user/message' && this.currentTurn !== undefined) {
          // The durable message identity is a second route to the same boundary.
          this.claim(event.data.id, this.currentTurn);
        } else if (event.type === 'assistant/message') {
          const state = this.turns.get(event.data.turn);
          if (state && !state.end) state.finalMessage = event;
        } else if (event.type === 'turn/end') {
          const state = this.turns.get(event.data.turn);
          if (state) {
            state.end = event;
            for (const tracked of this.messages.values()) {
              if (tracked.turn === event.data.turn) tracked.done = true;
            }
          }
          if (this.currentTurn === event.data.turn) this.currentTurn = undefined;
          this.updateActive();
          this.finish();
        }
      }),
      agent.ctx.on('agent/inbox/inserted', ({ agent: subject, message }) => {
        if (subject !== agent || this.closed || commandScope.getStore() !== this) return;
        // inject/steer can share someone else's turn. They are not a private
        // command reply boundary; only ordinary next-turn input owns a reply.
        if (agent.inbox.nextTurn.some(candidate => candidate.id === message.id)) this.track(message);
      }),
      agent.ctx.on('agent/inbox/claimed', ({ agent: subject, message, turn }) => {
        if (subject === agent) this.claim(message.id, turn);
      }),
      agent.ctx.on('agent/inbox/discarded', ({ agent: subject, message }) => {
        if (subject !== agent) return;
        const tracked = this.messages.get(message.id);
        if (tracked && tracked.turn === undefined) tracked.done = true;
        this.finish();
      }),
      agent.ctx.on('agent/disposed', ({ agent: subject }) => {
        if (subject !== agent) return;
        for (const tracked of this.messages.values()) tracked.done = true;
        this.currentTurn = undefined;
        this.updateActive();
        this.finish();
      }),
    ];
  }

  track(message) {
    if (this.closed || this.disposed) throw new Error('QQ turn scope is closed');
    if (typeof message.id !== 'string' || !message.id) throw new Error('QQ input has no message identity');
    if (!this.messages.has(message.id)) this.messages.set(message.id, { done: false });
  }

  claim(id, turn) {
    const tracked = this.messages.get(id);
    if (!tracked || tracked.done) return;
    tracked.turn = turn;
    this.currentTurn = turn;
    if (!this.turns.has(turn)) this.turns.set(turn, { turn });
    this.updateActive();
  }

  updateActive() {
    const state = this.turns.get(this.currentTurn);
    const active = state !== undefined && state.end === undefined;
    if (active === this.active) return;
    this.active = active;
    this.onActiveChange(active);
  }

  async captureCommand(operation) {
    try { return await commandScope.run(this, operation); }
    finally { this.seal(); }
  }

  seal() {
    this.closed = true;
    this.finish();
  }

  finish() {
    if (!this.closed || [...this.messages.values()].some(message => !message.done)) return;
    this.done.resolve([...this.turns.values()].filter(turn => turn.end !== undefined));
  }

  /** Resolves at the owned turn/end, even while unrelated queued work runs. */
  settled() { return this.done.promise; }

  /** Cancel only owned work and preserve other clients' queued messages. */
  cancel() {
    this.cancelled = true;
    try {
      for (const [id, tracked] of this.messages) {
        if (!tracked.done && tracked.turn === undefined) this.agent.inbox.remove(id);
      }
    } finally {
      if (this.active) this.agent.cancel({ kind: 'user' }, { keepInbox: true });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const dispose of this.disposers.splice(0)) dispose();
    if (this.active) {
      this.active = false;
      this.onActiveChange(false);
    }
  }
}

/** Drain a cooperative cancellation without replacing the original failure. */
export async function cancelQQTurnScope(scope, timeoutMs) {
  scope.seal();
  let timer;
  try {
    scope.cancel();
    await Promise.race([
      scope.settled(),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Render only the last complete assistant of each explicitly owned turn. */
export async function collectQQReply(attachments, turns, fallback = true) {
  const texts = [];
  const images = [];
  for (const { end, finalMessage } of turns) {
    if (end?.data.reason.kind === 'error') {
      texts.push(`处理失败（${end.data.reason.error.code}），请稍后重试。`);
      continue;
    }
    if (!['completed', 'max-tokens'].includes(end?.data.reason.kind)) continue;
    if (finalMessage?.type !== 'assistant/message' || finalMessage.data.interrupted === true) continue;
    const content = finalMessage.data.message.content;
    if (content.some(block => block.type === 'tool-call')) continue;
    for (const block of content) {
      if (block.type === 'text' && block.text.trim()) texts.push(block.text.trim());
      if (block.type === 'image') {
        const stored = await attachments.readImage(block.attachment);
        images.push({
          data: stored.data,
          mediaType: stored.ref.mediaType,
          ...(stored.ref.name === undefined ? {} : { name: stored.ref.name }),
        });
      }
    }
  }
  if (texts.length || images.length) return { text: texts.join('\n\n'), images };
  if (!fallback) return undefined;
  const stopped = turns.some(({ end }) => ['aborted', 'interrupted'].includes(end?.data.reason.kind));
  return { text: stopped ? '本轮已中止，请重新发送消息。' : '处理完成，但没有生成可发送的内容。', images: [] };
}
