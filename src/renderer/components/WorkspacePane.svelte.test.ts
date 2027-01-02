import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { IDLE_TURN, mockGroveBench } from '../__mocks__/setup.js';
import type { ThreadTurnState } from '../../shared/types.js';
import WorkspacePane from './WorkspacePane.svelte';
// The pane loads its tabs on demand: one still loading as the last test ends fails the run.
import './ChangesReviewPanel.svelte';
import './CheckpointsPanel.svelte';
import './FilesPanel.svelte';
import './PreviewPanel.svelte';
import './PrPanel.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { checkpointStore } from '../stores/checkpoints.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { announcer } from '../stores/announcer.svelte.js';
import { dockStore } from '../stores/dock.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';

// xterm can't draw in jsdom, and nothing here looks at the terminal. Imported
// for real, it fails the run whether it loads in time or not.
vi.mock('./TerminalPanel.svelte', () => ({ default: () => {} }));

const agents = { 'claude-code': { available: true, authenticated: true } };

beforeEach(() => {
  vi.clearAllMocks();
  store.repos = ['/notes'];
  store.sessions = [{ id: 'n1', branch: '', repoPath: '/notes', status: 'running', direct: true, noGit: true }] as any;
  store.activeSessionId = 'n1';
  messageStore.setActiveTab('n1', 'changes');
});

afterEach(() => {
  cleanup();
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  store.prerequisites = null;
  settingsStore.current.groveCharacters = true;
  messageStore.setIsRunning('n1', false);
  messageStore.destroyAllSessions();
  gitStatusStore.statusBySession = {};
});

describe('WorkspacePane in a conversation without git', () => {
  it('says why the Changes tab is empty, and loads no git status', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    render(WorkspacePane, { sessionId: 'n1' });
    expect(await screen.findByText('Changes needs git')).toBeInTheDocument();
    expect(screen.getByText(/This thread runs without git, so there is nothing to compare/)).toBeInTheDocument();
    // In the panel: the chat has a status of its own, for a screen reader.
    expect(within(document.querySelector<HTMLElement>('[data-dock]')!).queryByRole('status')).not.toBeInTheDocument();
    expect(mockGroveBench.getGitStatus).not.toHaveBeenCalled();
  });

  it('warns in the Changes tab when git is not installed', async () => {
    store.prerequisites = { git: { available: false }, agents };
    render(WorkspacePane, { sessionId: 'n1' });
    const warning = await waitFor(() => within(document.querySelector<HTMLElement>('[data-dock]')!).getByRole('status'));
    expect(warning).toHaveTextContent("Git isn't installed.");
    expect(screen.getByRole('button', { name: 'Download Git' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-check' })).toBeInTheDocument();
  });

  it("puts the conversation's agent on its bench above the message, typing while it works", async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    render(WorkspacePane, { sessionId: 'n1' });
    await screen.findByText('Changes needs git');
    // One on Changes, one on the hidden Checkpoints tab.
    expect(screen.getAllByRole('img', { name: 'Ready' })).toHaveLength(2);

    messageStore.setIsRunning('n1', true);
    expect(await screen.findAllByRole('img', { name: 'Working' })).toHaveLength(2);
  });

  it('shows only the message when grove characters are off', async () => {
    settingsStore.current.groveCharacters = false;
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    render(WorkspacePane, { sessionId: 'n1' });
    await screen.findByText('Changes needs git');
    expect(screen.queryByRole('img', { name: 'Ready' })).not.toBeInTheDocument();
  });

  it('puts the same agent on its bench in the Checkpoints tab', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    messageStore.setActiveTab('n1', 'checkpoints');
    render(WorkspacePane, { sessionId: 'n1' });
    await screen.findByText('Going back a turn needs git');
    expect(screen.getByText(/This thread runs without git, so no checkpoints are saved/)).toBeInTheDocument();
    // One on Checkpoints, one on the hidden Changes tab.
    expect(screen.getAllByRole('img', { name: 'Ready' })).toHaveLength(2);
    expect(mockGroveBench.listCheckpoints).not.toHaveBeenCalled();
    // Each tab's scene has its own props.
    expect(document.querySelectorAll('[data-scenery="flag"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-scenery="watering-can"]')).toHaveLength(1);
  });

  it('offers the way back to the thread while a tab covers it', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    messageStore.setActiveTab('n1', 'checkpoints');
    render(WorkspacePane, { sessionId: 'n1' });
    const back = await screen.findByTitle('Back to the thread (Alt+1)');
    expect(document.querySelector('[data-thread]')).toHaveClass('hidden');
    // The message box stays, whatever is open.
    expect(document.querySelector('textarea')).toBeInTheDocument();

    await fireEvent.click(back);
    expect(document.querySelector('[data-thread]')).not.toHaveClass('hidden');
    expect(screen.queryByTitle('Back to the thread (Alt+1)')).toBeNull();
  });
});

it('counts the turns beside Overall, without working out what each changed', async () => {
  store.sessions = [{ id: 'n1', branch: 'feat', repoPath: '/notes', status: 'running' }] as any;
  messageStore.setActiveTab('n1', 'changes');
  mockGroveBench.listCheckpoints.mockResolvedValueOnce([{ uuid: 'u2', turn: 2, ref: 'r2' }, { uuid: 'u1', turn: 1, ref: 'r1' }]);
  render(WorkspacePane, { sessionId: 'n1' });
  await waitFor(() => expect(screen.getByTitle(/What each turn changed/)).toHaveTextContent('By turn2'));
  expect(mockGroveBench.getDiffHistory).not.toHaveBeenCalled();
  checkpointStore.clear('n1');
});

