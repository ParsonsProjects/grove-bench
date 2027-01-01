/**
 * The files an agent makes in a turn: created or changed in its worktree
 * while the turn runs, by any route (a script it runs in Bash, an MCP tool,
 * Write). A watcher on the worktree notes the paths that change; at the end
 * of the turn the ones still there, changed since the turn began, and of a
 * kind worth looking at (images, PDFs, web pages, media, spreadsheets,
 * documents: madeFileKind) are reported, and the thread lists them.
 *
 * Files outside the worktree (a temp folder) aren't seen. Those that only an
 * install or a compile would write (dependencies, caches, `dist`) are
 * skipped, so `npm run build` doesn't list every asset it copies there.
 *
 * The watches run in a worker thread (turn-files-watcher.ts says why), which
 * sends this process only the paths a turn could list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { MadeFileKind } from '../shared/types.js';
import { madeFileKind } from '../shared/attachments.js';
import { freezeLog } from './freeze-log.js';
import { git } from './git.js';
import { logger } from './logger.js';
import {
  CLOCK_SLACK_MS, MAX_CANDIDATES, changedSince, createWatchService, isListable, isWatchMessage, type WatchMessage, type WatchRequest,
} from './turn-files-watcher.js';
import { within } from './within.js';

/** How many files a turn lists; the rest are counted. */
export const MAX_LISTED = 24;

/** Watch `root` for a turn. `close` stops it, and settles once every change
 *  seen before has reached `onChange`. With `list`, changes the watch has no
 *  names for are looked for first. `onMissed`: there may be others still. */
export type WatchFn = (
  root: string, onChange: (relPath: string) => void, onError: (err: unknown) => void, onMissed: () => void,
) => { close(list?: boolean): void | Promise<void> };
type StatFn = (p: string) => Promise<Pick<fs.Stats, 'isFile' | 'size' | 'mtimeMs' | 'birthtimeMs'>>;

/** The watcher thread's file name next to the main bundle (vite.main.config.mjs). */
export const WORKER_BUNDLE_NAME = 'turn-files-worker.js';
/** After the watcher thread has stopped this many times, the watches run in
 *  the main process for the rest of the run. */
export const MAX_THREAD_FAILURES = 3;
/** The longest the end of a turn waits for the watcher thread to send the
 *  paths it still holds for it. It sends them within BATCH_MS, or
 *  SCAN_MAX_MS when it has to look for some. */
export const UNWATCH_WAIT_MS = 2_000;
/** A watcher thread that hasn't loaded in this long won't: it is stopped,
 *  and the watches run in the main process. It loads in well under a second. */
export const THREAD_LOAD_TIMEOUT_MS = 10_000;

/** Where the watches run: the watcher thread, or (when it can't) the main
 *  process. */
export interface WatchPort {
  postMessage(request: WatchRequest): void;
  /** Stop the thread (one that never loaded). */
  terminate?(): unknown;
}

/** Start the watcher thread, handing what it posts to `onMessage`, and why it
 *  stopped to `onExit` (it failed to load, or crashed). Throws when it can't
 *  start at all. Requests posted before it has loaded wait for it. */
export type StartThread = (onMessage: (message: unknown) => void, onExit: (reason: unknown) => void) => WatchPort;

const startWorkerThread: StartThread = (onMessage, onExit) => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), WORKER_BUNDLE_NAME);
  // Not built (tests run the sources): the watches run here instead.
  if (!fs.existsSync(script)) throw new Error(`${WORKER_BUNDLE_NAME} isn't next to the main bundle`);
  const worker = new Worker(script);
  // A watch must never keep the app from quitting.
  worker.unref();
  let error: unknown;
  worker.on('message', onMessage);
  worker.on('error', (err) => { error = err; });
  worker.on('exit', (code) => onExit(error ?? new Error(`The watcher thread stopped (exit code ${code})`)));
  return worker;
};

