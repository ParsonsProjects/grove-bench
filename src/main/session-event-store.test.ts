import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent } from '../shared/types.js';

let userData: string;
let version: string;
vi.mock('electron', () => ({ app: { getPath: () => userData, getVersion: () => version } }));
vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
const perf = vi.hoisted(() => ({ perfLine: vi.fn() }));
vi.mock('./perf-log.js', () => perf);

import { SessionEventStore, HistoryUnreadableError, whenReadable, SLOW_EVENT_LOG_WRITE_MS, eventLogPath, getEventsDir } from './session-event-store.js';
import { freezeLog } from './freeze-log.js';

const text = (t: string): AgentEvent => ({ type: 'assistant_text', text: t } as AgentEvent);

/** A store that closes the logs it opened once the test is over: a file
 *  handle left to the garbage collector draws Node's DEP0137 warning. */
const testStores: TestStore[] = [];
class TestStore extends SessionEventStore {
  private readonly appendedTo = new Set<Parameters<SessionEventStore['append']>[0]>();
  constructor(...args: ConstructorParameters<typeof SessionEventStore>) {
    super(...args);
    testStores.push(this);
  }
  override append(...args: Parameters<SessionEventStore['append']>): void {
    this.appendedTo.add(args[0]);
    super.append(...args);
  }
  async closeLogs(): Promise<void> {
    for (const session of this.appendedTo) await this.closeLog(session);
  }
}

/** Write a one-event log of exactly `bytes` bytes. */
function writeLog(id: string, bytes: number): number {
  const empty = JSON.stringify(text('')).length + 1;
  fs.writeFileSync(eventLogPath(id), `${JSON.stringify(text('x'.repeat(bytes - empty)))}\n`);
  expect(fs.statSync(eventLogPath(id)).size).toBe(bytes);
  return bytes;
}

/** Counts the event logs parsed from now on. */
function countParses(): () => number {
  const timeWork = vi.spyOn(freezeLog, 'timeWork');
  return () => timeWork.mock.calls.filter(([name]) => name.startsWith('event log read')).length;
}

function liveSession(id: string) {
  return {
    id,
    eventHistory: [] as AgentEvent[],
    eventLogPath: eventLogPath(id),
    logBuffer: [] as string[],
    logBufferBytes: 0,
    logFlushTimer: null as ReturnType<typeof setTimeout> | null,
  };
}

/** Route every append to a log opened from now on through `wrap`, around
 *  the real handle's appendFile. Returns the spy on fs.promises.open. */
function wrapAppends(wrap: (append: () => Promise<void>) => Promise<void>) {
  const realOpen = fs.promises.open;
  return vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
    const handle = await realOpen(...args);
    const realAppend = handle.appendFile.bind(handle);
    handle.appendFile = (...a: Parameters<typeof realAppend>) => wrap(() => realAppend(...a));
    return handle;
  });
}

/** Make the next `times` appends fail as on a full disk, once the first
 *  `landed` bytes of theirs are written. */
function failAppends(times: number, landed = 0) {
  const realOpen = fs.promises.open;
  return vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
    const handle = await realOpen(...args);
    const realAppend = handle.appendFile.bind(handle);
    handle.appendFile = async (data: string | Uint8Array) => {
      if (times-- <= 0) return realAppend(data);
      await realAppend(Buffer.from(data as string).subarray(0, landed));
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    return handle;
  });
}

/** failAppends for flushSync, while `run` runs. */
function withFailingSyncAppends(times: number, landed: number, run: () => void) {
  const realAppend = fs.appendFileSync;
  const spy = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data) => {
    if (times-- <= 0) { realAppend(file, data); return; }
    realAppend(file, Buffer.from(data as string).subarray(0, landed));
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  });
  // The store's `import * as fs` sees the spy only after this.
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    spy.mockRestore();
    syncBuiltinESMExports();
  }
}

/** With fake timers: run the store's retries until `done`. */
async function retryUntil(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) {
    vi.advanceTimersByTime(5_000);
    await new Promise<void>((r) => { process.nextTick(r); });
    await fs.promises.stat(userData);
  }
}

/** Hold the first append to a log opened from now on until release().
 *  `started` resolves once it is held, however long the log takes to open:
 *  a fixed wait for it raced a slow open on CI. */
function holdFirstAppend() {
  let release!: () => void;
  let held!: () => void;
  const started = new Promise<void>((r) => { held = r; });
  let appends = 0;
  wrapAppends(async (append) => {
    if (++appends === 1) await new Promise<void>((r) => { release = r; held(); });
    return append();
  });
  return { started, release: () => release(), appends: () => appends };
}

