/**
 * Puts a project that is only on this computer on GitHub: makes the
 * repository, adds it as origin and pushes the base branch. That branch goes
 * first, as GitHub takes the first one pushed as the default, and a pull
 * request needs it there to go into. A thread's own branch is pushed
 * afterwards, as any other is.
 */
import { git, gitExit, gitToOrigin, knownDefaultBranch, localBranchExists, localRef, push, unpublished } from './git.js';
import { ghCreateRepo, ghEmptyRepo, ghGitProtocol, ghRepoOwners, RepoMaybeMade, RepoNameTaken } from './gh.js';
import * as settings from './settings.js';
import { chosenBaseBranch } from '../shared/project-settings.js';
import { MAX_DESCRIPTION, repoNameProblem, type PublishChoices, type PublishOpts } from '../shared/publish.js';
import { errorMessage } from '../shared/error-message.js';

const NOT_PUBLISHED = "This project isn't on GitHub yet. Publish it from the Branch tab first.";

/** An account's or organization's name. Ones a company manages have a _. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Long enough to sign in, in the window git's credential manager opens. */
const ASK_ORIGIN_MS = 5 * 60_000;

/** The branch to push first: the project's base branch, else its default one.
 *  Never just the one checked out, which can be a thread's: GitHub would make
 *  that the default. */
async function baseToPush(repoPath: string): Promise<string> {
  for (const branch of [chosenBaseBranch(settings.getSettings(), repoPath), await knownDefaultBranch(repoPath)]) {
    if (branch && await localBranchExists(repoPath, branch)) return branch;
  }
  const all = (await git(['for-each-ref', '--count=2', '--format=%(refname)', 'refs/heads'], repoPath)).split('\n').filter(Boolean);
  if (all.length === 1) return all[0].trim().replace('refs/heads/', '');
  throw new Error(all.length === 0
    ? 'This project has no commits yet, so there is nothing to publish. Commit something first.'
    : "Grove Bench can't tell which branch is this project's base. Set its base branch in Settings > Projects, then try again.");
}

export async function publishChoices(repoPath: string): Promise<PublishChoices> {
  const [base, accounts] = await Promise.all([baseToPush(repoPath), ghRepoOwners()]);
  return { base, accounts };
}

/** Projects being published, so two threads of one can't make two. */
const publishing = new Set<string>();
/** The repository that was, or may have been, made for a project that isn't
 *  attached to it yet: asked for again, it is used rather than refused. */
const unattached = new Map<string, string>();

/** Make the project a repository and add it as origin. Its base branch is
 *  pushed after (pushBase), as that can take long or wait for a sign-in. */
export async function publishProject(repoPath: string, opts: PublishOpts): Promise<void> {
  const name = opts.name.trim();
  const description = (opts.description ?? '').replace(/\s+/g, ' ').trim();
  const problem = repoNameProblem(name);
  if (problem) throw new Error(problem);
  if (!OWNER.test(opts.owner)) throw new Error('Pick an account for the repository.');
  if (description.length > MAX_DESCRIPTION) throw new Error(`GitHub takes a description of at most ${MAX_DESCRIPTION} characters.`);
  if (publishing.has(repoPath)) throw new Error('This project is already being published.');
  publishing.add(repoPath);
  try {
    // Before anything is made: there has to be something to push to it.
    await baseToPush(repoPath);
    if (await unpublished(repoPath) !== 'no-remote') throw new Error('This project already has a remote.');
    const full = `${opts.owner}/${name}`;
    const url = await makeRepo(repoPath, full, { owner: opts.owner, name, private: opts.private, description });
    unattached.set(repoPath, full);
    try {
      await git(['remote', 'add', 'origin', await originUrl(url)], repoPath);
    } catch (e) {
      throw new Error(`${full} was made, but it couldn't be added as this project's origin. Try again with the same name to use it.\n${errorMessage(e)}`, { cause: e });
    }
    unattached.delete(repoPath);
  } finally {
    publishing.delete(repoPath);
  }
}

