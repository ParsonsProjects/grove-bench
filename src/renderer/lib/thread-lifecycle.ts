/**
 * Closing and deleting a thread, the same way wherever it is asked for: the
 * sidebar's ✕ and Delete, the clean-up dialog, and an agent's thread_close
 * and thread_delete (thread-actions.ts).
 */
import { store } from '../stores/sessions.svelte.js';
import { terminalStore } from '../stores/terminal.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { trackEvent } from './analytics.js';
import { forgetConversation } from './forget-conversation.js';

/** Close a thread: shut down its agent, background tasks and terminal
 *  (freeing any ports they held) but keep its worktree, so clicking it
 *  opens it again (auto-resume in App.svelte). Closing it means it was dealt
 *  with, so it no longer counts as unread. */
export async function closeThread(id: string): Promise<void> {
  store.pushRecentlyClosed(id);
  store.clearNeedsAttention(id);
  // Back to the landing screen rather than jumping into another thread.
  if (store.activeSessionId === id) store.activeSessionId = null;
  store.updateStatus(id, 'stopped');
  store.clearDeferredResume(id);
  terminalStore.markClosed(id);
  // Refetch this thread's preview next time it's needed: the cached one
  // (if any) predates the conversation that just ended.
  sessionPreviewStore.invalidate(id);
  try {
    await window.groveBench.closeSession(id);
  } catch { /* its agent may already be gone */ }
}

/** Delete a thread: main removes its agent and worktree (and its branch,
 *  with `deleteBranch`), then everything the window keeps for it goes
 *  (forgetConversation). Throws main's refusal, leaving the thread closed. */
export async function deleteThread(id: string, deleteBranch: boolean): Promise<void> {
  // Closed at once, so its tab goes right away.
  store.updateStatus(id, 'stopped');
  // Deactivate so the auto-resume $effect doesn't bring the tab back, and
  // land on the landing screen rather than another thread.
  if (store.activeSessionId === id) store.activeSessionId = null;
  await window.groveBench.destroySession(id, deleteBranch);
  trackEvent('session_destroyed');
  forgetConversation(id);
}
