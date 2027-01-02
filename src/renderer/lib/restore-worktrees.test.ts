import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { NEXT_THREAD, promptStash } from '../stores/promptStash.svelte.js';
import { unsentStore } from '../stores/unsent.svelte.js';
import { loadQueues, saveFirstMessage } from './queue-storage.js';
import { restoreAddedProject, restoreWorktrees } from './restore-worktrees.js';
import type { WorktreeInfo, SessionInfo } from '../../shared/types.js';

function makeWorktree(overrides: Partial<WorktreeInfo> & { id: string; branch: string }): WorktreeInfo {
  return { path: '/wt', repoPath: '/repo', createdAt: Date.now(), ...overrides };
}

function makeSessionInfo(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return { branch: 'main', worktreePath: '/wt', repoPath: '/repo', status: 'running', agentType: 'claude-code', createdAt: Date.now(), ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.sessions = [];
  store.activeSessionId = null;
  store.error = null;
  store.repos = [];
});

describe('restoreAddedProject', () => {
  it('lists the threads main kept, open and unread as they were, and none twice', async () => {
    store.repos = ['/repo'];
    store.addSession({ id: 'listed', branch: 'a', repoPath: '/repo', status: 'running' }, false);
    store.awayOpen = ['open', 'unread', 'elsewhere'];
    store.awayUnread = ['unread'];
    mockGroveBench.listWorktrees.mockResolvedValueOnce(['listed', 'open', 'unread', 'closed'].map((id) => makeWorktree({ id, branch: id })));
    try {
      await restoreAddedProject('/repo');
      expect(store.sessions.map((s) => s.id)).toEqual(['listed', 'open', 'unread', 'closed']);
      expect(store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id)).toEqual(['listed', 'open', 'unread']);
      expect(store.sessions.filter((s) => store.isUnread(s)).map((s) => s.id)).toEqual(['unread']);
      expect([store.awayOpen, store.awayUnread]).toEqual([['elsewhere'], []]);
    } finally {
      store.awayOpen = [];
      store.awayUnread = [];
      for (const id of ['open', 'unread']) { store.clearDeferredResume(id); store.clearNeedsAttention(id); }
    }
  });
});

