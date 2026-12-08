import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockReadFileSync, mockWriteFileSync, mockRenameSync } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockRenameSync: vi.fn(),
}));

vi.mock('node:fs', () => ({
  default: {
    readFileSync: mockReadFileSync,
    writeFileSync: mockWriteFileSync,
    renameSync: mockRenameSync,
    copyFileSync: vi.fn(),
    rmSync: vi.fn(),
  },
}));

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  forgetManagedThread,
  managerOf,
  recordStartedBy,
  requestThreadAction,
  resetManagedThreadsForTest,
  setThreadActionWindow,
  settleThreadAction,
  threadOperationsFor,
  threadState,
  threadTranscript,
  threadsStartedBy,
  type ManagedThreadsDeps,
  type StoredThread,
  type ThreadSource,
} from './managed-threads.js';
import { IPC, type AgentEvent, type SessionStatus } from '../shared/types.js';
import { MANAGED_THREAD_LIMITS, type ThreadAction, type ThreadActionResult } from '../shared/managed-threads.js';

// Simulated disk so writeFileSync -> readFileSync round-trips work.
let disk: string | null;
/** The thread ids the ledger file holds. */
const savedIds = () => Object.keys(JSON.parse(disk ?? '{}') as Record<string, unknown>).sort();

function wireDisk() {
  disk = null;
  const temp = new Map<string, string>();
  mockReadFileSync.mockImplementation(() => {
    if (disk == null) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    return disk;
  });
  mockWriteFileSync.mockImplementation((p: string, data: string) => { temp.set(p, data); });
  mockRenameSync.mockImplementation((from: string) => { disk = temp.get(from) ?? null; temp.delete(from); });
}

beforeEach(() => {
  vi.clearAllMocks();
  wireDisk();
  resetManagedThreadsForTest();
});

// ─── A fake session manager ───

interface FakeSession {
  status: SessionStatus;
  displayName: string | null;
  branch: string;
  repoPath: string;
  agentType: string;
  eventHistory: AgentEvent[];
  pendingPermissions: Map<string, { toolName: string }>;
  pendingElicitations: Map<string, unknown>;
  midTurn: boolean;
}

function session(extra: Partial<FakeSession> = {}): FakeSession {
  return {
    status: 'running', displayName: null, branch: 'b', repoPath: '/repo', agentType: 'claude-code',
    eventHistory: [], pendingPermissions: new Map(), pendingElicitations: new Map(), midTurn: false, ...extra,
  };
}

class FakeSource implements ThreadSource {
  sessions = new Map<string, FakeSession>();
  setups = new Set<string>();
  getSession(id: string) { return this.sessions.get(id) as never; }
  turnState(id: string) {
    const s = this.sessions.get(id);
    return {
      midTurn: !!s?.midTurn,
      pendingPromptIds: s ? [...s.pendingPermissions.keys(), ...(s.pendingElicitations.keys() as Iterable<string>)] : [],
    };
  }
  hasPendingSetup(id: string) { return this.setups.has(id); }
  getEventHistory(id: string) { return this.sessions.get(id)?.eventHistory ?? []; }
  listSessions() { return [...this.sessions.keys()].map((id) => ({ id })); }
}

const MANAGER = { id: 'boss', repoPath: '/repo', branch: 'main-work', displayName: 'Plan the release', agentType: 'claude-code' };

function setup(opts: { act?: (a: ThreadAction) => Promise<ThreadActionResult>; stored?: Record<string, StoredThread>; now?: () => number } = {}) {
  const src = new FakeSource();
  src.sessions.set('boss', session({ displayName: 'Plan the release' }));
  const acted: ThreadAction[] = [];
  let nextId = 0;
  const act = opts.act ?? (async (a: ThreadAction): Promise<ThreadActionResult> => {
    acted.push(a);
    if (a.kind === 'start') {
      const id = `kid${++nextId}`;
      src.setups.add(id);
      return { ok: true, id };
    }
    return { ok: true };
  });
  const deps: ManagedThreadsDeps = {
    sessions: src,
    stored: async (id) => opts.stored?.[id],
    projects: async () => ['/repo', '/work/other'],
    agents: () => [{ id: 'claude-code', displayName: 'Claude Code' }, { id: 'gemini', displayName: 'Gemini CLI' }],
    act: async (a) => { const r = await act(a); if (opts.act) acted.push(a); return r; },
    now: opts.now,
    pause: async () => {},
  };
  return { src, acted, ops: threadOperationsFor(MANAGER, deps) };
}

