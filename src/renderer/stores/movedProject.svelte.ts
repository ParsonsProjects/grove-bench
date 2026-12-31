import type { LeftBehind } from '../../shared/types.js';

/** Asks whether a project just added should get the memory and follow-ups it
 *  had under its old path (main's moved-project.ts). */
class MovedProjectStore {
  /** Shown by MovedProjectDialog while set. */
  ask = $state<(LeftBehind & { repoPath: string }) | null>(null);

  async check(repoPath: string): Promise<void> {
    const found = await window.groveBench.leftBehind(repoPath);
    this.ask = found && { ...found, repoPath };
  }
}

export const movedProjectStore = new MovedProjectStore();
