import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { windowTitle } from './window-title.js';
import { boardStore } from '../stores/board.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';

describe('windowTitle', () => {
  beforeEach(() => {
    store.sessions = [{ id: 'a', branch: 'feat-a', displayName: 'Fix the login', repoPath: '/repo', status: 'running' }];
  });
  afterEach(() => {
    store.sessions = [];
    store.activeSessionId = null;
    boardStore.open = false;
    messageStore.setIsRunning('a', false);
  });

  it('is the app\'s name with nothing open', () => {
    expect(windowTitle(0)).toBe('Grove Bench');
    expect(windowTitle(2)).toBe('(2) Grove Bench');
  });

  it('names the open thread, with its state first when there is something to say', () => {
    store.activeSessionId = 'a';
    expect(windowTitle(0)).toBe('Fix the login · Grove Bench');
    messageStore.setIsRunning('a', true);
    expect(windowTitle(1)).toBe('(1) Working · Fix the login · Grove Bench');
    messageStore.setIsRunning('a', false);
    store.sessions = [{ ...store.sessions[0], status: 'error' }];
    expect(windowTitle(0)).toBe('Error · Fix the login · Grove Bench');
  });

  it('says when the board is open', () => {
    boardStore.open = true;
    expect(windowTitle(0)).toBe('Board · Grove Bench');
  });
});
