import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createRemoveTree, MAX_THREAD_FAILURES, type StartThread } from './remove-tree.js';
import { removeDirectory } from './fs-utils.js';
import { handleRemoveRequest, isRemoveMessage, isRemoveRequest, type RemoveRequest } from './remove-tree-protocol.js';
import { removeFolder, RETRIES, type RemoveFs } from './remove-tree-walk.js';

/** A thread that holds each request until the test answers it. */
function fakeThread() {
  const requests: RemoveRequest[] = [];
  let send: (message: unknown) => void = () => {};
  let exit: (reason: unknown) => void = () => {};
  const start = vi.fn<StartThread>((onMessage, onExit) => {
    send = onMessage;
    exit = onExit;
    return { postMessage: (request) => requests.push(request) };
  });
  return {
    start,
    requests,
    done: (id: number) => send({ type: 'done', id }),
    failed: (id: number, code: string) => send({ type: 'failed', id, code, message: `${code}: busy` }),
    stop: () => exit(new Error('crashed')),
  };
}

let removeHere: ReturnType<typeof vi.fn<(dir: string) => Promise<void>>>;

beforeEach(() => {
  removeHere = vi.fn(async () => {});
});

describe('a junction in a deleted folder', () => {
  let tmp: string;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-remove-')); });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

  // The thread's way, and this process's.
  it.each([
    ['removeFolder', (dir: string) => removeFolder(dir)],
    ['removeDirectory', removeDirectory],
  ] as const)('goes without the files it leads to: %s', async (_name, remove) => {
    const shared = path.join(tmp, 'shared');
    const worktree = path.join(tmp, 'wt');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'keep.txt'), 'keep');
    fs.mkdirSync(path.join(worktree, 'packages', 'app'), { recursive: true });
    // A junction on Windows, a symlink elsewhere.
    fs.symlinkSync(shared, path.join(worktree, 'node_modules'), 'junction');
    fs.symlinkSync(shared, path.join(worktree, 'packages', 'app', 'node_modules'), 'junction');

    await remove(worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.readFileSync(path.join(shared, 'keep.txt'), 'utf8')).toBe('keep');
  });
});

