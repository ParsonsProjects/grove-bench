import { store } from './sessions.svelte.js';
import { messageStore } from './messages.svelte.js';
import { linkedStore } from './linked.svelte.js';
import { openPanel } from '../lib/open-panel.js';

/** switch-branch: the Branch tab's branch picker. git-ops: the Changes tab's
 *  rebase, squash or cherry-pick dialog. */
export type GitRequest = 'switch-branch' | 'git-ops';

/**
 * Something a thread's git panel is asked to open, from the command palette.
 * The panel may not be mounted yet, so it takes the request when it is.
 */
class GitRequestStore {
  private asked = $state.raw<{ what: GitRequest; sessionId: string; opening: number } | null>(null);

  ask(sessionId: string, what: GitRequest): void {
    // Both are about the thread's own project, not a linked one.
    linkedStore.show(sessionId, null);
    openPanel(sessionId, what === 'switch-branch' ? 'pr' : 'changes');
    this.asked = { what, sessionId, opening: messageStore.getTabOpening(sessionId) };
  }

  /** Whether the panel was asked for this, once. No longer so if you went to
   *  another thread or panel before it had loaded. */
  take(sessionId: string, what: GitRequest): boolean {
    const asked = this.asked;
    if (asked?.what !== what || asked.sessionId !== sessionId) return false;
    this.asked = null;
    return store.activeSessionId === sessionId
      && messageStore.getActiveTab(sessionId) !== 'activity'
      && messageStore.getTabOpening(sessionId) === asked.opening;
  }
}

export const gitRequestStore = new GitRequestStore();
