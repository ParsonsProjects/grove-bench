/**
 * Conversation event history: the in-memory list a live session keeps, its
 * append-only JSONL log on disk, the parsed-log cache for stopped
 * conversations, and the search indexes built over both.
 */
import { app } from 'electron';
import * as fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import type { AgentEvent, SessionPreview } from '../shared/types.js';
import { withLockRetry } from './fs-utils.js';
import { formatBytes, freezeLog } from './freeze-log.js';
import { writeFileAtomic, writeFileAtomicSync } from './json-file.js';
import { logger } from './logger.js';
import { perfLine } from './perf-log.js';
import { SearchIndexCache, type EventSearchIndex, type EventSearchHit, type EventSearchOptions } from './event-search.js';
import { SavedPreviews, threadPreview } from './session-previews.js';
import type { ManagedSession } from './session-types.js';
import { within } from './within.js';

// Shared with the renderer, which reconciles live events with replayed ones.
export { TRANSIENT_EVENT_TYPES } from '../shared/live-events.js';

/** Event-log batching: flush after this delay or once this many bytes queue. */
const EVENT_LOG_FLUSH_MS = 250;
const EVENT_LOG_FLUSH_BYTES = 64 * 1024;

/** A log write this slow is noted in the performance log. Writes used to
 *  run on the main process, where some of a few KB took up to 28 s on a PC
 *  running an antivirus, with the window frozen all that time. */
export const SLOW_EVENT_LOG_WRITE_MS = 1_000;

/**
 * Bytes of event log (size on disk) whose parsed histories are kept for
 * threads that are not running, least recently used dropped first. A thread
 * is read several times in a row: its pane's first page, its items and
 * usage, then its resume. Each read that misses parses the
 * whole log on the main process, about 10 ms per MB with the window frozen.
 *
 * Parsed events take about 1 to 1.3 times their log's size in the heap (up to
 * twice that for text outside Latin-1). 48 MB holds every open thread's log
 * for someone with 18 to 27 open (15 to 30 MB in all, one of them 18 MB, in
 * one user's performance logs), so those reads parse each log once, and it
 * caps what the cache can pin: the count cap it replaces (12) thrashed with
 * more threads open than that, yet let a dozen big logs pin hundreds of MB.
 * The last log read that is bigger than the whole budget is kept outside it,
 * on its own (see cacheHistory). Search doesn't rely on this cache: see
 * SEARCH_INDEX_BUDGET.
 */
const HISTORY_CACHE_BUDGET = 48 * 1024 * 1024;

/** Longest stretch of reading a log in slices, which lets other work in
 *  between (see readInSlices). */
const SLICE_MS = 16;

/** Chars of searchable event text kept across all conversations (about one
 *  byte each for ASCII text), so the session finder's search doesn't re-parse
 *  every log and re-extract every event per keystroke. */
const SEARCH_INDEX_BUDGET = 128 * 1024 * 1024;

/** Waits between tries to write a log that couldn't be written, until it is. */
const WRITE_RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000, 60_000];
/** The same while its thread closes, which waits for them: the app may be
 *  quitting, and what isn't in the log then is lost. */
const CLOSE_RETRY_MS = [100, 300, 600];
/** Tries in a row that fail before the user is told: one lets a passing lock
 *  go by. */
const FAILURES_BEFORE_TELLING = 3;
/** Most text kept of the lines a log still lacks. Past it, the log is written
 *  whole from the thread's history once it can be (see takeQueued). */
const MAX_UNWRITTEN_CHARS = 8 * 1024 * 1024;

/** A log that is there but can't be read now (another program holds it): not
 *  an empty history, which a thread would start afresh from. */
export class HistoryUnreadableError extends Error {
  constructor(cause: unknown) {
    const code = (cause as NodeJS.ErrnoException | null)?.code;
    super(`This thread's history can't be read${code ? ` (${code})` : ''}. Nothing is lost. Close the thread and open it again to try again.`, { cause });
    this.name = 'HistoryUnreadableError';
  }
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';

/** Run `read`, trying again after a moment while it says a history can't be
 *  read. Reads themselves are synchronous, and can't wait for a lock. */
export async function whenReadable<T>(read: () => T, delaysMs: readonly number[] = [50, 150, 400]): Promise<T> {
  for (const ms of delaysMs) {
    try {
      return read();
    } catch (e) {
      if (!(e instanceof HistoryUnreadableError)) throw e;
      await new Promise((r) => setTimeout(r, ms));
    }
  }
  return read();
}

export const getEventsDir = () => path.join(app.getPath('userData'), 'worktrees', 'events');

export const eventLogPath = (id: string) => path.join(getEventsDir(), `${id}.jsonl`);

/** A thread id that is a plain name (thread ids are short ids), so a file or
 *  folder named after it can't reach outside its folder. */
export const isThreadId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]+$/.test(id);

