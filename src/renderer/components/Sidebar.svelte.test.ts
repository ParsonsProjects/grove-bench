import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import Sidebar from './Sidebar.svelte';
import { store } from '../stores/sessions.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import { panelStore } from '../stores/panels.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { GitStatusResult } from '../../shared/types.js';
import { NOT_ON_GITHUB } from '../../shared/github-links.js';
import { DEFAULT_REPO_COLORS } from '../lib/repo-colors.js';
import { HOLD_MS } from '../lib/held-ctrl.js';
import { AGENT_SPRITES } from '../lib/agent-sprite.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { groupStore } from '../stores/groups.svelte.js';
import { todoStore } from '../stores/todo.svelte.js';
import { pinStore } from '../stores/pins.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { cleanupStore } from '../stores/cleanup.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { memoryStore } from '../stores/memory.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { goInHistory } from '../lib/go-in-history.js';
import { threadActionsStore } from '../stores/threadActions.svelte.js';
import { addProjectStore } from '../stores/addProject.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { sidebarViewsStore } from '../stores/sidebarViews.svelte.js';
import { DEFAULT_VIEW_ID, starterViews, type SidebarView, type SidebarViewFolds } from '../../shared/sidebar-views.js';

/** Start the sidebar in a view: a starter view by id, or views of your own.
 *  Open is a plain list here, so its status chips show; its headings have
 *  tests of their own (Sidebar as an inbox). */
const flatViews = () => starterViews().map((v) => (v.id === DEFAULT_VIEW_ID ? { ...v, groupBy: null } : v));
function useView(activeId: string, { views = flatViews(), folds = {} }: { views?: SidebarView[]; folds?: SidebarViewFolds } = {}) {
  mockGroveBench.getSidebarViews.mockResolvedValue({ views, activeId });
  mockGroveBench.getSidebarViewFolds.mockResolvedValue(folds);
  // What it starts with before the read above answers.
  if (activeId === DEFAULT_VIEW_ID) sidebarViewsStore.views = views;
}

/** Render, and wait for the saved views to be read, so the list is the
 *  view's and not the one it starts with. */
async function renderSidebar() {
  const result = render(Sidebar);
  await waitFor(() => expect(sidebarViewsStore.ready).toBe(true));
  await tick();
  return result;
}

