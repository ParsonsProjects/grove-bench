import type { GitStatusEntry } from '../../shared/types.js';

/** A path as it compares: forward slashes, no case (Windows paths). */
function normal(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

/**
 * The Changes tab's entry for a file a tool call named. The call may give it
 * as a full path in the worktree (`C:\wt\ab12\src\app.ts`) or relative to it
 * (`src/app.ts`); entries are relative to the project. Of several that fit
 * (`app.ts` and `src/app.ts` both end the path), the longest is the file;
 * of the same file staged and not, the unstaged one, which is the newer.
 */
export function findChangedFile(entries: readonly GitStatusEntry[], path: string): GitStatusEntry | null {
  const wanted = normal(path);
  let best: GitStatusEntry | null = null;
  for (const entry of entries) {
    const own = normal(entry.filePath);
    if (wanted !== own && !wanted.endsWith('/' + own)) continue;
    if (!best || entry.filePath.length > best.filePath.length || (entry.filePath.length === best.filePath.length && best.staged && !entry.staged)) {
      best = entry;
    }
  }
  return best;
}
