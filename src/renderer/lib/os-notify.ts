import type { OsNotificationRequest } from '../../shared/types.js';
import { announcer } from '../stores/announcer.svelte.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';

/** Human-readable label for a session: display name, else branch (a
 *  conversation in a folder without git has none), else id. */
export function sessionLabel(sessionId: string): string {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session) return sessionId;
  return session.displayName || session.branch || 'New thread';
}

/** Fire-and-forget: a desktop notification, or while the window is focused a
 *  line for a screen reader, as only the sidebar shows it then. Main gates
 *  on window focus and settings; this gates on the session still being
 *  open — a closed or removed session has nothing actionable behind it. */
export function notifyOs(kind: OsNotificationRequest['kind'], sessionId: string, body: string, { said: saidAlready = false } = {}): void {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session || !sessionStore.isOpenTab(session)) return;
  const title = sessionLabel(sessionId);
  const here = sessionStore.activeSessionId === sessionId;
  // Read out already: the plan usage toast, and the open thread's own
  // requests (WorkspacePane).
  const said = saidAlready || kind === 'plan_usage' || (here && kind === 'permission_request');
  void send({ kind, sessionId, title, body }, said ? null : here ? body : `${title}: ${body}`);
}

/** The same for a scheduled run that started no thread. `said`: an error in
 *  the app reads it out already. */
export function notifyScheduleFailed(title: string, body: string, { said = false } = {}): void {
  void send({ kind: 'schedule_failed', title, body }, said ? null : `${title}: ${body}`);
}

async function send(req: OsNotificationRequest, spoken: string | null): Promise<void> {
  try {
    const announce = await window.groveBench.notify(req);
    if (announce && spoken !== null) announcer.say(spoken);
  } catch { /* notifications are best-effort */ }
}

/** How long agents that end together count as one notification. */
export const AGENTS_ENDED_MS = 500;

let endedTogether: string[] = [];

/** How long before a turn's or an agent's end its error still counts as saying why. */
const ERROR_SAID_MS = 5_000;

let errorSaid: { sessionId: string; at: number } | null = null;

/** An error that just came up in the open thread, for a screen reader: the
 *  chat shows it without a word. Another thread's turn or agent ending says
 *  enough about it there. */
export function sayError(sessionId: string, message: string): void {
  if (sessionStore.activeSessionId !== sessionId) return;
  announcer.say(message);
  errorSaid = { sessionId, at: Date.now() };
}

/** Whether an error in this thread was read out just now: a line that only
 *  says something failed there needn't be as well. */
export function errorJustSaid(sessionId: string): boolean {
  return errorSaid?.sessionId === sessionId && Date.now() - errorSaid.at < ERROR_SAID_MS;
}

/** The agent of an open thread ended by itself and cut its work off. The
 *  agents run from one host process: if that dies they all go at once, so
 *  threads that end together share a notification. Not said as well when the
 *  thread's own error was, unless other threads ended too. */
export function notifyAgentEnded(sessionId: string): void {
  endedTogether.push(sessionId);
  if (endedTogether.length > 1) return;
  setTimeout(() => {
    const ids = endedTogether.filter((id) => sessionStore.sessions.some((s) => s.id === id && sessionStore.isOpenTab(s)));
    endedTogether = [];
    if (ids.length === 0) return;
    const others = ids.length - 1;
    const also = others === 0 ? '' : others === 1 ? ', and so did 1 other thread' : `, and so did ${others} other threads`;
    notifyOs('turn_complete', ids[0], `The agent stopped before it finished${also}`, {
      said: others === 0 && errorJustSaid(ids[0]),
    });
  }, AGENTS_ENDED_MS);
}
