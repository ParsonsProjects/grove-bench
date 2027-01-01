import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WebContents } from 'electron';

// Track per-PTY callbacks so tests can trigger them on specific instances
interface MockPty {
  pid: number;
  onData: ReturnType<typeof vi.fn>;
  onExit: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  _onDataCb: ((data: string) => void) | null;
  _onExitCb: ((e: { exitCode: number; signal?: number }) => void) | null;
}

/** All PTY instances created in order. */
const spawnedPtys: MockPty[] = [];

function makeMockPty(): MockPty {
  const p: MockPty = {
    pid: 1000 + spawnedPtys.length,
    _onDataCb: null,
    _onExitCb: null,
    onData: vi.fn((cb: (data: string) => void) => { p._onDataCb = cb; }),
    onExit: vi.fn((cb: (e: { exitCode: number; signal?: number }) => void) => { p._onExitCb = cb; }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    clear: vi.fn(),
  };
  spawnedPtys.push(p);
  return p;
}

vi.mock('node-pty', () => ({
  spawn: vi.fn(() => makeMockPty()),
}));

vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const killDescendants = vi.hoisted(() => vi.fn(async (_pid: number) => [] as number[]));
vi.mock('./process-tree.js', () => ({ killDescendants }));

import { TerminalManager } from './terminal.js';
import * as pty from 'node-pty';

function makeSender(): WebContents {
  return { send: vi.fn(), isDestroyed: vi.fn(() => false) } as unknown as WebContents;
}

const SHELL = { file: 'cmd.exe', args: [] };

/** Helper: get the Nth spawned PTY (0-indexed). */
function ptyAt(n: number): MockPty {
  return spawnedPtys[n];
}

describe('TerminalManager', () => {
  let tm: TerminalManager;
  let sender: WebContents;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    spawnedPtys.length = 0;
    tm = new TerminalManager();
    sender = makeSender();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('open tickets', () => {
    it('keeps one ticket per session until its terminals are killed for a close or delete', async () => {
      const ticket = tm.openTicket('s1');
      expect(tm.openTicket('s1')).toBe(ticket);
      expect(tm.holdsTicket('s1', ticket)).toBe(true);
      expect(tm.holdsTicket('s2', ticket)).toBe(false);

      await tm.killAllForSession('s1');
      expect(tm.holdsTicket('s1', ticket)).toBe(false);
      // Opened again (the thread reopened): a new one, the old one still out.
      expect(tm.holdsTicket('s1', tm.openTicket('s1'))).toBe(true);
      expect(tm.holdsTicket('s1', ticket)).toBe(false);
    });
  });

  describe('a view that opens later', () => {
    const sends = () => vi.mocked(sender.send).mock.calls;

    it('gets what the shell printed so far, once, and none of it after a clear', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      ptyAt(0)._onDataCb!('one\r\n');
      vi.advanceTimersByTime(10);
      ptyAt(0)._onDataCb!('two');
      tm.replay('s1');
      vi.advanceTimersByTime(10);
      expect(sends()).toEqual([['pty:data:s1', 'one\r\n'], ['pty:data:s1', 'one\r\ntwo', true]]);

      tm.clear('s1');
      expect(ptyAt(0).clear).toHaveBeenCalledOnce();
      tm.replay('s1');
      expect(sends().at(-1)).toEqual(['pty:data:s1', '', true]);
    });

    it('gets the end of a long output, from the start of a line', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      for (let i = 0; i < 20_000; i++) ptyAt(0)._onDataCb!(`line ${i} ${'x'.repeat(90)}\r\n`);
      tm.replay('s1');
      const text = sends().at(-1)![1] as string;
      expect(text.length).toBeLessThanOrEqual(500_000);
      expect(text).toMatch(/^line \d+ x/);
      expect(text).toMatch(/line 19999 x+\r\n$/);
    });
  });

  describe('spawn and kill basics', () => {
    it('spawns a PTY and marks session alive', () => {
      expect(tm.spawnPty('s1', '/tmp', sender, SHELL)).toEqual({ ok: true });
      expect(tm.isAlive('s1')).toBe(true);
      expect(pty.spawn).toHaveBeenCalledOnce();
    });

    it("starts the shell with its arguments, and its variables on top of the app's", () => {
      tm.spawnPty('s1', '/tmp', sender, { file: 'bash.exe', args: ['--login'], env: { CHERE_INVOKING: '1' } });
      expect(pty.spawn).toHaveBeenCalledWith('bash.exe', ['--login'], expect.objectContaining({ cwd: '/tmp' }));
      expect(vi.mocked(pty.spawn).mock.calls[0][2].env).toMatchObject({ CHERE_INVOKING: '1', PATH: process.env.PATH });
    });

    it('says why and marks dead when pty.spawn throws', () => {
      vi.mocked(pty.spawn).mockImplementationOnce(() => { throw new Error('fail'); });
      expect(tm.spawnPty('s1', '/tmp', sender, SHELL)).toEqual({ ok: false, error: 'fail' });
      expect(tm.isAlive('s1')).toBe(false);
    });

    it('never says why with nothing', () => {
      vi.mocked(pty.spawn).mockImplementationOnce(() => { throw new Error(''); });
      expect(tm.spawnPty('s1', '/tmp', sender, SHELL)).toEqual({ ok: false, error: 'no reason given' });
      expect(tm.isAlive('s1')).toBe(false);
    });

    it('kill removes session from map', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const killing = tm.killPty('s1');
      expect(tm.isAlive('s1')).toBe(false);
      await killing;
      expect(ptyAt(0).kill).toHaveBeenCalledOnce();
    });

    it('kill takes down processes started from the shell before the shell itself', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      await tm.killPty('s1');
      expect(killDescendants).toHaveBeenCalledWith(ptyAt(0).pid);
      expect(killDescendants.mock.invocationCallOrder[0])
        .toBeLessThan(ptyAt(0).kill.mock.invocationCallOrder[0]);
    });

    it('kill on non-existent session is a no-op', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      await tm.killPty('nope');
      expect(killDescendants).not.toHaveBeenCalled();
      expect(ptyAt(0).kill).not.toHaveBeenCalled();
    });

    it('killAll kills all sessions', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      tm.spawnPty('s2', '/tmp', sender, SHELL);
      await tm.killAll();
      expect(tm.isAlive('s1')).toBe(false);
      expect(tm.isAlive('s2')).toBe(false);
      expect(ptyAt(0).kill).toHaveBeenCalled();
      expect(ptyAt(1).kill).toHaveBeenCalled();
    });
  });

  describe('write and resize', () => {
    it('write forwards to pty', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      tm.write('s1', 'hello');
      expect(ptyAt(0).write).toHaveBeenCalledWith('hello');
    });

    it('write to non-existent session is a no-op', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      tm.write('nope', 'hello');
      expect(ptyAt(0).write).not.toHaveBeenCalled();
    });

    it('resize forwards to pty', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      tm.resize('s1', 120, 40);
      expect(ptyAt(0).resize).toHaveBeenCalledWith(120, 40);
    });
  });

  describe('data buffering and flush', () => {
    it('buffers data and flushes after 8ms', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const p = ptyAt(0);
      p._onDataCb!('chunk1');
      p._onDataCb!('chunk2');

      // Not sent yet
      expect(sender.send as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();

      // Advance past the 8ms flush timer
      vi.advanceTimersByTime(10);

      expect(sender.send as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
        'pty:data:s1',
        'chunk1chunk2',
      );
    });

    it('drops output nobody can receive instead of holding it', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const p = ptyAt(0);
      const isDestroyed = sender.isDestroyed as ReturnType<typeof vi.fn>;
      isDestroyed.mockReturnValue(true);
      p._onDataCb!('dropped');
      vi.advanceTimersByTime(10);

      // If the buffer had kept 'dropped', it would ride along with this.
      isDestroyed.mockReturnValue(false);
      p._onDataCb!('fresh');
      vi.advanceTimersByTime(10);

      expect((sender.send as ReturnType<typeof vi.fn>).mock.calls).toEqual([['pty:data:s1', 'fresh']]);
    });
  });

  describe('onExit sends exit event for active PTY', () => {
    it('sends exit event and removes session', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      expect(tm.isAlive('s1')).toBe(true);

      ptyAt(0)._onExitCb!({ exitCode: 0, signal: undefined });

      expect(tm.isAlive('s1')).toBe(false);
      expect(sender.send as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
        'pty:exit:s1',
        0,
        undefined,
      );
    });
  });

  describe('stale PTY guards (restart scenario)', () => {
    it('killPty removes session before calling kill so sync onExit is guarded', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const p = ptyAt(0);

      // Simulate onExit firing synchronously during kill() (Windows behavior)
      p.kill.mockImplementationOnce(() => {
        p._onExitCb!({ exitCode: -1073741510, signal: undefined });
      });

      const sendBefore = (sender.send as ReturnType<typeof vi.fn>).mock.calls.length;
      await tm.killPty('s1');

      // The exit event should NOT have been sent (session was removed before kill)
      const exitCalls = (sender.send as ReturnType<typeof vi.fn>).mock.calls
        .slice(sendBefore)
        .filter((c: unknown[]) => c[0] === 'pty:exit:s1');
      expect(exitCalls).toHaveLength(0);
      expect(tm.isAlive('s1')).toBe(false);
    });

    it('old PTY onExit after kill+spawn does not delete new session', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const oldPty = ptyAt(0);

      // Kill and spawn new PTY (simulates restart flow: kill + spawn)
      void tm.killPty('s1');
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      expect(tm.isAlive('s1')).toBe(true);
      expect(spawnedPtys).toHaveLength(2);

      // Old PTY's onExit fires asynchronously
      oldPty._onExitCb!({ exitCode: -1073741510, signal: undefined });

      // New session should still be alive
      expect(tm.isAlive('s1')).toBe(true);

      // No exit event should have been sent for the stale PTY
      const exitCalls = (sender.send as ReturnType<typeof vi.fn>).mock.calls
        .filter((c: unknown[]) => c[0] === 'pty:exit:s1');
      expect(exitCalls).toHaveLength(0);
    });

    it('old PTY flush timer does not send data after new PTY replaces it', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const oldPty = ptyAt(0);

      // Old PTY buffers some data
      oldPty._onDataCb!('stale-data');

      // Kill and spawn new PTY before flush fires
      void tm.killPty('s1');
      tm.spawnPty('s1', '/tmp', sender, SHELL);

      // Advance past the 8ms flush timer of the old PTY
      vi.advanceTimersByTime(10);

      // The stale data should NOT have been sent
      const dataCalls = (sender.send as ReturnType<typeof vi.fn>).mock.calls
        .filter((c: unknown[]) => c[0] === 'pty:data:s1' && c[1] === 'stale-data');
      expect(dataCalls).toHaveLength(0);
    });

    it('old PTY onExit does not flush stale buffer after replacement', () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      const oldPty = ptyAt(0);

      // Old PTY buffers data
      oldPty._onDataCb!('stale-buffered');

      // Kill and spawn new PTY
      void tm.killPty('s1');
      tm.spawnPty('s1', '/tmp', sender, SHELL);

      // Old PTY exits
      oldPty._onExitCb!({ exitCode: 0, signal: undefined });

      // Stale buffer should not have been sent
      const dataCalls = (sender.send as ReturnType<typeof vi.fn>).mock.calls
        .filter((c: unknown[]) => c[0] === 'pty:data:s1' && c[1] === 'stale-buffered');
      expect(dataCalls).toHaveLength(0);
    });
  });

  describe('spawnPty kills existing PTY for same session', () => {
    it('auto-kills existing session before spawning new one', async () => {
      tm.spawnPty('s1', '/tmp', sender, SHELL);
      expect(tm.isAlive('s1')).toBe(true);

      // Spawn again with same sessionId
      tm.spawnPty('s1', '/other', sender, SHELL);
      expect(tm.isAlive('s1')).toBe(true);
      expect(spawnedPtys).toHaveLength(2);
      await vi.waitFor(() => expect(ptyAt(0).kill).toHaveBeenCalledOnce());
      expect(killDescendants).toHaveBeenCalledWith(ptyAt(0).pid);
      expect(ptyAt(1).kill).not.toHaveBeenCalled();
    });
  });
});