/** Events as they stand in a log: a line of JSON each. */
const logLines = (events: readonly AgentEvent[]) => events.map((e) => `${JSON.stringify(e)}\n`).join('');

/** Add the event in a log's line to `events`. */
function parseLine(line: string, id: string, events: AgentEvent[]): void {
  if (!line) return;
  try {
    events.push(JSON.parse(line) as AgentEvent);
  } catch {
    logger.warn(`[loadEventHistory] skipping corrupt line in ${id}.jsonl`);
  }
}

/** Whether a log ends half way through a line. */
async function endsMidLine(handle: FileHandle, size: number): Promise<boolean> {
  if (size === 0) return false;
  const last = Buffer.alloc(1);
  await handle.read(last, 0, 1, size - 1);
  return last.toString() !== '\n';
}

/** What a log holds from `from` on, on the main process: for flushSync only. */
function readTailSync(file: string, from: number): Buffer {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const tail = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - from));
    return tail.subarray(0, fs.readSync(fd, tail, 0, tail.length, from));
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The parts of a live session the store reads and writes. */
type LoggedSession = Pick<ManagedSession, 'id' | 'eventHistory' | 'eventLogPath' | 'logBuffer' | 'logBufferBytes' | 'logFlushTimer'>;

/** What a log doesn't have yet: the lines being written, and those of a write
 *  that failed until a later one works. */
interface Unwritten {
  /** Oldest first. */
  lines: string[];
  chars: number;
  /** The log's size when these lines were last tried: a write that failed
   *  may have left some of them after it. */
  from?: number;
  /** The log is to be rewritten from this session's history (a rewind,
   *  /clear), with `lines` after it. */
  whole?: LoggedSession;
  writing: boolean;
  /** Tries in a row that failed. */
  failures: number;
  retryAt: number;
  retryTimer?: ReturnType<typeof setTimeout>;
}

const newUnwritten = (): Unwritten => ({ lines: [], chars: 0, writing: false, failures: 0, retryAt: 0 });

/** Take out the lines a write that failed part way did get into the log:
 *  `tail` is what it holds from `rest.from` on. */
function dropLanded(rest: Unwritten, tail: Buffer): void {
  let at = tail[0] === 0x0a ? 1 : 0;
  let landed = 0;
  for (const line of rest.lines) {
    const bytes = Buffer.from(line);
    const there = tail.subarray(at, at + bytes.length);
    // The last one may lack only its line break.
    if (!there.equals(bytes) && !(there.length > 0 && there.equals(bytes.subarray(0, -1)))) break;
    at += bytes.length;
    landed++;
  }
  rest.lines = rest.lines.slice(landed);
  rest.from = undefined;
}

/** A stopped thread's parsed log, valid while the file's mtime and size match. */
interface CachedHistory {
  mtimeMs: number;
  size: number;
  events: AgentEvent[];
}

export class SessionEventStore {
  /** Least recently used first (a Map keeps insertion order). */
  private historyCache = new Map<string, CachedHistory>();
  /** Log bytes the cached histories were parsed from (see HISTORY_CACHE_BUDGET). */
  private historyBytes = 0;
  /** The last log read that is bigger than the whole budget (see cacheHistory). */
  private bigHistory: { id: string; entry: CachedHistory } | null = null;
  /** The last write queued for each log file. Writes to a file run one after
   *  another, so a rewrite never lands under an earlier append. */
  private writes = new Map<string, Promise<void>>();
  /** For each session, its append queued behind the write under way that
   *  hasn't started yet (see flush). */
  private waitingAppends = new Map<LoggedSession, Promise<void>>();
  /** Logs kept open for appending (see appendTo), until closeLog or a
   *  rewrite closes them. */
  private handles = new Map<string, { handle: FileHandle; size: number }>();
  /** What each log lacks, by file (see writeOut). */
  private unwritten = new Map<string, Unwritten>();
  /** The logs the user was told can't be written. */
  private failing = new Set<string>();
  /** Sessions whose log closeLog has closed. A line that comes after (a
   *  memory auto-save finishing) is still written, but doesn't open the log
   *  again for good: nothing would close it. */
  private closedLogs = new WeakSet<LoggedSession>();
  /** Logs deleteLog has deleted, or is deleting: nothing writes them back. */
  private deletedLogs = new Set<string>();
  private searchIndexes = new SearchIndexCache(SEARCH_INDEX_BUDGET);
  private previews = new SavedPreviews(getEventsDir);
  /** Cross-conversation search sweeps in progress (see beginSearch). */
  private searchSweeps = 0;

