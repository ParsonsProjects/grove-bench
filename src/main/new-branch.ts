/**
 * Whether a new thread's branch can be made, checked before its row shows,
 * so the draft gets the reason rather than a thread that never starts.
 */
import { branchExists, git, gitToOrigin, isRefArg, localBranchExists, remoteTrackingRef, validateBranchName } from './git.js';
import { isTempBranch } from '../shared/temp-branch.js';
import { gitOutput, worktreeManager } from './worktree-manager.js';

/** How long origin has to say whether it still has a branch. */
const ASK_ORIGIN_MS = 10_000;

const isCommit = (repoPath: string, name: string): Promise<boolean> =>
  git(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], repoPath).then(() => true, () => false);

/** A local branch git can't keep beside `branch`, as one's name would be a
 *  folder of the other's (feat and feat/login). */
async function clashing(repoPath: string, branch: string): Promise<string | null> {
  const parts = branch.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (await localBranchExists(repoPath, parent)) return parent;
  }
  const below = await git(['for-each-ref', '--count=1', '--format=%(refname)', `refs/heads/${branch}/`], repoPath).catch(() => '');
  return below?.trim().replace(/^refs\/heads\//, '') || null;
}

/** Whether origin has `branch`: as last fetched, unless it says it has gone. */
async function onOrigin(repoPath: string, branch: string): Promise<boolean> {
  if (await remoteTrackingRef(repoPath, branch) !== `origin/${branch}`) return false;
  // 2: origin answered, and has none.
  return gitToOrigin(['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`], repoPath, { timeout: ASK_ORIGIN_MS })
    .then(() => true, (e: { exitCode?: number } | null) => e?.exitCode !== 2);
}

/** Whether a project a thread also works in has `branch` to continue, here or
 *  on origin. Origin is asked, as someone may have pushed it, or deleted it,
 *  since the last fetch. When it doesn't answer, this goes by what was last
 *  fetched, and `notice` says so, unless making the worktree will. */
export async function findBranch(repoPath: string, branch: string): Promise<{ exists: boolean; notice?: string }> {
  if (await localBranchExists(repoPath, branch)) return { exists: true };
  const tracked = await remoteTrackingRef(repoPath, branch);
  // A placeholder is this thread's alone, so origin can't have it.
  if (isTempBranch(branch) || (tracked && tracked !== `origin/${branch}`)) return { exists: tracked !== null };
  const remotes = await git(['remote'], repoPath).catch(() => '');
  if (!remotes.split(/\r?\n/).includes('origin')) return { exists: tracked !== null };
  try {
    await gitToOrigin(['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`], repoPath, { timeout: ASK_ORIGIN_MS });
  } catch (e) {
    // 2: origin answered, and has none.
    if ((e as { exitCode?: number } | null)?.exitCode === 2) return { exists: false };
    if (tracked) return { exists: true };
    return { exists: false, notice: `Couldn't ask origin whether it has a branch ${branch}, so this starts a new one. Git said: ${gitOutput(e) || 'nothing'}` };
  }
  if (tracked) return { exists: true };
  const failed = await worktreeManager.fetchBranch(repoPath, branch);
  if (await remoteTrackingRef(repoPath, branch)) return { exists: true };
  return { exists: false, notice: `origin has a branch ${branch}, but it couldn't be fetched, so this starts a new one without its commits.${failed ? ` Git said: ${failed}` : ''}` };
}

/** Throws, in words for the user, when `branch` can't be made in `repoPath`
 *  from `base` (a branch, tag or commit; HEAD without one). */
export async function checkNewBranch(repoPath: string, branch: string, base: string | undefined): Promise<void> {
  const exists = await branchExists(repoPath, branch);
  if (!(await validateBranchName(branch))) throw new Error(`Invalid branch name: "${branch}"`);
  if (exists) throw new Error(`Branch "${branch}" already exists`);
  const clash = await clashing(repoPath, branch);
  if (clash) throw new Error(`Git can't have a branch "${branch}" beside "${clash}", which this project has. Pick another name.`);
  if (await onOrigin(repoPath, branch)) {
    throw new Error(`origin already has a branch "${branch}". Open it with Branch or PR, or pick another name.`);
  }

  const start = base?.trim() || 'HEAD';
  switch (await startOf(repoPath, start)) {
    case 'empty': throw new Error("This project has no commits yet, so there is nothing for a branch to start from. Commit something first, or pick Project folder to work there.");
    case 'missing': throw new Error(`There is no branch, tag or commit "${start}" in this project to start from. Pick another base branch.`);
  }
}

/** Throws, as checkNewBranch does, when a project called `name` that a thread
 *  also works in can't have `branch`. `exists`: it continues its own or
 *  origin's (findBranch), rather than making one from `base`. */
export async function checkLinkedBranch(repoPath: string, name: string, branch: string, { exists, base }: { exists: boolean; base?: string }): Promise<void> {
  if (exists && await localBranchExists(repoPath, branch)) return;
  const clash = await clashing(repoPath, branch);
  if (clash) throw new Error(`Git can't have a branch "${branch}" beside "${clash}", which ${name} has. Pick another branch name, or leave ${name} out.`);
  if (exists) return;
  if (await git(['show-ref', '--verify', '--quiet', `refs/tags/${branch}`], repoPath).then(() => true, () => false)) {
    throw new Error(`${name} has a tag "${branch}", which git would mix up with a branch of that name. Pick another branch name, or leave ${name} out.`);
  }
  const start = base?.trim() || 'HEAD';
  switch (await startOf(repoPath, start)) {
    case 'empty': throw new Error(`${name} has no commits yet, so there is nothing for a branch to start from. Commit something there first, or leave ${name} out.`);
    case 'missing': throw new Error(`There is no branch, tag or commit "${start}" in ${name} to start from. Pick another base branch for it in Settings > Projects.`);
  }
}

/** Whether a branch can start from `start`: a branch, tag or commit here, or
 *  a branch on origin. */
async function startOf(repoPath: string, start: string): Promise<'there' | 'empty' | 'missing'> {
  if (isRefArg(start) && (await isCommit(repoPath, start) || await remoteTrackingRef(repoPath, start))) return 'there';
  if (!(await git(['rev-list', '-n', '1', '--all'], repoPath).catch(() => 'unknown'))?.trim()) return 'empty';
  // Pushed since the last fetch, perhaps.
  if (isRefArg(start) && !(await worktreeManager.fetchBranch(repoPath, start)) && await remoteTrackingRef(repoPath, start)) return 'there';
  return 'missing';
}
