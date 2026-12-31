/**
 * Projects that aren't on this computer yet: one cloned from its address, or
 * an empty one. Each gets a folder made here, so a clone that fails or is
 * stopped can be cleaned up without touching anything the user had: a folder
 * that exists already is refused, even an empty one.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { getGitIdentity, git, gitExit } from './git.js';
import { inspectProjectFolder } from './project-path.js';
import { pathExists } from './fs-utils.js';
import { removeTree } from './remove-tree.js';
import { readSubmoduleConfig } from './worktree-submodules.js';
import { runUnattendedGit, unattendedEnv, UnattendedGitError } from './unattended-git.js';
import { logger } from './logger.js';
import { cloneAddress, cloneProgress, folderNameProblem, type CloneProgress } from '../shared/new-project.js';
import type { ClonedProject, CloneProjectOpts, NewProjectOpts, PickedProject } from '../shared/types.js';

/** Longest a clone that failed or was stopped waits for git to end before
 *  its folder is looked at or deleted. */
const GIT_END_WAIT_MS = 10_000;

/** The one clone running. */
let running: { stop: AbortController; done: Promise<unknown> } | null = null;

export const cloneRunning = (): boolean => running !== null;

/** Stop the clone, and wait until its folder is gone. */
export async function stopClone(): Promise<void> {
  if (!running) return;
  running.stop.abort();
  await running.done;
}

/** Clone a repository into a new folder. Null when it was stopped. */
export async function cloneProject(opts: CloneProjectOpts, onProgress: (progress: CloneProgress) => void): Promise<ClonedProject | null> {
  if (running) throw new Error('Another project is being cloned. Wait for it to finish, or stop it.');
  const address = cloneAddress(opts.address);
  if (!address) throw new Error("That isn't an address git can clone.");
  const stop = new AbortController();
  const clone = runClone(address.url, opts, stop.signal, onProgress);
  running = { stop, done: clone.catch(() => {}) };
  try {
    return await clone;
  } finally {
    running = null;
  }
}

async function runClone(url: string, { parent, name }: NewProjectOpts, signal: AbortSignal, onProgress: (progress: CloneProgress) => void): Promise<ClonedProject | null> {
  const folder = await makeFolder(parent, name);
  let ended: Promise<void> = Promise.resolve();
  try {
    const env = unattendedEnv(process.env, (await readSubmoduleConfig(parent)).sshCommand);
    let partial = '';
    let last = '';
    const { finished, closed } = runUnattendedGit(['clone', '--progress', '--', url, folder], {
      cwd: parent, env, signal,
      onOutput: (chunk) => {
        // Up to its last line end: the rest may be half a line.
        const text = partial + chunk;
        const end = Math.max(text.lastIndexOf('\r'), text.lastIndexOf('\n')) + 1;
        partial = text.slice(end);
        const progress = cloneProgress(text.slice(0, end));
        if (!progress || progress.text === last) return;
        last = progress.text;
        onProgress(progress);
      },
    });
    ended = closed;
    await finished;
  } catch (e) {
    // git may still be writing in the folder.
    await atMost(GIT_END_WAIT_MS, ended);
    if (signal.aborted) {
      await removeFolder(folder);
      return null;
    }
    // Downloaded, but some files couldn't be written: a name Windows doesn't
    // allow, or a path too long for it. git keeps the clone then, and so
    // does this.
    if (e instanceof UnattendedGitError && await hasCommits(folder)) {
      return { ...await inspectProjectFolder(folder), warning: `Cloned, but git couldn't write all of its files:\n${e.message}` };
    }
    await removeFolder(folder);
    throw e instanceof UnattendedGitError ? new Error(withHint(e.message)) : e;
  }
  return inspectProjectFolder(folder);
}

/** Make an empty project: a folder with git set up and a first commit, which
 *  a thread needs to branch from. */
export async function createProject({ parent, name }: NewProjectOpts): Promise<PickedProject> {
  const folder = await makeFolder(parent, name);
  try {
    if (await getGitIdentity(folder) === null) throw new Error('Git needs your name and email to make the first commit.');
    await git(['init', '--quiet'], folder);
    // Without the user's own choice, main: git's own default is still
    // master. `init -b` needs git 2.28.
    if ((await gitExit(['config', 'init.defaultBranch'], folder)).exitCode !== 0) {
      await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], folder);
    }
    // Unsigned: signing can ask for a passphrase, with nowhere to type it.
    await git(['commit', '--quiet', '--allow-empty', '--no-verify', '--no-gpg-sign', '-m', 'Initial commit'], folder);
  } catch (e) {
    await removeFolder(folder);
    throw e;
  }
  return inspectProjectFolder(folder);
}

/** Make the project's folder, which must not exist yet. */
async function makeFolder(parent: string, name: string): Promise<string> {
  const problem = folderNameProblem(name);
  if (problem) throw new Error(problem);
  if (!path.isAbsolute(parent)) throw new Error('Pick the folder it goes in.');
  const folder = path.join(parent, name);
  try {
    await fs.mkdir(folder);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === 'EEXIST') throw new Error(`${folder} already exists. Give it another name, or add that folder as it is.`, { cause: e });
    if (code === 'ENOENT') throw new Error(`The folder ${parent} wasn't found.`, { cause: e });
    if (code === 'EPERM' || code === 'EACCES') throw new Error(`Windows doesn't let Grove Bench make a folder in ${parent}.`, { cause: e });
    throw e;
  }
  return folder;
}

/** Wait for `work`, but no longer than `ms`. */
async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

/** Delete a folder made here. */
async function removeFolder(folder: string): Promise<void> {
  await removeTree(folder).catch((e: unknown) => logger.warn(`Couldn't delete ${folder}, left by a project that wasn't added:`, e));
}

/** Whether the clone in `folder` has its commits. Its own .git first: git
 *  would look in the folders above it. */
async function hasCommits(folder: string): Promise<boolean> {
  return await pathExists(path.join(folder, '.git'))
    && (await gitExit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], folder)).exitCode === 0;
}

/** git's error, with what to do about it where git can't say: it would have
 *  asked in a terminal. */
function withHint(message: string): string {
  if (/terminal prompts disabled|Authentication failed/i.test(message)) {
    return `${message}\nGit isn't signed in there. Sign in from a terminal first (for GitHub, gh auth login), then try again.`;
  }
  if (/Host key verification failed/i.test(message)) {
    return `${message}\nThis computer hasn't connected to that server before. Connect to it once with ssh in a terminal, then try again.`;
  }
  return message;
}
