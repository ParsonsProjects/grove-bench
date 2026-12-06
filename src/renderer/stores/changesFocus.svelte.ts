import { messageStore } from './messages.svelte.js';
import { gitStatusStore } from './gitStatus.svelte.js';

/**
 * "Open in Changes" from an edit in the Thread tab: the Changes tab opens
 * at that file, with a way back to the thread. Not saved.
 */
class ChangesFocusStore {
  /** The file each thread's Changes tab should select, as the edit named
   *  it, until it has (ReviewDiffPanel's focusFile). */
  requested = $state<Record<string, string>>({});
  /** Threads whose Changes tab was opened from the thread, so it offers
   *  Back to the thread until you leave it. */
  fromThread = $state<Record<string, boolean>>({});

  open(sessionId: string, filePath: string): void {
    this.requested = { ...this.requested, [sessionId]: filePath };
    this.fromThread = { ...this.fromThread, [sessionId]: true };
    messageStore.setActiveTab(sessionId, 'changes');
    void gitStatusStore.refresh(sessionId);
  }

  /** The file is selected: nothing more to do for it. */
  found(sessionId: string): void {
    if (!(sessionId in this.requested)) return;
    const { [sessionId]: _done, ...rest } = this.requested;
    this.requested = rest;
  }

  /** Back to the Thread tab, where the edit was. */
  back(sessionId: string): void {
    this.forget(sessionId);
    messageStore.setActiveTab(sessionId, 'activity');
  }

  /** The Changes tab was left: the request and the way back go with it. */
  forget(sessionId: string): void {
    this.found(sessionId);
    if (!(sessionId in this.fromThread)) return;
    const { [sessionId]: _gone, ...rest } = this.fromThread;
    this.fromThread = rest;
  }
}

export const changesFocusStore = new ChangesFocusStore();
