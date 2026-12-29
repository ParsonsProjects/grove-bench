import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { NEEDS_ME_VIEW_ID, starterViews } from '../../shared/sidebar-views.js';
import { sidebarViewsStore } from '../stores/sidebarViews.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { goHomeOrNeedsMe, needsMeOrder, nextAfter, openFromNeedsMe, openNextAfterAnswer, openNextInNeedsMe, orderBeforeAnswer } from './needs-me.js';

const permission = (requestId: string, resolved = false) => ({
  kind: 'permission', id: `m-${requestId}`, requestId, toolName: 'Bash', toolInput: {}, toolUseId: `t-${requestId}`, resolved,
}) as ChatMessage;

const thread = (id: string, status = 'running', lastActiveAt = 1) => ({ id, branch: id, repoPath: '/a', status, createdAt: 1, lastActiveAt });

beforeEach(async () => {
  sidebarViewsStore.resetForTests();
  mockGroveBench.getSidebarViews.mockResolvedValue({ views: starterViews(), activeId: NEEDS_ME_VIEW_ID });
  mockGroveBench.getSidebarViewFolds.mockResolvedValue({});
  await sidebarViewsStore.load();
  // Newest first: a waits on a prompt, b too, c failed, d is working.
  store.sessions = [thread('a', 'running', 4), thread('b', 'running', 3), thread('c', 'error', 2), thread('d', 'running', 1)] as never;
  store.repos = ['/a'];
  messageStore.messagesBySession = { a: [permission('ra')], b: [permission('rb')] };
  store.activeSessionId = null;
});

afterEach(() => {
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  store.needsAttention = {};
  messageStore.messagesBySession = {};
  messageStore.viewModeBySession = {};
  messageStore.activeTabBySession = {};
  boardStore.open = false;
  pickedProjectStore.pick(null);
});

describe('the Needs me order', () => {
  it('lists the threads waiting on you and the failed ones, each once, and not the working one', () => {
    expect(needsMeOrder()).toEqual(['a', 'b', 'c']);
  });

  it("keeps to the picked project, so the next thread doesn't leave it", () => {
    store.repos = ['/a', '/b'];
    store.sessions = [...store.sessions, { ...thread('e', 'error', 5), repoPath: '/b' }] as never;
    expect(needsMeOrder()).toContain('e');
    pickedProjectStore.pick('/a');
    expect(needsMeOrder()).toEqual(['a', 'b', 'c']);
  });

  it('is empty once the view is deleted', () => {
    sidebarViewsStore.remove(NEEDS_ME_VIEW_ID);
    expect(needsMeOrder()).toEqual([]);
  });

  it('is only worked out for an answer on Needs me', () => {
    expect(orderBeforeAnswer()).toEqual(['a', 'b', 'c']);
    sidebarViewsStore.select('open');
    expect(orderBeforeAnswer()).toEqual([]);
  });
});

describe('the next thread', () => {
  it('is the next one still listed, else the first, else none', () => {
    expect(nextAfter('a', ['a', 'b', 'c'], ['b', 'c'])).toBe('b');
    // b was answered elsewhere meanwhile.
    expect(nextAfter('a', ['a', 'b', 'c'], ['c'])).toBe('c');
    // Nothing after it: back to the top.
    expect(nextAfter('c', ['a', 'b', 'c'], ['a', 'b'])).toBe('a');
    // Something new arrived that wasn't listed before.
    expect(nextAfter('a', ['a'], ['z'])).toBe('z');
    expect(nextAfter('a', ['a'], ['a'])).toBeNull();
    expect(nextAfter('a', ['a'], [])).toBeNull();
  });

  it('opens after an answer on Needs me, in Focus on the Thread tab', () => {
    store.activeSessionId = 'a';
    const before = needsMeOrder();
    messageStore.messagesBySession = { ...messageStore.messagesBySession, a: [permission('ra', true)] };
    openNextAfterAnswer('a', 'ra', before);
    expect(store.activeSessionId).toBe('b');
    expect(messageStore.getViewMode('b')).toBe('focus');
    expect(messageStore.getActiveTab('b')).toBe('activity');
  });

  it('waits while the thread has another prompt open', () => {
    store.activeSessionId = 'a';
    messageStore.messagesBySession = { ...messageStore.messagesBySession, a: [permission('ra', true), permission('ra2')] };
    openNextAfterAnswer('a', 'ra', ['a', 'b', 'c']);
    expect(store.activeSessionId).toBe('a');
  });

  it('counts the answered prompt as answered before the store says so', () => {
    store.activeSessionId = 'a';
    openNextAfterAnswer('a', 'ra', ['a', 'b', 'c']);
    expect(store.activeSessionId).toBe('b');
  });

  it('stays put on any other view, or when another thread was opened meanwhile', () => {
    store.activeSessionId = 'a';
    sidebarViewsStore.select('open');
    openNextAfterAnswer('a', 'ra', ['a', 'b', 'c']);
    expect(store.activeSessionId).toBe('a');

    sidebarViewsStore.select(NEEDS_ME_VIEW_ID);
    store.activeSessionId = 'd';
    openNextAfterAnswer('a', 'ra', ['a', 'b', 'c']);
    expect(store.activeSessionId).toBe('d');
  });

  it('follows Needs me after Done there, and leaves Done elsewhere to its own order', () => {
    store.activeSessionId = 'b';
    const before = needsMeOrder();
    store.sessions = store.sessions.map((s) => (s.id === 'b' ? { ...s, status: 'closed' } : s)) as never;
    expect(openNextInNeedsMe('b', before)).toBe(true);
    expect(store.activeSessionId).toBe('c');
    expect(messageStore.getViewMode('c')).toBe('focus');

    sidebarViewsStore.select('open');
    expect(openNextInNeedsMe('c', ['c'])).toBe(false);
    expect(store.activeSessionId).toBe('c');
  });

  it('keeps a view you picked for the thread this run', () => {
    messageStore.setViewMode('b', 'detailed');
    openFromNeedsMe('b');
    expect(messageStore.getViewMode('b')).toBe('detailed');
  });
});

describe('Ctrl+G and the logo', () => {
  it('open the first thread on Needs me, other than the one open', () => {
    boardStore.open = true;
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBe('a');
    expect(boardStore.open).toBe(false);
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBe('b');
    // On through the rest, then round again.
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBe('c');
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBe('a');
  });

  it('go to the landing with nothing in Needs me, or on another view', () => {
    store.activeSessionId = 'a';
    messageStore.messagesBySession = {};
    store.sessions = [thread('a'), thread('d')] as never;
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBeNull();

    store.sessions = [thread('a'), thread('b')] as never;
    messageStore.messagesBySession = { a: [permission('ra')], b: [permission('rb')] };
    sidebarViewsStore.select('open');
    store.activeSessionId = 'a';
    goHomeOrNeedsMe();
    expect(store.activeSessionId).toBeNull();
  });
});
