import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';

import SessionFinder from './SessionFinder.svelte';
import { store } from '../stores/sessions.svelte.js';
import PromptEditor from './PromptEditor.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { helpStore } from '../stores/help.svelte.js';
import { memoryStore } from '../stores/memory.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import { AGENT_SPRITES } from '../lib/agent-sprite.js';
import type { CrossSessionSearchHit } from '../../shared/types.js';

// Counts search index builds; otherwise the real Fuse.
const fuseBuilds = vi.hoisted(() => ({ count: 0 }));
vi.mock('fuse.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fuse.js')>();
  class CountingFuse<T> extends actual.default<T> {
    constructor(...args: ConstructorParameters<typeof actual.default<T>>) {
      super(...args);
      fuseBuilds.count++;
    }
  }
  return { ...actual, default: CountingFuse };
});

const HITS: CrossSessionSearchHit[] = [
  { sessionId: 's2', eventIndex: 12, kind: 'assistant', snippet: 'fixed the parser edge case' },
];

beforeEach(() => {
  store.sessions = [
    { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'running', displayName: 'Sidebar revamp' },
    { id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'stopped' },
  ] as any;
  store.activeSessionId = 's1';
  sessionPreviewStore.previews = {};
  mockGroveBench.searchAllEventHistory.mockResolvedValue(HITS);
  mockGroveBench.getSessionPreviews.mockResolvedValue({
    s2: { firstPrompt: 'fix the parser bug', lastText: 'done' },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mockGroveBench.searchAllEventHistory.mockReset();
  mockGroveBench.getSessionPreviews.mockReset();
  store.sessions = [];
  store.activeSessionId = null;
  goalStore.goals = {};
});

async function typeQuery(text: string) {
  const input = screen.getByPlaceholderText('Search threads, messages and pages...');
  await fireEvent.input(input, { target: { value: text } });
  // Debounce (150ms) then the resolved promise
  await new Promise((r) => setTimeout(r, 300));
}

/** The highlighted match inside the message hit's snippet. */
function snippetMark(text: string): HTMLElement {
  const hit = screen.getByText('fixed the', { exact: false, selector: 'span' });
  const mark = [...hit.querySelectorAll('mark')].find((m) => m.textContent === text);
  if (!mark) throw new Error(`no <mark>${text}</mark> in snippet`);
  return mark;
}

describe('SessionFinder: search index', () => {
  afterEach(() => {
    messageStore.messagesBySession = {};
    messageStore.isRunning = {};
  });

  it('is not rebuilt when a conversation gets a message or starts running, only when its text changes', async () => {
    messageStore.messagesBySession = { s1: [{ kind: 'user', id: 'u1', text: 'revamp the sidebar' }] } as any;
    render(SessionFinder, { onclose: vi.fn() });
    await screen.findByText('fix the parser bug');
    // The index is only used (and built) while there is a query.
    await typeQuery('parser');
    const builds = fuseBuilds.count;

    messageStore.ingestEvent('s1', { type: 'assistant_text', text: 'working on it', uuid: 'a1' });
    messageStore.setIsRunning('s2', true);
    await new Promise((r) => setTimeout(r, 0));
    expect(fuseBuilds.count).toBe(builds);

    store.updateDisplayName('s2', 'Parser fix');
    await typeQuery('Parser fix');
    expect(fuseBuilds.count).toBe(builds + 1);
    expect(screen.getByText('Parser fix', { exact: false })).toBeInTheDocument();
  });

  it('shows a conversation as running as soon as it starts', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    const row = (await screen.findByText('fix-parser')).closest('button')!;
    const dot = () => row.querySelector('[role="img"]')!.getAttribute('aria-label');
    expect(dot()).not.toBe(AGENT_SPRITES.working.label);

    messageStore.setIsRunning('s2', true);
    await new Promise((r) => setTimeout(r, 0));

    expect(dot()).toBe(AGENT_SPRITES.working.label);
  });
});

describe('SessionFinder', () => {
  it('lists sessions with display names and preview prompts', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText('Sidebar revamp')).toBeInTheDocument();
    expect(screen.getByText('fix-parser')).toBeInTheDocument();
    // Preview-derived first prompt for the stopped session (no loaded messages)
    expect(await screen.findByText('fix the parser bug')).toBeInTheDocument();
  });

  it('shows the same status dot as the sidebar', async () => {
    store.sessions = [
      { id: 's1', branch: 'feat-x', repoPath: '/repo-a', status: 'starting', displayName: 'Booting' },
      { id: 's2', branch: 'fix-parser', repoPath: '/repo-a', status: 'running', displayName: 'Idle one' },
    ] as any;
    render(SessionFinder, { onclose: vi.fn() });
    expect(screen.getByRole('img', { name: 'Starting' })).toHaveClass(AGENT_SPRITES.starting.colorClass);
    expect(screen.getByRole('img', { name: 'Ready' })).toHaveClass(AGENT_SPRITES.ready.colorClass);
  });

  it('shows a loaded first prompt as plain text, like the preview of an unloaded one', async () => {
    messageStore.messagesBySession = { s1: [{ kind: 'user', id: 'u1', text: '## Plan\n- fix **the** parser' }] } as any;
    try {
      render(SessionFinder, { onclose: vi.fn() });
      expect(screen.getByText('Plan fix the parser')).toBeInTheDocument();
    } finally {
      messageStore.messagesBySession = {};
    }
  });

  it('finds a long thread by its first prompt with only its newest messages loaded', async () => {
    onTestFinished(() => messageStore.destroyAllSessions());
    messageStore.messagesBySession = { s2: [{ kind: 'user', id: 'u9', text: 'now write the changelog' }] } as any;
    messageStore.setPagination('s2', 900, 700);
    mockGroveBench.searchAllEventHistory.mockResolvedValue([]);
    render(SessionFinder, { onclose: vi.fn() });

    await typeQuery('parser bug');

    expect(screen.getByRole('option')).toHaveTextContent('fix the parser bug');
  });

  it('searches conversations across sessions and shows snippets', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');

    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledWith(['s1', 's2'], 'parser', 3, 30);
    expect(screen.getByText('In messages')).toBeInTheDocument();
    // Snippet is split into highlight segments; match on the mark element
    expect(snippetMark('parser')).toBeInTheDocument();
  });

  it('searches message content newest conversation first', async () => {
    store.sessions = [
      { id: 'old', branch: 'a', repoPath: '/repo-a', status: 'stopped', lastActiveAt: 1_000 },
      { id: 'new', branch: 'b', repoPath: '/repo-a', status: 'stopped', lastActiveAt: 3_000 },
      { id: 'mid', branch: 'c', repoPath: '/repo-a', status: 'stopped', createdAt: 2_000 },
    ] as any;
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledWith(['new', 'mid', 'old'], 'parser', 3, 30);
  });

  it('does not re-run the content search when a session status changes', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(1);
    store.updateStatus('s1', 'error');
    await new Promise((r) => setTimeout(r, 300));
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(1);
  });

  it('does not re-run the content search when a finished turn reorders the threads', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(1);
    store.updateLastActive('s2');
    await new Promise((r) => setTimeout(r, 300));
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(1);
  });

  it('searches again when a thread is added', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(1);
    store.addSession({ id: 's3', branch: 'feat-z', repoPath: '/repo-a', status: 'running' }, false);
    await vi.waitFor(() => expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(2));
  });

  it('highlights query words in conversation rows', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('revamp');
    expect(screen.getByText('revamp', { selector: 'mark' })).toBeInTheDocument();
  });

  it('matches words late in the first prompt', async () => {
    mockGroveBench.getSessionPreviews.mockResolvedValue({
      s2: { firstPrompt: 'Please look at the sidebar component and then refactor the websocket reconnect logic', lastText: '' },
    });
    render(SessionFinder, { onclose: vi.fn() });
    await screen.findByText('sidebar', { exact: false });
    await typeQuery('websocket');
    expect(screen.getByText('websocket', { selector: 'mark' })).toBeInTheDocument();
    expect(screen.queryByText('Sidebar revamp')).not.toBeInTheDocument();
  });

  it('selecting a conversation hit focuses the session and requests a jump', async () => {
    const requestSpy = vi.spyOn(messageStore, 'requestJump');
    const onclose = vi.fn();
    render(SessionFinder, { onclose });
    await typeQuery('parser');

    await fireEvent.mouseDown(snippetMark('parser'));

    expect(store.activeSessionId).toBe('s2');
    expect(requestSpy).toHaveBeenCalledWith('s2', { eventIndex: 12, uuid: null, bookmarkId: '', searched: 'parser' });
    expect(onclose).toHaveBeenCalledWith('s2');
  });

  it('opens nothing on a right-click', async () => {
    const onclose = vi.fn();
    render(SessionFinder, { onclose });
    await typeQuery('parser');
    await fireEvent.mouseDown(snippetMark('parser'), { button: 2 });
    expect(onclose).not.toHaveBeenCalled();
  });

  it('does not run a content search for queries under 2 characters', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('p');
    expect(mockGroveBench.searchAllEventHistory).not.toHaveBeenCalled();
  });

  it('drops message hits for a query that was cleared while they loaded', async () => {
    messageStore.clearJump('s2'); // left by an earlier test
    let finish!: (hits: CrossSessionSearchHit[]) => void;
    mockGroveBench.searchAllEventHistory.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    await typeQuery('');

    finish(HITS);
    await new Promise((r) => setTimeout(r, 0));

    // With the stale hit counted, the arrow keys could reach it though it
    // isn't shown, and Enter would jump into that conversation's messages.
    const input = screen.getByPlaceholderText('Search threads, messages and pages...');
    for (let i = 0; i < 3; i++) await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(messageStore.pendingJumpBySession['s2']).toBeUndefined();
    messageStore.clearJump('s2');
  });

  it("opens nothing from the last query's hits, by Enter or a click, while they stay in view", async () => {
    let finish!: (hits: CrossSessionSearchHit[]) => void;
    const onclose = vi.fn();
    render(SessionFinder, { onclose });
    await typeQuery('edge case'); // only a message has it
    mockGroveBench.searchAllEventHistory.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const input = screen.getByPlaceholderText('Search threads, messages and pages...');
    await fireEvent.input(input, { target: { value: 'giraffe' } });

    const last = screen.getByRole('option');
    await fireEvent.keyDown(input, { key: 'Enter' });
    await fireEvent.mouseDown(last);
    expect(onclose).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(mockGroveBench.searchAllEventHistory).toHaveBeenCalledTimes(2));
    finish([{ sessionId: 's1', eventIndex: 3, kind: 'user', snippet: 'a giraffe' }]);
    await screen.findByText('giraffe', { selector: 'mark' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onclose).toHaveBeenCalledWith('s1');
    messageStore.clearJump('s1');
  });

  it('leaves out a thread being deleted, and its hits already listed', async () => {
    onTestFinished(() => { store.deleting = new Set(); });
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser');
    expect(screen.getAllByRole('option')).toHaveLength(2); // the thread and a message in it

    store.deleting = new Set(['s2']);

    await vi.waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await vi.waitFor(() => expect(mockGroveBench.searchAllEventHistory).toHaveBeenLastCalledWith(['s1'], 'parser', 3, 30));
  });

  it('does not select past an empty list, so Enter after late hits opens the first one', async () => {
    let finish!: (hits: CrossSessionSearchHit[]) => void;
    mockGroveBench.searchAllEventHistory.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const onclose = vi.fn();
    cleanup();
    render(SessionFinder, { onclose });
    const input = screen.getByPlaceholderText('Search threads, messages and pages...');
    await fireEvent.input(input, { target: { value: 'zzqq edge' } }); // no conversation matches
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await new Promise((r) => setTimeout(r, 200));
    finish(HITS);
    await new Promise((r) => setTimeout(r, 0));

    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onclose).toHaveBeenCalledWith('s2');
  });
});

