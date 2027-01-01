import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { logger } from './logger.js';
import {
  MAX_LISTED, MAX_THREAD_FAILURES, TurnFiles, createWatchClient, type StartThread, type WatchFn,
} from './turn-files.js';
import { isListable, type WatchRequest } from './turn-files-watcher.js';

const ROOT = path.resolve('/wt');
const START = 1_000_000;

/** A watcher the test drives: `change(rel)` reports a change under the root. */
function fakeWatch() {
  let onChange: ((rel: string) => void) | null = null;
  let onError: ((err: unknown) => void) | null = null;
  const close = vi.fn();
  const watch: WatchFn = (_root, change, error) => {
    onChange = change;
    onError = error;
    return { close };
  };
  return { watch, close, change: (rel: string) => onChange?.(rel), fail: (err: unknown) => onError?.(err) };
}

type FakeStat = { size?: number; mtimeMs?: number; birthtimeMs?: number; dir?: boolean };

/** Stats by absolute path; a path not listed is gone. */
function fakeStat(files: Record<string, FakeStat>) {
  return async (p: string) => {
    const rel = path.relative(ROOT, p).split(path.sep).join('/');
    const f = files[rel];
    if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return {
      isFile: () => !f.dir,
      size: f.size ?? 100,
      mtimeMs: f.mtimeMs ?? START + 10,
      birthtimeMs: f.birthtimeMs ?? START + 10,
    };
  };
}

function turn(files: Record<string, FakeStat>, platform: NodeJS.Platform = 'linux') {
  const w = fakeWatch();
  const t = new TurnFiles(ROOT, START, { watch: w.watch, stat: fakeStat(files), platform });
  return { t, ...w };
}

describe('isListable', () => {
  it('takes output to look at, not source code or logs', () => {
    for (const p of ['shot.png', 'a/b/chart.SVG', 'report.pdf', 'index.html', 'demo.webm', 'data.csv', 'deck.pptx']) {
      expect(isListable(p)).toBe(true);
    }
    for (const p of ['src/app.ts', 'notes.md', 'out.log', 'data.json', 'Makefile', 'macro.xlsm', 'old.xls', 'notes.odt']) {
      expect(isListable(p)).toBe(false);
    }
  });

  it('skips dependencies, caches and build output, wherever they are', () => {
    expect(isListable('node_modules/pkg/logo.png')).toBe(false);
    expect(isListable('packages/web/node_modules/pkg/logo.png')).toBe(false);
    expect(isListable('dist/assets/logo.png')).toBe(false);
    expect(isListable(path.join('.git', 'x.png'))).toBe(false);
    expect(isListable('coverage/index.html')).toBe(false);
    expect(isListable('Dist/logo.png')).toBe(false);
    expect(isListable('target/screenshots/home.png')).toBe(false);
    // A file named like one of those folders is fine.
    expect(isListable('screenshots/dist.png')).toBe(true);
  });

  it('keeps out/ and build/, where scripts save reports and screenshots too', () => {
    expect(isListable('out/report.pdf')).toBe(true);
    expect(isListable('build/screenshots/home.png')).toBe(true);
  });
});

