import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import BackgroundStartToast from './BackgroundStartToast.svelte';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';

const row = (id: string, displayName: string) => ({ id, displayName, branch: id, repoPath: '/repo', status: 'running' });

afterEach(() => {
  cleanup();
  draftStore.startedOutOfSight = null;
  store.sessions = [];
  store.activeSessionId = null;
});

describe('BackgroundStartToast', () => {
  it('names the thread and opens it', async () => {
    store.sessions = [row('s1', 'Fix the login')] as never;
    draftStore.startedOutOfSight = { id: 's1' };
    render(BackgroundStartToast);
    expect(screen.getByRole('status')).toHaveTextContent('Started Fix the login in the background');
    await fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(store.activeSessionId).toBe('s1');
    expect(draftStore.startedOutOfSight).toBeNull();
  });

  it('goes once the thread is opened another way', () => {
    store.sessions = [row('s1', 'Fix the login')] as never;
    draftStore.startedOutOfSight = { id: 's1' };
    render(BackgroundStartToast);
    expect(screen.getByRole('status')).toBeInTheDocument();
    store.activeSessionId = 's1';
    flushSync();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