// ─── Who started which thread ───

describe('who started which thread', () => {
  it('records, lists and saves it', () => {
    recordStartedBy('a', 'boss', 1);
    recordStartedBy('b', 'boss', 2);
    recordStartedBy('c', 'other', 3);
    expect(managerOf('a')).toBe('boss');
    expect(managerOf('zzz')).toBeNull();
    expect(threadsStartedBy('boss')).toEqual(['a', 'b']);
    expect(JSON.parse(disk!)).toEqual({ a: { managerId: 'boss', at: 1 }, b: { managerId: 'boss', at: 2 }, c: { managerId: 'other', at: 3 } });
  });

  it('reads it back after a restart', () => {
    recordStartedBy('a', 'boss', 1);
    resetManagedThreadsForTest();
    expect(managerOf('a')).toBe('boss');
  });

  it('forgets a deleted thread, as a child and as a manager', () => {
    recordStartedBy('a', 'boss');
    recordStartedBy('b', 'a');
    recordStartedBy('c', 'other');
    forgetManagedThread('a');
    expect(managerOf('a')).toBeNull();
    expect(managerOf('b')).toBeNull();
    expect(managerOf('c')).toBe('other');
    expect(savedIds()).toEqual(['c']);
  });

  it("doesn't save over a file it couldn't read", () => {
    disk = JSON.stringify({ old: { managerId: 'boss', at: 1 } });
    mockReadFileSync.mockImplementation(() => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); });
    recordStartedBy('new', 'boss', 2);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(managerOf('new')).toBe('boss');
    // Readable again: what was saved and what this run recorded both stay.
    wireDiskKeeping(JSON.stringify({ old: { managerId: 'boss', at: 1 } }));
    recordStartedBy('newer', 'boss', 3);
    expect(savedIds()).toEqual(['new', 'newer', 'old']);
  });

  it('ignores entries that are not records', () => {
    disk = JSON.stringify({ good: { managerId: 'boss', at: 1 }, bad: { managerId: 3 }, worse: null });
    expect(threadsStartedBy('boss')).toEqual(['good']);
  });
});

function wireDiskKeeping(content: string) {
  wireDisk();
  disk = content;
}

// ─── Asking the window ───

