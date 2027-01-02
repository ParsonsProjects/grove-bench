import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/svelte';

import { windowBack, windowLeft } from './lib/looking-at.js';
import { flushSync } from 'svelte';

import App from './App.svelte';
import { announcer } from './stores/announcer.svelte.js';
import { store } from './stores/sessions.svelte.js';
import { messageStore } from './stores/messages.svelte.js';
import { helpStore } from './stores/help.svelte.js';
import { settingsStore } from './stores/settings.svelte.js';
import { agentsStore } from './stores/agents.svelte.js';
import { draftStore } from './stores/draft.svelte.js';
import { pickedProjectStore } from './stores/pickedProject.svelte.js';
import { boardStore } from './stores/board.svelte.js';
import { followUpsStore } from './stores/followUps.svelte.js';
import { agentMonitorStore } from './stores/agentMonitor.svelte.js';
import { commandPaletteStore } from './stores/commandPalette.svelte.js';
import { previewStore } from './stores/preview.svelte.js';
import { sessionPreviewStore } from './stores/sessionPreviews.svelte.js';
import { snoozeStore } from './stores/snooze.svelte.js';
import { TURN_SETTLE_MS } from './lib/turn-end.js';
import { AGENTS_ENDED_MS, notifyOs, sayError } from './lib/os-notify.js';
import { sessionSpriteState } from './lib/session-sprite-state.js';
import { mockGroveBench } from './__mocks__/setup.js';
import { threadActionsStore } from './stores/threadActions.svelte.js';
import { groupStore } from './stores/groups.svelte.js';
import type { SessionStatus } from '../shared/types.js';

// Bridge calls the whole app makes that the shared mock doesn't define.
const getOpenTabs = vi.fn(async (): Promise<string[] | null> => []);
Object.assign(mockGroveBench, {
  getOpenTabs,
  setOpenTabs: vi.fn(),
  onSessionStatus: vi.fn(() => () => {}),
  onLinksChanged: vi.fn(() => () => {}),
  onPowerResume: vi.fn(() => () => {}),
  onFocusSession: vi.fn(() => () => {}),
  onUpdateStatus: vi.fn(() => () => {}),
  winIsMaximized: vi.fn(async () => false),
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  store.deferredResume = {};
  store.needsAttention = {};
  messageStore.isRunning = {};
  agentMonitorStore.open = false;
});

// App loads the settings as it opens: whichever test comes first needs some.
beforeEach(() => {
  mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
});

describe('App: projects that can\'t be read', () => {
  it('says so and names the file, saves nothing over what is there, and goes on once they can', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const locked = new Error("Error invoking remote method 'worktree:listRepos': Error: Could not read the worktree manifest C:\\data\\manifest.json: EBUSY");
    mockGroveBench.listRepos.mockReset().mockRejectedValue(locked);
    vi.mocked(mockGroveBench.setOpenTabs).mockClear();
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);

    await screen.findByRole('button', { name: 'Try again' });
    expect(document.body).toHaveTextContent('Your projects and threads couldn\'t be read');
    expect(document.body).toHaveTextContent('Could not read the worktree manifest C:\\data\\manifest.json: EBUSY');
    expect(document.body).not.toHaveTextContent(/Add a project to/);
    expect(mockGroveBench.notifyRestoreComplete).not.toHaveBeenCalled();
    expect(mockGroveBench.setOpenTabs).not.toHaveBeenCalled();

    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    // The button as it is now: the one found first goes when the app, as it
    // loads, draws this screen again.
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(store.repos).toEqual(['/repo']);
    consoleError.mockRestore();
  });
});

describe('App: closing a thread while its agent starts', () => {
  type Start = { resolve: (r: { id: string }) => void; reject: (e: Error) => void };
  let starts: Start[];

  /** Two open threads restored, with `a` opened and its agent starting. */
  async function openStarting() {
    starts = [];
    store.error = null;
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue(['a', 'b'].map((id) => (
      { id, branch: `feat-${id}`, repoPath: '/repo', path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 })));
    mockGroveBench.listThreadIds.mockResolvedValue(['a', 'b']);
    getOpenTabs.mockResolvedValue(['a', 'b']);
    mockGroveBench.resumeSession.mockReset().mockImplementation(() => new Promise((resolve, reject) => { starts.push({ resolve, reject }); }));
    mockGroveBench.closeSession.mockReset().mockResolvedValue(undefined);
    vi.mocked(mockGroveBench.setOpenTabs).mockClear();
    vi.mocked(mockGroveBench.onSessionStatus).mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.setOpenTabs).toHaveBeenCalled(), { timeout: 5000 });
    store.activeSessionId = 'a';
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  }
  /** What main says of a thread, as every listener hears it. */
  const status = (id: string, s: SessionStatus) => {
    const calls = mockGroveBench.onSessionStatus.mock.calls as unknown as [(id: string, s: SessionStatus) => void][];
    for (const [listener] of calls) listener(id, s);
    flushSync();
  };
  const settle = async () => { await new Promise((r) => setTimeout(r)); flushSync(); };
  const open = () => store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id);
  const menuClose = async (id: string) => {
    threadActionsStore.for(id).find((i) => i.label === 'Close Thread')!.action();
    await settle();
  };

  afterEach(() => {
    mockGroveBench.resumeSession.mockReset().mockResolvedValue({ id: '' });
    mockGroveBench.listThreadIds.mockReset().mockResolvedValue([]);
    mockGroveBench.listWorktrees.mockReset().mockResolvedValue([]);
    threadActionsStore.finished = null;
    groupStore.groups = [];
    store.error = null;
  });

  it.each([
    ['Done', async () => { threadActionsStore.finish('a'); await settle(); }],
    ['the menu', () => menuClose('a')],
  ] as const)('stays closed after %s, whatever the agent still reports', async (_how, close) => {
    await openStarting();
    await close();
    expect(open()).toEqual(['b']);

    status('a', 'running');
    expect(open()).toEqual(['b']);
    starts[0].resolve({ id: 'a' });
    await settle();
    status('a', 'stopped');
    expect(open()).toEqual(['b']);
    expect(vi.mocked(mockGroveBench.setOpenTabs).mock.lastCall![0]).toEqual(['b']);
  });

  it('says nothing when the start fails after the close', async () => {
    await openStarting();
    await menuClose('a');
    starts[0].reject(new Error('Worktree a not found'));
    await settle();
    expect(store.error).toBeNull();
    expect(open()).toEqual(['b']);
  });

  it('starts the agent again when it is opened again at once', async () => {
    await openStarting();
    await menuClose('a');
    store.activeSessionId = 'a';
    await vi.waitFor(() => expect(starts).toHaveLength(2));

    // The first agent's end isn't the end of the thread opened again.
    starts[0].resolve({ id: 'a' });
    await settle();
    expect(store.sessions.find((s) => s.id === 'a')?.status).toBe('stopped');
    status('a', 'stopped');
    starts[1].resolve({ id: 'a' });
    await settle();
    status('a', 'running');
    expect(store.sessions.find((s) => s.id === 'a')?.status).toBe('running');
    expect(starts).toHaveLength(2);
    expect(open()).toEqual(['a', 'b']);
  });

  it('doesn\'t come back while it is being deleted', async () => {
    await openStarting();
    let deleted!: () => void;
    mockGroveBench.destroySession.mockImplementationOnce(() => new Promise<void>((r) => { deleted = r; }));
    store.destroyRequest = 'a';
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(deleted).toBeDefined());
    starts[0].resolve({ id: 'a' });
    await settle();
    expect(open()).toEqual(['b']);
    deleted();
    await vi.waitFor(() => expect(store.sessions.map((s) => s.id)).toEqual(['b']));
  });
});