const logLines = (id: string) => fs.readFileSync(eventLogPath(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-events-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(testStores.splice(0).map((store) => store.closeLogs()));
  vi.restoreAllMocks();
  perf.perfLine.mockClear();
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('SessionEventStore', () => {
  it('batches appends and writes them on flush', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('a');

    store.append(s, text('one'));
    store.append(s, text('two'));
    expect(s.eventHistory).toHaveLength(2);
    expect(fs.existsSync(s.eventLogPath)).toBe(false);

    await store.flush(s);
    expect(logLines('a')).toEqual([text('one'), text('two')]);
    expect(s.logBuffer).toEqual([]);
    expect(s.logFlushTimer).toBeNull();
  });

  it('writes off the main process: flush() returns before the lines are on disk', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('async');
    store.append(s, text('one'));

    const written = store.flush(s);
    expect(fs.existsSync(s.eventLogPath)).toBe(false);

    await written;
    expect(logLines('async')).toEqual([text('one')]);
  });

  it('flushSync() has the lines on disk when it returns, with an append still under way, each once', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('sync');
    const held = holdFirstAppend();
    store.append(s, text('one'));
    void store.flush(s);
    await held.started;
    store.append(s, text('two'));
    void store.flush(s);
    store.append(s, text('three'));

    store.flushSync(s);
    expect(logLines('sync')).toEqual([text('two'), text('three')]);

    held.release();
    await store.flush(s);
    expect(logLines('sync')).toEqual([text('two'), text('three'), text('one')]);
  });

  it('flushSync() keeps the lines it could not write', async () => {
    const store = new TestStore();
    const s = liveSession('sync-fails');
    store.append(s, text('one'));
    // No folder yet.
    store.flushSync(s);
    store.ensureDir();
    await store.flush(s);
    expect(logLines('sync-fails')).toEqual([text('one')]);
  });

  it('flushes on its own after a short delay', async () => {
    vi.useFakeTimers();
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('b');

    store.append(s, text('later'));
    vi.advanceTimersByTime(1_000);
    vi.useRealTimers();
    // Nothing is queued any more: this waits for the write the timer started.
    await store.flush(s);

    expect(logLines('b')).toEqual([text('later')]);
  });

  it('replace() drops queued appends and rewrites the log to match', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('c');
    store.append(s, text('keep'));
    await store.flush(s);
    store.append(s, text('cut'));

    await store.replace(s, [text('keep')]);

    expect(s.eventHistory).toEqual([text('keep')]);
    expect(logLines('c')).toEqual([text('keep')]);
    expect(s.logBuffer).toEqual([]);

    await store.replace(s, []);
    expect(fs.readFileSync(s.eventLogPath, 'utf8')).toBe('');
  });

  // Stopped half way, a write over the log would leave part of the thread.
  it('replace() leaves the whole log as it was when the write fails part way', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('partway');
    store.append(s, text('one'));
    store.append(s, text('two'));
    await store.flush(s);
    const write = vi.spyOn(fs.promises, 'writeFile').mockImplementationOnce(async (file, data) => {
      fs.writeFileSync(file as string, (data as string).slice(0, 5));
      throw new Error('stopped');
    });

    await store.replace(s, [text('one')]);
    write.mockRestore();

    expect(logLines('partway')).toEqual([text('one'), text('two')]);
    expect(fs.readdirSync(getEventsDir()).filter((f) => f.includes('partway'))).toEqual(['partway.jsonl']);
  });

  it('writes to one log in the order they were asked for', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('order');

    store.append(s, text('cut'));
    void store.flush(s);
    void store.replace(s, [text('kept')]);
    store.append(s, text('after'));
    await store.flush(s);

    expect(logLines('order')).toEqual([text('kept'), text('after')]);
  });

  it('flush() with nothing queued still waits for the write under way', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('wait');
    const slow = holdFirstAppend();

    store.append(s, text('slow'));
    void store.flush(s);
    let settled = false;
    const waiting = store.flush(s).then(() => { settled = true; });
    await slow.started;
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);

    slow.release();
    await waiting;
    expect(logLines('wait')).toEqual([text('slow')]);
  });

  it('a failed write is kept for the next one', async () => {
    const store = new TestStore();
    const s = liveSession('fail');

    // No events folder yet: the append fails, quietly.
    store.append(s, text('first'));
    await expect(store.flush(s)).resolves.toBeUndefined();

    store.ensureDir();
    store.append(s, text('second'));
    await store.flush(s);
    expect(logLines('fail')).toEqual([text('first'), text('second')]);
  });

  it('a write that got part of its lines in goes on from there, each line once', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('part');
    store.append(s, text('before'));
    await store.flush(s);
    await store.closeLog(s);
    const lines = ['é one', 'two', 'three'].map((t) => `${JSON.stringify(text(t))}\n`);
    const whole = Buffer.from(lines.join(''));
    const first = Buffer.byteLength(lines[0]);
    // Stopped in the middle of a line, just before its line break, and after it.
    for (const [id, cut] of [['mid', first + 9], ['break', first - 1], ['line', first], ['all', whole.length]] as const) {
      const live = liveSession(id);
      const spy = failAppends(1, cut);
      for (const t of ['é one', 'two', 'three']) store.append(live, text(t));
      await store.flush(live);
      expect(fs.statSync(eventLogPath(id)).size).toBe(cut);
      // Read before the next try, with what the log lacks.
      expect(store.load(id)).toEqual([text('é one'), text('two'), text('three')]);
      store.append(live, text('four'));
      await store.flush(live);
      spy.mockRestore();
      expect(store.load(id)).toEqual([text('é one'), text('two'), text('three'), text('four')]);
    }
  });

  it('flushSync() after a write that failed part way has each line once', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('part-sync');
    const spy = failAppends(1, Buffer.byteLength(`${JSON.stringify(text('one'))}\n`) + 5);
    store.append(s, text('one'));
    store.append(s, text('two'));
    await store.flush(s);
    spy.mockRestore();

    store.append(s, text('three'));
    store.flushSync(s);
    expect(store.load('part-sync')).toEqual([text('one'), text('two'), text('three')]);
  });

  it('a line that lacked only its line break is not joined by the next one', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('no-break');
    const spy = failAppends(1, JSON.stringify(text('one')).length);
    store.append(s, text('one'));
    await store.flush(s);
    // With nothing new to write, it finds the line there.
    await store.flush(s);
    store.append(s, text('two'));
    await store.flush(s);
    spy.mockRestore();
    expect(logLines('no-break')).toEqual([text('one'), text('two')]);
  });

  it('after a flushSync() that failed part way, the next write has each line once', async () => {
    const line = JSON.stringify(text('two')).length + 1;
    const all = ['one', 'two', 'three'].map(text);
    // Stopped just before a line break, after it, and in the middle of a line.
    for (const cut of [line - 1, line, line + 9]) {
      const store = new TestStore();
      store.ensureDir();
      for (const next of ['flush', 'flushSync'] as const) {
        const s = liveSession(`sync-part-${next}-${cut}`);
        store.append(s, text('one'));
        await store.flush(s);
        store.append(s, text('two'));
        store.append(s, text('three'));
        withFailingSyncAppends(1, cut, () => store.flushSync(s));
        expect(store.load(s.id)).toEqual(all);
        await store[next](s);
        expect(new TestStore().load(s.id)).toEqual(all);
      }
    }
  });

  it('a flushSync() that fails part way with an append under way has each line once', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('sync-part-under-way');
    const held = holdFirstAppend();
    store.append(s, text('one'));
    void store.flush(s);
    await held.started;
    store.append(s, text('two'));
    store.append(s, text('three'));
    withFailingSyncAppends(1, JSON.stringify(text('two')).length + 1, () => store.flushSync(s));
    held.release();
    await store.flush(s);
    expect(logLines('sync-part-under-way')).toEqual([text('two'), text('one'), text('three')]);
  });

  it('writes what closed threads still lack on the way out, and waits no longer than it may', async () => {
    const store = new TestStore();
    store.ensureDir();
    const [a, b] = [liveSession('left-a'), liveSession('left-b')];
    const spy = failAppends(1000);
    for (const s of [a, b]) store.append(s, text(s.id));
    await Promise.all([store.closeLog(a), store.closeLog(b)]);
    expect(store.lacksSome).toBe(true);
    // The lock stays.
    await store.writeLeft(20);
    store.writeLeftSync(Date.now() - 1);
    expect(store.lacksSome).toBe(true);

    spy.mockRestore();
    await store.writeLeft(5_000);
    expect(store.lacksSome).toBe(false);
    for (const s of [a, b]) expect(logLines(s.id)).toEqual([text(s.id)]);
  });

  it('writes what closed threads still lack before Windows may end it', async () => {
    const store = new TestStore();
    store.ensureDir();
    const [a, b] = [liveSession('end-a'), liveSession('end-b')];
    store.append(b, text('cut'));
    await store.flush(b);
    const write = vi.spyOn(fs.promises, 'writeFile').mockRejectedValue(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    const spy = failAppends(1000);
    store.append(a, text('one'));
    void store.replace(b, [text('kept')]);
    await Promise.all([store.closeLog(a), store.closeLog(b)]);

    store.writeLeftSync(Date.now() + 5_000);
    expect(store.lacksSome).toBe(false);
    expect(logLines('end-a')).toEqual([text('one')]);
    expect(logLines('end-b')).toEqual([text('kept')]);
    write.mockRestore();
    spy.mockRestore();
  });

  it('tries again by itself, and tells of it once while it lasts and once it is over', async () => {
    vi.useFakeTimers();
    const store = new TestStore();
    store.ensureDir();
    const trouble = vi.fn();
    store.onSaveTrouble = trouble;
    const spy = failAppends(5);
    const [a, b] = [liveSession('full-a'), liveSession('full-b')];
    store.append(a, text('one'));
    await store.flush(a);
    expect(trouble).not.toHaveBeenCalled(); // may be a passing lock
    await retryUntil(() => trouble.mock.calls.length > 0);
    store.append(b, text('two'));
    await store.flush(b);
    await retryUntil(() => trouble.mock.calls.length > 1 && ['full-a', 'full-b'].every((id) => fs.statSync(eventLogPath(id)).size > 0));
    expect(trouble.mock.calls).toEqual([[{ full: true }], [null]]);
    vi.useRealTimers();
    spy.mockRestore();
    expect(logLines('full-a')).toEqual([text('one')]);
    expect(logLines('full-b')).toEqual([text('two')]);
  });

  it('a rewrite that failed is not undone by what is written next, or by a restart', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('cut-fails');
    for (const t of ['keep', 'cut']) store.append(s, text(t));
    await store.flush(s);
    const write = vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    await store.replace(s, [text('keep')]);
    write.mockRestore();
    expect(store.load('cut-fails')).toEqual([text('keep')]);

    store.append(s, text('after'));
    await store.flush(s);
    expect(s.eventHistory).toEqual([text('keep'), text('after')]);
    expect(new TestStore().load('cut-fails')).toEqual([text('keep'), text('after')]);
  });

  it('a rewrite asked for while the one before is under way still comes', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('twice');
    store.append(s, text('old'));
    await store.flush(s);
    const first = store.replace(s, [text('one')]);
    await Promise.resolve();
    const second = store.replace(s, [text('two')]);
    await Promise.all([first, second]);
    expect(logLines('twice')).toEqual([text('two')]);
  });

  it('a thread opened again has what its log lacks, and the log gets all of it in order', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('reopened');
    store.append(s, text('one'));
    await store.flush(s);
    const spy = failAppends(20);
    await store.closeLog(s);
    store.append(s, text('two'));
    await store.closeLog(s);
    store.forget('reopened');

    const again = liveSession('reopened');
    again.eventHistory = store.startLive('reopened');
    expect(again.eventHistory).toEqual([text('one'), text('two')]);
    expect(store.search('reopened', undefined, 'two', 10)).toHaveLength(1);
    spy.mockRestore();
    store.append(again, text('three'));
    await store.closeLog(again);
    expect(logLines('reopened')).toEqual([text('one'), text('two'), text('three')]);
  });

  it('holds no more than a few MB of lines while the log stays locked', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('bounded');
    store.append(s, text('first'));
    await store.flush(s);
    await store.closeLog(s);
    const spy = failAppends(1000);
    const again = liveSession('bounded');
    again.eventHistory = store.startLive('bounded');
    for (let i = 0; i < 10; i++) {
      store.append(again, text(`${i}${'x'.repeat(1024 * 1024)}`));
      await store.flush(again);
    }
    const { unwritten } = store as unknown as { unwritten: Map<string, { chars: number }> };
    expect(unwritten.get(again.eventLogPath)?.chars).toBeLessThan(9 * 1024 * 1024);
    spy.mockRestore();
    await store.closeLog(again);
    expect(new TestStore().load('bounded')).toEqual(again.eventHistory);
    expect(again.eventHistory).toHaveLength(11);
  });

  it('keeps the log open between appends', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('open');
    const open = vi.spyOn(fs.promises, 'open');

    for (const t of ['one', 'two', 'three']) {
      store.append(s, text(t));
      await store.flush(s);
    }

    expect(open).toHaveBeenCalledTimes(1);
    expect(logLines('open')).toEqual([text('one'), text('two'), text('three')]);
  });

  it('a flush while an append waits joins it: one append behind a slow one', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('join');
    const slow = holdFirstAppend();

    store.append(s, text('slow'));
    void store.flush(s);
    await slow.started;
    // Flushed one by one while the first append is stuck, as the timer would.
    const flushes = ['a', 'b', 'c'].map((t) => {
      store.append(s, text(t));
      return store.flush(s);
    });
    expect(new Set(flushes).size).toBe(1);

    slow.release();
    await Promise.all(flushes);
    expect(slow.appends()).toBe(2);
    expect(logLines('join')).toEqual([text('slow'), text('a'), text('b'), text('c')]);
  });

  it('a rewrite drops the append waiting behind a slow one, but not what comes after it', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('cut');
    const slow = holdFirstAppend();

    store.append(s, text('first'));
    void store.flush(s);
    await slow.started;
    store.append(s, text('cut'));
    void store.flush(s);
    void store.replace(s, [text('kept')]);
    store.append(s, text('after'));
    const done = store.flush(s);

    slow.release();
    await done;
    expect(logLines('cut')).toEqual([text('kept'), text('after')]);
  });

  it('closeLog() writes what is queued through the open log, then closes it', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('close');
    const open = vi.spyOn(fs.promises, 'open');

    store.append(s, text('one'));
    await store.flush(s);
    store.append(s, text('two'));
    await store.closeLog(s);
    expect(open).toHaveBeenCalledTimes(1);
    expect(logLines('close')).toEqual([text('one'), text('two')]);
    expect(s.logFlushTimer).toBeNull();
    expect((store as unknown as { handles: Map<string, unknown> }).handles.size).toBe(0);
  });

  it("writes a line that comes after closeLog without keeping the log open", async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('late');
    store.append(s, text('one'));
    await store.closeLog(s);

    // A memory auto-save finishing after the thread closed.
    store.append(s, text('late'));
    await store.flush(s);

    expect(logLines('late')).toEqual([text('one'), text('late')]);
    expect((store as unknown as { handles: Map<string, unknown> }).handles.size).toBe(0);
  });

  it('deleteLog() deletes the log for good: a late line or a quit writes nothing back', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('deleted');
    store.append(s, text('one'));
    void store.closeLog(s);

    expect(await store.deleteLog('deleted')).toBe(true);
    expect(fs.existsSync(eventLogPath('deleted'))).toBe(false);

    store.append(s, text('late'));
    await store.flush(s);
    store.append(s, text('later'));
    store.flushSync(s);
    expect(fs.existsSync(eventLogPath('deleted'))).toBe(false);
    expect(store.load('deleted')).toEqual([]);
  });

  it('notes a slow close in the performance log', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('slow-close');
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    const realOpen = fs.promises.open;
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args);
      const realClose = handle.close.bind(handle);
      handle.close = () => {
        t += SLOW_EVENT_LOG_WRITE_MS + 500;
        return realClose();
      };
      return handle;
    });

    store.append(s, text('x'));
    await store.closeLog(s);

    expect(perf.perfLine).toHaveBeenCalledWith('events', expect.stringMatching(/^event log close took 1500 ms/));
  });

  it('a failed append closes the file, and the next one opens it again', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('reopen');
    let appends = 0;
    const open = wrapAppends((append) => (++appends === 1 ? Promise.reject(new Error('EBUSY')) : append()));

    store.append(s, text('first'));
    await expect(store.flush(s)).resolves.toBeUndefined();
    store.append(s, text('second'));
    await store.flush(s);

    expect(open).toHaveBeenCalledTimes(2);
    expect(logLines('reopen')).toEqual([text('first'), text('second')]);
  });

  it('notes a slow write in the performance log', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('slow');
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    wrapAppends((append) => {
      t += SLOW_EVENT_LOG_WRITE_MS + 500;
      return append();
    });

    store.append(s, text('x'));
    await store.flush(s);

    expect(perf.perfLine).toHaveBeenCalledWith('events', expect.stringMatching(/^event log write, \d+ bytes took 1500 ms/));
  });

  it('notes a slow write that then fails', async () => {
    const store = new TestStore();
    store.ensureDir();
    const s = liveSession('slow-fail');
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    wrapAppends(() => {
      t += SLOW_EVENT_LOG_WRITE_MS + 500;
      return Promise.reject(new Error('EBUSY'));
    });

    store.append(s, text('x'));
    await store.flush(s);

    expect(perf.perfLine).toHaveBeenCalledWith('events', expect.stringMatching(/^event log write, \d+ bytes took 1500 ms/));
  });

  it('load() skips corrupt lines and serves a cached copy until the log changes', () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('d'), `${JSON.stringify(text('ok'))}\n{"type":"assist\n`);

    const first = store.load('d');
    expect(first).toEqual([text('ok')]);
    expect(store.load('d')).toBe(first);

    fs.appendFileSync(eventLogPath('d'), `${JSON.stringify(text('more'))}\n`);
    expect(store.load('d')).toEqual([text('ok'), text('more')]);
  });

  it('keeps the first event after a line cut off half way', async () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('half'), `${JSON.stringify(text('ok'))}\n{"type":"assist`);
    const s = liveSession('half');
    s.eventHistory = store.startLive('half');

    store.append(s, text('first'));
    await store.flush(s);
    store.append(s, text('second'));
    await store.flush(s);

    expect(store.load('half')).toEqual([text('ok'), text('first'), text('second')]);
    // Nothing is added to a log that ends as it should.
    expect(fs.readFileSync(eventLogPath('half'), 'utf-8')).not.toContain('\n\n');
  });

  it('keeps an event written at once after a line cut off half way', () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('half-sync'), `${JSON.stringify(text('ok'))}\n{"type":"assist`);
    const s = liveSession('half-sync');

    store.append(s, text('last'));
    store.flushSync(s);

    expect(store.load('half-sync')).toEqual([text('ok'), text('last')]);
  });

  it('load() gives an empty history for a conversation with no log', () => {
    expect(new TestStore().load('missing')).toEqual([]);
  });

  it("a log that can't be read is no empty history: reading, starting and searching it fail", async () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('locked'), `${JSON.stringify(text('old'))}\n`);
    // Something there that can't be read as a file, as a locked one can't.
    fs.mkdirSync(eventLogPath('held'));

    for (const read of [() => store.load('held'), () => store.startLive('held'), () => store.search('held', undefined, 'x', 1)]) {
      expect(read).toThrow(HistoryUnreadableError);
    }
    await expect(whenReadable(() => store.startLive('held'), [1])).rejects.toThrow(/history can't be read \(EISDIR\)/);
    // A lock that goes by is waited for.
    let tries = 0;
    await expect(whenReadable(() => store.startLive(++tries < 3 ? 'held' : 'locked'), [1, 1, 1])).resolves.toEqual([text('old')]);
  });

  it('clearStored() empties a stopped conversation\'s log', () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('e'), `${JSON.stringify(text('old'))}\n`);
    expect(store.load('e')).toHaveLength(1);

    store.clearStored('e');

    expect(store.load('e')).toEqual([]);

    store.clearStored('e', [text('kept'), text('too')]);
    expect(store.load('e')).toEqual([text('kept'), text('too')]);
  });

  it('searches a live history and a stopped conversation\'s log', () => {
    const store = new TestStore();
    store.ensureDir();
    fs.writeFileSync(eventLogPath('f'), `${JSON.stringify(text('the stored needle'))}\n`);
    store.beginSearch();

    expect(store.search('f', undefined, 'needle', 10)).toHaveLength(1);
    expect(store.search('g', [text('a live needle')], 'needle', 10)).toHaveLength(1);
    expect(store.search('nothing', undefined, 'needle', 10)).toEqual([]);
  });

  it('keeps the events folder under userData', () => {
    expect(getEventsDir()).toBe(path.join(userData, 'worktrees', 'events'));
  });
});

