import { subagentParent, type AgentEvent } from './types.js';

/**
 * Whether the last turn in `events` (a thread's whole history) went wrong.
 * Says what lastTurnFailed (renderer, lib/turns.ts) does once the thread's
 * messages are loaded, so change both together: as the result says, or
 * without one, whether an error came after the prompt that started it.
 */
export function lastTurnFailedIn(events: readonly AgentEvent[]): boolean {
  let error = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (subagentParent(e) !== undefined) continue;
    // An overtaken one is of the stopped turn before the last prompt.
    if (e.type === 'result' && !e.overtaken) return e.isError;
    if (e.type === 'user_message' && !e.steer) return error;
    if (e.type === 'error' || (e.type === 'auth_status' && e.authError)) error = true;
  }
  return false;
}