describe('App startup', () => {
  it('lands on the picker with the open conversations and opens none of them', async () => {
    const settings = JSON.parse(JSON.stringify(settingsStore.current));
    mockGroveBench.getSettings.mockResolvedValue(settings);
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'a', branch: 'feat-a', repoPath: '/repo', path: '/wt/a', createdAt: 1, lastActiveAt: 1 },
      { id: 'b', branch: 'feat-b', repoPath: '/repo', path: '/wt/b', createdAt: 2, lastActiveAt: 2 },
    ]);
    getOpenTabs.mockResolvedValue(['a', 'b']);
    mockGroveBench.resumeSession.mockClear();

    render(App);

    expect(await screen.findByText('Pick a thread', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(store.activeSessionId).toBeNull();
    // Both stay listed as open, and neither starts its agent until opened.
    expect(store.deferredResume).toEqual({ a: true, b: true });
    expect(mockGroveBench.resumeSession).not.toHaveBeenCalled();
  });

  it('brings back a snoozed thread that fell due while the app was closed, and keeps the rest', async () => {
    const settings = JSON.parse(JSON.stringify(settingsStore.current));
    mockGroveBench.getSettings.mockResolvedValue(settings);
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'due', branch: 'feat-a', repoPath: '/repo', path: '/wt/a', createdAt: 1, lastActiveAt: 1 },
      { id: 'later', branch: 'feat-b', repoPath: '/repo', path: '/wt/b', createdAt: 2, lastActiveAt: 2 },
    ]);
    getOpenTabs.mockResolvedValue(['due', 'later']);
    const later = Date.now() + 3_600_000;
    mockGroveBench.getSnoozedSessions.mockResolvedValueOnce({ due: 1, later });
    try {
      render(App);
      await vi.waitFor(() => expect(store.needsAttention).toEqual({ due: true }), { timeout: 5000 });
      expect(snoozeStore.all).toEqual({ later });
    } finally {
      snoozeStore.resetForTests();
    }
  });

  /** Start the app on /api (one thread) and /web, whose threads `web` lists. */
  async function launch({ tabs, unread = [], snoozed = {}, web, known }: {
    tabs: string[]; unread?: string[]; snoozed?: Record<string, number>; web: string[] | 'missing'; known: string[] | Error;
  }) {
    const wt = (id: string, repoPath: string) => ({ id, branch: `feat-${id}`, repoPath, path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 });
    const setOpenTabs = vi.mocked(mockGroveBench.setOpenTabs);
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/api', '/web']);
    mockGroveBench.repoKind.mockImplementation((repo: string) => Promise.resolve(repo === '/web' && web === 'missing' ? 'missing' : 'git'));
    mockGroveBench.listWorktrees.mockImplementation((repo: string) => Promise.resolve(repo === '/api' ? [wt('a', '/api')] : web === 'missing' ? [] : web.map((id) => wt(id, '/web'))));
    mockGroveBench.listThreadIds.mockImplementation(() => (known instanceof Error ? Promise.reject(known) : Promise.resolve(known)));
    getOpenTabs.mockResolvedValue(tabs);
    mockGroveBench.getUnreadSessions.mockResolvedValue(unread);
    mockGroveBench.getSnoozedSessions.mockResolvedValue(snoozed);
    setOpenTabs.mockClear();
    mockGroveBench.setUnreadSessions.mockClear();
    const app = render(App);
    await vi.waitFor(() => expect(setOpenTabs).toHaveBeenCalled(), { timeout: 5000 });
    await vi.waitFor(() => expect(mockGroveBench.setUnreadSessions).toHaveBeenCalled());
    flushSync();
    const saved = {
      tabs: setOpenTabs.mock.lastCall![0],
      unread: mockGroveBench.setUnreadSessions.mock.lastCall![0],
      snoozed: { ...snoozeStore.all },
    };
    const open = store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id).sort();
    const flagged = store.sessions.filter((s) => store.isUnread(s)).map((s) => s.id);
    return { saved, open, flagged, quit: () => {
      app.unmount();
      store.sessions = [];
      store.repos = [];
      store.missingRepos = [];
      store.deferredResume = {};
      store.needsAttention = {};
      store.awayOpen = [];
      store.awayUnread = [];
      snoozeStore.resetForTests();
    } };
  }
  function resetLaunch() {
    mockGroveBench.repoKind.mockReset().mockResolvedValue('git');
    mockGroveBench.listWorktrees.mockReset().mockResolvedValue([]);
    mockGroveBench.listThreadIds.mockReset().mockResolvedValue([]);
    mockGroveBench.getUnreadSessions.mockReset().mockResolvedValue([]);
    mockGroveBench.getSnoozedSessions.mockReset().mockResolvedValue({});
  }

  it('brings threads back open, unread and snoozed after a launch without their project\'s folder', async () => {
    // Ids of its own: a turn that ended in another test is still settling, and
    // its end would end the snooze of a thread with the same id.
    const later = Date.now() + 3_600_000;
    try {
      const without = await launch({ tabs: ['a', 'web-1', 'web-2'], unread: ['web-1'], snoozed: { 'web-2': later }, web: 'missing', known: ['a', 'web-1', 'web-2'] });
      expect(without.open).toEqual(['a']);
      expect(without.saved).toEqual({ tabs: ['a', 'web-1', 'web-2'], unread: ['web-1'], snoozed: { 'web-2': later } });
      without.quit();

      const back = await launch({ ...without.saved, web: ['web-1', 'web-2'], known: ['a', 'web-1', 'web-2'] });
      expect(back.open).toEqual(['a', 'web-1', 'web-2']);
      expect(back.flagged).toEqual(['web-1']);
      expect(snoozeStore.all).toEqual({ 'web-2': later });
      back.quit();
    } finally {
      resetLaunch();
    }
  });

  it('keeps the unread flags when they could be read but the open threads couldn\'t', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/api']);
    mockGroveBench.listWorktrees.mockResolvedValue(['open-1', 'open-2'].map((id) => (
      { id, branch: `feat-${id}`, repoPath: '/api', path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 })));
    mockGroveBench.listThreadIds.mockResolvedValue(['open-1', 'open-2']);
    // The file stops being locked just after the last ask for the open ones.
    getOpenTabs.mockResolvedValue(null);
    mockGroveBench.getUnreadSessions.mockResolvedValue(['open-1']);
    mockGroveBench.notifyRestoreComplete.mockClear();
    mockGroveBench.setUnreadSessions.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(App);
      await vi.advanceTimersByTimeAsync(20_000);
      vi.useRealTimers();
      await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
      flushSync();
      store.markNeedsAttention('open-2');
      flushSync();
      expect(mockGroveBench.setUnreadSessions).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      store.openUnknown = false;
      store.needsAttention = {};
      resetLaunch();
    }
  });

  it('asks again for the open and unread threads while they can\'t be read, and closes and saves nothing if they stay so', async () => {
    const wt = (id: string) => ({ id, branch: `feat-${id}`, repoPath: '/api', path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 });
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/api']);
    mockGroveBench.listWorktrees.mockResolvedValue([wt('a'), wt('b')]);
    mockGroveBench.listThreadIds.mockResolvedValue(['a', 'b']);
    // Its agent outlived a renderer reload.
    mockGroveBench.listSessions.mockResolvedValue([{ id: 'a', branch: 'feat-a', repoPath: '/api', status: 'running' }] as never);
    getOpenTabs.mockResolvedValue(null);
    mockGroveBench.getUnreadSessions.mockResolvedValue(null);
    mockGroveBench.listThreadIds.mockClear();
    mockGroveBench.closeSession.mockClear();
    vi.mocked(mockGroveBench.setOpenTabs).mockClear();
    mockGroveBench.setUnreadSessions.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(App);
      await vi.advanceTimersByTimeAsync(20_000);
      vi.useRealTimers();
      await vi.waitFor(() => expect(mockGroveBench.listThreadIds).toHaveBeenCalled(), { timeout: 5000 });
      await new Promise((r) => setTimeout(r));
      flushSync();
      expect(getOpenTabs.mock.calls.length).toBeGreaterThan(1);
      expect(store.sessions.map((s) => s.id).sort()).toEqual(['a', 'b']);
      expect(store.openUnknown).toBe(true);
      expect(mockGroveBench.closeSession).not.toHaveBeenCalled();
      store.markNeedsAttention('b');
      flushSync();
      expect(mockGroveBench.setOpenTabs).not.toHaveBeenCalled();
      expect(mockGroveBench.setUnreadSessions).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      store.openUnknown = false;
      store.needsAttention = {};
      mockGroveBench.listSessions.mockReset().mockResolvedValue([]);
      resetLaunch();
    }
  });

  it('lists the threads while the open ones can\'t be read yet, and opens those once they can', async () => {
    const ids = ['late-open', 'late-opened-closed', 'late-closed'];
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/api']);
    mockGroveBench.listWorktrees.mockResolvedValue(ids.map((id) => (
      { id, branch: `feat-${id}`, repoPath: '/api', path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 })));
    mockGroveBench.listThreadIds.mockResolvedValue(ids);
    let answer!: (ids: string[]) => void;
    getOpenTabs.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    mockGroveBench.getUnreadSessions.mockResolvedValue(['late-open', 'late-opened-closed']);
    mockGroveBench.notifyRestoreComplete.mockClear();
    vi.mocked(mockGroveBench.setOpenTabs).mockClear();
    try {
      render(App);
      await vi.waitFor(() => expect(store.sessions.map((s) => s.id)).toEqual(ids), { timeout: 5000 });
      // Not known to be closed, so nothing is deleted or saved for it.
      expect(store.openUnknown).toBe(true);
      expect(mockGroveBench.notifyRestoreComplete).not.toHaveBeenCalled();
      // One the user opened and closed again meanwhile.
      store.lastLeftAt.set('late-opened-closed', Date.now() + 60_000);

      answer(['late-open', 'late-opened-closed']);
      await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
      flushSync();
      expect(store.openUnknown).toBe(false);
      expect(store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id)).toEqual(['late-open']);
      expect(store.needsAttention).toEqual({ 'late-open': true });
      expect(vi.mocked(mockGroveBench.setOpenTabs).mock.lastCall![0]).toEqual(['late-open']);
    } finally {
      store.lastLeftAt.delete('late-opened-closed');
      resetLaunch();
    }
  });

  it('forgets threads that are gone for good, but none when it can\'t tell', async () => {
    const later = Date.now() + 3_600_000;
    try {
      const unsure = await launch({ tabs: ['a', 'gone'], unread: ['gone'], snoozed: { gone: later }, web: [], known: new Error('locked') });
      expect(unsure.saved).toEqual({ tabs: ['a', 'gone'], unread: ['gone'], snoozed: { gone: later } });
      unsure.quit();
      const sure = await launch({ ...unsure.saved, web: [], known: ['a'] });
      expect(sure.saved).toEqual({ tabs: ['a'], unread: [], snoozed: {} });
      sure.quit();
    } finally {
      resetLaunch();
    }
  });

  it('looks for threads it closed on before they were made, once the others are back', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([]);
    let openTabs!: (ids: string[]) => void;
    getOpenTabs.mockClear();
    getOpenTabs.mockReturnValueOnce(new Promise((r) => { openTabs = r; }));
    const recover = vi.spyOn(draftStore, 'recoverUnstarted').mockResolvedValue();
    try {
      render(App);
      await vi.waitFor(() => expect(getOpenTabs).toHaveBeenCalled(), { timeout: 5000 });
      expect(recover).not.toHaveBeenCalled();
      openTabs([]);
      await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce(), { timeout: 5000 });
    } finally {
      recover.mockRestore();
    }
  });

  it('keeps a thread started while the restore runs', async () => {
    const settings = JSON.parse(JSON.stringify(settingsStore.current));
    mockGroveBench.getSettings.mockResolvedValue(settings);
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    // Live in main but closed before the reload: the restore closes it.
    mockGroveBench.listSessions.mockResolvedValueOnce([
      { id: 'old', branch: 'feat-old', repoPath: '/repo', worktreePath: '/wt/old', status: 'running', agentType: 'claude-code', createdAt: 1 },
    ]);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'old', branch: 'feat-old', repoPath: '/repo', path: '/wt/old', createdAt: 1, lastActiveAt: 1 },
    ]);
    let openTabs!: (ids: string[]) => void;
    getOpenTabs.mockReturnValueOnce(new Promise((r) => { openTabs = r; }));
    mockGroveBench.closeSession.mockClear();

    render(App);
    await vi.waitFor(() => expect(getOpenTabs).toHaveBeenCalled(), { timeout: 5000 });
    // Started from the draft while the restore was still running; not in the
    // saved tabs yet.
    store.addSession({ id: 'new1', branch: 'main', repoPath: '/repo', status: 'running', direct: true }, false);
    openTabs([]);

    await vi.waitFor(() => expect(mockGroveBench.closeSession).toHaveBeenCalledWith('old'));
    expect(mockGroveBench.closeSession).not.toHaveBeenCalledWith('new1');
    expect(store.sessions.find((s) => s.id === 'new1')?.status).toBe('running');
  });

  it.each([
    ['stopped', 'on screen'], ['stopped', 'left again'],
    ['running', 'on screen'], ['running', 'left again'],
  ] as const)('keeps a closed thread, %s at first, opened while another project loads (%s)', async (was, then) => {
    const id = `opened-${was}-${then.replace(' ', '-')}`;
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/repo', '/slow']);
    mockGroveBench.listSessions.mockResolvedValueOnce(was === 'stopped' ? []
      : [{ id, branch: 'feat-x', repoPath: '/repo', worktreePath: `/wt/${id}`, status: 'running', agentType: 'claude-code', createdAt: 1 }]);
    let slow!: (threads: never[]) => void;
    mockGroveBench.listWorktrees.mockImplementation((repo: string) => (repo === '/slow'
      ? new Promise((r) => { slow = r; })
      : Promise.resolve([{ id, branch: 'feat-x', repoPath: '/repo', path: `/wt/${id}`, createdAt: 1, lastActiveAt: 1 }])));
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.resumeSession.mockResolvedValue({ id });
    mockGroveBench.closeSession.mockClear();
    mockGroveBench.notifyRestoreComplete.mockClear();
    const now = vi.spyOn(Date, 'now');
    try {
      render(App);
      await vi.waitFor(() => { expect(store.sessions.map((s) => s.id)).toEqual([id]); expect(slow).toBeDefined(); }, { timeout: 5000 });
      // Some time after the restore began.
      const later = Date.now() + 1000;
      now.mockReturnValue(later);
      store.activeSessionId = id;
      await vi.waitFor(() => expect(store.sessions[0].status).toBe('running'));
      if (then === 'left again') store.activeSessionId = null;
      flushSync();
      slow([]);
      await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });

      expect(mockGroveBench.closeSession).not.toHaveBeenCalled();
      expect(store.sessions[0].status).toBe('running');
    } finally {
      now.mockRestore();
      store.lastLeftAt.delete(id);
      mockGroveBench.listWorktrees.mockReset().mockResolvedValue([]);
      mockGroveBench.resumeSession.mockReset().mockResolvedValue({ id: '' });
    }
  });
});