describe('removeFolder', () => {
  let tmp: string;
  let wt: string;
  let outside: string;
  const wait = vi.fn<(ms: number) => void>();
  const failing = (code: string) => Object.assign(new Error(`${code}: held`), { code });
  /** The real fs, but for what a test changes. */
  const io = (changes: Partial<Record<keyof RemoveFs, unknown>>): RemoveFs => ({ ...fs, ...changes }) as RemoveFs;
  const write = (...rel: string[]) => {
    const file = path.join(...rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    return file;
  };

  beforeEach(() => {
    wait.mockReset();
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-walk-')));
    wt = path.join(tmp, 'wt');
    outside = path.join(tmp, 'outside');
    write(outside, 'src', 'keep.txt');
  });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const kept = () => fs.existsSync(path.join(outside, 'src', 'keep.txt'));

  it('deletes nested folders, read-only files, odd names and links that lead nowhere', () => {
    fs.chmodSync(write(wt, 'a', 'b', 'read-only.txt'), 0o444);
    write(wt, 'node_modules', 'electron', 'default_app.asar');
    write(wt, 'an empty one, soon', 'ünï ✓.txt');
    fs.symlinkSync(path.join(tmp, 'gone'), path.join(wt, 'dangling'), 'junction');
    fs.symlinkSync(wt, path.join(wt, 'a', 'up'), 'junction');
    fs.mkdirSync(path.join(wt, 'empty'));

    removeFolder(wt, RETRIES, fs, wait);
    expect(fs.existsSync(wt)).toBe(false);
    expect(wait).not.toHaveBeenCalled();
  });

  it('takes a folder already gone, and a path longer than Windows used to take', () => {
    expect(() => removeFolder(path.join(tmp, 'not there'), RETRIES, fs, wait)).not.toThrow();
    write(wt, ...Array.from({ length: 12 }, () => 'a folder with a long name'), 'file.txt');
    removeFolder(wt, RETRIES, fs, wait);
    expect(fs.existsSync(wt)).toBe(false);
  });

  it('deletes only the link when the folder itself is one', () => {
    fs.symlinkSync(outside, wt, 'junction');
    removeFolder(wt, RETRIES, fs, wait);
    expect(fs.lstatSync(wt, { throwIfNoEntry: false })).toBeUndefined();
    expect(kept()).toBe(true);
  });

  // lstat says "folder" of a drive mounted in one; the listing says "link".
  it('never lists what the listing says is a link, though lstat says it is a folder', () => {
    fs.mkdirSync(wt);
    const mount = path.join(wt, 'mount');
    fs.symlinkSync(outside, mount, 'junction');
    const listed: string[] = [];
    removeFolder(wt, RETRIES, io({
      lstatSync: (p: string, o: fs.StatSyncOptions) => (p === mount ? fs.statSync(p, o) : fs.lstatSync(p, o)),
      readdirSync: (p: string, o: { withFileTypes: true }) => { listed.push(p); return fs.readdirSync(p, o); },
      unlinkSync: (p: string) => { if (p === mount) throw failing('EPERM'); fs.unlinkSync(p); },
      rmdirSync: (p: string) => { if (p === mount) fs.unlinkSync(p); else fs.rmdirSync(p); },
    }), wait);
    expect(listed).toEqual([wt]);
    expect(fs.existsSync(wt)).toBe(false);
    expect(kept()).toBe(true);
  });

  it('deletes nothing behind a link a folder is swapped for meanwhile', () => {
    const swapped = path.join(wt, 'src');
    write(swapped, 'keep.txt');
    let times = 0;
    removeFolder(wt, RETRIES, io({
      readdirSync: (p: string, o: { withFileTypes: true }) => {
        if (p === swapped && times++ === 0) {
          fs.renameSync(swapped, path.join(tmp, 'away'));
          fs.symlinkSync(path.join(outside, 'src'), swapped, 'junction');
        }
        return fs.readdirSync(p, o);
      },
    }), wait);
    expect(times).toBe(1);
    expect(fs.existsSync(wt)).toBe(false);
    expect(kept()).toBe(true);
  });

  it('tries again while a file is held, a little later each time', () => {
    const held = write(wt, 'held.node');
    write(wt, 'other.js');
    let holds = 2;
    removeFolder(wt, RETRIES, io({
      unlinkSync: (p: string) => { if (p === held && holds-- > 0) throw failing('EBUSY'); fs.unlinkSync(p); },
    }), wait);
    expect(wait.mock.calls).toEqual([[RETRIES.retryDelay], [RETRIES.retryDelay * 2]]);
    expect(fs.existsSync(wt)).toBe(false);
  });

  it('empties a folder that a program works in, which Windows keeps', () => {
    write(wt, 'node_modules', 'a', 'index.js');
    fs.symlinkSync(path.join(outside, 'src'), path.join(wt, 'linked'), 'junction');
    const inUse = (p: string) => { if (p === wt) throw failing('EBUSY'); };
    expect(() => removeFolder(wt, RETRIES, io({
      unlinkSync: (p: string) => { inUse(p); fs.unlinkSync(p); },
      rmdirSync: (p: string) => { inUse(p); fs.rmdirSync(p); },
    }), wait)).toThrow('EBUSY');
    expect(fs.readdirSync(wt)).toEqual([]);
    expect(kept()).toBe(true);
  });

  it('leaves what is on a drive mounted there alone, when that is in use', () => {
    write(wt, 'photos', 'a.png');
    expect(() => removeFolder(wt, RETRIES, io({
      unlinkSync: () => { throw failing('EBUSY'); },
      lstatSync: ((p: string, options: fs.StatSyncOptions) => {
        const stat = fs.lstatSync(p, options)!;
        if (p === wt) Object.defineProperty(stat, 'dev', { value: 99n });
        return stat;
      }),
    }), wait)).toThrow('EBUSY');
    expect(fs.readdirSync(wt)).toEqual(['photos']);
  });

  it('says what is in the way once it gives up, with the rest deleted', () => {
    const held = write(wt, 'a', 'held.node');
    write(wt, 'a', 'z.js');
    write(wt, 'b', 'other.js');
    const stuck = io({ unlinkSync: (p: string) => { if (p === held) throw failing('EBUSY'); fs.unlinkSync(p); } });
    expect(() => removeFolder(wt, RETRIES, stuck, wait)).toThrow('EBUSY: held');
    expect(wait).toHaveBeenCalledTimes(RETRIES.maxRetries);
    expect(fs.readdirSync(wt)).toEqual(['a']);
    expect(fs.readdirSync(path.join(wt, 'a'))).toEqual(['held.node']);

    wait.mockReset();
    const odd = io({ unlinkSync: (p: string) => { if (p === held) throw failing('EIO'); fs.unlinkSync(p); } });
    expect(() => removeFolder(wt, RETRIES, odd, wait)).toThrow('EIO: held');
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('removeTree', () => {
  it('deletes in the thread, and settles as it answers', async () => {
    const thread = fakeThread();
    const removeTree = createRemoveTree({ startThread: thread.start, removeHere });

    const a = removeTree('/wt/.removing/a');
    const b = removeTree('/wt/.removing/b');
    expect(thread.start).toHaveBeenCalledTimes(1);
    expect(thread.requests.map((r) => r.path)).toEqual(['/wt/.removing/a', '/wt/.removing/b']);

    thread.done(thread.requests[0].id);
    thread.failed(thread.requests[1].id, 'EBUSY');
    await expect(a).resolves.toBeUndefined();
    await expect(b).rejects.toMatchObject({ code: 'EBUSY', message: 'EBUSY: busy' });
    expect(removeHere).not.toHaveBeenCalled();
  });

  it('deletes here what a stopped thread had not finished, and starts a new thread for the next', async () => {
    const thread = fakeThread();
    const removeTree = createRemoveTree({ startThread: thread.start, removeHere });

    const a = removeTree('/wt/.removing/a');
    thread.stop();
    await expect(a).resolves.toBeUndefined();
    expect(removeHere).toHaveBeenCalledWith('/wt/.removing/a');

    void removeTree('/wt/.removing/b');
    expect(thread.start).toHaveBeenCalledTimes(2);
  });

  it('deletes here for the rest of the run once the thread has stopped too often', async () => {
    const thread = fakeThread();
    const removeTree = createRemoveTree({ startThread: thread.start, removeHere });
    for (let i = 0; i < MAX_THREAD_FAILURES; i++) {
      const pending = removeTree(`/wt/.removing/${i}`);
      thread.stop();
      await pending;
    }

    await removeTree('/wt/.removing/last');
    expect(thread.start).toHaveBeenCalledTimes(MAX_THREAD_FAILURES);
    expect(removeHere).toHaveBeenLastCalledWith('/wt/.removing/last');
  });

  it('deletes here when there is no thread to start (tests run the sources), one folder at a time', async () => {
    const start = vi.fn<StartThread>(() => { throw new Error('not built'); });
    const finishers: Array<() => void> = [];
    removeHere.mockImplementation(() => new Promise<void>((resolve) => { finishers.push(resolve); }));
    const removeTree = createRemoveTree({ startThread: start, removeHere });

    const a = removeTree('/a');
    const b = removeTree('/b');
    await Promise.resolve();
    await Promise.resolve();
    // Not both at once: b waits for a.
    expect(removeHere.mock.calls.map(([dir]) => dir)).toEqual(['/a']);
    finishers.shift()!();
    await a;
    await vi.waitFor(() => expect(removeHere).toHaveBeenCalledTimes(2));
    finishers.shift()!();
    await b;
    // Not tried again for every folder.
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('a failed delete here does not hold up the next', async () => {
    const start = vi.fn<StartThread>(() => { throw new Error('not built'); });
    removeHere.mockRejectedValueOnce(new Error('EBUSY'));
    const removeTree = createRemoveTree({ startThread: start, removeHere });

    await expect(removeTree('/a')).rejects.toThrow('EBUSY');
    await expect(removeTree('/b')).resolves.toBeUndefined();
  });
});

describe('the delete thread protocol', () => {
  it('says done, or failed with the error code and message', () => {
    const rm = vi.fn();
    expect(handleRemoveRequest({ id: 1, path: '/a' }, rm)).toEqual({ type: 'done', id: 1 });
    expect(rm).toHaveBeenCalledWith('/a');

    rm.mockImplementation(() => { throw Object.assign(new Error('EPERM: not permitted'), { code: 'EPERM' }); });
    expect(handleRemoveRequest({ id: 2, path: '/b' }, rm)).toEqual({ type: 'failed', id: 2, code: 'EPERM', message: 'EPERM: not permitted' });
  });

  it('takes only well-formed requests and answers', () => {
    expect(isRemoveRequest({ id: 1, path: '/a' })).toBe(true);
    expect(isRemoveRequest({ id: 1, path: '' })).toBe(false);
    expect(isRemoveRequest({ path: '/a' })).toBe(false);
    expect(isRemoveRequest(null)).toBe(false);
    expect(isRemoveMessage({ type: 'done', id: 1 })).toBe(true);
    expect(isRemoveMessage({ type: 'failed', id: 1, message: 'x' })).toBe(true);
    expect(isRemoveMessage({ type: 'done' })).toBe(false);
    expect(isRemoveMessage({ type: 'other', id: 1 })).toBe(false);
  });
});
