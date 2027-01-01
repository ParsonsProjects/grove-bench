/**
 * The worktree watches behind turn-files.ts. They run in a worker thread of
 * their own (turn-files-worker.ts), or in the main process when that thread
 * can't run.
 *
 * On Windows, libuv handles each change a recursive watch reports on the
 * thread whose event loop holds the watch, and for every one but a delete it
 * first asks Windows for the path's long form (GetLongPathNameW in libuv's
 * src/win/fs-event.c), which reads the disk. Watched from the main process,
 * every file a running turn's agent touched cost the main process that: an
 * install's thousands in node_modules, git's own files, a build's output,
 * and files only read where last-access times are kept (libuv asks for
 * those changes too). With several turns running, the window waited on it.
 * In the watcher thread the cost is that thread's, and the main process gets
 * only the paths a turn could list, a batch at a time, and a count of every
 * change for the freeze log.
 *
 * Turns in the same folder (threads in the project's own checkout) share one
 * watch. When changes come faster than it can take them, Windows drops some
 * and reports one change with no name instead. Turns it was watching for then
 * have their folder looked through as they end (findChangedSince).
 *
 * Only Node here: a worker thread has no Electron `app`, so the logger
 * and the freeze log can't load in it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { madeFileKind } from '../shared/attachments.js';

/** Folders of dependencies, caches and compiled output, skipped wherever they
 *  are. `out` and `build` are not: scripts save reports and screenshots there
 *  as often as builds write to them. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.next', '.nuxt', '.svelte-kit',
  '.turbo', '.cache', '.parcel-cache', '.vite', '.gradle', 'dist', 'target', 'bin', 'obj', 'coverage',
]);

/** How many changed paths a turn notes. A turn that churns more than this
 *  stops noting new ones; the list is a convenience, not a record. */
export const MAX_CANDIDATES = 2000;

/** How long changes gather before they are sent, as one message. */
export const BATCH_MS = 100;

/** File times can trail the clock: FAT keeps them to 2 seconds. */
export const CLOCK_SLACK_MS = 2000;

/** Limits on looking through a folder at the end of a turn. Well under
 *  UNWATCH_WAIT_MS, the longest the turn waits for its list. */
export const SCAN_MAX_MS = 1_200;
const SCAN_MAX_ENTRIES = 100_000;
/** How long the scan runs at a time. Changes other turns' watches have waiting
 *  are taken in between, or theirs would be dropped too. */
const SCAN_SLICE_MS = 10;

/** Whether a changed path is one a turn's list could hold: a kind it shows,
 *  outside the skipped folders. */
export function isListable(relPath: string): boolean {
  if (!madeFileKind(relPath)) return false;
  const dirs = relPath.split(/[\\/]/).slice(0, -1);
  return !dirs.some((d) => SKIPPED_DIRS.has(d.toLowerCase()));
}

/** Written since then, or created: a copy can keep the date of its original. */
export const changedSince = (st: Pick<fs.Stats, 'mtimeMs' | 'birthtimeMs'>, since: number) =>
  Math.max(st.mtimeMs, st.birthtimeMs) >= since;

/** The listable files under `root` changed since then, without following
 *  links. Not `complete` when it reached a limit first. Reads synchronously:
 *  the main process shares its libuv threads with this one. */
export async function findChangedSince(
  root: string, since: number, { maxMs = SCAN_MAX_MS, maxEntries = SCAN_MAX_ENTRIES } = {},
): Promise<{ paths: string[]; complete: boolean }> {
  const paths: string[] = [];
  const dirs = [''];
  const deadline = Date.now() + maxMs;
  let pauseAt = Date.now() + SCAN_SLICE_MS;
  let left = maxEntries;
  // Grows as it goes: the folders nearest the top come first.
  for (const dir of dirs) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue; // gone again, or not ours to read
    }
    for (const entry of entries) {
      const now = Date.now();
      if (left-- <= 0 || now >= deadline || paths.length >= MAX_CANDIDATES) return { paths, complete: false };
      if (now >= pauseAt) {
        await new Promise((resolve) => setImmediate(resolve));
        pauseAt = Date.now() + SCAN_SLICE_MS;
      }
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name.toLowerCase())) dirs.push(rel);
      } else if (entry.isFile() && madeFileKind(entry.name)) {
        try {
          if (changedSince(fs.lstatSync(path.join(root, rel)), since)) paths.push(rel);
        } catch { /* gone again */ }
      }
    }
  }
  return { paths, complete: true };
}

/** What the main process asks: watch `root` for a turn, or stop. With `list`,
 *  the turn's files are about to be listed, so changes that came with no name
 *  are looked for first. */
export type WatchRequest =
  | { type: 'watch'; id: number; root: string }
  | { type: 'unwatch'; id: number; list?: boolean };

/**
 * What the watches send back. `ready`: the watcher thread has loaded (the
 * first thing it posts). `changes`: how many changes they saw since the
 * last batch (all of them, listable or not), and for each watch the paths
 * relative to its root it hasn't sent before that a turn could list.
 * `unwatched` answers an unwatch, after every path seen for it, `incomplete`
 * when there may be others. `error`: the
 * watch couldn't start or has failed, and nothing more comes for it.
 */
export type WatchMessage =
  | { type: 'ready' }
  | { type: 'changes'; count: number; paths: [id: number, paths: string[]][] }
  | { type: 'unwatched'; id: number; incomplete?: true }
  | { type: 'error'; id: number; message: string };

/** A recursive watch on `root`, calling `onChange` with each change's path
 *  relative to it (null when the OS doesn't say). */
export type WatchTreeFn = (root: string, onChange: (relPath: string | null) => void) => {
  close(): void;
  on(event: 'error', listener: (err: unknown) => void): unknown;
};

