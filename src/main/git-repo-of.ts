/**
 * Which git repository a file outside a thread's folders is in, for asking
 * whether the thread may work there too (session-project-links.ts). Goes by
 * the `.git` files, as asking git would start a process for each edit.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isPathInside } from './agent-utils.js';
import { gitExit } from './git.js';
import { folderKey } from './link-project.js';
import { within } from './within.js';

export interface FoundRepo {
  /** Its folder, spelled as in `known` when it is one of those. */
  repoPath: string;
  /** The checkout the file is in: `repoPath`, or a worktree of it. */
  folder: string;
}

interface Checkout {
  /** The git folder all the repository's worktrees share. */
  common: string;
  main: string;
  submodule: boolean;
}

/** How long the folders have to answer: a drive may be away. */
const LOOK_MS = 2000;

/** `\\server\share`: only looking there signs in to that computer, and the
 *  user hasn't agreed to anything yet. */
const onAnotherComputer = (p: string) => /^[\\/]{2}/.test(p);

/** Where git keeps a submodule's own folder, in its project's. */
const SUBMODULE = /[\\/]\.git[\\/](?:.*[\\/])?modules[\\/]/;

const exists = (p: string) => fs.access(p).then(() => true, () => false);

async function readCheckout(dir: string): Promise<Checkout | null> {
  const dotGit = path.join(dir, '.git');
  const stat = await fs.stat(dotGit).catch(() => null);
  if (!stat) return null;
  if (stat.isDirectory()) return await exists(path.join(dotGit, 'HEAD')) ? { common: dotGit, main: dir, submodule: false } : null;
  const named = /^gitdir:\s*(.+)$/m.exec(await fs.readFile(dotGit, 'utf-8').catch(() => ''))?.[1].trim();
  if (!named) return null;
  const gitDir = path.resolve(dir, named);
  if (onAnotherComputer(gitDir) || !(await exists(path.join(gitDir, 'HEAD')))) return null;
  const shared = await fs.readFile(path.join(gitDir, 'commondir'), 'utf-8').catch(() => null);
  if (shared === null) return { common: gitDir, main: dir, submodule: SUBMODULE.test(gitDir) };
  // A worktree. One of a bare repository stands for it: that has no folder of files.
  const common = path.resolve(gitDir, shared.trim());
  if (onAnotherComputer(common)) return null;
  return { common, main: path.basename(common) === '.git' ? path.dirname(common) : dir, submodule: false };
}

/** Looks under way: a folder that doesn't answer keeps one waiting, not one
 *  for each edit. */
const looking = new Map<string, Promise<Checkout | null>>();

function checkoutAt(dir: string): Promise<Checkout | null> {
  const underway = looking.get(dir);
  if (underway) return underway;
  const look = readCheckout(dir).catch(() => null).finally(() => looking.delete(dir));
  looking.set(dir, look);
  return look;
}

const real = (p: string) => fs.realpath(p).then(folderKey, () => folderKey(p));

/** The one of `known` that is the same repository, by another path or
 *  through another worktree. */
async function sameRepo(checkout: Checkout, known: readonly string[]): Promise<string | undefined> {
  const byPath = known.find((repo) => folderKey(repo) === folderKey(checkout.main));
  if (byPath) return byPath;
  const common = await real(checkout.common);
  const same = await Promise.all(known.filter((repo) => !onAnotherComputer(repo)).map(async (repo) => {
    const look = (async () => {
      const other = await checkoutAt(repo);
      return other !== null && await real(other.common) === common;
    })();
    return await within(look, LOOK_MS / 2) && await look ? repo : undefined;
  }));
  return same.find((repo) => repo !== undefined);
}

/**
 * The repository `file` (or folder) is in, the nearest one; `known` are the
 * projects Grove has, which count by their path alone. A submodule counts as
 * its project, unless it is known itself: a worktree of the project has it.
 */
export async function gitRepoOf(file: string, known: readonly string[]): Promise<FoundRepo | null> {
  const start = path.resolve(file);
  const byPath = known.filter((repo) => isPathInside(repo, start)).sort((a, b) => b.length - a.length).at(0);
  const fallback = byPath ? { repoPath: byPath, folder: byPath } : null;
  if (onAnotherComputer(start)) return fallback;
  const walk = (async (): Promise<FoundRepo | null> => {
    let submodule: FoundRepo | null = null;
    for (let dir = start; ; dir = path.dirname(dir)) {
      const listed = known.find((repo) => folderKey(repo) === folderKey(dir));
      if (listed) return { repoPath: listed, folder: dir };
      const checkout = await checkoutAt(dir);
      if (checkout?.submodule) submodule ??= { repoPath: dir, folder: dir };
      else if (checkout) return { repoPath: await sameRepo(checkout, known) ?? checkout.main, folder: dir };
      if (path.dirname(dir) === dir) return submodule;
    }
  })();
  return await within(walk, LOOK_MS) ? walk : fallback;
}

/** Whether a repository has a commit: without one it can have no worktree.
 *  True when git can't say, so its reason shows when the link is made. */
export async function hasCommits(repoPath: string): Promise<boolean> {
  try {
    return (await gitExit(['rev-parse', '--verify', '--quiet', 'HEAD'], repoPath, { timeout: 10_000 })).exitCode !== 1;
  } catch {
    return true;
  }
}

/** Whether the file is in a worktree of the repository, not its own folder. */
export async function inOtherCheckout({ repoPath, folder }: FoundRepo): Promise<boolean> {
  return folderKey(repoPath) !== folderKey(folder) && await real(repoPath) !== await real(folder);
}

/** Whether a folder is in the system's folder for temporary files, by either
 *  name (Windows may give the short one). */
export async function inTempFolder(dir: string, temp = os.tmpdir()): Promise<boolean> {
  return isPathInside(temp, dir) || isPathInside(await fs.realpath(temp).catch(() => temp), dir);
}
