import { store } from './sessions.svelte.js';

/**
 * The project picked in the tiles over the thread list: the list, the board
 * and a new thread keep to it. Null for all of them. For this run only, like
 * the status chips. Opening a thread from another project picks All again
 * (Sidebar), so what you have open is always in the list.
 */
class PickedProjectStore {
  private picked = $state<string | null>(null);

  /** The one picked, unless it has been removed or is the only one left. */
  get path(): string | null {
    return this.picked && store.repos.length > 1 && store.repos.includes(this.picked) ? this.picked : null;
  }

  pick(repoPath: string | null): void {
    this.picked = repoPath;
  }

  /** Whether a thread works in the project picked: its own, or a linked one. */
  includes(thread: { repoPath: string; linkedRepos?: readonly string[] }): boolean {
    return this.path === null || thread.repoPath === this.path || !!thread.linkedRepos?.includes(this.path);
  }
}

export const pickedProjectStore = new PickedProjectStore();
