import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { threadCutOff } from './cut-off.js';

const setStatus = (status: string) => { store.sessions = [{ id: 'a', branch: 'a', repoPath: '/r', status }] as never; };

beforeEach(() => setStatus('stopped'));
afterEach(() => {
  store.sessions = [];
  store.deferredResume = {};
  sessionPreviewStore.previews = {};
  messageStore.destroySession('a');
});

describe('threadCutOff', () => {
  it('reads the preview of an open thread not loaded yet, but not of a closed one', () => {
    sessionPreviewStore.previews = { a: { firstPrompt: 'Go', lastText: '', cutOff: { reason: 'update', at: 5 } } };
    expect(threadCutOff('a')).toBeNull();
    store.deferResume('a');
    expect(threadCutOff('a')).toEqual({ reason: 'update', at: 5 });
  });

  it('asks nothing once the thread is closed, and again when it is opened', () => {
    messageStore.replayEvents('a', [{ type: 'user_message', text: 'Go' }, { type: 'turn_cut_off', reason: 'quit' }, { type: 'process_exit' }]);
    setStatus('running');
    expect(threadCutOff('a')).toEqual({ reason: 'quit' });
    setStatus('stopped');
    expect(threadCutOff('a')).toBeNull();
    // The notice in the thread, with its Continue and Dismiss, stays.
    expect(messageStore.openCutOff('a')).not.toBeNull();
    setStatus('running');
    expect(threadCutOff('a')).toEqual({ reason: 'quit' });
  });
});
