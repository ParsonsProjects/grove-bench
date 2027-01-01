/**
 * What a thread's worktrees take on disk, and which folders in them can go
 * while the thread stays (the Disk space dialog): those git ignores, under a
 * name a package manager or a tool fills again. Build output such as `dist`
 * isn't one of them: an agent's results can be there and nowhere else.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { linkCheck } from './copy-files.js';
import { measure, type Measured, type MeasureRequest } from './disk-usage-walk.js';
import { git } from './git.js';

/** The measuring thread's file name next to the main bundle (vite.main.config.mjs). */
const WORKER_BUNDLE_NAME = 'disk-usage-worker.js';

/** Folders of packages, and tools' caches: made again when next needed. */
const REFILLED = new Set([
  'node_modules', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.gradle',
]);

const isFile = (file: string) => fs.promises.stat(file).then((s) => s.isFile(), () => false);

/** Whether a folder git ignores is filled again by a tool. `target` and
 *  `venv` are common words, so those need the file that says whose they are. */
export async function isRefilled(root: string, folder: string): Promise<boolean> {
  const name = path.posix.basename(folder);
  const full = path.join(root, folder);
  if (REFILLED.has(name)) return true;
  if (name === 'venv' || name === '.venv') return isFile(path.join(full, 'pyvenv.cfg'));
  if (name === 'target') return await isFile(path.join(full, '..', 'Cargo.toml')) || isFile(path.join(full, '..', 'pom.xml'));
  return false;
}

/** What git ignores in a worktree, as paths from it with `/`, a folder's
 *  ending in one. Git lists a folder only when nothing in it is tracked, and
 *  doesn't look in submodules, nor in a folder it lists whole. */
export async function ignoredEntries(root: string, opts?: { timeout?: number }): Promise<string[]> {
  return (await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], root, opts)).split('\0').filter(Boolean);
}

/** The folders in a worktree that can be deleted and filled again, as paths
 *  from it with `/`. */
export async function refilledFolders(root: string): Promise<string[]> {
  const inLink = linkCheck(root);
  const found: string[] = [];
  for (const entry of await ignoredEntries(root)) {
    if (!entry.endsWith('/')) continue;
    const folder = entry.slice(0, -1);
    // Git on Windows lists a junction as a folder: its files are elsewhere.
    if (!(await isRefilled(root, folder)) || await inLink(folder)) continue;
    const stat = await fs.promises.lstat(path.join(root, folder)).catch(() => null);
    if (stat?.isDirectory() && !found.some((f) => folder.startsWith(`${f}/`))) found.push(folder);
  }
  return found;
}

/** Add up a worktree, and `folders` in it, in a thread of its own. */
export function measureTree(request: MeasureRequest): Promise<Measured> {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), WORKER_BUNDLE_NAME);
  // Not built (tests run the sources): measured here instead.
  if (!fs.existsSync(script)) return Promise.resolve(measure(request));
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: request });
    // Never keeps the app from quitting.
    worker.unref();
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`The measuring thread stopped (exit code ${code})`)));
  });
}