describe('restoreWorktrees', () => {
  it('does not remove repo when repoKind throws', async () => {
    store.repos = ['/repo/a', '/repo/b'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.repoKind
      .mockRejectedValueOnce(new Error('ENOENT'))
      .mockResolvedValueOnce('git');
    mockGroveBench.listWorktrees.mockResolvedValueOnce([]);

    await restoreWorktrees();

    expect(store.repos).toContain('/repo/a');
    expect(store.repos).toContain('/repo/b');
  });

  it('does not remove repo when listWorktrees throws', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.listWorktrees.mockRejectedValueOnce(new Error('git error'));

    await restoreWorktrees();

    expect(store.repos).toContain('/repo/a');
  });

  it('does not remove repo when listSessions throws', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockRejectedValueOnce(new Error('IPC failure'));

    await expect(restoreWorktrees()).rejects.toThrow('IPC failure');

    expect(store.repos).toContain('/repo/a');
  });

  it('keeps a project whose folder is gone, without restoring its conversations', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.repoKind.mockResolvedValueOnce('missing');

    await restoreWorktrees();

    expect(store.repos).toContain('/repo/a');
    expect(mockGroveBench.listWorktrees).not.toHaveBeenCalled();
    // Marked, so the sidebar can say why it has no threads.
    expect(store.isMissingProject('/repo/a')).toBe(true);
    store.removeRepo('/repo/a');
    expect(store.isMissingProject('/repo/a')).toBe(false);
  });

  it('marks the threads that were open as it adds them, before slower projects are read', async () => {
    store.repos = ['/repo/a', '/repo/slow'];
    store.deferredResume = {};
    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    let slow!: (threads: WorktreeInfo[]) => void;
    mockGroveBench.listWorktrees.mockImplementation((repo: string) => (repo === '/repo/slow'
      ? new Promise((r) => { slow = r; })
      : Promise.resolve([makeWorktree({ id: 'open', branch: 'a' }), makeWorktree({ id: 'closed', branch: 'b' })])));
    try {
      const restoring = restoreWorktrees(new Set(['open']));
      await vi.waitFor(() => expect(store.sessions).toHaveLength(2));
      expect(store.sessions.map((s) => [s.id, store.isOpenTab(s)])).toEqual([['open', true], ['closed', false]]);
      expect(store.stoppedSessionsOlderThan(-1).map((s) => s.id)).toEqual(['closed']);
      await vi.waitFor(() => expect(slow).toBeDefined());
      slow([]);
      await restoring;
    } finally {
      mockGroveBench.listWorktrees.mockReset().mockResolvedValue([]);
      store.deferredResume = {};
    }
  });

  it('says when git couldn\'t be asked, or a project\'s threads couldn\'t be read', async () => {
    store.repos = ['/repo/web', '/repo/api'];
    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.listWorktrees
      .mockResolvedValueOnce([makeWorktree({ id: 'w', branch: 'a', repoPath: '/repo/web', unchecked: true })])
      .mockRejectedValueOnce(new Error('locked'));

    await restoreWorktrees();

    expect(store.sessions.map((s) => s.id)).toEqual(['w']);
    expect(store.error).toBe("Git didn't answer for web, so the threads there are listed as they were last time. The threads in api couldn't be loaded. They are kept. Restart Grove Bench to try again.");
  });

  it('restores a folder project without git and its conversations', async () => {
    store.repos = ['/notes'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.repoKind.mockResolvedValueOnce('folder');
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'n1', branch: '', repoPath: '/notes', path: '/notes', direct: true, noGit: true }),
    ]);

    await restoreWorktrees();

    expect(store.isFolderProject('/notes')).toBe(true);
    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0]).toMatchObject({ id: 'n1', branch: '', direct: true, noGit: true });
    store.setFolderProject('/notes', false);
  });

  it('clears the folder mark once a project has become a git repository', async () => {
    store.repos = ['/notes'];
    store.setFolderProject('/notes', true);

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.repoKind.mockResolvedValueOnce('git');
    mockGroveBench.listWorktrees.mockResolvedValueOnce([]);

    await restoreWorktrees();

    expect(store.isFolderProject('/notes')).toBe(false);
  });

  it('restores worktree sessions from valid repos', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'wt1', branch: 'feat/test', direct: false }),
    ]);

    await restoreWorktrees();

    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0].id).toBe('wt1');
    expect(store.sessions[0].status).toBe('stopped');
  });

  it('marks session as running when it has a running session', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([
      makeSessionInfo({ id: 'wt1', status: 'running', displayName: 'My Session' }),
    ]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'wt1', branch: 'feat/test', direct: false }),
    ]);
    mockGroveBench.resumeSession.mockResolvedValueOnce({ id: 'wt1' });

    await restoreWorktrees();

    expect(store.sessions[0].status).toBe('running');
    expect(store.sessions[0].displayName).toBe('My Session');
    expect(mockGroveBench.resumeSession).toHaveBeenCalledWith('wt1', '/repo/a');
  });

  // A resumed thread's agent reports in only with its first prompt, so main
  // holds it as 'starting' until then. Restored as stopped, its agent kept
  // running unseen: idle sleep skips stopped threads, so it never slept.
  it('restores a thread whose agent is up but has had no prompt yet as live', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([
      makeSessionInfo({ id: 'wt1', status: 'starting' }),
    ]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'wt1', branch: 'feat/test', direct: false }),
    ]);
    mockGroveBench.resumeSession.mockResolvedValueOnce({ id: 'wt1' });

    await restoreWorktrees();

    expect(store.sessions[0].status).toBe('running');
    expect(mockGroveBench.resumeSession).toHaveBeenCalledWith('wt1', '/repo/a');
  });

  it('keeps a session main has put to sleep asleep, without waking it', async () => {
    store.repos = ['/repo/a'];

    mockGroveBench.listSessions.mockResolvedValueOnce([
      makeSessionInfo({ id: 'wt1', status: 'sleeping' }),
    ]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'wt1', branch: 'feat/test', direct: false }),
    ]);
    mockGroveBench.resumeSession.mockResolvedValueOnce({ id: 'wt1' });

    await restoreWorktrees();

    expect(store.sessions[0].status).toBe('sleeping');
    // Resume only reattaches the window to the session main still holds.
    expect(mockGroveBench.resumeSession).toHaveBeenCalledWith('wt1', '/repo/a');
  });

  it('shows a thread still being set up as that, whether or not its worktree is there, until main has its agent', async () => {
    store.repos = ['/repo/a'];
    const setup = (id: string, status: 'starting' | 'installing') => makeSessionInfo({ id, branch: id, repoPath: '/repo/a', status, settingUp: true });
    mockGroveBench.listSessions.mockResolvedValueOnce([setup('made', 'installing'), setup('unmade', 'starting'), setup('failing', 'starting')]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([makeWorktree({ id: 'made', branch: 'made' })]);
    const ready: Record<string, (ok: boolean) => void> = {};
    mockGroveBench.resumeSession.mockImplementation(((id: string) => new Promise((resolve, reject) => {
      ready[id] = (ok) => (ok ? resolve({ id }) : reject(new Error('No agent')));
    })) as never);
    try {
      await restoreWorktrees(new Set(['made', 'unmade', 'failing']));
      const statuses = () => Object.fromEntries(store.sessions.map((s) => [s.id, s.status]));
      expect(statuses()).toEqual({ made: 'installing', unmade: 'starting', failing: 'starting' });
      ready.made(true);
      // Closed meanwhile.
      store.updateStatus('unmade', 'stopped');
      ready.unmade(true);
      ready.failing(false);
      await vi.waitFor(() => expect(store.error).toBe('No agent'));
      expect(statuses()).toEqual({ made: 'running', unmade: 'stopped', failing: 'error' });
    } finally {
      mockGroveBench.resumeSession.mockReset();
      mockGroveBench.resumeSession.mockResolvedValue({ id: '' });
    }
  });

  it('shows a thread whose checks still run, and takes it away again when they fail', async () => {
    store.repos = ['/repo/a'];
    const checking = (id: string, over: Partial<SessionInfo> = {}) => makeSessionInfo({ id, branch: id, repoPath: '/repo/a', status: 'starting', settingUp: true, ...over });
    mockGroveBench.listSessions.mockResolvedValueOnce([checking('refused'), checking('quiet'), checking('folder', { branch: '', direct: true })]);
    mockGroveBench.listWorktrees.mockResolvedValueOnce([]);
    const has: Record<string, (there: boolean) => void> = {};
    mockGroveBench.hasThread.mockImplementation(((id: string) => new Promise((r) => { has[id] = r; })) as never);
    mockGroveBench.resumeSession.mockImplementation(((id: string) => (id === 'folder'
      ? Promise.resolve({ id, branch: 'main' })
      : Promise.reject(new Error(`Worktree ${id} not found`)))) as never);
    // As it was saved before the reload.
    saveFirstMessage('refused', { displayText: 'build it', outgoing: 'build it', typed: { text: 'build it', attachments: [] } }, { repoPath: '/repo/a', start: { kind: 'new', branchName: 'feat', baseBranch: 'dev' } });
    messageStore.queuedBySession = loadQueues();
    try {
      await restoreWorktrees();
      expect(store.sessions.map((s) => s.id)).toEqual(['refused', 'quiet', 'folder']);
      await new Promise((r) => setTimeout(r, 0));
      expect(store.sessions.slice(0, 2).map((s) => s.status)).toEqual(['starting', 'starting']);
      expect(store.error).toBeNull();
      has.folder(true);
      await vi.waitFor(() => expect(store.sessions.find((s) => s.id === 'folder')).toMatchObject({ status: 'running', branch: 'main', direct: true }));

      has.quiet(false);
      await vi.waitFor(() => expect(store.sessions.map((s) => s.id)).toEqual(['refused', 'folder']));
      expect(store.error).toBe("A new thread couldn't be made. Start it again to see why.");

      // Something else queued in it meanwhile.
      messageStore.queuePausedBySession = { refused: true };
      messageStore.setIsRunning('refused', true);
      messageStore.submitMessage('refused', { displayText: 'then this', outgoing: 'then this' });
      has.refused(false);
      await vi.waitFor(() => expect(store.sessions.map((s) => s.id)).toEqual(['folder']));
      await new Promise((r) => setTimeout(r, 0));
      expect(store.error).toBe("A new thread couldn't be made. Its message is kept in your next new thread.");
      expect(draftStore.refusedDrafts).toMatchObject([{
        error: "This thread couldn't be made. Start it again to see why.",
        draft: { repoPath: '/repo/a', text: 'build it', start: { kind: 'new', branchName: 'feat', baseBranch: 'dev' } },
      }]);
      expect(loadQueues()).toEqual({});
      expect(promptStash.list(NEXT_THREAD).map((p) => p.text)).toEqual(['then this']);
    } finally {
      for (const r of draftStore.refusedDrafts) unsentStore.forget(r.id);
      draftStore.refusedDrafts = [];
      messageStore.destroyAllSessions();
      promptStash.clear(NEXT_THREAD);
      mockGroveBench.hasThread.mockReset().mockResolvedValue(true);
      mockGroveBench.resumeSession.mockReset().mockResolvedValue({ id: '' });
    }
  });

  it('continues restoring other repos when one throws', async () => {
    store.repos = ['/repo/a', '/repo/b'];

    mockGroveBench.listSessions.mockResolvedValueOnce([]);
    mockGroveBench.repoKind
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('git');
    mockGroveBench.listWorktrees.mockResolvedValueOnce([
      makeWorktree({ id: 'wt1', branch: 'main', direct: true }),
    ]);

    await restoreWorktrees();

    expect(store.repos).toEqual(['/repo/a', '/repo/b']);
    expect(store.sessions).toHaveLength(1);
    expect(store.sessions[0].repoPath).toBe('/repo/b');
  });
});
