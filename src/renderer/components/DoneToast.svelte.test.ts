import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import DoneToast from './DoneToast.svelte';
import { store } from '../stores/sessions.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { threadActionsStore } from '../stores/threadActions.svelte.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  threadActionsStore.finished = null;
  store.sessions = [];
  store.activeSessionId = null;
});

describe('DoneToast', () => {
  it('opens the thread again on Undo', async () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    threadActionsStore.finished = { id: 's1', label: 'Fix the login' };
    render(DoneToast);
    expect(screen.getByText('Done with Fix the login')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(store.activeSessionId).toBe('s1');
    expect(threadActionsStore.finished).toBeNull();
  });

  it('opens nothing when the thread was deleted meanwhile', async () => {
    threadActionsStore.finished = { id: 's1', label: 'Fix the login' };
    render(DoneToast);
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(store.activeSessionId).toBeNull();
  });

  it('names the shortcut that does the same, and goes once that was used', () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'stopped' }] as never;
    threadActionsStore.finished = { id: 's1', label: 'Fix the login' };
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
      threadActionsStore.finished = { id: 's1', label: 'Fix the login', snoozed: { until: 5, wasOpen, wasUnread: true } };
      render(DoneToast);
      expect(screen.getByText('Snoozed Fix the login')).toBeInTheDocument();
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

  it('waits while the keyboard is on Undo', () => {
    vi.useFakeTimers();
    threadActionsStore.finished = { id: 's1', label: 'Fix the login' };
    render(DoneToast);
    screen.getByRole('button', { name: 'Undo' }).focus();
    vi.advanceTimersByTime(20_000);
    flushSync();
    expect(threadActionsStore.finished).not.toBeNull();
  });

  it('goes by itself', () => {
    vi.useFakeTimers();
    threadActionsStore.finished = { id: 's1', label: 'Fix the login' };
    render(DoneToast);
    vi.advanceTimersByTime(8000);
    flushSync();
    expect(threadActionsStore.finished).toBeNull();
  });
});