describe('App shortcuts', () => {
  it('opens and closes Settings with Ctrl+,', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);

    await fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(settingsStore.panelOpen).toBe(true);
    await fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(settingsStore.panelOpen).toBe(false);

    // A Russian layout types another letter on that key.
    await fireEvent.keyDown(window, { key: 'б', code: 'Comma', ctrlKey: true });
    expect(settingsStore.panelOpen).toBe(true);
    await fireEvent.keyDown(window, { key: 'б', code: 'Comma', ctrlKey: true });
    expect(settingsStore.panelOpen).toBe(false);
  });

  it('starts a new thread with Ctrl+N in the project picked in the tiles, else the open thread\'s', async () => {
    mockGroveBench.listRepos.mockResolvedValue(['/repo', '/api']);
    render(App);
    await vi.waitFor(() => expect(store.repos).toEqual(['/repo', '/api']));
    store.sessions = [{ id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running' }] as typeof store.sessions;
    try {
      for (const [picked, project] of [['/api', '/api'], [null, '/repo']] as const) {
        store.activeSessionId = 'a';
        flushSync();
        pickedProjectStore.pick(picked);
        await fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
        expect(draftStore.draft?.repoPath).toBe(project);
        draftStore.discard();
      }
    } finally {
      pickedProjectStore.pick(null);
      draftStore.discard();
      mockGroveBench.listRepos.mockResolvedValue([]);
    }
  });

  it('goes to the landing with Ctrl+G, and the keyboard with it', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    getOpenTabs.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.setOpenTabs).toHaveBeenCalled(), { timeout: 5000 });
    store.sessions = [{ id: 'a', branch: 'feat-a', displayName: 'Fix it', repoPath: '/repo', status: 'running' }] as typeof store.sessions;
    store.activeSessionId = 'a';
    flushSync();
    (document.activeElement as HTMLElement).blur();
    try {
      await fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
      expect(store.activeSessionId).toBeNull();
      await vi.waitFor(() => expect(document.activeElement?.closest('main')).not.toBeNull());
    } finally {
      mockGroveBench.listRepos.mockResolvedValue([]);
    }
  });

  it('opens and closes the agent monitor with Ctrl+Shift+A', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);

    await fireEvent.keyDown(window, { key: 'A', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Agent monitor' })).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'A', ctrlKey: true, shiftKey: true });
    expect(agentMonitorStore.open).toBe(false);
  });

  it('opens and closes the command palette with Ctrl+K, but not over another dialog', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);
    const ctrl = (key: string) => fireEvent.keyDown(document.activeElement ?? window, { key, ctrlKey: true });
    try {
      await ctrl('k');
      expect(await screen.findByRole('dialog', { name: 'Run a command' })).toBeInTheDocument();
      // Nor does anything else open over it.
      await ctrl('r');
      expect(store.finderOpen).toBe(false);
      await ctrl('k');
      expect(screen.queryByRole('dialog', { name: 'Run a command' })).toBeNull();

      await ctrl('r');
      expect(await screen.findByRole('dialog', { name: 'Find a thread' })).toBeInTheDocument();
      await ctrl('k');
      expect(commandPaletteStore.open).toBe(false);
    } finally {
      store.finderOpen = false;
      commandPaletteStore.open = false;
    }
  });

  it('acts once when a shortcut is held down', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);
    const held = async (key: string, shiftKey = false) => {
      for (const repeat of [false, true, true, true]) {
        // Still taken, so nothing else acts on it.
        expect(await fireEvent.keyDown(window, { key, ctrlKey: true, shiftKey, repeat })).toBe(false);
      }
    };
    try {
      await held('k');
      expect(commandPaletteStore.open).toBe(true);
      commandPaletteStore.open = false;
      await held('r');
      expect(store.finderOpen).toBe(true);
      store.finderOpen = false;
      await held('A', true);
      expect(agentMonitorStore.open).toBe(true);
    } finally {
      commandPaletteStore.open = false;
      store.finderOpen = false;
      agentMonitorStore.open = false;
    }
  });

  it('docks Bookmarks beside the landing when no thread is open, and Ctrl+B closes it again', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);

    await fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(await screen.findByRole('complementary', { name: 'Bookmarks' })).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(screen.queryByRole('complementary', { name: 'Bookmarks' })).toBeNull();
  });

  it('docks Bookmarks beside a thread that is stopped, whose pane isn\'t shown', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);
    store.sessions = [{ id: 'gone', branch: 'feat-x', repoPath: '/repo', status: 'stopped' }];
    store.activeSessionId = 'gone';

    await fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(await screen.findByRole('complementary', { name: 'Bookmarks' })).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
  });
});