  /** Called when threads can't be saved (`full`: the disk has no room), once
   *  until they can again, and then with null. */
  onSaveTrouble: ((trouble: { full: boolean } | null) => void) | null = null;

  /** `historyBudget`: bytes of log kept parsed (HISTORY_CACHE_BUDGET; tests pass less). */
  constructor(private readonly historyBudget = HISTORY_CACHE_BUDGET) {}

  /** Create the folder the logs live in, if it is missing. */
  ensureDir(): void {
    try { fs.mkdirSync(getEventsDir(), { recursive: true }); } catch { /* already exists */ }
  }

  /** Add an event to a live session's history and queue it for its log. */
  append(session: LoggedSession, event: AgentEvent): void {
    session.eventHistory.push(event);
    this.queue(session, event);
  }

  /** Queue an event line for the on-disk JSONL log. Lines are appended in
   *  batches (every EVENT_LOG_FLUSH_MS or EVENT_LOG_FLUSH_BYTES) instead of
   *  one open/write/close per event. flush() must be called, and waited for,
   *  before the session is dropped. */
  private queue(session: LoggedSession, event: AgentEvent): void {
    const line = JSON.stringify(event) + '\n';
    session.logBuffer.push(line);
    session.logBufferBytes += line.length;
    if (session.logBufferBytes >= EVENT_LOG_FLUSH_BYTES) {
      void this.flush(session);
    } else if (!session.logFlushTimer) {
      const timer = setTimeout(() => void this.flush(session), EVENT_LOG_FLUSH_MS);
      (timer as { unref?: () => void }).unref?.();
      session.logFlushTimer = timer;
    }
  }

  /** Write any queued log lines, after the writes already under way. Settles
   *  (never rejects) once everything queued for the log so far is written,
   *  or a try to has failed: the store then tries again by itself.
   *
   *  One append waits behind the write under way at most: a flush while it
   *  waits joins it, and it takes every line queued by the time it starts.
   *  On 26 Oct appends of a few hundred bytes took up to 26 s, and with a
   *  flush every EVENT_LOG_FLUSH_MS each conversation queued a hundred
   *  appends behind a slow one, each opening the file again. */
  flush(session: LoggedSession): Promise<void> {
    this.stopFlushTimer(session);
    const file = session.eventLogPath;
    const rest = this.unwritten.get(file);
    if (session.logBuffer.length === 0 && (!rest || rest.writing)) return this.writes.get(file) ?? Promise.resolve();
    const waiting = this.waitingAppends.get(session);
    if (waiting) return waiting;
    const append: Promise<void> = this.write(file, async (label) => {
      // Cut by a rewrite (replace) while it waited: its lines went with it.
      if (this.waitingAppends.get(session) !== append) return;
      this.waitingAppends.delete(session);
      await this.writeOut(file, label, { session });
      if (this.closedLogs.has(session)) await this.closeHandle(file);
    });
    this.waitingAppends.set(session, append);
    return append;
  }

  /**
   * flush, but done when it returns, on the main process: for Windows ending
   * its session, which may kill the app before a write in the background is
   * done. In one append of whole lines, so a kill leaves the log readable.
   * An append already under way isn't waited for, and may land after this
   * one. A failed write keeps the lines queued.
   */
  flushSync(session: LoggedSession): void {
    this.stopFlushTimer(session);
    const file = session.eventLogPath;
    if (this.deletedLogs.has(file)) return;
    const known = this.unwritten.get(file);
    if (session.logBuffer.length === 0 && (!known || known.writing)) return;
    // Under way: only what came after it.
    const rest = known?.writing ? newUnwritten() : known ?? newUnwritten();
    if (!known) this.unwritten.set(file, rest);
    this.takeQueued(rest, session);
    try {
      this.writeOutSync(file, rest);
    } catch (e) {
      if (known?.writing) {
        // Queued again as if never tried, so without what landed.
        try {
          if (rest.from !== undefined) dropLanded(rest, readTailSync(file, rest.from));
        } catch { /* not readable: all of them again */ }
        session.logBuffer = [...rest.lines, ...session.logBuffer];
        session.logBufferBytes += rest.chars;
        logger.warn(`Could not write the event log of ${session.id}:`, e);
      } else {
        this.writeFailed(file, rest, e);
      }
      return;
    }
    if (!known?.writing) this.written(file, rest);
  }