export interface WatchClientOptions {
  startThread?: StartThread;
  /** Changes the watches saw, for the freeze log. They arrive a batch at a
   *  time (BATCH_MS): a stall line counts the batches in by the tick after
   *  it, close to but not exactly the changes made during it. */
  noteChanges?: (count: number) => void;
  unwatchWaitMs?: number;
  loadTimeoutMs?: number;
}

/**
 * Watches for turns, run in the watcher thread, started on the first one.
 * When it can't start or load (its script missing or broken, or no `ready`
 * within THREAD_LOAD_TIMEOUT_MS: the turns waiting for it move here), or has
 * stopped MAX_THREAD_FAILURES times after loading, they run in this process
 * as they did before it, through the same service. A turn watching through a
 * thread that stops after loading lists nothing.
 */
export function createWatchClient({
  startThread = startWorkerThread,
  noteChanges = (count) => freezeLog.noteWorktreeChanges(count),
  unwatchWaitMs = UNWATCH_WAIT_MS,
  loadTimeoutMs = THREAD_LOAD_TIMEOUT_MS,
}: WatchClientOptions = {}): WatchFn {
  interface ClientWatch {
    root: string;
    onChange: (relPath: string) => void;
    onError: (err: unknown) => void;
    onMissed: () => void;
    /** Set once close is asked for: settles when the watch answers. */
    closing?: Promise<void>;
    unwatched?: () => void;
  }
  const watches = new Map<number, ClientWatch>();
  let nextId = 1;
  let thread: WatchPort | null = null;
  /** The thread has posted `ready`. */
  let loaded = false;
  let loadTimer: ReturnType<typeof setTimeout> | null = null;
  let inProcess: WatchPort | null = null;
  let failures = 0;

  function receive(message: unknown): void {
    if (!isWatchMessage(message)) return;
    handleMessage(message);
  }

  function handleMessage(message: WatchMessage): void {
    if (message.type === 'ready') {
      loaded = true;
      if (loadTimer) clearTimeout(loadTimer);
      loadTimer = null;
      return;
    }
    if (message.type === 'changes') {
      if (message.count > 0) noteChanges(message.count);
      for (const [id, paths] of message.paths) {
        const w = watches.get(id);
        if (w) for (const p of paths) w.onChange(p);
      }
      return;
    }
    const w = watches.get(message.id);
    if (!w) return;
    watches.delete(message.id);
    if (message.type === 'unwatched' && message.incomplete) w.onMissed();
    w.unwatched?.();
    if (message.type === 'error') w.onError(new Error(message.message));
  }

  function runHere(why: unknown): WatchPort {
    logger.warn('[turn-files] watching worktrees in the main process: the watcher thread can\'t run:', why);
    const service = createWatchService({ post: handleMessage });
    inProcess = { postMessage: (request) => service.handle(request) };
    return inProcess;
  }

  function exited(reason: unknown): void {
    const ran = loaded;
    thread = null;
    loaded = false;
    if (loadTimer) clearTimeout(loadTimer);
    loadTimer = null;
    if (!ran) {
      // It never loaded, and won't next time: watch here, these turns too.
      const here = runHere(reason);
      for (const [id, w] of watches) {
        if (w.closing) {
          watches.delete(id);
          w.unwatched?.();
        } else {
          here.postMessage({ type: 'watch', id, root: w.root });
        }
      }
      return;
    }
    failures++;
    logger.warn(`[turn-files] the watcher thread stopped (${failures} of ${MAX_THREAD_FAILURES}):`, reason);
    for (const [id, w] of watches) {
      watches.delete(id);
      w.unwatched?.();
      w.onError(reason);
    }
  }

  function port(): WatchPort {
    if (inProcess) return inProcess;
    if (thread) return thread;
    if (failures >= MAX_THREAD_FAILURES) return runHere(`it stopped ${failures} times`);
    try {
      // A thread stopped for not loading may still post or exit: only the
      // current one is heard.
      const started: WatchPort = startThread(
        (message) => { if (thread === started) receive(message); },
        (reason) => { if (thread === started) exited(reason); },
      );
      thread = started;
      loadTimer = setTimeout(() => {
        if (thread !== started || loaded) return;
        started.terminate?.();
        exited(new Error(`The watcher thread didn't load within ${loadTimeoutMs} ms`));
      }, loadTimeoutMs);
      (loadTimer as { unref?: () => void }).unref?.();
      return started;
    } catch (err) {
      return runHere(err);
    }
  }

  return (root, onChange, onError, onMissed) => {
    const id = nextId++;
    const watch: ClientWatch = { root, onChange, onError, onMissed };
    watches.set(id, watch);
    port().postMessage({ type: 'watch', id, root });
    return {
      close: (list = false) => {
        // Answered already: it failed, or its thread stopped.
        if (!watches.has(id)) return Promise.resolve();
        watch.closing ??= (async () => {
          const answered = new Promise<void>((resolve) => { watch.unwatched = resolve; });
          port().postMessage({ type: 'unwatch', id, ...(list && { list }) });
          if (await within(answered, unwatchWaitMs)) return;
          watches.delete(id);
          onMissed();
        })();
        return watch.closing;
      },
    };
  };
}

