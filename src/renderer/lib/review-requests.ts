import type { ReviewRequest } from '../../shared/types.js';

/** Why a review request can't start a new thread: git allows a branch in
 *  one worktree at a time. */
export type ReviewHold =
  /** A closed thread is on its branch: open that one instead. */
  | { kind: 'thread'; sessionId: string }
  /** Checked out in the project folder, or in a worktree that isn't a thread
   *  of this project (one made outside Grove Bench, or a linked project's). */
  | { kind: 'checkedOut'; at: string; projectFolder: boolean };

export interface ReviewRequestRow {
  pr: ReviewRequest;
  /** Null when Review can start a thread on it. */
  hold: ReviewHold | null;
}

/** One project's part of Waiting for my review. */
export interface ReviewRequestGroup {
  repoPath: string;
  /** Newest first (gh's order). */
  rows: ReviewRequestRow[];
  /** PRs from forks, which have no branch in the project to open. */
  forks: number;
}

/** The threads reviewRequestGroups needs to know of. */
export interface ReviewThread {
  id: string;
  repoPath: string;
  branch: string;
  /** Open (store.isOpenTab): its PR is polled, so the Pull requests view
   *  lists it. */
  open: boolean;
  /** It works in the project folder, so holds no branch of its own. */
  direct?: boolean;
}

const pathKey = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * What Waiting for my review lists, per project in the sidebar's order.
 * A PR with an open thread on its branch is left out: the views list that
 * thread, the Pull requests view among them. One whose branch a closed
 * thread holds stays, pointing at that thread, as a closed thread's PR
 * isn't polled and may show in no view. PRs from forks are counted, not
 * listed, as in the Branch or PR picker. Projects with nothing to show,
 * and projects no longer added, are left out.
 */
export function reviewRequestGroups(
  byRepo: Record<string, ReviewRequest[]>,
  repos: string[],
  threads: ReadonlyArray<ReviewThread>,
): ReviewRequestGroup[] {
  const groups: ReviewRequestGroup[] = [];
  for (const repoPath of repos) {
    const listed = byRepo[repoPath];
    if (!listed?.length) continue;
    const mine = threads.filter((t) => t.repoPath === repoPath);
    const rows: ReviewRequestRow[] = [];
    for (const pr of listed) {
      if (pr.isCrossRepository) continue;
      const onBranch = mine.filter((t) => t.branch === pr.headRefName);
      if (onBranch.some((t) => t.open)) continue;
      const holder = onBranch.find((t) => !t.direct);
      const hold: ReviewHold | null = holder
        ? { kind: 'thread', sessionId: holder.id }
        : pr.checkedOutAt
          ? { kind: 'checkedOut', at: pr.checkedOutAt, projectFolder: pathKey(pr.checkedOutAt) === pathKey(repoPath) }
          : null;
      rows.push({ pr, hold });
    }
    const forks = listed.filter((p) => p.isCrossRepository).length;
    if (rows.length > 0 || forks > 0) groups.push({ repoPath, rows, forks });
  }
  return groups;
}
