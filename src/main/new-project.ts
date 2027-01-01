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
import { createRemoveTree } from './remove-tree.js';
import { hasSubmodules, readSubmoduleConfig } from './worktree-submodules.js';
import { runUnattendedGit, unattendedEnv, UnattendedGitError } from './unattended-git.js';
import { logger } from './logger.js';
import { cloneAddress, cloneProgress, folderNameProblem, NO_GIT_IDENTITY, type CloneProgress } from '../shared/new-project.js';
import { errorMessage } from '../shared/error-message.js';
import type { ClonedProject, CloneProjectOpts, NewProjectOpts, PickedProject } from '../shared/types.js';

/** Longest a clone that failed or was stopped waits for git to end before
 *  its folder is looked at or deleted. */
const GIT_END_WAIT_MS = 10_000;

/** A delete thread of its own: quitting waits for a stopped clone's folder to
 *  go, which mustn't queue behind a removed thread's node_modules. */
const removeTree = createRemoveTree();

/** The one clone running. */
let running: { stop: AbortController; done: Promise<unknown> } | null = null;

export const cloneRunning = (): boolean => running !== null;

/** Stop the clone, and wait until its folder is gone. */
export async function stopClone(): Promise<void> {
  if (!running) return;
  running.stop.abort();
  await running.done;
}

/** Clone a repository into a new folder. Null when it was stopped and its
 *  folder is gone. */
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
    const env = unattendedEnv(process.env, await hasOwnSsh(folder, url));
    let partial = '';
    let last = '';
    const { finished, closed } = runUnattendedGit(['clone', '--progress', '--', url, folder], {
      cwd: parent, env, signal,
      // Git LFS says nothing while it downloads a file, however big. The
      // user sees how far the clone is and can stop it.
      mayGoQuiet: true,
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
      const left = await removeFolder(folder);
      if (left) throw new Error(`The clone was stopped. ${left}`, { cause: e });
      return null;
    }
    // Downloaded, but some files couldn't be written: a name Windows doesn't
    // allow, or a path too long for it. git keeps the clone then, and so
    // does this. A git that was killed (no exit code) left it half done.
    if (e instanceof UnattendedGitError && e.exitCode !== undefined && await hasCommits(folder)) {
      return { ...await inspectClone(folder), warning: `Cloned, but git couldn't write all of its files:\n${e.message}` };
    }
    const left = await removeFolder(folder);
    if (!left && !(e instanceof UnattendedGitError)) throw e;
    const why = e instanceof UnattendedGitError ? withHint(e.message) : errorMessage(e);
    throw new Error(left ? `${why}\n${left}` : why, { cause: e });
  }
  const cloned = await inspectClone(folder);
  const warning = await hasCommits(folder) ? await emptySubmodules(folder) : await startEmptyClone(folder);
  return warning ? { ...cloned, warning } : cloned;
}

/** What was cloned, as a project. git can refuse the folder it has just
 *  written, such as on a drive with no owners ("dubious ownership"). The
 *  download is kept, as its message says how to allow it. */
async function inspectClone(folder: string): Promise<PickedProject> {
  try {
    return await inspectProjectFolder(folder);
  } catch (e) {
    throw new Error(`Cloned to ${folder}, but it couldn't be added. ${errorMessage(e)}\nThe folder was kept: once that's sorted out, add it as a folder on this computer.`, { cause: e });
  }
}

/** Whether the user runs their own ssh for a repository in `folder`. Their
 *  settings can depend on where it is or its address (includeIf), and git
 *  only reads those inside a repository, so it is one for a moment. Where git
 *  won't take it for one (a drive with no owners), their settings for every
 *  repository are read: the clone itself works there. */
async function hasOwnSsh(folder: string, url: string): Promise<boolean> {
  await git(['init', '--quiet'], folder);
  await git(['config', 'remote.origin.url', url], folder).catch((e: unknown) => {
    logger.warn(`Git won't use ${folder} as a repository yet:`, e);
  });
  const { sshCommand } = await readSubmoduleConfig(folder);
  await fs.rm(path.join(folder, '.git'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return sshCommand;
}

/** What to tell the user when git left the clone's submodules as empty
 *  folders: it only fetches them when asked, and they can be large or need a
 *  sign-in of their own. */
async function emptySubmodules(folder: string): Promise<string | null> {
  if (!(await hasSubmodules(folder))) return null;
  // A line that starts with a dash is one that isn't checked out.
  const status = await git(['submodule', 'status'], folder).catch(() => '-');
  if (!/^-/m.test(status)) return null;
  return `This project has submodules, and their folders are still empty. To download them, run this in ${folder}:\ngit submodule update --init --recursive`;
}

/** A clone with nothing checked out: a repository that is still empty gets
 *  the first commit a thread needs. Returns what to tell the user. */
async function startEmptyClone(folder: string): Promise<string> {
  if ((await git(['for-each-ref', '--count=1'], folder)).trim()) {
    return "The server didn't say which branch is the default, so no files were checked out. Set the base branch in Settings > Projects before you start a thread.";
  }
  try {
    await firstCommit(folder);
    return 'The repository was empty, so it now has a first commit for threads to branch from. It is only on this computer until you push it.';
  } catch (e) {
    return `The repository is empty, and a thread needs a commit to branch from. Making one failed: ${errorMessage(e)}`;
  }
}

/** Make an empty project: a folder with git set up and a first commit, which
 *  a thread needs to branch from. */
export async function createProject({ parent, name }: NewProjectOpts): Promise<PickedProject> {
  const folder = await makeFolder(parent, name);
  try {
    await git(['init', '--quiet'], folder);
    // Without the user's own choice, main: git's own default is still
    // master. `init -b` needs git 2.28.
    if ((await gitExit(['config', 'init.defaultBranch'], folder)).exitCode !== 0) {
      await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], folder);
    }
    await firstCommit(folder);
    return await inspectProjectFolder(folder);
  } catch (e) {
    const left = await removeFolder(folder);
    throw left ? new Error(`${errorMessage(e)}\n${left}`, { cause: e }) : e;
  }
}

/** An empty first commit. The name and email are looked up in the repository,
 *  as the user's settings can depend on where it is. Unsigned, and without
 *  the user's hooks (--no-verify leaves some on): either can ask something,
 *  with nowhere to answer. */
async function firstCommit(folder: string): Promise<void> {
  if (await getGitIdentity(folder) === null) throw new Error(NO_GIT_IDENTITY);
  await git(['-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'Initial commit'], folder);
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

/** Delete a folder made here. Returns what to tell the user when it stays. */
async function removeFolder(folder: string): Promise<string | null> {
  try {
    await removeTree(folder);
    return null;
  } catch (e) {
    logger.warn(`Couldn't delete ${folder}, left by a project that wasn't added:`, e);
    return `Its folder couldn't be deleted, so delete it yourself: ${folder}`;
  }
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
  // A key that works in a terminal can have a passphrase, which ssh asks for
  // there.
  if (/Permission denied \([^)]*publickey/i.test(message)) {
    return `${message}\nIf your SSH key has a passphrase, Git can't ask for it here. Add the key to ssh-agent first (ssh-add in a terminal), or clone the https address instead.`;
  }
  return message;
}
