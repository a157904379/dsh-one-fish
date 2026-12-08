import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

const PUBLIC_MEMORY_TOOLS = new Set(['shared_mind_search', 'shared_mind_expressions', 'shared_mind_status', 'shared_mind_remember']);
const fail = (code, error) => ({ ok: false, code, error });
const get = (ctx, key) => { try { return ctx.get(key); } catch { return undefined; } };
const PUBLIC_SOURCE = Object.freeze({ kind: 'tieba', platform: 'tieba', audience: 'public', feature: 'round' });

/** A lazy, owned DSH Agent driver. Constructing this runner performs no I/O. */
export function createTiebaModelRunner(ctx, { cwd, maxSteps = 60 } = {}) {
  let disposed = false;
  const active = new Set();
  const stepLimit = Number.isSafeInteger(maxSteps) && maxSteps > 0 ? Math.min(maxSteps, 200) : 60;
  async function run({ prompt, signal, action } = {}) {
    if (disposed) return fail('DISPOSED', 'The model runner has been unloaded.');
    if (signal?.aborted) return fail('ROUND_ABORTED', 'The round has stopped.');
    if (typeof prompt !== 'string' || !prompt.trim() || typeof action !== 'function') return fail('INVALID_ROUND', 'A round prompt and scoped action are required.');
    const agents = get(ctx, 'agents');
    if (typeof agents?.create !== 'function') return fail('RUNNER_UNAVAILABLE', 'The DSH Agent service is not available.');
    let selection;
    try { selection = get(ctx, 'agentDefaultModel')?.currentSelection?.(); } catch { /* fixed error below */ }
    if (!selection?.provider || !selection?.model) return fail('MODEL_NOT_CONFIGURED', 'Choose a default DSH model before starting a round.');
    const own = new AbortController();
    const combined = signal ? AbortSignal.any([signal, own.signal]) : own.signal;
    const state = { own, finished: Promise.withResolvers(), closed: false, handle: null, steps: 0, toolResults: 0, limited: false };
    active.add(state);
    const closed = () => disposed || state.closed || combined.aborted;
    const outcome = Promise.withResolvers();
    const cleanup = [];
    let turn, finalMessage;
    const messageId = `one-fish-tieba-input-${randomUUID()}`;
    const sessionId = `one-fish-tieba-${randomUUID()}`;
    const abort = () => {
      state.closed = true;
      try { state.handle?.agent.cancel({ kind: 'user' }); } catch { /* handle disposal still drains owned work */ }
      outcome.resolve(fail('ROUND_ABORTED', 'The round has stopped.'));
    };
    combined.addEventListener('abort', abort, { once: true });
    try {
      if (cwd) await mkdir(cwd, { recursive: true });
      combined.throwIfAborted();
      const definitions = ctx.tools.definitions();
      const tiebaTools = definitions.filter(def => def.name.startsWith('tieba_') && def.name !== 'tieba_run_round');
      if (!tiebaTools.length) return fail('RUNNER_TOOLS_UNAVAILABLE', 'The built-in Tieba tools are not loaded.');
      const memoryNames = definitions.filter(def => PUBLIC_MEMORY_TOOLS.has(def.name)).map(def => def.name);
      state.handle = await agents.create({
        sessionId,
        ...(cwd ? { meta: { cwd } } : {}),
        signal: combined,
        agentOptions: { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) },
        setup(agentCtx) {
          // Global tools are masked; only this round's wrappers and public memory remain.
          agentCtx.effect(() => agentCtx.tools.restrict({ allow: memoryNames }));
          agentCtx.effect(() => agentCtx.tools.guard(() => closed() ? 'ROUND_CLOSED' : undefined));
          for (const definition of tiebaTools) agentCtx.effect(() => agentCtx.tools.register({
            ...definition,
            execute: async args => closed() ? fail('ROUND_CLOSED', 'The round no longer accepts actions.') : action(definition.name, args),
          }));
          agentCtx.effect(() => agentCtx.on('agent/pre-step', (_payload, next) => {
            if (closed() || ++state.steps > stepLimit) { state.limited = !closed(); return { kind: 'reject' }; }
            return next();
          }));
        },
      });
      if (combined.aborted || disposed) { abort(); return await outcome.promise; }
      const agent = state.handle.agent;
      cleanup.push(agent.ctx.on('agent/inbox/claimed', ({ agent: subject, message, turn: claimed }) => {
        if (subject === agent && message.id === messageId) turn = claimed;
      }));
      cleanup.push(agent.ctx.on('agent/inbox/discarded', ({ agent: subject, message }) => {
        if (subject === agent && message.id === messageId) outcome.resolve(fail('ROUND_INPUT_DISCARDED', 'The round input was discarded.'));
      }));
      cleanup.push(agent.ctx.on('agent/disposed', ({ agent: subject }) => {
        if (subject === agent) outcome.resolve(fail('AGENT_DISPOSED', 'The round agent was unloaded.'));
      }));
      cleanup.push(agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return;
        if (event.type === 'assistant/message' && event.data.turn === turn) finalMessage = event;
        if (event.type === 'tool/result' && event.data.turn === turn) state.toolResults++;
        if (event.type !== 'turn/end' || event.data.turn !== turn) return;
        state.closed = true;
        const reason = event.data.reason.kind;
        if (combined.aborted) outcome.resolve(fail('ROUND_ABORTED', 'The round has stopped.'));
        else if (state.limited) outcome.resolve(fail('ROUND_STEP_LIMIT', 'The round reached its model-step limit.'));
        else if (reason !== 'completed') outcome.resolve(fail('MODEL_TURN_INCOMPLETE', 'The model turn did not complete.'));
        else if (!finalMessage || finalMessage.data.interrupted || finalMessage.data.message.content.some(block => block.type === 'tool-call')) outcome.resolve(fail('RUNNER_NO_COMPLETION', 'The model did not commit a complete final response.'));
        else outcome.resolve({ ok: true, code: 'ROUND_COMPLETED', sessionId, turn, steps: state.steps, toolResults: state.toolResults });
      }));
      agent.followup({ id: messageId, role: 'user', source: PUBLIC_SOURCE, content: [{ type: 'text', text: prompt }] });
      return await outcome.promise;
    } catch {
      return combined.aborted || disposed ? fail('ROUND_ABORTED', 'The round has stopped.') : fail('RUNNER_FAILED', 'The DSH model runner failed.');
    } finally {
      state.closed = true;
      combined.removeEventListener('abort', abort);
      for (const off of cleanup.reverse()) off();
      try { await state.handle?.dispose(); }
      finally { active.delete(state); state.finished.resolve(); }
    }
  }
  run.dispose = async () => {
    disposed = true;
    const pending = [...active];
    for (const state of pending) state.own.abort();
    await Promise.all(pending.map(state => state.finished.promise));
  };
  return run;
}
