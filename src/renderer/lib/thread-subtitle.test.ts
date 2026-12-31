import { describe, it, expect, afterEach } from 'vitest';
import '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { threadSubtitle } from './thread-subtitle.js';

afterEach(() => {
  store.sessions = [];
  messageStore.messagesBySession = {};
  messageStore.queuedBySession = {};
  messageStore.queuePausedBySession = {};
});

describe('threadSubtitle', () => {
  const answered = [
    { kind: 'user', id: 'u1', text: 'Look at the login' },
    { kind: 'text', id: 't1', text: 'I looked at the login.', uuid: '' },
    { kind: 'result', id: 'r1', subtype: 'success', isError: false },
  ];

  it("says why an agent couldn't start, not what it last replied", () => {
    messageStore.messagesBySession = { s1: [...answered, { kind: 'error', id: 'e1', text: 'spawn claude ENOENT\n    at start' }] } as never;
    expect(threadSubtitle({ id: 's1', status: 'error' })).toEqual({ text: 'spawn claude ENOENT at start', tone: 'failed' });
    // Started again since: back to the last reply.
    expect(threadSubtitle({ id: 's1', status: 'running' })).toEqual({ text: 'I looked at the login.', tone: 'context' });
  });

  it("says that a new thread's first message is still here", () => {
    store.sessions = [{ id: 's1', branch: 'a', repoPath: '/r', status: 'running' }] as never;
    messageStore.queuedBySession = { s1: [{ id: 'first-s1', displayText: 'fix it', outgoing: 'fix it', first: true }] };
    messageStore.queuePausedBySession = { s1: true };
    expect(threadSubtitle({ id: 's1', status: 'running' })).toEqual({ text: "Your first message hasn't been sent", tone: 'waiting' });
  });

  it("says that it couldn't start when no error says why", () => {
    const failed = { text: "The agent couldn't start", tone: 'failed' };
    expect(threadSubtitle({ id: 's1', status: 'error' })).toEqual(failed);
    // An earlier turn's error isn't why.
    messageStore.messagesBySession = { s1: [{ kind: 'user', id: 'u0', text: 'Go' }, { kind: 'error', id: 'e0', text: '529 Overloaded' }, ...answered] } as never;
    expect(threadSubtitle({ id: 's1', status: 'error' })).toEqual(failed);
  });
});
