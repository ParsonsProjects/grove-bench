import type { DiffScope, GitStatusResult } from '../../shared/types.js';
import { samePath } from './changed-file.js';

/** The two tabs of Changes: Committed (`branch`) and Uncommitted (`working`). */

/** The tab Changes opens on until the user picks one: the one with something
 *  in it. With both, Committed when the branch has an open pull request,
 *  which is what it shows. A merge or rebase part way is finished in
 *  Uncommitted. */
export function openingScope(status: GitStatusResult, hasOpenPr: boolean): DiffScope {
  if (status.operation || !status.committed) return 'working';
  return !status.uncommitted || hasOpenPr ? 'branch' : 'working';
}

/** How many files a tab lists, or undefined when that isn't known. */
export function filesIn(status: GitStatusResult, scope: DiffScope): number | undefined {
  return scope === 'branch' ? status.committed : status.uncommitted;
}

/** The tab that lists a file, or null when neither does. In both, `first`:
 *  Uncommitted for an edit, whose newest changes are there, and Committed
 *  for a comment on a pull request. */
export function scopeWith(status: GitStatusResult, path: string, first: DiffScope): DiffScope | null {
  const file = status.changed?.find((f) => samePath(f.filePath, path));
  // Renamed since it was committed: Committed has it under this name.
  const committed = file?.committed ?? status.changed?.some((f) => f.committed && f.uncommitted && f.origPath && samePath(f.origPath, path));
  if (committed && (first === 'branch' || !file?.uncommitted)) return 'branch';
  return file?.uncommitted ? 'working' : null;
}

/** Under an empty tab: that the other one isn't. */
export function otherTabHint(status: GitStatusResult, shown: DiffScope): string | undefined {
  const files = filesIn(status, shown === 'branch' ? 'working' : 'branch');
  if (!files) return undefined;
  return `${files} file${files === 1 ? ' is' : 's are'} in ${shown === 'branch' ? 'Uncommitted' : 'Committed'}`;
}