describe('SessionFinder: words and fields', () => {
  afterEach(() => {
    settingsStore.current.showConversationGoal = false;
    mockGroveBench.getConversationGoals.mockReset();
    mockGroveBench.getConversationGoals.mockResolvedValue({});
  });

  /** The thread rows' names, top to bottom (message hit rows have no status dot). */
  function rowNames(): string[] {
    return [...document.querySelectorAll('button')]
      .filter((b) => b.querySelector('[role="img"]'))
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '');
  }

  it('finds a thread by words in any order, across its fields', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    await screen.findByText('fix the parser bug');
    await typeQuery('bug parser');
    expect(rowNames()).toContain('fix-parser');
    expect(rowNames()).not.toContain('Sidebar revamp');
    expect(screen.getByText('bug', { selector: 'mark' })).toBeInTheDocument();
  });

  it("shows a named thread's branch, and finds the thread by it", async () => {
    render(SessionFinder, { onclose: vi.fn() });
    expect(screen.getByText('feat-x')).toBeInTheDocument();
    await typeQuery('feat');
    expect(rowNames()).toEqual(['Sidebar revamp']);
    expect(screen.getByText('feat', { selector: 'mark' })).toBeInTheDocument();
  });

  it('shows the goal under a thread when the goal holds the words', async () => {
    settingsStore.current.showConversationGoal = true;
    mockGroveBench.getConversationGoals.mockResolvedValue({
      s1: { text: 'Make the sidebar collapsible', source: 'auto', hidden: false },
    });
    render(SessionFinder, { onclose: vi.fn() });
    await vi.waitFor(() => expect(goalStore.get('s1').text).toBe('Make the sidebar collapsible'));
    await typeQuery('collapsible');
    expect(rowNames()).toEqual(['Sidebar revamp']);
    expect(screen.getByText('Goal')).toBeInTheDocument();
    expect(screen.getByText('collapsible', { selector: 'mark' })).toBeInTheDocument();
  });

  it('leaves out goals the sidebar would not show', async () => {
    settingsStore.current.showConversationGoal = true;
    goalStore.goals = {
      s1: { text: 'Make the sidebar collapsible', source: 'auto', hidden: true },
      s2: { text: 'Collapsible parser output', source: 'auto', hidden: false },
    };
    render(SessionFinder, { onclose: vi.fn() });
    // s1's goal bar is closed.
    await typeQuery('collapsible');
    expect(rowNames()).toEqual(['fix-parser']);
    cleanup();

    // Goals turned off.
    settingsStore.current.showConversationGoal = false;
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('collapsible');
    expect(rowNames()).toEqual([]);
  });

  it('keeps the rows in place when a thread finishes a turn', async () => {
    store.sessions = [
      { id: 'a', branch: 'first', repoPath: '/repo-a', status: 'running', lastActiveAt: 3_000 },
      { id: 'b', branch: 'second', repoPath: '/repo-a', status: 'running', lastActiveAt: 2_000 },
      { id: 'c', branch: 'third', repoPath: '/repo-a', status: 'running', lastActiveAt: 1_000 },
    ] as any;
    render(SessionFinder, { onclose: vi.fn() });
    store.updateLastActive('c');
    await new Promise((r) => setTimeout(r, 0));
    expect(rowNames()).toEqual(['first', 'second', 'third']);

    // A thread added while the finder is open goes first.
    store.addSession({ id: 'd', branch: 'fourth', repoPath: '/repo-a', status: 'running' }, false);
    await new Promise((r) => setTimeout(r, 0));
    expect(rowNames()).toEqual(['fourth', 'first', 'second', 'third']);
  });

  it('lists the most recent threads first before a query', () => {
    store.sessions = [
      { id: 'old', branch: 'old-one', repoPath: '/repo-a', status: 'stopped', lastActiveAt: 1_000 },
      { id: 'new', branch: 'new-one', repoPath: '/repo-a', status: 'stopped', lastActiveAt: 3_000 },
      { id: 'mid', branch: 'mid-one', repoPath: '/repo-a', status: 'stopped', createdAt: 2_000 },
    ] as any;
    render(SessionFinder, { onclose: vi.fn() });
    expect(rowNames()).toEqual(['new-one', 'mid-one', 'old-one']);
  });

  it('highlights each word of a message hit that holds them apart', async () => {
    mockGroveBench.searchAllEventHistory.mockResolvedValue([
      { sessionId: 's2', eventIndex: 3, kind: 'assistant', snippet: 'fixed the bug in the old parser', wordsApart: true },
    ]);
    render(SessionFinder, { onclose: vi.fn() });
    await typeQuery('parser bug');
    expect(snippetMark('parser')).toBeInTheDocument();
    expect(snippetMark('bug')).toBeInTheDocument();
  });
});

