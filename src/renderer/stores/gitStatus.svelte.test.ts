import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { gitStatusStore } from './gitStatus.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import type { GitStatusResult } from '../../shared/types.js';

beforeEach(() => {
  vi.clearAllMocks();
  // Drop results a test queued but didn't use, so they can't reach the next
  // test (CI runs them in a random order). Each keeps its default.
  mockGroveBench.getGitStatus.mockReset();
  mockGroveBench.getDefaultBranch.mockReset();
  gitStatusStore.statusBySession = {};
  // The throttle and scheduled refreshes run on the test's clock.
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

describe('gitStatusStore — per-session refresh suppression', () => {
  it('suppresses refresh only for the suppressed session', async () => {
    gitStatusStore.suppressRefresh('A');

    await gitStatusStore.refresh('A');
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalled();

    // A different session is unaffected by A's suppression.
    await gitStatusStore.refresh('B');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('B', { scope: 'working', base: 'main' });
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1);
  });

  it('checks for a branch switch alongside the status, but not while suppressed', async () => {
    gitStatusStore.suppressRefresh('branch-sync');
    await gitStatusStore.refresh('branch-sync');
    expect(mockGroveBench.syncBranch).not.toHaveBeenCalled();

    gitStatusStore.unsuppressRefresh('branch-sync');
    await gitStatusStore.refresh('branch-sync');
    expect(mockGroveBench.syncBranch).toHaveBeenCalledWith('branch-sync');
  });

  it('resumes refreshing after unsuppress', async () => {
    gitStatusStore.suppressRefresh('C');
    gitStatusStore.unsuppressRefresh('C');

    await gitStatusStore.refresh('C');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('C', { scope: 'working', base: 'main' });
  });

  it('concurrent suppression of one session does not leak to another', async () => {
    // Models the startup race: two panes suppress independently; ending one
    // must not un-suppress the other.
    gitStatusStore.suppressRefresh('D');
    gitStatusStore.suppressRefresh('E');
    gitStatusStore.unsuppressRefresh('D'); // D's pane finished replay first

    await gitStatusStore.refresh('E');
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalled(); // E still suppressed

    await gitStatusStore.refresh('D');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('D', { scope: 'working', base: 'main' });
  });

  it('clear() drops a session from the suppression set', async () => {
    gitStatusStore.suppressRefresh('F');
    gitStatusStore.clear('F');

    await gitStatusStore.refresh('F');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('F', { scope: 'working', base: 'main' });
  });
});

describe('gitStatusStore — overlapping refreshes', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }
  const entry = (filePath: string): GitStatusResult => ({ entries: [{ filePath, status: 'modified', staged: false }] });

  it('keeps the newer scope\'s result when an older, slower one lands after it', async () => {
    const slowBranch = deferred<GitStatusResult>();
    mockGroveBench.getGitStatus
      .mockReturnValueOnce(slowBranch.promise)
      .mockResolvedValueOnce(entry('uncommitted.ts'));

    const branch = gitStatusStore.setScope('race', 'branch');
    await vi.waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1));
    await gitStatusStore.setScope('race', 'working');
    expect(gitStatusStore.getStatus('race').entries[0].filePath).toBe('uncommitted.ts');
    expect(gitStatusStore.isLoading('race')).toBe(false);

    slowBranch.resolve(entry('committed-on-branch.ts'));
    await branch;
    expect(gitStatusStore.getStatus('race').entries[0].filePath).toBe('uncommitted.ts');
    gitStatusStore.clear('race');
  });

  it('settles a reload with what git says after it was asked, not with a read already out', async () => {
    const before = deferred<GitStatusResult>();
    mockGroveBench.getGitStatus.mockReturnValueOnce(before.promise);
    const first = gitStatusStore.reload('asked');
    await vi.advanceTimersByTimeAsync(0);
    const after = deferred<GitStatusResult>();
    mockGroveBench.getGitStatus.mockReturnValueOnce(after.promise);
    const second = gitStatusStore.reload('asked');
    // One asked before that read has begun is the same one.
    const third = gitStatusStore.reload('asked');
    await vi.advanceTimersByTimeAsync(0);
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(2);

    // An answer that comes while a later read is out is shown until then.
    before.resolve(entry('before.ts'));
    expect(await first).toMatchObject(entry('before.ts'));
    expect(gitStatusStore.getStatus('asked')).toMatchObject(entry('before.ts'));
    expect(gitStatusStore.isLoading('asked')).toBe(true);
    after.resolve(entry('after.ts'));
    expect(await second).toMatchObject(entry('after.ts'));
    expect(await third).toMatchObject(entry('after.ts'));
    expect(gitStatusStore.isLoading('asked')).toBe(false);
    gitStatusStore.clear('asked');
  });

  it('drops a result for a conversation cleared while it was loading', async () => {
    const slow = deferred<GitStatusResult>();
    mockGroveBench.getGitStatus.mockReturnValueOnce(slow.promise);
    const pending = gitStatusStore.refresh('gone');
    // It looks up its base first: clear once the fetch is out.
    await vi.waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('gone', { scope: 'working', base: 'main' }));
    gitStatusStore.clear('gone');
    slow.resolve(entry('x.ts'));
    await pending;
    expect(gitStatusStore.statusBySession).not.toHaveProperty('gone');
    expect(gitStatusStore.loadingBySession).not.toHaveProperty('gone');
  });
});

