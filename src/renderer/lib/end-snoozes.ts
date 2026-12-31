import { untrack } from 'svelte';
import { store } from '../stores/sessions.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { viewStatus } from '../stores/sidebarViews.svelte.js';
import { notifyOs } from './os-notify.js';

/**
 * Bring back the snoozed threads that are due, unread so they stand out, and
 * sooner any that has something for you (a question, an error, news), so a
 * snooze never hides an agent that is stuck. Closing one ends it too. A
 * thread that didn't load this run keeps its snooze, and so does one that
 * only looks closed (store.openUnknown).
 *
 * Run by an effect (App.svelte) once the open threads are restored: before
 * that they all look closed.
 */
export function endSnoozes(now: number): void {
  for (const [id, until] of Object.entries(snoozeStore.all)) {
    const session = store.sessions.find((s) => s.id === id);
    if (!session) continue;
    const status = viewStatus(session);
    const quiet = status === 'idle' || status === 'working';
    if (quiet && until > now) continue;
    if (status === 'closed' && store.openUnknown) continue;
    untrack(() => {
      snoozeStore.end(id);
      if (!quiet || id === store.activeSessionId) return;
      store.markNeedsAttention(id);
      notifyOs('turn_complete', id, 'Back from snooze');
    });
  }
}