describe('App: back and forward between threads', () => {
  const alt = (key: string, over: KeyboardEventInit = {}, on: Element | Window = window) => fireEvent.keyDown(on, { key, code: key, altKey: true, ...over });

  /** Three running threads, opened in order, so 'h3' is open. */
  async function openThree() {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    store.sessions = ['h1', 'h2', 'h3'].map((id) => ({ id, branch: id, repoPath: '/repo', status: 'running' }));
    for (const id of ['h1', 'h2', 'h3']) {
      store.activeSessionId = id;
      flushSync();
    }
  }

  afterEach(() => {
    draftStore.discard();
    boardStore.close();
    store.finderOpen = false;
    for (const id of ['h1', 'h2', 'h3']) {
      store.removeSession(id);
      messageStore.setActiveTab(id, 'activity');
      messageStore.destroySession(id);
      previewStore.forget(id);
    }
  });

  it('goes back with Alt+Left and forward with Alt+Right, one thread a press', async () => {
    await openThree();
    // Always taken, so nothing else acts on it: fireEvent says false then.
    expect(await alt('ArrowLeft')).toBe(false);
    expect(store.activeSessionId).toBe('h2');
    expect(await alt('ArrowLeft', { repeat: true })).toBe(false);
    expect(store.activeSessionId).toBe('h2');
    await alt('ArrowLeft');
    expect(store.activeSessionId).toBe('h1');
    await alt('ArrowRight');
    expect(store.activeSessionId).toBe('h2');
  });

  it('leaves other keys alone, and the number pad, which types characters with Alt', async () => {
    await openThree();
    for (const over of [{ altKey: false }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { code: 'Numpad4' }]) {
      expect(await alt('ArrowLeft', over)).toBe(true);
    }
    expect(store.activeSessionId).toBe('h3');
  });

  it('does nothing behind a dialog', async () => {
    await openThree();
    store.finderOpen = true;
    await screen.findByRole('dialog', { name: 'Find a thread' });
    expect(await alt('ArrowLeft')).toBe(false);
    expect(store.activeSessionId).toBe('h3');
  });

  it('goes back from the board and from a draft, which is kept', async () => {
    await openThree();
    const before = settingsStore.current;
    settingsStore.current = { ...before, boardView: true };
    try {
      boardStore.show();
      flushSync();
      await alt('ArrowLeft');
      expect(store.activeSessionId).toBe('h3');
      expect(boardStore.open).toBe(false);

      draftStore.open('/repo');
      flushSync();
      expect(draftStore.visible).toBe(true);
      await alt('ArrowLeft');
      expect(store.activeSessionId).toBe('h3');
      expect(draftStore.draft).not.toBeNull();
    } finally {
      settingsStore.current = before;
    }
  });

  it("leaves the keys to Preview's page while the keyboard is in its panel", async () => {
    await openThree();
    previewStore.applyState('h3', 'user', { url: 'http://localhost:5173/', title: 'App', loading: false, canGoBack: true, canGoForward: true, error: null, crashed: false });
    messageStore.setActiveTab('h3', 'preview');
    const address = await screen.findByRole('textbox', { name: 'Address' }, { timeout: 5000 });
    mockGroveBench.previewCommand.mockClear();
    address.focus();
    await alt('ArrowLeft', {}, address);
    expect(mockGroveBench.previewCommand).toHaveBeenCalledExactlyOnceWith('h3', 'user', 'back');
    expect(store.activeSessionId).toBe('h3');

    // With the panel open but the keyboard elsewhere they are the threads'.
    address.blur();
    await alt('ArrowLeft', {}, document.body);
    expect(mockGroveBench.previewCommand).toHaveBeenCalledTimes(1);
    expect(store.activeSessionId).toBe('h2');
  });

  it('comes before a control that uses the arrow keys', async () => {
    await openThree();
    // A Segmented's option or a panel's edge: neither looks for Alt.
    const control = document.body.appendChild(document.createElement('button'));
    const used = vi.fn((e: Event) => e.preventDefault());
    control.addEventListener('keydown', used);
    try {
      await alt('ArrowLeft', {}, control);
      expect(store.activeSessionId).toBe('h2');
      expect(used).not.toHaveBeenCalled();
      await alt('ArrowLeft', { altKey: false }, control);
      expect(used).toHaveBeenCalledTimes(1);
    } finally {
      control.remove();
    }
  });

  it('leaves the keys to the shell in the terminal', async () => {
    await openThree();
    // As xterm builds it. It stops most keys itself, but not all.
    const xterm = document.body.appendChild(document.createElement('div'));
    xterm.className = 'terminal xterm';
    const input = xterm.appendChild(document.createElement('textarea'));
    try {
      expect(await alt('ArrowLeft', {}, input)).toBe(true);
      expect(store.activeSessionId).toBe('h3');
    } finally {
      xterm.remove();
    }
  });
});