beforeEach(() => {
  // Call counts start from zero in every test, whatever ran before it.
  vi.clearAllMocks();
  useView(DEFAULT_VIEW_ID);
  store.repos = ['/repo-a'];
  store.sessions = [
    { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
  ] as any;
  store.activeSessionId = 's1';
  store.finderOpen = false;
  sessionPreviewStore.previews = {};
  mockGroveBench.getSessionPreviews.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  settingsStore.panelOpen = false;
  vi.restoreAllMocks();
  // One main left out isn't asked for again at once.
  for (const [ids] of mockGroveBench.getSessionPreviews.mock.calls as unknown as [string[]][]) ids.forEach((id) => sessionPreviewStore.invalidate(id));
  mockGroveBench.getSessionPreviews.mockReset();
  sidebarViewsStore.resetForTests();
  useView(DEFAULT_VIEW_ID);
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  store.finderOpen = false;
  store.deferredResume = {};
  store.sessionSort = { key: 'name', dir: 'asc' };
  messageStore.messagesBySession = {};
  messageStore.isRunning = {};
  messageStore.activityBySession = {};
  // destroy, not a reset, so a finished task's auto-remove timer goes too.
  for (const id of Object.keys(backgroundTaskStore.tasksBySession)) backgroundTaskStore.destroy(id);
});

describe('Sidebar session rows', () => {
  it("brings a thread's row into view when it opens, and leaves the list alone after", async () => {
    store.sessions = [...store.sessions, { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Flaky retries' }] as any;
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { shown.push(this.textContent ?? ''); };
    try {
      await renderSidebar();
      shown.length = 0;
      store.activeSessionId = 's2';
      await waitFor(() => expect(shown).toEqual([expect.stringContaining('Flaky retries')]));
      messageStore.setIsRunning('s2', true);
      await tick();
      await tick();
      expect(shown).toHaveLength(1);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('shows the running tool as the row subtitle while the agent works', async () => {
    messageStore.setIsRunning('s1', true);
    messageStore.activityBySession['s1'] = {
      activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test',
    };
    render(Sidebar);
    expect(await screen.findByText('Bash: npm test')).toBeInTheDocument();
  });

  it('counts the files changed in the worktree, not everything on the branch', async () => {
    const entry = (filePath: string) => ({ filePath, status: 'modified' as const, staged: false });
    // The Changes tab lists 3 files changed on the branch; 1 isn't committed yet.
    gitStatusStore.statusBySession = { s1: { entries: [entry('a.ts'), entry('b.ts'), entry('c.ts')], baseRef: 'main', uncommitted: 1 } };
    try {
      render(Sidebar);
      expect(await screen.findByTitle('1 changed file in the worktree')).toHaveTextContent('±1');
    } finally {
      gitStatusStore.statusBySession = {};
    }
  });

  it('shows the last conversation text when the agent is idle', async () => {
    messageStore.messagesBySession['s1'] = [
      { kind: 'user', id: 'u1', text: 'improve the sidebar' },
      { kind: 'text', id: 'a1', text: 'Sidebar rows now show context', uuid: '' },
    ];
    render(Sidebar);
    expect(await screen.findByText('Sidebar rows now show context')).toBeInTheDocument();
  });

  it('shows a waiting subtitle when a permission is pending', async () => {
    messageStore.messagesBySession['s1'] = [
      { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Write', toolInput: {}, toolUseId: 't1', resolved: false },
    ];
    render(Sidebar);
    expect(await screen.findByText('Wants to edit a file')).toBeInTheDocument();
  });

  it('uses the main-process preview for sessions with no loaded messages', async () => {
    store.sessions = [
      { id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' },
    ] as any;
    mockGroveBench.getSessionPreviews.mockResolvedValue({
      s2: { firstPrompt: 'fix the parser bug', lastText: 'parser fixed' },
    });
    // Stopped sessions live in the inactive tree, which is collapsed by default.
    useView('projects');
    render(Sidebar);
    expect(await screen.findByText('parser fixed')).toBeInTheDocument();
    expect(mockGroveBench.getSessionPreviews).toHaveBeenCalledWith(['s2']);
  });

  it('shows a character by default and the plain dot when grove characters are off', async () => {
    messageStore.messagesBySession['s1'] = [
      { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Write', toolInput: {}, toolUseId: 't1', resolved: false },
    ];
    render(Sidebar);
    expect((await screen.findByRole('img', { name: 'Waiting for you' })).tagName).toBe('svg');

    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    try {
      // The dot says the same thing, in the character's colour.
      await waitFor(() => expect(screen.getByRole('img', { name: 'Waiting for you' }).tagName).toBe('SPAN'));
      expect(screen.getByRole('img', { name: 'Waiting for you' })).toHaveClass(AGENT_SPRITES.permission.colorClass, 'bg-current');
    } finally {
      settingsStore.current = { ...settingsStore.current, groveCharacters: true };
    }
  });

  it('only moves the plain dot when the system allows motion', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Working one' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Finished one' },
    ] as any;
    store.needsAttention = { s2: true };
    messageStore.setIsRunning('s1', true);
    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    try {
      render(Sidebar);
      const working = screen.getByRole('img', { name: 'Working' });
      expect(working).toHaveClass('motion-safe:animate-pulse');
      expect(working).not.toHaveClass('animate-pulse');
      // Its flash is defined under prefers-reduced-motion: no-preference.
      expect(screen.getByRole('img', { name: 'Finished a turn' })).toHaveClass('needs-attention-flash');
    } finally {
      store.needsAttention = {};
      settingsStore.current = { ...settingsStore.current, groveCharacters: true };
    }
  });

  it('draws stopped and sleeping dots hollow, like the character asleep', async () => {
    store.sessions = [{ id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'sleeping', displayName: 'Asleep' }] as any;
    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    try {
      render(Sidebar);
      const dot = screen.getByRole('img', { name: 'Sleeping' });
      expect(dot).toHaveClass('border-current');
      expect(dot).not.toHaveClass('bg-current');
    } finally {
      settingsStore.current = { ...settingsStore.current, groveCharacters: true };
    }
  });

  it('fades sleeping rows a little, including tabs restored at startup', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Awake' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'sleeping', displayName: 'Asleep' },
      { id: 's3', branch: 'feat-z', repoPath: '/repo-a', status: 'stopped', displayName: 'Restored' },
    ] as any;
    store.deferResume('s3');
    render(Sidebar);
    const row = (name: string) => screen.getAllByText(name)[0].closest('button')!;
    expect(row('Awake')).not.toHaveClass('opacity-70');
    expect(row('Asleep')).toHaveClass('opacity-70');
    expect(row('Restored')).toHaveClass('opacity-70');
  });

  it('gives the name the first line and puts the project on the second', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    messageStore.setIsRunning('s1', true);
    messageStore.activityBySession['s1'] = { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' };
    const { container } = render(Sidebar);
    const [line1, line2] = container.querySelector('.group\\/session > button')!.children;
    expect(line1).toHaveTextContent('Sidebar revamp');
    expect(line1).not.toHaveTextContent('repo-a');
    expect(line2).toHaveTextContent('repo-a · Bash: npm test');
  });

  it('leaves the project out of the row when there is only one', async () => {
    const { container } = render(Sidebar);
    expect(container.querySelector('.group\\/session')).not.toHaveTextContent('repo-a');
  });

  it('keeps the quick action outside the row button', async () => {
    render(Sidebar);
    const close = screen.getByTitle(/^Close thread/);
    expect(close.tagName).toBe('BUTTON');
    expect(close.parentElement!.closest('button')).toBeNull();
    expect(close).toHaveAccessibleName('Close thread Sidebar revamp');
  });

  it('offers Close, not delete, on a tab restored at startup', async () => {
    store.sessions = [{ id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'stopped', displayName: 'Sidebar revamp' }] as any;
    store.deferResume('s1');
    render(Sidebar);
    expect(screen.getByTitle(/^Close thread/)).toBeInTheDocument();
    expect(screen.queryByTitle('Delete thread')).toBeNull();
  });

  it('swaps the age for the quick action on keyboard focus anywhere in the row', async () => {
    store.sessions = [{ id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp', createdAt: Date.now() }] as any;
    render(Sidebar);
    const focusRule = 'group-has-[:focus-visible]/session';
    expect(screen.getByTitle(/^Close thread/)).toHaveClass(`${focusRule}:opacity-100`);
    expect(screen.getByTitle(/^Created /)).toHaveClass(`${focusRule}:invisible`);
  });

  it('offers Add a Project for a live worktree thread while there is a git project to link', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
      { id: 'd1', branch: 'main', repoPath: '/repo-a', status: 'running', displayName: 'In the folder', direct: true },
    ] as any;
    render(Sidebar);
    await fireEvent.contextMenu(screen.getByText('Sidebar revamp'));
    await fireEvent.click(screen.getByText('Add a Project…'));
    expect(linkedStore.linkDialogFor).toBe('s1');
    linkedStore.linkDialogFor = null;

    await fireEvent.contextMenu(screen.getByText('In the folder'));
    const item = screen.getByRole('menuitem', { name: 'Add a Project…' });
    expect(item).toBeDisabled();
    expect(item.title).toContain("its project's own folder");
    store.repos = [];
  });

  it('has no menu item that starts a second agent in the same worktree', async () => {
    render(Sidebar);
    await fireEvent.contextMenu(screen.getByText('Sidebar revamp'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('New Thread')).toBeNull();
  });

  it('shows the project colour on the laptop instead of a square when grove characters are on', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    const { container } = render(Sidebar);
    const row = () => container.querySelector('.group\\/session')!;
    const square = () => row().querySelector('span[style*="background-color"]');
    const logoFills = () => [...row().querySelectorAll('svg.agent-sprite rect')].map((r) => r.getAttribute('fill'));

    await waitFor(() => expect(logoFills()).toContain(DEFAULT_REPO_COLORS[0]));
    expect(square()).toBeNull();

    // Follows a colour picked in settings.
    settingsStore.current = { ...settingsStore.current, repoColors: { '/repo-a': '#123456' } };
    try {
      await waitFor(() => expect(logoFills()).toContain('#123456'));

      settingsStore.current = { ...settingsStore.current, groveCharacters: false };
      await waitFor(() => expect(square()).not.toBeNull());
    } finally {
      settingsStore.current = { ...settingsStore.current, groveCharacters: true, repoColors: {} };
    }
  });

  it('deselects the open thread when its row is clicked again, and opens it on the next click', async () => {
    store.needsAttention = { s1: true };
    try {
      render(Sidebar);
      const row = () => screen.getAllByText('Sidebar revamp')[0].closest('button')!;

      expect(row()).toHaveAttribute('aria-current', 'true');

      await fireEvent.click(row());
      expect(store.activeSessionId).toBeNull();
      expect(row()).not.toHaveAttribute('aria-current');
      // Leaving it doesn't mark it read.
      expect(store.needsAttention['s1']).toBe(true);

      await fireEvent.click(row());
      expect(store.activeSessionId).toBe('s1');
      expect(row()).toHaveAttribute('aria-current', 'true');
      expect(store.needsAttention['s1']).toBeUndefined();
    } finally {
      store.needsAttention = {};
    }
  });

  it("doesn't deselect the thread a double-click opened", async () => {
    store.activeSessionId = null;
    render(Sidebar);
    const row = screen.getAllByText('Sidebar revamp')[0].closest('button')!;

    await fireEvent.click(row, { detail: 1 });
    await fireEvent.click(row, { detail: 2 });
    expect(store.activeSessionId).toBe('s1');
  });

  it('goes back to the landing screen when the open conversation is closed', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Other one' },
    ] as any;
    const { closeSession } = mockGroveBench;
    render(Sidebar);
    const row = (await screen.findAllByText('Sidebar revamp'))
      .map((el) => el.closest('.group\\/session'))
      .find((el) => el?.querySelector('[title^="Close thread"]'))!;
    await fireEvent.click(row.querySelector('[title^="Close thread"]')!);

    expect(closeSession).toHaveBeenCalledWith('s1');
    // Not the other running conversation.
    expect(store.activeSessionId).toBeNull();
  });

  it('describes the quick close for screen readers without repeating its name', async () => {
    render(Sidebar);
    const close = screen.getByTitle(/^Close thread/);
    expect(close).toHaveAccessibleName('Close thread Sidebar revamp');
    expect(close).toHaveAccessibleDescription(/^Stops the agent and terminal and takes it out of the Open view/);
  });

  it("takes back a closed thread's Resume at reset", async () => {
    messageStore.queueResumeAtBySession = { s1: Date.now() + 60_000 };
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(messageStore.getQueueResumeAt('s1')).toBeNull();
  });

  it('closes an idle conversation straight away', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    expect(screen.queryByText('Close thread?')).toBeNull();
  });

  it("lets go of a closed thread's messages once main has closed it, and shows its preview", async () => {
    messageStore.messagesBySession = { s1: [{ kind: 'user', id: 'u1', text: 'Fix it', uuid: 'a' }, { kind: 'text', id: 't1', text: 'Fixed the tests', uuid: 'b' }] };
    messageStore.setDraft('s1', 'and then');
    let closed!: () => void;
    mockGroveBench.closeSession.mockImplementationOnce(() => new Promise<void>((r) => { closed = r; }));
    mockGroveBench.getSessionPreviews.mockResolvedValue({ s1: { firstPrompt: 'Fix it', lastText: 'Fixed the tests, all of them' } });
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(messageStore.getMessages('s1')).toHaveLength(2);

    closed();
    await waitFor(() => expect(messageStore.getMessages('s1')).toEqual([]));
    expect(sessionPreviewStore.get('s1')?.lastText).toBe('Fixed the tests, all of them');
    expect(messageStore.getDraft('s1')).toBe('and then');
  });

  it("keeps a closed thread's text when main has no preview of it", async () => {
    mockGroveBench.getSessionPreviews.mockResolvedValue({});
    messageStore.messagesBySession = { s1: [{ kind: 'text', id: 't1', text: 'Fixed the tests', uuid: 'b' }] };
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    await waitFor(() => expect(mockGroveBench.getSessionPreviews).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(messageStore.getMessages('s1')).toHaveLength(1);

    // Nor the preview it had, when its messages weren't loaded.
    messageStore.messagesBySession = {};
    sessionPreviewStore.previews = { s1: { firstPrompt: 'Fix it', lastText: 'Fixed some' } };
    store.updateStatus('s1', 'running');
    await fireEvent.click(await screen.findByTitle(/^Close thread/));
    await new Promise((r) => setTimeout(r, 20));
    expect(sessionPreviewStore.get('s1')?.lastText).toBe('Fixed some');
  });

  it('keeps the messages of a thread opened again while it closes, or with one main has not had', async () => {
    const sent = { kind: 'user' as const, id: 'u1', text: 'Fix it' };
    messageStore.messagesBySession = { s1: [{ ...sent, uuid: 'a' }] };
    mockGroveBench.closeSession.mockImplementationOnce(async () => { store.updateStatus('s1', 'running'); });
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    await new Promise((r) => setTimeout(r, 20));
    expect(messageStore.getMessages('s1')).toHaveLength(1);

    messageStore.messagesBySession = { s1: [sent] };
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    await new Promise((r) => setTimeout(r, 20));
    expect(store.sessions[0].status).toBe('stopped');
    expect(messageStore.getMessages('s1')).toEqual([sent]);
  });

  it('asks before closing a conversation in the middle of a turn', async () => {
    messageStore.setIsRunning('s1', true);
    render(Sidebar);

    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(await screen.findByText('Close thread?')).toBeInTheDocument();
    expect(screen.getByText(/is in the middle of a turn/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockGroveBench.closeSession).not.toHaveBeenCalled();
    expect(store.sessions[0].status).toBe('running');

    // The context menu asks too.
    await fireEvent.contextMenu(screen.getAllByText('Sidebar revamp')[0]);
    await fireEvent.click(screen.getByText('Close Thread'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Stop and close' }));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    expect(store.sessions[0].status).toBe('stopped');
  });

  it('asks before closing a conversation whose background agent is still running, then shows it closed', async () => {
    backgroundTaskStore.start('s1', { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(await screen.findByText('Close thread?')).toBeInTheDocument();
    expect(screen.getByText(/has a background agent still running/)).toBeInTheDocument();
    expect(screen.getByText(/shuts down its agent and terminal before that work is done/)).toBeInTheDocument();
    expect(mockGroveBench.closeSession).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Stop and close' }));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    // Its task is still listed (no process_exit comes for a close), but a
    // closed thread's agent is gone, so it no longer counts as working.
    expect(backgroundTaskStore.runningAgents('s1')).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Working 0');
    expect(screen.queryByText('Background agent: Explore')).toBeNull();
  });

  it('says so when the turn and a background agent are both running', async () => {
    messageStore.setIsRunning('s1', true);
    backgroundTaskStore.start('s1', { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(await screen.findByText(/is in the middle of a turn, with a background agent still running\./)).toBeInTheDocument();
  });

  it('closes straight away when only a background shell is running', async () => {
    backgroundTaskStore.start('s1', { type: 'task_started', taskId: 'b1', description: 'npm run dev', taskType: 'local_bash' });
    render(Sidebar);
    await fireEvent.click(screen.getByTitle(/^Close thread/));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    expect(screen.queryByText('Close thread?')).toBeNull();
  });

  it("doesn't count a sleeping thread's leftover background agent as working", () => {
    store.sessions = [{ id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'sleeping', displayName: 'Asleep' }] as any;
    backgroundTaskStore.start('s1', { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    render(Sidebar);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Working 0');
  });

  it("shows the header's PR icon, its shape and colour by the same rule", async () => {
    const icon = () => screen.getByRole('img', { name: /^Worktree/ });
    const svg = () => icon().querySelector('svg')!;
    render(Sidebar);
    expect(icon()).toHaveAttribute('data-ship-icon', 'branch');
    expect(icon()).toHaveAttribute('data-ship-state', 'todo');
    // No colour of its own: grey from around it, as in the lozenge.
    expect(icon()).toHaveClass('text-muted-foreground');
    // Lucide beside text-sm (docs/ui-kit.md).
    expect(svg()).toHaveClass('size-4');
    // Nothing fetched yet: no words, rather than "not pushed yet" for a
    // branch that may well be pushed.
    expect(icon()).toHaveAccessibleName('Worktree');

    prStore.syncBySession = { s1: { upstream: 'origin/feat-x', ahead: 0, behind: 0 } };
    try {
      await waitFor(() => expect(icon()).toHaveAccessibleName('Worktree: up to date'));
      prStore.prsBySession = { s1: [{ number: 12, url: 'u', state: 'OPEN', checks: { total: 2, passed: 1, failed: 1, pending: 0 } }] };
      await waitFor(() => expect(icon()).toHaveAttribute('data-ship-state', 'failed'));
      expect(icon()).toHaveAttribute('data-ship-icon', 'pr');
      expect(svg()).toHaveClass('text-red-500');
      expect(icon()).toHaveAccessibleName('Worktree: up to date, PR #12 open, checks: 1 of 2 failed');
      // The app's tooltip layer reads title attributes, so hovering the icon explains it.
      expect(icon()).toHaveAttribute('title', 'Worktree: up to date, PR #12 open, checks: 1 of 2 failed');

      // Where the sidebar's own rule used to disagree with the status bar:
      // running checks were yellow (now blue, moving), a closed PR red (now grey).
      prStore.prsBySession = { s1: [{ number: 12, url: 'u', state: 'OPEN', checks: { total: 2, passed: 1, failed: 0, pending: 1 } }] };
      await waitFor(() => expect(icon()).toHaveAttribute('data-ship-state', 'running'));
      expect(svg()).toHaveClass('text-status-working');
      prStore.prsBySession = { s1: [{ number: 12, url: 'u', state: 'CLOSED', checks: { total: 2, passed: 1, failed: 1, pending: 0 } }] };
      await waitFor(() => expect(icon()).toHaveAttribute('data-ship-icon', 'closed'));
      expect(icon()).toHaveAttribute('data-ship-state', 'closed');
      expect(svg()).toHaveClass('text-muted-foreground/50');

      // Commits not pushed take the green away from an approved PR there too.
      prStore.syncBySession = { s1: { upstream: 'origin/feat-x', ahead: 1, behind: 0 } };
      prStore.prsBySession = { s1: [{ number: 12, url: 'u', state: 'OPEN', reviewDecision: 'APPROVED' }] };
      await waitFor(() => expect(icon()).toHaveAttribute('data-ship-state', 'todo'));
      prStore.syncBySession = { s1: { upstream: 'origin/feat-x', ahead: 0, behind: 0 } };
      await waitFor(() => expect(icon()).toHaveAttribute('data-ship-state', 'done'));
      expect(svg()).toHaveClass('text-green-500');

      // Dimmed after a failed GitHub fetch and pulsing for unseen activity,
      // as the header's icon is.
      expect(icon()).not.toHaveClass('opacity-50');
      expect(icon()).not.toHaveClass('animate-pulse');
      prStore.fetchFailedBySession = { s1: true };
      prStore.alertsBySession = { s1: [{ kind: 'new_comments', count: 1, id: 1, prNumber: 12 }] };
      await waitFor(() => expect(icon()).toHaveClass('opacity-50', 'animate-pulse'));
    } finally {
      prStore.clear('s1');
    }
  });

  it('says "no PR yet" in the tooltip when the status bar does: gh is there and none is open', async () => {
    store.prerequisites = { gh: { available: true } } as any;
    prStore.syncBySession = { s1: { upstream: 'origin/feat-x', ahead: 0, behind: 0 } };
    try {
      render(Sidebar);
      expect(screen.getByRole('img', { name: /^Worktree/ })).toHaveAccessibleName('Worktree: up to date, no PR yet');
    } finally {
      store.prerequisites = null;
      prStore.clear('s1');
    }
  });

  it('keeps the branch icon plain for stopped threads, whose PR data is not polled', async () => {
    store.sessions = [
      { id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' },
    ] as any;
    useView('projects');
    prStore.prsBySession = { s2: [{ number: 3, url: 'u', state: 'MERGED' }] };
    try {
      render(Sidebar);
      const icon = await screen.findByRole('img', { name: 'Worktree' });
      expect(icon).toHaveAttribute('data-ship-icon', 'branch');
      expect(icon).toHaveAttribute('data-ship-state', 'todo');
    } finally {
      prStore.clear('s2');
    }
  });

  it('says direct and no-git in the branch icon, a folder for no git', () => {
    store.sessions = [
      { id: 's1', branch: 'main', repoPath: '/repo-a', status: 'running', displayName: 'On main', direct: true },
      { id: 's3', branch: '', repoPath: '/repo-a', status: 'running', displayName: 'Notes', direct: true, noGit: true },
    ] as any;
    render(Sidebar);
    expect(screen.getByRole('img', { name: /^Direct \(no worktree\)/ })).toHaveAttribute('data-ship-icon', 'branch');
    expect(screen.getByRole('img', { name: 'In the project folder (no git)' })).toHaveAttribute('data-ship-icon', 'folder');
  });

  describe('goal tooltip', () => {
    const goal = (text: string | null, hidden = false) => ({ text, source: text ? 'auto' as const : null, hidden });
    const row = (name: string) => screen.getAllByText(name)[0].closest('button')!;

    beforeEach(() => {
      goalStore.goals = {};
      settingsStore.current.showConversationGoal = true;
      store.sessions = [
        { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
        { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Parser fix' },
        { id: 's3', branch: 'feat-z', repoPath: '/repo-a', status: 'running', displayName: 'Docs' },
      ] as any;
      mockGroveBench.getConversationGoals.mockResolvedValue({
        s1: goal('Group threads by project in the sidebar'),
        s2: goal('Fix the parser crash', true),
        s3: goal(null),
      });
    });

    afterEach(() => {
      goalStore.goals = {};
      settingsStore.current.showConversationGoal = false;
      mockGroveBench.getConversationGoals.mockReset();
      mockGroveBench.getConversationGoals.mockResolvedValue({});
    });

    it('adds the goal under the name, reading every thread in one call', async () => {
      render(Sidebar);
      await waitFor(() => expect(row('Sidebar revamp')).toHaveAttribute('title', 'Sidebar revamp\nGoal: Group threads by project in the sidebar'));
      expect(mockGroveBench.getConversationGoals).toHaveBeenCalledTimes(1);
      expect(mockGroveBench.getConversationGoals).toHaveBeenCalledWith(['s1', 's2', 's3']);
      // A hidden goal stays hidden here too, and no goal adds no line.
      expect(row('Parser fix')).toHaveAttribute('title', 'Parser fix');
      expect(row('Docs')).toHaveAttribute('title', 'Docs');
    });

    it('follows an edit to the goal', async () => {
      render(Sidebar);
      await waitFor(() => expect(goalStore.isLoaded('s3')).toBe(true));
      goalStore.goals = { ...goalStore.goals, s3: goal('Write the install guide') };
      await tick();
      expect(row('Docs')).toHaveAttribute('title', 'Docs\nGoal: Write the install guide');
    });

    it('reads and shows no goals while goals are off', async () => {
      settingsStore.current.showConversationGoal = false;
      goalStore.goals = { s1: goal('Group threads by project in the sidebar') };
      render(Sidebar);
      await tick();
      expect(row('Sidebar revamp')).toHaveAttribute('title', 'Sidebar revamp');
      expect(mockGroveBench.getConversationGoals).not.toHaveBeenCalled();
    });
  });

  it('opens the session finder from the search field', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Search threads (Ctrl+R)'));
    expect(store.finderOpen).toBe(true);
  });
});

describe('Sidebar attention triage', () => {
  beforeEach(() => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 'working', branch: 'feat-a', repoPath: '/repo-a', status: 'running', displayName: 'Working one' },
      { id: 'blocked', branch: 'feat-b', repoPath: '/repo-a', status: 'running', displayName: 'Blocked one' },
      { id: 'finished', branch: 'feat-c', repoPath: '/repo-b', status: 'running', displayName: 'Finished one' },
      { id: 'quiet', branch: 'feat-d', repoPath: '/repo-b', status: 'running', displayName: 'Quiet one' },
    ] as any;
    store.activeSessionId = 'quiet';
    store.needsAttention = { finished: true };
    messageStore.setIsRunning('working', true);
    messageStore.messagesBySession['blocked'] = [
      { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Write', toolInput: {}, toolUseId: 't1', resolved: false },
    ];
  });

  afterEach(() => {
    store.needsAttention = {};
  });

  it('shows filter chips with mutually exclusive counts', async () => {
    render(Sidebar);

    const group = screen.getByRole('group', { name: 'Filter threads' });
    expect(group).not.toHaveTextContent('All');
    expect(group).toHaveTextContent('Needs you 1');
    expect(group).toHaveTextContent('Working 1');
    expect(group).toHaveTextContent('Unread 1');
    expect(group).toHaveTextContent('Idle 1');
  });

  it('counts a thread as working while a background agent runs after its turn', async () => {
    backgroundTaskStore.start('finished', { type: 'task_started', taskId: 'a1', description: 'Explore auth flow', taskType: 'local_agent' });
    // A background shell (a dev server, say) doesn't keep a thread working.
    backgroundTaskStore.start('quiet', { type: 'task_started', taskId: 'b1', description: 'npm run dev', taskType: 'local_bash' });
    render(Sidebar);

    const group = screen.getByRole('group', { name: 'Filter threads' });
    expect(group).toHaveTextContent('Working 2');
    expect(group).toHaveTextContent('Unread 0');
    expect(group).toHaveTextContent('Idle 1');
    expect(screen.getAllByText('Background agent: Explore auth flow').length).toBeGreaterThan(0);

    // Once it finishes, the turn it ended shows as unread again.
    backgroundTaskStore.notify('finished', { type: 'task_notification', taskId: 'a1', taskStatus: 'completed', summary: '', outputFile: '' });
    await tick();
    expect(group).toHaveTextContent('Working 1');
    expect(group).toHaveTextContent('Unread 1');
  });

  it('marks a thread whose agent left shells or monitors running, without counting it as working', async () => {
    backgroundTaskStore.reconcile('quiet', {
      type: 'background_tasks_changed',
      tasks: [
        { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' },
        { taskId: 'm1', taskType: 'local_bash', description: 'tail -f app.log', shellKind: 'monitor' },
        { taskId: 'a1', taskType: 'local_agent', description: 'Explore' },
      ],
    });
    render(Sidebar);

    const badge = screen.getAllByRole('img', { name: '1 shell and 1 monitor running' })[0];
    expect(badge).toHaveTextContent('2');
    // Blue, as something still running is (BRAND.md), not the dot's pulse.
    expect(badge).toHaveClass('text-status-working');
    expect(badge).toHaveAttribute('title', '1 shell and 1 monitor running\nnpm run dev\ntail -f app.log');
    // The row's own tooltip says so too.
    const row = [...document.querySelectorAll('button[title]')].find((b) => b.getAttribute('title')!.startsWith('Quiet one\n'));
    expect(row?.getAttribute('title')).toContain('1 shell and 1 monitor running\nnpm run dev');
    // Only the background agent makes it working.
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Working 2');

    backgroundTaskStore.reconcile('quiet', { type: 'background_tasks_changed', tasks: [] });
    await tick();
    expect(screen.queryAllByRole('img', { name: /shells? .*running$|monitors? running$/ })).toHaveLength(0);
  });

  it('puts the shells badge before the changed-files badge, at the end of the line', async () => {
    const entry = (filePath: string) => ({ filePath, status: 'modified' as const, staged: false });
    gitStatusStore.statusBySession = { quiet: { entries: [entry('a.ts'), entry('b.ts')], baseRef: 'main', uncommitted: 2 } };
    backgroundTaskStore.reconcile('quiet', { type: 'background_tasks_changed', tasks: [{ taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' }] });
    try {
      render(Sidebar);
      const changed = (await screen.findAllByTitle('2 changed files in the worktree'))[0];
      const badges = changed.closest('[data-row-badges]')!;
      expect(badges).toHaveClass('ml-auto');
      expect([...badges.children].map((b) => b.textContent?.trim())).toEqual(['1', '±2']);
      expect(badges.querySelector('[data-row-shells]')).toHaveAttribute('aria-label', '1 shell running');
    } finally {
      gitStatusStore.statusBySession = {};
    }
  });

  it("doesn't mark a shell the turn is waiting on, or a sleeping thread's leftover shell", async () => {
    // Reported by task_started alone: a foreground shell, not in the live list.
    backgroundTaskStore.start('working', { type: 'task_started', taskId: 'b1', description: 'npm test', taskType: 'local_bash' });
    store.sessions = store.sessions.map((s) => (s.id === 'quiet' ? { ...s, status: 'sleeping' } : s));
    backgroundTaskStore.reconcile('quiet', { type: 'background_tasks_changed', tasks: [{ taskId: 'b2', taskType: 'local_bash', description: 'npm run dev' }] });
    render(Sidebar);
    expect(screen.queryAllByRole('img', { name: /shell/ })).toHaveLength(0);
  });

  it('filters the active list by the selected chip', async () => {
    render(Sidebar);

    await fireEvent.click(screen.getByTitle('Needs you: 1'));

    expect(screen.getByText('Blocked one')).toBeInTheDocument();
    expect(screen.queryByText('Working one')).not.toBeInTheDocument();
    expect(screen.queryByText('Quiet one')).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTitle('Unread: 1'));
    expect(screen.getByText('Finished one')).toBeInTheDocument();
    expect(screen.queryByText('Blocked one')).not.toBeInTheDocument();

    // Clicking the active chip again shows everything.
    await fireEvent.click(screen.getByRole('button', { name: 'Unread 1', pressed: true }));
    expect(screen.getByText('Blocked one')).toBeInTheDocument();
    expect(screen.getByText('Quiet one')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unread 1' })).toHaveAttribute('aria-pressed', 'false');
  });

  it("keeps the thread you open in a view whose filters it stops matching, until you open another", async () => {
    store.activeSessionId = null;
    useView('needs-me');
    await renderSidebar();
    expect(screen.queryByText('Quiet one')).not.toBeInTheDocument();

    await fireEvent.click(screen.getByText('Finished one'));
    expect(store.needsAttention['finished']).toBeUndefined();
    expect(screen.getByText('Finished one')).toBeInTheDocument();

    await fireEvent.click(screen.getByText('Blocked one'));
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('keeps it after you close it, until you pick another view', async () => {
    store.activeSessionId = null;
    useView('needs-me');
    await renderSidebar();
    await fireEvent.click(screen.getByText('Finished one'));
    store.activeSessionId = null;
    await tick();
    expect(screen.getByText('Finished one')).toBeInTheDocument();

    sidebarViewsStore.select('open');
    await tick();
    sidebarViewsStore.select('needs-me');
    await tick();
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('lists the open thread in any view, such as one just started with no pull request', async () => {
    useView('pull-requests');
    await renderSidebar();
    expect(screen.getByText('Quiet one')).toBeInTheDocument();
    expect(screen.queryByText('Working one')).not.toBeInTheDocument();
  });

  it('keeps an unread thread listed after opening it, until another thread is focused', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Unread: 1'));

    await fireEvent.click(screen.getByText('Finished one'));
    expect(store.needsAttention['finished']).toBeUndefined();
    expect(screen.getByText('Finished one')).toBeInTheDocument();
    // The count is still honest: it has been read.
    expect(screen.getByRole('button', { name: 'Unread 0', pressed: true })).toBeInTheDocument();

    store.activeSessionId = 'quiet';
    await tick();
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('keeps an opened unread thread listed after it is deselected, so a click can open it again', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Unread: 1'));

    await fireEvent.click(screen.getByText('Finished one'));
    await fireEvent.click(screen.getByText('Finished one'));
    expect(store.activeSessionId).toBeNull();
    expect(screen.getByText('Finished one')).toBeInTheDocument();

    await fireEvent.click(screen.getByText('Finished one'));
    expect(store.activeSessionId).toBe('finished');
  });

  it('keeps a thread listed under Needs you after its prompt is answered, until another thread is focused', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Needs you: 1'));
    await fireEvent.click(screen.getByText('Blocked one'));

    messageStore.messagesBySession['blocked'] = [
      { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Write', toolInput: {}, toolUseId: 't1', resolved: true },
    ];
    await tick();
    expect(screen.getByText('Blocked one')).toBeInTheDocument();

    store.activeSessionId = 'quiet';
    await tick();
    expect(screen.queryByText('Blocked one')).not.toBeInTheDocument();
  });

  it('keeps an unread thread opened from outside the sidebar, such as the finder', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Unread: 1'));

    store.activeSessionId = 'finished';
    store.clearNeedsAttention('finished');
    await tick();
    expect(screen.getByText('Finished one')).toBeInTheDocument();
  });

  it('drops the kept thread when the chip changes', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Unread: 1'));
    await fireEvent.click(screen.getByText('Finished one'));

    await fireEvent.click(screen.getByTitle('Needs you: 1'));
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTitle('Unread: 0'));
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('counts a conversation that is starting up as working, matching its colour', async () => {
    store.sessions = [...store.sessions, { id: 'booting', branch: 'feat-e', repoPath: '/repo-b', status: 'starting', displayName: 'Booting one' }] as any;
    render(Sidebar);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Working 2');
    expect(screen.getByRole('img', { name: 'Starting' })).toHaveClass(AGENT_SPRITES.working.colorClass);
  });

  it('counts an errored conversation under no chip, even when it is also unread', async () => {
    store.sessions = [...store.sessions, { id: 'broken', branch: 'feat-e', repoPath: '/repo-b', status: 'error', displayName: 'Broken one' }] as any;
    store.needsAttention = { finished: true, broken: true };
    render(Sidebar);
    // Red, not green: it isn't counted as unread.
    expect(screen.getByRole('img', { name: 'Error' })).toHaveClass(AGENT_SPRITES.error.colorClass);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Unread 1');
  });

  it('lists open, quiet threads under Idle, and leaves closed and errored ones out', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'sleepy', branch: 'feat-e', repoPath: '/repo-b', status: 'sleeping', displayName: 'Sleepy one' },
      { id: 'closed', branch: 'feat-f', repoPath: '/repo-b', status: 'stopped', displayName: 'Closed one' },
      { id: 'broken', branch: 'feat-g', repoPath: '/repo-b', status: 'error', displayName: 'Broken one' },
    ] as any;
    useView('projects');
    render(Sidebar);
    // Listed under the project until a chip is picked.
    expect(await screen.findByText('Closed one')).toBeInTheDocument();
    expect(screen.getAllByText('Broken one').length).toBeGreaterThan(0);

    await fireEvent.click(screen.getByTitle('Idle: 2'));
    expect(screen.getAllByText('Quiet one').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Sleepy one').length).toBeGreaterThan(0);
    expect(screen.queryByText('Closed one')).not.toBeInTheDocument();
    expect(screen.queryByText('Broken one')).not.toBeInTheDocument();
    expect(screen.queryByText('Working one')).not.toBeInTheDocument();
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('shows only dots and counts on the chips when the sidebar is narrow', async () => {
    mockGroveBench.getSidebarWidth.mockResolvedValue(250);
    try {
      render(Sidebar);
      const chip = screen.getByRole('button', { name: 'Needs you 1' });
      await waitFor(() => expect(chip).not.toHaveTextContent('Needs you'));
      expect(chip).toHaveTextContent('1');
      expect(chip).toHaveAttribute('title', 'Needs you: 1');
    } finally {
      mockGroveBench.getSidebarWidth.mockReset();
      mockGroveBench.getSidebarWidth.mockResolvedValue(null);
    }
  });

  it('shows per-repo attention counts in the repo header', async () => {
    useView('projects');
    await renderSidebar();

    expect(screen.getByTitle('1 needs you')).toBeInTheDocument();
    expect(screen.getByTitle('1 working')).toBeInTheDocument();
    expect(screen.getByTitle('1 unread')).toBeInTheDocument();
  });

  it('closes a conversation from the context menu: stops it and clears its unread flag', async () => {
    render(Sidebar);

    await fireEvent.contextMenu(screen.getByText('Finished one'));
    await fireEvent.click(screen.getByText('Close Thread'));

    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('finished');
    expect(store.sessions.find((s) => s.id === 'finished')?.status).toBe('stopped');
    expect(store.needsAttention['finished']).toBeUndefined();
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('counts a closed thread under no chip, even when it is still flagged unread', async () => {
    // Its agent stopped by itself after the turn that flagged it, so it left
    // the Threads list with the flag on.
    store.sessions = [...store.sessions, { id: 'closed', branch: 'feat-f', repoPath: '/repo-b', status: 'stopped', displayName: 'Closed one' }] as any;
    store.needsAttention = { finished: true, closed: true };
    useView('projects');
    await renderSidebar();

    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Unread 1');
    expect(screen.getByTitle('1 unread')).toBeInTheDocument();
    // Drawn closed, not green, and its menu has nothing to mark read.
    const row = await screen.findByText('Closed one');
    expect(screen.getByRole('img', { name: 'Closed' })).toHaveClass(AGENT_SPRITES.stopped.colorClass);
    await fireEvent.contextMenu(row);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('Mark as Read')).toBeNull();
    expect(screen.queryByText('Mark as Unread')).toBeNull();
  });

  it('counts the flag again once the closed thread is an open tab again', async () => {
    store.sessions = [...store.sessions, { id: 'closed', branch: 'feat-f', repoPath: '/repo-b', status: 'stopped', displayName: 'Closed one' }] as any;
    store.needsAttention = { finished: true, closed: true };
    render(Sidebar);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Unread 1');

    // Kept open after its agent died in system sleep, to reconnect on focus.
    store.deferResume('closed');
    await tick();
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Unread 2');
    await fireEvent.click(screen.getByTitle('Unread: 2'));
    expect(screen.getByText('Closed one')).toBeInTheDocument();
  });

  it('offers no Close Conversation for a conversation that is already stopped', async () => {
    store.sessions = store.sessions.map((s) => (s.id === 'quiet' ? { ...s, status: 'stopped' } : s));
    useView('projects');
    await renderSidebar();

    await fireEvent.contextMenu(await screen.findByText('Quiet one'));

    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('Close Thread')).toBeNull();
  });
});

describe('Sidebar finishing a thread', () => {
  const question = { kind: 'question', id: 'q1', requestId: 'r1', toolUseId: 'tu1', questions: [], resolved: false };
  beforeEach(() => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp', lastActiveAt: 9 },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'News', lastActiveAt: 8 },
      { id: 's3', branch: 'feat-z', repoPath: '/repo-a', status: 'running', displayName: 'Asks', lastActiveAt: 1 },
      { id: 's4', branch: 'feat-w', repoPath: '/repo-a', status: 'stopped', displayName: 'Closed', lastActiveAt: 9 },
    ] as any;
    threadActionsStore.finished = null;
  });
  afterEach(() => { store.needsAttention = {}; threadActionsStore.finished = null; });

  it('closes it and opens the next that waits on you, then one with news, then none', async () => {
    store.needsAttention = { s2: true, s4: true };
    messageStore.messagesBySession = { s3: [question] } as any;
    await renderSidebar();

    threadActionsStore.finish('s1');
    expect(store.sessions.find((s) => s.id === 's1')?.status).toBe('stopped');
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    expect(store.activeSessionId).toBe('s3');
    expect(threadActionsStore.finished).toMatchObject({ what: 'Done with', threads: [{ id: 's1', label: 'Sidebar revamp', wasOpen: true }] });

    messageStore.messagesBySession = {};
    threadActionsStore.finish('s3');
    expect(store.activeSessionId).toBe('s2');
    store.needsAttention = { s4: true };
    threadActionsStore.finish('s2');
    expect(store.activeSessionId).toBeNull();
  });

  it('opens a thread whose turn was cut off before one with news, but not a closed one', async () => {
    store.needsAttention = { s2: true };
    const cutOff = [{ kind: 'user', id: 'u1', text: 'Go' }, { kind: 'cut_off', id: 'c1', reason: 'quit' }];
    messageStore.messagesBySession = { s3: cutOff, s4: cutOff } as any;
    await renderSidebar();
    threadActionsStore.finish('s1');
    expect(store.activeSessionId).toBe('s3');
    threadActionsStore.finish('s3');
    expect(store.activeSessionId).toBe('s2');
  });

  it('asks first while the agent is working, and stays put on Cancel', async () => {
    store.needsAttention = { s2: true };
    messageStore.isRunning = { s1: true };
    await renderSidebar();
    threadActionsStore.finish('s1');
    const dialog = await screen.findByRole('dialog');
    expect(mockGroveBench.closeSession).not.toHaveBeenCalled();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(store.activeSessionId).toBe('s1');

    threadActionsStore.finish('s1');
    await fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop and close' }));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('s1');
    expect(store.activeSessionId).toBe('s2');
  });

  it('offers Undo after every close, one of which brings back what was closed together', async () => {
    store.activeSessionId = null;
    store.needsAttention = { s2: true };
    groupStore.groups = [{ id: 'g', name: 'Billing', sessionIds: ['s1', 's3', 's4'] }];
    groupStore.ready = true;
    const [, , groups] = starterViews();
    useView('groups', { views: [{ ...groups, filters: [] }] });
    try {
      await renderSidebar();
      const offered = () => threadActionsStore.finished?.threads.map((t) => t.id);

      await fireEvent.click(screen.getByRole('button', { name: 'Close thread News' }));
      expect(threadActionsStore.finished).toMatchObject({ what: 'Closed', threads: [{ id: 's2', label: 'News', wasOpen: false, wasUnread: true }] });

      const row = document.querySelector<HTMLElement>('[data-nav-key$="|s1"] button')!;
      row.focus();
      await fireEvent.keyDown(row, { key: 'Delete' });
      expect(offered()).toEqual(['s1']);
      store.deferResume('s1');

      await fireEvent.contextMenu(screen.getByText('Sidebar revamp'));
      await fireEvent.click(screen.getByRole('menuitem', { name: 'Close Thread' }));
      expect(offered()).toEqual(['s1']);
      store.deferResume('s1');
      await tick();

      // Not the one that was closed already.
      await fireEvent.contextMenu(screen.getByText('Billing'));
      await fireEvent.click(screen.getByRole('menuitem', { name: 'Close all 2 threads' }));
      expect(offered()).toEqual(['s1', 's3']);
    } finally {
      groupStore.groups = [];
      groupStore.ready = false;
    }
  });
});

describe('Sidebar pins and snoozes', () => {
  const HOUR = 3_600_000;

  beforeEach(() => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 'one', branch: 'feat-1', repoPath: '/repo-a', status: 'running', displayName: 'Alpha', lastActiveAt: 3 },
      { id: 'two', branch: 'feat-2', repoPath: '/repo-b', status: 'running', displayName: 'Bravo', lastActiveAt: 2 },
      { id: 'three', branch: 'feat-3', repoPath: '/repo-b', status: 'running', displayName: 'Charlie', lastActiveAt: 1 },
    ] as any;
    store.activeSessionId = null;
    store.needsAttention = {};
    pinStore.ids = [];
    pinStore.ready = true;
    snoozeStore.resetForTests({}, true);
  });

  afterEach(() => {
    store.needsAttention = {};
    pinStore.ids = [];
    pinStore.ready = false;
    snoozeStore.resetForTests();
    threadActionsStore.finished = null;
  });

  const list = () => within(document.querySelector<HTMLElement>('[data-view-list]')!);
  const names = () => list().getAllByText(/^(Alpha|Bravo|Charlie)$/).map((el) => el.textContent);
  const choose = async (name: string, item: string) => {
    await fireEvent.contextMenu(list().getByText(name));
    await fireEvent.click(screen.getByText(item));
  };

  it('pins a thread to the top from its menu, and unpins it', async () => {
    await renderSidebar();
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    await choose('Charlie', 'Pin to Top');
    expect(mockGroveBench.setPinnedSessions).toHaveBeenLastCalledWith(['three']);
    expect(names()).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(list().getByRole('img', { name: 'Pinned' })).toBeInTheDocument();
    await choose('Charlie', 'Unpin');
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('lists pinned threads under their own heading, with the project it takes them from', async () => {
    pinStore.ids = ['three'];
    useView('projects');
    await renderSidebar();
    const headings = [...document.querySelectorAll('[data-view-heading]')].map((h) => h.getAttribute('data-view-heading'));
    expect(headings).toEqual(['pinned', 'project', 'project']);
    expect(names()).toEqual(['Charlie', 'Alpha', 'Bravo']);
    // The heading says it: no mark on the row.
    expect(list().queryByRole('img', { name: 'Pinned' })).toBeNull();
  });

  it('snoozes a thread: off the list and the chips, with a count at the foot that lists it', async () => {
    await renderSidebar();
    await choose('Bravo', 'Snooze…');
    const before = Date.now();
    await fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /In an hour/ }));

    expect(snoozeStore.until('two')).toBeGreaterThanOrEqual(before + HOUR - 60_000);
    expect(threadActionsStore.finished).toMatchObject({ what: 'Snoozed', threads: [{ id: 'two', label: 'Bravo', wasOpen: false }] });
    expect(names()).toEqual(['Alpha', 'Charlie']);
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Idle 2');

    await fireEvent.click(screen.getByRole('button', { name: '1 snoozed' }));
    expect(names()).toEqual(['Bravo']);
    expect(document.querySelector('[data-row-snoozed]')).toHaveTextContent(/^until /);
    await choose('Bravo', 'End Snooze');
    expect(mockGroveBench.setSnoozedSessions).toHaveBeenLastCalledWith({});
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(screen.queryByRole('button', { name: /snoozed/ })).toBeNull();
  });

  it('goes on from the open thread to one that has something new', async () => {
    store.activeSessionId = 'one';
    store.needsAttention = { three: true };
    await renderSidebar();
    await choose('Alpha', 'Snooze…');
    await fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Tomorrow/ }));
    expect(store.activeSessionId).toBe('three');
    expect(threadActionsStore.finished?.threads[0].wasOpen).toBe(true);
  });

  it('keeps an unread flag from bringing the thread straight back', async () => {
    store.needsAttention = { two: true };
    await renderSidebar();
    await choose('Bravo', 'Snooze…');
    await fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Tomorrow/ }));
    expect(store.needsAttention).toEqual({});
    // For Undo to put back.
    expect(threadActionsStore.finished?.threads[0].wasUnread).toBe(true);
  });

  it('says where a project\'s threads are when they are all pinned or snoozed', async () => {
    pinStore.ids = ['one'];
    snoozeStore.resetForTests({ two: Date.now() + HOUR }, true);
    useView('projects');
    await renderSidebar();
    const group = (repo: string) => document.querySelector(`[data-view-group="${repo}"]`);
    expect(group('/repo-a')).toHaveTextContent('1 pinned');
    expect(screen.queryByText('No threads in this project')).toBeNull();
    pinStore.ids = ['one', 'three'];
    await tick();
    expect(group('/repo-b')).toHaveTextContent('1 pinned, 1 snoozed');
  });

  it('shortens the counts at the foot in a narrow sidebar once a thread is snoozed', async () => {
    mockGroveBench.getSidebarWidth.mockResolvedValueOnce(240);
    await renderSidebar();
    const closed = () => screen.getByRole('button', { name: '0 closed' });
    expect(closed()).toHaveTextContent('0 closed');
    snoozeStore.resetForTests({ two: Date.now() + HOUR }, true);
    await tick();
    expect(closed().textContent?.trim()).toBe('0');
    expect(screen.getByRole('button', { name: '1 snoozed' }).textContent?.trim()).toBe('1');
  });

  it('says how many are snoozed when that empties the list', async () => {
    snoozeStore.resetForTests({ one: Date.now() + HOUR, two: Date.now() + HOUR, three: Date.now() + HOUR }, true);
    await renderSidebar();
    expect(screen.getByText('No threads in this view (3 snoozed)')).toBeInTheDocument();
  });

  it('takes a time you pick, if it is still to come', async () => {
    await renderSidebar();
    await choose('Bravo', 'Snooze…');
    const dialog = within(await screen.findByRole('dialog'));
    const snooze = dialog.getByRole('button', { name: 'Snooze' });
    expect(snooze).toBeDisabled();
    await fireEvent.input(dialog.getByLabelText('Another time'), { target: { value: '2020-01-01T09:00' } });
    await fireEvent.submit(snooze.closest('form')!);
    expect(dialog.getByRole('alert')).toBeInTheDocument();
    expect(snoozeStore.has('two')).toBe(false);

    await fireEvent.input(dialog.getByLabelText('Another time'), { target: { value: '2099-01-01T09:00' } });
    expect(dialog.queryByRole('alert')).toBeNull();
    await fireEvent.submit(snooze.closest('form')!);
    expect(snoozeStore.until('two')).toBe(new Date(2099, 0, 1, 9).getTime());
  });

  it('still lists a snoozed thread while it is on screen, and under To do', async () => {
    snoozeStore.resetForTests({ one: Date.now() + HOUR, two: Date.now() + HOUR }, true);
    todoStore.ids = ['two'];
    todoStore.ready = true;
    store.activeSessionId = 'one';
    try {
      await renderSidebar();
      expect(names()).toEqual(['Alpha', 'Charlie']);
      await fireEvent.click(screen.getByTitle('To do: 1'));
      expect(names()).toContain('Bravo');
    } finally {
      todoStore.ids = [];
      todoStore.ready = false;
    }
  });

  it('offers no snooze for a closed thread, one that failed, or before the saved ones are read', async () => {
    store.sessions = store.sessions.map((s) => (s.id === 'one' ? { ...s, status: 'error' } : s.id === 'two' ? { ...s, status: 'stopped' } : s));
    useView('projects');
    await renderSidebar();
    for (const name of ['Alpha', 'Bravo']) {
      await fireEvent.contextMenu(list().getByText(name));
      expect(screen.getByText('Pin to Top')).toBeInTheDocument();
      expect(screen.queryByText('Snooze…')).toBeNull();
      await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    }
    snoozeStore.ready = false;
    pinStore.ready = false;
    await fireEvent.contextMenu(list().getByText('Charlie'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('Snooze…')).toBeNull();
    expect(screen.queryByText('Pin to Top')).toBeNull();
  });
});

describe('Sidebar thread menu while things change', () => {
  const question = { kind: 'question', id: 'q1', requestId: 'r1', toolUseId: 'tu1', questions: [], resolved: false };
  beforeEach(() => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 'one', branch: 'feat-1', repoPath: '/repo-a', status: 'running', displayName: 'Alpha' },
      { id: 'two', branch: 'feat-2', repoPath: '/repo-b', status: 'running', displayName: 'Bravo' },
    ] as any;
    store.activeSessionId = null;
    snoozeStore.resetForTests({}, true);
  });
  afterEach(() => snoozeStore.resetForTests());

  const items = () => screen.getAllByRole('menuitem').map((i) => i.textContent?.trim());

  it('keeps its items when the thread asks something, and offers no snooze then', async () => {
    await renderSidebar();
    await fireEvent.contextMenu(screen.getByText('Bravo'));
    const opened = items();
    messageStore.messagesBySession = { two: [question] } as any;
    await tick();
    expect(items()).toEqual(opened);
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Snooze…' }));
    expect(snoozeStore.request).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes when its thread goes, or its project from a tile', async () => {
    await renderSidebar();
    await fireEvent.contextMenu(screen.getByText('Bravo'));
    store.sessions = store.sessions.filter((s) => s.id !== 'two');
    await tick();
    expect(screen.queryByRole('menu')).toBeNull();

    await fireEvent.contextMenu(within(screen.getByRole('group', { name: 'Projects' })).getByRole('button', { name: 'repo-a' }));
    expect(screen.getByRole('menu', { name: 'Project actions' })).toBeInTheDocument();
    store.repos = ['/repo-b', '/repo-c'];
    await tick();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('is the menu of the row right-clicked last', async () => {
    store.sessions = store.sessions.map((s) => (s.id === 'two' ? { ...s, status: 'stopped' } : s));
    useView('projects');
    await renderSidebar();
    await fireEvent.contextMenu(screen.getByText('Alpha'));
    expect(items()).toContain('Close Thread');
    await fireEvent.contextMenu(screen.getByText('Bravo'));
    expect(items()).not.toContain('Close Thread');
  });
});

describe('Sidebar follow-up flags', () => {
  beforeEach(() => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 'working', branch: 'feat-a', repoPath: '/repo-a', status: 'running', displayName: 'Working one' },
      { id: 'finished', branch: 'feat-c', repoPath: '/repo-b', status: 'running', displayName: 'Finished one' },
      { id: 'quiet', branch: 'feat-d', repoPath: '/repo-b', status: 'running', displayName: 'Quiet one' },
    ] as any;
    store.activeSessionId = 'quiet';
    store.needsAttention = { finished: true };
    messageStore.setIsRunning('working', true);
    todoStore.ids = [];
    todoStore.ready = true;
  });

  afterEach(() => {
    store.needsAttention = {};
    todoStore.ids = [];
    todoStore.ready = false;
  });

  const chips = () => screen.getByRole('group', { name: 'Filter threads' });

  it('flags a thread To do from its menu: the row shows it and the chip counts it', async () => {
    render(Sidebar);
    expect(chips()).toHaveTextContent('To do 0');

    await fireEvent.contextMenu(screen.getByText('Quiet one'));
    await fireEvent.click(screen.getByText('Mark as To Do'));

    expect(todoStore.has('quiet')).toBe(true);
    expect(mockGroveBench.setTodoSessions).toHaveBeenLastCalledWith(['quiet']);
    expect(chips()).toHaveTextContent('To do 1');
    // Under Threads and under its project.
    expect(screen.getAllByRole('img', { name: 'To do' }).length).toBeGreaterThan(0);
    // It is still counted under its state too.
    expect(chips()).toHaveTextContent('Idle 1');
  });

  it('clears To do from the menu', async () => {
    todoStore.ids = ['quiet'];
    render(Sidebar);

    await fireEvent.contextMenu(screen.getByText('Quiet one'));
    expect(screen.queryByText('Mark as To Do')).toBeNull();
    await fireEvent.click(screen.getByText('Clear To Do'));

    expect(todoStore.has('quiet')).toBe(false);
    expect(mockGroveBench.setTodoSessions).toHaveBeenLastCalledWith([]);
    expect(screen.queryByRole('img', { name: 'To do' })).toBeNull();
  });

  it('lists flagged threads under the To do chip whatever their state, closed ones too', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'closed', branch: 'feat-f', repoPath: '/repo-b', status: 'stopped', displayName: 'Closed one' },
    ] as any;
    todoStore.ids = ['working', 'closed'];
    await renderSidebar();
    // Closed, so Open leaves it out until To do is on.
    expect(screen.queryByText('Closed one')).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTitle('To do: 2'));
    expect(screen.getAllByText('Working one').length).toBeGreaterThan(0);
    expect(screen.getByText('Closed one')).toBeInTheDocument();
    expect(screen.queryByText('Quiet one')).not.toBeInTheDocument();
    expect(screen.queryByText('Finished one')).not.toBeInTheDocument();
  });

  it('keeps the flag when the thread is opened, unlike unread', async () => {
    todoStore.ids = ['finished'];
    render(Sidebar);

    await fireEvent.click(screen.getAllByText('Finished one')[0]);
    expect(store.needsAttention['finished']).toBeUndefined();
    expect(todoStore.has('finished')).toBe(true);
    expect(chips()).toHaveTextContent('To do 1');
  });

  it('says how to add one when nothing is flagged', async () => {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('To do: 0'));
    expect(screen.getByText(/Right-click one and choose Mark as To Do/)).toBeInTheDocument();
  });

  it('shows the To do count on the project header', async () => {
    todoStore.ids = ['quiet', 'finished'];
    useView('projects');
    await renderSidebar();
    expect(screen.getByTitle('2 to do')).toBeInTheDocument();
  });

  it('offers no To do until the saved flags are read', async () => {
    todoStore.ready = false;
    render(Sidebar);
    expect(chips()).not.toHaveTextContent('To do');
    await fireEvent.contextMenu(screen.getByText('Quiet one'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('Mark as To Do')).toBeNull();
  });

  it('marks a thread unread from its menu, and read again', async () => {
    render(Sidebar);

    await fireEvent.contextMenu(screen.getAllByText('Working one')[0]);
    await fireEvent.click(screen.getByText('Mark as Unread'));
    expect(store.needsAttention['working']).toBe(true);

    await fireEvent.contextMenu(screen.getAllByText('Finished one')[0]);
    await fireEvent.click(screen.getByText('Mark as Read'));
    expect(store.needsAttention['finished']).toBeUndefined();
    expect(chips()).toHaveTextContent('Unread 0');
  });

  it('marks the open thread unread too, and it stays so while it is open', async () => {
    render(Sidebar);
    await fireEvent.contextMenu(screen.getAllByText('Quiet one')[0]);
    await fireEvent.click(screen.getByText('Mark as Unread'));
    expect(store.needsAttention['quiet']).toBe(true);
    expect(chips()).toHaveTextContent('Unread 2');
  });

  it('offers no Mark as Unread on a closed thread, which counts as dealt with', async () => {
    store.sessions = [...store.sessions, { id: 'closed', branch: 'feat-f', repoPath: '/repo-b', status: 'stopped', displayName: 'Closed one' }] as any;
    useView('projects');
    render(Sidebar);
    await fireEvent.contextMenu(await screen.findByText('Closed one'));
    expect(screen.getByText('Mark as To Do')).toBeInTheDocument();
    expect(screen.queryByText('Mark as Unread')).toBeNull();
  });

  it('offers no Mark as Unread on a red thread, where it would not show', async () => {
    store.sessions = [...store.sessions, { id: 'broken', branch: 'feat-e', repoPath: '/repo-b', status: 'error', displayName: 'Broken one' }] as any;
    render(Sidebar);
    await fireEvent.contextMenu(screen.getAllByText('Broken one')[0]);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByText('Mark as Unread')).toBeNull();
  });
});

