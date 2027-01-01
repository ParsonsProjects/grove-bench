/**
 * Submodules in a new worktree. `git worktree add` checks out the project's
 * files but leaves its submodules as empty folders: "the support for
 * submodules is incomplete" (git-worktree, Bugs). A thread would then start
 * on an incomplete copy, with missing imports and failing builds, and an
 * agent might "fix" those by writing the missing code itself. So when the
 * project has a .gitmodules file, and Settings > Git & worktrees asks for it
 * (it is off by default: checkpoints and rewind don't cover the files inside
 * a submodule yet), this checks them out in the worktree, with --recursive
 * for submodules inside submodules.
 *
 * Without `--init`, which would write each submodule's url and `active`
 * into the project's .git/config, shared by the project folder and every
 * worktree. `-c submodule.active=.` marks them all active for this command
 * only, and git takes the url from .gitmodules, relative ones included, when
 * the config has none (git since 2.13; Grove needs 2.23). git hands `-c` on
 * to the nested levels, whose own config is fresh, so they are all checked
 * out too. A project that has `submodule.active` set (git clone
 * --recurse-submodules=<pathspec> does that) gets those pathspecs passed on,
 * so only the submodules it picked are checked out, as `--init` would. A
 * submodule's own clone lives under the worktree's git dir
 * (.git/worktrees/<id>/modules), so worktrees never share one, and setups
 * running at once don't contend for a lock.
 *
 * It fetches each submodule from its URL, so it can take a while and may
 * need the network or a sign-in. Like a dependency install it starts in the
 * agent host, asks nothing and is stopped once it goes quiet
 * (unattended-git.ts), and an abort (the thread deleted during setup) kills
 * the whole tree.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { linkCheck } from './copy-files.js';
import { ignoredEntries, isRefilled } from './disk-usage.js';
import { git, gitExit, worktreeGitDir } from './git.js';
import type { SubmoduleSetup } from '../shared/types.js';
import { pathExists } from './fs-utils.js';
import { runUnattendedGit, unattendedEnv } from './unattended-git.js';

/** Whether the worktree's project lists submodules (a .gitmodules file). */
export async function hasSubmodules(cwd: string): Promise<boolean> {
  try {
    return (await fs.stat(path.join(cwd, '.gitmodules'))).isFile();
  } catch {
    return false;
  }
}

/** The settings in the project's git config that change how it runs. */
export interface SubmoduleConfig {
  /** `submodule.active`'s pathspecs: which submodules the project wants. */
  active: string[];
  /** Whether `core.sshCommand` is set: the user's own ssh, left as it is. */
  sshCommand: boolean;
}

/** Read them, from the worktree. None set (git exits 1) reads as none. */
export async function readSubmoduleConfig(cwd: string): Promise<SubmoduleConfig> {
  let out = '';
  try {
    // --null: "key\nvalue\0", so a value may hold spaces or newlines. Keys
    // come back in lower case.
    out = await git(['config', '--null', '--get-regexp', '^(submodule\\.active|core\\.sshcommand)$'], cwd);
  } catch { /* none set */ }
  const config: SubmoduleConfig = { active: [], sshCommand: false };
  for (const entry of out.split('\0')) {
    const newline = entry.indexOf('\n');
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? '' : entry.slice(newline + 1);
    if (key === 'submodule.active' && value) config.active.push(value);
    else if (key === 'core.sshcommand') config.sshCommand = true;
  }
  return config;
}

/** git's arguments for `mode`: every level ('all') or the top one only,
 *  limited to the project's `submodule.active` pathspecs when it has any. */
export function submoduleArgs(mode: Exclude<SubmoduleSetup, 'off'>, active: string[] = []): string[] {
  return [
    '-c', 'submodule.active=.', 'submodule', 'update', '--progress',
    ...(mode === 'all' ? ['--recursive'] : []),
    ...(active.length > 0 ? ['--', ...active] : []),
  ];
}

/** The environment git runs in: it asks nothing (unattendedEnv). */
export function submoduleEnv(env: NodeJS.ProcessEnv, config: SubmoduleConfig): Record<string, string | undefined> {
  return unattendedEnv(env, config.sshCommand);
}

/** The command, as the user would type it in the Terminal tab. */
export function commandLine(args: string[]): string {
  return ['git', ...args.map((a) => (/^[\w./:=@+-]+$/.test(a) ? a : `"${a}"`))].join(' ');
}

/**
 * Check out the submodules in a new worktree with `args` (submoduleArgs).
 * Rejects as runUnattendedGit does, at once when it goes quiet or is
 * aborted, without waiting for git to end: should the kill fail, the setup
 * goes on all the same.
 */
export function initSubmodules(cwd: string, args: string[], env: Record<string, string | undefined>, signal: AbortSignal): Promise<void> {
  return runUnattendedGit(args, { cwd, env, signal }).finished;
}

/** The submodule clones under `dir`, a git dir's `modules` folder, and the
 *  ones inside those. A submodule's name can have slashes, so a folder that
 *  isn't a clone may hold some. */
async function submoduleClones(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const at = path.join(dir, entry.name);
    if (await pathExists(path.join(at, 'HEAD')) && await pathExists(path.join(at, 'objects'))) {
      found.push(at, ...await submoduleClones(path.join(at, 'modules')));
    } else {
      found.push(...await submoduleClones(at));
    }
  }
  return found;
}