  private writeOutSync(file: string, rest: Unwritten): void {
    if (rest.whole) {
      // Windows may not let an open file be replaced: the handle closes
      // while the write waits to try again.
      void this.closeHandle(file);
      writeFileAtomicSync(file, this.wholeLog(rest));
    } else {
      this.appendSync(file, rest);
    }
  }

  private appendSync(file: string, rest: Unwritten): void {
    const open = this.handles.get(file);
    let size = 0;
    try { ({ size } = fs.statSync(file)); } catch { /* no log yet, or the append says why */ }
    if (rest.from !== undefined && size > rest.from) dropLanded(rest, readTailSync(file, rest.from));
    if (rest.lines.length === 0) return;
    // A log nothing was appended to yet may end half way through a line (see
    // appendTo).
    let start = '';
    try {
      if (!open && size > 0 && readTailSync(file, size - 1).toString() !== '\n') start = '\n';
    } catch { /* appended as it is */ }
    const data = start + rest.lines.join('');
    rest.from = size;
    try {
      fs.appendFileSync(file, data);
    } catch (e) {
      // As in appendTo: the next write finds what of it landed. One under way
      // ends before the handle closes.
      void this.closeHandle(file);
      throw e;
    }
    if (open) open.size += Buffer.byteLength(data);
  }

  /** Write what is queued, then close the log: the session is going. A line
   *  it gets after is appended on its own (opened, written and closed). */
  closeLog(session: LoggedSession): Promise<void> {
    void this.flush(session);
    const file = session.eventLogPath;
    return this.write(file, async (label) => {
      label('event log close');
      this.closedLogs.add(session);
      await this.retry(file, CLOSE_RETRY_MS);
      await this.closeHandle(file);
    });
  }

  /** Try to write what a log lacks after each of these waits, until it's in.
   *  One of the file's writes. */
  private async retry(file: string, waitsMs: readonly number[]): Promise<void> {
    for (const ms of waitsMs) {
      if (!this.unwritten.has(file)) break;
      await new Promise((r) => setTimeout(r, ms));
      await this.writeOut(file, () => {}, { now: true });
    }
  }

  /** Whether any log still lacks something. */
  get lacksSome(): boolean {
    return this.unwritten.size > 0;
  }

  /** Write what logs still lack, closed threads' too, as the app quits: their
   *  next try may be a minute away. Takes `maxMs` at most, so a lock that
   *  stays doesn't hold up the quit. */
  async writeLeft(maxMs: number): Promise<void> {
    await within(Promise.all([...this.unwritten.keys()].map((file) => this.write(file, async () => {
      await this.retry(file, [0, ...CLOSE_RETRY_MS]);
      await this.closeHandle(file);
    }))), maxMs);
  }

  /** writeLeft, but done when it returns, as flushSync is. One try for each
   *  log, and none begun after `until`. */
  writeLeftSync(until: number): void {
    for (const [file, rest] of [...this.unwritten]) {
      if (Date.now() > until) return;
      if (rest.writing || this.deletedLogs.has(file)) continue;
      try {
        this.writeOutSync(file, rest);
        this.written(file, rest);
      } catch (e) {
        this.writeFailed(file, rest, e);
      }
    }
  }

  /** Replace a live session's history (rewind, /clear) and rewrite its log
   *  to match. Queued appends are dropped: they are part of what is cut. */
  replace(session: LoggedSession, events: AgentEvent[]): Promise<void> {
    session.eventHistory = events;
    this.searchIndexes.delete(session.id);
    this.stopFlushTimer(session);
    session.logBuffer = [];
    session.logBufferBytes = 0;
    this.waitingAppends.delete(session);
    const file = session.eventLogPath;
    // In place of what the log lacked: that is in the new history, or cut.
    const before = this.unwritten.get(file);
    clearTimeout(before?.retryTimer);
    this.unwritten.set(file, { ...newUnwritten(), whole: session, failures: before?.failures ?? 0 });
    return this.write(file, (label) => this.writeOut(file, label, { now: true }));
  }

