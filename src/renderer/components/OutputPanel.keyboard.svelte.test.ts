import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';

vi.mock('dompurify', () => ({
  default: { addHook: () => {}, sanitize: (html: string) => html },
}));

import OutputPanel from './OutputPanel.svelte';
import ThreadCommentsBar from './ThreadCommentsBar.svelte';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { threadCommentStore } from '../stores/threadComments.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import { guardHeldKeys } from '../lib/held-key.js';
import { focusWaitingRequest } from '../lib/waiting-request.js';

const SID = 'keyboard-session';

const prompt: ChatMessage = { kind: 'user', id: 'u1', text: 'Fix it', uuid: 'uu1' };
const permission = (n: number): ChatMessage => ({
  kind: 'permission', id: `p${n}`, requestId: `r${n}`, toolName: 'Bash', toolInput: { command: `echo ${n}` },
  toolUseId: `x${n}`, toolCategory: 'bash', resolved: false,
});
const question: ChatMessage = {
  kind: 'question', id: 'q1', requestId: 'rq', toolUseId: 'xq', resolved: false,
  questions: [{ header: 'Database', question: 'Which one?', multiSelect: false, options: [{ label: 'SQLite', description: '' }, { label: 'Postgres', description: '' }] }],
};
const limit: ChatMessage = { kind: 'limit', id: 'l1', requestId: 'rl', limit: 'dailySpend', used: 5, reachedAt: 5, resolved: false };

const show = (...msgs: ChatMessage[]) => { messageStore.messagesBySession = { [SID]: msgs }; };
/** What the test last saw of a request, by its id. */
const block = (id: string) => document.querySelector<HTMLElement>(`[data-request="${id}"]`)!;
const button = (id: string, name: string) => within(block(id)).getByRole('button', { name });
/** Let what follows a press (ticks, the main process's answer) happen. */
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
/** Enter on a button, as the browser does it: a click on what has the keyboard. */
async function press(el: HTMLElement) {
  el.focus();
  await fireEvent.click(el);
  await settle();
}
const scroller = () => screen.getByRole('group', { name: 'Messages' });

/** jsdom doesn't say what the browser would mark (:focus-visible): here, what
 *  has the keyboard, unless a test uses the mouse. */
let byMouse = false;
const realMatches = Element.prototype.matches;

beforeEach(() => {
  byMouse = false;
  Element.prototype.matches = function (this: Element, selector: string) {
    return selector === ':focus-visible' ? !byMouse && document.activeElement === this : realMatches.call(this, selector);
  };
  store.sessions = [];
  store.activeSessionId = SID;
  store.messageBoxFocus = null;
  messageStore.messagesBySession = { [SID]: [] };
  messageStore.paginationBySession = {};
  messageStore.viewModeBySession = {};
  messageStore.isRunning = { [SID]: true };
  messageStore.streamingText = {};
  mockGroveBench.respondToPermission.mockResolvedValue(true);
  window.getSelection()?.removeAllRanges();
});
afterEach(() => {
  cleanup();
  Element.prototype.matches = realMatches;
  threadCommentStore.clear(SID);
  bookmarkStore.list = [];
  mockGroveBench.respondToPermission.mockReset();
});

describe('OutputPanel: answering with the keyboard', () => {
  it.each(['summary', 'detailed', 'focus'] as const)('goes on to each request that waits, then to the message box (%s)', async (mode) => {
    messageStore.setViewMode(SID, mode);
    show(prompt, permission(1), permission(2), question);
    render(OutputPanel, { sessionId: SID });

    await press(button('r1', 'Allow'));
    expect(button('r2', 'Deny')).toHaveFocus();
    await press(button('r2', 'Deny'));
    expect(button('rq', 'SQLite')).toHaveFocus();

    await press(button('rq', 'SQLite'));
    await press(button('rq', 'Answer'));
    expect(store.messageBoxFocus).toBe(SID);
  });

  it('keeps what is typed in a request when the one before it is answered', async () => {
    messageStore.setViewMode(SID, 'summary');
    show(prompt, permission(1), question);
    render(OutputPanel, { sessionId: SID });
    await fireEvent.input(within(block('rq')).getByRole('textbox'), { target: { value: 'MySQL' } });

    await press(button('r1', 'Allow'));

    expect(within(block('rq')).getByRole('textbox')).toHaveValue('MySQL');
  });

  it('leaves the keyboard alone when it is not on the request', async () => {
    show(prompt, permission(1), permission(2));
    render(OutputPanel, { sessionId: SID });
    scroller().focus();
    await fireEvent.click(button('r1', 'Allow'));
    await settle();
    expect(scroller()).toHaveFocus();
    expect(store.messageBoxFocus).toBeNull();
  });

  it('moves nothing after a click, which leaves the focus on the button too', async () => {
    byMouse = true;
    show(prompt, permission(1), permission(2));
    render(OutputPanel, { sessionId: SID });
    await press(button('r1', 'Allow'));
    expect(button('r2', 'Deny')).not.toHaveFocus();
    expect(store.messageBoxFocus).toBeNull();
  });

  it('ignores a key still held from the answer, until it is let go', async () => {
    const stop = guardHeldKeys(); // App.svelte's
    onTestFinished(stop);
    show(prompt, permission(1), permission(2));
    render(OutputPanel, { sessionId: SID });
    const allow = button('r1', 'Allow');
    await fireEvent.keyDown(allow, { key: 'Enter' });
    await press(allow);
    const next = button('r2', 'Deny');
    expect(next).toHaveFocus();

    // False: the press was stopped, so the browser wouldn't click the button.
    expect(await fireEvent.keyDown(next, { key: 'Enter', repeat: true })).toBe(false);
    await fireEvent.keyUp(next, { key: 'Enter' });
    expect(await fireEvent.keyDown(next, { key: 'Enter' })).toBe(true);
  });

  it('goes on when a limit is answered, once the main process says so', async () => {
    show(prompt, limit, permission(1));
    render(OutputPanel, { sessionId: SID });
    vi.mocked(window.groveBench.respondToLimit).mockResolvedValueOnce(true);
    const go = within(block('rl')).getByRole('button', { name: /^Continue for/ });
    await press(go);
    expect(go).toHaveFocus();

    show(prompt, { ...limit, resolved: true, decision: 'continue' }, permission(1));
    await settle();
    expect(button('r1', 'Deny')).toHaveFocus();
  });
});