describe('SessionFinder and the keyboard', () => {
  it('gives it back to what had it when closed without picking', async () => {
    const before = document.createElement('button');
    document.body.append(before);
    try {
      before.focus();
      const { unmount } = render(SessionFinder, { onclose: () => unmount() });
      const box = screen.getByPlaceholderText(/Search threads/);
      expect(box).toHaveFocus();
      // Tab stays: behind the finder is the app.
      expect(await fireEvent.keyDown(box, { key: 'Tab' })).toBe(false);
      await fireEvent.keyDown(box, { key: 'Escape' });
      await waitFor(() => expect(before).toHaveFocus());
    } finally {
      before.remove();
    }
  });

  it('gives it to the message box of the thread you pick', async () => {
    render(PromptEditor, { sessionId: 's1' });
    const { unmount } = render(SessionFinder, { onclose: () => unmount() });
    await fireEvent.keyDown(screen.getByPlaceholderText(/Search threads/), { key: 'Enter' });
    expect(store.activeSessionId).toBe('s1');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
    expect(store.messageBoxFocus).toBeNull();
  });

  it('moves the highlighted row with the arrows, Home, End and the page keys, keeping it in view', async () => {
    store.sessions = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, branch: `b${i}`, repoPath: '/repo-a', status: 'running', lastActiveAt: 100 - i })) as any;
    render(SessionFinder, { onclose: vi.fn() });
    const box = screen.getByRole('combobox', { name: /Search threads/ });
    const options = screen.getAllByRole('option');
    const scrolled = options.map((o) => (o.scrollIntoView = vi.fn()));
    const at = () => options.findIndex((o) => o.id === box.getAttribute('aria-activedescendant') && o.getAttribute('aria-selected') === 'true');
    expect(box).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    expect(at()).toBe(0);
    for (const [key, row] of [['ArrowDown', 1], ['PageDown', 9], ['End', 19], ['ArrowDown', 19], ['PageUp', 11], ['ArrowUp', 10], ['Home', 0]] as const) {
      await fireEvent.keyDown(box, { key });
      expect([key, at()]).toEqual([key, row]);
      if (row > 0) expect(scrolled[row]).toHaveBeenCalled();
    }
    // Shift+Home selects what was typed.
    expect(await fireEvent.keyDown(box, { key: 'Home', shiftKey: true })).toBe(true);
  });

  it('takes the row a pointer moves over, but not one scrolled under it', async () => {
    render(SessionFinder, { onclose: vi.fn() });
    const row = screen.getAllByRole('option')[1];
    const move = (movementX: number) => fireEvent(row, new MouseEvent('mousemove', { bubbles: true, movementX }));
    await move(0);
    expect(row).toHaveAttribute('aria-selected', 'false');
    await move(3);
    expect(row).toHaveAttribute('aria-selected', 'true');
  });

  it("picks on a click with no button, as a screen reader's, and once with one", async () => {
    const onclose = vi.fn();
    render(SessionFinder, { onclose });
    const row = screen.getAllByRole('option')[1];
    await fireEvent.click(row);
    expect(store.activeSessionId).toBe('s2');
    await fireEvent.click(row);
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('gives a page the place the keyboard was, to go back to', async () => {
    const before = document.createElement('button');
    document.body.append(before);
    let had: Element | null = null;
    const show = vi.spyOn(helpStore, 'show').mockImplementation(() => { had = document.activeElement; });
    try {
      before.focus();
      render(SessionFinder, { onclose: vi.fn() });
      await typeQuery('help');
      await fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
      expect(show).toHaveBeenCalled();
      expect(had).toBe(before);
    } finally {
      before.remove();
    }
  });

  it('goes to a project\'s page or a part of Settings by name', async () => {
    store.repos = ['/repo-a', '/repo-b'];
    const onclose = vi.fn();
    try {
      render(SessionFinder, { onclose });
      await typeQuery('mem repo-b');
      expect([...document.querySelectorAll('[data-finder-page]')].map((p) => p.textContent?.trim().replace(/\s+/g, ' '))).toEqual(['Memory repo-b']);
      await fireEvent.keyDown(screen.getByPlaceholderText('Search threads, messages and pages...'), { key: 'Enter' });
      expect(onclose).toHaveBeenCalledWith();
      expect(memoryStore.panelOpen).toBe(true);
      expect(pickedProjectStore.path).toBe('/repo-b');

      await typeQuery('limits');
      await fireEvent.mouseDown(document.querySelector('[data-finder-page]')!);
      expect(settingsStore).toMatchObject({ panelOpen: true, requestedSection: 'limits' });
    } finally {
      memoryStore.panelOpen = false;
      settingsStore.panelOpen = false;
      settingsStore.requestedSection = null;
      pickedProjectStore.pick(null);
      store.repos = [];
    }
  });

  it('lists the pages of two projects whose folders share a name', async () => {
    store.repos = ['/work/api', '/client/api'];
    try {
      render(SessionFinder, { onclose: vi.fn() });
      await typeQuery('mem');
      expect([...document.querySelectorAll('[data-finder-page]')].map((p) => p.textContent?.trim().replace(/\s+/g, ' '))).toEqual(['Memory api', 'Memory api']);
    } finally {
      store.repos = [];
    }
  });

  it('counts the pages when the arrows move on to the threads', async () => {
    store.repos = ['/repo-a'];
    store.sessions = [{ id: 'm', branch: 'mem', repoPath: '/repo-a', status: 'running', displayName: 'Memory leak' }] as any;
    const onclose = vi.fn();
    render(SessionFinder, { onclose });
    await typeQuery('memory');
    const input = screen.getByPlaceholderText('Search threads, messages and pages...');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onclose).toHaveBeenCalledWith('m');
    store.repos = [];
  });
});