  /**
   * Write what a log lacks, and `session`'s queued lines after it: in an
   * append, or by writing the log whole when that is what it lacks. Runs as
   * one of the file's writes, so nothing else writes the log meanwhile.
   *
   * A write that fails (the file locked, the disk full) keeps it all, in
   * order, for the next one: a flush, or a retry of its own after a wait that
   * grows. During that wait, flushes only add their lines (`now` doesn't
   * wait). Reads give these lines after what the log has (see read).
   */
  private async writeOut(file: string, label: (name: string) => void, { session, now }: { session?: LoggedSession; now?: boolean } = {}): Promise<void> {
    const rest = this.unwritten.get(file) ?? newUnwritten();
    if (session) this.takeQueued(rest, session);
    if (!rest.whole && rest.lines.length === 0) return;
    this.unwritten.set(file, rest);
    if (!now && rest.failures > 1 && Date.now() < rest.retryAt) return;
    rest.writing = true;
    try {
      if (rest.whole) {
        label(`event log rewrite, ${rest.whole.eventHistory.length} events`);
        const data = this.wholeLog(rest);
        // Closed first, so the rewrite starts the file afresh rather than
        // racing the handle appends go through.
        await this.closeHandle(file);
        // Through a temp file: writing over the log would leave the thread
        // with part of its history if the app stopped half way.
        await writeFileAtomic(file, data).done;
      } else {
        label(`event log write, ${formatBytes(Buffer.byteLength(rest.lines.join('')))}`);
        await this.appendTo(file, rest);
      }
      rest.writing = false;
      this.written(file, rest);
    } catch (e) {
      rest.writing = false;
      this.writeFailed(file, rest, e);
    }
  }

  /** Move a session's queued lines to what its log lacks. */
  private takeQueued(rest: Unwritten, session: LoggedSession): void {
    const lines = session.logBuffer;
    session.logBuffer = [];
    session.logBufferBytes = 0;
    // In its history already, which is to be written whole.
    if (rest.whole === session) return;
    rest.lines = rest.lines.concat(lines);
    rest.chars = rest.lines.reduce((sum, line) => sum + line.length, 0);
    if (rest.chars <= MAX_UNWRITTEN_CHARS) return;
    // Held in memory anyway, as the thread's history: it starts with what
    // the log had, and has these lines too.
    rest.whole = session;
    rest.lines = [];
    rest.chars = 0;
  }

  /** The whole log of a rewrite, with all its session has queued. */
  private wholeLog(rest: Unwritten): string {
    const { whole } = rest;
    if (!whole) return '';
    this.takeQueued(rest, whole);
    return logLines(whole.eventHistory) + rest.lines.join('');
  }

  private written(file: string, rest: Unwritten): void {
    // Not when a rewrite was asked for meanwhile: that is still to come.
    if (this.unwritten.get(file) !== rest) return;
    clearTimeout(rest.retryTimer);
    this.unwritten.delete(file);
    this.noLongerFailing(file);
  }

  private writeFailed(file: string, rest: Unwritten, e: unknown): void {
    if (this.unwritten.get(file) !== rest) return;
    rest.failures++;
    if (rest.failures === 1) logger.warn(`Could not write ${file}; trying again:`, e);
    const wait = WRITE_RETRY_MS[Math.min(rest.failures, WRITE_RETRY_MS.length) - 1];
    rest.retryAt = Date.now() + wait;
    clearTimeout(rest.retryTimer);
    rest.retryTimer = setTimeout(() => void this.write(file, async (label) => {
      await this.writeOut(file, label, { now: true });
      // Its thread may be closed by now.
      await this.closeHandle(file);
    }), wait);
    (rest.retryTimer as { unref?: () => void }).unref?.();
    if (rest.failures < FAILURES_BEFORE_TELLING || this.failing.has(file)) return;
    this.failing.add(file);
    if (this.failing.size === 1) this.onSaveTrouble?.({ full: (e as NodeJS.ErrnoException | null)?.code === 'ENOSPC' });
  }

  private noLongerFailing(file: string): void {
    if (this.failing.delete(file) && this.failing.size === 0) this.onSaveTrouble?.(null);
  }