describe('App unread flag', () => {
  /** Render the app, then put one working conversation in the background. */
  async function renderWithWorkingConversation() {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    render(App);
    await screen.findByText('Add a project to get started.', {}, { timeout: 5000 });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    store.sessions = [{ id: 'w', branch: 'feat-w', repoPath: '/repo', status: 'running' }] as any;
    // Its own flush first: a new conversation's setup resets its running flag.
    flushSync();
    messageStore.setIsRunning('w', true);
    flushSync();
  }

  it('marks a conversation unread when its turn finishes in the background', async () => {
    await renderWithWorkingConversation();

    messageStore.setIsRunning('w', false);
    flushSync();
    vi.advanceTimersByTime(TURN_SETTLE_MS);

    expect(store.needsAttention.w).toBe(true);
  });

  it('marks the open thread unread when its turn finishes while you are in another app, until you are back', async () => {
    let left = () => {};
    let back = () => {};
    mockGroveBench.onWindowBlur.mockImplementation(((callback: () => void) => { left = callback; return () => {}; }) as never);
    mockGroveBench.onWindowFocus.mockImplementation(((callback: () => void) => {
      const before = back;
      back = () => { before(); callback(); };
      return () => {};
    }) as never);
    try {
      await renderWithWorkingConversation();
      store.activeSessionId = 'w';
      flushSync();
      const turn = () => {
        messageStore.setIsRunning('w', true);
        flushSync();
        messageStore.setIsRunning('w', false);
        flushSync();
        vi.advanceTimersByTime(TURN_SETTLE_MS);
      };
      turn();
      expect(store.needsAttention.w).toBeUndefined();

      left();
      turn();
      expect(store.needsAttention.w).toBe(true);
      back();
      expect(store.needsAttention.w).toBeUndefined();
    } finally {
      back();
      mockGroveBench.onWindowBlur.mockReset().mockReturnValue(() => {});
      mockGroveBench.onWindowFocus.mockReset().mockReturnValue(() => {});
    }
  });

  it("has main name a linked project's branch after a turn, also once the thread's own has its name", async () => {
    await renderWithWorkingConversation();
    const autoName = mockGroveBench.autoNameBranch.mockClear();
    const turnEnds = async () => {
      messageStore.setIsRunning('w', false);
      flushSync();
      await vi.advanceTimersByTimeAsync(TURN_SETTLE_MS);
    };
    await turnEnds();
    expect(autoName).not.toHaveBeenCalled();

    mockGroveBench.getLinkedStatus.mockResolvedValue([{ repoPath: '/api', path: '/wt/api', branch: 'grove/w', uncommitted: 0, sync: null, base: 'main', unmerged: 0, loose: 0 }]);
    store.setLinkedRepos('w', ['/api']);
    messageStore.setIsRunning('w', true);
    flushSync();
    await turnEnds();
    await vi.waitFor(() => expect(autoName).toHaveBeenCalledExactlyOnceWith('w'), { timeout: 5000 });
    mockGroveBench.getLinkedStatus.mockResolvedValue([]);
  });

  it('keeps the open thread unread when it is marked so, until it is opened again', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    render(App);
    await screen.findByText('Add a project to get started.', {}, { timeout: 5000 });

    store.sessions = [
      { id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running' },
      { id: 'b', branch: 'feat-b', repoPath: '/repo', status: 'running' },
    ] as any;
    store.activeSessionId = 'a';
    flushSync();
    // What the sidebar's Mark as Unread does.
    store.markNeedsAttention('a');
    flushSync();
    expect(store.needsAttention.a).toBe(true);

    store.activeSessionId = 'b';
    flushSync();
    expect(store.needsAttention.a).toBe(true);
    store.activeSessionId = 'a';
    flushSync();
    expect(store.needsAttention.a).toBeUndefined();
  });

  it('brings back last run\'s unread flags, but not on a thread opened while they load', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    mockGroveBench.getUnreadSessions.mockImplementationOnce(async () => {
      // The projects have loaded and the user opened 'a' meanwhile.
      store.sessions = [
        { id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running' },
        { id: 'b', branch: 'feat-b', repoPath: '/repo', status: 'running' },
      ] as any;
      store.activeSessionId = 'a';
      return ['a', 'b'];
    });
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    flushSync();

    expect(store.needsAttention.a).toBeUndefined();
    expect(store.needsAttention.b).toBe(true);
  });

  it('brings back the flags of restored tabs, but not of closed threads, which count as dealt with', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'tab', branch: 'feat-a', repoPath: '/repo', path: '/wt/tab', createdAt: 1, lastActiveAt: 1 },
      { id: 'closed', branch: 'feat-b', repoPath: '/repo', path: '/wt/closed', createdAt: 2, lastActiveAt: 2 },
    ]);
    // Both come back stopped; only the saved tab is open, waiting to reconnect.
    getOpenTabs.mockResolvedValue(['tab']);
    mockGroveBench.notifyRestoreComplete.mockClear();
    mockGroveBench.getUnreadSessions.mockResolvedValueOnce(['tab', 'closed']);
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    flushSync();

    expect(store.deferredResume).toEqual({ tab: true });
    expect(store.needsAttention).toEqual({ tab: true });
  });

  /** Run with the taskbar badge on or off, whatever an earlier test left
   *  (CI shuffles them), then put the settings back. */
  async function withBadge(on: boolean, run: () => Promise<void>) {
    const before = JSON.parse(JSON.stringify(settingsStore.current)) as typeof settingsStore.current;
    const draftBefore = JSON.parse(JSON.stringify(settingsStore.draft)) as typeof settingsStore.draft;
    // The draft too: startup's load saves a draft that differs from current.
    const settings = { ...before, notifyTaskbarBadge: on };
    settingsStore.current = settings;
    settingsStore.draft = JSON.parse(JSON.stringify(settings)) as typeof settingsStore.draft;
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settings)));
    try {
      await run();
    } finally {
      settingsStore.current = before;
      settingsStore.draft = draftBefore;
      mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(before)));
      // The app's own load may still be on its way with this test's
      // setting: this one lands after it, so the next test starts from the
      // settings as they were.
      await settingsStore.load();
    }
  }

  it('leaves a closed thread out of the taskbar badge, as the sidebar does', () => withBadge(true, async () => {
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    render(App);
    await screen.findByText('Add a project to get started.', {}, { timeout: 5000 });

    store.sessions = [
      { id: 'open', branch: 'feat-a', repoPath: '/repo', status: 'running' },
      { id: 'closed', branch: 'feat-b', repoPath: '/repo', status: 'stopped' },
    ] as any;
    store.needsAttention = { open: true, closed: true };
    flushSync();

    expect(mockGroveBench.setAttentionBadge).toHaveBeenLastCalledWith(1, null, 1);
  }));

  it('counts a turn cut off when Grove Bench closed in open threads only, and lists only those', () => withBadge(true, async () => {
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue(['cut-a', 'cut-b', 'cut-closed'].map((id, i) => (
      { id, branch: `feat-${id}`, repoPath: '/repo', path: `/wt/${id}`, createdAt: i, lastActiveAt: i }
    )));
    getOpenTabs.mockResolvedValue(['cut-a', 'cut-b']);
    const preview = { firstPrompt: 'Run the tests', lastText: 'Running them', cutOff: { reason: 'update' as const, at: 5 } };
    mockGroveBench.getSessionPreviews.mockResolvedValue({ 'cut-a': preview, 'cut-b': preview, 'cut-closed': preview });
    // The toast slides in, which jsdom can't do.
    const realAnimate = Element.prototype.animate;
    Element.prototype.animate = vi.fn(() => ({ cancel: () => {}, currentTime: 0, onfinish: null }) as unknown as Animation);
    try {
      render(App);
      const toast = await screen.findByTestId('cut-off-toast', {}, { timeout: 5000 });

      expect(toast).toHaveTextContent('2 turns were cut off');
      // The page in the Preview makes room for what has this.
      expect(toast.closest('[data-notice]')).not.toBeNull();
      expect(toast).toHaveTextContent('feat-cut-b');
      expect(toast).not.toHaveTextContent('feat-cut-closed');
      expect(mockGroveBench.setAttentionBadge).toHaveBeenLastCalledWith(2, null, 2);
    } finally {
      cleanup();
      Element.prototype.animate = realAnimate;
      mockGroveBench.getSessionPreviews.mockResolvedValue({});
      sessionPreviewStore.previews = {};
    }
  }));

  it('still tells the tray how many threads need attention with the badge turned off', () => withBadge(false, async () => {
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    render(App);
    await screen.findByText('Add a project to get started.', {}, { timeout: 5000 });

    store.sessions = [{ id: 'open', branch: 'feat-a', repoPath: '/repo', status: 'running' }] as any;
    store.needsAttention = { open: true };
    flushSync();

    expect(mockGroveBench.setAttentionBadge).toHaveBeenLastCalledWith(0, null, 1);
  }));

  it('does not mark it unread when it is closed mid-turn', async () => {
    await renderWithWorkingConversation();

    // What Close Conversation does, then the 'stopped' status main sends back.
    store.updateStatus('w', 'stopped');
    messageStore.markSessionStopped('w');
    flushSync();
    vi.advanceTimersByTime(TURN_SETTLE_MS);

    expect(store.needsAttention.w).toBeUndefined();
  });
});

describe('App status from main', () => {
  it('keeps a new thread working on its first prompt when its agent comes up', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    const [onStatus] = mockGroveBench.onSessionStatus.mock.calls.at(-1) as unknown as [(id: string, status: string) => void];
    // Sent from the draft as the thread was added.
    store.sessions = [{ id: 'f', branch: 'feat-f', repoPath: '/repo', status: 'starting' }] as any;
    messageStore.addUserMessage('f', 'Add a hello world test');
    flushSync();

    // A worktree thread's agent is up: main says 'running' before system_init.
    onStatus('f', 'running');
    flushSync();

    expect(messageStore.getIsReady('f')).toBe(true);
    expect(messageStore.getIsRunning('f')).toBe(true);
    messageStore.destroySession('f');
  });
});

describe('App auto-resume', () => {
  /** Render the app and open stopped conversation 's', whose resume then
   *  succeeds. Returns the handler for statuses main sends. */
  async function openStoppedConversation() {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    const [onStatus] = mockGroveBench.onSessionStatus.mock.calls.at(-1) as unknown as [(id: string, status: string) => void];
    mockGroveBench.resumeSession.mockClear();
    mockGroveBench.resumeSession.mockResolvedValue({ id: 's' });

    store.sessions = [{ id: 's', branch: 'feat-s', repoPath: '/repo', status: 'stopped' }] as any;
    store.activeSessionId = 's';
    flushSync();
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(store.sessions[0].status).toBe('running'));
    return onStatus;
  }

  it('Ctrl+Shift+T passes over a thread being deleted', async () => {
    await openStoppedConversation();
    store.sessions = [...store.sessions, { id: 'older', branch: 'b', repoPath: '/repo', status: 'stopped' }, { id: 'going', branch: 'c', repoPath: '/repo', status: 'stopped' }] as any;
    store.pushRecentlyClosed('older');
    store.pushRecentlyClosed('going');
    store.deleting = new Set(['going']);
    mockGroveBench.resumeSession.mockClear();

    await fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    flushSync();

    store.deleting = new Set();
    expect(store.activeSessionId).toBe('older');
    expect(mockGroveBench.resumeSession.mock.calls.map((call: unknown[]) => call[0])).toEqual(['older']);
  });

  it('Ctrl+Shift+T reopens one thread, however long it is held', async () => {
    await openStoppedConversation();
    store.sessions = [...store.sessions, { id: 'first', branch: 'b', repoPath: '/repo', status: 'stopped' }, { id: 'last', branch: 'c', repoPath: '/repo', status: 'stopped' }] as any;
    store.pushRecentlyClosed('first');
    store.pushRecentlyClosed('last');
    mockGroveBench.resumeSession.mockClear();

    for (const repeat of [false, true, true]) {
      await fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true, repeat });
      flushSync();
    }
    expect(mockGroveBench.resumeSession.mock.calls.map((call: unknown[]) => call[0])).toEqual(['last']);

    // Let go and pressed again, it goes on to the one before.
    await fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    flushSync();
    expect(mockGroveBench.resumeSession.mock.calls.map((call: unknown[]) => call[0])).toEqual(['last', 'first']);
  });

  it('does not resume again in a loop when the resumed agent stops before connecting', async () => {
    const onStatus = await openStoppedConversation();

    // Its agent exits before it connects (e.g. it can't find the conversation).
    onStatus('s', 'stopped');
    flushSync();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(1);

    // Opening it again is a deliberate retry.
    store.activeSessionId = null;
    flushSync();
    store.activeSessionId = 's';
    flushSync();
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(2);
  });

  it('shows a thread whose agent is gone, and starts it once another agent is picked', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    const { list, loaded } = agentsStore;
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {} }];
    agentsStore.loaded = true;
    mockGroveBench.resumeSession.mockClear();
    mockGroveBench.resumeSession.mockRejectedValueOnce(new Error('This thread ran on an agent that has been removed (codex).'));
    try {
      store.sessions = [{ id: 's', branch: 'feat-s', repoPath: '/repo', status: 'stopped', agentType: 'acp-codex' }] as any;
      store.activeSessionId = 's';
      flushSync();
      // Failed, with its pane and so its message box, and not tried in a loop.
      await vi.waitFor(() => expect(store.sessions[0].status).toBe('error'));
      flushSync();
      expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(1);

      mockGroveBench.resumeSession.mockResolvedValue({ id: 's' });
      store.sessions[0].agentType = 'claude-code';
      flushSync();
      await vi.waitFor(() => expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(store.sessions[0].status).toBe('running'));
    } finally {
      agentsStore.list = list;
      agentsStore.loaded = loaded;
    }
  });

  it('still resumes an agent that stops after it connected', async () => {
    const onStatus = await openStoppedConversation();

    onStatus('s', 'running');
    onStatus('s', 'stopped');
    flushSync();
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(2);
  });

  it('starts an agent that dies each time only once more, and leaves the thread to type in', async () => {
    const onStatus = await openStoppedConversation();
    onStatus('s', 'running');
    onStatus('s', 'stopped');
    flushSync();
    await vi.waitFor(() => expect(store.sessions[0].status).toBe('running'));

    onStatus('s', 'running');
    onStatus('s', 'stopped');
    flushSync();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(2);
    // Its pane stays, and shows it as failed: a message starts the agent.
    expect(store.sessions[0].status).toBe('error');
    expect(messageStore.canSendNow('s')).toBe(true);

    // The message did, and the agent died again.
    onStatus('s', 'running');
    onStatus('s', 'stopped');
    flushSync();
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(2);
  });
});