describe('gitStatusStore: what it compares with, and which tab it shows', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }
  const listed = (...ids: string[]) => {
    sessionStore.sessions = ids.map((id) => ({ id, branch: 'feat', repoPath: '/repo', status: 'running' })) as never;
  };
  let prBase: Record<string, string> = {};
  let savedBase = '';

  beforeEach(() => {
    prBase = {};
    gitStatusStore.setPrBaseSource((id) => prBase[id]);
    savedBase = settingsStore.current.defaultBaseBranch;
    settingsStore.current = { ...settingsStore.current, defaultBaseBranch: '' };
  });

  afterEach(() => {
    // Put back what these tests change: the others compare against the
    // default branch the store falls back to, and CI shuffles the order.
    settingsStore.current = { ...settingsStore.current, defaultBaseBranch: savedBase };
    gitStatusStore.setPrBaseSource(() => undefined);
    sessionStore.sessions = [];
    for (const id of ['fresh', 'picked', 'empty', 'pr', 'setting', 'chosen', 'open']) gitStatusStore.clear(id);
  });

  it("looks up the repo's default branch once", async () => {
    listed('fresh');
    const lookup = deferred<string>();
    mockGroveBench.getDefaultBranch.mockReturnValueOnce(lookup.promise);
    const first = gitStatusStore.refresh('fresh');
    gitStatusStore.scheduleRefresh('fresh', 0);
    await vi.advanceTimersByTimeAsync(5);
    lookup.resolve('develop');
    await first;
    await vi.advanceTimersByTimeAsync(5);

    expect(mockGroveBench.getDefaultBranch).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.getDefaultBranch).toHaveBeenCalledWith('/repo');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('fresh', { scope: 'working', base: 'develop' });
    expect(gitStatusStore.getStatus('fresh')).toMatchObject({ scope: 'working', base: 'develop' });
  });

  it("says why when git can't say what the default branch is, and asks again on the next read", async () => {
    listed('fresh');
    mockGroveBench.getDefaultBranch.mockRejectedValueOnce(new Error("Error invoking remote method 'branch:default': Error: git was still reading after 5 minutes"));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    gitStatusStore.opened('fresh');
    await vi.advanceTimersByTimeAsync(5);
    expect(gitStatusStore.getStatus('fresh')).toMatchObject({ entries: [], error: 'git was still reading after 5 minutes' });
    expect(gitStatusStore.getEntries('fresh')).toEqual([]);
    expect(gitStatusStore.isLoading('fresh')).toBe(false);
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalled();

    mockGroveBench.getDefaultBranch.mockResolvedValueOnce('develop');
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [] });
    await gitStatusStore.reload('fresh');
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('fresh', { scope: 'working', base: 'develop', waiting: true });
    expect(gitStatusStore.getStatus('fresh').error).toBeUndefined();
  });

  it('keeps a tab picked while the base was being looked up', async () => {
    listed('picked');
    const lookup = deferred<string>();
    mockGroveBench.getDefaultBranch.mockReturnValueOnce(lookup.promise);
    gitStatusStore.opened('picked');
    const pick = gitStatusStore.setScope('picked', 'branch');
    lookup.resolve('main');
    await pick;

    expect(gitStatusStore.getScope('picked')).toEqual({ scope: 'branch' });
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledExactlyOnceWith('picked', { scope: 'branch', base: 'main', waiting: true });
  });

  it('says when someone waits on a read, and not when it only keeps the list current', async () => {
    listed('watched');
    const waiting = () => mockGroveBench.getGitStatus.mock.calls.map((call: unknown[]) => (call[1] as { waiting?: boolean }).waiting === true);
    gitStatusStore.opened('watched');
    await vi.advanceTimersByTimeAsync(5);
    gitStatusStore.scheduleRefresh('watched');
    await vi.advanceTimersByTimeAsync(1000);
    await gitStatusStore.refresh('watched');
    expect(waiting()).toEqual([true, false, false]);
    await gitStatusStore.reload('watched');
    await gitStatusStore.stageFile('watched', 'a.ts');
    await vi.advanceTimersByTimeAsync(1000);
    expect(waiting()).toEqual([true, false, false, true, true]);
    gitStatusStore.clear('watched');
  });

  describe('opened', () => {
    /** How many files each tab has; each lists one named after it. */
    const counts = (committed: number, uncommitted: number) => mockGroveBench.getGitStatus.mockImplementation((async (_id: string, opts?: { scope?: string }) => ({
      entries: [{ filePath: `${opts?.scope}.ts`, status: 'modified', staged: false }], committed, uncommitted,
    })) as never);
    const shown = () => gitStatusStore.getEntries('open')?.map((e) => e.filePath);

    it('shows the tab with something in it, before a status was read or after', async () => {
      counts(2, 0);
      gitStatusStore.opened('open');
      await vi.waitFor(() => expect(shown()).toEqual(['branch.ts']));
      expect(gitStatusStore.getScope('open')).toEqual({ scope: 'branch', auto: true });

      // Edited again, and the tab opened again.
      counts(2, 1);
      await gitStatusStore.reload('open');
      expect(shown()).toEqual(['branch.ts']);
      gitStatusStore.opened('open');
      expect(gitStatusStore.getScope('open').scope).toBe('working');
      expect(shown()).toBeUndefined();
      await vi.waitFor(() => expect(shown()).toEqual(['working.ts']));

      // An open pull request is what Committed shows.
      prBase.open = 'main';
      gitStatusStore.opened('open');
      expect(gitStatusStore.getScope('open').scope).toBe('branch');
    });

    it('never moves once open, but for a tab that turns out empty when read', async () => {
      counts(0, 1);
      await gitStatusStore.refresh('open');
      counts(1, 0);
      // Committed since, which the read on opening finds.
      await vi.advanceTimersByTimeAsync(510);
      gitStatusStore.opened('open');
      expect(gitStatusStore.getScope('open').scope).toBe('working');
      await vi.waitFor(() => expect(shown()).toEqual(['branch.ts']));

      counts(0, 3);
      await gitStatusStore.reload('open');
      expect(gitStatusStore.getScope('open').scope).toBe('branch');
    });

    it('leaves a tab the user picked', async () => {
      counts(0, 1);
      await gitStatusStore.setScope('open', 'branch');
      gitStatusStore.opened('open');
      await gitStatusStore.reload('open');
      expect(gitStatusStore.getScope('open')).toEqual({ scope: 'branch' });
    });
  });

  it('compares against the open PR\'s base, and follows it when it changes', async () => {
    prBase.pr = 'release/1.2';
    await gitStatusStore.refresh('pr');
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('pr', { scope: 'working', base: 'release/1.2', asPr: true });

    prBase.pr = 'main';
    gitStatusStore.prBaseChanged('pr');
    await vi.advanceTimersByTimeAsync(350);
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('pr', { scope: 'working', base: 'main', asPr: true });
  });

  it('picks up a new default base from Settings', async () => {
    await gitStatusStore.refresh('setting');
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('setting', { scope: 'working', base: 'main' });

    settingsStore.current = { ...settingsStore.current, defaultBaseBranch: 'develop' };
    gitStatusStore.scheduleRefresh('setting', 0);
    await vi.advanceTimersByTimeAsync(5);
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('setting', { scope: 'working', base: 'develop' });
  });

  it("compares with the project's own base branch, for the thread's project and a linked one", async () => {
    const before = sessionStore.sessions;
    sessionStore.sessions = [{ id: 'own', repoPath: '/a' }] as unknown as typeof sessionStore.sessions;
    settingsStore.current = { ...settingsStore.current, defaultBaseBranch: 'develop', projectSettings: { '/a': { baseBranch: 'next' }, '/b': { baseBranch: 'trunk' } } };
    try {
      await gitStatusStore.refresh('own');
      expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('own', { scope: 'working', base: 'next' });
      await gitStatusStore.refresh(checkoutId('own', '/b'));
      expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('own', { scope: 'working', base: 'trunk', linkedRepo: '/b' });
      // One without: its default branch, which its branch was made from, not
      // the base for every project.
      await gitStatusStore.refresh(checkoutId('own', '/c'));
      expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('own', { scope: 'working', base: 'main', linkedRepo: '/c' });
    } finally {
      sessionStore.sessions = before;
      settingsStore.current = { ...settingsStore.current, projectSettings: {} };
    }
  });

  it("follows the open PR's base in a tab the user picked too, and stays on it when that can't be read", async () => {
    await gitStatusStore.setScope('chosen', 'branch');
    prBase.chosen = 'release/1.2';
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [], scopeError: 'No merge base with release/1.2' });
    await gitStatusStore.reload('chosen');

    expect(gitStatusStore.getScope('chosen')).toEqual({ scope: 'branch' });
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('chosen', { scope: 'branch', base: 'release/1.2', asPr: true, waiting: true });
  });
});