describe('WorkspacePane thread view picker', () => {
  // jsdom lacks scrollIntoView, which bits-ui calls on the highlighted option.
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};

  beforeEach(() => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    messageStore.setActiveTab('n1', 'activity');
  });

  it('says what is queued above the message box only while a tab covers the thread, and goes back to it', async () => {
    messageStore.setActiveTab('n1', 'changes');
    messageStore.setIsRunning('n1', true);
    messageStore.submitMessage('n1', { displayText: 'next', outgoing: 'next' });
    render(WorkspacePane, { sessionId: 'n1' });
    const link = await screen.findByRole('button', { name: '1 queued' });

    await fireEvent.click(link);
    expect(messageStore.getActiveTab('n1')).toBe('activity');
    await waitFor(() => expect(screen.queryByRole('button', { name: '1 queued' })).not.toBeInTheDocument());
    expect(screen.getByTestId('message-queue')).toBeInTheDocument();
  });

  it('switches the view from the thread\'s menu', async () => {
    messageStore.setViewMode('n1', 'summary');
    render(WorkspacePane, { sessionId: 'n1' });
    await fireEvent.click(screen.getByRole('button', { name: 'About this thread' }));
    const trigger = await screen.findByRole('combobox', { name: /^Thread view: Summary/ });

    // jsdom has no pointer capture, so pick from the keyboard.
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    const option = await screen.findByRole('option', { name: /^Focus/ });
    option.focus();
    await fireEvent.pointerMove(option);
    await fireEvent.keyDown(document.activeElement ?? option, { key: 'Enter' });

    await waitFor(() => expect(messageStore.getViewMode('n1')).toBe('focus'));
    expect(screen.getByRole('combobox', { name: /^Thread view: Focus/ })).toBeInTheDocument();
  });
});

describe('WorkspacePane reading column', () => {
  beforeEach(() => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    messageStore.setActiveTab('n1', 'activity');
  });
  afterEach(() => {
    messageStore.setViewMode('n1', 'detailed');
    markdownPreviewStore.close();
  });

  const composerInColumn = () => document.querySelector('.thread-column-inset') !== null;

  it('lines the message box up with the thread in Summary, and lets it go full width in Detailed', async () => {
    messageStore.setViewMode('n1', 'summary');
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(composerInColumn()).toBe(true));

    messageStore.setViewMode('n1', 'detailed');
    await waitFor(() => expect(composerInColumn()).toBe(false));
  });

  it('keeps the message box full width under a tab that covers the thread', async () => {
    messageStore.setViewMode('n1', 'focus');
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(composerInColumn()).toBe(true));

    messageStore.setActiveTab('n1', 'checkpoints');
    await waitFor(() => expect(composerInColumn()).toBe(false));
  });

  it('keeps it lined up while a panel is docked beside the thread, as it stays in the thread\'s column', async () => {
    messageStore.setViewMode('n1', 'summary');
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(composerInColumn()).toBe(true));

    markdownPreviewStore.show('# Notes', 'notes.md', 'n1');
    await waitFor(() => expect(document.querySelector('[data-dock="focus"]')).not.toBeNull());
    expect(composerInColumn()).toBe(true);
    markdownPreviewStore.close();
  });
});

const SID = 'pane-session';

describe('WorkspacePane tabs', () => {
  it('loads the Changes tab on its first visit', async () => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
    store.activeSessionId = SID;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    messageStore.messagesBySession = { [SID]: [] };
    render(WorkspacePane, { sessionId: SID });
    expect(screen.queryByText(/Working tree clean/)).toBeNull();

    messageStore.setActiveTab(SID, 'changes');

    expect(await screen.findByText(/Working tree clean/)).toBeInTheDocument();
  });
});

