import type { OpenPrSummary } from '../../shared/types.js';

/** One project's part of Waiting for my review. */
export interface ReviewRequestGroup {
  repoPath: string;
  /** PRs a thread can be started on, newest first (gh's order). */
  prs: OpenPrSummary[];
  /** PRs from forks, which have no branch in the project to open. */
  forks: number;
}

/**
 * What Waiting for my review lists, per project in the sidebar's order:
 * each project's review requests, less those from forks (counted, as the
 * Branch or PR picker counts them) and those with a thread on their branch
 * already, which the views list as threads. Projects with nothing to show
 * are left out, and so is a project no longer added.
 */
export function reviewRequestGroups(
  byRepo: Record<string, OpenPrSummary[]>,
  repos: string[],
  sessions: ReadonlyArray<{ repoPath: string; branch: string }>,
): ReviewRequestGroup[] {
  const groups: ReviewRequestGroup[] = [];
  for (const repoPath of repos) {
    const listed = byRepo[repoPath];
    if (!listed?.length) continue;
    const used = new Set(sessions.filter((s) => s.repoPath === repoPath).map((s) => s.branch));
    const prs = listed.filter((p) => !p.isCrossRepository && !used.has(p.headRefName));
    const forks = listed.filter((p) => p.isCrossRepository).length;
    if (prs.length > 0 || forks > 0) groups.push({ repoPath, prs, forks });
  }
  return groups;
}