describe('gitStatusStore — revertFile', () => {
  it('refreshes the list even when the revert fails, as it may be half done', async () => {
    const refresh = vi.spyOn(gitStatusStore, 'scheduleRefresh').mockImplementation(() => {});
    mockGroveBench.revertFile.mockRejectedValueOnce(new Error('rm failed'));
    await expect(gitStatusStore.revertFile('s', 'b.ts', true, 'a.ts', false, ['h'])).rejects.toThrow('rm failed');
    expect(mockGroveBench.revertFile).toHaveBeenCalledWith('s', 'b.ts', true, 'a.ts', false, ['h']);
    expect(refresh).toHaveBeenCalledWith('s', 100);
    refresh.mockRestore();
  });
});

describe('gitStatusStore — clear', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  it('drops a refresh still in flight, even once a new one has started', async () => {
    const id = 'cleared';
    const working = () => { gitStatusStore.scopeBySession = { ...gitStatusStore.scopeBySession, [id]: { scope: 'working' } }; };
    working();
    const stale = deferred<GitStatusResult>();
    mockGroveBench.getGitStatus.mockReturnValueOnce(stale.promise);
    const first = gitStatusStore.refresh(id);
    await vi.waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1));

    gitStatusStore.clear(id);
    working();
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [] });
    await gitStatusStore.refresh(id);
    stale.resolve({ entries: [{ filePath: 'old.ts', status: 'modified', staged: false }] });
    await first;

    expect(gitStatusStore.statusBySession[id]?.entries).toEqual([]);
    gitStatusStore.clear(id);
  });
});