describe('WorkspacePane with room for both', () => {
  /** Widths reported to the pane, as a window resize would. */
  let resize: ((width: number) => void) | undefined;
  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'feat', displayName: 'Fix the login', repoPath: '/repo', status: 'running' }] as never;
    store.activeSessionId = SID;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    messageStore.messagesBySession = { [SID]: [] };
    dockStore.workFull = false;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) {
        if (!el.classList.contains('grid')) return;
        resize = (width) => { Object.defineProperty(el, 'clientWidth', { value: width, configurable: true }); this.cb(); flushSync(); };
      }
      unobserve() {}
      disconnect() {}
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); dockStore.workFull = false; markdownPreviewStore.close(); });

  const thread = () => document.querySelector('[data-thread]');
  const dock = () => document.querySelector('[data-dock]');

  it('opens Changes beside the thread, and over it once the window is too narrow, without mounting it again', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    await fireEvent.click(screen.getByRole('button', { name: 'Changes' }));
    await screen.findByText(/Working tree clean/);
    expect(dock()).toHaveAttribute('data-dock', 'work');
    expect(thread()).not.toHaveClass('hidden');
    expect(messageStore.isThreadShown(SID)).toBe(true);

    const mounted = dock();
    resize!(500);
    expect(thread()).toHaveClass('hidden');
    expect(messageStore.isThreadShown(SID)).toBe(false);
    expect(dock()).toBe(mounted);
  });

  it('keeps the message box whole under a panel once there is no room for it beside', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(600);
    markdownPreviewStore.show('# Plan', 'PLAN.md', SID);
    flushSync();
    const box = screen.getByRole('region', { name: 'Message box' });
    const header = document.querySelector('[data-thread-header]');
    expect(dock()).toHaveAttribute('data-dock', 'focus');
    expect(dock()).toHaveClass('row-span-3');
    expect(box).not.toHaveClass('col-span-2');

    resize!(480);
    expect(dock()).toHaveClass('row-start-2');
    expect(dock()).not.toHaveClass('row-span-3');
    expect(box).toHaveClass('col-span-2');
    expect(header).toHaveClass('col-span-2');
    expect(thread()).not.toHaveClass('hidden');
  });

  it('opens Files with Alt+7', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    await fireEvent.keyDown(window, { key: '7', altKey: true });
    expect(await screen.findByRole('region', { name: 'Files' })).toBeInTheDocument();
    expect(await screen.findByText('No files yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close Files' })).toBeInTheDocument();
  });

  it("has the header's buttons go while its tabs are open, the keyboard with them, and closes with Alt+1", async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    const buttons = document.querySelector<HTMLElement>('[data-open-work]')!;
    const inHeader = within(buttons).getByRole('button', { name: 'Preview' });
    inHeader.focus();
    await fireEvent.click(inHeader);
    expect(messageStore.getActiveTab(SID)).toBe('preview');
    expect(buttons).toHaveClass('hidden');
    await waitFor(() => expect(document.querySelector('[data-work-tabs] [aria-current]')).toHaveFocus());

    await fireEvent.click(screen.getByRole('button', { name: 'Close Preview' }));
    expect(messageStore.getActiveTab(SID)).toBe('activity');
    expect(buttons).not.toHaveClass('hidden');
    await waitFor(() => expect(inHeader).toHaveFocus());

    await fireEvent.keyDown(window, { key: '3', altKey: true });
    expect(messageStore.getActiveTab(SID)).toBe('checkpoints');
    await fireEvent.keyDown(window, { key: '1', altKey: true });
    expect(messageStore.getActiveTab(SID)).toBe('activity');
  });

  it('opens a panel by key without moving the keyboard, goes in on the same key again, and back to the message box with Alt+1', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    const box = await waitFor(() => document.querySelector<HTMLElement>('[aria-label="Message box"] textarea')!);
    box.focus();
    await fireEvent.keyDown(window, { key: '7', altKey: true });
    await tick();
    expect(box).toHaveFocus();
    await fireEvent.keyDown(window, { key: '7', altKey: true });
    await waitFor(() => expect(document.activeElement?.closest('[data-dock]')).not.toBeNull());
    await fireEvent.keyDown(window, { key: '1', altKey: true });
    await waitFor(() => expect(box).toHaveFocus());

    // From the chat too, where something else has it.
    screen.getByRole('button', { name: 'Done' }).focus();
    await fireEvent.keyDown(window, { key: '1', altKey: true });
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('moves the keyboard to the panel, or the message box, when what opened or closed it has gone', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    // As What next? does: its button goes as the tab opens.
    messageStore.setActiveTab(SID, 'preview');
    await waitFor(() => expect(document.querySelector('[data-work-tabs] [aria-current]')).toHaveFocus());

    dockStore.workFull = true;
    flushSync();
    const back = screen.getByTitle('Back to the thread (Alt+1)');
    back.focus();
    await fireEvent.click(back);
    await waitFor(() => expect(document.querySelector('[aria-label="Message box"] textarea')).toHaveFocus());
    dockStore.workFull = false;
  });

  it('keeps Changes open when a message is sent beside it, and goes back to the thread when it covers it', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    messageStore.setActiveTab(SID, 'changes');
    flushSync();
    messageStore.showThread(SID);
    expect(messageStore.getActiveTab(SID)).toBe('changes');

    dockStore.workFull = true;
    flushSync();
    expect(thread()).toHaveClass('hidden');
    messageStore.showThread(SID);
    expect(messageStore.getActiveTab(SID)).toBe('activity');
  });

  it('marks the Branch tab for a linked project with something to do, and new PR activity', async () => {
    const PR = { number: 7, url: 'https://github.com/o/api/pull/7', state: 'OPEN' as const, title: 't', headRefName: 'feat', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] };
    store.repos = ['/repo', '/api'];
    store.sessions = store.sessions.map((s) => ({ ...s, linkedRepos: ['/api'] }));
    const linked = checkoutId(SID, '/api');
    mockGroveBench.getPrs.mockImplementation(async (id: string) => (id === linked ? [PR] : []));
    mockGroveBench.getLinkedStatus.mockResolvedValue([{ repoPath: '/api', path: '/wt/api', branch: 'feat', uncommitted: 0, sync: { upstream: 'origin/feat', ahead: 0, behind: 0 }, base: 'main', unmerged: 1, loose: 0 }]);
    try {
      render(WorkspacePane, { sessionId: SID });
      resize!(1100);
      messageStore.setActiveTab(SID, 'changes');
      await linkedStore.refresh(SID);
      await prStore.refresh(linked, true);
      const tab = await waitFor(() => document.querySelector('[data-work-tabs] button:nth-child(2)')!);
      await waitFor(() => expect(within(tab as HTMLElement).getByTitle('Something to do')).toBeInTheDocument());
      prStore.alertsBySession = { [linked]: [{ kind: 'new_comments', count: 1, id: 1, prNumber: 7 }] };
      expect(await within(tab as HTMLElement).findByTitle('New PR activity')).toHaveClass('animate-pulse');
    } finally {
      mockGroveBench.getPrs.mockResolvedValue([]);
      mockGroveBench.getLinkedStatus.mockResolvedValue([]);
      linkedStore.forget(SID);
      prStore.clear(SID);
    }
  });

  it('brings Changes back over a panel opened after it', async () => {
    render(WorkspacePane, { sessionId: SID });
    resize!(1100);
    await fireEvent.keyDown(window, { key: '2', altKey: true });
    markdownPreviewStore.show('# Notes', 'notes.md', SID);
    await waitFor(() => expect(dock()).toHaveAttribute('data-dock', 'focus'));
    await fireEvent.keyDown(window, { key: '2', altKey: true });
    await waitFor(() => expect(dock()).toHaveAttribute('data-dock', 'work'));
  });
});

