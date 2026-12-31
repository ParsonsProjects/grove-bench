import type { OsNotificationRequest } from '../../shared/types.js';
import { kindEnabled } from '../../shared/notification-kinds.js';
import { announcer } from '../stores/announcer.svelte.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

/** Human-readable label for a session: display name, else branch (a
 *  conversation in a folder without git has none), else id. */
export function sessionLabel(sessionId: string): string {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session) return sessionId;
  return session.displayName || session.branch || 'New thread';
}

/** Fire-and-forget desktop notification request, which a screen reader hears
 *  instead while the window is focused. Main gates on window focus
 *  and settings; this gates on the session still being open — a closed or
 *  removed session has nothing actionable behind the toast. */
export function notifyOs(kind: OsNotificationRequest['kind'], sessionId: string, body: string): void {
  const session = sessionStore.sessions.find((s) => s.id === sessionId);
  if (!session || !sessionStore.isOpenTab(session)) return;
  send({ kind, sessionId, title: sessionLabel(sessionId), body });
  announce(kind, sessionId, body);
}

/** Main shows nothing while the window is focused: the sidebar does, which a
 *  screen reader doesn't read out. */
function announce(kind: OsNotificationRequest['kind'], sessionId: string, body: string): void {
  if (!document.hasFocus() || !kindEnabled(settingsStore.current, kind)) return;
  // Its toast is read out already (PlanUsageToast).
  if (kind === 'plan_usage') return;
  if (sessionStore.activeSessionId !== sessionId) announcer.say(`${sessionLabel(sessionId)}: ${body}`);
  // The open thread reads out its own requests (OutputPanel).
  else if (kind !== 'permission_request') announcer.say(body);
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

/** How long agents that end together count as one notification. */
export const AGENTS_ENDED_MS = 500;

let endedTogether: string[] = [];

/** The agent of an open thread ended by itself and cut its work off. The
 *  agents run from one host process: if that dies they all go at once, so
 *  threads that end together share a notification. */
export function notifyAgentEnded(sessionId: string): void {
  endedTogether.push(sessionId);
  if (endedTogether.length > 1) return;
  setTimeout(() => {
    const ids = endedTogether.filter((id) => sessionStore.sessions.some((s) => s.id === id && sessionStore.isOpenTab(s)));
    endedTogether = [];
    if (ids.length === 0) return;
    const others = ids.length - 1;
    const also = others === 0 ? '' : others === 1 ? ', and so did 1 other thread' : `, and so did ${others} other threads`;
    notifyOs('turn_complete', ids[0], `The agent stopped before it finished${also}`);
  }, AGENTS_ENDED_MS);
}
