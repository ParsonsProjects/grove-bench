import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { endSnoozes } from './end-snoozes.js';

const NOW = 1_000_000;

beforeEach(() => {
  vi.clearAllMocks();
  store.sessions = [{ id: 'a', branch: 'a', repoPath: '/r', status: 'running', displayName: 'Thread A' }] as never;
  store.activeSessionId = null;
  store.needsAttention = {};
  snoozeStore.resetForTests({ a: NOW + 1 }, true);
});

afterEach(() => {
  store.sessions = [];
  store.activeSessionId = null;
  store.needsAttention = {};
  messageStore.isRunning = {};
  messageStore.messagesBySession = {};
  snoozeStore.resetForTests();
});

describe('endSnoozes', () => {
  it('leaves a quiet thread, or one at work, until it is due', () => {
    endSnoozes(NOW);
    messageStore.setIsRunning('a', true);
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(true);
  });

  it('brings one back when due, unread and with a notification', () => {
    endSnoozes(NOW + 1);
    expect(snoozeStore.has('a')).toBe(false);
    expect(store.needsAttention).toEqual({ a: true });
    expect(mockGroveBench.notify).toHaveBeenCalledWith({ kind: 'turn_complete', sessionId: 'a', title: 'Thread A', body: 'Back from snooze' });
  });

  it('says nothing of the thread on screen', () => {
    store.activeSessionId = 'a';
    endSnoozes(NOW + 1);
    expect(snoozeStore.has('a')).toBe(false);
    expect(store.needsAttention).toEqual({});
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('brings one back early when it has news', () => {
    store.markNeedsAttention('a');
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(false);
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('ends that of a closed thread, but not of one that only looks closed', () => {
    store.sessions = [{ ...store.sessions[0], status: 'stopped' }];
    store.openUnknown = true;
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(true);
    store.openUnknown = false;
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(false);
  });

  it('brings one back early when it failed', () => {
    store.sessions = [{ ...store.sessions[0], status: 'error' }];
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(false);
  });

  it('brings one back early when it asks something before its agent has started', () => {
    store.sessions = [{ ...store.sessions[0], status: 'starting' }];
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(true);
    messageStore.messagesBySession = { a: [{ kind: 'question', id: 'q1', questions: [{ question: 'Use them?' }], resolved: false }] } as never;
    endSnoozes(NOW);
    expect(snoozeStore.has('a')).toBe(false);
  });

  it('ends for a closed thread, without calling it unread', () => {
    store.sessions = [{ ...store.sessions[0], status: 'stopped' }];
    endSnoozes(NOW + 1);
    expect(snoozeStore.has('a')).toBe(false);
    expect(store.needsAttention).toEqual({});
  });

  it('keeps the snooze of a thread that did not load', () => {
    store.sessions = [];
    endSnoozes(NOW + 1);
    expect(snoozeStore.has('a')).toBe(true);
  });
});
