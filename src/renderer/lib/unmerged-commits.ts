import { prStore } from '../stores/pr.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { PrInfo } from '../../shared/types.js';

/** How long GitHub may take to list a thread's PRs before the count is
 *  given without them: a dialog waits on it. */
const PRS_TIMEOUT_MS = 10_000;

export interface UnmergedCommits {
  /** Commits on the branch that are neither on its base nor in a PR merged
   *  into it. */
  count: number;
  /** The merged PR that holds the others, if any. */
  mergedIn: number | null;
  /** The heads of the merged PRs, for main to check the branch against when
   *  it deletes it (destroySession). */
  mergedHeads: string[];
}

/** The branch has no such base: the setting names one the project lacks. */
export class NoBaseBranch extends Error {}

/** The thread's PRs merged into `base`. The ones already known do, since a
 *  merged PR stays merged; else GitHub is asked. None when it can't say. */
async function mergedPrs(sessionId: string, base: string): Promise<PrInfo[]> {
  const into = base.replace(/^origin\//, '');
  const merged = (prs: PrInfo[]) => prs.filter((pr) => pr.state === 'MERGED' && !!pr.headSha && pr.baseRefName === into);
  const known = merged(prStore.getPrs(sessionId));
  if (known.length > 0 || !store.prerequisites?.gh?.available) return known;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<PrInfo[]>((resolve) => { timer = setTimeout(() => resolve([]), PRS_TIMEOUT_MS); });
  const asked = window.groveBench.getPrs(sessionId).then(merged, () => []);
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

/**
 * What deleting a thread's branch could lose. A squash or rebase merge puts
 * the work on the base as new commits, so the branch's own are never "on"
 * it: those a merged PR holds are left out, and only commits made since
 * count. Throws when they can't be listed (NoBaseBranch says why).
 */
export async function unmergedCommits(sessionId: string, base: string, opts: { timeout: number }): Promise<UnmergedCommits> {
  const all = await window.groveBench.getBranchCommits(sessionId, base, opts);
  if (all.error) throw all.missingBase ? new NoBaseBranch(all.error) : new Error(all.error);
  const count = all.commits.length;
  if (count === 0) return { count, mergedIn: null, mergedHeads: [] };
  const prs = await mergedPrs(sessionId, base);
  if (prs.length === 0) return { count, mergedIn: null, mergedHeads: [] };
  const mergedHeads = prs.map((pr) => pr.headSha!);
  const rest = await window.groveBench.getBranchCommits(sessionId, base, { ...opts, merged: mergedHeads });
  if (rest.error || rest.commits.length === count) return { count, mergedIn: null, mergedHeads: [] };
  return { count: rest.commits.length, mergedIn: prs[0].number, mergedHeads };
}