describe('SessionFinder: when more may match', () => {
  const NOTE = /More messages may match/;
  const hits = (n: number, sessionId = (_i: number) => 's2'): CrossSessionSearchHit[] =>
    Array.from({ length: n }, (_, i) => ({ sessionId: sessionId(i), eventIndex: i, kind: 'assistant', snippet: 'the parser' }));

  it('says so once a thread has as many messages as it lists', async () => {
    mockGroveBench.searchAllEventHistory.mockResolvedValue(hits(3));
    render(SessionFinder, { onclose: () => {} });
    await typeQuery('parser');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('says so once it stopped looking', async () => {
    store.sessions = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, branch: `b${i}`, repoPath: '/repo-a', status: 'stopped' })) as any;
    mockGroveBench.searchAllEventHistory.mockResolvedValue(hits(30, (i) => `t${i}`));
    render(SessionFinder, { onclose: () => {} });
    await typeQuery('parser');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('says nothing when it lists them all, and what it left out when there are none', async () => {
    mockGroveBench.searchAllEventHistory.mockResolvedValue(hits(2));
    render(SessionFinder, { onclose: () => {} });
    await typeQuery('parser');
    expect(screen.queryByText(NOTE)).toBeNull();
    mockGroveBench.searchAllEventHistory.mockResolvedValue([]);
    await typeQuery('zzzzqqq');
    expect(screen.getByText(/No matches found/)).toHaveTextContent("Subagents' messages aren't searched");
  });
});