  /** Append `rest`'s lines through the log's open handle, opening it first if
   *  need be. Kept open, an append is one trip through libuv's thread pool
   *  rather than three (open, write, close), and the pool's four threads are
   *  shared with every other file read and write in the main process; on
   *  Windows an antivirus can also hold each open. A failed append closes the
   *  handle, so the next one opens the file again, and finds what of it
   *  landed. */
  private async appendTo(file: string, rest: Unwritten): Promise<void> {
    let log = this.handles.get(file);
    let start = '';
    try {
      if (!log) {
        // Read too, for how it ends.
        log = { handle: await fs.promises.open(file, 'a+'), size: 0 };
        this.handles.set(file, log);
        log.size = (await log.handle.stat()).size;
        if (rest.from !== undefined && log.size > rest.from) {
          const tail = Buffer.alloc(log.size - rest.from);
          const { bytesRead } = await log.handle.read(tail, 0, tail.length, rest.from);
          dropLanded(rest, tail.subarray(0, bytesRead));
        }
        // A line cut off half way (a crash, a full disk) would take the first
        // of these with it: they start on a line of their own.
        if (await endsMidLine(log.handle, log.size).catch(() => false)) start = '\n';
      }
      if (rest.lines.length === 0) {
        // Only the last one's line break is missing: closed, so that the next
        // append looks how the log ends again.
        if (start) await this.closeHandle(file);
        return;
      }
      const data = start + rest.lines.join('');
      rest.from = log.size;
      await log.handle.appendFile(data);
      log.size += Buffer.byteLength(data);
    } catch (e) {
      await this.closeHandle(file);
      throw e;
    }
  }

  private async closeHandle(file: string): Promise<void> {
    const log = this.handles.get(file);
    if (!log) return;
    this.handles.delete(file);
    await log.handle.close().catch(() => { /* already gone */ });
  }

  private stopFlushTimer(session: LoggedSession): void {
    if (session.logFlushTimer) {
      clearTimeout(session.logFlushTimer);
      session.logFlushTimer = null;
    }
  }

  /**
   * Run `write` on `file` once the writes queued before it are done. Writes
   * are off the main process, so a slow disk or an antivirus scan delays the
   * log, not the window; one that took SLOW_EVENT_LOG_WRITE_MS or more is
   * noted, by the name `write` gives it with `label` (one that names
   * nothing had nothing to write).
   */
  private write(file: string, write: (label: (name: string) => void) => Promise<void>): Promise<void> {
    const run = async () => {
      if (this.deletedLogs.has(file)) return;
      const start = performance.now();
      const noted: { name?: string } = {};
      try {
        await write((name) => { noted.name = name; });
      } catch (e) {
        logger.warn(`Writing ${file} failed:`, e);
      }
      const ms = performance.now() - start;
      if (noted.name && ms >= SLOW_EVENT_LOG_WRITE_MS) perfLine('events', `${noted.name} took ${Math.round(ms)} ms (the window kept responding)`);
    };
    const next = (this.writes.get(file) ?? Promise.resolve()).then(run);
    this.writes.set(file, next);
    void next.then(() => {
      if (this.writes.get(file) === next) this.writes.delete(file);
    });
    return next;
  }

  /** Delete a deleted thread's log, once the writes queued for it are done.
   *  A line that comes later (a memory auto-save finishing) goes nowhere.
   *  False when the file can't be deleted now. */
  async deleteLog(id: string): Promise<boolean> {
    const file = eventLogPath(id);
    await this.writes.get(file);
    this.deletedLogs.add(file);
    this.forget(id);
    // One begun meanwhile, before the line above.
    await this.writes.get(file);
    this.dropUnwritten(file);
    await this.closeHandle(file);
    try {
      await fs.promises.rm(file, { force: true });
      await this.previews.forget(id);
      return true;
    } catch (e) {
      logger.warn(`Could not delete the event log of ${id}:`, e);
      return false;
    }
  }

  private dropUnwritten(file: string): void {
    clearTimeout(this.unwritten.get(file)?.retryTimer);
    this.unwritten.delete(file);
    this.noLongerFailing(file);
  }

  /** Empty a stopped conversation's log on disk, but for the events in
   *  `keep`. Throws when the log can't be written. */
  clearStored(id: string, keep: readonly AgentEvent[] = []): void {
    const file = eventLogPath(id);
    writeFileAtomicSync(file, logLines(keep));
    this.dropUnwritten(file);
    this.forget(id);
  }

  /** Drop what is cached for a conversation: its parsed log and search index. */
  forget(id: string): void {
    this.dropHistory(id);
    this.searchIndexes.delete(id);
  }