describe('TurnFiles', () => {
  it('lists the files that changed during the turn, images first, then by path', async () => {
    const { t, change } = turn({
      'report.pdf': {},
      'shots/b.png': {},
      'shots/a.png': {},
    });
    change('report.pdf');
    change('shots/b.png');
    change('shots/a.png');
    change('shots/a.png');

    const { files, more } = await t.finish();
    expect(files.map((f) => [f.path, f.kind])).toEqual([
      ['shots/a.png', 'image'],
      ['shots/b.png', 'image'],
      ['report.pdf', 'pdf'],
    ]);
    expect(files[0]).toMatchObject({ absPath: path.join(ROOT, 'shots', 'a.png'), size: 100 });
    expect(more).toBe(0);
  });

  it('leaves out files only read during the turn, gone again, empty, or not files', async () => {
    const { t, change } = turn({
      'read.png': { mtimeMs: START - 60_000, birthtimeMs: START - 60_000 },
      'empty.png': { size: 0 },
      'folder.png': { dir: true },
      'kept.png': {},
    });
    for (const p of ['read.png', 'empty.png', 'folder.png', 'temp.png', 'kept.png']) change(p);

    expect((await t.finish()).files.map((f) => f.path)).toEqual(['kept.png']);
  });

  it('lists a copy that kept the date of its original', async () => {
    const { t, change } = turn({ 'copied.png': { mtimeMs: START - 86_400_000 }, 'unknown.png': { mtimeMs: START - 60_000, birthtimeMs: 0 } });
    change('copied.png');
    change('unknown.png');
    expect((await t.finish()).files.map((f) => f.path)).toEqual(['copied.png']);
  });

  it('leaves out the static files a build copies to build/ or out/, but not what is written there', async () => {
    const old = { mtimeMs: START - 86_400_000 };
    const { t, change } = turn({ 'build/logo.png': old, 'web/out/index.html': old, 'build/report.html': {}, 'layout/copy.png': old });
    for (const p of ['build/logo.png', 'web/out/index.html', 'build/report.html', 'layout/copy.png']) change(p);
    expect((await t.finish()).files.map((f) => f.path)).toEqual(['layout/copy.png', 'build/report.html']);
  });

  it('allows for file times that trail the clock', async () => {
    const { t, change } = turn({ 'shot.png': { mtimeMs: START - 1500, birthtimeMs: START - 1500 } });
    change('shot.png');
    expect((await t.finish()).files).toHaveLength(1);
  });

  it('ignores changes it would never list', async () => {
    const { t, change } = turn({ 'src/app.ts': {}, 'node_modules/x/logo.png': {} });
    change('src/app.ts');
    change('node_modules/x/logo.png');
    expect((await t.finish()).files).toEqual([]);
  });

  it('lists a web page only when the turn made it, not one it edited', async () => {
    const { t, change } = turn({
      'report.html': {},
      'old.html': { birthtimeMs: START - 60_000 },
      'edited.html': {},
      'unknown.html': { birthtimeMs: 0 },
    });
    t.noteEdited(path.join(ROOT, 'edited.html'));
    for (const p of ['report.html', 'old.html', 'edited.html', 'unknown.html']) change(p);

    expect((await t.finish()).files.map((f) => f.path)).toEqual(['report.html']);
  });

  it('matches an edited path whatever its case on Windows', async () => {
    const { t, change } = turn({ 'Index.html': {} }, 'win32');
    t.noteEdited('index.HTML');
    change('Index.html');
    expect((await t.finish()).files).toEqual([]);
  });

  it(`lists at most ${MAX_LISTED} files and counts the rest`, async () => {
    const files = Object.fromEntries(Array.from({ length: MAX_LISTED + 3 }, (_, i) => [`s${String(i).padStart(2, '0')}.png`, {}]));
    const { t, change } = turn(files);
    for (const p of Object.keys(files)) change(p);

    const res = await t.finish();
    expect(res.files).toHaveLength(MAX_LISTED);
    expect(res.more).toBe(3);
  });

  it('stops watching when it finishes or closes, and on a watch error', async () => {
    const a = turn({});
    await a.t.finish();
    expect(a.close).toHaveBeenCalledTimes(1);

    const b = turn({ 'late.png': {} });
    b.fail(new Error('EPERM'));
    expect(b.close).toHaveBeenCalledTimes(1);
    b.change('late.png');
    void b.t.close();
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('gives the same stop to every close, so a later close waits for the first', async () => {
    let release!: () => void;
    const closing = new Promise<void>((r) => { release = r; });
    const close = vi.fn(() => closing);
    const t = new TurnFiles(ROOT, START, { watch: () => ({ close }), stat: fakeStat({}) });

    let settled = 0;
    void t.close().then(() => settled++);
    void t.close().then(() => settled++);
    await new Promise((r) => setTimeout(r, 0));
    expect(close).toHaveBeenCalledTimes(1);
    expect(settled).toBe(0);
    release();
    await t.finish();
    expect(settled).toBe(2);
  });

  it('lists nothing when the folder cannot be watched', async () => {
    const t = new TurnFiles(ROOT, START, { watch: () => { throw new Error('ENOENT'); }, stat: fakeStat({}) });
    expect(await t.finish()).toEqual({ files: [], more: 0, incomplete: false });
  });
});

/** A watcher thread the test drives: `send` posts a message from it,
 *  `exit` stops it. */
function fakeThread() {
  const requests: WatchRequest[] = [];
  let onMessage: ((m: unknown) => void) | null = null;
  let onExit: ((reason: unknown) => void) | null = null;
  const startThread = vi.fn<StartThread>((message, exit) => {
    onMessage = message;
    onExit = exit;
    return { postMessage: (r) => requests.push(r) };
  });
  return { startThread, requests, send: (m: unknown) => onMessage?.(m), exit: (reason: unknown) => onExit?.(reason) };
}

describe('createWatchClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(logger.warn).mockClear();
  });

  it('starts the watcher thread on the first watch, and hands each turn its paths', () => {
    const thread = fakeThread();
    const noteChanges = vi.fn();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges });
    const a = vi.fn();
    const b = vi.fn();
    watch('/a', a, vi.fn(), vi.fn());
    watch('/b', b, vi.fn(), vi.fn());
    expect(thread.startThread).toHaveBeenCalledTimes(1);
    expect(thread.requests).toEqual([{ type: 'watch', id: 1, root: '/a' }, { type: 'watch', id: 2, root: '/b' }]);

    thread.send({ type: 'changes', count: 7, paths: [[1, ['x.png']], [2, ['y.pdf', 'z.png']]] });
    expect(a.mock.calls).toEqual([['x.png']]);
    expect(b.mock.calls).toEqual([['y.pdf'], ['z.png']]);
    expect(noteChanges).toHaveBeenCalledWith(7);
  });

  it('ends a turn once the thread has sent what it held for it', async () => {
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn() });
    const t = new TurnFiles(ROOT, START, { watch, stat: fakeStat({ 'late.png': {} }) });

    let finished = false;
    const finishing = t.finish().then((r) => { finished = true; return r; });
    await new Promise((r) => setTimeout(r, 0));
    expect(thread.requests.at(-1)).toEqual({ type: 'unwatch', id: 1, list: true });
    expect(finished).toBe(false);

    thread.send({ type: 'changes', count: 1, paths: [[1, ['late.png']]] });
    thread.send({ type: 'unwatched', id: 1 });
    expect((await finishing).files.map((f) => f.path)).toEqual(['late.png']);
  });

  it('says when the list may miss files: the thread says so, failed, or never answered', async () => {
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn(), unwatchWaitMs: 20 });
    const ending = (id: number, last: unknown) => {
      const t = new TurnFiles(ROOT, START, { watch, stat: fakeStat({ 'a.png': {} }) });
      thread.send({ type: 'changes', count: 1, paths: [[id, ['a.png']]] });
      const done = t.finish();
      if (last) thread.send(last);
      return done;
    };
    expect(await ending(1, { type: 'unwatched', id: 1 })).toMatchObject({ files: [{ path: 'a.png' }], incomplete: false });
    expect(await ending(2, { type: 'unwatched', id: 2, incomplete: true })).toMatchObject({ files: [{ path: 'a.png' }], incomplete: true });
    expect(await ending(3, { type: 'error', id: 3, message: 'EPERM' })).toMatchObject({ files: [{ path: 'a.png' }], incomplete: true });
    expect(await ending(4, null)).toMatchObject({ files: [{ path: 'a.png' }], incomplete: true });
  });

  it("doesn't wait past unwatchWaitMs for a thread that doesn't answer", async () => {
    vi.useFakeTimers();
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn(), unwatchWaitMs: 2_000 });
    const w = watch('/a', vi.fn(), vi.fn(), vi.fn());

    let closed = false;
    void Promise.resolve(w.close()).then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toBe(true);
  });

  it(`fails the turns of a thread that stops, and watches here after ${MAX_THREAD_FAILURES} stops`, async () => {
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn() });

    for (let i = 0; i < MAX_THREAD_FAILURES; i++) {
      const onError = vi.fn();
      const w = watch(ROOT, vi.fn(), onError, vi.fn());
      thread.send({ type: 'ready' });
      const crash = new Error(`crash ${i}`);
      thread.exit(crash);
      expect(onError).toHaveBeenCalledWith(crash);
      await w.close();
    }
    expect(thread.startThread).toHaveBeenCalledTimes(MAX_THREAD_FAILURES);

    // Now in this process: ROOT doesn't exist, so the watch fails at once.
    const onError = vi.fn();
    watch(ROOT, vi.fn(), onError, vi.fn());
    expect(thread.startThread).toHaveBeenCalledTimes(MAX_THREAD_FAILURES);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ENOENT') }));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('in the main process'), expect.anything());
  });

  it("moves the turns waiting for a thread that stops before it has loaded here, and watches here from then on", () => {
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn() });
    const onError = vi.fn();
    watch(ROOT, vi.fn(), onError, vi.fn());
    expect(onError).not.toHaveBeenCalled();

    thread.exit(new Error('Cannot find module'));
    // Watched here now: ROOT doesn't exist, so the watch fails at once.
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ENOENT') }));
    watch(ROOT, vi.fn(), vi.fn(), vi.fn());
    expect(thread.startThread).toHaveBeenCalledTimes(1);
  });

  it("stops a thread that hasn't loaded in time and watches here", async () => {
    vi.useFakeTimers();
    const terminate = vi.fn();
    let send: ((m: unknown) => void) | null = null;
    const startThread = vi.fn<StartThread>((onMessage) => {
      send = onMessage;
      return { postMessage: vi.fn(), terminate };
    });
    const watch = createWatchClient({ startThread, noteChanges: vi.fn(), loadTimeoutMs: 10_000 });
    const onError = vi.fn();
    watch(ROOT, vi.fn(), onError, vi.fn());

    await vi.advanceTimersByTimeAsync(9_999);
    expect(terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(terminate).toHaveBeenCalledTimes(1);
    // Watched here now: ROOT doesn't exist, so the watch fails at once.
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ENOENT') }));

    // The stopped thread's late ready changes nothing.
    send!({ type: 'ready' });
    watch(ROOT, vi.fn(), vi.fn(), vi.fn());
    expect(startThread).toHaveBeenCalledTimes(1);
  });

  it('a thread that loads in time keeps the watches', async () => {
    vi.useFakeTimers();
    const thread = fakeThread();
    const watch = createWatchClient({ startThread: thread.startThread, noteChanges: vi.fn(), loadTimeoutMs: 10_000 });
    const onError = vi.fn();
    watch(ROOT, vi.fn(), onError, vi.fn());
    thread.send({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onError).not.toHaveBeenCalled();
  });

  it("watches here when the thread can't start", () => {
    const startThread = vi.fn<StartThread>(() => { throw new Error('no worker'); });
    const watch = createWatchClient({ startThread, noteChanges: vi.fn() });
    const onError = vi.fn();
    watch(ROOT, vi.fn(), onError, vi.fn());
    watch(ROOT, vi.fn(), vi.fn(), vi.fn());
    expect(startThread).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('ENOENT') }));
  });
});

