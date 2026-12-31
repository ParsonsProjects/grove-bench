import type { ThreadDiskUsage, WorktreeFolder } from '../../shared/types.js';
import { errorMessage } from '../../shared/error-message.js';
import { limitedQueue } from '../lib/limited-queue.js';
import { store, type SessionEntry } from './sessions.svelte.js';

/** One thread's worktrees: `undefined` while they are still to be measured,
 *  `'unread'` when they couldn't be. */
export type Measured = ThreadDiskUsage | 'unread' | undefined;

/** What deleting a thread's refilled folders frees. */
export const canFree = (m: Measured): number =>
  m && m !== 'unread' ? m.refilled.reduce((sum, f) => sum + f.bytes, 0) : 0;

const sameFolder = (a: WorktreeFolder, b: WorktreeFolder) => a.path === b.path && a.repoPath === b.repoPath;
/** "node_modules, web/node_modules": a linked project's with its name. */
const folderNames = (folders: WorktreeFolder[]) =>
  folders.map((f) => (f.repoPath ? `${store.repoDisplayName(f.repoPath)}/${f.path}` : f.path)).join(', ');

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
  /** Threads measured, or waiting to be, since the dialog was opened. */
  private asked = new Set<string>();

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
    // During a run, ones measured before stay as they are: free() measures
    // its own again, and a second reading could end after the delete and put
    // back what is gone, or hold a folder open that is about to be moved.
    this.asked = new Set(Object.keys(this.usage));
  }

  /** Measure the threads not asked about yet. The dialog calls it whenever
   *  the threads change, so one started meanwhile is measured too. */
  measureNew(): void {
    for (const { id } of this.threads) {
      if (this.asked.has(id)) continue;
      this.asked.add(id);
      this.measure(id);
    }
  }

  hide(): void {
    this.open = false;
    // A measurement under way finishes; the rest don't start.
    this.generation++;
    this.queue.clear();
  }

  /** The thread that keeps this one's folders from being deleted, as its
   *  agent or a dev server may be using them: itself while it is open, or
   *  another open one in its worktree. */
  openIn(s: SessionEntry): SessionEntry | undefined {
    const m = this.usage[s.id];
    const sharers = m && m !== 'unread' ? m.sharers : [];
    return [s, ...store.sessions.filter((other) => sharers.includes(other.id))]
      .find((t) => store.isOpenTab(t) || store.activeSessionId === t.id);
  }

  /** Delete the packages and caches of these threads, one after another. */
  async free(ids: string[]): Promise<void> {
    if (this.freeing.size > 0) return;
    this.freeing = new Set(ids);
    this.problems = {};
    for (const id of ids) {
      const before = this.usage[id];
      let pending: WorktreeFolder[] = [];
      const problems: string[] = [];
      try {
        const result = await window.groveBench.freeThreadSpace(id);
        pending = result.pending;
        if (result.inUse.length > 0) problems.push(`In use, so not deleted: ${folderNames(result.inUse)}`);
        if (pending.length > 0) problems.push(`Couldn't be deleted yet, so Grove tries again later: ${folderNames(pending)}`);
      } catch (e) {
        problems.push(errorMessage(e));
      }
      // Read again rather than worked out: some may be left.
      const after = await window.groveBench.threadDiskUsage(id).catch(() => 'unread' as const);
      if (after) this.usage = { ...this.usage, [id]: after };
      if (before && before !== 'unread' && after && after !== 'unread') {
        const gone = before.refilled.filter((f) => ![...after.refilled, ...pending].some((left) => sameFolder(f, left)));
        this.freed += gone.reduce((sum, f) => sum + f.bytes, 0);
      }
      if (problems.length > 0) this.problems = { ...this.problems, [id]: problems.join('. ') };
      this.freeing = new Set([...this.freeing].filter((other) => other !== id));
    }
  }

  private measure(id: string): void {
    const generation = this.generation;
    this.queue.add(async () => {
      const found = await window.groveBench.threadDiskUsage(id).catch(() => 'unread' as const);
      if (generation !== this.generation) return;
      if (found) this.usage = { ...this.usage, [id]: found };
      else this.without = new Set([...this.without, id]);
    });
  }
}

export const diskSpaceStore = new DiskSpaceStore();
