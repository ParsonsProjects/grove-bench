import type { ThreadDiskUsage } from '../../shared/types.js';
import { errorMessage } from '../../shared/error-message.js';
import { limitedQueue } from '../lib/limited-queue.js';
import { store, type SessionEntry } from './sessions.svelte.js';

/** One thread's worktrees: `undefined` while they are still to be measured,
 *  `'unread'` when they couldn't be. */
export type Measured = ThreadDiskUsage | 'unread' | undefined;

/** What deleting a thread's refilled folders frees. */
export const canFree = (m: Measured): number =>
  m && m !== 'unread' ? m.refilled.reduce((sum, f) => sum + f.bytes, 0) : 0;

/** The Disk space dialog: what each thread's worktrees take, and deleting
 *  the packages and caches in those of closed threads. Kept here, so a run
 *  carries on with the dialog closed and shows when it is opened again. */
class DiskSpaceStore {
  open = $state(false);
  usage = $state.raw<Record<string, Measured>>({});
  /** Threads waiting for their folders to be deleted, or having it done. */
  freeing = $state.raw<ReadonlySet<string>>(new Set());
  /** Why a thread's folders weren't all deleted. */
  problems = $state.raw<Record<string, string>>({});
  /** Bytes freed since the dialog was opened. */
  freed = $state(0);

  /** Threads with no worktree of their own, as main says. */
  private without = $state.raw<ReadonlySet<string>>(new Set());
  /** Two at a time: each reads every file of a worktree. */
  private queue = limitedQueue(2);
  private generation = 0;

  /** Every thread that may have a worktree of its own. */
  readonly threads = $derived(store.sessions.filter((s) => !s.direct && !this.without.has(s.id)));
  readonly measured = $derived(this.threads.filter((s) => this.usage[s.id] !== undefined).length);
  readonly total = $derived(this.threads.reduce((sum, s) => {
    const m = this.usage[s.id];
    return sum + (m && m !== 'unread' ? m.bytes : 0);
  }, 0));

  show(): void {
    this.open = true;
    this.generation++;
    this.queue.clear();
    this.without = new Set();
    if (this.freeing.size === 0) {
      this.usage = {};
      this.problems = {};
      this.freed = 0;
    }
    for (const s of this.threads) this.measure(s.id);
  }

  hide(): void {
    this.open = false;
    // A measurement under way finishes; the rest don't start.
    this.generation++;
    this.queue.clear();
  }

  /** Whether a thread's folders can be deleted now: only a closed one's, as
   *  an agent or a dev server may be using them otherwise. */
  isClosed(s: Pick<SessionEntry, 'id' | 'status'>): boolean {
    return !store.isOpenTab(s) && store.activeSessionId !== s.id;
  }

  /** Delete the packages and caches of these threads, one after another. */
  async free(ids: string[]): Promise<void> {
    if (this.freeing.size > 0) return;
    this.freeing = new Set(ids);
    this.problems = {};
    for (const id of ids) {
      const before = canFree(this.usage[id]);
      let problem: string | null = null;
      try {
        const { failed } = await window.groveBench.freeThreadSpace(id);
        if (failed.length > 0) problem = `In use, so not deleted: ${failed.join(', ')}`;
      } catch (e) {
        problem = errorMessage(e);
      }
      // Read again rather than worked out: some may be left.
      const after = await window.groveBench.threadDiskUsage(id).catch(() => 'unread' as const);
      if (after) this.usage = { ...this.usage, [id]: after };
      if (after && after !== 'unread') this.freed += Math.max(0, before - canFree(after));
      if (problem) this.problems = { ...this.problems, [id]: problem };
      this.freeing = new Set([...this.freeing].filter((other) => other !== id));
    }
  }

  private measure(id: string): void {
    const generation = this.generation;
    this.queue.add(async () => {
      const found = await window.groveBench.threadDiskUsage(id).catch(() => 'unread' as const);
      // Its folders are being deleted: free() says what is left.
      if (generation !== this.generation || this.freeing.has(id)) return;
      if (found) this.usage = { ...this.usage, [id]: found };
      else this.without = new Set([...this.without, id]);
    });
  }
}

export const diskSpaceStore = new DiskSpaceStore();
