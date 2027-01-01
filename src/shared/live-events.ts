import type { AgentEvent, AgentSystemInfo } from './types.js';

/** Event types that are never persisted or replayed: live UI feedback only.
 *  A prompt suggestion is for the turn that just ended: a reopened thread
 *  shouldn't offer one from days ago. */
export const TRANSIENT_EVENT_TYPES: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
  'partial_text', 'partial_thinking', 'activity', 'tool_progress', 'usage', 'prompt_suggestion',
  // Hands unread steers back to the live window's queue; a reopened thread
  // has its queue from localStorage instead.
  'steer_returned',
  'conversation_cleared',
]);

/**
 * The live events, out of those that arrived while a conversation's history
 * page was loading, that the page doesn't already hold. The main process logs
 * an event before sending it, so one logged before it answered the page
 * request is in the page: at its end, in the order it arrived. Ones that came
 * later aren't. Transient events are never logged and are stale by now, so
 * they are dropped.
 *
 * After a /clear, whatever came before it is gone, from the page too: the
 * clear goes first, and then all that came after it.
 */
export function liveEventsMissingFrom(page: readonly AgentEvent[], held: readonly AgentEvent[]): AgentEvent[] {
  const cleared = held.findLastIndex((e) => e.type === 'conversation_cleared');
  if (cleared !== -1) return [held[cleared], ...held.slice(cleared + 1).filter((e) => !TRANSIENT_EVENT_TYPES.has(e.type))];
  const live = held.filter((e) => !TRANSIENT_EVENT_TYPES.has(e.type));
  const pageKeys = page.filter((e) => !TRANSIENT_EVENT_TYPES.has(e.type)).map((e) => JSON.stringify(e));
  const liveKeys = live.map((e) => JSON.stringify(e));
  // The longest run at the start of `live` that ends the page.
  for (let k = Math.min(live.length, pageKeys.length); k > 0; k--) {
    const offset = pageKeys.length - k;
    let match = true;
    for (let i = 0; i < k; i++) {
      if (liveKeys[i] !== pageKeys[offset + i]) {
        match = false;
        break;
      }
    }
    if (match) return live.slice(k);
  }
  return live;
}

/** Whether `whole`, a finished reply, is the one that `part` was streamed of.
 *  The space around the text can differ between the two. */
export function finishesReply(whole: string, part: string): boolean {
  return whole.trimStart().startsWith(part.trim());
}

/** The agent's newest report of what it has (system_init). */
export function lastSystemInit(
  events: readonly AgentEvent[],
): Extract<AgentEvent, { type: 'system_init' }> | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'system_init') return event;
  }
  return undefined;
}

/** What one of the agent's reports says it has. */
export function systemInfoOf(event: Extract<AgentEvent, { type: 'system_init' }>): AgentSystemInfo {
  return {
    tools: event.tools ?? [],
    agents: event.agents ?? [],
    skills: event.skills ?? [],
    slashCommands: event.slashCommands ?? [],
    mcpServers: (event.mcpServers ?? []).map((s) => ({ name: s.name, status: s.status })),
  };
}
