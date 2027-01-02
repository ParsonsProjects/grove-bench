import type { GitStatusEntry } from './types.js';

/** Whether a row of `git status` is a git repository inside the project that
 *  git tracks nothing of, such as a clone or another worktree: git lists it
 *  as one new file, a folder's name with a slash at its end. */
export function isOwnRepository({ status, filePath }: Pick<GitStatusEntry, 'status' | 'filePath'>): boolean {
  return status === 'untracked' && filePath.endsWith('/');
}

/** Why it can't be staged or discarded. Git would stage only the commit it is
 *  at, which nobody else can get, and deleting it could lose commits that
 *  are nowhere else. */
export function ownRepositoryReason(filePath: string): string {
  return `${filePath.replace(/\/+$/, '')} is a git repository of its own, so Grove Bench leaves it alone. Delete it, or add it as a submodule, yourself.`;
}
