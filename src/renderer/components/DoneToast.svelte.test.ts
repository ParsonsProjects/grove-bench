import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import DoneToast from './DoneToast.svelte';
import { store } from '../stores/sessions.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { threadActionsStore, type Finished, type ThreadBefore } from '../stores/threadActions.svelte.js';

const thread = (id = 's1', over: Partial<ThreadBefore> = {}): ThreadBefore =>
  ({ id, label: 'Fix the login', wasOpen: true, wasUnread: false, snoozedUntil: null, ...over });
const done = (): Finished => ({ what: 'Done with', threads: [thread()] });
const undo = () => fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  threadActionsStore.finished = null;
  store.sessions = [];
  store.activeSessionId = null;
  store.deferredResume = {};
  store.needsAttention = {};
  snoozeStore.resetForTests();
});

describe('DoneToast', () => {
  it('opens the thread again on Undo', async () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    threadActionsStore.finished = done();
    render(DoneToast);
    expect(screen.getByRole('status')).toHaveTextContent('Done with Fix the login');
    // By itself, so one in a right-to-left script is cut off at its end.
    expect(screen.getByText('Fix the login')).toHaveAttribute('dir', 'auto');
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(store.activeSessionId).toBe('s1');
    expect(threadActionsStore.finished).toBeNull();
  });

  it('opens nothing when the thread was deleted meanwhile', async () => {
    threadActionsStore.finished = done();
    render(DoneToast);
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(store.activeSessionId).toBeNull();
  });

  it('names the shortcut that does the same, and goes once that was used', () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    threadActionsStore.finished = done();
    render(DoneToast);
    expect(screen.getByText('Ctrl+Shift+T')).toBeInTheDocument();
    store.activeSessionId = 's1';
    flushSync();
    expect(threadActionsStore.finished).toBeNull();
  });

  it('takes the snooze back on Undo, and opens the thread only if it was open', async () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'running' }] as never;
    for (const wasOpen of [false, true]) {
      snoozeStore.resetForTests({ s1: 5 }, true);
      threadActionsStore.finished = { what: 'Snoozed', threads: [thread('s1', { wasOpen, wasUnread: true })], until: 5 };
      render(DoneToast);
      expect(screen.getByRole('status')).toHaveTextContent('Snoozed Fix the login');
      expect(screen.queryByText('Ctrl+Shift+T')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      expect(snoozeStore.has('s1')).toBe(false);
      expect(store.activeSessionId).toBe(wasOpen ? 's1' : null);
      // Unread again, unless Undo opened it.
      expect(store.needsAttention).toEqual(wasOpen ? {} : { s1: true });
      store.needsAttention = {};
      cleanup();
    }
    snoozeStore.resetForTests();
  });

  it('puts a closed thread back on the list without opening it, unread and snoozed if it was', async () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    store.pushRecentlyClosed('s1');
    snoozeStore.resetForTests({}, true);
    threadActionsStore.finished = { what: 'Closed', threads: [thread('s1', { wasOpen: false, wasUnread: true, snoozedUntil: 5 })] };
    render(DoneToast);
    expect(screen.getByRole('status')).toHaveTextContent('Closed Fix the login');
    // Which would open it.
    expect(screen.queryByText('Ctrl+Shift+T')).toBeNull();
    await undo();
    expect(store.isOpenTab(store.sessions[0])).toBe(true);
    expect(store.activeSessionId).toBeNull();
    expect(store.needsAttention).toEqual({ s1: true });
    expect(snoozeStore.until('s1')).toBe(5);
    // Not the next that Ctrl+Shift+T reopens.
    expect(store.popRecentlyClosed()).toBeNull();
  });

  it('brings back every thread closed together, and opens the one that was open', async () => {
    store.sessions = ['s1', 's2', 's3'].map((id) => ({ id, branch: id, repoPath: '/repo', status: 'stopped' })) as never;
    threadActionsStore.finished = { what: 'Closed', threads: [thread('s1', { wasOpen: false }), thread('s2'), thread('gone', { wasOpen: false })] };
    render(DoneToast);
    expect(screen.getByRole('status')).toHaveTextContent('Closed 3 threads');
    await undo();
    expect(store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id)).toEqual(['s1', 's2']);
    expect(store.activeSessionId).toBe('s2');
  });

  it('waits while the keyboard is on Undo', () => {
    vi.useFakeTimers();
    threadActionsStore.finished = done();
    render(DoneToast);
    screen.getByRole('button', { name: 'Undo' }).focus();
    vi.advanceTimersByTime(20_000);
    flushSync();
    expect(threadActionsStore.finished).not.toBeNull();
  });

  it('goes by itself', () => {
    vi.useFakeTimers();
    threadActionsStore.finished = done();
    render(DoneToast);
    vi.advanceTimersByTime(8000);
    flushSync();
    expect(threadActionsStore.finished).toBeNull();
  });
});