describe('SessionEventStore history cache', () => {
  beforeEach(() => new TestStore().ensureDir());

  it('parses each log once across the startup reads, with more threads open than the old cap of 12', () => {
    const ids = Array.from({ length: 27 }, (_, i) => `t${i}`);
    const total = ids.reduce((sum, id) => sum + writeLog(id, 300), 0);
    const store = new TestStore(total);
    const parses = countParses();

    for (const id of ids) store.load(id); // the sidebar's previews
    for (const id of ids) store.load(id); // each pane's first page
    for (const id of ids) store.startLive(id); // each thread's resume

    expect(parses()).toBe(27);
  });

  it('drops the least recently used logs, by size, to stay within its budget', () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    writeLog('c', 300);
    writeLog('big', 500);
    const store = new TestStore(3 * small);
    const parses = countParses();

    store.load('a');
    store.load('b');
    store.load('c');
    store.load('a'); // now the most recently used: b is the oldest
    expect(parses()).toBe(3);

    // 500 more bytes: b, then c, go; a and big (800) fit.
    store.load('big');
    store.load('a');
    store.load('big');
    expect(parses()).toBe(4);

    store.load('b'); // a, the oldest, goes
    store.load('big'); // a hit, so b is the oldest now
    expect(parses()).toBe(5);
    store.load('c'); // b goes
    store.load('big');
    expect(parses()).toBe(6);
  });

  it('keeps the last log read that is bigger than the whole budget on its own, without pushing out the others', () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    // A 60 MB log against the 48 MB budget, scaled down.
    writeLog('huge', 5_000);
    writeLog('huge2', 6_000);
    const store = new TestStore(2 * small);
    const parses = countParses();

    store.load('a');
    store.load('b');
    // Its preview, its history count, each page and its usage: one parse.
    const huge = store.load('huge');
    expect(huge).toHaveLength(1);
    for (let i = 0; i < 5; i++) expect(store.load('huge')).toBe(huge);
    expect(parses()).toBe(3);

    store.load('a');
    store.load('b');
    expect(parses()).toBe(3);

    // Another big log takes its place: only one is kept.
    store.load('huge2');
    store.load('huge2');
    expect(parses()).toBe(4);
    expect(store.load('huge')).not.toBe(huge);
    expect(parses()).toBe(5);
    store.load('a');
    store.load('b');
    expect(parses()).toBe(5);
  });

  it('still drops the least recently used of the others while it keeps a big log', () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    writeLog('c', 300);
    writeLog('huge', 5_000);
    const store = new TestStore(2 * small);
    const parses = countParses();

    store.load('huge');
    store.load('a');
    store.load('b');
    store.load('a'); // now the most recently used: b is the oldest
    store.load('c'); // b goes
    store.load('a');
    store.load('huge');
    expect(parses()).toBe(4);

    store.load('b'); // c goes
    store.load('a');
    store.load('huge');
    expect(parses()).toBe(5);
    store.load('c');
    expect(parses()).toBe(6);
  });

  it('startLive() and forget() free the big log kept on its own', () => {
    const small = writeLog('a', 300);
    writeLog('huge', 5_000);
    writeLog('huge2', 5_000);
    const store = new TestStore(2 * small);
    const kept = () => (store as unknown as { bigHistory: { id: string } | null }).bigHistory?.id ?? null;
    const parses = countParses();

    const page = store.load('huge');
    // Resuming another big thread doesn't take the slot: it is live from now on.
    expect(store.startLive('huge2')).toHaveLength(1);
    expect(kept()).toBe('huge');

    const history = store.startLive('huge'); // the resume reuses that parse
    expect(parses()).toBe(2);
    expect(history).toEqual(page);
    expect(history).not.toBe(page);
    expect(kept()).toBeNull();

    store.load('huge2');
    expect(kept()).toBe('huge2');
    store.forget('huge2');
    expect(kept()).toBeNull();
    store.load('huge2');
    expect(parses()).toBe(4);
  });

  it('frees the budget a log held once it grows past it', () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    writeLog('c', 300);
    const store = new TestStore(2 * small);
    const parses = countParses();

    store.load('a');
    fs.appendFileSync(eventLogPath('a'), `${JSON.stringify(text('y'.repeat(1_000)))}\n`);
    expect(store.load('a')).toHaveLength(2);

    store.load('b');
    store.load('c');
    store.load('b');
    store.load('c');
    expect(parses()).toBe(4);
  });

  it('startLive() hands the session a copy and keeps nothing for the thread', () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    writeLog('c', 300);
    const store = new TestStore(2 * small);
    const searchIndexes = (store as unknown as { searchIndexes: { size: number } }).searchIndexes;
    const parses = countParses();

    const page = store.load('a'); // the pane's first page
    store.load('b');
    store.beginSearch();
    store.search('a', undefined, 'xxx', 10);
    expect(searchIndexes.size).toBeGreaterThan(0);

    const history = store.startLive('a'); // the resume reuses that parse
    expect(parses()).toBe(2);
    expect(history).toEqual(page);
    expect(history).not.toBe(page);
    expect(searchIndexes.size).toBe(0);

    // a's bytes are free: c fits beside b without pushing it out.
    store.load('c');
    store.load('b');
    expect(parses()).toBe(3);
  });

  it("startLive() on a log that wasn't cached doesn't push out the others", () => {
    const small = writeLog('a', 300);
    writeLog('b', 300);
    writeLog('c', 300);
    const store = new TestStore(2 * small);
    const parses = countParses();

    store.load('a');
    store.load('b');
    expect(store.startLive('c')).toHaveLength(1);
    store.load('a');
    store.load('b');

    expect(parses()).toBe(3);
  });

  it('requests for one thread that arrive together share one parse', async () => {
    writeLog('a', 300);
    const store = new TestStore();
    const parses = countParses();

    // A pane's first page, its thread items and its usage, as IPC calls ask.
    const [page, items, usage] = await Promise.all([0, 1, 2].map(async () => store.load('a')));

    expect(parses()).toBe(1);
    expect(items).toBe(page);
    expect(usage).toBe(page);
  });
});