describe('WorkspacePane creating a pull request', () => {
  it('keeps the dialog, and what is typed in it, when the tab changes', async () => {
    store.repos = ['/repo'];
    store.sessions = [{ id: 'n1', branch: 'feat-a', repoPath: '/repo', status: 'running' }] as any;
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents, gh: { available: true } };
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    messageStore.setActiveTab('n1', 'pr');
    const { unmount } = render(WorkspacePane, { sessionId: 'n1' });
    await prStore.refresh('n1', true);
    await fireEvent.click(await screen.findByRole('button', { name: 'Create PR manually…' }, { timeout: 5000 }));
    const title = await screen.findByLabelText<HTMLInputElement>('Title', {}, { timeout: 5000 });
    await waitFor(() => expect(title).toHaveValue('Feat a')); // filled in from the branch
    await fireEvent.input(title, { target: { value: 'My PR' } });

    // The dialog is over the page, so the key does nothing behind it
    await fireEvent.keyDown(title, { key: '1', altKey: true });
    expect(messageStore.getActiveTab('n1')).toBe('pr');
    messageStore.setActiveTab('n1', 'activity');
    await tick();
    expect(screen.getByLabelText('Title')).toHaveValue('My PR');

    // Closing the thread drops it, so it isn't there when it opens again.
    unmount();
    expect(prStore.creatingPrFor).toBeNull();
    prStore.clear('n1');
  });
});

describe('WorkspacePane load timing', () => {
  it('reports how long fetching, replaying and first drawing the history took', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(mockGroveBench.reportTiming).toHaveBeenCalled());
    const [report] = mockGroveBench.reportTiming.mock.calls[0] as [{ label: string; sessionId: string; steps: { name: string }[]; detail: string }];
    expect(report.label).toBe('conversation view');
    expect(report.sessionId).toBe('n1');
    expect(report.steps.map((s) => s.name)).toEqual(['history fetch', 'replay', 'first draw']);
    expect(report.detail).toMatch(/^\d+ events, shown$/);
  });

  it("reads back past a newest page that shows nothing in the thread's view, and times it", async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    messageStore.setViewMode('n1', 'focus');
    mockGroveBench.getEventHistoryPage
      // The newest page: a tool call, which Focus hides.
      .mockResolvedValueOnce({
        events: [{ type: 'assistant_tool_use', toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: 'tu1', uuid: 'a1' }],
        totalCount: 400, startIndex: 200, turn: IDLE_TURN,
      })
      .mockResolvedValueOnce({ events: [{ type: 'assistant_text', text: 'Done', uuid: 'a-done' }], totalCount: 400, startIndex: 0, turn: IDLE_TURN });
    render(WorkspacePane, { sessionId: 'n1' });

    await waitFor(() => expect(messageStore.isHistoryLoaded('n1')).toBe(true));
    expect(messageStore.getMessages('n1').some((m) => m.kind === 'text' && m.text === 'Done')).toBe(true);
    await waitFor(() => expect(mockGroveBench.reportTiming).toHaveBeenCalled());
    const [report] = mockGroveBench.reportTiming.mock.calls[0] as [{ steps: { name: string }[] }];
    expect(report.steps.map((s) => s.name)).toEqual(['history fetch', 'replay', 'older history', 'first draw']);
  });

  it('reports nothing for a pane closed before it drew, so a later one never gets its numbers', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    let answerPage: (page: unknown) => void = () => {};
    mockGroveBench.getEventHistoryPage.mockImplementationOnce((() => new Promise((r) => { answerPage = r; })) as never);
    const { unmount } = render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(mockGroveBench.getEventHistoryPage).toHaveBeenCalled());
    // Closed while its history is still on the way.
    unmount();
    answerPage({ events: [], totalCount: 0, startIndex: 0, turn: IDLE_TURN });
    await new Promise((r) => setTimeout(r, 50));
    expect(mockGroveBench.reportTiming).not.toHaveBeenCalled();
  });

  it('says when loading the history failed', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    mockGroveBench.getEventHistoryPage.mockRejectedValueOnce(new Error('gone'));
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(mockGroveBench.reportTiming).toHaveBeenCalled());
    const [report] = mockGroveBench.reportTiming.mock.calls[0] as [{ detail: string }];
    expect(report.detail).toBe('history failed, shown');
  });

  it('times no first draw while the window is minimized', async () => {
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents };
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(WorkspacePane, { sessionId: 'n1' });
    await waitFor(() => expect(mockGroveBench.reportTiming).toHaveBeenCalled());
    const [report] = mockGroveBench.reportTiming.mock.calls[0] as [{ steps: { name: string }[]; detail: string }];
    expect(report.steps.map((s) => s.name)).toEqual(['history fetch', 'replay']);
    expect(report.detail).toMatch(/, window minimized$/);
    hidden.mockRestore();
  });
});

