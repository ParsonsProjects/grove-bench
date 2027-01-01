import { describe, it, expect, beforeEach, vi } from 'vitest';
import { localStorageMock, mockGroveBench } from '../__mocks__/setup.js';
import { pinStore } from './pins.svelte.js';
import { snoozeStore } from './snooze.svelte.js';
import { store } from './sessions.svelte.js';
import type { SessionStatus } from '../../shared/types.js';

interface SessionEntry {
  id: string;
  branch: string;
  repoPath: string;
  status: SessionStatus;
  direct?: boolean;
}

function makeSession(overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    id: `session-${Math.random().toString(36).slice(2, 8)}`,
    branch: 'feat/test',
    repoPath: '/repo/test',
    status: 'running',
    ...overrides,
  };
}

describe('SessionStore', () => {
  beforeEach(() => {
    store.sessions = [];
    store.activeSessionId = null;
    store.error = null;
    store.creating = false;
    store.repos = [];
    store.deferredResume = {};
    store.sessionSort = { key: 'name', dir: 'asc' };
    localStorageMock.clear();
  });

  describe('repos', () => {
    it('addRepo adds a new repo', () => {
      store.addRepo('/repo/a');
      expect(store.repos).toContain('/repo/a');
    });

    it('addRepo does not duplicate', () => {
      store.addRepo('/repo/a');
      store.addRepo('/repo/a');
      expect(store.repos.filter(r => r === '/repo/a')).toHaveLength(1);
    });

    it('removeRepo removes a repo', () => {
      store.addRepo('/repo/a');
      store.addRepo('/repo/b');
      store.removeRepo('/repo/a');
      expect(store.repos).toEqual(['/repo/b']);
    });

    it('canCreate is false with no repos', () => {
      expect(store.canCreate).toBe(false);
    });

    it('canCreate is true with repos', () => {
      store.addRepo('/repo/a');
      expect(store.canCreate).toBe(true);
    });
  });

  describe('sessions', () => {
    it('addSession adds and focuses by default', () => {
      const session = makeSession({ id: 's1' });
      store.addSession(session);
      expect(store.sessions).toHaveLength(1);
      expect(store.activeSessionId).toBe('s1');
    });

    it('addSession with focus=false does not change active', () => {
      const s1 = makeSession({ id: 's1' });
      const s2 = makeSession({ id: 's2' });
      store.addSession(s1);
      store.addSession(s2, false);
      expect(store.activeSessionId).toBe('s1');
    });

    it('count reflects session count', () => {
      expect(store.count).toBe(0);
      store.addSession(makeSession());
      expect(store.count).toBe(1);
      store.addSession(makeSession());
      expect(store.count).toBe(2);
    });

    it('removeSession removes the active one and returns to the landing screen', () => {
      const s1 = makeSession({ id: 's1', status: 'stopped' });
      const s2 = makeSession({ id: 's2', status: 'running' });
      store.addSession(s1);
      store.addSession(s2);
      store.activeSessionId = 's1';

      store.removeSession('s1');

      expect(store.sessions).toHaveLength(1);
      // No other conversation is opened in its place, even a running one.
      expect(store.activeSessionId).toBeNull();
    });

    it('removeSession sets null when no sessions left', () => {
      const s1 = makeSession({ id: 's1' });
      store.addSession(s1);
      store.removeSession('s1');
      expect(store.activeSessionId).toBeNull();
    });

    it('removeSession keeps activeSessionId if not the removed one', () => {
      const s1 = makeSession({ id: 's1' });
      const s2 = makeSession({ id: 's2' });
      store.addSession(s1);
      store.addSession(s2);
      store.activeSessionId = 's1';

      store.removeSession('s2');
      expect(store.activeSessionId).toBe('s1');
    });

    it('activeSession returns the active session', () => {
      const s1 = makeSession({ id: 's1' });
      store.addSession(s1);
      expect(store.activeSession).toEqual(s1);
    });

    it('activeSession returns null when no active', () => {
      expect(store.activeSession).toBeNull();
    });

    // The idle loop's grace counts from these (idle-manager.ts).
    it('notes when each thread was left, the moment focus moves off it', () => {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
      try {
        store.lastLeftAt.clear();
        store.addSession(makeSession({ id: 's1' }));
        store.addSession(makeSession({ id: 's2' }), false);
        expect(store.lastLeftAt.size).toBe(0);
        vi.setSystemTime(2_000);
        store.activeSessionId = 's1'; // no move: nothing noted
        store.activeSessionId = 's2';
        expect(store.lastLeftAt.get('s1')).toBe(2_000);
        vi.setSystemTime(3_000);
        store.activeSessionId = null; // to the landing
        expect(store.lastLeftAt.get('s2')).toBe(3_000);
        expect(store.lastLeftAt.get('s1')).toBe(2_000);
        store.removeSession('s1');
        expect(store.lastLeftAt.has('s1')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('deferredResume', () => {
    it('counts a stopped session as an open tab only while its reconnect is deferred', () => {
      const s = makeSession({ id: 'a', status: 'stopped' });
      store.addSession(s, false);
      expect(store.isOpenTab(s)).toBe(false);
      store.deferResume('a');
      expect(store.isOpenTab(s)).toBe(true);
      store.clearDeferredResume('a');
      expect(store.isOpenTab(s)).toBe(false);
    });

    it('treats live sessions as open tabs', () => {
      expect(store.isOpenTab(makeSession({ status: 'running' }))).toBe(true);
      expect(store.isOpenTab(makeSession({ status: 'error' }))).toBe(true);
    });

    it('drops the mark when the session is removed', () => {
      store.addSession(makeSession({ id: 'a', status: 'stopped' }), false);
      store.deferResume('a');
      store.removeSession('a');
      expect(store.deferredResume['a']).toBeUndefined();
    });

    it('keeps deferred tabs out of clean-up candidates', () => {
      store.sessions = [
        { ...makeSession({ id: 'a', status: 'stopped' }), lastActiveAt: 1 },
        { ...makeSession({ id: 'b', status: 'stopped' }), lastActiveAt: 1 },
      ];
      store.deferResume('a');
      expect(store.stoppedSessionsOlderThan(14).map((s) => s.id)).toEqual(['b']);
    });
  });

  describe('openConversations', () => {
    it('lists open tabs only, in the sidebar sort order', () => {
      store.sessions = [
        { ...makeSession({ id: 'b', branch: 'bravo', status: 'running' }), lastActiveAt: 1 },
        { ...makeSession({ id: 'gone', branch: 'alpha', status: 'stopped' }), lastActiveAt: 9 },
        { ...makeSession({ id: 'c', branch: 'charlie', status: 'stopped' }), lastActiveAt: 3 },
        { ...makeSession({ id: 'a', branch: 'able', status: 'sleeping' }), lastActiveAt: 2 },
      ];
      store.deferResume('c');

      expect(store.openConversations.map((s) => s.id)).toEqual(['a', 'b', 'c']);
      store.sessionSort = { key: 'age', dir: 'desc' };
      expect(store.openConversations.map((s) => s.id)).toEqual(['c', 'a', 'b']);
    });

    it('puts pinned ones first and leaves out snoozed ones, but for the one on screen', () => {
      store.sessions = ['a', 'b', 'c', 'd'].map((id) => makeSession({ id, branch: id, status: 'running' }));
      pinStore.ids = ['c'];
      snoozeStore.resetForTests({ a: 1, b: 1 });
      store.activeSessionId = 'b';
      try {
        expect(store.openConversations.map((s) => s.id)).toEqual(['c', 'b', 'd']);
      } finally {
        pinStore.ids = [];
        snoozeStore.resetForTests();
        store.activeSessionId = null;
      }
    });
  });

  describe('needsAttention', () => {
    it('marks and clears the attention flag', () => {
      const s1 = makeSession({ id: 's1' });
      store.addSession(s1, false);

      store.markNeedsAttention('s1');
      expect(store.needsAttention['s1']).toBe(true);

      store.clearNeedsAttention('s1');
      expect(store.needsAttention['s1']).toBeUndefined();
    });

    it('clears the attention flag when a session is removed', () => {
      const s1 = makeSession({ id: 's1' });
      store.addSession(s1, false);
      store.markNeedsAttention('s1');

      store.removeSession('s1');

      expect(store.needsAttention['s1']).toBeUndefined();
    });
  });

  describe('updateStatus', () => {
    it('updates session status', () => {
      const s1 = makeSession({ id: 's1', status: 'running' });
      store.addSession(s1);
      store.updateStatus('s1', 'stopped');
      expect(store.sessions.find(s => s.id === 's1')?.status).toBe('stopped');
    });

    it('does not affect other sessions', () => {
      const s1 = makeSession({ id: 's1', status: 'running' });
      const s2 = makeSession({ id: 's2', status: 'running' });
      store.addSession(s1, false);
      store.addSession(s2, false);
      store.updateStatus('s1', 'error');
      expect(store.sessions.find(s => s.id === 's2')?.status).toBe('running');
    });
  });

  describe('updateBranch', () => {
    it('updates session branch', () => {
      const s1 = makeSession({ id: 's1', branch: 'old-branch' });
      store.addSession(s1);
      store.updateBranch('s1', 'new-branch');
      expect(store.sessions.find(s => s.id === 's1')?.branch).toBe('new-branch');
    });
  });

  describe('syncBranch', () => {
    it('moves every loaded conversation on the checkout to the branch it switched to', async () => {
      store.addSession(makeSession({ id: 's1', branch: 'feat/a' }), false);
      store.addSession(makeSession({ id: 's2', branch: 'feat/a', direct: true }), false);
      store.addSession(makeSession({ id: 'other', branch: 'feat/other' }), false);
      // s3 shares the checkout but isn't loaded in this window.
      mockGroveBench.syncBranch.mockResolvedValueOnce({ branch: 'feat/b', sessionIds: ['s1', 's2', 's3'] });

      await store.syncBranch('s1');

      expect(mockGroveBench.syncBranch).toHaveBeenCalledWith('s1');
      expect(store.sessions.map((s) => [s.id, s.branch])).toEqual([
        ['s1', 'feat/b'], ['s2', 'feat/b'], ['other', 'feat/other'],
      ]);
    });

    it('leaves the store alone when the branch did not move', async () => {
      store.addSession(makeSession({ id: 's1', branch: 'feat/a' }), false);
      const before = store.sessions;
      mockGroveBench.syncBranch.mockResolvedValueOnce(null);

      await store.syncBranch('s1');

      expect(store.sessions).toBe(before);
    });

    it('swallows a failed sync', async () => {
      store.addSession(makeSession({ id: 's1', branch: 'feat/a' }), false);
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockGroveBench.syncBranch.mockRejectedValueOnce(new Error('ipc down'));

      await expect(store.syncBranch('s1')).resolves.toBeUndefined();
      expect(store.sessions[0].branch).toBe('feat/a');
      err.mockRestore();
    });
  });

  describe('filtering', () => {
    it('sessionsForRepo returns sessions for a specific repo', () => {
      store.addSession(makeSession({ id: 's1', repoPath: '/repo/a' }), false);
      store.addSession(makeSession({ id: 's2', repoPath: '/repo/b' }), false);
      store.addSession(makeSession({ id: 's3', repoPath: '/repo/a' }), false);

      const result = store.sessionsForRepo('/repo/a');
      expect(result).toHaveLength(2);
      expect(result.every(s => s.repoPath === '/repo/a')).toBe(true);
    });
  });

  describe('repoDisplayName', () => {
    it('extracts last segment from unix path', () => {
      expect(store.repoDisplayName('/home/user/my-project')).toBe('my-project');
    });

    it('extracts last segment from windows path', () => {
      expect(store.repoDisplayName('C:\\Users\\user\\my-project')).toBe('my-project');
    });

    it('returns full path if no separator', () => {
      expect(store.repoDisplayName('my-project')).toBe('my-project');
    });
  });

  it('does not open a thread being deleted, until its delete fails', () => {
    store.activeSessionId = 's1';
    store.deleting = new Set(['s2']);
    store.activeSessionId = 's2';
    expect(store.activeSessionId).toBe('s1');

    store.deleting = new Set();
    store.activeSessionId = 's2';
    expect(store.activeSessionId).toBe('s2');
    store.activeSessionId = null;
  });

  describe('recentlyClosed', () => {
    it('pushRecentlyClosed adds to stack', () => {
      store.pushRecentlyClosed('s1');
      expect(store.popRecentlyClosed()).toBe('s1');
    });

    it('popRecentlyClosed returns most recently closed first (LIFO)', () => {
      store.pushRecentlyClosed('s1');
      store.pushRecentlyClosed('s2');
      store.pushRecentlyClosed('s3');
      expect(store.popRecentlyClosed()).toBe('s3');
      expect(store.popRecentlyClosed()).toBe('s2');
      expect(store.popRecentlyClosed()).toBe('s1');
    });

    it('forgets a conversation once it is deleted', () => {
      store.sessions = [{ id: 's1', branch: 'b', repoPath: '/r', status: 'stopped' }] as never;
      store.pushRecentlyClosed('s1');
      store.removeSession('s1');
      expect(store.popRecentlyClosed()).toBeNull();
    });

    it('popRecentlyClosed returns null when empty', () => {
      expect(store.popRecentlyClosed()).toBeNull();
    });

    it('does not duplicate consecutive entries for the same id', () => {
      store.pushRecentlyClosed('s1');
      store.pushRecentlyClosed('s1');
      expect(store.popRecentlyClosed()).toBe('s1');
      expect(store.popRecentlyClosed()).toBeNull();
    });

    it('caps stack size at 20', () => {
      for (let i = 0; i < 25; i++) {
        store.pushRecentlyClosed(`s${i}`);
      }
      // Should only keep 20, oldest dropped
      let count = 0;
      while (store.popRecentlyClosed() !== null) count++;
      expect(count).toBe(20);
    });

    it('removes id from stack when session is re-opened via removeFromRecentlyClosed', () => {
      store.pushRecentlyClosed('s1');
      store.pushRecentlyClosed('s2');
      store.pushRecentlyClosed('s3');
      store.removeFromRecentlyClosed('s2');
      expect(store.popRecentlyClosed()).toBe('s3');
      expect(store.popRecentlyClosed()).toBe('s1');
      expect(store.popRecentlyClosed()).toBeNull();
    });
  });

  describe('error handling', () => {
    it('setError sets the error', () => {
      store.setError('Something went wrong');
      expect(store.error).toBe('Something went wrong');
    });

    it('clearError clears the error', () => {
      store.setError('error');
      store.clearError();
      expect(store.error).toBeNull();
    });

    it('setError with null clears', () => {
      store.setError('error');
      store.setError(null);
      expect(store.error).toBeNull();
    });
  });

  describe('stoppedSessionsOlderThan', () => {
    const DAY = 86_400_000;

    it('returns only stopped sessions past the cutoff, oldest first', () => {
      store.sessions = [
        makeSession({ id: 'running-old', status: 'running', lastActiveAt: Date.now() - 60 * DAY } as never),
        makeSession({ id: 'stopped-old', status: 'stopped', lastActiveAt: Date.now() - 60 * DAY } as never),
        makeSession({ id: 'stopped-ancient', status: 'stopped', lastActiveAt: Date.now() - 200 * DAY } as never),
        makeSession({ id: 'stopped-fresh', status: 'stopped', lastActiveAt: Date.now() - 2 * DAY } as never),
      ] as never;

      const result = store.stoppedSessionsOlderThan(14);

      expect(result.map((s) => s.id)).toEqual(['stopped-ancient', 'stopped-old']);
    });

    it('falls back to createdAt, and surfaces unknown-age sessions first', () => {
      store.sessions = [
        makeSession({ id: 'by-created', status: 'stopped', createdAt: Date.now() - 30 * DAY } as never),
        makeSession({ id: 'no-timestamps', status: 'stopped' }),
      ] as never;

      const result = store.stoppedSessionsOlderThan(14);

      expect(result.map((s) => s.id)).toEqual(['no-timestamps', 'by-created']);
      expect(result[0].ts).toBe(0);
    });

    it('returns empty when nothing qualifies', () => {
      store.sessions = [makeSession({ id: 'fresh', status: 'stopped', lastActiveAt: Date.now() } as never)] as never;
      expect(store.stoppedSessionsOlderThan(14)).toEqual([]);
    });
  });
});

describe('loadRepos', () => {
  it('asks again by itself while the projects can\'t be read', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    store.repos = [];
    const problems: (string | null)[] = [];
    mockGroveBench.listRepos
      .mockRejectedValueOnce(new Error('locked'))
      .mockImplementationOnce(() => { problems.push(store.reposProblem); return Promise.reject(new Error('still locked')); })
      .mockImplementationOnce(() => { problems.push(store.reposProblem); return Promise.resolve(['/repo/a']); });
    await store.loadReposWhenReadable([1]);
    expect(problems).toEqual(['locked', 'still locked']);
    expect(store.reposProblem).toBeNull();
    expect(store.repos).toEqual(['/repo/a']);
    consoleError.mockRestore();
  });

  it('moves projects from the old localStorage list into the remembered list', async () => {
    localStorage.setItem('grove-bench:repos', JSON.stringify(['/repo/known', '/repo/legacy']));
    mockGroveBench.listRepos.mockResolvedValueOnce(['/repo/known']);

    await store.loadRepos();

    expect(store.repos).toEqual(['/repo/known', '/repo/legacy']);
    expect(mockGroveBench.rememberRepo).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.rememberRepo).toHaveBeenCalledWith('/repo/legacy');
    expect(localStorage.getItem('grove-bench:repos')).toBeNull();
    store.repos = [];
  });

  describe('back and forward between threads', () => {
    const IDS = ['a', 'b', 'c'];
    const open = (...ids: string[]) => { for (const id of ids) store.activeSessionId = id; };
    /** Press Back (-1) or Forward (1), and say what is open then. */
    const press = (step: -1 | 1) => {
      const said = store.threadInHistory(step)?.id ?? null;
      const before = store.activeSessionId;
      const to = store.stepInHistory(step);
      if (to) store.activeSessionId = to;
      expect(store.activeSessionId).toBe(said ?? before);
      return store.activeSessionId;
    };

    beforeEach(() => {
      // Deleted first: the history lasts as long as the store.
      for (const id of IDS) store.removeSession(id);
      store.sessions = IDS.map((id) => makeSession({ id }));
    });

    it('goes back through the threads that were open, and forward again', () => {
      open('a', 'b', 'c');
      expect([press(-1), press(-1), press(-1)]).toEqual(['b', 'a', 'a']);
      expect([press(1), press(1), press(1)]).toEqual(['b', 'c', 'c']);
    });

    it('goes back from the landing to the thread that was open last', () => {
      open('a', 'b');
      store.activeSessionId = null;
      expect([press(-1), press(-1), press(1)]).toEqual(['b', 'a', 'b']);
      press(-1);
      store.activeSessionId = null;
      expect(press(1)).toBe('b');
    });

    it('passes over a closed thread, and takes it again once it is open', () => {
      open('a', 'b', 'c');
      store.updateStatus('b', 'stopped');
      expect(press(-1)).toBe('a');
      expect(press(1)).toBe('c');
      // An open tab still waiting to reconnect counts as open.
      store.deferResume('b');
      expect(press(-1)).toBe('b');
    });

    it('never goes to the thread already open, with a closed one between its two visits', () => {
      open('c', 'a', 'b', 'a');
      store.updateStatus('b', 'stopped');
      expect(press(-1)).toBe('c');
      open('a', 'b', 'a');
      store.sessions = store.sessions.filter((s) => s.id !== 'c');
      expect(store.threadInHistory(-1)).toBeNull();
    });

    it('forgets a deleted thread, the open one too', () => {
      open('a', 'b', 'c');
      press(-1);
      store.removeSession('b');
      expect(store.activeSessionId).toBeNull();
      expect(store.threadInHistory(1)?.id).toBe('c');
      expect(press(-1)).toBe('a');
      store.addSession(makeSession({ id: 'b' }), false);
      expect(press(1)).toBe('c');
    });
  });
});
