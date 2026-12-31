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
async function firstCheckouts(gitDir: string): Promise<string[]> {
  const log = await fs.readFile(path.join(gitDir, 'logs', 'HEAD'), 'utf8').catch(() => '');
  const lines = log.split('\n').filter(Boolean).map((l) => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*\t(.*)$/.exec(l));
  if (!lines[0] || !/^0+$/.test(lines[0][1])) return [];
  const commits = new Set<string>();
  for (const line of lines) {
    if (!line || !/^(clone|checkout):/.test(line[3])) break;
    commits.add(line[2]);
  }
  return [...commits];
}

/**
 * How many commits a worktree's submodules have that no branch of their
 * remotes does. Each submodule's clone is in the worktree's git dir, so
 * they go when the worktree does, and the branch it leaves can point at a
 * submodule commit nobody has. The clones are looked for there rather than
 * through .gitmodules, so one the branch no longer lists counts too. Tags
 * don't count as pushed: git doesn't say which the remote has, and one made
 * here goes with the clone. Throws when they can't be counted.
 */
export async function submoduleCommits(cwd: string, opts?: { timeout?: number }): Promise<number> {
  let total = 0;
  for (const dir of await submoduleClones(path.join(await worktreeGitDir(cwd), 'modules'))) {
    // The clone's config names its folder in the worktree, which git would
    // fail to enter once that is gone.
    const at = ['--git-dir', dir, '--work-tree', dir];
    const exits = async (...args: string[]) => (await gitExit([...at, ...args], dir, opts)).exitCode;
    const count = async (...held: string[]) => {
      // No HEAD in a clone of an empty repository.
      const head = await exits('rev-parse', '--verify', '--quiet', 'HEAD') === 1 ? [] : ['HEAD'];
      return Number((await git([...at, 'rev-list', '--count', ...head, '--branches', '--not', '--remotes', ...held], dir, opts)).trim());
    };
    const own = await count();
    if (own === 0) continue;
    const held: string[] = [];
    for (const commit of await firstCheckouts(dir)) {
      if (await exits('cat-file', '-e', `${commit}^{commit}`) === 0) held.push(commit);
    }
    total += held.length > 0 ? await count(...held) : own;
  }
  return total;
}