describe('gitStatusStore — continue or abort', () => {
  afterEach(() => gitStatusStore.clear('op'));

  it('reloads the status before it settles, in place of a refresh already scheduled', async () => {
    gitStatusStore.scopeBySession = { op: { scope: 'working' } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
    // The last file marked resolved scheduled one.
    gitStatusStore.scheduleRefresh('op', 100);
    await gitStatusStore.continueOperation('op', 'rebase');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1);

    // Left to run, it would start another, which could overtake this one.
    await vi.advanceTimersByTimeAsync(150);
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1);
  });
});

describe('gitStatusStore — back in the window', () => {
  it('reads the status of the thread on screen again, if it runs on git', () => {
    let focused = () => {};
    mockGroveBench.onWindowFocus.mockImplementation(((callback: () => void) => {
      focused = callback;
      return () => { focused = () => {}; };
    }) as never);
    const refresh = vi.spyOn(gitStatusStore, 'refresh').mockResolvedValue(undefined);
    sessionStore.sessions = [
      { id: 'with-git', branch: 'feat', repoPath: '/repo', status: 'running' },
      { id: 'no-git', branch: '', repoPath: '/notes', status: 'running', noGit: true },
    ] as never;
    let onScreen: string | null = 'with-git';
    const stop = gitStatusStore.refreshOnFocus(() => onScreen);
    try {
      focused();
      expect(refresh).toHaveBeenCalledExactlyOnceWith('with-git');

      onScreen = 'no-git';
      focused();
      onScreen = null;
      focused();
      expect(refresh).toHaveBeenCalledTimes(1);

      stop();
      onScreen = 'with-git';
      focused();
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      refresh.mockRestore();
      sessionStore.sessions = [];
    }
  });
});

