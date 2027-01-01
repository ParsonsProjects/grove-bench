/**
 * Puts a project that is only on this computer on GitHub: makes the
 * repository, adds it as origin and pushes the base branch. That branch goes
 * first, as GitHub takes the first one pushed as the default, and a pull
 * request needs it there to go into. A thread's own branch is pushed
 * afterwards, as any other is.
 */
import { getDefaultBranch, git, localBranchExists, push, unpublished } from './git.js';
import { ghCreateRepo, ghGitProtocol, ghRepoOwners } from './gh.js';
import * as settings from './settings.js';
import { chosenBaseBranch } from '../shared/project-settings.js';
import { MAX_DESCRIPTION, repoNameProblem, type PublishChoices, type PublishOpts, type PublishResult } from '../shared/publish.js';
import { errorMessage } from '../shared/error-message.js';

const NOT_PUBLISHED = "This project isn't on GitHub yet. Publish it from the Branch tab first.";

/** An account's or organization's name. Ones a company manages have a _. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** The branch to push first, if it is here and has commits: the project's base
 *  branch, else its default one. */
async function baseToPush(repoPath: string): Promise<string | null> {
  const chosen = chosenBaseBranch(settings.getSettings(), repoPath);
  for (const branch of [chosen, await getDefaultBranch(repoPath)]) {
    if (branch && await localBranchExists(repoPath, branch)) return branch;
  }
  return null;
}

async function requireBase(repoPath: string): Promise<string> {
  const base = await baseToPush(repoPath);
  if (!base) throw new Error('This project has no commits yet, so there is nothing to publish. Commit something first.');
  return base;
}

export async function publishChoices(repoPath: string): Promise<PublishChoices> {
  const [base, accounts] = await Promise.all([requireBase(repoPath), ghRepoOwners()]);
  return { base, accounts };
}

/** Projects being published, so two threads of one can't make two. */
const publishing = new Set<string>();

export async function publishProject(repoPath: string, opts: PublishOpts): Promise<PublishResult> {
  const name = opts.name.trim();
  const description = (opts.description ?? '').replace(/\s+/g, ' ').trim();
  const problem = repoNameProblem(name);
  if (problem) throw new Error(problem);
  if (!OWNER.test(opts.owner)) throw new Error('Pick an account for the repository.');
  if (description.length > MAX_DESCRIPTION) throw new Error(`GitHub takes a description of at most ${MAX_DESCRIPTION} characters.`);
  if (publishing.has(repoPath)) throw new Error('This project is already being published.');
  publishing.add(repoPath);
  try {
    // Before anything is made: nothing would be left to do with it.
    await requireBase(repoPath);
    if (await unpublished(repoPath) !== 'no-remote') throw new Error('This project already has a remote.');
    const url = await ghCreateRepo({ owner: opts.owner, name, private: opts.private, description });
    try {
      await git(['remote', 'add', 'origin', await originUrl(url)], repoPath);
    } catch (e) {
      throw new Error(`${url} was made, but it couldn't be added as this project's origin: ${errorMessage(e)}`, { cause: e });
    }
    try {
      await pushBase(repoPath);
    } catch (e) {
      return { url, pushError: errorMessage(e, 'git push failed') };
    }
    return { url };
  } finally {
    publishing.delete(repoPath);
  }
}

/** The address git uses: over ssh when that is how gh is set up. */
async function originUrl(page: string): Promise<string> {
  const { host, pathname } = new URL(page);
  const repo = pathname.replace(/^\/+|\/+$/g, '');
  return await ghGitProtocol(host) === 'ssh' ? `git@${host}:${repo}.git` : `https://${host}/${repo}.git`;
}

/**
 * Push the base branch to an origin nothing here was ever pushed to or
 * fetched from. One that turns out to have branches, as when it was added by
 * hand, is fetched instead: what it has isn't ours to add to.
 */
export async function pushBase(repoPath: string): Promise<void> {
  if ((await git(['ls-remote', '--heads', 'origin'], repoPath)).trim()) {
    await git(['fetch', 'origin'], repoPath);
    // Which is its default. Without it, main or master is guessed.
    await git(['remote', 'set-head', 'origin', '--auto'], repoPath).catch(() => {});
    return;
  }
  const base = await requireBase(repoPath);
  await push(repoPath, base);
  await git(['remote', 'set-head', 'origin', base], repoPath).catch(() => {});
}

/** Before a thread's branch is pushed: an origin with nothing on it gets the
 *  base branch first. Throws when there is nowhere to push. */
export async function readyToPush(repoPath: string): Promise<void> {
  const state = await unpublished(repoPath);
  if (state === 'no-remote') throw new Error(NOT_PUBLISHED);
  if (state === 'empty' && await baseToPush(repoPath)) await pushBase(repoPath);
}