describe('Sidebar for a new user', () => {
  it('leaves out the filter chips, sort and Groups until there is a conversation', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [];
    render(Sidebar);
    expect(await screen.findByRole('button', { name: 'New thread' })).toBeEnabled();
    expect(screen.queryByRole('group', { name: 'Filter threads' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Sort threads' })).toBeNull();
    expect(screen.queryByText('Right-click a thread to start a group')).toBeNull();
  });
});

describe('Sidebar new conversation row', () => {
  afterEach(() => {
    draftStore.discard();
  });

  const draftRow = () => document.querySelector('[data-draft-row]') as HTMLButtonElement;

  it('is over the list, and opens a draft in the open conversation\'s project', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-b', status: 'running', displayName: 'Sidebar revamp' },
    ] as any;
    store.activeSessionId = 's1';
    render(Sidebar);
    const row = screen.getByRole('button', { name: 'New thread' });
    expect(draftRow()).toBeNull();
    expect(row.compareDocumentPosition(screen.getByText('Sidebar revamp')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await fireEvent.click(row);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo-b' });
    expect(store.activeSessionId).toBeNull();
    // The draft gets a row in the list.
    expect(document.querySelectorAll('[data-draft-row]')).toHaveLength(1);
    expect(draftRow()).toHaveTextContent('draft');
  });

  it("shows a draft's first line, or for a skill run the name its thread will get", async () => {
    render(Sidebar);
    draftStore.open('/repo-a');
    draftStore.setText('Fix the login bug\nIt crashes on submit');
    await tick();
    expect(draftRow()).toHaveTextContent('Fix the login bug');
    draftStore.setText('');
    draftStore.useSkill('triage');
    draftStore.setText(`${draftStore.draft?.text}Take the top issue`);
    await tick();
    expect(draftRow()).toHaveTextContent('triage: Take the top issue');
    expect(draftRow()).not.toHaveTextContent('Use the');
    draftStore.discard();
  });

  it('goes back to the draft, in its own project, when one is open', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    render(Sidebar);
    draftStore.open('/repo-b');
    store.activeSessionId = 's1';
    await tick();

    await fireEvent.click(draftRow());
    expect(store.activeSessionId).toBeNull();
    expect(draftStore.draft?.repoPath).toBe('/repo-b');
  });

  it('is disabled until there is a project', () => {
    store.repos = [];
    store.sessions = [];
    render(Sidebar);
    const row = screen.getByRole('button', { name: 'New thread' });
    expect(row).toBeDisabled();
    expect(row).toHaveAttribute('title', 'Add a project to start a thread');
  });

  it('leaves no new conversation button at the bottom', () => {
    render(Sidebar);
    expect(screen.getAllByRole('button', { name: 'New thread' })).toHaveLength(1);
  });
});

describe('Sidebar Skills button', () => {
  afterEach(() => {
    skillsPanelStore.close();
    store.activeSessionId = null;
  });

  it("opens the Skills drawer on the open thread's skills, or on Scheduled with none open", async () => {
    store.activeSessionId = null;
    render(Sidebar);
    await fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    expect(skillsPanelStore).toMatchObject({ open: true, tab: 'scheduled' });
    skillsPanelStore.close();

    store.activeSessionId = store.sessions[0]?.id ?? 's1';
    await tick();
    await fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    expect(skillsPanelStore).toMatchObject({ open: true, tab: 'thread' });
  });
});

describe('Sidebar Projects heading', () => {
  it('adds a project from the row under the projects, in a view grouped by project', async () => {
    useView('projects');
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'Add a project' }));
    expect(addProjectStore.view).toBe('choose');
    addProjectStore.close();
  });
});

