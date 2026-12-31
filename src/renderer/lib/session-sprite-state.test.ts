import { describe, it, expect, afterEach } from 'vitest';
import { sessionSpriteState } from './session-sprite-state.js';
import { store } from '../stores/sessions.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';

afterEach(() => {
  store.needsAttention = {};
  store.deferredResume = {};
  messageStore.setIsRunning('s1', false);
  messageStore.messagesBySession = {};
  sessionPreviewStore.previews = {};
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

  it('shows a removal in progress over everything else', () => {
    expect(sessionSpriteState({ id: 's1', status: 'running' }, true)).toBe('removing');
  });
});