describe('OutputPanel: requests that wait', () => {
  it('focuses the first, on what says no', async () => {
    show(prompt, permission(1), permission(2));
    render(OutputPanel, { sessionId: SID });
    expect(await focusWaitingRequest(SID)).toBe(true);
    expect(button('r1', 'Deny')).toHaveFocus();
  });

  it('says there is none, and moves nothing', async () => {
    show(prompt);
    render(OutputPanel, { sessionId: SID });
    scroller().focus();
    expect(await focusWaitingRequest(SID)).toBe(false);
    expect(scroller()).toHaveFocus();
  });

  it('announces them once, not on every message', async () => {
    show(prompt, permission(1));
    const { container } = render(OutputPanel, { sessionId: SID });
    const status = container.querySelector('[role="status"].sr-only')!;
    expect(status).toHaveTextContent('The agent is waiting for you. Wants to run a command: echo 1');

    let changes = 0;
    const observer = new MutationObserver((list) => { changes += list.length; });
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    show(prompt, permission(1), { kind: 'text', id: 't1', text: 'More', uuid: 'a1' });
    await settle();
    expect(changes).toBe(0);
    show(prompt, permission(1), permission(2));
    await settle();
    expect(status).toHaveTextContent('The agent is waiting for 2 answers from you.');
    show(prompt);
    await settle();
    expect(status).toHaveTextContent(/^$/);
    observer.disconnect();
  });
});

describe('OutputPanel: scrolling with the keyboard', () => {
  /** A chat 2000px tall in a 500px view, at its end. */
  function atEnd() {
    show(prompt);
    render(OutputPanel, { sessionId: SID });
    const el = scroller();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 500 });
    el.scrollTop = 1500;
    el.focus();
    return el;
  }
  const following = () => screen.queryByTitle('Scroll to bottom') === null;

  it('stops following on an arrow up, though it moves less than following allows', async () => {
    const el = atEnd();
    expect(el).toHaveAttribute('tabindex', '0');
    await fireEvent.scroll(el);
    expect(following()).toBe(true);

    await fireEvent.keyDown(el, { key: 'ArrowUp' });
    // One still coming from following the last output.
    await fireEvent.scroll(el);
    el.scrollTop = 1460;
    await fireEvent.scroll(el);
    expect(following()).toBe(false);

    el.scrollTop = 1500;
    await fireEvent.scroll(el);
    expect(following()).toBe(true);
  });

  it('follows again on End, and from the Bottom button keeps the keyboard in the chat', async () => {
    const el = atEnd();
    await fireEvent.keyDown(el, { key: 'PageUp' });
    expect(following()).toBe(false);
    await fireEvent.keyDown(el, { key: 'End' });
    expect(following()).toBe(true);

    await fireEvent.keyDown(el, { key: 'PageUp' });
    await press(screen.getByTitle('Scroll to bottom'));
    expect(following()).toBe(true);
    expect(el).toHaveFocus();
  });
});

