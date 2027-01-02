import { afterEach, describe, expect, it } from 'vitest';
import { store } from '../stores/sessions.svelte.js';
import { markNews, threadInView, windowBack, windowLeft } from './looking-at.js';

afterEach(() => {
  windowBack();
  store.activeSessionId = null;
  store.needsAttention = {};
});

describe('looking at a thread', () => {
  it('leaves the open thread read while the window is in front', () => {
    store.activeSessionId = 'open';
    expect(threadInView()).toBe('open');
    markNews('open');
    markNews('other');
    expect(store.needsAttention).toEqual({ other: true });
  });

  it('marks it unread while you are in another app, until you are back', () => {
    store.activeSessionId = 'open';
    windowLeft();
    expect(threadInView()).toBeNull();
    markNews('open');
    markNews('other');
    expect(store.needsAttention).toEqual({ open: true, other: true });
    windowBack();
    expect(store.needsAttention).toEqual({ other: true });
  });

  it('leaves it unread when you come back to another thread, from its notification', () => {
    store.activeSessionId = 'open';
    windowLeft();
    markNews('open');
    store.activeSessionId = 'clicked';
    windowBack();
    expect(store.needsAttention).toEqual({ open: true });
  });

  it('keeps a mark you set yourself', () => {
    store.activeSessionId = 'open';
    store.markNeedsAttention('open');
    windowLeft();
    markNews('open');
    windowBack();
    expect(store.needsAttention).toEqual({ open: true });
  });
});
