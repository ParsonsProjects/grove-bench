import { describe, it, expect, afterEach } from 'vitest';
import { sessionSpriteState, threadWaitsForYou } from './session-sprite-state.js';
import { store } from '../stores/sessions.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';

afterEach(() => {
  store.needsAttention = {};
  store.deferredResume = {};
  messageStore.setIsRunning('s1', false);
  messageStore.messagesBySession = {};
  messageStore.queuedBySession = {};
  messageStore.queuePausedBySession = {};
  sessionPreviewStore.previews = {};
  store.sessions = [];
});

describe('sessionSpriteState', () => {
  it('follows the conversation status', () => {
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('ready');
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('stopped');
    expect(sessionSpriteState({ id: 's1', status: 'sleeping' })).toBe('sleeping');
  });

  it('shows a tab restored at startup as sleeping, not closed', () => {
    store.deferResume('s1');
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('sleeping');
  });

  it('shows a running turn and an unread one', () => {
    messageStore.setIsRunning('s1', true);
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('working');
    messageStore.setIsRunning('s1', false);
    store.needsAttention = { s1: true };
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('unread');
  });

  it('shows a failed turn as an error, seen or not, until another runs', () => {
    const failed = [
      { kind: 'user', id: 'u1', text: 'go' },
      { kind: 'result', id: 'r1', subtype: 'error_during_execution', isError: true, errors: ['529 Overloaded'] },
    ];
    messageStore.messagesBySession = { s1: failed } as never;
    store.needsAttention = { s1: true };
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('error');
    // Opened, then put to sleep: it still failed.
    store.needsAttention = {};
    expect(sessionSpriteState({ id: 's1', status: 'sleeping' })).toBe('error');
    // Closed: dealt with.
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('stopped');

    messageStore.messagesBySession = { s1: [...failed, { kind: 'user', id: 'u2', text: 'again' }] } as never;
    messageStore.setIsRunning('s1', true);
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('working');
    messageStore.setIsRunning('s1', false);
    expect(sessionSpriteState({ id: 's1', status: 'running' })).toBe('ready');
  });

  it('shows a failed turn after a restart too, before the thread is opened', () => {
    sessionPreviewStore.previews = { s1: { firstPrompt: 'go', lastText: 'On it', failed: true } };
    store.deferResume('s1');
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('error');
    // Once its messages are here, they say.
    messageStore.messagesBySession = { s1: [{ kind: 'user', id: 'u1', text: 'again' }] } as never;
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('sleeping');
    messageStore.messagesBySession = {};
    store.deferredResume = {};
    expect(sessionSpriteState({ id: 's1', status: 'stopped' })).toBe('stopped');
  });

  it("waits for you while a new thread's first message hasn't gone, until it is closed", () => {
    const first = { id: 'first-s1', displayText: 'fix it', outgoing: 'fix it', first: true };
    messageStore.queuedBySession = { s1: [first] };
    messageStore.queuePausedBySession = { s1: true };
    store.sessions = [{ id: 's1', branch: 'a', repoPath: '/r', status: 'stopped' }] as never;
    const look = () => [sessionSpriteState(store.sessions[0]), threadWaitsForYou('s1')];
    expect(look()).toEqual(['stopped', false]);
    store.deferResume('s1');
    expect(look()).toEqual(['permission', true]);
    // A message of yours went ahead of it: at work.
    messageStore.setIsRunning('s1', true);
    expect(look()).toEqual(['working', false]);
    messageStore.setIsRunning('s1', false);
    // Any other queue a restart paused waits quietly.
    messageStore.queuedBySession = { s1: [{ ...first, first: undefined }] };
    expect(look()).toEqual(['sleeping', false]);
  });

  it('shows a removal in progress over everything else', () => {
    expect(sessionSpriteState({ id: 's1', status: 'running' }, true)).toBe('removing');
  });
});