describe('OutputPanel: search', () => {
  const ctrlF = async (key = 'f') => { await fireEvent.keyDown(document.activeElement ?? window, { key, ctrlKey: true }); await settle(); };

  it('opens with Caps Lock on, and Esc gives the keyboard back', async () => {
    show(prompt);
    render(OutputPanel, { sessionId: SID });
    scroller().focus();
    await ctrlF('F');
    const box = screen.getByRole('textbox', { name: 'Search full history' });
    expect(box).toHaveFocus();
    await fireEvent.keyDown(box, { key: 'Escape' });
    await settle();
    expect(scroller()).toHaveFocus();
  });

  it('stays shut behind a dialog', async () => {
    show(prompt);
    render(OutputPanel, { sessionId: SID });
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    try {
      await ctrlF();
      expect(screen.queryByPlaceholderText('Search full history...')).toBeNull();
    } finally {
      dialog.remove();
    }
  });
});

describe('OutputPanel: Message actions', () => {
  const answer: ChatMessage = { kind: 'text', id: 't1', text: 'Use **Redis**, on port 6379.', uuid: 'a1' };
  const actions = () => document.querySelector<HTMLElement>('[data-message-actions="t1"]')!;
  const choose = async (name: string) => { await fireEvent.click(screen.getByRole('menuitem', { name })); await settle(); };

  beforeEach(() => {
    messageStore.isRunning = {};
    const rect = { left: 10, top: 20, bottom: 36, right: 200, width: 190, height: 16, x: 10, y: 20, toJSON: () => ({}) } as DOMRect;
    Range.prototype.getBoundingClientRect = () => rect;
    Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('Highlight', class {});
    vi.stubGlobal('CSS', { highlights: new Map(), escape: (s: string) => s });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('is one Tab stop a message, with Rewind in its menu', async () => {
    show(prompt, answer);
    render(OutputPanel, { sessionId: SID });
    expect(screen.getAllByRole('button', { name: 'Message actions' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Rewind to this message' })).toHaveAttribute('tabindex', '-1');

    await fireEvent.click(document.querySelector('[data-message-actions="u1"]')!);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent?.trim());
    expect(items).toEqual(['Copy message', 'Rewind to this message', 'Comment on this message', 'Bookmark this message']);
  });

  it('comments on the whole message, and comes back to it', async () => {
    show(prompt, answer);
    render(OutputPanel, { sessionId: SID });
    await press(actions());
    await choose('Comment on this message');

    const box = await screen.findByRole('dialog', { name: 'New comment' });
    const text = within(box).getByRole('textbox');
    await vi.waitFor(() => expect(text).toHaveFocus());
    await fireEvent.input(text, { target: { value: 'Why?' } });
    await fireEvent.keyDown(text, { key: 'Enter', ctrlKey: true });
    await settle();

    expect(threadCommentStore.list(SID)).toEqual([expect.objectContaining({
      msgId: 't1', messageUuid: 'a1', passage: 'Use **Redis**, on port 6379.', body: 'Why?',
      quote: { exact: 'UseRedis,onport6379.', prefix: '', suffix: '' },
    })]);
    expect(actions()).toHaveFocus();
  });

  it('bookmarks the whole message', async () => {
    show(prompt, answer);
    const add = vi.spyOn(bookmarkStore, 'add').mockResolvedValue({} as never);
    render(OutputPanel, { sessionId: SID });
    await press(actions());
    await choose('Bookmark this message');
    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ messageUuid: 'a1', selectedText: 'Use **Redis**, on port 6379.' })));
    add.mockRestore();
  });
});

describe('OutputPanel: controls that give way to each other', () => {
  it('keeps the keyboard on a turn as it folds and opens', async () => {
    messageStore.isRunning = {};
    messageStore.setViewMode(SID, 'summary');
    show(prompt, { kind: 'text', id: 't1', text: 'Done', uuid: 'a1' }, { kind: 'result', id: 'e1', subtype: 'success', isError: false, durationMs: 800 });
    render(OutputPanel, { sessionId: SID });
    await press(screen.getByRole('button', { name: 'Fold this turn' }));
    const line = screen.getByTitle('Open this turn');
    expect(line).toHaveFocus();
    await press(line);
    expect(screen.getByRole('button', { name: 'Fold this turn' })).toHaveFocus();
  });

  it("goes to the next comment's Delete, then to the message box", async () => {
    const make = (body: string) => threadCommentStore.add(SID, { msgId: null, messageUuid: null, quote: { exact: 'x', prefix: '', suffix: '' }, at: 0, passage: 'x', body });
    const [one, two] = [make('one'), make('two')];
    const { rerender } = render(ThreadCommentsBar, { sessionId: SID, comments: [one, two] });
    // The bar's owner takes a deleted comment out of the list it hands over.
    const removed = vi.spyOn(threadCommentStore, 'remove').mockImplementation(() => { void rerender({ sessionId: SID, comments: [two] }); });
    await press(screen.getAllByRole('button', { name: 'Delete comment' })[0]);
    expect(screen.getByRole('button', { name: 'Delete comment' })).toHaveFocus();
    removed.mockRestore();
  });
});
