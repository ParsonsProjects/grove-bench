/**
 * Which part of a thread the agent it runs on remembers. A thread can move
 * between agents, each with a session of its own: one the user comes back to
 * carries on in the session it left (`returned`), so it remembers its own
 * turns and none of the ones between.
 */
import type { AgentEvent } from '../shared/types.js';

type AgentChanged = Extract<AgentEvent, { type: 'agent_changed' }>;

/**
 * The indexes of the events in the conversation the agent has now, newest
 * first. It ends where that conversation began: a new conversation, or a
 * switch to an agent that started afresh.
 */
export function* ownEventIndexes(history: readonly AgentEvent[]): Generator<number> {
  let i = history.length - 1;
  while (i >= 0) {
    const e = history[i];
    if (e.type === 'status' && e.newConversation) return;
    if (e.type === 'agent_changed') {
      if (!e.returned) return;
      // On from where it was left, past the other agents' turns.
      do i--; while (i >= 0 && !leaves(history[i], e.to));
    } else {
      yield i;
    }
    i--;
  }
}

/** The events of ownEventIndexes. */
export function* ownEvents(history: readonly AgentEvent[]): Generator<AgentEvent> {
  for (const i of ownEventIndexes(history)) yield history[i];
}

function leaves(e: AgentEvent, adapterId: string): e is AgentChanged {
  return e.type === 'agent_changed' && e.from === adapterId;
}

/** The session `adapterId` can carry on in: the one it had when the thread
 *  last left it, with the model it ran on. Null when it never had one, or a
 *  rewind took back turns that one still holds. */
export function sessionToReturnTo(history: readonly AgentEvent[], adapterId: string): { sessionId: string; model?: string } | null {
  const left = history.findLast((e): e is AgentChanged => leaves(e, adapterId));
  return left?.fromSession ? { sessionId: left.fromSession, model: left.fromModel } : null;
}

/** The agent a thread was on after `kept`, the part a rewind keeps, where
 *  `cut` is what it takes out. Null when it never switched. */
export function agentAfter(kept: readonly AgentEvent[], cut: readonly AgentEvent[]): string | null {
  return kept.findLast((e) => e.type === 'agent_changed')?.to ?? cut.find((e) => e.type === 'agent_changed')?.from ?? null;
}

/** `kept` without the sessions that hold turns a rewind took out (`cut`):
 *  the ones of every agent that had turns there. Going back to one of those
 *  starts afresh, as its session would bring the turns back. `returned`
 *  stays: it says what the agent the switch went to remembers. */
export function withoutCutSessions(kept: readonly AgentEvent[], cut: readonly AgentEvent[]): AgentEvent[] {
  const inCut = new Set([agentAfter(kept, cut), ...cut.map((e) => (e.type === 'agent_changed' ? e.to : null))]);
  return kept.map((e) => (e.type === 'agent_changed' && e.fromSession && inCut.has(e.from) ? { ...e, fromSession: undefined, fromModel: undefined } : e));
}

/** A switch with nothing to go back to. */
export function withoutSession(e: AgentChanged): AgentChanged {
  const { fromSession: _session, fromModel: _model, returned: _returned, ...rest } = e;
  return rest;
}