describe('Sidebar settings', () => {
  it('loads the Settings panel when first opened', async () => {
    mockGroveBench.getSettings.mockResolvedValue(JSON.parse(JSON.stringify(settingsStore.current)));
    render(Sidebar);
    expect(screen.queryByRole('dialog')).toBeNull();

    await fireEvent.click(screen.getByTitle('Settings (Ctrl+,)'));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('Sidebar rename', () => {
  it('shows a saved name even if the dialog closed before the save returned', async () => {
    let finish!: () => void;
    mockGroveBench.renameSession.mockImplementationOnce(() => new Promise<void>((r) => { finish = r; }));
    render(Sidebar);
    await fireEvent.contextMenu(await screen.findByText('Sidebar revamp'));
    await fireEvent.click(await screen.findByText('Rename'));
    const input = await screen.findByDisplayValue('Sidebar revamp');
    await fireEvent.input(input, { target: { value: 'Faster sidebar' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    finish();

    expect(await screen.findByText('Faster sidebar')).toBeInTheDocument();
  });
});

describe('Sidebar export', () => {
  afterEach(() => store.clearError());

  it('exports the thread from its menu', async () => {
    render(Sidebar);
    await fireEvent.contextMenu(await screen.findByText('Sidebar revamp'));
    await fireEvent.click(await screen.findByText('Export Thread…'));
    expect(mockGroveBench.exportThread).toHaveBeenCalledWith('s1');
    expect(store.error).toBeNull();
  });

  it('says why an export failed', async () => {
    mockGroveBench.exportThread.mockRejectedValueOnce(new Error("Error invoking remote method 'session:export': Error: EACCES: permission denied"));
    render(Sidebar);
    await fireEvent.contextMenu(await screen.findByText('Sidebar revamp'));
    await fireEvent.click(await screen.findByText('Export Thread…'));
    await waitFor(() => expect(store.error).toBe("Couldn't export the thread: EACCES: permission denied"));
  });
});

describe('Sidebar groups', () => {
  beforeEach(() => {
    store.repos = ['/api', '/web', '/infra'];
    store.sessions = [
      { id: 'api1', branch: 'feat/billing', repoPath: '/api', status: 'running', displayName: 'Billing endpoint' },
      { id: 'web1', branch: 'feat/billing', repoPath: '/web', status: 'running', displayName: 'Billing page' },
    ] as any;
    groupStore.groups = [];
    groupStore.ready = true;
    // Grouped by group, threads in none included (under "No group"), so a
    // thread can be put in a group and seen to move.
    const [, , groups] = starterViews();
    useView('groups', { views: [{ ...groups, filters: [] }] });
  });

  afterEach(() => {
    groupStore.groups = [];
    groupStore.nameRequest = null;
    draftStore.discard();
  });

  const groupEl = (id: string) => document.querySelector(`[data-view-group="${id}"]`) as HTMLElement;
  const make = (name: string, ids: string[]) => groupStore.create(name, ids)!;

  it('cuts off a name in a right-to-left script at its end', async () => {
    store.sessions = store.sessions.map((s) => ({ ...s, displayName: 'إصلاح تسجيل الدخول' }));
    make('تسجيل الدخول', ['api1', 'web1']);
    await renderSidebar();
    // The ellipsis goes at the end of the text's own direction.
    for (const el of [...screen.getAllByText('إصلاح تسجيل الدخول'), screen.getByText('تسجيل الدخول')]) {
      expect(el).toHaveClass('truncate');
      expect(el).toHaveAttribute('dir', 'auto');
    }
  });

  it('offers no New Group until the saved groups are read', async () => {
    groupStore.ready = false;
    render(Sidebar);
    await fireEvent.contextMenu(screen.getByText('Billing endpoint'));
    expect(screen.queryByText('New Group…')).not.toBeInTheDocument();
  });

  it('starts a group from a conversation\'s menu, named after it', async () => {
    await renderSidebar();
    await fireEvent.contextMenu(screen.getByText('Billing endpoint'));
    await fireEvent.click(screen.getByText('New Group…'));
    const input = await screen.findByDisplayValue('Billing endpoint');
    await fireEvent.input(input, { target: { value: 'Billing' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const [group] = groupStore.groups;
    expect(group).toMatchObject({ name: 'Billing', sessionIds: ['api1'] });
    expect(mockGroveBench.setConversationGroups).toHaveBeenLastCalledWith([group]);
    expect(within(groupEl(group.id)).getByText('Billing endpoint')).toBeInTheDocument();
  });

  it('adds a conversation to a group from its menu, and lists each with its project', async () => {
    const group = make('Billing', ['api1']);
    await renderSidebar();
    await fireEvent.contextMenu(screen.getByText('Billing page'));
    await fireEvent.click(screen.getByText('Add to Billing'));

    expect(groupStore.get(group.id)?.sessionIds).toEqual(['api1', 'web1']);
    const section = within(groupEl(group.id));
    expect(section.getByText('Billing page')).toBeInTheDocument();
    expect(section.getByText('web')).toBeInTheDocument();
    expect(section.getByText('api')).toBeInTheDocument();
  });

  it('tags grouped threads in a view not grouped by group, and leaves the tag out where the heading says it', async () => {
    make('Billing', ['api1']);
    useView(DEFAULT_VIEW_ID);
    await renderSidebar();
    expect([...document.querySelectorAll('[data-row-group]')].map((t) => t.textContent)).toEqual(['Billing']);

    sidebarViewsStore.select('groups');
    await tick();
    expect(document.querySelectorAll('[data-row-group]')).toHaveLength(0);
  });

  it('opens a draft in the group, in a project it has nothing in yet', async () => {
    const group = make('Billing', ['api1', 'web1']);
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'New thread in Billing' }));
    expect(draftStore.draft).toMatchObject({ repoPath: '/infra', groupId: group.id, start: { kind: 'new', branchName: 'feat/billing' } });
  });

  it('a new group from the view menu opens a draft and is made only when it starts', async () => {
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    await fireEvent.click(screen.getByRole('button', { name: 'New group' }));
    await fireEvent.input(screen.getByRole('textbox', { name: 'Group name' }), { target: { value: 'Billing' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(groupStore.groups).toEqual([]);
    expect(draftStore.draft).toMatchObject({ repoPath: '/api', newGroupName: 'Billing' });
    // The draft row says which group it starts.
    expect(screen.getByText('Billing')).toBeInTheDocument();
  });

  it('opening the draft from a project\'s + takes it out of the group', async () => {
    const group = make('Billing', ['api1']);
    store.repos = ['/api', '/web'];
    useView('groups', { views: starterViews() });
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'New thread in Billing' }));
    expect(draftStore.draft?.groupId).toBe(group.id);
    sidebarViewsStore.select('projects');
    await tick();
    await fireEvent.click(screen.getByRole('button', { name: 'New thread in web' }));
    expect(draftStore.draft?.groupId).toBeUndefined();
    expect(draftStore.draft?.start).toMatchObject({ branchName: '' });
  });

  it('ungroups, keeping the conversations', async () => {
    const group = make('Billing', ['api1', 'web1']);
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'Ungroup Billing' }));
    expect(groupStore.groups).toEqual([]);
    expect(groupEl(group.id)).toBeNull();
    expect(screen.getByText('Billing page')).toBeInTheDocument();
  });

  it('closes every open conversation in the group: stops them and keeps them listed', async () => {
    const group = make('Billing', ['api1', 'web1']);
    await renderSidebar();

    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    await fireEvent.click(screen.getByText('Close all 2 threads'));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('api1');
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('web1');
    expect(store.sessions.map((s) => s.status)).toEqual(['stopped', 'stopped']);
    // Off the Conversations list, still in the group.
    expect(document.querySelectorAll('[data-row-group]')).toHaveLength(0);
    expect(within(groupEl(group.id)).getByText('Billing page')).toBeInTheDocument();

    // Nothing open is left to close.
    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    expect(screen.queryByText(/^Close (all )?\d+ thread/)).toBeNull();
  });

  it('asks once before closing a group with a conversation mid-turn, then closes them all', async () => {
    const group = make('Billing', ['api1', 'web1']);
    messageStore.setIsRunning('api1', true);
    await renderSidebar();

    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    await fireEvent.click(screen.getByText('Close all 2 threads'));
    expect(await screen.findByText('Close 2 threads?')).toBeInTheDocument();
    expect(screen.getByText(/1 of them is in the middle of a turn/)).toBeInTheDocument();
    expect(mockGroveBench.closeSession).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Stop and close' }));
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('api1');
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('web1');
  });

  it('names both kinds of work when closing a group', async () => {
    const group = make('Billing', ['api1', 'web1']);
    messageStore.setIsRunning('api1', true);
    backgroundTaskStore.start('web1', { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    await renderSidebar();

    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    await fireEvent.click(screen.getByText('Close all 2 threads'));
    expect(await screen.findByText(
      /1 of them is in the middle of a turn, and 1 has a background agent still running\. Closing shuts down their agents and terminals before that work is done\./,
    )).toBeInTheDocument();
  });

  it('counts only the open threads on the menu, the ones it closes', async () => {
    const group = make('Billing', ['api1', 'web1']);
    store.sessions = store.sessions.map((s) => (s.id === 'web1' ? { ...s, status: 'stopped' as const } : s));
    await renderSidebar();
    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    await fireEvent.click(screen.getByText('Close 1 thread'));
    expect(mockGroveBench.closeSession.mock.calls).toEqual([['api1']]);
  });

  it('closes the threads it counted when another one opens while the menu is up', async () => {
    store.sessions = [...store.sessions, { id: 'api2', branch: 'feat/invoices', repoPath: '/api', status: 'stopped', displayName: 'Invoices' }] as any;
    const group = make('Billing', ['api1', 'web1', 'api2']);
    await renderSidebar();
    await fireEvent.contextMenu(within(groupEl(group.id)).getByText('Billing'));
    store.sessions = store.sessions.map((s) => (s.id === 'api2' ? { ...s, status: 'running' as const } : s));
    await tick();
    await fireEvent.click(screen.getByText('Close all 2 threads'));
    expect(mockGroveBench.closeSession.mock.calls).toEqual([['api1'], ['web1']]);
  });

  it('counts only the rows the filter shows', async () => {
    const group = make('Billing', ['api1', 'web1']);
    messageStore.setIsRunning('api1', true);
    await renderSidebar();
    const header = () => groupEl(group.id).querySelector('button[aria-expanded]') as HTMLElement;
    expect(header().textContent).toContain('2');

    await fireEvent.click(screen.getByRole('button', { name: 'Working 1' }));
    expect(header().textContent).toContain('1');
    expect(header().textContent).not.toContain('2');
  });
});

describe('Sidebar clean-up dialog', () => {
  const DAY = 86_400_000;
  const longAgo = Date.now() - 30 * DAY;

  beforeEach(() => {
    pinStore.ready = true;
    todoStore.ready = true;
    store.repos = ['/repo-a'];
    store.sessions = [
      { id: 'live', branch: 'feat-live', repoPath: '/repo-a', status: 'running', displayName: 'Live one' },
      { id: 'merged', branch: 'feat-merged', repoPath: '/repo-a', status: 'stopped', displayName: 'Merged one', lastActiveAt: longAgo },
      { id: 'open', branch: 'feat-open', repoPath: '/repo-a', status: 'stopped', displayName: 'Open one', lastActiveAt: longAgo },
      { id: 'nopr', branch: 'feat-nopr', repoPath: '/repo-a', status: 'stopped', displayName: 'No PR one', lastActiveAt: longAgo },
    ] as any;
    store.activeSessionId = 'live';
    store.prerequisites = { git: { available: true }, agent: { available: true }, gh: { available: true } } as any;
    mockGroveBench.getPrs.mockImplementation(async (id: string) => {
      // Primary first, as main sorts them: an older merged PR behind the open one.
      if (id === 'merged') return [{ number: 12, url: 'https://example.test/pr/12', state: 'MERGED', title: 'Merged work' }] as any;
      if (id === 'open') return [
        { number: 13, url: 'https://example.test/pr/13', state: 'OPEN' },
        { number: 9, url: 'https://example.test/pr/9', state: 'MERGED' },
      ] as any;
      return [];
    });
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
  });

  afterEach(() => {
    pinStore.ready = false;
    todoStore.ready = false;
    store.prerequisites = null;
    mockGroveBench.getPrs.mockReset();
    mockGroveBench.getPrs.mockResolvedValue([]);
    mockGroveBench.getGitStatus.mockReset();
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
  });

  async function openDialog() {
    render(Sidebar);
    await fireEvent.click(screen.getByTitle('Clean up old threads'));
    return await screen.findByRole('dialog');
  }

  it('flags each stopped candidate with the state of its primary pull request', async () => {
    await openDialog();

    expect(await screen.findByTestId('cleanup-pr-merged')).toHaveTextContent('PR #12 merged');
    expect(await screen.findByTestId('cleanup-pr-open')).toHaveTextContent('PR #13 open');
    expect(await screen.findByTestId('cleanup-pr-nopr')).toHaveTextContent('no PR');
    // Running sessions are not candidates, so no gh call is spent on them.
    expect(mockGroveBench.getPrs).not.toHaveBeenCalledWith('live');
  });

  it("says no PR for a project that isn't on GitHub, and that it can't tell when the look failed", async () => {
    mockGroveBench.getPrs.mockImplementation(async (id: string) => {
      throw new Error(`Error invoking remote method 'pr:list': Error: ${id === 'nopr' ? NOT_ON_GITHUB : 'boom'}`);
    });
    await openDialog();
    expect(await screen.findByTestId('cleanup-pr-nopr')).toHaveTextContent('no PR');
    expect(await screen.findByTestId('cleanup-pr-open')).not.toHaveTextContent('no PR');
  });

  it('is off while what you keep is not read, so nothing you kept is offered', async () => {
    render(Sidebar);
    const broom = screen.getByTitle(/^Clean up old threads/);
    expect(broom).toBeEnabled();
    store.openUnknown = true;
    try {
      await tick();
      expect(broom).toBeDisabled();
      expect(broom).toHaveAttribute('title', expect.stringContaining("couldn't read which threads are open"));
    } finally {
      store.openUnknown = false;
    }
    await tick();
    expect(broom).toBeEnabled();
    pinStore.ready = false;
    await tick();
    expect(broom).toBeDisabled();
  });

  it('leaves pinned threads unticked, and says why', async () => {
    pinStore.ready = true;
    pinStore.ids = ['nopr'];
    try {
      await openDialog();
      await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());
      expect(screen.getByLabelText(/No PR one/)).not.toBeChecked();
      expect(screen.getByTestId('cleanup-pinned-nopr')).toHaveTextContent('pinned');
      expect(screen.getByRole('button', { name: 'Select all except 1 pinned' })).toBeInTheDocument();
    } finally {
      pinStore.ids = [];
      pinStore.ready = false;
    }
  });

  describe('with threads marked To do', () => {
    beforeEach(() => {
      todoStore.ready = true;
      todoStore.ids = ['nopr', 'merged'];
    });

    afterEach(() => {
      todoStore.ids = [];
      todoStore.ready = false;
    });

    it('leaves them unticked, and says why', async () => {
      await openDialog();
      await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());
      expect(screen.getByLabelText(/No PR one/)).not.toBeChecked();
      expect(screen.getByLabelText(/Merged one/)).not.toBeChecked();
      expect(screen.getByTestId('cleanup-todo-nopr')).toHaveTextContent('to do');
    });

    it('keeps them unticked through "Select all" and "Select merged"', async () => {
      await openDialog();
      await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());

      await fireEvent.click(screen.getByRole('button', { name: 'Select all except 2 to do' }));
      expect(screen.getByLabelText(/Open one/)).toBeChecked();
      expect(screen.getByLabelText(/No PR one/)).not.toBeChecked();
      expect(screen.getByLabelText(/Merged one/)).not.toBeChecked();

      await fireEvent.click(await screen.findByRole('button', { name: 'Select merged (1)' }));
      expect(screen.getByLabelText(/Merged one/)).not.toBeChecked();
    });

    it('says so before removing one the user ticked', async () => {
      await openDialog();
      await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());
      await fireEvent.click(screen.getByLabelText(/No PR one/));
      await fireEvent.click(screen.getByRole('button', { name: /^Remove \d+ threads?$/ }));
      expect(await screen.findByText('1 of them is marked To do.')).toBeInTheDocument();
    });
  });

  it('"Select merged" ticks only conversations whose PR has been merged', async () => {
    await openDialog();
    // Preselection ticks everything that is clean.
    await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());

    await fireEvent.click(await screen.findByRole('button', { name: 'Select merged (1)' }));

    expect(screen.getByLabelText(/Merged one/)).toBeChecked();
    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();
    expect(screen.getByLabelText(/No PR one/)).not.toBeChecked();
    expect(screen.getByText('1 of 3 selected')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('3 of 3 selected')).toBeInTheDocument();
  });

  it('leaves a merged conversation with uncommitted changes unticked, even via "Select merged"', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({
      entries: id === 'merged' ? [{ filePath: 'a.ts', status: 'modified' as const, staged: false }] : [],
    })));
    await openDialog();

    await screen.findByText('· uncommitted changes');
    expect(screen.getByLabelText(/Merged one/)).not.toBeChecked();

    // The merged count still shows it, but selecting keeps the dirty rule.
    await fireEvent.click(await screen.findByRole('button', { name: 'Select merged (1)' }));
    expect(screen.getByLabelText(/Merged one/)).not.toBeChecked();
    expect(screen.getByText('0 of 3 selected')).toBeInTheDocument();
  });

  it('keeps the user\'s ticks and does not re-check when an unrelated session changes', async () => {
    await openDialog();
    await screen.findByTestId('cleanup-pr-nopr');
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3));

    await fireEvent.click(screen.getByLabelText(/Open one/));
    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();

    // A status change on a running session rebuilds store.sessions but not the candidate set.
    store.updateStatus('live', 'error');
    await tick();

    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();
    expect(screen.getByLabelText(/Merged one/)).toBeChecked();
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3);
    expect(mockGroveBench.getPrs).toHaveBeenCalledTimes(3);
  });

  it('checks only the newly listed conversations when the cutoff changes', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'recent', branch: 'feat-recent', repoPath: '/repo-a', status: 'stopped', displayName: 'Recent one', lastActiveAt: Date.now() - 10 * DAY },
    ] as any;
    await openDialog();
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3));
    expect(screen.queryByLabelText(/Recent one/)).not.toBeInTheDocument();
    await fireEvent.click(screen.getByLabelText(/Open one/));

    await fireEvent.click(screen.getByRole('radio', { name: '7' }));

    // The new candidate is checked and preselected; the earlier untick survives.
    await waitFor(() => expect(screen.getByLabelText(/Recent one/)).toBeChecked());
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(4);
    expect(mockGroveBench.getGitStatus).toHaveBeenLastCalledWith('recent', { loose: true });
    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();
  });

  it('keeps PR lookups to 3 at a time across cutoff edits, and stops them on close', async () => {
    const old = (n: number) => ({ id: `old${n}`, branch: `b-old${n}`, repoPath: '/repo-a', status: 'stopped', displayName: `Old ${n}`, lastActiveAt: longAgo });
    const recent = (n: number) => ({ id: `new${n}`, branch: `b-new${n}`, repoPath: '/repo-a', status: 'stopped', displayName: `New ${n}`, lastActiveAt: Date.now() - 10 * DAY });
    store.sessions = [old(1), old(2), old(3), old(4), recent(1), recent(2), recent(3)] as any;
    const pending: Array<() => void> = [];
    mockGroveBench.getPrs.mockImplementation((() => new Promise((res) => { pending.push(() => res([])); })));

    await openDialog();
    await waitFor(() => expect(mockGroveBench.getPrs).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole('radio', { name: '7' }));
    await waitFor(() => expect(screen.getByLabelText(/New 3/)).toBeInTheDocument());
    await tick();
    // None has finished, so every call so far is still running.
    expect(mockGroveBench.getPrs.mock.calls.length).toBeLessThanOrEqual(3);

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const before = mockGroveBench.getPrs.mock.calls.length;
    for (const finish of pending.splice(0)) finish();
    await tick();
    await tick();
    expect(mockGroveBench.getPrs).toHaveBeenCalledTimes(before);
  });

  it('runs at most 3 git status checks at once, and none left waiting after close', async () => {
    const old = (n: number) => ({ id: `old${n}`, branch: `b-old${n}`, repoPath: '/repo-a', status: 'stopped', displayName: `Old ${n}`, lastActiveAt: longAgo });
    store.sessions = [old(1), old(2), old(3), old(4), old(5)] as any;
    const pending: Array<() => void> = [];
    mockGroveBench.getGitStatus.mockImplementation((() => new Promise((res) => { pending.push(() => res({ entries: [] })); })));

    await openDialog();
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3));
    pending.shift()!();
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(4));

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    for (const finish of pending.splice(0)) finish();
    await tick();
    await tick();
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(4);
  });

  it('does not tick a conversation until its status check comes back clean', async () => {
    let finish!: (v: GitStatusResult) => void;
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) =>
      id === 'open' ? new Promise<GitStatusResult>((r) => { finish = r; }) : { entries: [] }));
    await openDialog();
    await waitFor(() => expect(screen.getByLabelText(/Merged one/)).toBeChecked());

    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();
    await fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();

    finish({ entries: [] });
    await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeChecked());
  });

  it('leaves one whose status git could not read unticked, and says so', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) =>
      id === 'nopr' ? { entries: [], error: 'fatal: index file corrupt' } : { entries: [] }));
    await openDialog();
    await screen.findByText('· changes unknown');

    expect(screen.getByLabelText(/No PR one/)).not.toBeChecked();
    expect(screen.getByLabelText(/Open one/)).toBeChecked();
  });

  it('lists nothing while the day field is empty', async () => {
    await openDialog();
    await waitFor(() => expect(screen.getByLabelText(/Open one/)).toBeInTheDocument());
    const days = screen.getByRole('spinbutton');
    await fireEvent.input(days, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByLabelText(/Open one/)).not.toBeInTheDocument());
  });

  it('does not run a git status check for direct conversations', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'direct', branch: 'main', repoPath: '/repo-a', status: 'stopped', direct: true, displayName: 'Direct one', lastActiveAt: longAgo },
    ] as any;
    await openDialog();

    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3));
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalledWith('direct');
    await waitFor(() => expect(screen.getByLabelText(/Direct one/)).toBeChecked());
  });

  it('says how many "Select all" leaves out for uncommitted changes', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({
      entries: id === 'open' ? [{ filePath: 'a.ts', status: 'modified' as const, staged: false }] : [],
    })));
    await openDialog();

    await fireEvent.click(await screen.findByRole('button', { name: 'Select all except 1 with changes' }));
    expect(screen.getByLabelText(/Open one/)).not.toBeChecked();
    expect(screen.getByText('2 of 3 selected')).toBeInTheDocument();
  });

  it('skips PR lookups when the GitHub CLI is unavailable', async () => {
    store.prerequisites = { ...store.prerequisites, gh: { available: false } } as any;
    await openDialog();

    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(3));
    expect(mockGroveBench.getPrs).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Select merged/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('cleanup-pr-merged')).not.toBeInTheDocument();
  });

  it('shows "PR unknown" when gh cannot answer for a branch', async () => {
    mockGroveBench.getPrs.mockRejectedValue(new Error('gh: offline'));
    await openDialog();

    expect(await screen.findByTestId('cleanup-pr-merged')).toHaveTextContent('PR unknown');
    expect(screen.queryByRole('button', { name: /Select merged/ })).toBeDisabled();
  });

  describe('Remove', () => {
    const { destroySession, getBranchCommits } = mockGroveBench;

    beforeEach(() => {
      // Listed out of age order, so removing oldest first is what puts Alpha before Bravo.
      store.sessions = [
        { id: 'live', branch: 'feat-live', repoPath: '/repo-a', status: 'running', displayName: 'Live one' },
        { id: 'b', branch: 'feat-b', repoPath: '/repo-a', status: 'stopped', displayName: 'Bravo one', lastActiveAt: longAgo },
        { id: 'dirty', branch: 'feat-dirty', repoPath: '/repo-a', status: 'stopped', displayName: 'Dirty one', lastActiveAt: Date.now() - 20 * DAY },
        { id: 'a', branch: 'feat-a', repoPath: '/repo-a', status: 'stopped', displayName: 'Alpha one', lastActiveAt: longAgo - 5 * DAY },
        { id: 'recent', branch: 'feat-recent', repoPath: '/repo-a', status: 'stopped', displayName: 'Recent one', lastActiveAt: Date.now() - DAY },
      ] as any;
      store.prerequisites = { ...store.prerequisites, gh: { available: false } } as any;
      mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({
        entries: id === 'dirty' ? [{ filePath: 'x.ts', status: 'modified' as const, staged: false }] : [],
      })));
    });

    afterEach(() => {
      store.error = null;
      cleanupStore.run = null;
      cleanupStore.result = null;
      destroySession.mockReset().mockResolvedValue(undefined);
      getBranchCommits.mockReset().mockResolvedValue({ commits: [] });
    });

    /** Open the dialog once every row's check is back: Alpha and Bravo
     *  ticked, Dirty flagged and left unticked. */
    async function openChecked() {
      const dialog = await openDialog();
      await within(dialog).findByText('· uncommitted changes');
      await waitFor(() => expect(within(dialog).getByText('2 of 3 selected')).toBeInTheDocument());
      return dialog;
    }

    async function confirmRemove(dialog: HTMLElement) {
      await fireEvent.click(await within(dialog).findByRole('button', { name: /^Remove \d+ threads?$/ }));
      const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
      await fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    }

    /** The run has ended, and with it the dialog. */
    const removalDone = () => waitFor(() => {
      expect(cleanupStore.running).toBe(false);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const deleteBranchesBox = (dialog: HTMLElement) => within(dialog).getByRole('checkbox', { name: 'Also delete their branches' });

    const commits = (n: number) => Array.from({ length: n }, (_, i) => ({ subject: `Commit ${i + 1}`, body: '' }));

    it('removes the ticked threads oldest first, keeping their branches', async () => {
      const dialog = await openChecked();
      expect(within(dialog).queryByLabelText(/Recent one/)).not.toBeInTheDocument();
      expect(within(dialog).queryByLabelText(/Live one/)).not.toBeInTheDocument();
      expect(within(dialog).getByLabelText(/Dirty one/)).not.toBeChecked();

      await confirmRemove(dialog);
      await removalDone();

      expect(destroySession.mock.calls).toEqual([['a', false, true], ['b', false, true]]);
      expect(store.sessions.map((s) => s.id)).toEqual(['live', 'dirty', 'recent']);
      // Keeping the branches keeps their commits: nothing to check.
      expect(getBranchCommits).not.toHaveBeenCalled();
    });

    it("shows commits on a linked project's branch, which go with the branches, and counts them in the warning", async () => {
      store.sessions = store.sessions.map((t) => (t.id === 'a' ? { ...t, linkedRepos: ['/repo-b'] } : t));
      mockGroveBench.getLinkedStatus.mockImplementation(async (id: string) => (id === 'a'
        ? [{ repoPath: '/repo-b', path: '/wt/b/a', branch: 'feat-a', uncommitted: 0, sync: null, base: 'main', unmerged: 2, loose: 0, pr: null }]
        : []));
      try {
        const dialog = await openChecked();
        await fireEvent.click(deleteBranchesBox(dialog));
        expect(await within(dialog).findByTestId('cleanup-linked-commits-a')).toHaveTextContent('· 2 commits in linked projects');
        expect(mockGroveBench.getLinkedStatus).toHaveBeenCalledWith('a', { timeout: 15_000 });
      } finally {
        mockGroveBench.getLinkedStatus.mockReset();
        mockGroveBench.getLinkedStatus.mockResolvedValue([]);
      }
    });

    it("leaves a thread unticked when a linked worktree's drive is away", async () => {
      store.sessions = store.sessions.map((t) => (t.id === 'a' ? { ...t, linkedRepos: ['/repo-b'] } : t));
      mockGroveBench.getLinkedStatus.mockResolvedValue([{ repoPath: '/repo-b', path: '/wt/b/a', missing: true, away: true, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null }]);
      try {
        const dialog = await openDialog();
        await waitFor(() => expect(within(dialog).getByText('1 of 3 selected')).toBeInTheDocument());
        expect(within(dialog).getByLabelText(/Alpha one/)).not.toBeChecked();
        expect(within(dialog).getByText('· changes unknown')).toBeInTheDocument();
      } finally {
        mockGroveBench.getLinkedStatus.mockReset();
        mockGroveBench.getLinkedStatus.mockResolvedValue([]);
      }
    });

    it('deletes their branches when asked, and says so before removing', async () => {
      const dialog = await openChecked();
      await fireEvent.click(deleteBranchesBox(dialog));
      await fireEvent.click(await within(dialog).findByRole('button', { name: 'Remove 2 threads' }));

      const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
      expect(confirm).toHaveTextContent('Permanently remove 2 threads and their worktrees, and delete their branches?');
      await fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
      await removalDone();

      expect(destroySession.mock.calls).toEqual([['a', true, true], ['b', true, true]]);
    });

    it('hands on the merged pull request a branch is in, so a squash merged one goes', async () => {
      const headSha = 'a'.repeat(40);
      store.prerequisites = { ...store.prerequisites, gh: { available: true } } as any;
      mockGroveBench.getPrs.mockImplementation((async (id: string) => (id === 'a' ? [{ number: 12, url: 'u', state: 'MERGED', baseRefName: 'main', headSha }] : [])) as never);
      getBranchCommits.mockImplementation(async (id, _base, opts) => ({ commits: id === 'a' && !opts?.merged ? commits(2) : [] }));
      const dialog = await openChecked();
      await fireEvent.click(deleteBranchesBox(dialog));
      await confirmRemove(dialog);
      await removalDone();
      expect(destroySession.mock.calls).toEqual([['a', true, true, [headSha]], ['b', true, true]]);
    });

    it('leaves a thread with commits only in submodules unticked', async () => {
      const status = mockGroveBench.getGitStatus.getMockImplementation()!;
      mockGroveBench.getGitStatus.mockImplementation(async (id: string) => ({ ...(await status(id)), ...(id === 'a' ? { submoduleCommits: 2 } : {}) }));
      const dialog = await openDialog();
      expect(await within(dialog).findByTestId('cleanup-submodule-a')).toHaveTextContent('2 commits or stashes not pushed from a repository inside it');
      await waitFor(() => expect(within(dialog).getByText('1 of 3 selected')).toBeInTheDocument());
    });

    it('leaves a thread whose copied files were changed unticked, and only names other ignored files', async () => {
      const status = mockGroveBench.getGitStatus.getMockImplementation()!;
      const ignored: Record<string, object> = { a: { ignored: ['.env', 'dist/'], changedCopies: ['.env'] }, b: { ignored: ['dist/'] } };
      mockGroveBench.getGitStatus.mockImplementation(async (id: string) => ({ ...(await status(id)), ...ignored[id] }));
      const dialog = await openDialog();
      expect(await within(dialog).findByTestId('cleanup-copies-a')).toHaveTextContent("· .env differs from the project's");
      expect(await within(dialog).findByTestId('cleanup-ignored-b')).toHaveTextContent('ignored files go too: dist/');
      // Not as a change git shows, which only the dirty one has.
      expect(await within(dialog).findAllByText('· uncommitted changes')).toHaveLength(1);
      await waitFor(() => expect(within(dialog).getByText('1 of 3 selected')).toBeInTheDocument());
      expect(within(within(dialog).getByTestId('cleanup-ignored-b').closest('label')!).getByRole('checkbox')).toBeChecked();
      expect(within(dialog).getByRole('button', { name: 'Select all except 2 with changes' })).toBeInTheDocument();
    });

    it('leaves a thread with commits on no branch unticked, and warns if it is ticked', async () => {
      const status = mockGroveBench.getGitStatus.getMockImplementation()!;
      mockGroveBench.getGitStatus.mockImplementation(async (id: string) => ({ ...(await status(id)), ...(id === 'a' ? { loose: 1 } : {}) }));
      const dialog = await openDialog();
      expect(await within(dialog).findByTestId('cleanup-loose-a')).toHaveTextContent('1 commit on no branch');
      await waitFor(() => expect(within(dialog).getByText('1 of 3 selected')).toBeInTheDocument());
      const all = within(dialog).getByRole('button', { name: 'Select all except 1 with changes and 1 with unsaved commits' });
      await fireEvent.click(all);
      expect(within(dialog).getByText('1 of 3 selected')).toBeInTheDocument();

      await fireEvent.click(within(within(dialog).getByTestId('cleanup-loose-a').closest('label')!).getByRole('checkbox'));
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Remove 2 threads' }));
      const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
      expect(confirm).toHaveTextContent('1 of them has work on no branch, or not pushed from a repository inside it, which can be lost even when branches are kept.');
    });

    it('warns before removing a ticked thread with uncommitted changes', async () => {
      const dialog = await openChecked();
      await fireEvent.click(within(dialog).getByLabelText(/Dirty one/));
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Remove 3 threads' }));
      const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
      expect(confirm).toHaveTextContent('1 of them has uncommitted changes that will be lost.');
    });

    it('keeps going when one removal fails, and lists that thread again next time', async () => {
      destroySession.mockImplementation(async (id: string) => {
        if (id === 'a') throw new Error('Another thread is still working in this thread\'s worktree.');
      });
      const dialog = await openChecked();
      await confirmRemove(dialog);
      await removalDone();

      expect(destroySession.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
      // Said by the toast, not also as the app's error.
      expect(cleanupStore.result).toEqual({
        removed: 1,
        failed: [{ label: 'Alpha one', error: 'Another thread is still working in this thread\'s worktree.' }],
        skipped: [],
      });
      expect(store.error).toBeNull();
      expect(store.sessions.map((s) => s.id)).toEqual(['live', 'dirty', 'a', 'recent']);

      await fireEvent.click(screen.getByTitle('Clean up old threads'));
      const again = await screen.findByRole('dialog');
      expect(await within(again).findByLabelText(/Alpha one/)).toBeInTheDocument();
      expect(within(again).queryByLabelText(/Bravo one/)).not.toBeInTheDocument();
    });

    it('reports every failed removal, not only the last', async () => {
      destroySession.mockRejectedValue(new Error('locked'));
      const dialog = await openChecked();
      await confirmRemove(dialog);
      await removalDone();

      expect(cleanupStore.result).toEqual({
        removed: 0,
        failed: [{ label: 'Alpha one', error: 'locked' }, { label: 'Bravo one', error: 'locked' }],
        skipped: [],
      });
    });

    describe('while removing', () => {
      const finishers: Array<() => void> = [];

      beforeEach(() => {
        finishers.length = 0;
        destroySession.mockImplementation(() => new Promise<void>((resolve) => { finishers.push(resolve); }));
      });

      /** Let the removal under way finish, and wait for the next to start (or the run to end). */
      async function finishOne(callsAfter: number) {
        finishers.shift()!();
        await waitFor(() => expect(destroySession).toHaveBeenCalledTimes(callsAfter));
      }

      it('shows each thread\'s progress in the dialog', async () => {
        const dialog = await openChecked();
        await confirmRemove(dialog);

        const bar = await within(dialog).findByRole('progressbar', { name: 'Clean-up progress' });
        expect(bar).toHaveAttribute('aria-valuenow', '0');
        expect(bar).toHaveAttribute('aria-valuemax', '2');
        expect(within(dialog).getByTestId('cleanup-item-a')).toHaveAttribute('data-state', 'removing');
        expect(within(dialog).getByTestId('cleanup-item-b')).toHaveAttribute('data-state', 'waiting');
        expect(within(dialog).getByText('0 of 2 done')).toBeInTheDocument();
        // The day picker and Remove are gone while it runs; Hide stays.
        expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();

        await finishOne(2);
        await waitFor(() => expect(within(dialog).getByTestId('cleanup-item-a')).toHaveAttribute('data-state', 'done'));
        expect(within(dialog).getByTestId('cleanup-item-b')).toHaveAttribute('data-state', 'removing');
        expect(bar).toHaveAttribute('aria-valuenow', '1');
        expect(within(dialog).getByText('1 of 2 done')).toBeInTheDocument();

        finishers.shift()!();
        await removalDone();
        expect(cleanupStore.result).toEqual({ removed: 2, failed: [], skipped: [] });
      });

      it('marks a thread that could not be removed, and carries on', async () => {
        destroySession.mockImplementation((id: string) => (id === 'a'
          ? Promise.reject(new Error('locked'))
          : new Promise<void>((resolve) => { finishers.push(resolve); })));
        const dialog = await openChecked();
        await confirmRemove(dialog);

        await waitFor(() => expect(within(dialog).getByTestId('cleanup-item-a')).toHaveAttribute('data-state', 'failed'));
        expect(within(dialog).getByTestId('cleanup-item-a')).toHaveTextContent('couldn\'t remove: locked');
        expect(within(dialog).getByTestId('cleanup-item-b')).toHaveAttribute('data-state', 'removing');
        finishers.shift()!();
        await removalDone();
      });

      it('leaves alone a thread opened again while it waited, and says so', async () => {
        const dialog = await openChecked();
        await confirmRemove(dialog);
        await within(dialog).findByRole('progressbar');
        await fireEvent.click(within(dialog).getByRole('button', { name: 'Hide' }));

        // Bravo waits behind Alpha; the user opens it from the thread finder meanwhile.
        store.activeSessionId = 'b';
        store.updateStatus('b', 'running');

        finishers.shift()!();
        await waitFor(() => expect(cleanupStore.running).toBe(false));
        expect(destroySession.mock.calls.map(([id]) => id)).toEqual(['a']);
        expect(store.sessions.some((s) => s.id === 'b')).toBe(true);
        expect(cleanupStore.result).toEqual({ removed: 1, failed: [], skipped: ['Bravo one'] });
      });

      it('shows a thread left alone in the progress view', async () => {
        const dialog = await openChecked();
        // Dirty one too, so Bravo isn't the last and the dialog is still open after it.
        await fireEvent.click(within(dialog).getByLabelText(/Dirty one/));
        await confirmRemove(dialog);
        await within(dialog).findByRole('progressbar');
        store.updateStatus('b', 'running');

        await finishOne(2);
        expect(within(dialog).getByTestId('cleanup-item-b')).toHaveAttribute('data-state', 'skipped');
        expect(within(dialog).getByTestId('cleanup-item-b')).toHaveTextContent('left alone: opened again');
        expect(within(dialog).getByTestId('cleanup-item-dirty')).toHaveAttribute('data-state', 'removing');
        expect(within(dialog).getByText('2 of 3 done')).toBeInTheDocument();
        expect(destroySession.mock.calls.map(([id]) => id)).toEqual(['a', 'dirty']);

        finishers.shift()!();
        await removalDone();
      });

      it('can be closed and carries on, shown by the sidebar button, which reopens its progress', async () => {
        const dialog = await openChecked();
        await confirmRemove(dialog);
        await within(dialog).findByRole('progressbar');

        await fireEvent.click(within(dialog).getByRole('button', { name: 'Hide' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        const button = screen.getByTitle('Removing old threads: 0 of 2 done');
        expect(button).toHaveAttribute('aria-busy', 'true');

        await finishOne(2);
        expect(await screen.findByTitle('Removing old threads: 1 of 2 done')).toBe(button);

        // Opened again mid-run: the run's progress, not a fresh list.
        await fireEvent.click(button);
        const again = await screen.findByRole('dialog');
        expect(within(again).getByTestId('cleanup-item-a')).toHaveAttribute('data-state', 'done');
        expect(within(again).getByTestId('cleanup-item-b')).toHaveAttribute('data-state', 'removing');
        await fireEvent.keyDown(document.body, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        finishers.shift()!();
        await waitFor(() => expect(cleanupStore.running).toBe(false));
        expect(screen.getByTitle('Clean up old threads')).toHaveAttribute('aria-busy', 'false');
        expect(destroySession.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
        expect(cleanupStore.result).toEqual({ removed: 2, failed: [], skipped: [] });
      });
    });

    describe('with "Also delete their branches"', () => {
      it('checks branches for commits not on the base branch only once it is ticked', async () => {
        getBranchCommits.mockImplementation(async (id: string) => ({ commits: id === 'a' ? commits(2) : [] }));
        const dialog = await openChecked();
        expect(getBranchCommits).not.toHaveBeenCalled();

        await fireEvent.click(deleteBranchesBox(dialog));

        expect(await within(dialog).findByTestId('cleanup-commits-a')).toHaveTextContent('2 commits not on main');
        expect(within(dialog).queryByTestId('cleanup-commits-b')).not.toBeInTheDocument();
        expect(getBranchCommits.mock.calls.map(([id, base]) => `${id}:${base}`).sort()).toEqual(['a:main', 'b:main', 'dirty:main']);
      });

      it('warns before removing ticked threads whose branches have such commits', async () => {
        // Dirty has some too, but it isn't ticked, so it isn't counted.
        getBranchCommits.mockImplementation(async (id: string) => ({ commits: id === 'b' || id === 'dirty' ? commits(1) : [] }));
        const dialog = await openChecked();
        await fireEvent.click(deleteBranchesBox(dialog));
        expect(await within(dialog).findByTestId('cleanup-commits-b')).toHaveTextContent('1 commit not on main');

        await fireEvent.click(await within(dialog).findByRole('button', { name: 'Remove 2 threads' }));
        const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
        expect(confirm).toHaveTextContent('1 of them has commits that aren\'t on its base branch yet. Unless you\'ve pushed them, deleting its branch can lose them.');

        // Still the user's call, as in the Delete dialog.
        await fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
        await removalDone();
        expect(destroySession.mock.calls).toEqual([['a', true, true], ['b', true, true]]);
      });

      it('waits for the check before Remove can be clicked', async () => {
        let finish!: (r: { commits: [] }) => void;
        getBranchCommits.mockImplementation((id: string) => (id === 'b'
          ? new Promise((resolve) => { finish = resolve; })
          : Promise.resolve({ commits: [] })));
        const dialog = await openChecked();
        await fireEvent.click(deleteBranchesBox(dialog));

        expect(await within(dialog).findByRole('button', { name: 'Checking commits…' })).toBeDisabled();
        finish({ commits: [] });
        expect(await within(dialog).findByRole('button', { name: 'Remove 2 threads' })).toBeEnabled();
      });

      it('says when a branch could not be checked', async () => {
        getBranchCommits.mockImplementation(async (id: string) => (id === 'a' ? { commits: [], error: 'fatal: bad revision' } : { commits: [] }));
        const dialog = await openChecked();
        await fireEvent.click(deleteBranchesBox(dialog));
        expect(await within(dialog).findByTestId('cleanup-commits-a')).toHaveTextContent('commits unknown');

        await fireEvent.click(await within(dialog).findByRole('button', { name: 'Remove 2 threads' }));
        const confirm = await screen.findByRole('dialog', { name: 'Remove Threads?' });
        expect(confirm).toHaveTextContent('Couldn\'t check 1 of them for commits that aren\'t on the base branch yet.');
      });

      it('does not check direct threads, which keep their branch', async () => {
        store.sessions = [
          ...store.sessions,
          { id: 'direct', branch: 'main', repoPath: '/repo-a', status: 'stopped', direct: true, displayName: 'Direct one', lastActiveAt: longAgo },
        ] as any;
        const dialog = await openDialog();
        await waitFor(() => expect(within(dialog).getByText('3 of 4 selected')).toBeInTheDocument());
        await fireEvent.click(deleteBranchesBox(dialog));

        expect(await within(dialog).findByRole('button', { name: 'Remove 3 threads' })).toBeEnabled();
        expect(getBranchCommits).toHaveBeenCalledTimes(3);
        expect(getBranchCommits).not.toHaveBeenCalledWith('direct', expect.anything(), expect.anything());
      });
    });
  });
});

describe('Sidebar delete conversation', () => {
  async function openDeleteDialog() {
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    return screen.findByRole('dialog');
  }

  it("warns about uncommitted files in a linked project's worktree, which goes with it", async () => {
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{
      repoPath: '/repo-b', path: '/wt/b/s2', branch: 'fix-parser', uncommitted: 2, sync: null, base: 'main', unmerged: 1, loose: 0,
    }]);
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-linked-uncommitted')).toHaveTextContent('Its worktree of repo-b goes too, and 2 files have uncommitted changes there that will be lost.');
    // With the 15 s git timeout the thread's own checks have.
    expect(mockGroveBench.getLinkedStatus).toHaveBeenCalledWith('s2', { timeout: 15_000, loose: true });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
    store.repos = [];
  });

  it("leaves commits a squash merged PR of a linked project has out of the warning, as for the thread's own", async () => {
    const headSha = 'b'.repeat(40);
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{
      repoPath: '/repo-b', path: '/wt/b/s2', branch: 'fix-parser', uncommitted: 1, sync: null, base: 'main', unmerged: 2, loose: 0,
    }]);
    prStore.prsBySession = { [checkoutId('s2', '/repo-b')]: [{ number: 3, url: 'u', state: 'MERGED', baseRefName: 'main', headSha }] };
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    await screen.findByTestId('destroy-linked-uncommitted');
    await fireEvent.click(screen.getByLabelText('Also delete the branch'));
    expect(mockGroveBench.getBranchCommits).toHaveBeenCalledWith(checkoutId('s2', '/repo-b'), 'main', { timeout: 15_000, merged: [headSha] });
    expect(screen.queryByText(/2 commits on/)).toBeNull();
    prStore.prsBySession = {};
  });

  it("asks for Delete anyway, once the branch is to go, when a linked branch's commits can't be checked", async () => {
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{
      repoPath: '/repo-b', path: '/wt/b/s2', branch: 'fix-parser', uncommitted: 0, sync: null, base: null, unmerged: null, loose: 0,
    }]);
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
    await fireEvent.click(screen.getByLabelText('Also delete the branch'));
    expect(await screen.findByTestId('destroy-linked-unmerged-failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await fireEvent.click(screen.getByLabelText('Delete anyway'));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it("asks for Delete anyway when a linked project's worktree can't be read", async () => {
    mockGroveBench.getLinkedStatus.mockRejectedValueOnce(new Error('git died'));
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-linked-failed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled());
    await fireEvent.click(screen.getByLabelText('Delete anyway'));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it('opens the same confirmation when asked from outside the sidebar (a merged PR)', async () => {
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    store.destroyRequest = 's2';
    expect(await screen.findByRole('dialog')).toHaveTextContent('Delete thread?');
    expect(store.destroyRequest).toBeNull();
  });

  it('warns about uncommitted files before deleting', async () => {
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [{ filePath: 'a.ts', status: 'modified', staged: false }, { filePath: 'b.ts', status: 'untracked', staged: false }] });
    const dialog = await openDeleteDialog();
    expect(dialog).toHaveTextContent('Delete thread?');
    expect(await screen.findByText('2 files have uncommitted changes that will be lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('warns about commits on no branch, with the branch kept', async () => {
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [], loose: 2 });
    await openDeleteDialog();
    expect(await screen.findByTestId('destroy-loose')).toHaveTextContent("2 commits in the worktree aren't on any branch, so deleting the thread can lose them even if you keep fix-parser.");
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('s2', { timeout: 15_000, loose: true });
    expect(screen.getByRole('checkbox', { name: 'Also delete the branch' })).not.toBeChecked();
  });

  it('names the ignored files that go with the worktrees, without making a warning of it', async () => {
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [], ignored: ['.env', 'dist/'], changedCopies: ['.env'] });
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{
      repoPath: '/repo-b', path: '/wt/b/s2', branch: 'fix-parser', uncommitted: 0, sync: null, base: 'main', unmerged: 0, loose: 0, submoduleCommits: 0, ignored: ['notes.md'],
    }]);
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-ignored')).toHaveTextContent('Files git ignores go too: .env and dist/.');
    expect(await screen.findByTestId('destroy-linked-ignored')).toHaveTextContent('Files git ignores in its worktree of repo-b go too: notes.md.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it("asks for Delete anyway when a linked worktree's drive is away, and only says so of one that was deleted", async () => {
    const gone = { repoPath: '/repo-b', path: '/wt/b/s2', missing: true, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null };
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{ ...gone, away: true }]);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-linked-failed')).toBeInTheDocument();
    const del = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' });
    await waitFor(() => expect(del()).toBeDisabled());
    await fireEvent.click(screen.getByLabelText('Delete anyway'));
    expect(del()).toBeEnabled();

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([gone]);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    const note = await screen.findByTestId('destroy-linked-gone');
    expect(note).toHaveTextContent('Its worktree of repo-b was deleted already, so there are no files to lose there.');
    await fireEvent.click(screen.getByLabelText('Also delete the branch'));
    expect(note).toHaveTextContent("The branch there only goes if it's merged.");
    await waitFor(() => expect(del()).toBeEnabled());
    expect(screen.queryByLabelText('Delete anyway')).toBeNull();
  });

  it("warns about commits only in submodules, the thread's own and a linked project's", async () => {
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [], loose: 0, submoduleCommits: 2 });
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{
      repoPath: '/repo-b', path: '/wt/b/s2', branch: 'fix-parser', uncommitted: 0, sync: null, base: 'main', unmerged: 0, loose: 0, submoduleCommits: 1,
    }]);
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByRole('dialog')).toHaveTextContent("Its conversation goes too, and can't be brought back.");
    expect(await screen.findByTestId('destroy-submodule')).toHaveTextContent("2 commits or stashes in its submodules, or in other repositories inside it, aren't pushed, so deleting the thread can lose them even if you keep fix-parser.");
    expect(await screen.findByTestId('destroy-linked-submodule')).toHaveTextContent("1 commit or stash in the submodules of its worktree of repo-b, or in other repositories inside it, isn't pushed, so deleting the thread can lose it.");
  });

  it("warns about commits on no branch in a linked project's worktree, and asks when they can't be counted", async () => {
    const linked = { repoPath: '/repo-b', path: '/wt/b/s2', branch: null, uncommitted: 0, sync: null, base: 'main', unmerged: 0 };
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped', linkedRepos: ['/repo-b'] }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{ ...linked, loose: 1 }]);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-linked-loose')).toHaveTextContent("1 commit in its worktree of repo-b isn't on any branch, so deleting the thread can lose it.");
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    mockGroveBench.getLinkedStatus.mockResolvedValueOnce([{ ...linked, loose: null }]);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    expect(await screen.findByTestId('destroy-linked-failed')).toBeInTheDocument();
  });

  it('warns about commits the base branch lacks once the branch is to be deleted too', async () => {
    mockGroveBench.getBranchCommits.mockResolvedValueOnce({ commits: [{ subject: 'Fix parser', body: '' }] });
    await openDeleteDialog();
    await waitFor(() => expect(mockGroveBench.getBranchCommits).toHaveBeenCalledWith('s2', 'main', { timeout: 15_000 }));
    expect(screen.queryByText(/isn't on main yet/)).toBeNull();

    await fireEvent.click(screen.getByRole('checkbox'));
    expect(await screen.findByText(/1 commit on fix-parser isn't on main yet/)).toBeInTheDocument();
  });

  describe('after its PR was squash merged', () => {
    const merged = { number: 12, url: 'https://github.com/o/r/pull/12', state: 'MERGED', baseRefName: 'main', headSha: 'a'.repeat(40) } as const;
    const commits = [{ subject: 'Fix parser', body: '' }, { subject: 'Test it', body: '' }];
    beforeEach(() => {
      store.prerequisites = { gh: { available: true } } as any;
      mockGroveBench.getPrs.mockResolvedValue([merged]);
    });
    afterEach(() => {
      store.prerequisites = null;
      mockGroveBench.getPrs.mockReset();
      mockGroveBench.getPrs.mockResolvedValue([]);
      mockGroveBench.getBranchCommits.mockReset();
      mockGroveBench.getBranchCommits.mockResolvedValue({ commits: [] });
    });

    it("says the branch was merged, not that its commits aren't on the base branch", async () => {
      mockGroveBench.getBranchCommits.mockImplementation(async (_id, _base, opts) => ({ commits: opts?.merged?.includes(merged.headSha) ? [] : commits }));
      await openDeleteDialog();
      await fireEvent.click(screen.getByRole('checkbox'));
      expect(await screen.findByText('Everything on fix-parser was merged into main in #12.')).toBeInTheDocument();
      expect(screen.queryByText(/on main yet/)).toBeNull();
      // Main checks the branch against it, as git can't tell it was merged.
      mockGroveBench.destroySession.mockClear();
      await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(mockGroveBench.destroySession).toHaveBeenCalledWith('s2', true, true, [merged.headSha]));
    });

    it('still warns about commits made since', async () => {
      mockGroveBench.getBranchCommits.mockImplementation(async (_id, _base, opts) => ({ commits: opts?.merged ? [commits[1]] : commits }));
      await openDeleteDialog();
      await fireEvent.click(screen.getByRole('checkbox'));
      expect(await screen.findByText(/1 commit on fix-parser isn't on main yet/)).toBeInTheDocument();
    });

    it('still warns when the PR was merged into another branch', async () => {
      mockGroveBench.getPrs.mockResolvedValue([{ ...merged, baseRefName: 'release' }]);
      mockGroveBench.getBranchCommits.mockResolvedValue({ commits });
      await openDeleteDialog();
      await fireEvent.click(screen.getByRole('checkbox'));
      expect(await screen.findByText(/2 commits on fix-parser aren't on main yet/)).toBeInTheDocument();
      expect(mockGroveBench.getBranchCommits).toHaveBeenCalledTimes(1);
    });
  });

  it('says a conversation in a folder without git leaves the files alone', async () => {
    store.sessions = [{ id: 'n1', branch: '', repoPath: '/repo-a', status: 'stopped', direct: true, noGit: true }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    await fireEvent.click(await screen.findByTitle('Delete thread'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('It worked in the project folder itself, so no files are deleted.');
  });

  it('names the thread it deletes, whatever it worked in', async () => {
    store.activeSessionId = null;
    useView('projects');
    const base = { id: 's2', branch: 'fix-parser', displayName: 'Mend the parser', repoPath: '/repo-a', status: 'stopped' };
    for (const [over, words] of [
      [{}, 'This removes Mend the parser and its copy of the project (the worktree for fix-parser).'],
      [{ direct: true }, 'This stops Mend the parser and removes it. It worked in the project folder on fix-parser, so no files are deleted.'],
      [{ direct: true, noGit: true }, 'This stops Mend the parser and removes it. It worked in the project folder itself, so no files are deleted.'],
    ] as const) {
      store.sessions = [{ ...base, ...over }] as any;
      render(Sidebar);
      await fireEvent.click(await screen.findByTitle('Delete thread'));
      expect((await screen.findByRole('dialog')).textContent?.replace(/\s+/g, ' ')).toContain(words);
      cleanup();
    }
    expect(screen.queryByText('Also delete the branch')).toBeNull();
  });

  it('names the branch the worktree is on now, and says which branches it kept', async () => {
    mockGroveBench.syncBranch.mockResolvedValueOnce({ branch: 'hotfix', sessionIds: ['s2'] });
    const kept = [{ branch: 'fix-parser', repoPath: '/repo-a', reason: 'unmerged' as const }];
    mockGroveBench.destroySession.mockResolvedValueOnce(kept);
    await openDeleteDialog();
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('(the worktree for hotfix)'));
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete the branch' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(cleanupStore.kept).toEqual(kept));
    cleanupStore.dismiss();
  });

  it('deletes after confirming', async () => {
    const { destroySession } = mockGroveBench;
    await openDeleteDialog();
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(destroySession).toHaveBeenCalledWith('s2', false, true));
  });

  it('keeps Back off a thread being deleted, though it was to reconnect when opened', async () => {
    let finish!: () => void;
    mockGroveBench.destroySession.mockReturnValueOnce(new Promise<void>((r) => { finish = r; }));
    store.activeSessionId = 's2';
    store.activeSessionId = null;
    await openDeleteDialog();
    store.deferResume('s2');
    expect(store.threadInHistory(-1)?.id).toBe('s2');
    await fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockGroveBench.destroySession).toHaveBeenCalled());
    expect(store.threadInHistory(-1)).toBeNull();
    finish();
    await waitFor(() => expect(store.sessions.some((s) => s.id === 's2')).toBe(false));
  });

  it('waits for its checks before Delete can be pressed', async () => {
    let finish!: (v: { entries: [] }) => void;
    mockGroveBench.getGitStatus.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    await openDeleteDialog();
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    finish({ entries: [] });
    expect(await screen.findByRole('button', { name: 'Delete' })).not.toBeDisabled();
  });

  it('says when it could not read the worktree, and waits for Delete anyway', async () => {
    const { destroySession } = mockGroveBench;
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [], error: 'fatal: not a git repository' });
    await openDeleteDialog();
    expect(await screen.findByText(/Couldn't check the worktree for uncommitted changes/)).toBeInTheDocument();
    const del = await screen.findByRole('button', { name: 'Delete' });
    expect(del).toBeDisabled();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Delete anyway' }));
    expect(del).not.toBeDisabled();
    await fireEvent.click(del);
    await waitFor(() => expect(destroySession).toHaveBeenCalledWith('s2', false, true));
  });

  it('treats a git status that throws as a failed check', async () => {
    mockGroveBench.getGitStatus.mockRejectedValueOnce(new Error('process host down'));
    await openDeleteDialog();
    expect(await screen.findByText(/Couldn't check the worktree/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('only holds Delete for a failed commits check when the branch goes too', async () => {
    mockGroveBench.getBranchCommits.mockResolvedValueOnce({ commits: [], error: 'No merge base with main' });
    await openDeleteDialog();
    const del = await screen.findByRole('button', { name: 'Delete' });
    expect(del).not.toBeDisabled();
    expect(screen.queryByText(/Couldn't check whether/)).toBeNull();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete the branch' }));
    expect(await screen.findByText(/Couldn't check whether fix-parser has commits/)).toBeInTheDocument();
    expect(del).toBeDisabled();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Delete anyway' }));
    expect(del).not.toBeDisabled();
  });

  it('names the base branch the project lacks, so the setting can be fixed', async () => {
    mockGroveBench.getBranchCommits.mockResolvedValueOnce({ commits: [], error: 'No branch named main', missingBase: true });
    await openDeleteDialog();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete the branch' }));
    expect(await screen.findByText(/This project has no branch named main, so fix-parser couldn't be checked/)).toBeInTheDocument();
    expect(screen.getByText(/change Base branch in Settings/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('asks main to kill each git command after 15 s', async () => {
    await openDeleteDialog();
    await screen.findByRole('button', { name: 'Delete' });
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('s2', { timeout: 15_000, loose: true });
    expect(mockGroveBench.getBranchCommits).toHaveBeenCalledWith('s2', 'main', { timeout: 15_000 });
  });

  it('stops waiting on an answer that never comes', async () => {
    mockGroveBench.getGitStatus.mockReturnValueOnce(new Promise(() => {}));
    store.sessions = [{ id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' }] as any;
    store.activeSessionId = null;
    useView('projects');
    render(Sidebar);
    const bin = await screen.findByTitle('Delete thread');
    vi.useFakeTimers();
    try {
      await fireEvent.click(bin);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(screen.getByText(/Couldn't check the worktree/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Delete anyway' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count the settings file Grove writes into every worktree', async () => {
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, generatedFiles: ['.claude/settings.local.json'] }];
    agentsStore.loaded = true;
    mockGroveBench.getGitStatus.mockResolvedValueOnce({ entries: [{ filePath: '.claude/settings.local.json', status: 'untracked', staged: false }] });
    await openDeleteDialog();
    await screen.findByRole('button', { name: 'Delete' });
    expect(screen.queryByText(/uncommitted changes that will be lost/)).toBeNull();
  });
});

describe('Sidebar projects tree', () => {
  beforeEach(() => {
    store.sessions = [
      { id: 'live', branch: 'feat-live', repoPath: '/repo-a', status: 'running', displayName: 'Live one' },
      { id: 'a1', branch: 'shared', repoPath: '/repo-a', status: 'stopped', displayName: 'First on shared' },
      { id: 'a2', branch: 'shared', repoPath: '/repo-a', status: 'stopped', displayName: 'Second on shared' },
    ] as any;
    store.activeSessionId = null;
    useView('projects');
  });

  it('lists every thread once, under its project, and they open like any other row', async () => {
    await renderSidebar();
    expect(screen.getAllByText('Live one')).toHaveLength(1);
    expect(screen.getByText('First on shared')).toBeInTheDocument();
    const row = screen.getByText('Live one').closest('button')!;
    expect(row).not.toBeDisabled();

    await fireEvent.click(row);
    expect(store.activeSessionId).toBe('live');
  });

  it('fades closed rows a step further than sleeping ones', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'zz', branch: 'feat-zz', repoPath: '/repo-a', status: 'sleeping', displayName: 'Asleep one' },
    ] as any;
    await renderSidebar();
    const closed = screen.getByText('First on shared').closest('button')!;
    const asleep = screen.getByText('Asleep one').closest('button')!;
    const live = screen.getByText('Live one').closest('button')!;
    expect(closed).toHaveClass('opacity-60');
    expect(asleep).toHaveClass('opacity-70');
    expect(live).not.toHaveClass('opacity-60');
    expect(live).not.toHaveClass('opacity-70');
  });

  it('gives a branch a heading only when threads share it, and folds it, saving the fold', async () => {
    await renderSidebar();
    expect(document.querySelector('[data-view-heading="branch"][data-heading-value="feat-live"]')).toBeNull();
    const header = within(document.querySelector('[data-view-heading="branch"][data-heading-value="shared"]') as HTMLElement)
      .getByRole('button', { name: /shared\s*2/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('First on shared')).toBeInTheDocument();

    await fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('First on shared')).toBeNull();
    expect(screen.queryByText('Second on shared')).toBeNull();
    expect(mockGroveBench.setSidebarViewFolds).toHaveBeenLastCalledWith({ projects: { '/repo-a\nshared': true } });

    await fireEvent.click(header);
    expect(screen.getByText('Second on shared')).toBeInTheDocument();
  });

  it('folds a project from its heading', async () => {
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: /^repo-a/ }));
    expect(screen.queryByText('Live one')).toBeNull();
    expect(sidebarViewsStore.isFolded('/repo-a')).toBe(true);
  });

  it('starts with the folds saved last time', async () => {
    useView('projects', { folds: { projects: { '/repo-a': true } } });
    await renderSidebar();
    expect(screen.queryByText('Live one')).toBeNull();
    expect(screen.getByRole('button', { name: /^repo-a/ })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Sidebar remove project', () => {
  const { destroySession, removeRepo } = mockGroveBench;

  beforeEach(() => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [
      { id: 'w1', branch: 'feat-one', repoPath: '/repo-a', status: 'running', displayName: 'Worktree one' },
      { id: 'w2', branch: 'feat-two', repoPath: '/repo-a', status: 'stopped', displayName: 'Worktree two' },
      { id: 'd1', branch: 'main', repoPath: '/repo-a', status: 'stopped', direct: true, displayName: 'Direct one' },
      { id: 'other', branch: 'feat-x', repoPath: '/repo-b', status: 'stopped', displayName: 'Elsewhere' },
    ] as any;
    store.activeSessionId = null;
    destroySession.mockReset().mockResolvedValue(undefined);
    removeRepo.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    mockGroveBench.getGitStatus.mockReset();
    mockGroveBench.getGitStatus.mockResolvedValue({ entries: [] });
    mockGroveBench.getBranchCommits.mockReset();
    mockGroveBench.getBranchCommits.mockResolvedValue({ commits: [] });
  });

  async function openRemoveDialog() {
    useView('projects');
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'Remove project repo-a' }));
    return screen.findByRole('dialog');
  }

  it("says when a project's folder isn't there, in the list and before removing it", async () => {
    store.sessions = store.sessions.filter((s) => s.repoPath !== '/repo-a');
    store.setMissingProject('/repo-a', true);
    try {
      const dialog = await openRemoveDialog();
      expect(screen.getByText(/^This project's folder wasn't found\. Its threads are kept/)).toBeInTheDocument();
      expect(dialog).toHaveTextContent('Those with their own copy of the project stay, and come back if you add the project again. Those that run in the project folder are deleted with their conversations, which can\'t be brought back.');
    } finally {
      store.setMissingProject('/repo-a', false);
    }
  });

  it("forgets the threads that go with a missing project's folder, and keeps those that come back with it", async () => {
    store.sessions = store.sessions.filter((s) => s.repoPath !== '/repo-a');
    store.setMissingProject('/repo-a', true);
    groupStore.groups = [
      { id: 'g1', name: 'Release', sessionIds: ['d1', 'w1', 'other'] },
      { id: 'g2', name: 'Only there', sessionIds: ['d1'] },
    ];
    groupStore.ready = true;
    pinStore.ids = ['d1', 'w1'];
    pinStore.ready = true;
    store.awayOpen = ['d1', 'w1'];
    bookmarkStore.list = [
      { id: 'b1', sessionId: 'd2', repoPath: '/repo-a' }, // kept nowhere else
      { id: 'b2', sessionId: 'w1', repoPath: '/repo-a' },
      // Its thread is gone some other way: left to its own project.
      { id: 'b3', sessionId: 'old', repoPath: '/repo-b' },
    ] as any;
    // Main still has the one with its own copy of the project.
    mockGroveBench.listThreadIds.mockResolvedValueOnce(['w1', 'other']);
    try {
      await openRemoveDialog();
      await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(pinStore.ids).toEqual(['w1']));
      expect(groupStore.groups.map((g) => [g.name, g.sessionIds])).toEqual([['Release', ['w1', 'other']]]);
      expect(store.awayOpen).toEqual(['w1']);
      expect(bookmarkStore.list.map((b) => b.id)).toEqual(['b2', 'b3']);
    } finally {
      bookmarkStore.list = [];
      store.setMissingProject('/repo-a', false);
      store.awayOpen = [];
      groupStore.groups = [];
      pinStore.ids = [];
      pinStore.ready = false;
    }
  });

  it('refuses to remove a project a thread in another project works in, before deleting anything', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'linker', branch: 'feat-y', repoPath: '/repo-b', status: 'stopped', displayName: 'Uses A too', linkedRepos: ['/repo-a'] },
    ] as any;
    const dialog = await openRemoveDialog();
    expect(await within(dialog).findByTestId('remove-repo-linked')).toHaveTextContent('A thread in another project works in this project: Uses A too. Delete it first.');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Remove' })).toBeDisabled());
    expect(destroySession).not.toHaveBeenCalled();
  });

  it("warns about commits on its threads' linked projects' branches once the branches are to be deleted too", async () => {
    store.sessions = store.sessions.map((t: { id: string }) => (t.id === 'w1' ? { ...t, linkedRepos: ['/repo-b'] } : t)) as any;
    mockGroveBench.getLinkedStatus.mockImplementation(async () => [
      { repoPath: '/repo-b', path: '/wt/b/w1', branch: 'feat-one', uncommitted: 0, sync: null, base: 'main', unmerged: 3, loose: 0, pr: null },
    ]);
    try {
      const dialog = await openRemoveDialog();
      await fireEvent.click(within(dialog).getByLabelText('Also delete their branches'));
      expect(await within(dialog).findByTestId('remove-repo-linked-unmerged')).toHaveTextContent('1 thread has commits on a branch in another project they work in');
    } finally {
      mockGroveBench.getLinkedStatus.mockReset();
      mockGroveBench.getLinkedStatus.mockResolvedValue([]);
    }
  });

  it('is offered while the project still has conversations, and says they go too', async () => {
    const dialog = await openRemoveDialog();
    expect(dialog).toHaveTextContent('This also deletes its 3 threads and their copies of the project (worktrees). Their conversations go too, and can\'t be brought back.');
    expect(dialog).toHaveTextContent("The project folder itself isn't touched.");
  });

  it('warns about uncommitted changes, checking only worktree conversations', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({
      entries: id === 'w2' ? [{ filePath: 'a.ts', status: 'modified', staged: false }] : [],
    })));
    await openRemoveDialog();
    expect(await screen.findByText('1 thread has uncommitted changes that will be lost.')).toBeInTheDocument();
    const checked = mockGroveBench.getGitStatus.mock.calls.map(([id]) => id);
    expect(checked).not.toContain('d1');
    expect(checked).not.toContain('other');
  });

  it('warns about commits on no branch, with the branches kept', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({ entries: [], loose: id === 'w2' ? 1 : 0 })));
    await openRemoveDialog();
    expect(await screen.findByTestId('remove-repo-loose')).toHaveTextContent('1 thread has work on no branch, or not pushed from a repository inside it, which can be lost even if you keep their branches.');
    expect(screen.queryByText(/uncommitted changes that will be lost/)).toBeNull();
  });

  it("names copied files that aren't the project's any more, its threads' and a linked project's, and the other ignored files", async () => {
    store.sessions = store.sessions.map((t: { id: string }) => (t.id === 'w1' ? { ...t, linkedRepos: ['/repo-b'] } : t)) as any;
    mockGroveBench.getLinkedStatus.mockResolvedValue([{ repoPath: '/repo-b', path: '/wt/b/w1', branch: 'feat-one', uncommitted: 0, sync: null, base: 'main', unmerged: 0, loose: 0, submoduleCommits: 0, ignored: ['.env.local'], changedCopies: ['.env.local'] }]);
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => ({ entries: [], ...(id === 'w2' ? { ignored: ['.env', 'dist/'], changedCopies: ['.env'] } : { ignored: ['dist/'] }) })));
    try {
      await openRemoveDialog();
      expect(await screen.findByTestId('remove-repo-copies')).toHaveTextContent("2 threads have files copied from the project that aren't the same as the project's: .env.local and .env. They go too, and no branch has them.");
      expect(screen.getByTestId('remove-repo-ignored')).toHaveTextContent('Files git ignores go too: dist/.');
    } finally {
      mockGroveBench.getLinkedStatus.mockReset();
      mockGroveBench.getLinkedStatus.mockResolvedValue([]);
    }
  });

  it('warns about unmerged commits once the branches are to be deleted too', async () => {
    mockGroveBench.getBranchCommits.mockImplementation((async (id: string) => ({ commits: id === 'w1' ? [{ subject: 'x', body: '' }] : [] })));
    await openRemoveDialog();
    await screen.findByRole('button', { name: 'Remove' });
    expect(screen.queryByText(/aren't on main yet/)).toBeNull();

    await fireEvent.click(screen.getByRole('checkbox'));
    expect(await screen.findByText(/1 branch has commits that aren't on main yet/)).toBeInTheDocument();
  });

  it('hands on the merged pull request a branch is in, so a squash merged one goes', async () => {
    const headSha = 'a'.repeat(40);
    store.prerequisites = { gh: { available: true } } as any;
    mockGroveBench.getPrs.mockResolvedValue([{ number: 12, url: 'u', state: 'MERGED', baseRefName: 'main', headSha }] as never);
    mockGroveBench.getBranchCommits.mockImplementation(async (id, _base, opts) => ({ commits: id === 'w1' && !opts?.merged ? [{ subject: 'x', body: '' }] : [] }));
    try {
      await openRemoveDialog();
      await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete their branches' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(removeRepo).toHaveBeenCalled());
      expect(destroySession.mock.calls).toEqual([['w1', true, true, [headSha]], ['w2', true, true], ['d1', true, true]]);
    } finally {
      store.prerequisites = null;
      mockGroveBench.getPrs.mockReset();
      mockGroveBench.getPrs.mockResolvedValue([]);
    }
  });

  it('waits for its checks before Remove can be pressed', async () => {
    let finish!: (v: { entries: [] }) => void;
    mockGroveBench.getGitStatus.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    await openRemoveDialog();
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    finish({ entries: [] });
    expect(await screen.findByRole('button', { name: 'Remove' })).not.toBeDisabled();
  });

  it('counts the threads it could not check, and waits for Remove anyway', async () => {
    mockGroveBench.getGitStatus.mockImplementation((async (id: string) => (
      id === 'w2' ? { entries: [], error: 'fatal: not a git repository' } : { entries: [] }
    )));
    await openRemoveDialog();
    expect(await screen.findByText("Couldn't check 1 thread for uncommitted changes. Any it has will be lost.")).toBeInTheDocument();
    const remove = await screen.findByRole('button', { name: 'Remove' });
    expect(remove).toBeDisabled();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Remove anyway' }));
    expect(remove).not.toBeDisabled();
    await fireEvent.click(remove);
    await waitFor(() => expect(removeRepo).toHaveBeenCalledWith('/repo-a'));
  });

  it("counts a thread whose linked worktree's drive is away as one it could not check", async () => {
    store.sessions = store.sessions.map((t: { id: string }) => (t.id === 'w1' ? { ...t, linkedRepos: ['/repo-b'] } : t)) as any;
    mockGroveBench.getLinkedStatus.mockResolvedValue([{ repoPath: '/repo-b', path: '/wt/b/w1', missing: true, away: true, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null }]);
    try {
      await openRemoveDialog();
      expect(await screen.findByText("Couldn't check 1 thread for uncommitted changes. Any it has will be lost.")).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Remove' })).toBeDisabled();
    } finally {
      mockGroveBench.getLinkedStatus.mockReset();
      mockGroveBench.getLinkedStatus.mockResolvedValue([]);
    }
  });

  it('keeps a new thread with a message when its project goes, and drops an empty one', async () => {
    store.sessions = store.sessions.filter((s) => s.repoPath !== '/repo-a');
    try {
      draftStore.open('/repo-a');
      draftStore.setText('Fix the login bug');
      await openRemoveDialog();
      await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(store.repos).toEqual(['/repo-b']));
      expect(draftStore.draft?.text).toBe('Fix the login bug');

      cleanup();
      store.repos = ['/repo-a', '/repo-b'];
      draftStore.setText('');
      await openRemoveDialog();
      await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(store.repos).toEqual(['/repo-b']));
      expect(draftStore.draft).toBeNull();
    } finally {
      draftStore.discard();
    }
  });

  it('only holds Remove for a failed commits check when the branches go too', async () => {
    mockGroveBench.getBranchCommits.mockImplementation((async (id: string) => (
      id === 'w1' ? { commits: [], error: 'fatal: bad object' } : { commits: [] }
    )));
    await openRemoveDialog();
    const remove = await screen.findByRole('button', { name: 'Remove' });
    expect(remove).not.toBeDisabled();
    expect(screen.queryByText(/Couldn't check/)).toBeNull();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete their branches' }));
    expect(await screen.findByText(/Couldn't check 1 branch for commits that aren't on main yet/)).toBeInTheDocument();
    expect(remove).toBeDisabled();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Remove anyway' }));
    expect(remove).not.toBeDisabled();
  });

  it('names the base branch the project lacks', async () => {
    mockGroveBench.getBranchCommits.mockResolvedValue({ commits: [], error: 'No branch named main', missingBase: true });
    await openRemoveDialog();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Also delete their branches' }));
    expect(await screen.findByText(/This project has no branch named main, so its threads' branches couldn't be checked/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
  });

  it('finishes its checks whatever an answer looks like', async () => {
    // As in demo mode, where unknown calls resolve to undefined.
    mockGroveBench.getGitStatus.mockResolvedValue(undefined as never);
    mockGroveBench.getBranchCommits.mockResolvedValue(undefined as never);
    await openRemoveDialog();
    expect(await screen.findByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(screen.getByText("Couldn't check 2 threads for uncommitted changes. Any they have will be lost.")).toBeInTheDocument();
  });

  it('asks main to kill each git command after 15 s', async () => {
    await openRemoveDialog();
    await screen.findByRole('button', { name: 'Remove' });
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('w1', { timeout: 15_000, loose: true });
    expect(mockGroveBench.getBranchCommits).toHaveBeenCalledWith('w1', 'main', { timeout: 15_000 });
  });

  it('stops waiting on an answer that never comes', async () => {
    mockGroveBench.getGitStatus.mockImplementation(((id: string) => (id === 'w1' ? new Promise(() => {}) : Promise.resolve({ entries: [] }))) as never);
    useView('projects');
    await renderSidebar();
    const button = screen.getByRole('button', { name: 'Remove project repo-a' });
    vi.useFakeTimers();
    try {
      await fireEvent.click(button);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(screen.getByText(/Couldn't check 1 thread for uncommitted changes/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Remove anyway' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says which conversations are running and will be stopped', async () => {
    messageStore.setIsRunning('w1', true);
    const dialog = await openRemoveDialog();
    expect(dialog).toHaveTextContent('1 thread is running and will be stopped, 1 in the middle of a turn.');
  });

  it('runs at most 3 git checks at once', async () => {
    store.sessions = Array.from({ length: 8 }, (_, i) => ({ id: `w${i}`, branch: `b${i}`, repoPath: '/repo-a', status: 'stopped' })) as any;
    let inFlight = 0;
    let most = 0;
    mockGroveBench.getGitStatus.mockImplementation(async () => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { entries: [] };
    });
    await openRemoveDialog();
    await screen.findByRole('button', { name: 'Remove' });
    expect(mockGroveBench.getGitStatus).toHaveBeenCalledTimes(8);
    expect(most).toBe(3);
  });

  it('checks again, rather than delete it unchecked, when a conversation starts while the dialog is open', async () => {
    await openRemoveDialog();
    await fireEvent.click(screen.getByRole('checkbox'));
    await screen.findByRole('button', { name: 'Remove' });
    store.sessions = [...store.sessions, { id: 'late', branch: 'feat-late', repoPath: '/repo-a', status: 'running' }] as any;

    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    expect(destroySession).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('New threads started in this project, so it checked again.');
    expect(dialog).toHaveTextContent('This also deletes its 4 threads');
    expect(screen.getByRole('checkbox')).toBeChecked();
    await waitFor(() => expect(mockGroveBench.getGitStatus).toHaveBeenCalledWith('late', { timeout: 15_000, loose: true }));
  });

  it("deletes each of the project's conversations, then the project", async () => {
    await openRemoveDialog();
    await fireEvent.click(screen.getByRole('checkbox'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(removeRepo).toHaveBeenCalledWith('/repo-a'));
    expect(destroySession.mock.calls).toEqual([['w1', true, true], ['w2', true, true], ['d1', true, true]]);
    expect(store.repos).toEqual(['/repo-b']);
    expect(store.sessions.map((s) => s.id)).toEqual(['other']);
  });

  it('keeps the project when a conversation fails to delete', async () => {
    destroySession.mockImplementation(async (id: string) => { if (id === 'w2') throw new Error('locked'); });
    await openRemoveDialog();
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(destroySession.mock.calls.map(([id]) => id)).toEqual(['w1', 'w2']);
    expect(removeRepo).not.toHaveBeenCalled();
    expect(store.repos).toContain('/repo-a');
    expect(store.error).toBe('locked');
    store.error = null;
  });
});

describe('Sidebar rows for folder projects without git', () => {
  it('names a conversation with no branch and no name yet "New conversation"', async () => {
    store.sessions = [
      { id: 'n1', branch: '', repoPath: '/repo-a', status: 'running', direct: true, noGit: true, displayName: null },
    ] as any;
    render(Sidebar);
    // The draft row above it says "New thread" too.
    const icon = await screen.findByRole('img', { name: 'In the project folder (no git)' });
    expect(within(icon.closest('button')!).getByText('New thread')).toBeInTheDocument();
  });
});

describe('Sidebar rail', () => {
  afterEach(() => {
    panelStore.collapsed = {};
  });

  it('folds to a rail of open conversations that still switches between them', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Fix login' },
    ] as any;
    const { container } = render(Sidebar);
    const aside = container.querySelector('aside')!;
    expect(container.querySelector('[data-rail-session]')).toBeNull();

    await fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    expect(mockGroveBench.setCollapsedPanels).toHaveBeenCalledWith({ sidebar: true });
    expect(aside.style.width).toBe('48px');
    const s2 = container.querySelector('[data-rail-session="s2"]') as HTMLButtonElement;
    expect(s2.getAttribute('aria-label')).toBe('repo-a / Fix login');
    expect(s2.querySelector('[data-rail-shells]')).toBeNull();

    await fireEvent.click(s2);
    expect(store.activeSessionId).toBe('s2');
    expect(s2).toHaveAttribute('aria-current', 'true');
    expect(s2.className).toMatch(/(^|\s)bg-sidebar-accent(\s|$)/);
    await fireEvent.click(s2);
    expect(store.activeSessionId).toBeNull();
    expect(s2).not.toHaveAttribute('aria-current');
    expect(s2.className).not.toMatch(/(^|\s)bg-sidebar-accent(\s|$)/);
    await fireEvent.click(s2);
    expect(store.activeSessionId).toBe('s2');

    // The full sidebar stays mounted but hidden, so use the rail's own button.
    await fireEvent.click(within(container.querySelector('[data-rail]') as HTMLElement).getByLabelText('Expand sidebar'));
    expect(container.querySelector('[data-rail-session]')).toBeNull();
    expect(aside.style.width).toBe('300px');
  });

  it("marks a thread whose agent left shells running, and says what they run", async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'running', displayName: 'Fix login' },
    ] as any;
    backgroundTaskStore.reconcile('s2', { type: 'background_tasks_changed', tasks: [{ taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' }] });
    const { container } = render(Sidebar);
    await fireEvent.click(screen.getByLabelText('Collapse sidebar'));

    const s1 = container.querySelector('[data-rail-session="s1"]') as HTMLButtonElement;
    const s2 = container.querySelector('[data-rail-session="s2"]') as HTMLButtonElement;
    expect(s1.querySelector('[data-rail-shells]')).toBeNull();
    expect(s2.querySelector('[data-rail-shells]')).toHaveClass('text-status-working');
    expect(s2.getAttribute('aria-label')).toBe('repo-a / Fix login, 1 shell running');
    expect(s2.getAttribute('title')).toContain('1 shell running\nnpm run dev');

    backgroundTaskStore.reconcile('s2', { type: 'background_tasks_changed', tasks: [] });
    await tick();
    expect(s2.querySelector('[data-rail-shells]')).toBeNull();
    expect(s2.getAttribute('aria-label')).toBe('repo-a / Fix login');
  });

  it('starts a new conversation from the top of the rail, then marks it as the draft', async () => {
    const { container } = render(Sidebar);
    await fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    const draft = container.querySelector('[data-rail-draft]') as HTMLButtonElement;
    expect(draft).toHaveAttribute('aria-label', 'New thread');
    // First in the list, before the open conversations.
    expect(draft.compareDocumentPosition(container.querySelector('[data-rail-session="s1"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await fireEvent.click(draft);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo-a' });
    expect(draft).toHaveAttribute('aria-label', 'New thread, not started yet');
    draftStore.discard();
  });

  it('fades a sleeping conversation on the rail too', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
      { id: 's2', branch: 'feat-y', repoPath: '/repo-a', status: 'sleeping', displayName: 'Fix login' },
    ] as any;
    const { container } = render(Sidebar);
    await fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    expect(container.querySelector('[data-rail-session="s1"]')).not.toHaveClass('opacity-70');
    expect(container.querySelector('[data-rail-session="s2"]')).toHaveClass('opacity-70');
  });
});

describe('Sidebar views', () => {
  beforeEach(() => {
    store.repos = ['/api', '/web'];
    store.sessions = [
      { id: 'api1', branch: 'feat/billing', repoPath: '/api', status: 'running', displayName: 'Billing endpoint' },
      { id: 'web1', branch: 'feat/page', repoPath: '/web', status: 'stopped', displayName: 'Old page' },
    ] as any;
    store.activeSessionId = null;
    groupStore.groups = [];
    groupStore.ready = true;
  });

  const picker = () => screen.getByRole('button', { name: /^View: / });
  const openMenu = () => fireEvent.click(picker());
  /** The view menu's row for a view. */
  const option = (id: string) => document.querySelector(`[data-view-option="${id}"]`) as HTMLElement;

  it('starts in Open, which leaves closed threads out', async () => {
    await renderSidebar();
    expect(picker()).toHaveAccessibleName('View: Open, 1 threads. Choose a view');
    expect(screen.getByText('Billing endpoint')).toBeInTheDocument();
    expect(screen.queryByText('Old page')).toBeNull();
  });

  it('switches view from the menu, which counts each view, and saves the choice', async () => {
    await renderSidebar();
    await openMenu();
    expect(option('open')).toHaveTextContent('Open 1');
    expect(option('projects')).toHaveTextContent('Projects 2');

    await fireEvent.click(option('projects'));
    expect(screen.getByText('Old page')).toBeInTheDocument();
    expect(document.querySelector('[data-view-heading="project"][data-heading-value="/web"]')).toBeInTheDocument();
    expect(mockGroveBench.setSidebarViews).toHaveBeenLastCalledWith(expect.objectContaining({ activeId: 'projects' }));
  });

  it('marks the view Changed after a change, and Save keeps it', async () => {
    await renderSidebar();
    sidebarViewsStore.edit((v) => { v.groupBy = 'project'; });
    await tick();
    const changed = document.querySelector('[data-view-changed]') as HTMLElement;
    expect(changed).toHaveTextContent('Changed');
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();

    await fireEvent.click(within(changed).getByRole('button', { name: 'Save' }));
    expect(document.querySelector('[data-view-changed]')).toBeNull();
    const saved = mockGroveBench.setSidebarViews.mock.lastCall![0];
    expect(saved.views.find((v: SidebarView) => v.id === 'open').groupBy).toBe('project');
  });

  it('puts the view back as saved on Revert', async () => {
    await renderSidebar();
    sidebarViewsStore.edit((v) => { v.filters = []; });
    await tick();
    expect(screen.getByText('Old page')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    expect(screen.queryByText('Old page')).toBeNull();
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();
  });

  it('saves the changes as a new view under the name given, leaving the old one as it was', async () => {
    await renderSidebar();
    sidebarViewsStore.edit((v) => { v.filters = []; });
    await tick();
    await fireEvent.click(screen.getByRole('button', { name: 'Save as new' }));
    const name = screen.getByRole('textbox', { name: 'New view name' });
    expect(name).toHaveValue('Open copy');
    await fireEvent.input(name, { target: { value: 'Everything' } });
    await fireEvent.keyDown(name, { key: 'Enter' });

    expect(picker()).toHaveAccessibleName('View: Everything, 2 threads. Choose a view');
    expect(sidebarViewsStore.views.find((v) => v.id === 'open')?.filters).toHaveLength(1);
  });

  it('shows a chip for each filter, and its × takes the filter off', async () => {
    await renderSidebar();
    // Open's own filter isn't listed: its name says it.
    expect(screen.queryByRole('list', { name: 'Filters' })).toBeNull();
    sidebarViewsStore.edit((v) => { v.filters.push({ field: 'agent', op: 'not', values: ['gemini'] }); });
    await tick();
    const chips = screen.getByRole('list', { name: 'Filters' });
    expect(chips).toHaveTextContent('Status is not Closed');

    await fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Status is not Closed' }));
    expect(screen.getByRole('list', { name: 'Filters' })).not.toHaveTextContent('Status');
    expect(screen.getByText('Old page')).toBeInTheDocument();
    expect(document.querySelector('[data-view-changed]')).toBeInTheDocument();
  });

  it('marks a filter value that is no longer there as removed', async () => {
    const [open] = starterViews();
    useView('open', { views: [{ ...open, filters: [{ field: 'project', op: 'is', values: ['/gone'] }] }] });
    await renderSidebar();
    expect(screen.getByRole('list', { name: 'Filters' })).toHaveTextContent('Project is /gone (removed)');
  });

  it('counts the status chips over the view\'s threads', async () => {
    store.sessions = [
      ...store.sessions,
      { id: 'web2', branch: 'feat/x', repoPath: '/web', status: 'running', displayName: 'Other working' },
    ] as any;
    messageStore.setIsRunning('api1', true);
    messageStore.setIsRunning('web2', true);
    const [open] = flatViews();
    useView('open', { views: [{ ...open, filters: [{ field: 'project', op: 'is', values: ['/api'] }] }] });
    await renderSidebar();
    expect(screen.getByRole('group', { name: 'Filter threads' })).toHaveTextContent('Working 1');
    expect(screen.queryByText('Other working')).toBeNull();
  });

  it('lists every flagged thread under To do, whatever the view\'s filters, under its headings', async () => {
    todoStore.ids = ['web1'];
    todoStore.ready = true;
    const [open] = starterViews();
    useView('open', { views: [{ ...open, groupBy: 'project' }] });
    try {
      await renderSidebar();
      expect(screen.queryByText('Old page')).toBeNull();

      await fireEvent.click(screen.getByTitle('To do: 1'));
      expect(screen.getByText('Old page')).toBeInTheDocument();
      expect(document.querySelector('[data-view-heading="project"][data-heading-value="/web"]')).toBeInTheDocument();
      expect(screen.queryByText('Billing endpoint')).toBeNull();
      // The view itself is as it was.
      expect(sidebarViewsStore.isChanged('open')).toBe(false);
    } finally {
      todoStore.ids = [];
      todoStore.ready = false;
    }
  });

  it('leaves out what the view\'s rows are set not to show', async () => {
    await renderSidebar();
    const inList = (text: string) => within(document.querySelector<HTMLElement>('[data-view-list]')!).queryAllByText(text);
    expect(inList('api')).not.toHaveLength(0);
    sidebarViewsStore.edit((v) => { v.rows.project = false; });
    await tick();
    expect(inList('api')).toHaveLength(0);
  });

  it('asks before deleting a view, and keeps the last one', async () => {
    useView('open', { views: starterViews().slice(0, 2) });
    await renderSidebar();
    await openMenu();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    expect(screen.getByText('Delete the view "Open"? Threads stay as they are.')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    expect(sidebarViewsStore.views.map((v) => v.id)).toEqual(['projects']);

    await openMenu();
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
  });

  it('works from the keyboard: focus starts on the view in use, arrows move, and focus comes back after picking', async () => {
    await renderSidebar();
    picker().focus();
    await openMenu();
    expect(document.activeElement).toBe(option('open'));

    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(option('projects'));
    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toHaveTextContent('New group');
    await fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(option('open'));

    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    await fireEvent.click(document.activeElement!);
    expect(sidebarViewsStore.activeId).toBe('projects');
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  });

  it('puts focus on Cancel when asking before deleting a view', async () => {
    await renderSidebar();
    await openMenu();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    expect(document.activeElement).toHaveTextContent('Cancel');
    await fireEvent.click(document.activeElement!);
    await waitFor(() => expect(document.activeElement).toBe(option('open')));
  });

  it('moves focus to the view\'s name when the last filter chip is taken off', async () => {
    const [open] = starterViews();
    useView('open', { views: [{ ...open, filters: [{ field: 'agent', op: 'not', values: ['gemini'] }] }] });
    await renderSidebar();
    const remove = screen.getByRole('button', { name: /^Remove filter: Agent is not/ });
    remove.focus();
    await fireEvent.click(remove);
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  });

  it('doesn\'t save the order of the starter views while they stand in for ones that can\'t be read', async () => {
    const views = starterViews();
    views[0] = { ...views[0], order: 'name', dir: 'asc' };
    sidebarViewsStore.views = views;
    const load = vi.spyOn(sidebarViewsStore, 'load').mockImplementation(async () => {
      sidebarViewsStore.readFailed = true;
      sidebarViewsStore.ready = true;
    });
    try {
      await renderSidebar();
      await waitFor(() => expect(store.sessionSort).toEqual({ key: 'name', dir: 'asc' }));
      expect(mockGroveBench.setSessionSort).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      sidebarViewsStore.readFailed = false;
    }
  });

  it('lists open threads on the rail in the view\'s order, where it has one, and saves it', async () => {
    const views = starterViews();
    views[0] = { ...views[0], order: 'name', dir: 'asc' };
    views[1] = { ...views[1], order: 'created', dir: 'desc' };
    views[2] = { ...views[2], order: 'lastActive', dir: 'desc' };
    store.sessionSort = { key: 'age', dir: 'asc' };
    useView('open', { views });
    await renderSidebar();
    expect(store.sessionSort).toEqual({ key: 'name', dir: 'asc' });
    expect(mockGroveBench.setSessionSort).toHaveBeenLastCalledWith({ key: 'name', dir: 'asc' });

    // Created has no rail order: it stays as it was.
    sidebarViewsStore.select('projects');
    await tick();
    expect(store.sessionSort).toEqual({ key: 'name', dir: 'asc' });

    sidebarViewsStore.select('groups');
    await tick();
    expect(store.sessionSort).toEqual({ key: 'age', dir: 'desc' });
    expect(mockGroveBench.setSessionSort).toHaveBeenCalledTimes(2);
  });

  it('makes a new view under the name given, and uses it', async () => {
    await renderSidebar();
    await openMenu();
    await fireEvent.click(screen.getByRole('button', { name: 'New view' }));
    const name = screen.getByRole('textbox', { name: 'View name' });
    await fireEvent.input(name, { target: { value: 'Mine' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(picker()).toHaveAccessibleName(/^View: Mine,/);
    expect(mockGroveBench.setSidebarViews).toHaveBeenLastCalledWith(expect.objectContaining({ activeId: sidebarViewsStore.activeId }));
  });

  it('changes the grouping from Display', async () => {
    await renderSidebar();
    await openMenu();
    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const groupBy = await screen.findByRole('combobox', { name: 'Group by' });
    await fireEvent.change(groupBy, { target: { value: 'project' } });
    expect(document.querySelector('[data-view-heading="project"][data-heading-value="/api"]')).toBeInTheDocument();
    expect(sidebarViewsStore.isChanged('open')).toBe(true);
  });

  it('adds a filter rule from Filter, which hides nothing until a value is picked', async () => {
    await renderSidebar();
    await openMenu();
    await fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    const add = await screen.findByRole('button', { name: 'Add filter' });
    expect(screen.queryByRole('dialog', { name: 'Views' })).toBeNull();
    await fireEvent.click(add);
    expect(sidebarViewsStore.active.filters).toHaveLength(2);
    expect(screen.getByText('Billing endpoint')).toBeInTheDocument();

    const values = screen.getAllByRole('group', { name: 'Project values' })[0];
    await fireEvent.click(within(values).getByRole('button', { name: 'web' }));
    expect(screen.queryByText('Billing endpoint')).toBeNull();
  });
});

describe('Sidebar as an inbox', () => {
  beforeEach(() => {
    useView(DEFAULT_VIEW_ID, { views: starterViews() });
    store.repos = ['/api', '/web'];
    store.sessions = [
      { id: 'a1', branch: 'a1', repoPath: '/api', status: 'running', displayName: 'Quiet one', lastActiveAt: 5 },
      { id: 'a2', branch: 'a2', repoPath: '/api', status: 'running', displayName: 'Asks', lastActiveAt: 1 },
      { id: 'w1', branch: 'w1', repoPath: '/web', status: 'running', displayName: 'Web page', linkedRepos: [], lastActiveAt: 9 },
      { id: 'w2', branch: 'w2', repoPath: '/web', status: 'stopped', displayName: 'Finished', lastActiveAt: Date.now() },
    ] as any;
    store.activeSessionId = null;
    messageStore.messagesBySession = { a2: [{ kind: 'question', id: 'q', requestId: 'r', toolUseId: 't', questions: [{ question: 'Keep the **old** route?', header: 'Route', options: [], multiSelect: false }], resolved: false }] } as any;
  });
  afterEach(() => {
    pickedProjectStore.pick(null);
    draftStore.discard();
  });

  const headings = () => [...document.querySelectorAll('[data-view-heading="status"]')].map((h) => h.textContent?.replace(/\s+/g, ' ').trim());
  const rows = () => [...document.querySelectorAll('[data-view-list] [title^="Close thread"], [data-view-list] [title="Delete thread"]')].map((b) => b.getAttribute('aria-label')?.replace(/^(Close|Delete) thread /, ''));
  const tile = (name: string | RegExp) => within(screen.getByRole('group', { name: 'Projects' })).getByRole('button', { name });

  it('lists what needs you first, with what it asks on the row, and no chips that say the same', async () => {
    await renderSidebar();
    expect(headings()).toEqual(['Needs you 1', 'Idle 2']);
    expect(rows()).toEqual(['Asks', 'Web page', 'Quiet one']);
    expect(document.querySelector('[data-row-ask]')).toHaveTextContent('Keep the old route?');
    expect(screen.queryByRole('group', { name: 'Filter threads' })).toBeNull();
  });

  it('keeps the list and a new thread to the project picked, and counts what needs you on its tile', async () => {
    await renderSidebar();
    expect(tile('api, 1 needs you')).toHaveAttribute('aria-pressed', 'false');
    await fireEvent.click(tile('web'));
    expect(rows()).toEqual(['Web page']);
    await fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(draftStore.draft?.repoPath).toBe('/web');

    await fireEvent.click(tile('web'));
    expect(tile('All')).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toHaveLength(3);
  });

  it('lists a thread that works in the project picked through a link', async () => {
    store.sessions = store.sessions.map((s) => (s.id === 'w1' ? { ...s, linkedRepos: ['/api'] } : s));
    await renderSidebar();
    await fireEvent.click(tile(/^api/));
    expect(rows()).toEqual(['Asks', 'Web page', 'Quiet one']);
  });

  it('goes back to every project when a thread from another one opens', async () => {
    await renderSidebar();
    await fireEvent.click(tile('web'));
    store.activeSessionId = 'w1';
    await tick();
    expect(pickedProjectStore.path).toBe('/web');
    store.activeSessionId = 'a1';
    await waitFor(() => expect(pickedProjectStore.path).toBeNull());
  });

  it('has no tiles with one project', async () => {
    store.repos = ['/api'];
    await renderSidebar();
    expect(screen.queryByRole('group', { name: 'Projects' })).toBeNull();
  });

  it('starts, schedules in and removes a project from its tile', async () => {
    await renderSidebar();
    await fireEvent.contextMenu(tile('web'));
    const menu = await screen.findByRole('menu', { name: 'Project actions' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent?.trim())).toEqual(['New thread', 'Scheduled skills', 'Project settings', 'Remove project']);
    await fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove project' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('web');
  });

  it('lists the closed threads from the foot, and goes back', async () => {
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: '1 closed' }));
    expect(rows()).toEqual(['Finished']);
    expect(document.querySelector('[data-view-heading="lastActive"]')).toHaveTextContent('Today');
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(rows()).toHaveLength(3);
  });

  it('leaves the thread you have open out of the closed ones', async () => {
    store.activeSessionId = store.sessions.find((x) => store.isOpenTab(x))!.id;
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: '1 closed' }));
    expect(rows()).toEqual(['Finished']);
    // Opening one goes back to the view, which lists the thread you have open.
    store.activeSessionId = 'w2';
    await vi.waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows()).toContain('Finished');
  });

  it('opens Follow-ups, Memory and Bookmarks', async () => {
    await renderSidebar();
    await fireEvent.click(screen.getByRole('button', { name: 'Follow-ups' }));
    expect(followUpsStore.drawerOpen).toBe(true);
    followUpsStore.toggleDrawer();
    await fireEvent.click(screen.getByRole('button', { name: 'Memory' }));
    expect(memoryStore.panelOpen).toBe(true);
    memoryStore.panelOpen = false;
    await fireEvent.click(screen.getByRole('button', { name: /^View:/ }));
    await fireEvent.click(screen.getByRole('button', { name: /^Bookmarks/ }));
    expect(bookmarkStore.drawerOpen).toBe(true);
    bookmarkStore.toggleDrawer();
  });
});

describe('Sidebar board switch (alpha)', () => {
  afterEach(() => {
    settingsStore.current = { ...settingsStore.current, boardView: false };
    boardStore.close();
    panelStore.collapsed = {};
  });

  it('is hidden while the Board setting is off', () => {
    render(Sidebar);
    expect(screen.queryByRole('button', { name: 'Board' })).toBeNull();
  });

  it('shows the board in place of the open thread, with the sidebar down to its rail, and goes back to both', async () => {
    settingsStore.current = { ...settingsStore.current, boardView: true };
    render(Sidebar);
    await fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    expect(boardStore.open).toBe(true);
    expect(store.activeSessionId).toBeNull();
    expect(document.querySelector('[data-rail]')).toBeInTheDocument();
    // The board folded it, not you: nothing to expand until it closes.
    expect(screen.queryByRole('button', { name: 'Expand sidebar' })).toBeNull();
    expect(panelStore.isCollapsed('sidebar')).toBe(false);

    await fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    expect(boardStore.open).toBe(false);
    expect(store.activeSessionId).toBe('s1');
    expect(document.querySelector('[data-rail]')).toBeNull();
  });

  it("doesn't show a new thread being written as selected while the board shows", async () => {
    settingsStore.current = { ...settingsStore.current, boardView: true };
    render(Sidebar);
    draftStore.open('/repo-a');
    await tick();
    const row = () => document.querySelector('[data-draft-row]') as HTMLElement;
    expect(row()).toHaveClass('bg-sidebar-accent');
    boardStore.show();
    await tick();
    expect(row()).not.toHaveClass('bg-sidebar-accent');
    boardStore.showList();
    draftStore.discard();
  });

  it('opens the board from the rail when the sidebar is folded', async () => {
    settingsStore.current = { ...settingsStore.current, boardView: true };
    const { container } = render(Sidebar);
    await fireEvent.click(screen.getByLabelText('Collapse sidebar'));
    const board = container.querySelector('[data-rail-board]') as HTMLButtonElement;
    expect(board).toHaveAttribute('aria-pressed', 'false');
    await fireEvent.click(board);
    expect(boardStore.open).toBe(true);
    expect(board).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Sidebar from the keyboard', () => {
  beforeEach(() => {
    useView(DEFAULT_VIEW_ID, { views: starterViews() });
    store.sessions = [
      { id: 'a', branch: 'a', repoPath: '/repo-a', status: 'running', displayName: 'Alpha', lastActiveAt: 9 },
      { id: 'b', branch: 'b', repoPath: '/repo-a', status: 'running', displayName: 'Beta', lastActiveAt: 5 },
      { id: 'c', branch: 'c', repoPath: '/repo-a', status: 'running', displayName: 'Gamma', lastActiveAt: 1 },
    ] as any;
    store.activeSessionId = 'b';
    store.messageBoxFocus = null;
  });
  afterEach(() => {
    store.messageBoxFocus = null;
    store.needsAttention = {};
    panelStore.collapsed = {};
  });

  const row = (name: string) => screen.getByText(name).closest('button')!;
  const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
  const stops = () => [...document.querySelectorAll<HTMLElement>('[data-view-list] button')].filter((b) => b.tabIndex >= 0);
  /** Onto a row as the arrow keys get there, not as a click does. */
  const goTo = async (name: string) => {
    row(name).focus();
    await press('Shift');
  };

  it('is one Tab stop, on the open thread, with the arrow keys through headings and rows', async () => {
    await renderSidebar();
    expect(stops()).toEqual([row('Beta')]);
    expect(row('Beta')).toHaveAttribute('data-region-focus');

    row('Beta').focus();
    await press('ArrowDown');
    expect(row('Gamma')).toHaveFocus();
    expect(stops()).toEqual([row('Gamma')]);
    await press('Home');
    expect(document.activeElement).toBe(document.querySelector('[data-view-heading="status"] button'));
    await press('End');
    expect(row('Gamma')).toHaveFocus();
  });

  it("Tab goes on from a heading to its own buttons, which the other headings leave out", async () => {
    useView('projects');
    store.repos = ['/repo-a', '/repo-b'];
    await renderSidebar();
    const remove = screen.getByRole('button', { name: 'Remove project repo-a' });
    expect(remove.tabIndex).toBe(-1);
    row('Beta').focus();
    await press('Home');
    expect(remove.tabIndex).toBe(0);
    expect(screen.getByRole('button', { name: 'Remove project repo-b' }).tabIndex).toBe(-1);
    remove.focus();
    await press('ArrowDown');
    expect(row('Alpha')).toHaveFocus();
  });

  it('follows a thread whose row moves to another heading', async () => {
    await renderSidebar();
    await goTo('Gamma');
    const before = row('Gamma');
    store.markNeedsAttention('c');
    await waitFor(() => expect(row('Gamma')).toHaveFocus());
    expect(row('Gamma')).not.toBe(before);
  });

  it("doesn't take the keyboard for a row that moves while it is elsewhere, or that was clicked", async () => {
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    try {
      await renderSidebar();
      await goTo('Gamma');
      elsewhere.focus();
      store.markNeedsAttention('c');
      await tick();
      await tick();
      expect(elsewhere).toHaveFocus();

      // A click's focus isn't :focus-visible, which jsdom goes by the last key for.
      const clicked = row('Beta');
      clicked.matches = () => false;
      clicked.focus();
      store.markNeedsAttention('b');
      await tick();
      await tick();
      expect(document.body).toHaveFocus();
    } finally {
      elsewhere.remove();
    }
  });

  it('Delete closes the thread and goes to the next one, or the one before', async () => {
    await renderSidebar();
    await goTo('Alpha');
    await press('Delete', { repeat: true });
    expect(mockGroveBench.closeSession).not.toHaveBeenCalled();
    await press('Delete');
    expect(mockGroveBench.closeSession).toHaveBeenCalledWith('a');
    await waitFor(() => expect(row('Beta')).toHaveFocus());
    await press('End');
    await press('Delete');
    await waitFor(() => expect(row('Beta')).toHaveFocus());
  });

  it('Delete asks before deleting a closed thread, then goes to the next', async () => {
    store.sessions = store.sessions.map((s) => ({ ...s, status: 'stopped', direct: true })) as any;
    store.activeSessionId = null;
    useView('projects');
    await renderSidebar();
    expect(row('Alpha')).toHaveAttribute('aria-description', expect.stringContaining('Delete deletes it, after asking'));
    await goTo('Alpha');
    await press('Delete');
    const dialog = await screen.findByRole('dialog', { name: 'Delete thread?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    confirm.focus();
    await fireEvent.click(confirm);
    await waitFor(() => expect(row('Beta')).toHaveFocus());
    expect(mockGroveBench.destroySession).toHaveBeenCalledWith('a', false, true);
  });

  it('Enter opens the thread and asks for its message box, and never closes the open one', async () => {
    await renderSidebar();
    row('Gamma').focus();
    await press('Enter');
    expect(store.activeSessionId).toBe('c');
    expect(store.messageBoxFocus).toBe('c');
    // Until the box is there, the row keeps the keyboard.
    expect(row('Gamma')).toHaveFocus();
    await press('Enter');
    expect(store.activeSessionId).toBe('c');
  });

  it('gives the message box the keyboard once it asks, or keeps it on the row when the box can\'t take it', async () => {
    await renderSidebar();
    row('Gamma').focus();
    await press('Enter');
    const blurred = vi.fn();
    row('Gamma').addEventListener('blur', blurred);
    store.messageBoxFocus = null; // what PromptEditor does as it takes the keyboard
    await waitFor(() => expect(blurred).toHaveBeenCalled());
    await waitFor(() => expect(row('Gamma')).toHaveFocus());
  });

  it('drops the message box once you move on before the thread is ready', async () => {
    await renderSidebar();
    row('Gamma').focus();
    await press('Enter');
    await press('ArrowUp');
    expect(store.messageBoxFocus).toBeNull();
    expect(row('Beta')).toHaveFocus();
  });

  it('works the same on the rail', async () => {
    panelStore.collapsed = { sidebar: true };
    const { container } = await renderSidebar();
    const dot = (id: string) => container.querySelector<HTMLElement>(`[data-rail-session="${id}"]`)!;
    expect(['a', 'b', 'c'].map((id) => dot(id).tabIndex)).toEqual([-1, 0, -1]);
    dot('b').focus();
    await press('ArrowDown');
    const next = document.activeElement as HTMLElement;
    expect(next).toHaveAttribute('data-rail-session');
    expect(next).not.toBe(dot('b'));
    await press('Enter');
    expect(store.messageBoxFocus).toBe(next.dataset.railSession);
  });

  it('resizes with the arrow keys on its edge, and saves it', async () => {
    await renderSidebar();
    const edge = screen.getByRole('separator', { name: 'Sidebar width' });
    edge.focus();
    await press('ArrowRight');
    expect(edge).toHaveAttribute('aria-valuenow', '324');
    expect(mockGroveBench.setSidebarWidth).toHaveBeenLastCalledWith(324);
    await press('Home');
    expect(mockGroveBench.setSidebarWidth).toHaveBeenLastCalledWith(240);
  });

  it('moves to the other toggle as the sidebar folds and unfolds', async () => {
    const { container } = await renderSidebar();
    // jsdom has no layout: say what the hidden class hides.
    const hidden = vi.fn(function (this: Element) { return !this.closest('.hidden'); });
    Element.prototype.checkVisibility = hidden;
    try {
      const fold = screen.getByLabelText('Collapse sidebar');
      fold.focus();
      await fireEvent.click(fold);
      const unfold = container.querySelector<HTMLElement>('[data-rail] [data-panel-toggle="sidebar"]')!;
      await waitFor(() => expect(unfold).toHaveFocus());
      await fireEvent.click(unfold);
      await waitFor(() => expect(screen.getByLabelText('Collapse sidebar')).toHaveFocus());
    } finally {
      delete (Element.prototype as Partial<Element>).checkVisibility;
    }
  });

  it('goes to the board and back on the same button', async () => {
    settingsStore.current = { ...settingsStore.current, boardView: true };
    try {
      await renderSidebar();
      const board = () => screen.getByRole('button', { name: 'Board' });
      board().focus();
      await fireEvent.click(board());
      await waitFor(() => expect(board()).toHaveFocus());
      await fireEvent.click(board());
      await waitFor(() => expect(board()).toHaveFocus());
      expect(board()).toHaveAttribute('data-board-switch');
    } finally {
      boardStore.close();
      settingsStore.current = { ...settingsStore.current, boardView: false };
    }
  });

  it('names the fields in the Rename and clean-up dialogs', async () => {
    await renderSidebar();
    await fireEvent.contextMenu(row('Beta'));
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename Thread' });
    expect(within(dialog).getByRole('textbox', { name: 'Thread name' })).toHaveValue('Beta');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    pinStore.ready = true;
    todoStore.ready = true;
    try {
      await tick();
      await fireEvent.click(screen.getByTitle('Clean up old threads'));
      expect(await screen.findByRole('spinbutton', { name: 'Inactive for' })).toBeInTheDocument();
    } finally {
      pinStore.ready = false;
      todoStore.ready = false;
    }
  });
});

describe('Sidebar thread numbers', () => {
  const thread = (id: string, displayName: string, lastActiveAt: number, over = {}) =>
    ({ id, branch: id, repoPath: '/repo-a', status: 'running', displayName, lastActiveAt, ...over });
  let elsewhere: HTMLTextAreaElement;
  beforeEach(() => {
    useView(DEFAULT_VIEW_ID, { views: starterViews() });
    store.sessions = [thread('a', 'Alpha', 9), thread('b', 'Beta', 5), thread('c', 'Gamma', 1)] as any;
    store.activeSessionId = null;
    store.messageBoxFocus = null;
    elsewhere = document.body.appendChild(document.createElement('textarea'));
  });
  afterEach(() => {
    vi.useRealTimers();
    elsewhere.remove();
    store.messageBoxFocus = null;
    store.needsAttention = {};
    panelStore.collapsed = {};
  });

  const row = (name: string) => screen.getByText(name).closest('button')!;
  /** True when Grove left the key alone. */
  const ctrl = (key: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(document.activeElement!, { key, ctrlKey: true, ...init });
  const numbers = () => [...document.querySelectorAll('[data-thread-number]')].map((k) => k.textContent);
  /** The rows' names in order, with the number each shows. */
  const shown = () => [...document.querySelectorAll('[data-view-list] [data-nav-key^="row|"]')]
    .map((r) => [r.querySelector('.truncate')!.textContent, r.querySelector('[data-thread-number]')?.textContent ?? null]);
  const hold = async () => {
    vi.useFakeTimers();
    await ctrl('Control');
    vi.advanceTimersByTime(HOLD_MS);
    vi.useRealTimers();
    await tick();
  };

  it('Ctrl and a digit open that thread and ask for its message box, wherever the keyboard is', async () => {
    store.needsAttention = { b: true };
    useView(DEFAULT_VIEW_ID);
    await renderSidebar();
    elsewhere.focus();
    expect(await ctrl('2')).toBe(false);
    expect(store.activeSessionId).toBe('b');
    expect(store.needsAttention.b).toBeUndefined();
    expect(store.messageBoxFocus).toBe('b');
    // Until the box is there, the keyboard stays.
    expect(elsewhere).toHaveFocus();
    const blurred = vi.fn();
    elsewhere.addEventListener('blur', blurred);
    store.messageBoxFocus = null; // what PromptEditor does as it takes the keyboard
    await waitFor(() => expect(blurred).toHaveBeenCalled());
    // No box took it here, so it goes back.
    await waitFor(() => expect(elsewhere).toHaveFocus());
  });

  it('goes back in the history to the message box too, wherever the keyboard is', async () => {
    store.activeSessionId = 'a';
    store.activeSessionId = 'c';
    await renderSidebar();
    elsewhere.focus();
    store.needsAttention = { a: true };
    goInHistory(-1);
    await tick();
    expect(store.activeSessionId).toBe('a');
    expect(store.needsAttention.a).toBeUndefined();
    expect(store.messageBoxFocus).toBe('a');
    const blurred = vi.fn();
    elsewhere.addEventListener('blur', blurred);
    store.messageBoxFocus = null; // what PromptEditor does as it takes the keyboard
    await waitFor(() => expect(blurred).toHaveBeenCalled());
  });

  it("hands over to the message box, and doesn't close the thread already open", async () => {
    store.activeSessionId = 'a';
    await renderSidebar();
    const box = document.body.appendChild(document.createElement('div'));
    box.dataset.messageBox = '';
    const input = box.appendChild(document.createElement('textarea'));
    try {
      elsewhere.focus();
      await ctrl('1');
      expect(store.activeSessionId).toBe('a');
      store.messageBoxFocus = null;
      void tick().then(() => { if (document.activeElement === document.body) input.focus(); });
      await waitFor(() => expect(input).toHaveFocus());
      // Already in it: left as it is, with no blur in between.
      const blurred = vi.fn();
      input.addEventListener('blur', blurred);
      await ctrl('1');
      expect(store.activeSessionId).toBe('a');
      expect(store.messageBoxFocus).toBeNull();
      await tick();
      expect(blurred).not.toHaveBeenCalled();
    } finally {
      box.remove();
    }
  });

  it('takes a number with no thread, a repeat and a key behind a dialog, and does nothing', async () => {
    await renderSidebar();
    expect(await ctrl('4')).toBe(false);
    expect(await ctrl('1', { repeat: true })).toBe(false);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    expect(await ctrl('1')).toBe(false);
    dialog.remove();
    expect(store.activeSessionId).toBeNull();
    // Not its keys.
    expect(await ctrl('0')).toBe(true);
    expect(await ctrl('1', { shiftKey: true })).toBe(true);
    expect(store.activeSessionId).toBeNull();
  });

  it('goes by the list as it shows: folded headings and the picked project leave threads out', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    store.sessions = [thread('a', 'Alpha', 9), thread('d', 'Delta', 8, { repoPath: '/repo-b' }), thread('b', 'Beta', 5)] as any;
    useView('projects');
    await renderSidebar();
    await hold();
    expect(shown()).toEqual([['Alpha', '1'], ['Beta', '2'], ['Delta', '3']]);
    await fireEvent.click(document.querySelector('[data-view-heading="project"] button')!);
    await hold();
    expect(shown()).toEqual([['Delta', '1']]);
    await ctrl('1');
    expect(store.activeSessionId).toBe('d');
  });

  it('shows the first nine numbers while Ctrl is held, and says the key to screen readers always', async () => {
    store.sessions = Array.from({ length: 11 }, (_, i) => thread(`t${i}`, `Thread ${i}`, 100 - i)) as any;
    draftStore.open('/repo-a');
    try {
      await renderSidebar();
      expect(numbers()).toEqual([]);
      expect(row('Thread 0')).toHaveAttribute('aria-keyshortcuts', 'Control+1');
      expect(row('Thread 9')).not.toHaveAttribute('aria-keyshortcuts');
      await hold();
      expect(numbers()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
      expect(document.querySelector('[data-draft-row] [data-thread-number]')).toBeNull();
      expect(document.querySelector('[data-thread-number]')).toHaveAttribute('aria-hidden', 'true');
      await fireEvent.keyUp(document.body, { key: 'Control' });
      expect(numbers()).toEqual([]);
    } finally {
      draftStore.discard();
    }
  });

  it('keeps the numbers in step with the list while Ctrl is held', async () => {
    await renderSidebar();
    await hold();
    expect(shown()).toEqual([['Alpha', '1'], ['Beta', '2'], ['Gamma', '3']]);
    // To Needs you, over the others.
    store.markNeedsAttention('c');
    await waitFor(() => expect(shown()[0]).toEqual(['Gamma', '1']));
    expect(shown().map(([, n]) => n)).toEqual(['1', '2', '3']);
    await ctrl('1');
    expect(store.activeSessionId).toBe('c');
  });

  it('numbers the rail as it lists the threads', async () => {
    panelStore.collapsed = { sidebar: true };
    await renderSidebar();
    await hold();
    const rail = [...document.querySelectorAll<HTMLElement>('[data-rail-session]')];
    expect(rail.map((r) => r.querySelector('[data-thread-number]')?.textContent)).toEqual(['1', '2', '3']);
    expect(numbers()).toHaveLength(3);
    await ctrl('3');
    expect(store.activeSessionId).toBe(rail[2].dataset.railSession);
  });
});

describe('Sidebar F2', () => {
  beforeEach(() => {
    useView(DEFAULT_VIEW_ID, { views: starterViews() });
    store.sessions = [
      { id: 'a', branch: 'a', repoPath: '/repo-a', status: 'running', displayName: 'Alpha', lastActiveAt: 9 },
      { id: 'b', branch: 'b', repoPath: '/repo-a', status: 'running', displayName: 'Beta', lastActiveAt: 5 },
    ] as any;
    store.activeSessionId = null;
  });
  afterEach(() => {
    store.needsAttention = {};
    panelStore.collapsed = {};
  });

  const row = (name: string) => screen.getByText(name).closest('button')!;
  const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
  const dialog = () => screen.findByRole('dialog', { name: 'Rename Thread' });

  it("renames the row's thread, and goes back to the row", async () => {
    await renderSidebar();
    expect(row('Beta')).toHaveAttribute('aria-description', expect.stringContaining('F2 renames it'));
    row('Beta').focus();
    expect(await press('F2')).toBe(false);
    const name = within(await dialog()).getByRole('textbox', { name: 'Thread name' });
    expect(name).toHaveValue('Beta');
    name.focus();
    await fireEvent.input(name, { target: { value: 'Better' } });
    await press('Enter');
    await waitFor(() => expect(row('Better')).toHaveFocus());
    expect(mockGroveBench.renameSession).toHaveBeenCalledWith('b', 'Better');
  });

  it('goes back to the row on Cancel, also when its thread has moved under another heading', async () => {
    await renderSidebar();
    row('Beta').focus();
    await press('F2');
    let cancel = within(await dialog()).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    await fireEvent.click(cancel);
    await waitFor(() => expect(row('Beta')).toHaveFocus());

    await press('F2');
    cancel = within(await dialog()).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    const before = row('Beta');
    store.markNeedsAttention('b');
    await tick();
    await fireEvent.click(cancel);
    await waitFor(() => expect(row('Beta')).toHaveFocus());
    expect(row('Beta')).not.toBe(before);
  });

  it('goes back to the thread from every dialog its menu opens, or to the next row once it has left the list', async () => {
    snoozeStore.resetForTests({}, true);
    groupStore.ready = true;
    try {
      await renderSidebar();
      for (const [item, button] of [['Snooze…', 'Close'], ['New Group…', 'Cancel'], ['Delete Thread', 'Cancel'], ['Close Thread', 'Cancel']]) {
        for (const leaves of [false, true]) {
          store.needsAttention = {};
          store.sessions = store.sessions.map((s) => (s.id === 'b' ? { ...s, status: 'running' } : s));
          // Close asks first.
          messageStore.isRunning = { b: true };
          await tick();
          const before = row('Beta');
          before.focus();
          await press('Shift');
          await fireEvent.contextMenu(before);
          await fireEvent.click(screen.getByRole('menuitem', { name: item }));
          const answer = within(await screen.findByRole('dialog')).getByRole('button', { name: button });
          answer.focus();
          messageStore.isRunning = {};
          if (leaves) store.sessions = store.sessions.map((s) => (s.id === 'b' ? { ...s, status: 'stopped' } : s));
          else store.markNeedsAttention('b');
          // The list, then what it does about the keyboard.
          await tick();
          await tick();
          expect(before.isConnected, item).toBe(false);
          await fireEvent.click(answer);
          await waitFor(() => expect(row(leaves ? 'Alpha' : 'Beta'), item).toHaveFocus());
        }
      }
    } finally {
      messageStore.isRunning = {};
      groupStore.ready = false;
      groupStore.nameRequest = null;
      snoozeStore.resetForTests();
    }
  });

  it('goes back to the thread from Add a Project, which is drawn outside the sidebar', async () => {
    await renderSidebar();
    row('Beta').focus();
    await press('Shift');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.tabIndex = -1;
    document.body.append(dialog);
    linkedStore.openLinkDialog('b');
    dialog.focus();
    const before = row('Beta');
    store.markNeedsAttention('b');
    // The list, then what it does about the keyboard.
    await tick();
    await tick();
    expect(before.isConnected).toBe(false);
    dialog.remove();
    linkedStore.linkDialogFor = null;
    await waitFor(() => expect(row('Beta')).toHaveFocus());
  });

  it('does nothing on a heading, the draft or with a modifier, and works on the rail', async () => {
    draftStore.open('/repo-a');
    try {
      await renderSidebar();
      document.querySelector<HTMLElement>('[data-view-heading] button')!.focus();
      expect(await press('F2')).toBe(true);
      document.querySelector<HTMLElement>('[data-draft-row]')!.focus();
      expect(await press('F2')).toBe(true);
      row('Beta').focus();
      expect(await press('F2', { shiftKey: true })).toBe(true);
      expect(screen.queryByRole('dialog', { name: 'Rename Thread' })).toBeNull();
      panelStore.collapsed = { sidebar: true };
      await tick();
      const dot = document.querySelector<HTMLElement>('[data-rail-session="b"]')!;
      dot.focus();
      expect(await press('F2')).toBe(false);
      const cancel = within(await dialog()).getByRole('button', { name: 'Cancel' });
      cancel.focus();
      await fireEvent.click(cancel);
      await waitFor(() => expect(dot).toHaveFocus());
    } finally {
      draftStore.discard();
    }
  });
});

describe('Sidebar view bar and focus', () => {
  const picker = () => document.querySelector('[data-view-picker]') as HTMLElement;
  async function choose(name: string | RegExp) {
    picker().focus();
    await fireEvent.click(picker());
    await fireEvent.click(screen.getByRole('button', { name }));
  }

  it('Filter and Display take the keyboard as they open', async () => {
    // Their panel, not the control: jsdom says a select isn't a Tab stop.
    await renderSidebar();
    await choose('Display');
    await waitFor(() => expect(document.querySelector('[data-view-display]')).toContainElement(document.activeElement as HTMLElement));
    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(picker()).toHaveFocus());
    await choose(/^Filter/);
    await waitFor(() => expect(document.querySelector('[data-view-filter]')).toContainElement(document.activeElement as HTMLElement));
  });

  it('goes to Add filter once the last rule is removed', async () => {
    await renderSidebar();
    await choose(/^Filter/);
    const remove = await screen.findByRole('button', { name: /^Remove the .* filter$/ });
    remove.focus();
    await fireEvent.click(remove);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add filter' })).toHaveFocus());
  });

  it('closes the views menu when the keyboard leaves it', async () => {
    await renderSidebar();
    await fireEvent.click(picker());
    expect(screen.getByRole('dialog', { name: 'Views' })).toBeInTheDocument();
    screen.getByRole('button', { name: 'Search threads' }).focus();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Views' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Search threads' })).toHaveFocus();
  });

  it("puts the keyboard on the view's name when the Changed line goes, and back on Save as new after Escape", async () => {
    await renderSidebar();
    const change = async () => {
      sidebarViewsStore.edit((v) => { v.order = 'name'; });
      await tick();
    };
    const click = async (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      await fireEvent.click(button);
    };
    await change();
    await click('Save as new');
    const name = await screen.findByRole('textbox', { name: 'New view name' });
    await waitFor(() => expect(name).toHaveFocus());
    await fireEvent.keyDown(name, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save as new' })).toHaveFocus());
    await click('Revert');
    await waitFor(() => expect(picker()).toHaveFocus());
    await change();
    await click('Save');
    await waitFor(() => expect(picker()).toHaveFocus());
  });
});
