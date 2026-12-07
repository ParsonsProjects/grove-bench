import { messageStore } from './messages.svelte.js';
import type { ChangedFileLocation } from '../../shared/types.js';

/** A file the Changes tab was asked to show ("open in Changes"). */
export interface ChangesRequest {
  /** Tells one request from the next for the same file. */
  id: number;
  /** The linked project the file is in, or null for the thread's own. */
  repo: string | null;
  /** Relative to that project, as main's locateChangedFile gives it. */
  path: string;
  /** Not among the uncommitted changes, so Branch has been tried. */
  triedBranch: boolean;
}

/**
 * "Open in Changes" from an edit: the Changes tab opens at that file, with a
 * way back to the thread. Each request gets one look, at a list read after
 * it was made (and Branch, once, if Uncommitted lacks the file): then it is
 * done, found or not, so it never takes over a file picked later. Not saved.
 */
class ChangesFocusStore {
  /** The file each thread's Changes tab is looking for, until it's done. */
  requested = $state<Record<string, ChangesRequest>>({});
  /** Threads whose Changes tab was opened from the Thread tab, so it offers
   *  Back to the thread until you leave it. */
  fromThread = $state<Record<string, boolean>>({});
  /** The file the last request couldn't find, so the tab can say so. */
  notFound = $state<Record<string, string>>({});
  private nextId = 1;

  open(sessionId: string, where: ChangedFileLocation): void {
    const request: ChangesRequest = { id: this.nextId++, repo: where.linkedRepo ?? null, path: where.path, triedBranch: false };
    this.requested = { ...this.requested, [sessionId]: request };
    this.notFound = without(this.notFound, sessionId);
    // From a subagent's thread docked beside the Changes tab, there's no
    // thread to go back to.
    if (messageStore.getActiveTab(sessionId) === 'activity') this.fromThread = { ...this.fromThread, [sessionId]: true };
    messageStore.setActiveTab(sessionId, 'changes');
  }

  /** The file is selected: nothing more to do for it. */
  found(sessionId: string): void {
    this.requested = without(this.requested, sessionId);
  }

  /** Uncommitted didn't have it: Branch is being tried. */
  tryBranch(sessionId: string): void {
    const request = this.requested[sessionId];
    if (request) this.requested = { ...this.requested, [sessionId]: { ...request, triedBranch: true } };
  }

  /** Not in the list after a fresh look: say so, and stop looking. */
  missing(sessionId: string): void {
    const request = this.requested[sessionId];
    if (!request) return;
    this.found(sessionId);
    this.notFound = { ...this.notFound, [sessionId]: request.path };
  }

  /** Back to the Thread tab, where the edit was. */
  back(sessionId: string): void {
    this.forget(sessionId);
    messageStore.setActiveTab(sessionId, 'activity');
  }

  /** The Changes tab was left: the request, the way back and the note go. */
  forget(sessionId: string): void {
    this.found(sessionId);
    this.fromThread = without(this.fromThread, sessionId);
    this.notFound = without(this.notFound, sessionId);
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

export const changesFocusStore = new ChangesFocusStore();