describe('gitStatusStore: files changed while the window is hidden', () => {
  const hide = (hidden: boolean) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const reads = () => mockGroveBench.getGitStatus.mock.calls.map(([id]) => id).sort();
  let focused = () => {};
  let stop = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    mockGroveBench.getGitStatus.mockReset().mockResolvedValue({ entries: [] });
    mockGroveBench.onWindowFocus.mockImplementation(((callback: () => void) => {
      focused = callback;
      return () => {};
    }) as never);
    sessionStore.sessions = ['here', 'there', 'ended'].map((id) => ({ id, branch: id, repoPath: '/repo', status: 'running' })) as never;
    stop = gitStatusStore.refreshOnFocus(() => 'here');
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const { id } of sessionStore.sessions) gitStatusStore.clear(id);
    sessionStore.sessions = [];
  });

  it('are read as the turn ends, or once when it shows again', async () => {
    hide(true);
    for (let call = 0; call < 5; call++) {
      for (const id of ['here', 'there', 'ended']) gitStatusStore.filesChanged(id);
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(reads()).toEqual([]);

    gitStatusStore.scheduleRefresh('ended', 100); // as a turn's end does
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads()).toEqual(['ended']);

    hide(false);
    focused();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads()).toEqual(['ended', 'here', 'there']);

    // On screen they are read as they change.
    gitStatusStore.filesChanged('there');
    await vi.advanceTimersByTimeAsync(2000);
    expect(reads()).toEqual(['ended', 'here', 'there', 'there']);
  });
});

describe('gitStatusStore: a refresh soon after another', () => {
  afterEach(() => gitStatusStore.clear('soon'));

  it('runs once the throttle ends, one for however many asked', async () => {
    gitStatusStore.scopeBySession = { soon: { scope: 'working' } };
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
    await gitStatusStore.refresh('soon');
    await gitStatusStore.refresh('soon');
    await gitStatusStore.refresh('soon');
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(600);
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(2);
  });
});