describe('WorkspacePane loading a new conversation', () => {
  it("shows the first message once when it arrives live while the history loads (it's in the page too)", async () => {
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running' }] as never;
    store.activeSessionId = SID;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    let live: ((event: unknown) => void) | undefined;
    mockGroveBench.onAgentEvent.mockImplementation(((_id: string, cb: (event: unknown) => void) => {
      live = cb;
      return vi.fn();
    }) as never);
    const first = [
      { type: 'status', message: 'Creating worktree…' },
      { type: 'status', message: 'Starting agent…' },
      { type: 'status', message: 'Connecting to Claude Agent' },
      { type: 'user_message', text: 'Add a hello world test', uuid: 'u1' },
    ];
    const later = { type: 'status', message: 'Connected to claude-opus' };
    type Page = { events: unknown[]; totalCount: number; startIndex: number; turn: ThreadTurnState };
    let answerPage: (page: Page) => void = () => {};
    mockGroveBench.getEventHistoryPage.mockImplementationOnce((() => new Promise<Page>((r) => { answerPage = r; })) as never);

    render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(live).toBeDefined());
    // While the page is on its way: the last three steps arrive live...
    for (const event of first.slice(1)) live!(event);
    // ...and the page, read after main logged them, has all four.
    answerPage({ events: first, totalCount: first.length, startIndex: 0, turn: IDLE_TURN });
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));
    live!(later);

    const texts = messageStore.getMessages(SID).map((m) => ('text' in m ? m.text : m.kind));
    expect(texts).toEqual([
      'Creating worktree…', 'Starting agent…', 'Connecting to Claude Agent', 'Add a hello world test', 'Connected to claude-opus',
    ]);
  });
});

describe('WorkspacePane opening a thread at a message', () => {
  let scrolledTo: string[] = [];
  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running' }] as never;
    store.activeSessionId = SID;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    scrolledTo = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.dataset.msgId ?? ''); };
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    mockGroveBench.getEventHistoryPage.mockReset().mockResolvedValue({ events: [], totalCount: 0, startIndex: 0, turn: IDLE_TURN });
  });

  /** Main has this many messages for the thread, and gives pages of them. */
  function historyOf(length: number) {
    const log = Array.from({ length }, (_, i) => ({ type: 'user_message', text: `message ${i}`, uuid: `u${i}` }));
    mockGroveBench.getEventHistoryPage.mockImplementation((async (_id: string, limit: number, before = log.length) => {
      const startIndex = Math.max(0, before - limit);
      return { events: log.slice(startIndex, before), totalCount: log.length, startIndex, turn: IDLE_TURN };
    }) as never);
    return log;
  }

  it('goes to one further back than the newest page', async () => {
    historyOf(700);
    // Asked for before the thread's pane is there, as the finder does.
    messageStore.requestJump(SID, { eventIndex: 150, uuid: null, bookmarkId: '' });
    render(WorkspacePane, { sessionId: SID });

    await waitFor(() => expect(scrolledTo).toHaveLength(1));
    expect(messageStore.getMessages(SID).find((m) => m.id === scrolledTo[0])).toMatchObject({ text: 'message 150' });
    expect(messageStore.pendingJumpBySession[SID]).toBeUndefined();
  });

  it('goes to one in a thread closed and opened again, its messages let go of or not', async () => {
    const log = historyOf(700);
    const { unmount } = render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));
    unmount();
    for (const [at, freed] of [[150, true], [250, false], [690, true]] as const) {
      if (freed) messageStore.freeMessages(SID);
      scrolledTo = [];
      messageStore.requestJump(SID, { eventIndex: at, uuid: null, bookmarkId: '' });
      const pane = render(WorkspacePane, { sessionId: SID });

      await waitFor(() => expect(messageStore.pendingJumpBySession[SID]).toBeUndefined());
      expect(screen.queryByText(/^Couldn't/)).toBeNull();
      await waitFor(() => expect(scrolledTo).toHaveLength(1));
      const messages = messageStore.getMessages(SID);
      expect(messages.find((m) => m.id === scrolledTo[0])).toMatchObject({ text: `message ${at}` });
      // Each once, from as far back as it read.
      expect(messages.map((m) => ('text' in m ? m.text : m.kind))).toEqual(log.slice(-messages.length).map((e) => e.text));
      pane.unmount();
    }
  });

  it('reads the history once when opened again before it was in', async () => {
    const log = historyOf(3);
    const page = { events: log, totalCount: log.length, startIndex: 0, turn: IDLE_TURN };
    const answers: Array<() => void> = [];
    mockGroveBench.getEventHistoryPage.mockImplementation((() => new Promise((r) => { answers.push(() => r(page)); })) as never);
    render(WorkspacePane, { sessionId: SID }).unmount();
    render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(answers).toHaveLength(2));

    answers[0]();
    await new Promise((r) => setTimeout(r, 20));
    expect(messageStore.isHistoryLoaded(SID)).toBe(false);
    answers[1]();
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));
    expect(messageStore.getMessages(SID)).toHaveLength(3);
  });

  it("says it couldn't when the history doesn't load, rather than wait", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGroveBench.getEventHistoryPage.mockRejectedValue(new Error('disk error'));
    messageStore.requestJump(SID, { eventIndex: 150, uuid: null, bookmarkId: '' });
    render(WorkspacePane, { sessionId: SID });

    expect(await screen.findByText("Couldn't load the thread's history to find this message")).toBeInTheDocument();
    await waitFor(() => expect(messageStore.pendingJumpBySession[SID]).toBeUndefined());
    logged.mockRestore();
  });
});

