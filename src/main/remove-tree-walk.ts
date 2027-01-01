/**
 * Deletes a folder and all in it, and never what a link in it leads to.
 * Kept apart from the delete thread (remove-tree-worker.ts), so it is tested
 * without one. Only Node here: a worker thread has no Electron `app`.
 *
 * Not fs.rmSync: since Node 24 that is C++'s remove_all, and the one
 * Electron is built with takes only symlinks for links on Windows. To it a
 * junction is a folder, so it deletes the files the junction leads to: a
 * workspace's own packages, which npm and pnpm link into node_modules that
 * way. It can't be stopped half way either, which held up quitting until a
 * big folder was gone. (fs.promises.rm is still JavaScript and does neither.)
 */
import fs from 'node:fs';
import path from 'node:path';

/** As removeDirectoryWithRetry: a file Windows briefly holds (antivirus, the
 *  indexer) is tried again, a little later each time. */
export const RETRIES = { maxRetries: 3, retryDelay: 200 } as const;

/** Errors that can pass. */
const MAY_PASS = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES']);
const NOT_ALLOWED = new Set(['EPERM', 'EACCES']);
/** unlink's, for a folder. */
const MAYBE_FOLDER = new Set(['EISDIR', ...NOT_ALLOWED]);
const NOT_EMPTY = new Set(['ENOTEMPTY', 'EEXIST']);

export type RemoveFs = Pick<typeof fs, 'lstatSync' | 'readdirSync' | 'unlinkSync' | 'rmdirSync' | 'chmodSync'>;

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? '';

/** Blocks this thread. */
const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Delete what is at `target`: a folder with all in it, a file, or a link
 *  itself. Fine when nothing is there. Throws the first error once the
 *  retries are used up, having deleted all it could. */
export function removeFolder(
  target: string,
  { maxRetries, retryDelay }: { maxRetries: number; retryDelay: number } = RETRIES,
  io: RemoveFs = fs,
  wait: (ms: number) => void = sleep,
): void {
  const full = path.resolve(target);
  for (let attempt = 1; ; attempt++) {
    const error = remove(full, false, io);
    if (!error) return;
    if (attempt > maxRetries || !MAY_PASS.has(codeOf(error))) throw error as Error;
    wait(attempt * retryDelay);
  }
}

/** Run `op` on `file`, and again once it isn't read-only, which can stop
 *  Windows deleting it. Returns the error, or null. */
function tryOn(op: (file: string) => void, file: string, io: RemoveFs): unknown {
  try {
    op(file);
    return null;
  } catch (e) {
    if (process.platform !== 'win32' || !NOT_ALLOWED.has(codeOf(e))) return e;
    try {
      // chmod would change what a link leads to.
      if (io.lstatSync(file).isSymbolicLink()) return e;
      io.chmodSync(file, 0o777);
      op(file);
      return null;
    } catch (again) {
      return codeOf(again) === 'ENOENT' ? again : e;
    }
  }
}

/** Delete one entry, `isFolder` when its folder's listing says it is one.
 *  Returns the first error in it, or null. */
function remove(entry: string, isFolder: boolean, io: RemoveFs): unknown {
  if (!isFolder) {
    const error = tryOn(io.unlinkSync, entry, io);
    if (!error || codeOf(error) === 'ENOENT') return null;
    // A folder some program works in (a terminal's) can't go, but what is in
    // it can, and gives its disk space back.
    if (codeOf(error) === 'EBUSY' && isOwnFolder(entry, io)) return empty(entry, io);
    if (!MAYBE_FOLDER.has(codeOf(error))) return error;
    // A folder, or a link unlink doesn't take (a drive mounted in a folder).
    // rmdir removes any link as itself, so "not empty" means a real folder.
    const why = tryOn(io.rmdirSync, entry, io);
    if (!why) return null;
    return NOT_EMPTY.has(codeOf(why)) ? empty(entry, io) : error;
  }
  const error = tryOn(io.rmdirSync, entry, io);
  if (!error) return null;
  // Gone, or not a folder any more, which is ENOENT too on Windows.
  if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return remove(entry, false, io);
  return empty(entry, io);
}

/** Which folder is at `dir` now: null for a link, or nothing. */
function identity(dir: string, io: RemoveFs): string | null {
  try {
    const stat = io.lstatSync(dir, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

/** Whether `entry` is a real folder. lstat takes a drive mounted in a folder
 *  for one too, but it has another device number than the folder it's in. */
function isOwnFolder(entry: string, io: RemoveFs): boolean {
  const here = identity(entry, io);
  return here !== null && here.split(':')[0] === identity(path.dirname(entry), io)?.split(':')[0];
}

/** Delete all in a folder, then the folder. */
function empty(dir: string, io: RemoveFs): unknown {
  let first: unknown = null;
  const before = identity(dir, io);
  let entries: fs.Dirent[];
  try {
    entries = io.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return codeOf(e) === 'ENOENT' ? null : e;
  }
  // Swapped for a link since it was listed, those are another folder's
  // files. The next try meets the link.
  if (before === null || identity(dir, io) !== before) {
    return Object.assign(new Error(`EBUSY: ${dir} changed while it was being deleted`), { code: 'EBUSY' });
  }
  for (const entry of entries) {
    // Node lists every kind of junction and mount point as a link, also
    // those lstat takes for a folder.
    const error = remove(path.join(dir, entry.name), entry.isDirectory(), io);
    first ??= error;
  }
  const error = tryOn(io.rmdirSync, dir, io);
  return error && codeOf(error) !== 'ENOENT' ? first ?? error : null;
}