describe('gitStatusStore: threads in one folder', () => {
  const now: GitStatusResult = { entries: [{ filePath: 'new.ts', status: 'untracked', staged: false }] };
  const direct = { branch: 'main', repoPath: '/repo', status: 'running' as const, direct: true };
  const ids = ['one', 'two', 'committed', 'other-base', 'unread', 'own'];
  beforeEach(() => {
    sessionStore.sessions = [
      ...ids.slice(0, 5).map((id) => ({ ...direct, id })),
      { ...direct, id: 'own', direct: false },
    ];
    gitStatusStore.scopeBySession = {
      one: { scope: 'working' }, two: { scope: 'working' }, committed: { scope: 'branch' }, 'other-base': { scope: 'working' }, own: { scope: 'working' },
    };
    const read = { entries: [], base: 'main', scope: 'working' as const };
    gitStatusStore.statusBySession = {
      one: read, two: read, committed: { ...read, scope: 'branch' }, 'other-base': { ...read, base: 'release', asPr: true }, own: read,
    };
    gitStatusStore.setPrBaseSource((id) => (id === 'other-base' ? 'release' : undefined));
    mockGroveBench.getCheckoutSharers.mockResolvedValue(ids.slice(0, 5));
    mockGroveBench.getGitStatus.mockResolvedValue(now);
  });
  afterEach(() => {
    ids.forEach((id) => gitStatusStore.clear(id));
    gitStatusStore.setPrBaseSource(() => undefined);
    sessionStore.sessions = [];
    mockGroveBench.getCheckoutSharers.mockImplementation((id: string) => Promise.resolve([id]));
  });

  it('never get an answer older than their own', async () => {
    const answer: Record<string, (r: GitStatusResult) => void> = {};
    const file = (filePath: string): GitStatusResult => ({ entries: [{ filePath, status: 'modified', staged: false }] });
    mockGroveBench.getCheckoutSharers.mockResolvedValue(['one', 'two']);
    mockGroveBench.getGitStatus.mockImplementation(((id: string) => new Promise((resolve) => { answer[id] = resolve; })) as never);
    void gitStatusStore.refresh('one');
    await vi.advanceTimersByTimeAsync(0);
    void gitStatusStore.refresh('two');
    await vi.advanceTimersByTimeAsync(0);
    answer.two(file('later.ts'));
    await vi.advanceTimersByTimeAsync(0);
    expect(gitStatusStore.getStatus('one')).toMatchObject(file('later.ts'));

    answer.one(file('earlier.ts'));
    await vi.advanceTimersByTimeAsync(0);
    expect(gitStatusStore.getStatus('one')).toMatchObject(file('later.ts'));
    expect(gitStatusStore.getStatus('two')).toMatchObject(file('later.ts'));
    expect(gitStatusStore.isLoading('one')).toBe(false);
  });

  it('refresh together, with one read for those that show the same', async () => {
    await gitStatusStore.refresh('one');
    const main = { base: 'main' };
    await vi.waitFor(() => expect(gitStatusStore.getStatus('other-base')).toEqual({ ...now, scope: 'working', base: 'release', asPr: true }));
    await vi.waitFor(() => expect(gitStatusStore.getStatus('committed')).toEqual({ ...now, scope: 'branch', ...main }));
    expect(gitStatusStore.getStatus('two')).toEqual({ ...now, scope: 'working', ...main });
    // It has a worktree of its own, and one not shown yet reads when it is.
    expect(gitStatusStore.getStatus('own').entries).toEqual([]);
    expect(gitStatusStore.hasStatus('unread')).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    // In any order, but each once.
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3);
    expect(mockGroveBench.getGitStatus.mock.calls).toEqual(expect.arrayContaining([
      ['one', { scope: 'working', ...main }],
      ['committed', { scope: 'branch', ...main }],
      ['other-base', { scope: 'working', base: 'release', asPr: true }],
    ]));
  });
});

describe('gitStatusStore: a read that fails', () => {
  afterEach(() => gitStatusStore.clear('failing'));

  it('keeps the last status when a later read fails, and says why when there is none', async () => {
    gitStatusStore.scopeBySession = { failing: { scope: 'working' } };
    expect(gitStatusStore.hasStatus('failing')).toBe(false);

    mockGroveBench.getGitStatus.mockRejectedValueOnce(new Error('host down'));
    await gitStatusStore.refresh('failing');
    expect(gitStatusStore.getStatus('failing')).toEqual({ entries: [], error: 'host down', scope: 'working' });

    const ok: GitStatusResult = { entries: [{ filePath: 'a.ts', status: 'modified', staged: false }] };
    mockGroveBench.getGitStatus.mockResolvedValueOnce(ok);
    await gitStatusStore.reload('failing');
    mockGroveBench.getGitStatus.mockRejectedValueOnce(new Error('host down'));
    await gitStatusStore.reload('failing');
    expect(gitStatusStore.getStatus('failing')).toMatchObject(ok);
    expect(gitStatusStore.getStatus('failing').error).toBeUndefined();

    // The other tab has no last list to keep.
    mockGroveBench.getGitStatus.mockRejectedValueOnce(new Error('host down'));
    await gitStatusStore.setScope('failing', 'branch');
    expect(gitStatusStore.getEntries('failing')).toEqual([]);
    expect(gitStatusStore.getStatus('failing').error).toBe('host down');
  });
});