describe('TurnFiles on a real folder', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('sees a screenshot a script saves in a subfolder', async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-turn-')));
    fs.mkdirSync(path.join(dir, 'shots'));
    fs.writeFileSync(path.join(dir, 'before.png'), 'old');
    const t = new TurnFiles(dir);

    fs.writeFileSync(path.join(dir, 'shots', 'home.png'), 'png');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not listed');
    // Watch events arrive asynchronously.
    await vi.waitFor(async () => {
      const probe = await peek(t);
      expect(probe).toContain('shots/home.png');
    }, { timeout: 3000, interval: 50 });

    const { files } = await t.finish();
    expect(files.map((f) => f.path)).toEqual(['shots/home.png']);
  });
});

describe('TurnFiles in a git repository', () => {
  let dir: string;
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const save = (rel: string, content = rel) => fs.writeFileSync(path.join(dir, rel), content);
  const commit = (rel: string) => {
    save(rel);
    run('add', rel);
    run('commit', '-qm', rel);
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-turn-git-')));
    run('init', '-q', '-b', 'main');
    run('config', 'user.name', 't');
    run('config', 'user.email', 't@t');
    commit('base.png');
    run('checkout', '-q', '-b', 'side');
    commit('[merged].png');
    run('checkout', '-q', '-b', 'other', 'main');
    commit('switched.png');
    run('checkout', '-q', 'main');
    commit('mine.png');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  /** The files listed for a turn that begins now, does `work`, and touches `paths`. */
  async function made(work: () => void, ...paths: string[]) {
    // Git keeps its times to the second, and the setup's commits aren't the turn's.
    // A timer can go off a moment early, so ask the clock.
    const next = (Math.floor(Date.now() / 1000) + 1) * 1000;
    while (Date.now() < next) await new Promise((r) => setTimeout(r, next - Date.now()));
    const w = fakeWatch();
    const t = new TurnFiles(dir, Date.now(), { watch: w.watch });
    work();
    paths.forEach((p) => w.change(p));
    return (await t.finish()).files.map((f) => f.path);
  }

  it("leaves out what a merge or a branch switch brought in, and keeps the agent's own", async () => {
    expect(await made(() => {
      run('merge', '-q', '--no-edit', 'side');
      save('new.png');
      save('base.png', 'drawn again');
      commit('committed.png');
    }, '[merged].png', 'new.png', 'base.png', 'committed.png')).toEqual(['base.png', 'committed.png', 'new.png']);
    run('checkout', '-q', '--', '.');
    expect(await made(() => run('checkout', '-q', 'other'), 'switched.png')).toEqual([]);
  });

  it('leaves out files a checkout or a stash writes again, whatever their date, and keeps a copy', async () => {
    const old = new Date(Date.now() - 86_400_000);
    expect(await made(() => {
      fs.rmSync(path.join(dir, 'base.png'));
      run('checkout', '-q', '--', 'base.png');
      save('mine.png', 'drawn again');
      run('stash', '-q');
      save('copied.png');
      for (const rel of ['base.png', 'mine.png', 'copied.png']) fs.utimesSync(path.join(dir, rel), old, old);
    }, 'base.png', 'mine.png', 'copied.png')).toEqual(['copied.png']);
  });

  it('keeps one the agent added to an earlier commit, and leaves out those a rebase wrote again', async () => {
    expect(await made(() => {
      save('added.png');
      run('add', 'added.png');
      run('commit', '-q', '--amend', '--no-edit');
      run('rebase', '-q', 'side');
    }, 'added.png', 'mine.png', '[merged].png')).toEqual(['added.png']);
  });
});

/** What a turn would list now, without ending it. */
async function peek(t: TurnFiles): Promise<string[]> {
  const candidates = (t as unknown as { candidates: Set<string> }).candidates;
  return [...candidates].map((c) => c.split(path.sep).join('/'));
}