describe('App: an agent that ends by itself', () => {
  type OnStatus = (id: string, status: string) => void;
  let threads: string[] = [];
  const tabs = mockGroveBench as unknown as { setOpenTabs: ReturnType<typeof vi.fn> };

  /** Threads in the background, each in a turn unless `idle`. Each test has
   *  its own: a turn's end counts a moment later (TURN_SETTLE_MS). */
  async function renderThreads(ids: string[], idle = false): Promise<OnStatus> {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    const [onStatus] = mockGroveBench.onSessionStatus.mock.calls.at(-1) as unknown as [OnStatus];
    threads = ids;
    store.sessions = ids.map((id) => ({ id, branch: `feat-${id}`, repoPath: '/repo', status: 'running' })) as any;
    flushSync();
    await vi.waitFor(() => { for (const id of ids) expect(messageStore.isHistoryLoaded(id)).toBe(true); });
    for (const id of ids) {
      messageStore.setIsReady(id, true);
      if (idle) continue;
      messageStore.submitMessage(id, { displayText: 'Go', outgoing: 'Go' });
      // Main has logged it: the turn is under way.
      messageStore.ingestEvent(id, { type: 'user_message', text: 'Go', uuid: mockGroveBench.sendMessage.mock.calls.at(-1)![4].uuid });
    }
    flushSync();
    mockGroveBench.notify.mockClear();
    mockGroveBench.resumeSession.mockClear();
    return onStatus;
  }

  /** What main sends when an agent's process goes. */
  function die(onStatus: OnStatus, id: string) {
    messageStore.ingestEvent(id, { type: 'error', message: 'Claude Code process exited with code 1' });
    messageStore.ingestEvent(id, { type: 'process_exit' });
    onStatus(id, 'stopped');
    flushSync();
  }
  const noticesSent = () => new Promise((r) => setTimeout(r, AGENTS_ENDED_MS + 50));

  afterEach(() => {
    for (const id of threads) messageStore.destroySession(id);
    threads = [];
  });

  it('keeps the thread open, failed and unread, and says so once', async () => {
    const onStatus = await renderThreads(['cut']);
    messageStore.submitMessage('cut', { displayText: 'Next', outgoing: 'Next' });

    die(onStatus, 'cut');
    await noticesSent();

    expect(store.isOpenTab(store.sessions[0])).toBe(true);
    expect(sessionSpriteState(store.sessions[0])).toBe('error');
    expect(store.isUnread(store.sessions[0])).toBe(true);
    // Open again after a restart.
    expect(tabs.setOpenTabs).toHaveBeenLastCalledWith(['cut']);
    expect(messageStore.isQueuePaused('cut')).toBe(true);
    expect(mockGroveBench.notify.mock.calls).toEqual([[expect.objectContaining({ kind: 'turn_complete', sessionId: 'cut', body: 'The agent stopped before it finished' })]]);
    // Not started again behind the user's back; opening it does.
    expect(mockGroveBench.resumeSession).not.toHaveBeenCalled();
    store.activeSessionId = 'cut';
    flushSync();
    expect(mockGroveBench.resumeSession).toHaveBeenCalledTimes(1);
  });

  it('marks the open thread unread too, when its agent goes while you are in another app', async () => {
    const onStatus = await renderThreads(['open']);
    store.activeSessionId = 'open';
    flushSync();
    windowLeft();
    try {
      die(onStatus, 'open');
      expect(store.needsAttention).toEqual({ open: true });
    } finally {
      windowBack();
    }
    expect(store.needsAttention).toEqual({});
    await noticesSent();
  });

  it('keeps an idle thread open without a word', async () => {
    const onStatus = await renderThreads(['idle'], true);

    die(onStatus, 'idle');
    await noticesSent();

    expect(store.isOpenTab(store.sessions[0])).toBe(true);
    expect(sessionSpriteState(store.sessions[0])).toBe('sleeping');
    expect(store.isUnread(store.sessions[0])).toBe(false);
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('sends one notification for agents that go together', async () => {
    const onStatus = await renderThreads(['x', 'y', 'z']);

    for (const id of ['x', 'y', 'z']) die(onStatus, id);
    await noticesSent();

    expect(store.sessions.every((s) => store.isUnread(s))).toBe(true);
    expect(mockGroveBench.notify.mock.calls).toEqual([[expect.objectContaining({ sessionId: 'x', body: 'The agent stopped before it finished, and so did 2 other threads' })]]);
  });

  describe('a turn that finishes', () => {
    const end = (id: string, isError = false) => {
      messageStore.ingestEvent(id, { type: 'result', subtype: 'success', isError });
      flushSync();
    };
    const settled = () => new Promise((r) => setTimeout(r, TURN_SETTLE_MS + 100));
    const said = () => (mockGroveBench.notify.mock.calls as unknown as [{ body: string }][]).map(([req]) => req.body);

    it('is said once the queued messages are done too', async () => {
      await renderThreads(['queue']);
      for (const text of ['Two', 'Three']) messageStore.submitMessage('queue', { displayText: text, outgoing: text });
      end('queue');
      await settled();
      end('queue');
      await settled();
      expect(said()).toEqual([]);
      end('queue');
      await settled();
      expect(said()).toEqual(['Agent finished a turn']);
    });

    const agentStarts = (id: string) => messageStore.ingestEvent(id, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    const agentEnds = (id: string) => {
      messageStore.ingestEvent(id, { type: 'task_notification', taskId: 'a1', taskStatus: 'completed', summary: 'Done', outputFile: '' });
      flushSync();
    };
    /** The agent begins a turn, and hasn't said anything in it yet. */
    const turnOpens = (id: string) => {
      messageStore.ingestEvent(id, { type: 'system_init', sessionId: id, model: 'opus', tools: [] });
      flushSync();
    };

    it('is said once the agent has reported on those it left in the background, however slowly it starts', async () => {
      await renderThreads(['bg']);
      agentStarts('bg');
      end('bg');
      await settled();
      agentEnds('bg');
      await settled();
      turnOpens('bg');
      await settled();
      expect(said()).toEqual([]);
      messageStore.ingestEvent('bg', { type: 'partial_text', text: 'They found it' });
      flushSync();
      end('bg');
      await settled();
      expect(said()).toEqual(['Agent finished a turn']);
    });

    it('is said after a while when the agent has nothing to report on them', async () => {
      const { goesOnMs } = messageStore;
      messageStore.goesOnMs = 300;
      try {
        await renderThreads(['quiet']);
        agentStarts('quiet');
        end('quiet');
        agentEnds('quiet');
        await vi.waitFor(() => expect(said()).toEqual(['Agent finished a turn']), { timeout: 5000 });
      } finally {
        messageStore.goesOnMs = goesOnMs;
      }
    });

    it('waits for a turn the agent begins right after another', async () => {
      await renderThreads(['next']);
      end('next');
      turnOpens('next');
      await settled();
      expect(said()).toEqual([]);
      end('next');
      await settled();
      expect(said()).toEqual(['Agent finished a turn']);
    });

    it('is said with a queue that waits for you: paused, or its next message open in the box', async () => {
      await renderThreads(['paused', 'editing']);
      for (const id of ['paused', 'editing']) messageStore.submitMessage(id, { displayText: 'Two', outgoing: 'Two' });
      messageStore.pauseQueue('paused');
      messageStore.editQueuedMessage('editing', messageStore.getQueue('editing')[0].id);
      end('paused');
      end('editing');
      await settled();
      expect(said()).toEqual(['Agent finished a turn', 'Agent finished a turn']);
    });

    it('is said at once when it failed, and only then', async () => {
      await renderThreads(['fail']);
      messageStore.submitMessage('fail', { displayText: 'Two', outgoing: 'Two' });
      end('fail', true);
      expect(said()).toEqual(['Agent turn ended with an error']);
      await settled();
      expect(said()).toHaveLength(1);
    });

    it('is not said as well when the agent goes, or is stopped, right after it', async () => {
      const onStatus = await renderThreads(['gone', 'stopped']);
      messageStore.ingestEvent('gone', { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
      end('gone');
      die(onStatus, 'gone');
      end('stopped');
      messageStore.markSessionStopped('stopped', { byUser: true });
      flushSync();
      await settled();
      expect(said()).toEqual(['The agent stopped before it finished']);
    });

    it('is not said of a turn that was stopped, whose result comes after the stop', async () => {
      await renderThreads(['by-hand', 'at-limit']);
      messageStore.markSessionStopped('by-hand', { byUser: true, keepBackground: true });
      messageStore.markSessionStopped('at-limit', { byUser: false });
      for (const id of ['by-hand', 'at-limit']) end(id);
      await settled();
      expect(said()).toEqual([]);
    });
  });

  it('leaves a thread the user closed closed', async () => {
    const onStatus = await renderThreads(['closed']);

    // What Close Thread does, then what main sends back.
    store.updateStatus('closed', 'stopped');
    messageStore.ingestEvent('closed', { type: 'process_exit' });
    onStatus('closed', 'stopped');
    flushSync();
    await noticesSent();

    expect(store.isOpenTab(store.sessions[0])).toBe(false);
    expect(store.needsAttention.closed).toBeUndefined();
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('says nothing and starts nothing as Grove Bench quits, and keeps the tabs', async () => {
    const onStatus = await renderThreads(['quit', 'quit-open']);
    store.activeSessionId = 'quit-open';
    flushSync();
    const [closing] = mockGroveBench.onAppClosing.mock.calls.at(-1) as unknown as [() => void];

    closing();
    for (const id of ['quit', 'quit-open']) {
      messageStore.ingestEvent(id, { type: 'process_exit' });
      onStatus(id, 'stopped');
    }
    flushSync();
    await noticesSent();

    expect(tabs.setOpenTabs).toHaveBeenLastCalledWith(['quit', 'quit-open']);
    expect(store.needsAttention).toEqual({});
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
    expect(mockGroveBench.resumeSession).not.toHaveBeenCalled();
  });

  it("says when an agent couldn't start, and lets a new message go ahead of the queue", async () => {
    const onStatus = await renderThreads(['nostart']);
    messageStore.submitMessage('nostart', { displayText: 'Next', outgoing: 'Next' });

    messageStore.ingestEvent('nostart', { type: 'error', message: 'spawn failed' });
    onStatus('nostart', 'error');
    onStatus('nostart', 'error');
    flushSync();

    expect(mockGroveBench.notify.mock.calls).toEqual([[expect.objectContaining({ sessionId: 'nostart', body: "The agent couldn't start" })]]);
    expect(messageStore.isQueuePaused('nostart')).toBe(true);
    expect(messageStore.submitMessage('nostart', { displayText: 'Again', outgoing: 'Again' })).toBe('sent');
  });

  it("doesn't read out that the open thread's agent couldn't start right after why", async () => {
    const onStatus = await renderThreads(['whynot', 'other']);
    mockGroveBench.notify.mockResolvedValue(true);
    announcer.lines = [];
    try {
      store.activeSessionId = 'whynot';
      flushSync();
      sayError('whynot', 'spawn failed');
      onStatus('whynot', 'error');
      onStatus('other', 'error');
      await vi.waitFor(() => expect(announcer.lines.map((l) => l.text)).toEqual(['spawn failed', "feat-other: The agent couldn't start"]), { timeout: 5000 });
      expect(mockGroveBench.notify).toHaveBeenCalledTimes(2);
    } finally {
      mockGroveBench.notify.mockResolvedValue(false);
      announcer.lines = [];
    }
  });
});

describe('App: back in the window', () => {
  it('reads the git status of the thread on screen again', async () => {
    const { gitStatusStore } = await import('./stores/gitStatus.svelte.js');
    const settings = JSON.parse(JSON.stringify(settingsStore.current)) as typeof settingsStore.current;
    mockGroveBench.getSettings.mockResolvedValue(settings);
    let focused = () => {};
    mockGroveBench.onWindowFocus.mockImplementation(((callback: () => void) => {
      focused = callback;
      return () => {};
    }) as never);
    render(App);
    await screen.findByText('Add a project to get started.');
    const refresh = vi.spyOn(gitStatusStore, 'refresh').mockResolvedValue(undefined);
    try {
      store.sessions = [{ id: 'on-screen', branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
      store.activeSessionId = 'on-screen';
      focused();
      expect(refresh).toHaveBeenCalledWith('on-screen');
    } finally {
      refresh.mockRestore();
    }
  });
});

describe('App: a notification that is clicked', () => {
  async function renderWith(ids: string[]): Promise<(id: string) => void> {
    render(App);
    await screen.findByText('Add a project to get started.', {}, { timeout: 5000 });
    const calls = (mockGroveBench as unknown as { onFocusSession: ReturnType<typeof vi.fn> }).onFocusSession.mock.calls;
    store.sessions = ids.map((id) => ({ id, branch: id, repoPath: '/repo', status: 'running' })) as never;
    flushSync();
    return calls.at(-1)![0] as (id: string) => void;
  }
  const extra: HTMLElement[] = [];
  const add = (html: string) => {
    const el = document.createElement('div');
    el.innerHTML = html;
    document.body.append(el);
    extra.push(el);
    return el;
  };

  afterEach(() => {
    for (const el of extra.splice(0)) el.remove();
    settingsStore.unsavedKeys.clear();
    settingsStore.panelOpen = false;
    helpStore.close();
  });

  it('closes Settings and Help over its thread', async () => {
    const click = await renderWith(['asked']);
    settingsStore.panelOpen = true;
    helpStore.show();
    click('asked');
    expect(store.activeSessionId).toBe('asked');
    expect(settingsStore.panelOpen).toBe(false);
    expect(helpStore.open).toBe(false);
  });

  it('leaves Settings open with something typed that closing would drop', async () => {
    const click = await renderWith(['asked']);
    const keeps = () => {
      settingsStore.panelOpen = true;
      click('asked');
      return settingsStore.panelOpen;
    };
    settingsStore.unsavedKeys.set('k', { name: 'the key', lost: false });
    expect(keeps()).toBe(true);
    settingsStore.unsavedKeys.clear();

    const field = add('<input data-own-button>').querySelector('input')!;
    expect(keeps()).toBe(false);
    field.value = 'npm *';
    expect(keeps()).toBe(true);
    field.value = '';

    // A dialog over it, with a form of its own.
    add('<div aria-modal="true"></div><div aria-modal="true"></div>');
    expect(keeps()).toBe(true);
  });

  it('leaves both open for a thread that is gone', async () => {
    const click = await renderWith(['asked']);
    settingsStore.panelOpen = true;
    click('deleted');
    expect(settingsStore.panelOpen).toBe(true);
  });
});

describe('App: a thread that comes on screen', () => {
  it('reads its git status again, if it has been read before', async () => {
    const { gitStatusStore } = await import('./stores/gitStatus.svelte.js');
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);
    await screen.findByText('Add a project to get started.');
    const refresh = vi.spyOn(gitStatusStore, 'refresh').mockResolvedValue(undefined);
    try {
      store.sessions = ['back', 'first', 'folder'].map((id) => ({ id, branch: 'feat', repoPath: '/repo', status: 'running', noGit: id === 'folder' })) as never;
      gitStatusStore.statusBySession = { back: { entries: [] }, folder: { entries: [] } };
      for (const id of ['first', 'folder', 'back']) {
        refresh.mockClear();
        store.activeSessionId = id;
        flushSync();
        expect(refresh.mock.calls.some(([asked]) => asked === id)).toBe(id === 'back');
      }
    } finally {
      refresh.mockRestore();
      gitStatusStore.statusBySession = {};
    }
  });
});

describe('App: a thread whose history is loading', () => {
  async function openLoadingThread(groveCharacters: boolean) {
    mockGroveBench.getSettings.mockResolvedValue({ ...JSON.parse(JSON.stringify(settingsStore.current)), groveCharacters });
    mockGroveBench.listRepos.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    mockGroveBench.notifyRestoreComplete.mockClear();
    render(App);
    await vi.waitFor(() => expect(mockGroveBench.notifyRestoreComplete).toHaveBeenCalled(), { timeout: 5000 });
    // Its agent is up; only the history is still on its way.
    store.sessions = [{ id: 'h', branch: 'feat-h', repoPath: '/repo', status: 'running' }] as any;
    store.activeSessionId = 'h';
    flushSync();
  }

  const original = mockGroveBench.getEventHistoryPage.getMockImplementation();
  afterEach(() => {
    if (original) mockGroveBench.getEventHistoryPage.mockImplementation(original);
    messageStore.destroySession('h');
    settingsStore.current.groveCharacters = true;
  });

  it.each([true, false])('says it is loading the thread, not starting its agent (grove characters %s)', async (grove) => {
    mockGroveBench.getEventHistoryPage.mockImplementation(() => new Promise(() => {}));
    await openLoadingThread(grove);
    expect(await screen.findByText('Loading thread...')).toBeInTheDocument();
    expect(screen.queryByText('Starting agent...')).toBeNull();
  });
});

describe('App board (alpha)', () => {
  // The settings as they were, so these tests leave the board off after them.
  let settingsBefore: typeof settingsStore.current;
  let draftBefore: typeof settingsStore.draft;
  beforeEach(() => {
    settingsBefore = JSON.parse(JSON.stringify(settingsStore.current)) as typeof settingsStore.current;
    draftBefore = JSON.parse(JSON.stringify(settingsStore.draft)) as typeof settingsStore.draft;
    // No projects or threads unless a test adds them: in a shuffled run the
    // test before may have left some to restore, and their cards would hide
    // the empty board.
    mockGroveBench.listRepos.mockResolvedValue([]);
    mockGroveBench.listWorktrees.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
  });

  afterEach(() => {
    boardStore.close();
    settingsStore.current = settingsBefore;
    settingsStore.draft = draftBefore;
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsBefore)));
    mockGroveBench.listRepos.mockResolvedValue([]);
    mockGroveBench.listWorktrees.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
  });

  // The draft too: startup's settingsStore.load() saves a draft that differs
  // from `current` first, which would put the board back off.
  function withBoard() {
    const settings = { ...JSON.parse(JSON.stringify(settingsStore.current)), boardView: true };
    mockGroveBench.getSettings.mockResolvedValue(settings);
    settingsStore.current = settings;
    settingsStore.draft = JSON.parse(JSON.stringify(settings)) as typeof settingsStore.draft;
  }

  it('shows the board in the main pane, and gives way when a thread opens', async () => {
    withBoard();
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'a', branch: 'feat-a', repoPath: '/repo', path: '/wt/a', createdAt: 1, lastActiveAt: 1 },
    ]);
    getOpenTabs.mockResolvedValue(['a']);
    render(App);
    // Restored at startup: an open tab, asleep until it is opened.
    expect(await screen.findByText('Pick a thread', {}, { timeout: 5000 })).toBeInTheDocument();

    boardStore.show();
    expect(await screen.findByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(document.querySelector('[data-board-column="review"] [data-board-card="a"]')).not.toBeNull();
    expect(screen.queryByText('Pick a thread')).toBeNull();

    store.activeSessionId = 'a';
    flushSync();
    expect(boardStore.open).toBe(false);
    expect(document.querySelector('[data-board]')).toBeNull();
  });

  it('closes when its setting is turned off', async () => {
    withBoard();
    // No threads, whatever the test before left in these mocks, so the
    // board's empty state shows.
    mockGroveBench.listRepos.mockResolvedValue([]);
    mockGroveBench.listWorktrees.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
    render(App);
    boardStore.show();
    expect(await screen.findByText('No open threads', {}, { timeout: 5000 })).toBeInTheDocument();

    settingsStore.current = { ...settingsStore.current, boardView: false };
    flushSync();
    expect(boardStore.open).toBe(false);
  });
});

describe('App grove map (alpha)', () => {
  // The draft too: startup's settingsStore.load() saves a draft that differs
  // from `current` first, which would put the setting back.
  function withGroveMap(on: boolean) {
    const settings = { ...JSON.parse(JSON.stringify(settingsStore.current)), groveMap: on, boardView: false };
    mockGroveBench.getSettings.mockResolvedValue(settings);
    settingsStore.current = settings;
    settingsStore.draft = JSON.parse(JSON.stringify(settings)) as typeof settingsStore.draft;
  }

  beforeEach(() => {
    mockGroveBench.listRepos.mockResolvedValue(['/repo']);
    mockGroveBench.listWorktrees.mockResolvedValue([
      { id: 'a', branch: 'feat-a', repoPath: '/repo', path: '/wt/a', createdAt: 1, lastActiveAt: 1 },
    ]);
    getOpenTabs.mockResolvedValue(['a']);
  });

  afterEach(() => {
    mockGroveBench.listRepos.mockResolvedValue([]);
    mockGroveBench.listWorktrees.mockResolvedValue([]);
    getOpenTabs.mockResolvedValue([]);
  });

  it('shows the map in place of the Pick a thread list with its setting on', async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    withGroveMap(true);
    render(App);
    expect(await screen.findByRole('group', { name: 'Threads by project' }, { timeout: 5000 })).toBeInTheDocument();
    expect(document.querySelector('[data-seat="a"]')).not.toBeNull();

    settingsStore.current = { ...settingsStore.current, groveMap: false };
    flushSync();
    expect(await screen.findByText('Or choose one from the sidebar.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Threads by project' })).toBeNull();
    getContext.mockRestore();
  });

  it('goes back to the landing with Ctrl+G, whichever it is', async () => {
    withGroveMap(false);
    render(App);
    expect(await screen.findByText('Pick a thread', {}, { timeout: 5000 })).toBeInTheDocument();
    store.activeSessionId = 'a';
    flushSync();
    expect(screen.queryByText('Pick a thread')).toBeNull();

    await fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
    expect(store.activeSessionId).toBeNull();
    // The landing: its resume fails against the mocks, so the thread may
    // no longer count as open by now.
    expect(await screen.findByText(/^(Pick a thread|No open threads)$/)).toBeInTheDocument();
  });
});

describe('App New follow-up dialog', () => {
  it('opens when asked for, from the drawer or the board', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(App);
    followUpsStore.openAdd();
    expect(await screen.findByRole('dialog', { name: 'New follow-up' }, { timeout: 5000 })).toBeInTheDocument();
    followUpsStore.closeAdd();
  });
});