describe('WorkspacePane loading a running thread', () => {
  // After a window reload a thread mid-turn has the lastActiveAt it had before
  // the turn. One that finished while its pane loaded is in the page, so its
  // result was only replayed (not activity) and the live copy dropped, and
  // the idle loop slept the thread a minute after it finished.
  it('counts a turn that finished live while the history loaded as activity', async () => {
    const before = Date.now() - 2 * 60 * 60_000;
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running', lastActiveAt: before }] as never;
    store.activeSessionId = null;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    let live: ((event: unknown) => void) | undefined;
    mockGroveBench.onAgentEvent.mockImplementation(((_id: string, cb: (event: unknown) => void) => {
      live = cb;
      return vi.fn();
    }) as never);
    const prompt = { type: 'user_message', text: 'Run the tests', uuid: 'u1' };
    const result = { type: 'result', subtype: 'success', isError: false };
    type Page = { events: unknown[]; totalCount: number; startIndex: number; turn: ThreadTurnState };
    let answerPage: (page: Page) => void = () => {};
    mockGroveBench.getEventHistoryPage.mockImplementationOnce((() => new Promise<Page>((r) => { answerPage = r; })) as never);

    render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(live).toBeDefined());
    const finished = Date.now();
    live!(result);
    // Main logged the result before it answered the page request.
    answerPage({ events: [prompt, result], totalCount: 2, startIndex: 0, turn: IDLE_TURN });
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));

    expect(store.sessions[0].lastActiveAt).toBeGreaterThanOrEqual(finished);
    expect(messageStore.getMessages(SID).filter((m) => m.kind === 'result')).toHaveLength(1);
  });

  it('leaves lastActiveAt alone for a turn that ended before the history loaded', async () => {
    const before = Date.now() - 2 * 60 * 60_000;
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running', lastActiveAt: before }] as never;
    store.activeSessionId = null;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [{ type: 'user_message', text: 'Run the tests', uuid: 'u1' }, { type: 'result', subtype: 'success', isError: false }],
      totalCount: 2,
      startIndex: 0,
      turn: IDLE_TURN,
    } as never);

    render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));

    expect(store.sessions[0].lastActiveAt).toBe(before);
  });

  it("shows what main says the agent has, whatever the page holds", async () => {
    // Claude Code reports it only with the next prompt: a woken or reopened
    // thread whose last report is further back than one page had none.
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running' }] as never;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    const info = { tools: ['Read'], agents: [], skills: ['review'], slashCommands: ['review', 'compact'], mcpServers: [{ name: 'linear', status: 'connected' }] };
    mockGroveBench.getSystemInfo.mockResolvedValueOnce(info);

    render(WorkspacePane, { sessionId: SID });

    await waitFor(() => expect(messageStore.getSystemInfo(SID)).toEqual(info));
    expect(mockGroveBench.getSystemInfo).toHaveBeenCalledWith(SID);
  });
});

describe('WorkspacePane reading out errors', () => {
  it('says a new error in the open thread once, and not one from its history', async () => {
    const listeners: ((event: unknown) => void)[] = [];
    mockGroveBench.onAgentEvent.mockImplementation(((_id: string, cb: (event: unknown) => void) => {
      listeners.push(cb);
      return () => {};
    }) as never);
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [{ type: 'error', message: 'An old error' }], totalCount: 1, startIndex: 0, turn: IDLE_TURN,
    } as never);
    announcer.lines = [];
    try {
      render(WorkspacePane, { sessionId: 'n1' });
      expect(await screen.findByText('An old error')).toBeInTheDocument();
      expect(announcer.lines).toEqual([]);

      for (const listener of listeners) listener({ type: 'error', message: 'Not delivered' });
      expect(await screen.findByText('Not delivered')).toBeInTheDocument();
      expect(announcer.lines.map((l) => l.text)).toEqual(['Not delivered']);
    } finally {
      announcer.lines = [];
      mockGroveBench.onAgentEvent.mockImplementation(() => vi.fn());
    }
  });
});