describe('requestThreadAction', () => {
  it('says so when there is no window', async () => {
    expect(await requestThreadAction({ kind: 'stop', id: 'a' })).toEqual({ ok: false, error: expect.stringContaining('no window') });
  });

  it("sends the action to the window and resolves with the window's answer", async () => {
    const send = vi.fn();
    setThreadActionWindow(() => ({ isDestroyed: () => false, webContents: { send } }) as never);
    const pending = requestThreadAction({ kind: 'close', id: 'a' });
    expect(send).toHaveBeenCalledWith(IPC.THREAD_ACTION, expect.any(String), { kind: 'close', id: 'a' });
    settleThreadAction(send.mock.calls[0][1], { ok: true, id: 'x', extra: 1 });
    expect(await pending).toEqual({ ok: true, id: 'x' });
  });

  it('reads an answer without a reason as a failure', async () => {
    const send = vi.fn();
    setThreadActionWindow(() => ({ isDestroyed: () => false, webContents: { send } }) as never);
    const pending = requestThreadAction({ kind: 'close', id: 'a' });
    settleThreadAction(send.mock.calls[0][1], { nonsense: true });
    expect(await pending).toEqual({ ok: false, error: expect.any(String) });
  });

  it('gives up on a window that never answers', async () => {
    vi.useFakeTimers();
    try {
      setThreadActionWindow(() => ({ isDestroyed: () => false, webContents: { send: vi.fn() } }) as never);
      const pending = requestThreadAction({ kind: 'close', id: 'a' }, 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toEqual({ ok: false, error: expect.stringContaining('didn\'t answer within 5 seconds') });
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── What a thread is doing ───

describe('threadState', () => {
  it('reads closed, starting, failed, asleep and idle', () => {
    const src = new FakeSource();
    expect(threadState('gone', src, 0).state).toBe('closed');
    src.setups.add('new');
    expect(threadState('new', src, 0).state).toBe('starting');
    src.sessions.set('bad', session({ status: 'error' }));
    expect(threadState('bad', src, 0).state).toBe('failed');
    src.sessions.set('ended', session({ status: 'stopped' }));
    expect(threadState('ended', src, 0).state).toBe('closed');
    src.sessions.set('nap', session({ status: 'sleeping' }));
    expect(threadState('nap', src, 0).state).toBe('asleep');
    src.sessions.set('free', session());
    expect(threadState('free', src, 0).state).toBe('idle');
    // Main says starting until a prompt reaches some agents: idle without one on its way.
    src.sessions.set('fresh', session({ status: 'starting' }));
    expect(threadState('fresh', src, 0).state).toBe('idle');
  });

  it('says what a thread waiting on the user waits for', () => {
    const src = new FakeSource();
    src.sessions.set('a', session({ pendingPermissions: new Map([['r1', { toolName: 'Bash' }]]) }));
    expect(threadState('a', src, 0)).toEqual({ state: 'needs-you', waitingOn: 'permission to use Bash' });
    src.sessions.set('b', session({ pendingPermissions: new Map([['r1', { toolName: 'AskUserQuestion' }]]) }));
    expect(threadState('b', src, 0).waitingOn).toBe('an answer to a question it asked');
    src.sessions.set('c', session({ midTurn: true, pendingElicitations: new Map([['e1', {}]]) }));
    expect(threadState('c', src, 0).state).toBe('needs-you');
  });

  it('counts a thread as working mid-turn', () => {
    const src = new FakeSource();
    src.sessions.set('a', session({ midTurn: true }));
    expect(threadState('a', src, 0).state).toBe('working');
  });
});

// ─── What a thread reads of another ───

describe('threadTranscript', () => {
  const events: AgentEvent[] = [
    { type: 'user_message', text: 'Fix the login bug', uuid: 'u1' },
    { type: 'assistant_text', text: 'Looking at it.', uuid: 'a1' },
    { type: 'assistant_tool_use', toolName: 'Edit', toolInput: { file_path: 'src/login.ts', old_string: 'a', new_string: 'b' }, toolUseId: 't1', uuid: 'a2', toolCategory: 'edit' },
    { type: 'assistant_text', text: 'Subagent noise', uuid: 'a3', parentToolUseId: 'agent1' },
    { type: 'assistant_text', text: 'Fixed in src/login.ts.', uuid: 'a4' },
    { type: 'result', subtype: 'success', isError: false },
    { type: 'user_message', text: 'Now add a test', uuid: 'u2' },
    { type: 'error', message: 'Overloaded' },
  ];

  it('keeps prompts, replies and failures, oldest first, and the files changed', () => {
    const { transcript, filesChanged } = threadTranscript(events, 10);
    expect(transcript).toBe([
      'Prompt: Fix the login bug',
      'Reply: Looking at it.\nFixed in src/login.ts.',
      'Prompt: Now add a test',
      '(Error: Overloaded)',
    ].join('\n\n'));
    expect(filesChanged).toEqual(['src/login.ts']);
  });

  it('shows only the latest messages, saying how many are left out', () => {
    expect(threadTranscript(events, 2).transcript).toBe('[2 earlier messages not shown]\n\nPrompt: Now add a test\n\n(Error: Overloaded)');
  });

  it('says when there is nothing yet', () => {
    expect(threadTranscript([], 4).transcript).toBe('(no messages yet)');
  });
});

// ─── A thread's view of the others ───

describe('threadOperationsFor', () => {
  describe('list', () => {
    it("lists open threads, this thread's first, never itself, and closed ones only when asked", async () => {
      const { src, ops } = setup({ stored: { gone: { repoPath: '/repo', branch: 'old', lastActiveAt: 5 } } });
      src.sessions.set('mine', session({ displayName: 'Docs' }));
      src.sessions.set('theirs', session({ repoPath: '/work/other', midTurn: true }));
      recordStartedBy('mine', 'boss');
      recordStartedBy('gone', 'boss');
      const all = await ops.list({});
      expect(all.map((t) => [t.id, t.mine, t.state])).toEqual([['mine', true, 'idle'], ['theirs', false, 'working']]);
      expect(all[0]).toMatchObject({ name: 'Docs', agent: 'Claude Code', startedBy: 'boss' });
      expect((await ops.list({ mine: true })).map((t) => t.id)).toEqual(['mine']);
      expect((await ops.list({ includeClosed: true })).map((t) => t.id)).toEqual(['mine', 'gone', 'theirs']);
      expect((await ops.list({ project: 'other' })).map((t) => t.id)).toEqual(['theirs']);
    });
  });

  describe('read', () => {
    it('reads any thread', async () => {
      const { src, ops } = setup();
      src.sessions.set('theirs', session({ eventHistory: [{ type: 'user_message', text: 'Hi', uuid: 'u' }] }));
      const reading = await ops.read('theirs', {});
      expect(reading.thread).toMatchObject({ id: 'theirs', mine: false });
      expect(reading.transcript).toBe('Prompt: Hi');
    });

    it('refuses a thread that is not there', async () => {
      const { ops } = setup();
      await expect(ops.read('nope', {})).rejects.toThrow('There is no thread nope');
    });
  });

  describe('start', () => {
    it('asks the window to start it, marked as from this thread, and records it', async () => {
      const { acted, ops } = setup();
      const t = await ops.start({ message: 'Write the docs', agent: 'gemini cli', branch: 'docs', mode: 'plan' });
      expect(acted).toEqual([{
        kind: 'start', managerId: 'boss', repoPath: '/repo', agentId: 'gemini', mode: 'plan',
        start: { kind: 'new', branchName: 'docs' },
        text: expect.stringMatching(/^\[Grove Bench: thread "Plan the release" \(boss\) started this thread\..*\]\n\nWrite the docs$/),
      }]);
      expect(t).toMatchObject({ id: 'kid1', state: 'starting', mine: true, repoPath: '/repo' });
      expect(managerOf('kid1')).toBe('boss');
    });

    it("starts on this thread's agent in another project's folder when asked", async () => {
      const { acted, ops } = setup();
      await ops.start({ message: 'Go', project: 'other', projectFolder: true });
      expect(acted[0]).toMatchObject({ repoPath: '/work/other', agentId: 'claude-code', start: { kind: 'folder' } });
    });

    it('refuses an agent it has no such name for', async () => {
      const { acted, ops } = setup();
      await expect(ops.start({ message: 'Go', agent: 'Codex' })).rejects.toThrow('There is no agent "Codex". The agents are: Claude Code (claude-code), Gemini CLI (gemini).');
      expect(acted).toEqual([]);
    });

    it("refuses for a thread another thread started", async () => {
      recordStartedBy('boss', 'grandboss');
      const { acted, ops } = setup();
      await expect(ops.start({ message: 'Go' })).rejects.toThrow("can't start threads of its own");
      expect(acted).toEqual([]);
    });

    it('refuses past the cap of open threads, counting only open ones', async () => {
      const { src, ops } = setup();
      for (let i = 0; i < MANAGED_THREAD_LIMITS.openPerManager; i++) {
        src.sessions.set(`k${i}`, session());
        recordStartedBy(`k${i}`, 'boss');
      }
      await expect(ops.start({ message: 'Go' })).rejects.toThrow(`already has ${MANAGED_THREAD_LIMITS.openPerManager} open threads`);
      src.sessions.set('k0', session({ status: 'stopped' }));
      await expect(ops.start({ message: 'Go' })).resolves.toMatchObject({ id: 'kid1' });
    });

    it('counts starts under way, so ones made at once stop at the cap', async () => {
      const { src, acted, ops } = setup();
      for (let i = 0; i < MANAGED_THREAD_LIMITS.openPerManager - 2; i++) {
        src.sessions.set(`k${i}`, session());
        recordStartedBy(`k${i}`, 'boss');
      }
      const results = await Promise.allSettled([1, 2, 3, 4].map(() => ops.start({ message: 'Go' })));
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'rejected']);
      expect(String((results[2] as PromiseRejectedResult).reason)).toContain('or is starting');
      expect(acted).toHaveLength(2);
    });

    it('refuses an empty or overlong message', async () => {
      const { ops } = setup();
      await expect(ops.start({ message: '  ' })).rejects.toThrow('Give the new thread a message');
      await expect(ops.start({ message: 'x'.repeat(MANAGED_THREAD_LIMITS.messageChars + 1) })).rejects.toThrow('is the most');
    });

    it("passes on the window's refusal", async () => {
      const { ops } = setup({ act: async () => ({ ok: false, error: 'It didn\'t start: its project was removed.' }) });
      await expect(ops.start({ message: 'Go' })).rejects.toThrow('its project was removed');
    });
  });

  describe('changing a thread', () => {
    it("refuses a thread this one didn't start, and itself", async () => {
      const { src, acted, ops } = setup();
      src.sessions.set('theirs', session());
      for (const change of [ops.message('theirs', 'hi'), ops.stop('theirs'), ops.close('theirs'), ops.sleep('theirs'), ops.delete('theirs')]) {
        await expect(change).rejects.toThrow("wasn't started by this thread");
      }
      await expect(ops.close('boss')).rejects.toThrow("can't close itself");
      expect(acted).toEqual([]);
    });

    it('messages an idle thread, marked as from this thread, and counts it as working until its turn is done', async () => {
      let now = 1_000;
      const { src, acted, ops } = setup({ now: () => now });
      src.sessions.set('kid', session({ eventHistory: [{ type: 'user_message', text: 'first', at: 10 }] }));
      recordStartedBy('kid', 'boss');
      const t = await ops.message('kid', 'Now the tests');
      expect(acted).toEqual([{ kind: 'message', id: 'kid', text: expect.stringMatching(/^\[Grove Bench: from thread "Plan the release" \(boss\), which started this thread\..*\]\n\nNow the tests$/) }]);
      // The window has it; main's history doesn't yet.
      expect(t.state).toBe('working');
      // In the history and mid-turn, then done.
      now = 2_000;
      src.sessions.get('kid')!.eventHistory.push({ type: 'user_message', text: 'Now the tests', at: 1_500 });
      src.sessions.get('kid')!.midTurn = true;
      expect((await ops.read('kid', {})).thread.state).toBe('working');
      src.sessions.get('kid')!.midTurn = false;
      expect((await ops.read('kid', {})).thread.state).toBe('idle');
    });

    it("stops counting a message that never arrived", async () => {
      let now = 1_000;
      const { src, ops } = setup({ now: () => now });
      src.sessions.set('kid', session());
      recordStartedBy('kid', 'boss');
      await ops.message('kid', 'Hello');
      now += 119_000;
      expect((await ops.read('kid', {})).thread.state).toBe('working');
      now += 2_000;
      expect((await ops.read('kid', {})).thread.state).toBe('idle');
    });

    it('refuses to message a busy, waiting or closed thread', async () => {
      const { src, ops } = setup();
      for (const [id, s] of [['busy', session({ midTurn: true })], ['asks', session({ pendingPermissions: new Map([['r', { toolName: 'Bash' }]]) })], ['shut', session({ status: 'stopped' })]] as const) {
        src.sessions.set(id, s);
        recordStartedBy(id, 'boss');
      }
      await expect(ops.message('busy', 'hi')).rejects.toThrow('Wait for it (thread_wait)');
      await expect(ops.message('asks', 'hi')).rejects.toThrow('waiting on the user for permission to use Bash');
      await expect(ops.message('shut', 'hi')).rejects.toThrow("is closed, so it can't take a message");
    });

    it('stops only a working thread, sleeps only an idle one, closes only an open one', async () => {
      const { src, acted, ops } = setup();
      src.sessions.set('kid', session());
      recordStartedBy('kid', 'boss');
      await expect(ops.stop('kid')).rejects.toThrow("isn't running a turn");
      await ops.sleep('kid');
      src.sessions.get('kid')!.midTurn = true;
      await expect(ops.sleep('kid')).rejects.toThrow('Only an idle thread');
      await ops.stop('kid');
      await ops.close('kid');
      src.sessions.get('kid')!.status = 'stopped';
      await expect(ops.close('kid')).rejects.toThrow('already closed');
      expect(acted.map((a) => a.kind)).toEqual(['sleep', 'stop', 'close']);
    });

    it('deletes one and forgets it', async () => {
      const { src, acted, ops } = setup();
      src.sessions.set('kid', session());
      recordStartedBy('kid', 'boss');
      await ops.delete('kid');
      expect(acted).toEqual([{ kind: 'delete', id: 'kid' }]);
      expect(managerOf('kid')).toBeNull();
    });
  });

  describe('wait', () => {
    it("waits for this thread's working ones until one stops", async () => {
      const { src } = setup();
      src.sessions.set('a', session({ midTurn: true }));
      src.sessions.set('b', session({ midTurn: true }));
      src.sessions.set('idle', session());
      for (const id of ['a', 'b', 'idle']) recordStartedBy(id, 'boss');
      let polls = 0;
      const deps = { pause: async () => { if (++polls === 2) src.sessions.get('b')!.midTurn = false; } };
      const waiting = threadOperationsFor(MANAGER, { ...depsOf(src), ...deps });
      const { threads, timedOut } = await waiting.wait(undefined, { timeoutMs: 60_000 });
      expect(timedOut).toBe(false);
      expect(threads.map((t) => [t.id, t.state])).toEqual([['a', 'working'], ['b', 'idle']]);
    });

    it('with all, waits for every one, but returns at once for one needing the user', async () => {
      const src = new FakeSource();
      src.sessions.set('boss', session());
      src.sessions.set('a', session({ midTurn: true }));
      src.sessions.set('b', session({ midTurn: true }));
      let polls = 0;
      const ops = threadOperationsFor(MANAGER, {
        ...depsOf(src),
        pause: async () => {
          polls++;
          if (polls === 1) src.sessions.get('a')!.midTurn = false;
          if (polls === 2) src.sessions.get('b')!.pendingPermissions.set('r', { toolName: 'Bash' });
        },
      });
      const { threads } = await ops.wait(['a', 'b'], { all: true, timeoutMs: 60_000 });
      expect(polls).toBe(2);
      expect(threads.map((t) => t.state)).toEqual(['idle', 'needs-you']);
    });

    it('times out', async () => {
      let now = 0;
      const src = new FakeSource();
      src.sessions.set('a', session({ midTurn: true }));
      const ops = threadOperationsFor(MANAGER, { ...depsOf(src), now: () => now, pause: async (ms) => { now += ms; } });
      const result = await ops.wait(['a'], { timeoutMs: 3_000 });
      expect(result).toMatchObject({ timedOut: true, threads: [{ id: 'a', state: 'working' }] });
      expect(now).toBe(3_000);
    });

    it('stops when the call is cancelled', async () => {
      const src = new FakeSource();
      src.sessions.set('a', session({ midTurn: true }));
      const ops = threadOperationsFor(MANAGER, { ...depsOf(src), pause: undefined });
      const abort = new AbortController();
      const waiting = ops.wait(['a'], { timeoutMs: 60_000, signal: abort.signal });
      abort.abort();
      await expect(waiting).rejects.toThrow('Stopped before any of them finished');
    });

    it('returns at once with nothing working', async () => {
      const { src, ops } = setup();
      src.sessions.set('idle', session());
      recordStartedBy('idle', 'boss');
      expect(await ops.wait(undefined, { timeoutMs: 60_000 })).toEqual({ timedOut: false, threads: [expect.objectContaining({ id: 'idle', state: 'idle' })] });
    });

    it('refuses a thread that is not there', async () => {
      const { ops } = setup();
      await expect(ops.wait(['nope'], { timeoutMs: 1 })).rejects.toThrow('There is no thread nope');
    });
  });
});

function depsOf(src: ThreadSource): ManagedThreadsDeps {
  return {
    sessions: src,
    stored: async () => undefined,
    projects: async () => ['/repo'],
    agents: () => [{ id: 'claude-code', displayName: 'Claude Code' }],
    act: async () => ({ ok: true }),
  };
}