describe('App: Follow-ups with no thread open', () => {
  it("takes its width from the room beside the sidebar, not from the sidebar's too", async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    // jsdom has no layout: an 800px window with a 320px sidebar.
    const observer = globalThis.ResizeObserver;
    const rect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')!;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(el: Element) { if (el.tagName === 'MAIN') this.cb(); }
      unobserve() {}
      disconnect() {}
    });
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', { ...rect, value: () => ({ left: 320, right: 800, top: 0, bottom: 0, width: 480, height: 0 }) });
    try {
      render(App);
      followUpsStore.toggleDrawer(true);
      await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-dock="followups"]')?.style.width).toBe('256px'), { timeout: 5000 });
    } finally {
      followUpsStore.toggleDrawer(false);
      Object.defineProperty(Element.prototype, 'getBoundingClientRect', rect);
      vi.stubGlobal('ResizeObserver', observer);
    }
  });

  it('goes on following the window, and the sidebar, once the room is all its own', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    // jsdom has no layout: the sidebar, then the dock up to the window's edge,
    // and nothing left for the page between them.
    let sidebar = 320;
    let edge = 560;
    const observer = globalThis.ResizeObserver;
    const rect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')!;
    const observed: { el: Element; cb: () => void }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(el: Element) { observed.push({ el, cb: this.cb }); }
      unobserve() {}
      disconnect() {}
    });
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', { ...rect, value: () => ({ left: sidebar, right: edge, top: 0, bottom: 0, width: 0, height: 0 }) });
    const resized = (el: Element | null) => { for (const o of observed) if (o.el === el) o.cb(); };
    const width = () => document.querySelector<HTMLElement>('[data-dock="followups"]')?.style.width;
    try {
      render(App);
      followUpsStore.toggleDrawer(true);
      const main = document.querySelector('main')!;
      await vi.waitFor(() => expect(document.querySelector('[data-dock="followups"]')).not.toBeNull(), { timeout: 5000 });
      resized(main);
      await vi.waitFor(() => expect(width()).toBe('240px'), { timeout: 5000 });
      // The page has no width to lose, so only what is around it changes size.
      edge = 512;
      resized(main.parentElement);
      await vi.waitFor(() => expect(width()).toBe('192px'), { timeout: 5000 });
      sidebar = 360;
      resized(main.previousElementSibling);
      await vi.waitFor(() => expect(width()).toBe('152px'), { timeout: 5000 });
    } finally {
      followUpsStore.toggleDrawer(false);
      Object.defineProperty(Element.prototype, 'getBoundingClientRect', rect);
      vi.stubGlobal('ResizeObserver', observer);
    }
  });
});

describe('App: threads out of sight', () => {
  it('reads out what happens in them, in a live region that is there from the start, and counts them in the window title', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    mockGroveBench.notify.mockResolvedValue(true);
    announcer.lines = [];
    try {
      render(App);
      const region = screen.getByTestId('announcer');
      expect(region).toHaveAttribute('aria-live', 'polite');
      expect(region.textContent).toBe('');
      store.sessions = [{ id: 'far', branch: 'feat-far', repoPath: '/repo', status: 'running' }];
      flushSync();
      expect(document.title).toBe('Grove Bench');
      notifyOs('turn_complete', 'far', 'Agent finished a turn');
      store.markNeedsAttention('far');
      flushSync();
      await vi.waitFor(() => expect(region).toHaveTextContent('feat-far: Agent finished a turn'));
      expect(document.title).toBe('(1) Grove Bench');
    } finally {
      mockGroveBench.notify.mockResolvedValue(false);
    }
  });
});