describe('WorkspacePane taking the turn state from main', () => {
  type Page = { events: unknown[]; totalCount: number; startIndex: number; turn: ThreadTurnState };
  let live: ((event: unknown) => void) | undefined;
  let answerPage: (page: Page) => void = () => {};

  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'running' }] as never;
    store.activeSessionId = SID;
    gitStatusStore.statusBySession = { [SID]: { entries: [] } };
    live = undefined;
    mockGroveBench.onAgentEvent.mockImplementation(((_id: string, cb: (event: unknown) => void) => {
      live = cb;
      return vi.fn();
    }) as never);
  });

  /** Open the pane; `whileLoading` runs once it asked for the page, before main answers. */
  async function load(events: unknown[], turn: ThreadTurnState, whileLoading?: () => void) {
    mockGroveBench.getEventHistoryPage.mockImplementationOnce((() => new Promise<Page>((r) => { answerPage = r; })) as never);
    const pane = render(WorkspacePane, { sessionId: SID });
    await waitFor(() => expect(live).toBeDefined());
    whileLoading?.();
    answerPage({ events, totalCount: events.length, startIndex: 0, turn });
    await waitFor(() => expect(messageStore.isHistoryLoaded(SID)).toBe(true));
    return pane;
  }

  const prompt = { type: 'user_message', text: 'Run the tests', uuid: 'u1' };
  const toolUse = { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', uuid: 'a1' };
  const asked = { type: 'permission_request', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu-1', requestId: 'perm-1' };
  const permission = () => messageStore.getMessages(SID).find((m) => m.kind === 'permission');

  // The app quit (or was killed) mid-turn: the history ends there, but the
  // reopened thread's agent is idle.
  it('shows a history cut off mid-turn as not running when main has no turn, its prompt settled', async () => {
    await load([prompt, toolUse, asked], IDLE_TURN);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(permission()).toMatchObject({ resolved: true, decision: 'deny' });
    expect(messageStore.hasPendingPermission(SID)).toBe(false);
  });

  it('keeps a thread main says is mid-turn running, with the prompt it waits on', async () => {
    await load([prompt, toolUse, asked], { midTurn: true, pendingPromptIds: ['perm-1'], agentLive: true });

    expect(messageStore.getIsRunning(SID)).toBe(true);
    expect(permission()).toMatchObject({ resolved: false });
    expect(messageStore.hasPendingPermission(SID)).toBe(true);
  });

  it("marks the way back to a covered thread amber for a question, as for a permission prompt", async () => {
    messageStore.setActiveTab(SID, 'terminal');
    await load([prompt, toolUse, asked], { midTurn: true, pendingPromptIds: ['perm-1'], agentLive: true });
    const mark = () => screen.getByTitle('Back to the thread (Alt+1)').querySelector('.bg-status-attention');
    await waitFor(() => expect(mark()).not.toBeNull());

    messageStore.messagesBySession = { [SID]: [{ kind: 'question', id: 'q1', requestId: 'r1', toolUseId: 'tu1', questions: [], resolved: false }] };
    await waitFor(() => expect(messageStore.hasPendingPermission(SID)).toBe(false));
    expect(mark()).not.toBeNull();
  });

  it('tells a screen reader what waits, once, while the work covers the chat too', async () => {
    messageStore.setActiveTab(SID, 'terminal');
    await load([prompt, toolUse, asked], { midTurn: true, pendingPromptIds: ['perm-1'], agentLive: true });
    const status = [...document.querySelectorAll('[role="status"].sr-only')].find((el) => el.textContent?.startsWith('The agent is waiting for you.'))!;
    expect(document.querySelector('[data-thread]')).toHaveClass('hidden');
    expect(status.closest('.hidden')).toBeNull();

    let changes = 0;
    const observer = new MutationObserver((list) => { changes += list.length; });
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    const messages = messageStore.getMessages(SID);
    messageStore.messagesBySession = { [SID]: [...messages, { kind: 'text', id: 't1', text: 'More', uuid: 'a1' }] };
    await tick();
    expect(changes).toBe(0);
    messageStore.messagesBySession = { [SID]: [...messages, { ...messages.find((m) => m.kind === 'permission')!, id: 'p2', requestId: 'perm-2' }] };
    await tick();
    expect(status).toHaveTextContent('The agent is waiting for 2 answers from you.');
    messageStore.messagesBySession = { [SID]: [] };
    await tick();
    expect(status).toHaveTextContent(/^$/);
    observer.disconnect();
  });

  it('reads the end main writes for a turn a close cut short', async () => {
    const closed = [prompt, toolUse, asked, { type: 'permission_resolved', requestId: 'perm-1', toolUseId: 'tu-1', decision: 'deny' }, { type: 'process_exit' }];
    await load(closed, IDLE_TURN);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(permission()).toMatchObject({ resolved: true, decision: 'deny' });
  });

  it('shows a turn that starts while the history loads, after main answered', async () => {
    const reply = { type: 'assistant_text', text: 'On it', uuid: 'a2' };
    // Main read the page before the reply: it's not in it, and main said idle.
    await load([prompt], IDLE_TURN, () => live!(reply));

    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('shows a prompt that arrives while the history loads, and one answered meanwhile as answered', async () => {
    const second = { type: 'permission_request', toolName: 'Write', toolInput: {}, toolUseId: 'tu-2', requestId: 'perm-2' };
    const answered = { type: 'permission_resolved', requestId: 'perm-1', toolUseId: 'tu-1', decision: 'allow' };
    await load([prompt, toolUse, asked], { midTurn: true, pendingPromptIds: ['perm-1'], agentLive: true }, () => {
      live!(answered);
      live!(second);
    });

    const prompts = messageStore.getMessages(SID).filter((m) => m.kind === 'permission');
    expect(prompts).toEqual([
      expect.objectContaining({ requestId: 'perm-1', resolved: true, decision: 'allow' }),
      expect.objectContaining({ requestId: 'perm-2', resolved: false }),
    ]);
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('stays working on a prompt the user sends while the history loads', async () => {
    await load([prompt, { type: 'result', subtype: 'success', isError: false }], IDLE_TURN, () => {
      messageStore.addUserMessage(SID, 'And the linter');
    });

    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('keeps a new thread working on its first prompt while it is set up', async () => {
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'starting' }] as never;
    // Sent from the draft before the pane opened; main gets it once it has the thread.
    messageStore.addUserMessage(SID, 'Add a hello world test');
    await load([{ type: 'status', message: 'Creating worktree…' }], IDLE_TURN);

    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  it('shows a thread closed mid-turn as not running when it is opened again', async () => {
    const first = await load([prompt], IDLE_TURN);
    messageStore.addUserMessage(SID, 'And the linter');
    expect(messageStore.getIsRunning(SID)).toBe(true);
    // Closed: its row stops and the pane goes, before main's events for the
    // close arrive. (A pane that goes while its thread runs on keeps the
    // prompt waiting: see the remount below.)
    store.updateStatus(SID, 'stopped');
    first.unmount();
    live = undefined;
    // Opened again: it resumes.
    store.updateStatus(SID, 'running');

    await load([prompt, toolUse, { type: 'user_message', text: 'And the linter', uuid: 'u2' }], IDLE_TURN);

    expect(messageStore.getIsRunning(SID)).toBe(false);
  });

  const done = { type: 'result', subtype: 'success', isError: false };
  const reply = { type: 'assistant_text', text: 'Done', uuid: 'a9' };
  const second = { type: 'user_message', text: 'And the linter', uuid: 'u2' };

  it('keeps a prompt waiting through a remount after a render error, and drops it once the thread is closed or deleted', async () => {
    const first = await load([prompt, done], IDLE_TURN);
    messageStore.addUserMessage(SID, 'And the linter');
    // A render error: the boundary takes the pane down while the thread
    // runs on, and puts it back. Main hasn't logged the prompt yet.
    first.unmount();
    live = undefined;
    expect(messageStore.isAwaitingResponse(SID)).toBe(true);
    const remounted = await load([prompt, done], IDLE_TURN);
    expect(messageStore.getIsRunning(SID)).toBe(true);

    // Closed: its row stops, then its pane goes.
    store.updateStatus(SID, 'stopped');
    remounted.unmount();
    live = undefined;
    expect(messageStore.isAwaitingResponse(SID)).toBe(false);

    // Opened again, a prompt sent, then deleted: its row goes, then its pane.
    store.updateStatus(SID, 'running');
    const reopened = await load([prompt, done], IDLE_TURN);
    messageStore.addUserMessage(SID, 'And the linter');
    store.removeSession(SID);
    reopened.unmount();
    expect(messageStore.isAwaitingResponse(SID)).toBe(false);
  });

  it('comes back mid-turn after a render error without another one', async () => {
    const midTurn = { midTurn: true, pendingPromptIds: [], agentLive: true };
    const note = { type: 'assistant_text', text: 'Looking at the tests first', uuid: 'a1' };
    const first = await load([prompt, note], midTurn);
    // The pane comes back with the turn still drawn, then clears it to read
    // the history again.
    first.unmount();
    live = undefined;
    await load([prompt, note], midTurn);

    expect(messageStore.getIsRunning(SID)).toBe(true);
    expect(await screen.findByText('Looking at the tests first')).toBeInTheDocument();
  });

  it('does not stay working on a prompt whose turn main finished before it answered the page', async () => {
    const first = await load([prompt, done], IDLE_TURN);
    messageStore.addUserMessage(SID, 'And the linter');
    // The pane goes (a render error) and comes back after main ran the whole turn.
    first.unmount();
    live = undefined;

    await load([prompt, done, second, reply, done], IDLE_TURN);

    expect(messageStore.getIsRunning(SID)).toBe(false);
    expect(messageStore.isAwaitingResponse(SID)).toBe(false);
  });

  it('keeps a new thread working on its first prompt as its agent comes up, until the turn ends', async () => {
    store.sessions = [{ id: SID, branch: 'grove/x', repoPath: '/repo', status: 'starting' }] as never;
    messageStore.addUserMessage(SID, 'Add a hello world test');
    await load([{ type: 'status', message: 'Creating worktree…' }], IDLE_TURN);
    expect(messageStore.getIsReady(SID)).toBe(false);

    // Its agent is up: the row turns 'running' (a folder thread's when main
    // confirms it, a worktree thread's just before system_init).
    store.updateStatus(SID, 'running');
    flushSync();
    expect(messageStore.getIsReady(SID)).toBe(true);
    expect(messageStore.getIsRunning(SID)).toBe(true);
    live!({ type: 'system_init', sessionId: 'p', model: 'm', tools: [] });
    expect(messageStore.getIsRunning(SID)).toBe(true);

    live!({ type: 'user_message', text: 'Add a hello world test', uuid: 'u1' });
    live!(reply);
    live!(done);
    expect(messageStore.getIsRunning(SID)).toBe(false);
  });

  it('settles a tool call an earlier turn left cut off, while main says a later one runs', async () => {
    await load([prompt, toolUse, { type: 'process_exit' }, second], { midTurn: true, pendingPromptIds: [], agentLive: true });

    const call = messageStore.getMessages(SID).find((m) => m.kind === 'tool_call');
    expect(call).toMatchObject({ toolUseId: 'tu-1', pending: false });
    expect(messageStore.getIsRunning(SID)).toBe(true);
  });

  describe('background tasks', () => {
    const devServer = [
      prompt,
      { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm run dev', run_in_background: true }, toolUseId: 'tu-1', uuid: 'a1' },
      { type: 'task_started', taskId: 'bg-1', toolUseId: 'tu-1', description: 'npm run dev', taskType: 'local_bash' },
      { type: 'tool_result', toolUseId: 'tu-1', content: 'Running in the background' },
      done,
    ];

    it('keeps one a live agent runs between turns listed through a reload', async () => {
      await load(devServer, { midTurn: false, pendingPromptIds: [], agentLive: true });

      expect(messageStore.getIsRunning(SID)).toBe(false);
      expect(backgroundTaskStore.get(SID)).toEqual([expect.objectContaining({ taskId: 'bg-1', status: 'running' })]);
    });

    it('drops those of an agent that is gone', async () => {
      await load(devServer, IDLE_TURN);

      expect(backgroundTaskStore.get(SID)).toEqual([]);
    });

    it("takes main's list of the live agent's shells, which the page may not reach back to", async () => {
      const listed = { taskId: 'bg-1', taskType: 'local_bash', description: 'npm run dev' };
      await load([prompt, done], { midTurn: false, pendingPromptIds: [], agentLive: true, backgroundTasks: [listed] });
      expect(backgroundTaskStore.runningShells(SID)).toEqual([listed]);
    });

    it("leaves out shells the page listed that main says aren't running any more", async () => {
      const level = { type: 'background_tasks_changed', tasks: [{ taskId: 'bg-1', taskType: 'local_bash', description: 'npm run dev' }] };
      await load([...devServer, level], { midTurn: false, pendingPromptIds: [], agentLive: true });
      expect(backgroundTaskStore.runningShells(SID)).toEqual([]);
    });
  });
});