async function makeRepo(repoPath: string, full: string, repo: Parameters<typeof ghCreateRepo>[0]): Promise<string> {
  try {
    return await ghCreateRepo(repo);
  } catch (e) {
    if (e instanceof RepoMaybeMade) unattached.set(repoPath, full);
    if (!(e instanceof RepoNameTaken) || unattached.get(repoPath) !== full) throw e;
    const made = await ghEmptyRepo(full, repo.private);
    if (made) return made;
    throw new Error(`${full} is there already, but it has commits or isn't ${repo.private ? 'private' : 'public'}. Pick another name.`, { cause: e });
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
 * fetched from. One added by hand can turn out to have branches: they are
 * fetched, and the base is pushed only when it isn't there by any name.
 */
export async function pushBase(repoPath: string, signal?: AbortSignal): Promise<void> {
  const ask = { timeout: ASK_ORIGIN_MS, signal };
  const pushFirst = async (base: string) => {
    await push(repoPath, base, signal);
    await git(['remote', 'set-head', 'origin', base], repoPath).catch(() => {});
  };
  if (!(await gitToOrigin(['ls-remote', '--heads', 'origin'], repoPath, ask)).trim()) return pushFirst(await baseToPush(repoPath));

  // Before the fetch, which can change what the default is. Not known: what
  // origin has is the default.
  const base = await baseToPush(repoPath).catch(() => null);
  await gitToOrigin(['fetch', 'origin'], repoPath, ask);
  // Which is its default. Without it, main or master is guessed.
  await gitToOrigin(['remote', 'set-head', 'origin', '--auto'], repoPath, ask).catch(() => signal?.throwIfAborted());
  if (!base) return;
  const theirs = `refs/remotes/origin/${base}`;
  // The same history can be there under another name, such as master for main.
  if (await related(repoPath, base, theirs) || await related(repoPath, base, 'refs/remotes/origin/HEAD')) return;
  if ((await gitExit(['rev-parse', '--verify', '--quiet', theirs], repoPath)).exitCode !== 0) return pushFirst(base);
  throw new Error(`origin already has a ${base} branch that shares no commits with this project's, so ${base} wasn't pushed. To keep both, run this in the project's folder on ${base}, then push it:\ngit merge origin/${base} --allow-unrelated-histories`);
}

/** The branch and that commit share history. False too when it isn't there. */
const related = async (repoPath: string, branch: string, commit: string) =>
  (await gitExit(['merge-base', localRef(branch), commit], repoPath)).exitCode === 0;

/** Why nothing can be pushed from a project whose remotes have other names
 *  than origin, the only one Grove Bench pushes to. Null when it has one. */
async function noOrigin(repoPath: string): Promise<string | null> {
  const remotes = (await git(['remote'], repoPath)).split('\n').map((r) => r.trim()).filter(Boolean);
  if (remotes.includes('origin')) return null;
  const say = (has: string, todo: string, command: string) =>
    `Grove Bench pushes to the remote called origin, and this project has ${has}. ${todo}, run this in the project's folder, then push again:\n${command}`;
  return remotes.length === 0
    ? say('no remote', 'To add one', 'git remote add origin <address>')
    : say(remotes.length === 1 ? `only ${remotes[0]}` : `only ${remotes.slice(0, -1).join(', ')} and ${remotes.at(-1)}`, `To push to ${remotes[0]}`, `git remote rename ${remotes[0]} origin`);
}

/** Before a thread's branch is pushed: an origin with nothing on it gets the
 *  base branch first. Throws when there is nowhere to push. */
export async function readyToPush(repoPath: string, signal?: AbortSignal): Promise<void> {
  const state = await unpublished(repoPath);
  if (state === 'no-remote') throw new Error(NOT_PUBLISHED);
  if (state === 'empty') return pushBase(repoPath, signal);
  const problem = await noOrigin(repoPath);
  if (problem) throw new Error(problem);
}