describe('SessionEventStore.preview()', () => {
  const lines = (...events: object[]) => events.map((e) => `${JSON.stringify(e)}\n`).join('');
  const prompt = { type: 'user_message', text: 'Run the tests' };
  /** The logs a store made now, as after a restart, reads for `ids`. */
  async function readsAfterRestart(...ids: string[]) {
    const store = new TestStore();
    const read = vi.spyOn(fs.promises, 'readFile');
    const previews = [];
    for (const id of ids) previews.push(await store.preview(id));
    const reads = read.mock.calls.map(([p]) => path.basename(p as string)).filter((f) => f.endsWith('.jsonl'));
    read.mockRestore();
    return { store, previews, reads };
  }
  const savedFile = () => path.join(getEventsDir(), 'previews.json');
  const whenSaved = (holds: RegExp) => vi.waitFor(() => expect(fs.readFileSync(savedFile(), 'utf-8')).toMatch(holds), 5_000);

  beforeEach(() => {
    version = '1.0.0';
    fs.mkdirSync(getEventsDir(), { recursive: true });
  });

  it('is saved with its cut-off, and read from the log again only once that changed or the app did', async () => {
    fs.writeFileSync(eventLogPath('p'), lines(prompt, { type: 'assistant_text', text: 'Running them' }));
    fs.writeFileSync(eventLogPath('q'), lines(prompt, { type: 'result', isError: true }));
    const first = await readsAfterRestart('p', 'q', 'none');
    expect(first.reads).toEqual(['p.jsonl', 'q.jsonl']);
    expect(first.previews).toEqual([
      { firstPrompt: 'Run the tests', lastText: 'Running them', cutOff: { reason: 'unknown' } },
      { firstPrompt: 'Run the tests', lastText: 'Run the tests', failed: true },
      { firstPrompt: '', lastText: '' },
    ]);
    await whenSaved(/"q"/);

    const again = await readsAfterRestart('p', 'q', 'none');
    expect(again.reads).toEqual([]);
    expect(again.previews).toEqual(first.previews);

    // As any version does when the thread runs on.
    fs.appendFileSync(eventLogPath('p'), lines({ type: 'assistant_text', text: 'All pass' }, { type: 'result' }));
    const changed = await readsAfterRestart('p', 'q');
    expect(changed.reads).toEqual(['p.jsonl']);
    expect(changed.previews[0]).toEqual({ firstPrompt: 'Run the tests', lastText: 'All pass' });

    version = '1.1.0';
    expect((await readsAfterRestart('q')).reads).toEqual(['q.jsonl']);
  });

  it('goes with its thread, also one an older version deleted', async () => {
    for (const id of ['gone', 'older', 'stays']) fs.writeFileSync(eventLogPath(id), lines({ ...prompt, text: `secret ${id}` }));
    const { store } = await readsAfterRestart('gone', 'older', 'stays');
    await whenSaved(/secret stays/);
    await store.deleteLog('gone');
    expect(fs.readFileSync(savedFile(), 'utf-8')).not.toContain('secret gone');

    fs.rmSync(eventLogPath('older'));
    fs.appendFileSync(eventLogPath('stays'), lines({ type: 'assistant_text', text: 'newer' }));
    await readsAfterRestart('stays');
    await whenSaved(/newer/);
    expect(fs.readFileSync(savedFile(), 'utf-8')).not.toContain('secret older');
  });

  it('lets other work in while it reads a long log, and skips corrupt lines', async () => {
    fs.writeFileSync(eventLogPath('long'), `${lines(prompt)}{"type":"assist\n${lines(...Array.from({ length: 100 }, (_, i) => text(`é${i}`)))}`.trimEnd());
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => t += 5);
    const yields = vi.spyOn(globalThis, 'setImmediate');
    const { previews } = await readsAfterRestart('long');
    expect(previews[0]).toMatchObject({ firstPrompt: 'Run the tests', lastText: 'é99' });
    expect(yields.mock.calls.length).toBeGreaterThan(20);
  });

  it("fails for a log that can't be read, and has what one lacks so far", async () => {
    fs.mkdirSync(eventLogPath('held-preview'));
    await expect(new TestStore().preview('held-preview')).rejects.toThrow(HistoryUnreadableError);

    const store = new TestStore();
    const s = liveSession('lacks');
    const spy = failAppends(1);
    store.append(s, { type: 'user_message', text: 'Kept in memory' });
    await store.flush(s);
    spy.mockRestore();
    expect(await store.preview('lacks')).toMatchObject({ firstPrompt: 'Kept in memory' });
  });
});

describe('SessionEventStore.beginSearch()', () => {
  it("doesn't let a single-conversation search start a new pass during a sweep", () => {
    const store = new TestStore();
    const beginPass = vi.spyOn((store as unknown as { searchIndexes: { beginPass(): void } }).searchIndexes, 'beginPass');
    const endSweep = store.beginSearch({ sweep: true });
    expect(beginPass).toHaveBeenCalledTimes(1);

    store.beginSearch(); // Ctrl+F while the sweep is paused
    expect(beginPass).toHaveBeenCalledTimes(1);

    endSweep();
    endSweep(); // ending twice is harmless
    store.beginSearch();
    expect(beginPass).toHaveBeenCalledTimes(2);
  });
});