const watchInThread = createWatchClient();

export interface FoundFile {
  /** Relative to the worktree, with forward slashes. */
  path: string;
  /** Absolute, to read it from. */
  absPath: string;
  kind: MadeFileKind;
  size: number;
}

/** Where builds copy a project's static files (its logo, its PDFs), which
 *  keep their dates: those aren't the turn's. What is written there is. */
const COPIED_BY_BUILDS = /(^|[\\/])(build|out)[\\/]/i;

export class TurnFiles {
  private readonly candidates = new Set<string>();
  /** Files the agent edited in place, keyed by caseKey. */
  private readonly edited = new Set<string>();
  private watcher: ReturnType<WatchFn> | null = null;
  /** The turn may have changed files that aren't in `candidates`. */
  private incomplete = false;
  /** The watch stopping (see close). */
  private stopped: Promise<void> = Promise.resolve();
  private readonly stat: StatFn;
  private readonly platform: NodeJS.Platform;

  constructor(
    private readonly root: string,
    private readonly startedAt = Date.now(),
    opts: { watch?: WatchFn; stat?: StatFn; platform?: NodeJS.Platform } = {},
  ) {
    this.stat = opts.stat ?? ((p) => fs.promises.lstat(p));
    this.platform = opts.platform ?? process.platform;
    try {
      this.watcher = (opts.watch ?? watchInThread)(root, (rel) => this.note(rel), (err) => {
        logger.debug(`[turn-files] stopped watching ${root}:`, err);
        this.incomplete = true;
        void this.close();
      }, () => { this.incomplete = true; });
    } catch (err) {
      // No list this turn (the folder is gone, or the OS refused the watch).
      logger.debug(`[turn-files] could not watch ${root}:`, err);
    }
  }

  /** Windows paths match whatever their case. */
  private caseKey(absPath: string): string {
    return this.platform === 'win32' ? absPath.toLowerCase() : absPath;
  }

  private note(relPath: string): void {
    if (!isListable(relPath)) return;
    const rel = path.normalize(relPath);
    if (this.candidates.size < MAX_CANDIDATES) this.candidates.add(rel);
    else if (!this.candidates.has(rel)) this.incomplete = true;
  }

  /** A file the agent edited in place (Edit, not Write), so it was there
   *  before the turn: a web page changed that way is source, not output. */
  noteEdited(filePath: string): void {
    this.edited.add(this.caseKey(path.resolve(this.root, filePath)));
  }

  /** Stop watching. Settles once every change seen before is noted and the
   *  watch has let go of the folder; called again, with the same stop. With
   *  `list`, for a turn whose files are wanted (finish). */
  close(list = false): Promise<void> {
    const watcher = this.watcher;
    this.watcher = null;
    if (watcher) this.stopped = Promise.resolve(watcher.close(list));
    return this.stopped;
  }

