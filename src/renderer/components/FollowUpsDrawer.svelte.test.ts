import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';

import FollowUpsDrawer from './FollowUpsDrawer.svelte';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { FollowUp } from '../../shared/follow-ups.js';

// bits-ui scrolls the highlighted option into view; jsdom has no layout.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

function fu(extra: Partial<FollowUp> = {}): FollowUp {
  return { id: 'a1b2c3', repoPath: '/repo-a', title: 'Add tests for refresh', details: 'Cover the expired token path.', createdAt: Date.now(), ...extra };
}

beforeEach(() => {
  followUpsStore.list = [];
  followUpsStore.ready = true;
  followUpsStore.loadFailed = false;
  followUpsStore.copies = [];
  followUpsStore.notice = null;
  followUpsStore.expanded = new Set();
  followUpsStore.unfolded = new Set();
  followUpsStore.showEnded = new Set();
  followUpsStore.collapsed = new Set();
  followUpsStore.scrollTop = 0;
  followUpsStore.drawerOpen = true;
  store.repos = ['/repo-a', '/repo-b'];
  store.sessions = [];
  store.activeSessionId = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  followUpsStore.drawerOpen = false;
  store.repos = [];
});

describe('FollowUpsDrawer', () => {
  it('lists open ones highest priority first, and changes one from its card', async () => {
    followUpsStore.list = [
      fu({ id: 'aaaaaa', title: 'Tidy names', priority: 'low' }),
      fu({ id: 'bbbbbb', title: 'Add tests' }),
      fu({ id: 'cccccc', title: 'Fix token check', priority: 'high' }),
    ];
    render(FollowUpsDrawer);
    const titles = screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(titles).toEqual(['Fix token check', 'Add tests', 'Tidy names']);

    const trigger = screen.getByRole('combobox', { name: /Priority of Add tests: Normal/ });
    // jsdom has no pointer capture, so pick from the keyboard.
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    const option = await screen.findByRole('option', { name: 'Low' });
    option.focus();
    await fireEvent.pointerMove(option);
    await fireEvent.keyDown(document.activeElement ?? option, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.setFollowUpPriority).toHaveBeenCalledWith('bbbbbb', 'low'));
  });

  it('renders nothing when the drawer is closed', () => {
    followUpsStore.drawerOpen = false;
    render(FollowUpsDrawer);
    expect(screen.queryByRole('complementary', { name: 'Follow-ups' })).not.toBeInTheDocument();
  });

  it("doesn't offer to start one whose thread is still being made", () => {
    followUpsStore.list = [fu(), fu({ id: 'bbbbbb', title: 'Other' })];
    vi.spyOn(draftStore, 'isStarting').mockImplementation((id) => id === 'a1b2c3');
    render(FollowUpsDrawer);
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start thread' })).toBeEnabled();
  });

  it('says what follow-ups are when there are none', () => {
    render(FollowUpsDrawer);
    expect(screen.getByText(/No follow-ups yet/)).toBeInTheDocument();
  });

  it("says where the copy of a file it couldn't read in full is, until dismissed", async () => {
    mockGroveBench.listFollowUps.mockResolvedValueOnce([fu()]);
    mockGroveBench.getFollowUpsCopies.mockResolvedValueOnce(['C:\\Data\\follow-ups-copy-1a2b3c4d.json']);
    followUpsStore.ready = false;
    await followUpsStore.load(0);
    render(FollowUpsDrawer);
    expect(await screen.findByText(/C:\\Data\\follow-ups-copy-1a2b3c4d\.json/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(mockGroveBench.openFollowUpsCopy).toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockGroveBench.dismissFollowUpsCopies).toHaveBeenCalled();
    expect(screen.queryByText(/follow-ups-copy/)).toBeNull();
  });

  it('says it is loading until the list has been read', () => {
    followUpsStore.ready = false;
    render(FollowUpsDrawer);
    expect(screen.getByText(/Loading follow-ups/)).toBeInTheDocument();
  });

  it('shows each open one with its details and the thread that added it, which it can open', async () => {
    store.sessions = [{ id: 's1', branch: 'claude/login', repoPath: '/repo-a', status: 'running', displayName: 'Fix login' }];
    followUpsStore.list = [fu({ fromSessionId: 's1', fromLabel: 'Fix login' })];
    render(FollowUpsDrawer);
    const card = screen.getByRole('article', { name: 'Add tests for refresh' });
    expect(within(card).getByText('Cover the expired token path.')).toBeInTheDocument();
    await fireEvent.click(within(card).getByRole('button', { name: 'Fix login' }));
    expect(store.activeSessionId).toBe('s1');
    expect(followUpsStore.drawerOpen).toBe(false);
  });

  it("names a deleted thread it came from without a link", () => {
    followUpsStore.list = [fu({ fromSessionId: 'gone', fromLabel: 'Old thread' })];
    render(FollowUpsDrawer);
    expect(screen.getByText(/from Old thread/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Old thread' })).not.toBeInTheDocument();
  });

  it('starts a thread from one by filling the New thread draft', async () => {
    const open = vi.spyOn(draftStore, 'openFollowUp').mockReturnValue(true);
    const f = fu();
    followUpsStore.list = [f];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Start thread' }));
    expect(open).toHaveBeenCalledWith(f);
  });

  it("says so when you're already writing a new thread, still after moving to another dock", async () => {
    vi.spyOn(draftStore, 'openFollowUp').mockReturnValue(false);
    followUpsStore.list = [fu({ details: 'x'.repeat(300) })];
    const first = render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start thread' }));
    // Showing the draft moves the drawer from the thread's dock to the
    // landing's: it mounts again there.
    first.unmount();
    render(FollowUpsDrawer);
    expect(screen.getByText(/already writing a new thread/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });

  it("offers to try again when the list couldn't be read", async () => {
    const load = vi.spyOn(followUpsStore, 'load').mockResolvedValue();
    followUpsStore.ready = false;
    followUpsStore.loadFailed = true;
    render(FollowUpsDrawer);
    expect(screen.queryByText(/Loading follow-ups/)).not.toBeInTheDocument();
    expect(screen.getByText(/Couldn't read your follow-ups/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(load).toHaveBeenCalled();
  });

  it("won't start one whose project was removed", async () => {
    const open = vi.spyOn(draftStore, 'openFollowUp');
    followUpsStore.list = [fu({ repoPath: '/removed' })];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Start thread' }));
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText(/project was removed/)).toBeInTheDocument();
  });

  it('shows one a thread is working on as two lines, after the ones not started, and in full when its title is clicked', async () => {
    store.sessions = [{ id: 's2', branch: 'claude/tests', repoPath: '/repo-a', status: 'running', displayName: 'Refresh tests' }];
    followUpsStore.list = [
      fu({ startedSessionIds: ['s2'], priority: 'high' }),
      fu({ id: 'dddddd', title: 'Not started', priority: 'low' }),
    ];
    render(FollowUpsDrawer);
    const titles = screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(titles).toEqual(['Not started', 'Add tests for refresh, in progress']);
    const small = screen.getByRole('article', { name: 'Add tests for refresh, in progress' });
    expect(within(small).getByText(/In progress in/)).toBeInTheDocument();
    expect(within(small).queryByText('Cover the expired token path.')).not.toBeInTheDocument();
    expect(within(small).queryByRole('button', { name: 'Start another' })).not.toBeInTheDocument();

    await fireEvent.click(within(small).getByRole('button', { name: 'Add tests for refresh' }));
    const full = screen.getByRole('article', { name: 'Add tests for refresh' });
    expect(within(full).getByText('Cover the expired token path.')).toBeInTheDocument();
    expect(within(full).getByText(/Started in/)).toBeInTheDocument();
    expect(within(full).getByRole('button', { name: 'Start another' })).toBeInTheDocument();
    await fireEvent.click(within(full).getByRole('button', { name: 'Show less of Add tests for refresh' }));
    const again = screen.getByRole('article', { name: 'Add tests for refresh, in progress' });

    await fireEvent.click(within(again).getByRole('button', { name: 'Refresh tests' }));
    expect(store.activeSessionId).toBe('s2');
  });

  it('puts one back with the others once its thread is closed, and not before', async () => {
    store.sessions = [
      { id: 's1', branch: 'claude/a', repoPath: '/repo-a', status: 'running', displayName: 'First try' },
      { id: 's2', branch: 'claude/b', repoPath: '/repo-a', status: 'stopped', displayName: 'Second try' },
    ];
    followUpsStore.list = [fu({ startedSessionIds: ['s1', 's2'] })];
    render(FollowUpsDrawer);
    // The newest is closed, but the one before it is still at work.
    const small = screen.getByRole('article', { name: 'Add tests for refresh, in progress' });
    expect(within(small).getByRole('button', { name: 'First try' })).toBeInTheDocument();

    store.updateStatus('s1', 'stopped');
    const whole = await screen.findByRole('article', { name: 'Add tests for refresh' });
    expect(within(whole).getByText('Started before: its thread was closed before the work was done')).toBeInTheDocument();

    // Open and asleep, as after a restart, is open.
    store.deferResume('s2');
    try {
      const again = await screen.findByRole('article', { name: 'Add tests for refresh, in progress' });
      expect(within(again).getByRole('button', { name: 'Second try' })).toBeInTheDocument();
    } finally {
      store.deferredResume = {};
    }
  });

  it('marks done or closes one a thread is working on from its two lines', async () => {
    const setDone = vi.spyOn(followUpsStore, 'setDone').mockResolvedValue();
    const close = vi.spyOn(followUpsStore, 'close').mockResolvedValue();
    store.sessions = [{ id: 's2', branch: 'claude/tests', repoPath: '/repo-a', status: 'running', displayName: 'Refresh tests' }];
    followUpsStore.list = [fu({ startedSessionIds: ['s2'] })];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Mark Add tests for refresh done' }));
    expect(setDone).toHaveBeenCalledWith('a1b2c3', true);
    await fireEvent.click(screen.getByRole('button', { name: 'Close follow-up Add tests for refresh' }));
    expect(close).toHaveBeenCalledWith('a1b2c3');
  });

  it("shows one whose thread was closed as a whole card, saying it was started before, as the board does", () => {
    followUpsStore.list = [fu({ startedSessionIds: ['gone'] })];
    render(FollowUpsDrawer);
    const card = screen.getByRole('article', { name: 'Add tests for refresh' });
    expect(within(card).getByText(/Started before/)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Start another' })).toBeInTheDocument();
  });

  it('says the chevron of a whole in-progress card folds it', async () => {
    store.sessions = [{ id: 's2', branch: 'claude/tests', repoPath: '/repo-a', status: 'running', displayName: 'Refresh tests' }];
    followUpsStore.list = [fu({ startedSessionIds: ['s2'] })];
    render(FollowUpsDrawer);
    expect(screen.getByRole('button', { name: 'Add tests for refresh' })).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(screen.getByRole('button', { name: 'Add tests for refresh' }));
    expect(screen.getByRole('button', { name: 'Show less of Add tests for refresh' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('names the project one came from, with or without its thread', () => {
    followUpsStore.list = [
      fu({ fromLabel: 'Web work', fromRepoPath: '/repo-b' }),
      fu({ id: 'eeeeee', title: 'No thread name', fromRepoPath: '/repo-b' }),
    ];
    render(FollowUpsDrawer);
    expect(within(screen.getByRole('article', { name: 'Add tests for refresh' })).getByText(/from Web work in repo-b/)).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'No thread name' })).getByText(/from project repo-b/)).toBeInTheDocument();
  });

  it('marks one done, and shows what went wrong when it fails', async () => {
    const setDone = vi.spyOn(followUpsStore, 'setDone').mockRejectedValueOnce(new Error("Error invoking remote method 'followUps:setDone': Error: Couldn't read them"));
    followUpsStore.list = [fu()];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(setDone).toHaveBeenCalledWith('a1b2c3', true);
    expect(await screen.findByText("Couldn't read them")).toBeInTheDocument();
  });

  it('closes one without doing it', async () => {
    const close = vi.spyOn(followUpsStore, 'close').mockResolvedValue();
    followUpsStore.list = [fu()];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Close follow-up Add tests for refresh' }));
    expect(close).toHaveBeenCalledWith('a1b2c3');
  });

  it('asks before it deletes one, and keeps the keyboard in the list', async () => {
    const remove = vi.spyOn(followUpsStore, 'remove').mockImplementation(async () => { followUpsStore.list = []; });
    followUpsStore.list = [fu()];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(remove).not.toHaveBeenCalled();
    const keep = screen.getByRole('button', { name: 'Keep it' });
    await waitFor(() => expect(keep).toHaveFocus());

    // Esc answers the question, and leaves the list open.
    await fireEvent.keyDown(keep, { key: 'Escape' });
    expect(followUpsStore.drawerOpen).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus());

    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const sure = screen.getByRole('button', { name: 'Delete Add tests for refresh for good' });
    sure.focus();
    await fireEvent.click(sure);
    expect(remove).toHaveBeenCalledWith('a1b2c3');
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Follow-ups' })).toContainElement(document.activeElement as HTMLElement));
  });

  it('goes to the next one when one is done, and to its heading button when one folds', async () => {
    store.sessions = [{ id: 's9', branch: 'b9', repoPath: '/repo-a', status: 'running' }] as any;
    followUpsStore.list = [fu({ id: 'aaaaaa' }), fu({ id: 'bbbbbb' }), fu({ id: 'cccccc', startedSessionIds: ['s9'] })];
    vi.spyOn(followUpsStore, 'setDone').mockImplementation(async (id) => {
      followUpsStore.list = followUpsStore.list.map((f) => (f.id === id ? { ...f, doneAt: 1 } : f));
    });
    render(FollowUpsDrawer);
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-follow-up="${id}"]`)!;
    const done = within(card('aaaaaa')).getByRole('button', { name: 'Done' });
    done.focus();
    await fireEvent.click(done);
    await waitFor(() => expect(card('bbbbbb')).toHaveFocus());

    for (const name of ['Add tests for refresh', 'Show less of Add tests for refresh']) {
      const toggle = within(card('cccccc')).getByRole('button', { name });
      toggle.focus();
      await fireEvent.click(toggle);
      await waitFor(() => expect(card('cccccc').querySelector('[data-fold]')).toHaveFocus());
      expect(toggle).not.toBeInTheDocument();
    }
  });

  it('leaves Esc to an open priority list', async () => {
    followUpsStore.list = [fu()];
    render(FollowUpsDrawer);
    const trigger = screen.getByRole('combobox', { name: /Priority of/ });
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await screen.findByRole('option', { name: 'Low' });
    await fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(followUpsStore.drawerOpen).toBe(true);
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
    await fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(followUpsStore.drawerOpen).toBe(false);
  });

  it('puts the keyboard on the one it was opened to show, once', async () => {
    followUpsStore.list = [fu({ id: 'aaaaaa' }), fu({ id: 'bbbbbb' })];
    followUpsStore.reveal('bbbbbb');
    const { unmount } = render(FollowUpsDrawer);
    await waitFor(() => expect(document.querySelector('[data-follow-up="bbbbbb"]')).toHaveFocus());
    // Moved to another thread's dock: the keyboard is elsewhere by then.
    unmount();
    const other = document.body.appendChild(document.createElement('button'));
    try {
      other.focus();
      render(FollowUpsDrawer);
      await new Promise((r) => setTimeout(r, 0));
      expect(other).toHaveFocus();
    } finally {
      other.remove();
    }
  });

  it('gives the keyboard back when it closes', async () => {
    const before = document.createElement('button');
    document.body.append(before);
    try {
      followUpsStore.toggleDrawer(false);
      render(FollowUpsDrawer);
      before.focus();
      followUpsStore.toggleDrawer(true);
      await waitFor(() => expect(before).not.toHaveFocus());
      await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(followUpsStore.drawerOpen).toBe(false);
      await waitFor(() => expect(before).toHaveFocus());
    } finally {
      before.remove();
    }
  });

  it('keeps done ones folded away until asked, and can open one again', async () => {
    const setDone = vi.spyOn(followUpsStore, 'setDone').mockResolvedValue();
    followUpsStore.list = [fu({ doneAt: Date.now(), doneNote: 'Added three tests', doneBranch: 'claude/tests' })];
    render(FollowUpsDrawer);
    expect(screen.getByText('Nothing open.')).toBeInTheDocument();
    expect(screen.queryByText('Added three tests')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Show done (1)' }));
    expect(screen.getByText('Added three tests')).toBeInTheDocument();
    expect(screen.getByText(/on branch claude\/tests/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(setDone).toHaveBeenCalledWith('a1b2c3', false);
  });

  it('keeps closed ones with done ones, saying which is which and why one was closed', async () => {
    const setDone = vi.spyOn(followUpsStore, 'setDone').mockResolvedValue();
    store.sessions = [{ id: 's3', branch: 'claude/auth', repoPath: '/repo-a', status: 'stopped', displayName: 'Auth work' }];
    followUpsStore.list = [
      fu({ id: 'aaaaaa', title: 'Finished', doneAt: Date.now() - 1000 }),
      fu({ id: 'bbbbbb', title: 'Dropped', closedAt: Date.now(), closedBySessionId: 's3', closeReason: 'Fixed upstream' }),
    ];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Show done and closed (2)' }));
    const closed = screen.getByRole('article', { name: 'Dropped, closed' });
    expect(within(closed).getByText(/Closed/)).toBeInTheDocument();
    expect(within(closed).getByText('Fixed upstream')).toBeInTheDocument();
    expect(within(closed).queryByText(/on branch/)).not.toBeInTheDocument();
    expect(within(closed).getByRole('button', { name: 'Auth work' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Finished, done' })).toBeInTheDocument();
    await fireEvent.click(within(closed).getByRole('button', { name: 'Reopen' }));
    expect(setDone).toHaveBeenCalledWith('bbbbbb', false);
    expect(screen.getByRole('button', { name: 'Hide done and closed' })).toBeInTheDocument();
  });

  it("names the branch it was finished on, unless the thread's link already does", async () => {
    store.sessions = [
      { id: 's3', branch: 'claude/auth', repoPath: '/repo-a', status: 'stopped', displayName: 'Auth work' },
      { id: 's4', branch: 'claude/tidy', repoPath: '/repo-a', status: 'stopped' },
    ];
    followUpsStore.list = [
      fu({ id: 'aaaaaa', title: 'Named thread', doneAt: Date.now(), doneBySessionId: 's3', doneBranch: 'claude/auth' }),
      fu({ id: 'bbbbbb', title: 'Unnamed thread', closedAt: Date.now(), closedBySessionId: 's4', closedBranch: 'claude/tidy' }),
      fu({ id: 'cccccc', title: 'Thread gone', doneAt: Date.now(), doneBySessionId: 's-gone', doneBranch: 'claude/old' }),
    ];
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'Show done and closed (3)' }));
    expect(within(screen.getByRole('article', { name: 'Named thread, done' })).getByText(/on branch claude\/auth/)).toBeInTheDocument();
    const unnamed = screen.getByRole('article', { name: 'Unnamed thread, closed' });
    expect(within(unnamed).queryByText(/on branch/)).not.toBeInTheDocument();
    expect(within(unnamed).getByRole('button', { name: 'claude/tidy' })).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Thread gone, done' })).getByText(/on branch claude\/old/)).toBeInTheDocument();
  });

  it('says "closed" when every one of them was closed', () => {
    followUpsStore.list = [fu({ closedAt: Date.now() })];
    render(FollowUpsDrawer);
    expect(screen.getByRole('button', { name: 'Show closed (1)' })).toBeInTheDocument();
  });

  it('folds a project down to its heading, saying how many are in progress', async () => {
    store.sessions = [{ id: 's2', branch: 'claude/tests', repoPath: '/repo-a', status: 'running', displayName: 'Refresh tests' }];
    followUpsStore.list = [
      fu(),
      fu({ id: 'bbbbbb', title: 'Being done', startedSessionIds: ['s2'] }),
      fu({ id: 'cccccc', repoPath: '/repo-b', title: 'Other project' }),
    ];
    render(FollowUpsDrawer);
    const heading = screen.getByRole('button', { name: /repo-a/ });
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    await fireEvent.click(heading);
    expect(heading).toHaveAttribute('aria-expanded', 'false');
    expect(mockGroveBench.setCollapsedFollowUpProjects).toHaveBeenLastCalledWith(['/repo-a']);
    expect(screen.queryByRole('article', { name: 'Add tests for refresh' })).not.toBeInTheDocument();
    expect(within(heading).getByText('1 in progress')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Other project' })).toBeInTheDocument();
    await fireEvent.click(heading);
    expect(screen.getByRole('article', { name: 'Add tests for refresh' })).toBeInTheDocument();
  });

  it('opens where the list was scrolled to when it closed', async () => {
    followUpsStore.list = [fu()];
    const first = render(FollowUpsDrawer);
    const list = first.container.querySelector<HTMLElement>('aside > .overflow-y-auto')!;
    list.scrollTop = 140;
    await fireEvent.scroll(list);
    expect(followUpsStore.scrollTop).toBe(140);
    first.unmount();
    const again = render(FollowUpsDrawer);
    expect(again.container.querySelector<HTMLElement>('aside > .overflow-y-auto')!.scrollTop).toBe(140);
  });

  it('takes the second of two quick clicks for the same one, not the next that moved up', async () => {
    mockGroveBench.setFollowUpDone.mockClear();
    mockGroveBench.closeFollowUp.mockClear();
    followUpsStore.list = [fu()];
    render(FollowUpsDrawer);
    for (const name of ['Done', 'Close follow-up Add tests for refresh']) {
      await fireEvent.click(screen.getByRole('button', { name }), { detail: 1 });
      await fireEvent.click(screen.getByRole('button', { name }), { detail: 2 });
    }
    expect(mockGroveBench.setFollowUpDone).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.closeFollowUp).toHaveBeenCalledTimes(1);
  });

  it('closes on Esc', async () => {
    render(FollowUpsDrawer);
    await fireEvent.keyDown(screen.getByRole('complementary', { name: 'Follow-ups' }), { key: 'Escape' });
    expect(followUpsStore.drawerOpen).toBe(false);
  });
});

describe('FollowUpsDrawer: adding one by hand', () => {
  afterEach(() => {
    followUpsStore.closeAdd();
  });

  it('opens the New follow-up dialog in the project on screen', async () => {
    store.sessions = [{ id: 's1', branch: 'feat', repoPath: '/repo-b', status: 'running' }] as any;
    store.activeSessionId = 's1';
    render(FollowUpsDrawer);
    await fireEvent.click(screen.getByRole('button', { name: 'New follow-up' }));
    expect(followUpsStore.addingIn).toEqual({ repoPath: '/repo-b' });
  });

  it('says how to add one in the empty list', () => {
    render(FollowUpsDrawer);
    expect(screen.getByText(/To add one yourself, click/)).toBeInTheDocument();
  });
});

describe('FollowUpsDrawer: showing one follow-up', () => {
  it('marks the follow-up it was opened to show, done ones included', () => {
    followUpsStore.list = [fu({ id: 'aa0001', title: 'Open one' }), fu({ id: 'aa0002', title: 'Finished one', doneAt: Date.now() })];
    followUpsStore.drawerOpen = false;
    followUpsStore.reveal('aa0002');
    render(FollowUpsDrawer);
    const shown = screen.getByRole('article', { name: 'Finished one, done' });
    expect(shown).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('article', { name: 'Open one' })).not.toHaveAttribute('aria-current');
    followUpsStore.toggleDrawer(false);
  });
});