  /**
   * The history a thread starts running with: its log as load() reads it,
   * copied for the session to add to. What is cached for the thread is
   * dropped: from now on the session keeps its history in memory (which
   * getEventHistory and search read while it runs) and appends to the log,
   * so the parse and the log's search index could never be read again, and
   * would hold memory and cache budget until the thread closed.
   *
   * Throws when the log can't be read (HistoryUnreadableError): a thread
   * that started without its history would lose it at the next rewrite.
   */
  startLive(id: string): AgentEvent[] {
    // A log that wasn't cached isn't cached now, so it can't push out others.
    const events = [...this.read(id, false)];
    this.forget(id);
    return events;
  }

  /** Load event history from the disk JSONL log for a session.
   *  Parses each line individually so a single corrupt line (e.g. from a
   *  crash mid-write) doesn't discard the entire history. The result is
   *  cached: callers must copy it before changing it.
   *
   *  Reads are synchronous, so the requests a thread gets together (a pane's
   *  page, items and usage) run one after another and the later ones find the
   *  first one's parse here: no parse is ever in flight to share.
   *
   *  No log is an empty history; one that can't be read throws. */
  load(id: string): AgentEvent[] {
    return this.read(id, true);
  }

  /** A log's events, from the cache when it still matches the file; a log
   *  parsed now is cached when `keep` is set. */
  private read(id: string, keep: boolean): AgentEvent[] {
    const logPath = eventLogPath(id);
    const rest = this.unwritten.get(logPath);
    if (rest) return this.readWithUnwritten(id, logPath, rest);
    const stat = this.statLog(logPath);
    if (!stat) {
      this.dropHistory(id);
      return [];
    }
    const cached = this.cachedHistory(id);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      // Now the most recently used (a big log has its own slot).
      if (this.historyCache.delete(id)) this.historyCache.set(id, cached);
      return cached.events;
    }
    if (!keep) this.dropHistory(id);
    const events = this.readLog(id, logPath, stat.size);
    if (!keep) return events;
    this.cacheHistory(id, { mtimeMs: stat.mtimeMs, size: stat.size, events });
    return events;
  }

  /** A log's size and date; null when there is none. */
  private statLog(logPath: string): { mtimeMs: number; size: number } | null {
    try {
      return fs.statSync(logPath);
    } catch (e) {
      if (isMissing(e)) return null;
      throw new HistoryUnreadableError(e);
    }
  }

  /** The events of a log that lacks some: what it has, then those. Of a
   *  write that failed or is under way, the log's part isn't read. */
  private readWithUnwritten(id: string, logPath: string, rest: Unwritten): AgentEvent[] {
    const lines = rest.lines.map((line) => JSON.parse(line) as AgentEvent);
    if (rest.whole) return [...rest.whole.eventHistory, ...lines];
    const stat = this.statLog(logPath);
    return stat ? [...this.readLog(id, logPath, stat.size, rest.from), ...lines] : lines;
  }

  /** A stopped thread's preview (session-previews.ts): the saved one while
   *  its log is as it was, else from the log, read without holding up the
   *  main process. */
  async preview(id: string): Promise<SessionPreview> {
    const file = eventLogPath(id);
    if (this.unwritten.has(file)) return threadPreview(this.read(id, true), true);
    try {
      return await withLockRetry(async () => {
        const stat = await fs.promises.stat(file);
        const log = `${stat.mtimeMs}:${stat.size}`;
        const saved = await this.previews.get(id, log);
        if (saved) return saved;
        const cached = this.cachedHistory(id);
        const events = cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size ? cached.events : await this.readInSlices(id, file);
        const preview = threadPreview(events, true);
        // Kept only as what the log had when it was looked at.
        const now = await fs.promises.stat(file);
        if (now.mtimeMs === stat.mtimeMs && now.size === stat.size && !this.deletedLogs.has(file)) await this.previews.set(id, log, preview);
        return preview;
      });
    } catch (e) {
      if (isMissing(e)) return threadPreview([], true);
      throw new HistoryUnreadableError(e);
    }
  }

  /** parseLog, letting other work in every SLICE_MS. Not cached: a launch
   *  reads every thread's, and opens few. */
  private async readInSlices(id: string, file: string): Promise<AgentEvent[]> {
    const data = await fs.promises.readFile(file);
    const events: AgentEvent[] = [];
    let sliceStart = performance.now();
    for (let at = 0; at < data.length;) {
      const end = data.indexOf(0x0a, at);
      parseLine(data.toString('utf-8', at, end === -1 ? data.length : end), id, events);
      at = end === -1 ? data.length : end + 1;
      if (performance.now() - sliceStart <= SLICE_MS) continue;
      await new Promise((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
    }
    return events;
  }

  /** What is kept for a thread, in the cache or the big log's slot. */
  private cachedHistory(id: string): CachedHistory | undefined {
    return this.historyCache.get(id) ?? (this.bigHistory?.id === id ? this.bigHistory.entry : undefined);
  }

  /**
   * Keep a parsed log as the most recently used, dropping the least recently
   * used ones until the cache is within its budget.
   *
   * A log bigger than the whole budget takes a slot of its own instead,
   * replacing the one there. Not kept, each read of its thread (preview,
   * history count, every page scrolled, usage, resume) would parse all of it
   * again, about 0.6 s for 60 MB. Kept in the cache, letting the newest
   * entry run over the budget alone, it would push out every other thread,
   * which would then all parse again once the user moves on. With the slot,
   * the others stay, and memory is at most the budget plus one big log.
   */
  private cacheHistory(id: string, entry: CachedHistory): void {
    this.dropHistory(id);
    if (entry.size > this.historyBudget) {
      this.bigHistory = { id, entry };
      return;
    }
    this.historyCache.set(id, entry);
    this.historyBytes += entry.size;
    // The new entry is last and fits, so this stops before reaching it.
    for (const oldest of this.historyCache.keys()) {
      if (this.historyBytes <= this.historyBudget) break;
      this.dropHistory(oldest);
    }
  }

  private dropHistory(id: string): void {
    if (this.bigHistory?.id === id) this.bigHistory = null;
    const cached = this.historyCache.get(id);
    if (!cached) return;
    this.historyCache.delete(id);
    this.historyBytes -= cached.size;
  }

  /** Parse a JSONL event log, up to `end` bytes when given. Throws when it
   *  can't be read, so nobody takes a passing failure for an empty history. */
  private readLog(id: string, logPath: string, size: number, end?: number): AgentEvent[] {
    return freezeLog.timeWork(`event log read, ${formatBytes(size)}`, () => this.parseLog(id, logPath, end));
  }

  private parseLog(id: string, logPath: string, end?: number): AgentEvent[] {
    let data: string;
    try {
      data = end === undefined ? fs.readFileSync(logPath, 'utf-8') : fs.readFileSync(logPath).subarray(0, end).toString('utf-8');
    } catch (e) {
      if (isMissing(e)) return [];
      throw new HistoryUnreadableError(e);
    }
    const events: AgentEvent[] = [];
    for (const line of data.split('\n')) parseLine(line, id, events);
    return events;
  }

  /** Search index for a conversation's history, cached across searches. A
   *  live session's in-memory history (`live`) is indexed incrementally; a
   *  stopped one's log is keyed by mtime/size and parsed without displacing
   *  the history cache. */
  private searchIndex(id: string, live: AgentEvent[] | undefined): EventSearchIndex | null {
    if (live) return this.searchIndexes.live(id, live);
    const logPath = eventLogPath(id);
    const rest = this.unwritten.get(logPath);
    const stat = this.statLog(logPath);
    if (rest) {
      const version = `${stat?.mtimeMs}:${stat?.size}:${rest.from}:${rest.lines.length}:${rest.whole?.eventHistory.length}`;
      return this.searchIndexes.snapshot(id, version, () => this.readWithUnwritten(id, logPath, rest));
    }
    if (!stat) {
      this.searchIndexes.delete(id);
      return null;
    }
    return this.searchIndexes.snapshot(id, `${stat.mtimeMs}:${stat.size}`, () => {
      const cached = this.cachedHistory(id);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.events;
      return this.readLog(id, logPath, stat.size);
    });
  }

  /** Search a conversation's history, newest match first (see searchEvents).
   *  `live` is the session's history when it is running. */
  search(id: string, live: AgentEvent[] | undefined, query: string, limit: number, opts: EventSearchOptions = {}): EventSearchHit[] {
    return this.searchIndex(id, live)?.search(query, limit, opts) ?? [];
  }

  /**
   * Start a search request. Indexes it touches stay cached for the whole
   * request, so a sweep over every conversation can't evict its own work.
   * A single-conversation search that runs while a sweep is paused between
   * slices joins the sweep's pass: a new pass would make the indexes the
   * sweep already built evictable. Returns a function that ends the request.
   */
  beginSearch(opts: { sweep?: boolean } = {}): () => void {
    if (opts.sweep || this.searchSweeps === 0) this.searchIndexes.beginPass();
    if (!opts.sweep) return () => {};
    this.searchSweeps++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.searchSweeps--;
    };
  }
}