/** fs.watch over the whole tree: native on Windows (and macOS). */
const watchTree: WatchTreeFn = (root, onChange) =>
  fs.watch(root, { recursive: true }, (_event, filename) => onChange(filename));

export interface WatchServiceOptions {
  post: (message: WatchMessage) => void;
  watch?: WatchTreeFn;
  platform?: NodeJS.Platform;
  batchMs?: number;
  /** Looks for changes that came with no name. Without it (in the main
   *  process, which it would hold up) those turns are `incomplete`. */
  scan?: (root: string, since: number) => Promise<{ paths: string[]; complete: boolean }>;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createWatchService({ post, watch = watchTree, platform = process.platform, batchMs = BATCH_MS, scan }: WatchServiceOptions) {
  /** A folder being watched, and the turns watching it. */
  interface Root {
    watcher: { close(): void };
    ids: Set<number>;
  }
  /** A turn's watch: the paths it has been sent, and those waiting to be. */
  interface Watch {
    key: string;
    seen: Set<string>;
    pending: string[];
    root: string;
    since: number;
    /** A change came with no name. */
    unnamed: boolean;
    /** There were more than MAX_CANDIDATES. */
    full: boolean;
  }
  const roots = new Map<string, Root>();
  const watches = new Map<number, Watch>();
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Windows paths match whatever their case. */
  const keyOf = (root: string) => (platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root));

  /** Send what has gathered, if anything. */
  function send(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    const paths: [number, string[]][] = [];
    for (const [id, w] of watches) {
      if (w.pending.length === 0) continue;
      paths.push([id, w.pending]);
      w.pending = [];
    }
    if (count === 0 && paths.length === 0) return;
    post({ type: 'changes', count, paths });
    count = 0;
  }

  function changed(root: Root, relPath: string | null): void {
    count++;
    if (!relPath) {
      for (const id of root.ids) {
        const w = watches.get(id);
        if (w) w.unnamed = true;
      }
    } else if (isListable(relPath)) {
      for (const id of root.ids) {
        const w = watches.get(id);
        if (!w || w.seen.has(relPath)) continue;
        if (w.seen.size >= MAX_CANDIDATES) {
          w.full = true;
          continue;
        }
        w.seen.add(relPath);
        w.pending.push(relPath);
      }
    }
    timer ??= setTimeout(send, batchMs);
  }

  function closeRoot(key: string): void {
    const root = roots.get(key);
    if (!root) return;
    roots.delete(key);
    try { root.watcher.close(); } catch { /* already closed */ }
  }

  /** The watch on `key` failed: its turns get what it saw, then the error. */
  function failed(key: string, err: unknown): void {
    const root = roots.get(key);
    if (!root) return;
    send();
    closeRoot(key);
    for (const id of root.ids) {
      watches.delete(id);
      post({ type: 'error', id, message: messageOf(err) });
    }
  }

  function start(id: number, rootPath: string): void {
    const key = keyOf(rootPath);
    let root = roots.get(key);
    if (!root) {
      const created: Root = { watcher: { close() {} }, ids: new Set() };
      try {
        const watcher = watch(rootPath, (relPath) => changed(created, relPath));
        watcher.on('error', (err) => failed(key, err));
        created.watcher = watcher;
      } catch (err) {
        // The folder is gone, or the OS refused the watch: no list this turn.
        post({ type: 'error', id, message: messageOf(err) });
        return;
      }
      roots.set(key, created);
      root = created;
    }
    root.ids.add(id);
    watches.set(id, { key, seen: new Set(), pending: [], root: rootPath, since: Date.now() - CLOCK_SLACK_MS, unnamed: false, full: false });
  }

  async function stop(id: number, list: boolean): Promise<void> {
    const w = watches.get(id);
    let incomplete = false;
    if (w) {
      // What it saw goes first: the turn lists its files once this answers.
      if (w.pending.length > 0) send();
      watches.delete(id);
      const root = roots.get(w.key);
      root?.ids.delete(id);
      if (root?.ids.size === 0) closeRoot(w.key);
      incomplete = w.full || w.unnamed;
      if (list && w.unnamed && scan) {
        // A scan that fails is one more list that may not be complete.
        const found = await scan(w.root, w.since).catch(() => null);
        if (found?.paths.length) post({ type: 'changes', count: 0, paths: [[id, found.paths]] });
        incomplete = w.full || !found?.complete;
      }
    }
    post({ type: 'unwatched', id, ...(incomplete && { incomplete }) });
  }

  return {
    handle(request: WatchRequest): void {
      if (request.type === 'watch') start(request.id, request.root);
      else void stop(request.id, request.list === true);
    },
    /** How many folders are watched (for tests). */
    watchedFolders: () => roots.size,
  };
}

/** Whether `value` is a request the watches can take. */
export function isWatchRequest(value: unknown): value is WatchRequest {
  const r = value as Partial<{ type: unknown; id: unknown; root: unknown }> | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'number') return false;
  return r.type === 'unwatch' || (r.type === 'watch' && typeof r.root === 'string');
}

/** Whether `value` is a message from the watches. */
export function isWatchMessage(value: unknown): value is WatchMessage {
  const m = value as Partial<{ type: unknown; id: unknown; count: unknown; paths: unknown; message: unknown }> | null;
  if (!m || typeof m !== 'object') return false;
  if (m.type === 'ready') return true;
  if (m.type === 'changes') return typeof m.count === 'number' && Array.isArray(m.paths);
  if (m.type === 'unwatched') return typeof m.id === 'number';
  return m.type === 'error' && typeof m.id === 'number' && typeof m.message === 'string';
}