  /**
   * Stop watching, and return the files the turn made: still there, not
   * empty, and written or created since it began (watchers also report files
   * only read). A web page counts only when it is new this turn and wasn't
   * edited in place, so editing a site's pages doesn't list them. Nor do
   * files git wrote, not the agent (see broughtIn). Images come first, then
   * by path; past MAX_LISTED they're counted in `more`. `incomplete` when
   * there may be others nobody saw.
   */
  async finish(): Promise<{ files: FoundFile[]; more: number; incomplete: boolean }> {
    await this.close(true);
    const since = this.startedAt - CLOCK_SLACK_MS;
    let found: FoundFile[] = [];
    await Promise.all([...this.candidates].map(async (rel) => {
      const absPath = path.join(this.root, rel);
      const kind = madeFileKind(rel);
      try {
        const st = await this.stat(absPath);
        if (!kind || !st.isFile() || st.size === 0 || !changedSince(st, since)) return;
        if (st.mtimeMs < since && COPIED_BY_BUILDS.test(rel)) return;
        if (kind === 'html' && (this.edited.has(this.caseKey(absPath)) || !(st.birthtimeMs >= since))) return;
        found.push({ path: rel.split(path.sep).join('/'), absPath, kind, size: st.size });
      } catch { /* gone again: a temp file */ }
    }));
    // Nothing to ask git about in most turns.
    const fromGit = found.length > 0 ? await this.broughtIn(found.map((f) => f.path)) : null;
    if (fromGit) found = found.filter((f) => !fromGit.has(f.path));
    found.sort((a, b) => Number(b.kind === 'image') - Number(a.kind === 'image') || a.path.localeCompare(b.path));
    return { files: found.slice(0, MAX_LISTED), more: Math.max(0, found.length - MAX_LISTED), incomplete: this.incomplete };
  }

  /**
   * Those of `paths` that a merge, a pull, a rebase or a branch switch wrote
   * this turn: as they are in the commit checked out, and not in one the
   * agent made this turn, which the reflog tells from the commits those
   * bring. None in a folder without git, or when git fails: the list is
   * better with a file too many than without the agent's.
   */
  private async broughtIn(paths: string[]): Promise<Set<string>> {
    const list = async (args: string[]) => (await git(args, this.root, { optionalLocks: false })).split('\0').filter(Boolean);
    try {
      const changed = new Set(await list(['diff', '--name-only', '--no-renames', '-z', '--relative', 'HEAD']));
      const tracked: string[] = [];
      // A few at a time: Windows limits how long a command line can be.
      for (let i = 0; i < paths.length; i += 50) {
        tracked.push(...await list(['--literal-pathspecs', 'ls-files', '-z', '--', ...paths.slice(i, i + 50)]));
      }
      const committed = new Set(tracked.filter((p) => !changed.has(p)));
      if (committed.size === 0) return committed;

      // Newest first: a commit's own changes are against the entry after it,
      // where HEAD was before, so an amend counts only what it added.
      const log = (await git(['reflog', 'show', '--date=unix', '--format=%H%x09%gd%x09%gs', 'HEAD'], this.root)).split('\n');
      const since = Math.floor(this.startedAt / 1000);
      for (let i = 0; i < log.length; i++) {
        const entry = /^(\w+)\t.*@\{(\d+)\}\t(.*)$/.exec(log[i]);
        if (!entry || Number(entry[2]) < since) break;
        if (!/^commit( \((amend|initial)\))?:/.test(entry[3])) continue;
        const before = /^\w+/.exec(log[i + 1] ?? '')?.[0];
        const range = before ? [before, entry[1]] : ['--root', '--no-commit-id', entry[1]];
        for (const p of await list(['diff-tree', '-r', '--name-only', '--no-renames', '-z', '--relative', ...range])) committed.delete(p);
      }
      return committed;
    } catch (err) {
      logger.debug(`[turn-files] could not ask git what it wrote in ${this.root}:`, err);
      return new Set();
    }
  }
}