/** The commits a clone checked out before anything else was done in it, by
 *  its HEAD reflog: they came from the remote, though no remote branch may
 *  have them (a tagged release, a shallow submodule, or a commit fetched by
 *  its id).
 *  None when the log's start is gone, as a later checkout may be of a commit
 *  made here. */
function firstCheckouts(log: HeadMove[]): string[] {
  if (!log[0] || !/^0+$/.test(log[0].from)) return [];
  const commits = new Set<string>();
  for (const { to, why } of log) {
    if (!/^(clone|checkout):/.test(why)) break;
    commits.add(to);
  }
  return [...commits];
}

/** The commits a detached HEAD was on when something else was checked out,
 *  as `git submodule update` does: no branch has them. Only those made here,
 *  not ones git had checked out. Ones amended or reset away were given up on
 *  purpose. */
function leftBehind(log: HeadMove[]): string[] {
  const made = new Set(log.filter(({ why }) => !/^(clone|checkout|reset|branch)\b|: Fast-forward$/i.test(why)).map(({ to }) => to));
  const left = log.filter(({ from, why }) => made.has(from) && why.startsWith(`checkout: moving from ${from} to `));
  return [...new Set(left.map(({ from }) => from))];
}

/** One line of a HEAD reflog. */
interface HeadMove { from: string; to: string; why: string }

async function headLog(gitDir: string): Promise<HeadMove[]> {
  const log = await fs.readFile(path.join(gitDir, 'logs', 'HEAD'), 'utf8').catch(missingIsEmpty);
  return log.split('\n').flatMap((l) => {
    const line = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*\t(.*)$/.exec(l);
    return line ? [{ from: line[1], to: line[2], why: line[3] }] : [];
  });
}

/** A file that isn't there reads as empty; one that can't be read throws. */
function missingIsEmpty(e: unknown): string {
  if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
  throw e;
}

/** The repositories inside the checkout at `cwd` whose clone is there too, as
 *  one an agent cloned into it is: their `.git` folders. Git lists one the
 *  branch has as a submodule, and says nothing of its commits; one it
 *  ignores is only found at the top of an ignored folder, as those are never
 *  walked. An untracked one shows as a change. */
async function nestedClones(cwd: string, opts?: { timeout?: number }): Promise<string[]> {
  const inLink = linkCheck(cwd);
  const staged = (await git(['ls-files', '--stage', '-z'], cwd, opts)).split('\0');
  const submodules = staged.filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
  const ignored: string[] = [];
  for (const entry of await ignoredEntries(cwd, opts)) {
    if (entry.endsWith('/') && !(await isRefilled(cwd, entry.slice(0, -1)))) ignored.push(entry.slice(0, -1));
  }
  const found: string[] = [];
  for (const folder of new Set([...submodules, ...ignored])) {
    const at = path.join(cwd, folder, '.git');
    const stat = await fs.lstat(at).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      throw e;
    });
    // A junction's files are elsewhere.
    if (!stat || await inLink(`${folder}/.git`)) continue;
    // A file says the clone is elsewhere: a submodule's, counted as one of
    // the worktree's, or a worktree's.
    if (stat.isDirectory()) found.push(at, ...await submoduleClones(path.join(at, 'modules')));
    if (stat.isDirectory() || submodules.includes(folder)) found.push(...await nestedClones(path.join(cwd, folder), opts));
  }
  return found;
}

/**
 * How many commits a worktree's submodules, and other repositories inside
 * it, have that no branch of their remotes does, and how many stashes. Each
 * submodule's clone is in the worktree's git dir, so they go when the
 * worktree does, and the branch it leaves can point at a submodule commit
 * nobody has. The clones are looked for there rather than through
 * .gitmodules, so one the branch no longer lists counts too. Tags
 * don't count as pushed: git doesn't say which the remote has, and one made
 * here goes with the clone. Throws when they can't be counted.
 */
export async function submoduleCommits(cwd: string, opts?: { timeout?: number }): Promise<number> {
  let total = 0;
  const clones = [...await submoduleClones(path.join(await worktreeGitDir(cwd), 'modules')), ...await nestedClones(cwd, opts)];
  for (const dir of clones) {
    // The clone's config names its folder in the worktree, which git would
    // fail to enter once that is gone.
    const at = ['--git-dir', dir, '--work-tree', dir];
    const exits = async (...args: string[]) => (await gitExit([...at, ...args], dir, opts)).exitCode;
    const there = async (commits: string[]) => {
      const found: string[] = [];
      for (const commit of commits) {
        if (await exits('cat-file', '-e', `${commit}^{commit}`) === 0) found.push(commit);
      }
      return found;
    };
    // Each stash is a line of its ref's log: the ref itself is the newest.
    total += (await fs.readFile(path.join(dir, 'logs', 'refs', 'stash'), 'utf8').catch(missingIsEmpty)).split('\n').filter(Boolean).length;
    const log = await headLog(dir);
    const left = await there(leftBehind(log));
    const count = async (...held: string[]) => {
      // No HEAD in a clone of an empty repository.
      const head = await exits('rev-parse', '--verify', '--quiet', 'HEAD') === 1 ? [] : ['HEAD'];
      return Number((await git([...at, 'rev-list', '--count', ...head, '--branches', ...left, '--not', '--remotes', ...held], dir, opts)).trim());
    };
    const own = await count();
    if (own === 0) continue;
    const held = await there(firstCheckouts(log));
    total += held.length > 0 ? await count(...held) : own;
  }
  return total;
}
