import type { OsNotificationRequest } from '../../shared/types.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';

/** Human-readable label for a session: display name, else branch (a
 *  conversation in a folder without git has none), else id. */
export function sessionLabel(sessionId: string): string {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session) return sessionId;
  return session.displayName || session.branch || 'New thread';
}

/** Fire-and-forget desktop notification request. Main gates on window focus
 *  and settings; this gates on the session still being open — a stopped or
 *  removed session has nothing actionable behind the toast. */
export function notifyOs(kind: OsNotificationRequest['kind'], sessionId: string, body: string): void {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session || session.status === 'stopped') return;
  send({ kind, sessionId, title: sessionLabel(sessionId), body });
}

/** The same for a scheduled run that started no thread. */
export function notifyScheduleFailed(title: string, body: string): void {
  send({ kind: 'schedule_failed', title, body });
}

function send(req: OsNotificationRequest): void {
  try {
    window.groveBench.notify(req);
  } catch { /* notifications are best-effort */ }
}
