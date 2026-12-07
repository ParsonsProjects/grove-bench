import type { GitStatusEntry } from '../../shared/types.js';

/** A path as it compares: forward slashes, no case (Windows paths). */
function normal(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

/**
 * The Changes tab's entry for a file, given relative to the project as
 * main's locateChangedFile gives an edit's path. Of the same file staged and
 * not, the unstaged one, which is the newer.
 */
export function findChangedFile(entries: readonly GitStatusEntry[], path: string): GitStatusEntry | null {
  const wanted = normal(path);
  let best: GitStatusEntry | null = null;
  for (const entry of entries) {
    if (normal(entry.filePath) !== wanted) continue;
    if (!best || (best.staged && !entry.staged)) best = entry;
  }
  return best;
}
