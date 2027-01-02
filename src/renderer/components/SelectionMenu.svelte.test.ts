import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';

import SelectionMenu from './SelectionMenu.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';

const SID = 'selection-session';

describe('SelectionMenu: To prompt', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    // jsdom's Range has no layout.
    Range.prototype.getBoundingClientRect = () => ({ left: 10, top: 50, bottom: 60 }) as DOMRect;
    store.activeSessionId = SID;
    messageStore.draftBySession = { [SID]: 'already typed' };
    messageStore.promptInsertBySession = {};
    container = document.createElement('div');
    container.textContent = 'const answer = 42;';
    document.body.appendChild(container);
  });

  afterEach(() => {
    cleanup();
    container.remove();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  });

  it('keeps the selection in the draft when no prompt box is showing', async () => {
    render(SelectionMenu, { sessionId: SID, container });
    const range = document.createRange();
    range.selectNodeContents(container);
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(container);

    await fireEvent.click(await screen.findByText('To prompt'));

    expect(messageStore.getDraft(SID)).toBe('already typed\nconst answer = 42;');
  });
});

describe('SelectionMenu: links in the selection', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    Range.prototype.getBoundingClientRect = () => ({ left: 10, top: 50, bottom: 60 }) as DOMRect;
    store.activeSessionId = SID;
    store.sessions = [{ id: SID, branch: 'feat-x', repoPath: '/repo', status: 'running' }] as never;
    messageStore.draftBySession = {};
    messageStore.promptInsertBySession = {};
    container = document.createElement('div');
    container.innerHTML = '<div data-msg-id="m1">Read the <a href="https://docs.example.dev/setup">setup guide</a></div>';
    document.body.appendChild(container);
  });

  afterEach(() => {
    cleanup();
    container.remove();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    bookmarkStore.list = [];
    store.sessions = [];
  });

  async function select() {
    render(SelectionMenu, { sessionId: SID, container });
    const range = document.createRange();
    range.selectNodeContents(container.querySelector('[data-msg-id]')!);
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(container);
  }

  it('keeps them in the bookmark', async () => {
    const add = vi.spyOn(bookmarkStore, 'add').mockImplementation(async (b) => ({ ...b, id: 'b1', createdAt: 0 }));
    await select();

    await fireEvent.click(await screen.findByText('Bookmark'));

    await vi.waitFor(() => expect(add).toHaveBeenCalled());
    expect(add.mock.calls[0][0]).toMatchObject({
      selectedText: 'Read the setup guide',
      links: [{ kind: 'web', href: 'https://docs.example.dev/setup', text: 'setup guide' }],
    });
    // Only what's saved: not how the selection showed it.
    expect(add.mock.calls[0][0].links![0]).not.toHaveProperty('shown');
  });

  it("says so when the bookmark can't be saved, and keeps the selection", async () => {
    vi.spyOn(bookmarkStore, 'add').mockRejectedValue(new Error("Couldn't save your bookmarks"));
    store.error = null;
    await select();
    await fireEvent.click(await screen.findByText('Bookmark'));
    await vi.waitFor(() => expect(store.error).toBe("Couldn't save your bookmarks"));
    expect(screen.getByText('Bookmark')).toBeInTheDocument();
    store.error = null;
  });

  it('writes them into the prompt', async () => {
    await select();

    await fireEvent.click(await screen.findByText('To prompt'));

    expect(messageStore.getDraft(SID)).toBe('Read the [setup guide](https://docs.example.dev/setup)');
  });
});

describe('SelectionMenu: quotes and comments', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    Range.prototype.getBoundingClientRect = () => ({ left: 10, top: 50, bottom: 60 }) as DOMRect;
    store.activeSessionId = SID;
    store.sessions = [{ id: SID, branch: 'feat-x', repoPath: '/repo', status: 'running' }] as never;
    container = document.createElement('div');
    container.innerHTML = '<div data-msg-id="m1"><p>Use Redis?</p><p>Or keep it in memory?</p></div><div>Not a message</div>';
    document.body.appendChild(container);
  });

  afterEach(() => {
    cleanup();
    container.remove();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    bookmarkStore.list = [];
    store.sessions = [];
    vi.restoreAllMocks();
  });

  async function selectIn(el: Element, oncomment?: (s: unknown) => void) {
    render(SelectionMenu, { sessionId: SID, container, oncomment });
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(container);
  }

  it('bookmarks the passage with its quote, to highlight it in the thread', async () => {
    const add = vi.spyOn(bookmarkStore, 'add').mockImplementation(async (b) => ({ ...b, id: 'b1', createdAt: 0 }));
    add.mockClear();
    await selectIn(container.querySelectorAll('p')[1]);

    await fireEvent.click(await screen.findByText('Bookmark'));

    await vi.waitFor(() => expect(add).toHaveBeenCalled());
    expect(add.mock.calls[0][0].quote).toEqual({ exact: 'Orkeepitinmemory?', prefix: 'UseRedis?', suffix: '' });
  });

  it('offers Comment on a passage of a message, and hands it over', async () => {
    const oncomment = vi.fn();
    await selectIn(container.querySelectorAll('p')[0], oncomment);

    await fireEvent.click(await screen.findByText('Comment'));

    expect(oncomment).toHaveBeenCalledWith(expect.objectContaining({ text: 'Use Redis?', msgId: 'm1', links: [] }));
    expect(oncomment.mock.calls[0][0].range.toString()).toBe('Use Redis?');
  });

  it('offers no Comment outside a message, or where comments are not taken', async () => {
    await selectIn(container.lastElementChild!, vi.fn());
    await screen.findByText('Bookmark');
    expect(screen.queryByText('Comment')).toBeNull();
    cleanup();

    await selectIn(container.querySelector('p')!);
    await screen.findByText('Bookmark');
    expect(screen.queryByText('Comment')).toBeNull();
  });
});
