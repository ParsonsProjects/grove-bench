import type { OpenPrSummary, PrReference } from '../../shared/types.js';
import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import PromptEditor from './PromptEditor.svelte';
import MessageQueue from './MessageQueue.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import { threadCommentStore } from '../stores/threadComments.svelte.js';
import { unsentStore } from '../stores/unsent.svelte.js';
import { promptStash } from '../stores/promptStash.svelte.js';
import type { ChatMessage } from '../stores/messages.svelte.js';
import { clearOpenPrsForTests } from '../lib/open-prs.js';
import { THREAD_DRAG_TYPE } from '../lib/prompt-references.js';
import { buildOutgoingMessage } from '../lib/prompt-file-refs.js';

const SID = 'prompt-session';
const DRAFT = 'first line\nsecond line\nthird line\nfourth line';

describe('PromptEditor: sizes a restored draft', () => {
  // jsdom has no layout or ResizeObserver: stub both. A hidden textarea is
  // 0 wide; a shown one measures 20px a line plus 16px padding, from the
  // text it holds right now (so measuring before the draft is in reads 36).
  let width = 0;
  const observed = new Map<Element, ResizeObserverCallback>();
  function show(el: Element) {
    width = 600;
    observed.get(el)?.([], {} as ResizeObserver);
  }

  beforeEach(() => {
    width = 0;
    observed.clear();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(el: Element) { observed.set(el, this.cb); }
      unobserve() {}
      disconnect() {}
    });
    Object.defineProperty(HTMLTextAreaElement.prototype, 'clientWidth', {
      configurable: true, get: () => width,
    });
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) { return width ? this.value.split('\n').length * 20 + 16 : 0; },
    });
    messageStore.draftBySession = { [SID]: DRAFT };
    messageStore.messagesBySession = { [SID]: [] };
    messageStore.promptInsertBySession = {};
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'clientWidth');
    Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'scrollHeight');
  });

  const textbox = (container: HTMLElement) => container.querySelector('textarea')!;

  it('fits the whole draft when it mounts shown', () => {
    width = 600;
    const { container } = render(PromptEditor, { sessionId: SID });
    expect(textbox(container).value).toBe(DRAFT);
    expect(textbox(container).style.height).toBe('96px');
  });

  it('waits until a hidden pane is shown, then fits the draft', () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = textbox(container);
    // Hidden: left at its natural height, not collapsed to 0.
    expect(el.style.height).toBe('');
    show(el);
    expect(el.style.height).toBe('96px');
  });

  it('keeps the 150px cap when a long draft is shown', () => {
    messageStore.draftBySession = { [SID]: Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n') };
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = textbox(container);
    show(el);
    expect(el.style.height).toBe('150px');
  });
});

describe('PromptEditor: rewind', () => {
  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
  });
  afterEach(() => cleanup());

  it('puts the rewound message in a prompt box that is already showing', async () => {
    const { container, getByText } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'half-typed' } });

    messageStore.ingestEvent(SID, { type: 'user_message', text: 'try again', uuid: 'cp-1' });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });
    await tick();

    expect(el.value).toBe('try again');
    expect(messageStore.getDraft(SID)).toBe('try again');
    // What was typed isn't lost, and the box says where it went.
    expect(promptStash.list(SID).map((p) => p.text)).toEqual(['half-typed']);
    expect(getByText('What you had typed is put aside. The note button, "1 message put aside", brings it back.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 message put aside' })).toBeInTheDocument();
    promptStash.clear(SID);
  });

  it('says so when a plan that was still to go is put aside', async () => {
    const { getByText } = render(PromptEditor, { sessionId: SID });
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'write a plan', uuid: 'cp-1' });
    messageStore.clearAndSend(SID, 'PLAN');
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });
    await tick();

    expect(getByText('Your plan is put aside. The note button, "1 message put aside", brings it back.')).toBeInTheDocument();
    promptStash.clear(SID);
  });

  it('puts the rewound message\'s attachments back too, read from their saved copies', async () => {
    const file = `${'a'.repeat(32)}.png`;
    mockGroveBench.readAttachedFile.mockResolvedValueOnce('AAAA');
    const { container, findByText } = render(PromptEditor, { sessionId: SID });

    messageStore.ingestEvent(SID, { type: 'user_message', text: '', uuid: 'cp-1', images: [{ file, name: 'shot.png' }] });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });

    expect(await findByText('shot.png')).toBeInTheDocument();
    expect(mockGroveBench.readAttachedFile).toHaveBeenCalledWith(SID, file);
    expect(container.querySelector('textarea')!.value).toBe('');
    expect(messageStore.getAttachments(SID)).toEqual([{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' }]);
  });

  it("sends it, or puts it aside, only once its attachments are read", async () => {
    let read!: (data: string) => void;
    mockGroveBench.readAttachedFile.mockReturnValueOnce(new Promise((r) => { read = r; }));
    mockGroveBench.sendMessage.mockClear();
    render(PromptEditor, { sessionId: SID });
    messageStore.ingestEvent(SID, { type: 'user_message', text: 'look', uuid: 'cp-1', images: [{ file: 'shot.png', name: 'shot.png' }] });
    messageStore.ingestEvent(SID, { type: 'rewind', toMessageId: 'cp-1' });
    await tick();
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    expect(box.value).toBe('look');

    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('Still reading the attached files. Send again in a moment.')).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 's', code: 'KeyS', altKey: true });
    expect(screen.getByText('Still reading the attached files. Try again in a moment.')).toBeInTheDocument();
    expect(box.value).toBe('look');
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    read('AAAA');
    expect(await screen.findByRole('button', { name: /Remove shot\.png/ })).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'look', [expect.objectContaining({ data: 'AAAA' })], undefined, { uuid: expect.any(String) });
  });
});

describe("PromptEditor: a message that can't all be saved for a restart", () => {
  beforeEach(() => messageStore.destroyAllSessions());
  afterEach(() => {
    cleanup();
    unsentStore.notices = {};
    sessionStore.activeSessionId = null;
  });

  it('says so in the thread it is typed in, once that is on screen', async () => {
    render(PromptEditor, { sessionId: SID });
    unsentStore.notices = { [SID]: { text: 'Too big to save.', isError: false }, other: { text: 'Its own.', isError: false } };
    await tick();
    expect(screen.queryByText('Too big to save.')).toBeNull();
    sessionStore.activeSessionId = SID;
    expect(await screen.findByText('Too big to save.')).toBeInTheDocument();
    expect(Object.keys(unsentStore.notices)).toEqual(['other']);
  });
});

describe('PromptEditor: editing a queued prompt', () => {
  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
  });
  afterEach(() => cleanup());

  it('queues the prompt as typed', async () => {
    messageStore.setIsRunning(SID, true);
    const { container } = render(PromptEditor, { sessionId: SID });
    render(MessageQueue, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'fix the tests' } });
    await fireEvent.keyDown(el, { key: 'Enter' });

    expect(messageStore.getQueue(SID)[0].typed).toEqual({ text: 'fix the tests', attachments: [] });
  });

  it('gets its text and attachments back, without the name prefix', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, {
      displayText: '[notes.txt] read this',
      outgoing: '<file name="notes.txt">hello</file>\n\nread this',
      typed: { text: 'read this', attachments: [{ type: 'text', name: 'notes.txt', content: 'hello' }] },
    });
    const { container, getByText } = render(PromptEditor, { sessionId: SID });
    render(MessageQueue, { sessionId: SID });

    await fireEvent.click(getByText('Edit'));
    await tick();

    expect(container.querySelector('textarea')!.value).toBe('read this');
    expect(getByText('notes.txt')).toBeInTheDocument();
    // It stays in the queue, in its place, while it is edited.
    expect(messageStore.getQueue(SID)).toHaveLength(1);
    expect(getByText(/queued message 1\. Enter saves it in its place\./)).toBeInTheDocument();
  });

  it('Enter saves the edit in its place; the queue keeps its order', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first', typed: { text: 'first', attachments: [] } });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second', typed: { text: 'second', attachments: [] } });
    const { container, getAllByText, getByLabelText } = render(PromptEditor, { sessionId: SID });
    render(MessageQueue, { sessionId: SID });
    const el = container.querySelector('textarea')!;

    await fireEvent.click(getAllByText('Edit')[0]);
    await tick();
    expect(getByLabelText('Save queued message')).toBeInTheDocument();
    await fireEvent.input(el, { target: { value: 'first, changed' } });
    await fireEvent.keyDown(el, { key: 'Enter' });
    await tick();

    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['first, changed', 'second']);
    expect(messageStore.getQueuedEdit(SID)).toBeNull();
    expect(el.value).toBe('');
  });

  it('Esc leaves the queued message as it was', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first', typed: { text: 'first', attachments: [] } });
    const { container, getByText } = render(PromptEditor, { sessionId: SID });
    render(MessageQueue, { sessionId: SID });
    const el = container.querySelector('textarea')!;

    await fireEvent.click(getByText('Edit'));
    await tick();
    await fireEvent.input(el, { target: { value: 'not this' } });
    await fireEvent.keyDown(el, { key: 'Escape' });
    await tick();

    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['first']);
    expect(messageStore.getQueuedEdit(SID)).toBeNull();
  });

  it('keeps what the box held saved for a restart all through an edit', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued', typed: { text: 'queued', attachments: [] } });
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'half typed' } });
    unsentStore.flush();
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    await tick();
    await fireEvent.input(el, { target: { value: 'queued, edited' } });
    await fireEvent.keyDown(el, { key: 'Enter' });
    await waitFor(() => expect(el.value).toBe('half typed'));

    // Without waiting for the next write: it never went.
    expect(unsentStore.load(SID)?.text).toBe('half typed');
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['queued, edited']);
  });

  it('puts what the box held aside while a queued message is edited, and back afterwards', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, {
      displayText: '[shot.png]',
      outgoing: '',
      images: [{ name: 'shot.png', data: 'AAAA', mediaType: 'image/png' }],
      typed: { text: '', attachments: [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] },
    });
    const { container, getByText } = render(PromptEditor, { sessionId: SID });
    render(MessageQueue, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'hello' } });

    await fireEvent.click(getByText('Edit'));
    await tick();

    // The box holds the queued message, exactly: no "hello", no new line.
    expect(el.value).toBe('');
    expect(getByText('shot.png')).toBeInTheDocument();

    await fireEvent.click(getByText('Cancel'));
    await tick();

    expect(el.value).toBe('hello');
    expect(messageStore.getDraft(SID)).toBe('hello');
  });
});

describe('PromptEditor: attachments', () => {
  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    mockGroveBench.sendMessage.mockClear();
  });
  afterEach(() => cleanup());

  it('keeps unsent attachments when the prompt box unmounts (another tab) and comes back', async () => {
    const first = render(PromptEditor, { sessionId: SID });
    messageStore.requestPromptInsert(SID, 'see this', { attachments: [{ type: 'text', name: 'notes.txt', content: 'hi' }] });
    await tick();
    expect(first.getByText('notes.txt')).toBeInTheDocument();
    first.unmount();

    const again = render(PromptEditor, { sessionId: SID });

    expect(again.getByText('notes.txt')).toBeInTheDocument();
  });

  it('sends an attached image with nothing typed', async () => {
    const { container, getByRole } = render(PromptEditor, { sessionId: SID });
    const send = getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    messageStore.requestPromptInsert(SID, '', { attachments: [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] });
    await tick();
    expect(send).toBeEnabled();

    await fireEvent.keyDown(container.querySelector('textarea')!, { key: 'Enter' });

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '', [{ name: 'shot.png', data: 'AAAA', mediaType: 'image/png' }], undefined, { uuid: expect.any(String) });
    expect(send).toBeDisabled();
  });

  it.each([['/compact', 'slash'], ['!ls', 'shell']])('won\'t run %s with files attached, so they can\'t go on their own next', async (command, kind) => {
    const { container, getByText } = render(PromptEditor, { sessionId: SID });
    messageStore.requestPromptInsert(SID, command, { attachments: [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] });
    await tick();
    const el = container.querySelector('textarea')!;

    await fireEvent.keyDown(el, { key: 'Enter' });

    expect(getByText(`A ${kind} command can't take attached files. Remove them, or send them in the next message.`)).toBeInTheDocument();
    expect(el.value).toBe(command);
    expect(getByText('shot.png')).toBeInTheDocument();
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
  });

  describe('long text pasted', () => {
    const LONG = 'log line\n'.repeat(5000);
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 4, 5, 6, 7) }));
    afterEach(() => void vi.useRealTimers());
    /** Paste text. True if the browser puts it in the box. */
    const paste = (el: Element, text = LONG) => fireEvent.paste(el, { clipboardData: { items: [], getData: () => text } });

    it('is attached as a file, each under its own name, and goes with the message', async () => {
      const { container, findByText, getByText } = render(PromptEditor, { sessionId: SID });
      const el = container.querySelector('textarea')!;
      expect(await paste(el)).toBe(false);
      expect(await paste(el)).toBe(false);
      expect(await findByText('pasted-text-2026-03-04-050607.txt')).toHaveAttribute('title', 'pasted-text-2026-03-04-050607.txt (44 KB)');
      expect(await findByText('pasted-text-2026-03-04-050607-2.txt')).toBeInTheDocument();
      expect(getByText('Long text attached as pasted-text-2026-03-04-050607-2.txt. Ctrl+Shift+V pastes it into the message instead.')).toBeInTheDocument();
      expect(el.value).toBe('');

      await fireEvent.input(el, { target: { value: 'What failed?' } });
      await fireEvent.keyDown(el, { key: 'Enter' });
      const block = (name: string) => `<file path="${name}" length="${LONG.length}" attached="true">\n${LONG}\n</file>`;
      expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe(buildOutgoingMessage([block('pasted-text-2026-03-04-050607.txt'), block('pasted-text-2026-03-04-050607-2.txt')], 'What failed?'));
    });

    it('stays text when short, with Ctrl+Shift+V, or after a command', async () => {
      const { container } = render(PromptEditor, { sessionId: SID });
      const el = container.querySelector('textarea')!;
      expect(await paste(el, 'short')).toBe(true);

      await fireEvent.keyDown(el, { key: 'V', ctrlKey: true, shiftKey: true });
      expect(await paste(el)).toBe(true);
      // Only that paste: one from the right-click menu after it attaches.
      expect(await paste(el)).toBe(false);

      for (const command of ['/review ', '!grep x ']) {
        await fireEvent.input(el, { target: { value: command } });
        expect(await paste(el)).toBe(true);
      }
    });

    it('is not left behind by an Enter pressed while it is read', async () => {
      const { container, findByText, getByText } = render(PromptEditor, { sessionId: SID });
      const el = container.querySelector('textarea')!;
      await fireEvent.input(el, { target: { value: 'What failed?' } });
      void paste(el);
      void fireEvent.keyDown(el, { key: 'Enter' });
      await tick();
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      expect(getByText('Still reading the attached files. Send again in a moment.')).toBeInTheDocument();
      await findByText(/^pasted-text-/);
      await waitFor(async () => {
        await fireEvent.keyDown(el, { key: 'Enter' });
        expect(mockGroveBench.sendMessage).toHaveBeenCalled();
      });
      expect(mockGroveBench.sendMessage.mock.calls[0][1]).toContain(LONG);
    });
  });

  it('puts a message that is only an attachment aside on Ctrl+C', async () => {
    onTestFinished(() => promptStash.clear(SID));
    const { container, queryByText, getByRole } = render(PromptEditor, { sessionId: SID });
    messageStore.requestPromptInsert(SID, '', { attachments: [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] });
    await tick();

    await fireEvent.keyDown(container.querySelector('textarea')!, { key: 'c', ctrlKey: true });

    expect(queryByText('shot.png')).not.toBeInTheDocument();
    expect(getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(promptStash.list(SID).map((p) => p.attachments.map((f) => f.name))).toEqual([['shot.png']]);
  });
});

describe('PromptEditor: @ file picker', () => {
  it('does not send on Enter while the picker is still loading', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    const { container } = render(PromptEditor, { sessionId: SID });
    const textarea = container.querySelector('textarea')!;
    textarea.value = 'look at @app';
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    await fireEvent.input(textarea);

    // Straight away, before the picker's code has loaded.
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    textarea.dispatchEvent(enter);
    await tick();

    expect(enter.defaultPrevented).toBe(true);
    expect(textarea.value).toBe('look at @app');
    await new Promise((r) => setTimeout(r, 20));
    expect(submit).not.toHaveBeenCalled();
    submit.mockRestore();
  });

  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
    mockGroveBench.listFiles.mockResolvedValue(['src/app.ts', 'README.md']);
  });
  afterEach(() => cleanup());

  it('loads the picker the first time @ is typed, and inserts the picked file', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const textarea = container.querySelector('textarea')!;

    textarea.value = 'look at @app';
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    await fireEvent.input(textarea);

    const option = await screen.findByTitle('src/app.ts');
    await fireEvent.mouseDown(option);

    expect(textarea.value).toContain('@src/app.ts');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });
});

describe('PromptEditor: picking a file whose path has a space', () => {
  it('names it in quotes, and sends its content', async () => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    vi.mocked(mockGroveBench.sendMessage).mockClear();
    mockGroveBench.listFiles.mockResolvedValue(['My Docs/a.txt', 'src/app.ts']);
    const read = vi.mocked(mockGroveBench.readFile);
    read.mockResolvedValue('hi');
    onTestFinished(() => void read.mockReset().mockResolvedValue(''));
    onTestFinished(() => void cleanup());
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    for (const typed of ['read @a.t', 'read @"My Do']) {
      el.value = typed;
      el.setSelectionRange(typed.length, typed.length);
      await fireEvent.input(el);
      await fireEvent.mouseDown(await screen.findByTitle('My Docs/a.txt'));
      expect(el.value).toBe('read @"My Docs/a.txt" ');
    }
    await tick();
    await fireEvent.keyDown(el, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe('<file path="My Docs/a.txt" length="2">\nhi\n</file>\n\nread @"My Docs/a.txt"');
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'user', text: 'read @"My Docs/a.txt"' });
  });
});

describe('PromptEditor: @ in pasted code', () => {
  it('shows and sends the message as typed', async () => {
    messageStore.destroyAllSessions(); // files another test attached
    messageStore.messagesBySession = {};
    messageStore.queuedBySession = {};
    messageStore.isReady = { [SID]: true };
    messageStore.isRunning = { [SID]: false };
    vi.mocked(mockGroveBench.sendMessage).mockClear();
    vi.mocked(mockGroveBench.readFile).mockResolvedValue(null);
    onTestFinished(() => void vi.mocked(mockGroveBench.readFile).mockResolvedValue(''));
    onTestFinished(() => void cleanup());
    const typed = 'Why does @app.route("/api") 404?';
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: typed } });
    // The @ list goes at the quote, so Enter sends.
    await fireEvent.keyDown(el, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe(typed);
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'user', text: typed });
  });
});

describe('PromptEditor: an attached file the text names with an @', () => {
  it('goes once, and shows as attached, when no file in the project has its name', async () => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    messageStore.setAttachments(SID, [{ type: 'text', name: 'notes.txt', content: 'mine' }]);
    vi.mocked(mockGroveBench.sendMessage).mockClear();
    vi.mocked(mockGroveBench.readFile).mockResolvedValue(null);
    onTestFinished(() => void vi.mocked(mockGroveBench.readFile).mockResolvedValue(''));
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'read @notes.txt ' } });
    await fireEvent.keyDown(el, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe('<file path="notes.txt" length="4" attached="true">\nmine\n</file>\n\nread @notes.txt');
    expect(messageStore.getMessages(SID).at(-1)).toMatchObject({ kind: 'user', text: 'read @notes.txt', files: [{ path: 'notes.txt', content: 'mine' }] });
  });
});

describe('PromptEditor: threads and pull requests', () => {
  const READ: PrReference = {
    pr: {
      number: 12, title: 'Branch picker', body: 'What it changes', author: 'sam', state: 'OPEN', isDraft: false, url: '',
      baseRefName: 'main', headRefName: 'feat/picker', additions: 1, deletions: 0, changedFiles: 0, files: [],
    },
    comments: null,
  };
  const PR = { number: 12, title: 'Branch picker', headRefName: 'feat/picker', author: 'sam', isDraft: false, isCrossRepository: false, url: '' };

  beforeEach(() => {
    vi.clearAllMocks();
    clearOpenPrsForTests();
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
    mockGroveBench.listFiles.mockResolvedValue(['src/app.ts']);
    mockGroveBench.listOpenPrs.mockResolvedValue([PR]);
    mockGroveBench.getThreadReference.mockResolvedValue({ title: 'Login "fix"', text: 'What was said' });
    mockGroveBench.getPrReference.mockResolvedValue(READ);
    sessionStore.sessions = [
      { id: SID, branch: 'grove/me', repoPath: '/repo', status: 'running' },
      { id: 'other', branch: 'grove/login', repoPath: '/repo', status: 'stopped', displayName: 'Login "fix"' },
    ];
  });
  afterEach(() => {
    cleanup();
    sessionStore.sessions = [];
    mockGroveBench.listOpenPrs.mockResolvedValue([]);
  });

  async function type(text: string): Promise<HTMLTextAreaElement> {
    const box = document.querySelector('textarea')!;
    box.value = text;
    box.setSelectionRange(text.length, text.length);
    await fireEvent.input(box);
    return box;
  }

  function sentTo() {
    const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
    onTestFinished(() => submit.mockRestore());
    return submit;
  }

  it('attaches the thread picked from the @ list, and names it in the message', async () => {
    const submit = sentTo();
    render(PromptEditor, { sessionId: SID });
    const box = await type('carry on from @login');
    await fireEvent.mouseDown(await screen.findByTitle('Attach Login "fix"'));

    expect(box.value).toBe(`carry on from "Login 'fix'" `);
    expect(await screen.findByText("Thread: Login 'fix'")).toBeInTheDocument();
    expect(mockGroveBench.getThreadReference).toHaveBeenCalledWith('other');
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({
      outgoing: `<file path="Thread: Login 'fix'" length="13" attached="true" ref="thread:other">\nWhat was said\n</file>\n\ncarry on from "Login 'fix'"`,
    }));
  });

  it('attaches the pull request picked from the # list', async () => {
    render(PromptEditor, { sessionId: SID });
    const box = await type('like #picker');
    await screen.findByRole('option', { name: /Branch picker/ });
    expect(box).toHaveAttribute('aria-controls', screen.getByRole('listbox', { name: 'Pull requests' }).id);
    await fireEvent.keyDown(box, { key: 'Enter' });

    expect(box.value).toBe('like #12 ');
    expect(await screen.findByText('PR #12: Branch picker')).toBeInTheDocument();
    expect(mockGroveBench.getPrReference).toHaveBeenCalledWith('/repo', 12);
  });

  it('attaches the pull request clicked with the main button only', async () => {
    render(PromptEditor, { sessionId: SID });
    const box = await type('like #picker');
    const row = await screen.findByRole('option', { name: /Branch picker/ });
    await fireEvent.mouseDown(row, { button: 2 });
    expect(box.value).toBe('like #picker');
    await fireEvent.mouseDown(row);
    expect(box.value).toBe('like #12 ');
  });

  it('sends a number that is no open pull request on Enter, and looks it up on Tab', async () => {
    const submit = sentTo();
    render(PromptEditor, { sessionId: SID });
    let box = await type('fixes #1');
    await screen.findByRole('option', { name: /Pull request #1/ });
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ outgoing: 'fixes #1' }));

    mockGroveBench.getPrReference.mockRejectedValueOnce(new Error("Error invoking remote method 'pr:reference': Error: This project has no pull request #1."));
    box = await type('fixes #1');
    await screen.findByRole('option', { name: /Pull request #1/ });
    await fireEvent.keyDown(box, { key: 'Tab' });
    expect(await screen.findByText("Couldn't attach it: This project has no pull request #1.")).toBeInTheDocument();
    expect(box.value).toBe('fixes #1 ');
  });

  it('waits for one still being read before it sends', async () => {
    const submit = sentTo();
    let done!: (r: PrReference) => void;
    mockGroveBench.getPrReference.mockReturnValueOnce(new Promise((r) => { done = r; }));
    render(PromptEditor, { sessionId: SID });
    const box = await type('#12');
    await screen.findByRole('option');
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('Reading pull request #12…')).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).not.toHaveBeenCalled();
    done(READ);
    await screen.findByText('PR #12: Branch picker');
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).toHaveBeenCalledOnce();
  });

  it("doesn't attach one to another message opened in the box while it is read", async () => {
    let done!: (r: PrReference) => void;
    mockGroveBench.getPrReference.mockReturnValueOnce(new Promise((r) => { done = r; }));
    render(PromptEditor, { sessionId: SID });
    const box = await type('#12');
    await screen.findByRole('option');
    await fireEvent.keyDown(box, { key: 'Enter' });
    messageStore.requestPromptInsert(SID, 'a queued message', { replace: true, attachments: [], replaceAttachments: true });
    await waitFor(() => expect(box.value).toBe('a queued message'));
    done(READ);
    expect(await screen.findByText(/^PR #12: Branch picker wasn't attached/)).toBeInTheDocument();
    expect(screen.queryByText('PR #12: Branch picker')).not.toBeInTheDocument();
  });

  it('keeps the pull request chosen when a newer list moves it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    const two = [{ ...PR, number: 13, title: 'Tidy up' }, PR];
    mockGroveBench.listOpenPrs.mockResolvedValueOnce(two);
    render(PromptEditor, { sessionId: SID });
    await type('#');
    expect(await screen.findAllByRole('option')).toHaveLength(2);
    await type('');
    vi.setSystemTime(Date.now() + 120_000);
    let arrive!: (prs: OpenPrSummary[]) => void;
    mockGroveBench.listOpenPrs.mockReturnValueOnce(new Promise((r) => { arrive = r; }));
    const box = await type('#');
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Branch picker');
    arrive([{ ...PR, number: 14, title: 'Newest' }, ...two]);
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Branch picker');
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('#12 ');
  });

  it('closes the list when the cursor moves off what was typed', async () => {
    const submit = sentTo();
    render(PromptEditor, { sessionId: SID });
    const box = await type('see #12');
    await screen.findByRole('option');
    await fireEvent(box, new Event('selectionchange'));
    expect(screen.getByRole('option')).toBeInTheDocument();
    box.setSelectionRange(0, 0);
    await fireEvent(box, new Event('selectionchange'));
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ outgoing: 'see #12' }));
  });

  it('offers neither after a command, which takes no attachments', async () => {
    render(PromptEditor, { sessionId: SID });
    await type('/review #12');
    await type('!git show @login');
    await screen.findByText('No matches');
    expect(mockGroveBench.listOpenPrs).not.toHaveBeenCalled();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('attaches a thread dropped on it, but not itself', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const drag = (id: string) => ({ types: [THREAD_DRAG_TYPE], getData: () => id, files: [], dropEffect: 'none' });
    const box = container.firstElementChild!;
    await fireEvent.dragOver(box, { dataTransfer: drag('other') });
    expect(screen.getByText('Drop to attach this thread')).toBeInTheDocument();
    await fireEvent.drop(box, { dataTransfer: drag('other') });
    expect(await screen.findByText("Thread: Login 'fix'")).toBeInTheDocument();
    // Again: the newer copy takes its place.
    await fireEvent.drop(box, { dataTransfer: drag('other') });
    await waitFor(() => expect(mockGroveBench.getThreadReference).toHaveBeenCalledTimes(2));
    await tick();
    expect(screen.getAllByText("Thread: Login 'fix'")).toHaveLength(1);

    await fireEvent.drop(box, { dataTransfer: drag(SID) });
    expect(screen.getByText('That is this thread. Drop another one to attach it.')).toBeInTheDocument();
    expect(mockGroveBench.getThreadReference).toHaveBeenCalledTimes(2);
  });
});

describe('PromptEditor: suggested next prompt', () => {
  const DEFAULT_PLACEHOLDER = 'Message (@ files and threads, # PRs, / commands, ! shell)';

  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    settingsStore.current.promptSuggestions = true;
  });
  afterEach(() => {
    cleanup();
    settingsStore.current.promptSuggestions = true;
  });

  const suggest = (suggestion: string) => messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion });
  const tabKey = () => new KeyboardEvent('keydown', { key: 'Tab', cancelable: true, bubbles: true });

  it('shows the suggestion in the empty box with a Tab hint', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    expect(el.placeholder).toBe(DEFAULT_PLACEHOLDER);

    suggest('Run the tests');
    await tick();

    expect(el.placeholder).toBe('Run the tests');
    expect(el).toHaveAttribute('aria-keyshortcuts', 'Tab');
    expect(screen.getByText('Tab')).toBeInTheDocument();
  });

  it('hides the suggestion while a file is attached, as Enter would send only the file', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    suggest('Run the tests');
    messageStore.requestPromptInsert(SID, '', { attachments: [{ type: 'image', name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] });
    await tick();

    expect(container.querySelector('textarea')!.placeholder).toBe(DEFAULT_PLACEHOLDER);
    expect(screen.queryByText('Tab')).not.toBeInTheDocument();
  });

  it('hides the hint once something is typed, and Tab is left alone', async () => {
    suggest('Run the tests');
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    await fireEvent.input(el, { target: { value: 'fix' } });

    expect(screen.queryByText('Tab')).not.toBeInTheDocument();
    const tab = tabKey();
    el.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(el.value).toBe('fix');
  });

  it('puts the suggestion in the box on Tab, to send or edit', async () => {
    suggest('Run the tests');
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;

    const tab = tabKey();
    el.dispatchEvent(tab);
    await tick();

    expect(tab.defaultPrevented).toBe(true);
    expect(el.value).toBe('Run the tests');
    expect(messageStore.getPromptSuggestion(SID)).toBeNull();
    expect(screen.queryByText('Tab')).not.toBeInTheDocument();
  });

  it('leaves Tab to move focus when there is no suggestion', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const tab = tabKey();
    container.querySelector('textarea')!.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('shows none while the agent is working or with the setting off', async () => {
    suggest('Run the tests');
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;

    settingsStore.current.promptSuggestions = false;
    await tick();
    expect(el.placeholder).toBe(DEFAULT_PLACEHOLDER);

    settingsStore.current.promptSuggestions = true;
    messageStore.setIsRunning(SID, true);
    await tick();
    expect(el.placeholder).not.toBe('Run the tests');
    expect(screen.queryByText('Tab')).not.toBeInTheDocument();
  });
});

describe('PromptEditor: earlier prompts', () => {
  const sent = (...texts: string[]): ChatMessage[] => texts.map((text, i) => ({ kind: 'user', id: `u${i}-${text}`, text }));

  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: sent('first', 'second\nline', 'third') };
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function box() {
    const { container } = render(PromptEditor, { sessionId: SID });
    const el = container.querySelector('textarea')!;
    el.focus();
    return el;
  }
  /** Press a key. True if the box took it, so the cursor doesn't move. */
  async function press(el: HTMLElement, key: string, more: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...more });
    el.dispatchEvent(e);
    await tick();
    return e.defaultPrevented;
  }

  it('brings them back with Up, newest first, and stays on the oldest', async () => {
    const el = box();
    expect(await press(el, 'ArrowUp')).toBe(true);
    expect(el.value).toBe('third');
    expect(el.selectionStart).toBe(5);
    await press(el, 'ArrowUp');
    expect(el.value).toBe('second\nline');
    await press(el, 'ArrowUp');
    await press(el, 'ArrowUp');
    expect(el.value).toBe('first');
  });

  it('goes forward with Down, and on to the empty box', async () => {
    const el = box();
    await press(el, 'ArrowUp');
    await press(el, 'ArrowUp');
    await press(el, 'ArrowDown');
    expect(el.value).toBe('third');
    await press(el, 'ArrowDown');
    expect(el.value).toBe('');
    expect(await press(el, 'ArrowDown')).toBe(false);
    await press(el, 'ArrowUp');
    expect(el.value).toBe('third');
  });

  it('leaves the arrow keys to text you typed, edited or moved the cursor in', async () => {
    const el = box();
    await fireEvent.input(el, { target: { value: 'typed' } });
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(el.value).toBe('typed');

    await fireEvent.input(el, { target: { value: '' } });
    await press(el, 'ArrowUp');
    el.setSelectionRange(2, 2);
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(el.value).toBe('third');

    await fireEvent.input(el, { target: { value: 'third, again' } });
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(el.value).toBe('third, again');
  });

  it('leaves Up alone with a modifier held, or with nothing sent yet', async () => {
    const el = box();
    expect(await press(el, 'ArrowUp', { shiftKey: true })).toBe(false);
    expect(await press(el, 'ArrowUp', { altKey: true })).toBe(false);
    messageStore.messagesBySession = { [SID]: [] };
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(el.value).toBe('');
  });

  it('brings back a command without opening the command list, and sends it on Enter', async () => {
    messageStore.messagesBySession = { [SID]: sent('/clear') };
    const submit = vi.spyOn(messageStore, 'submitCommand').mockReturnValue('sent');
    const el = box();
    await press(el, 'ArrowUp');
    expect(screen.queryByRole('listbox')).toBeNull();
    await press(el, 'Enter');
    expect(submit).toHaveBeenCalledWith(SID, '/clear');
  });

  it('leaves a queued message open in the box alone', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued' });
    const el = box();
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    await tick();
    await fireEvent.input(el, { target: { value: '' } });
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(el.value).toBe('');
  });

  it('goes on from a prompt that was sent again while it is in the box', async () => {
    const el = box();
    await press(el, 'ArrowUp');
    messageStore.messagesBySession[SID] = [...messageStore.getMessages(SID), { kind: 'user', id: 'again', text: 'third' }];
    await press(el, 'ArrowUp');
    expect(el.value).toBe('second\nline');
  });

  it('gives the arrow keys back once the thread no longer has the prompt', async () => {
    const el = box();
    await press(el, 'ArrowUp');
    messageStore.messagesBySession = { [SID]: [] };
    expect(await press(el, 'ArrowUp')).toBe(false);
    expect(await press(el, 'ArrowDown')).toBe(false);
    expect(el.value).toBe('third');
  });

  it('fits a suggestion that wraps when Down comes back to the empty box', async () => {
    // jsdom has no layout: 20px a line plus 16px padding, the placeholder
    // counting in an empty box as Chromium has it.
    Object.defineProperty(HTMLTextAreaElement.prototype, 'clientWidth', { configurable: true, get: () => 600 });
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) { return (this.value || this.placeholder).split('\n').length * 20 + 16; },
    });
    try {
      settingsStore.current.promptSuggestions = true;
      messageStore.ingestEvent(SID, { type: 'prompt_suggestion', suggestion: 'one\ntwo\nthree' });
      const el = box();
      await tick();
      expect(el.style.height).toBe('76px');
      await press(el, 'ArrowUp');
      await tick();
      expect(el.style.height).toBe('36px');
      await press(el, 'ArrowDown');
      await tick();
      expect(el.style.height).toBe('76px');
    } finally {
      Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'clientWidth');
      Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'scrollHeight');
    }
  });

  describe('past what has loaded', () => {
    let older: (msgs: ChatMessage[], left: number) => void;
    let load: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      messageStore.messagesBySession = { [SID]: sent('newest') };
      messageStore.setPagination(SID, 400, 400);
      load = vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(() => new Promise<void>((done) => {
        older = (msgs, left) => {
          messageStore.messagesBySession[SID] = [...msgs, ...messageStore.getMessages(SID)];
          messageStore.setPagination(SID, 400, left);
          done();
        };
      }));
    });

    it('reads older history until it finds one', async () => {
      const el = box();
      await press(el, 'ArrowUp');
      expect(load).not.toHaveBeenCalled();
      expect(await press(el, 'ArrowUp')).toBe(true);
      // Held down while it reads: one read.
      await press(el, 'ArrowUp');
      expect(load).toHaveBeenCalledTimes(1);
      older([{ kind: 'system', id: 's', text: 'no prompt here' }], 200);
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      older(sent('oldest'), 0);
      await waitFor(() => expect(el.value).toBe('oldest'));
      await press(el, 'ArrowUp');
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('leaves the box alone if you typed meanwhile', async () => {
      const el = box();
      await press(el, 'ArrowUp');
      await press(el, 'ArrowUp');
      await fireEvent.input(el, { target: { value: 'something else' } });
      older(sent('oldest'), 0);
      await new Promise((r) => setTimeout(r, 0));
      expect(el.value).toBe('something else');
    });

    it('leaves the box alone if you sent something meanwhile, though it is empty again', async () => {
      messageStore.messagesBySession = { [SID]: [] };
      vi.spyOn(messageStore, 'submitCommand').mockReturnValue('sent');
      const el = box();
      expect(await press(el, 'ArrowUp')).toBe(true);
      await fireEvent.input(el, { target: { value: '/compact' } });
      await press(el, 'Enter');
      expect(el.value).toBe('');
      older(sent('oldest'), 0);
      await new Promise((r) => setTimeout(r, 0));
      expect(el.value).toBe('');
    });

    it('leaves the box alone if a queued message with no text was opened in it meanwhile', async () => {
      messageStore.messagesBySession = { [SID]: [] };
      messageStore.setIsRunning(SID, true);
      const image = { type: 'image' as const, name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' };
      messageStore.submitMessage(SID, { displayText: '[shot.png]', outgoing: '', typed: { text: '', attachments: [image] } });
      const el = box();
      await press(el, 'ArrowUp');
      messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      await tick();
      older(sent('oldest'), 0);
      await new Promise((r) => setTimeout(r, 0));
      expect(messageStore.getQueuedEdit(SID)).not.toBeNull();
      expect(el.value).toBe('');
    });

    it('can be tried again after a read that failed', async () => {
      load.mockRejectedValueOnce(new Error('gone'));
      const el = box();
      await press(el, 'ArrowUp');
      await press(el, 'ArrowUp');
      await new Promise((r) => setTimeout(r, 0));
      expect(el.value).toBe('newest');
      await press(el, 'ArrowUp');
      expect(load).toHaveBeenCalledTimes(2);
    });
  });
});

describe('PromptEditor: larger editor', () => {
  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    // The editor shows only over the thread on screen.
    sessionStore.activeSessionId = SID;
  });
  afterEach(() => {
    cleanup();
    sessionStore.activeSessionId = null;
  });

  const notes = () => new File(['steps'], 'notes.md', { type: 'text/markdown' });

  async function openEditor() {
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the message box' }));
    // In the dialog: the small box behind it has the same name.
    return within(await screen.findByRole('dialog')).findByRole('textbox', { name: 'Message' });
  }

  it('opens with the text typed so far, and edits the same message', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const box = container.querySelector('textarea')!;
    await fireEvent.input(box, { target: { value: 'half a thought' } });

    const big = await openEditor();
    expect(big).toHaveValue('half a thought');

    await fireEvent.input(big, { target: { value: 'half a thought\nand the rest' } });
    expect(box.value).toBe('half a thought\nand the rest');
    expect(messageStore.getDraft(SID)).toBe('half a thought\nand the rest');
  });

  it('adds a line on Enter and sends on Ctrl+Enter, then closes', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    const { container } = render(PromptEditor, { sessionId: SID });
    const big = await openEditor();
    await fireEvent.input(big, { target: { value: 'line one' } });

    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    big.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(submit).not.toHaveBeenCalled();

    await fireEvent.keyDown(big, { key: 'Enter', ctrlKey: true });

    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ displayText: 'line one' }));
    expect(container.querySelector('textarea')!.value).toBe('');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not send on Ctrl+Enter while an input method is composing', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    render(PromptEditor, { sessionId: SID });
    const big = await openEditor();
    await fireEvent.input(big, { target: { value: 'half compo' } });

    const key = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, cancelable: true, bubbles: true });
    big.dispatchEvent(key);

    expect(key.isComposing).toBe(true);
    expect(key.defaultPrevented).toBe(false);
    expect(submit).not.toHaveBeenCalled();
  });

  it('closes, without sending, when another thread is opened over this one', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    const { container } = render(PromptEditor, { sessionId: SID });
    const big = await openEditor();
    await fireEvent.input(big, { target: { value: 'for this thread' } });

    sessionStore.activeSessionId = 'another-thread';

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(submit).not.toHaveBeenCalled();
    expect(container.querySelector('textarea')!.value).toBe('for this thread');
    expect(container.querySelector('textarea')).not.toHaveFocus();
  });

  it('takes dropped files, and leaves dragged text to move as usual', async () => {
    render(PromptEditor, { sessionId: SID });
    const big = await openEditor();

    expect(await fireEvent.dragOver(big, { dataTransfer: { types: ['text/plain'] } })).toBe(true);
    expect(await fireEvent.drop(big, { dataTransfer: { types: ['text/plain'], files: [] } })).toBe(true);

    expect(await fireEvent.dragOver(big, { dataTransfer: { types: ['Files'], files: [notes()] } })).toBe(false);
    await fireEvent.drop(big, { dataTransfer: { types: ['Files'], files: [notes()] } });
    expect(await within(screen.getByRole('dialog')).findByText('notes.md')).toBeInTheDocument();
  });

  it('gives the editor the cursor back after a file is removed in it', async () => {
    render(PromptEditor, { sessionId: SID });
    messageStore.requestPromptInsert(SID, 'see this', { attachments: [{ type: 'text', name: 'notes.txt', content: 'hi' }] });
    await tick();
    const big = await openEditor();

    // As from the keyboard: the button has focus, then goes with the file.
    const remove = within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove notes.txt' });
    remove.focus();
    await fireEvent.click(remove);

    expect(within(screen.getByRole('dialog')).queryByText('notes.txt')).not.toBeInTheDocument();
    expect(big).toHaveFocus();
  });

  it('keeps the text in the box when closed with Done', async () => {
    const { container } = render(PromptEditor, { sessionId: SID });
    const big = await openEditor();
    await fireEvent.input(big, { target: { value: 'not ready yet' } });

    await fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(container.querySelector('textarea')!.value).toBe('not ready yet');
  });

  describe('with files', () => {
    const paste = (el: Element) => fireEvent.paste(el, { clipboardData: { items: [], getData: () => 'x'.repeat(40_000) } });

    it('says where long pasted text went, and sends it on its own with the button', async () => {
      render(PromptEditor, { sessionId: SID });
      const big = await openEditor();
      const editor = within(screen.getByRole('dialog'));
      expect(editor.getByRole('button', { name: 'Send' })).toBeDisabled();
      await paste(big);
      expect(await editor.findByText(/^Long text attached as .* Ctrl\+Shift\+V pastes it/)).toBeInTheDocument();
      mockGroveBench.sendMessage.mockClear();
      await fireEvent.click(editor.getByRole('button', { name: 'Send' }));
      expect(mockGroveBench.sendMessage).toHaveBeenCalledOnce();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('stays open, and says why, when a file is still being read', async () => {
      render(PromptEditor, { sessionId: SID });
      const big = await openEditor();
      messageStore.requestPromptInsert(SID, '', { attachments: [{ type: 'text', name: 'notes.txt', content: 'hi' }] });
      await tick();
      mockGroveBench.sendMessage.mockClear();
      void paste(big);
      void fireEvent.keyDown(big, { key: 'Enter', ctrlKey: true });
      await tick();
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      const editor = within(screen.getByRole('dialog'));
      expect(editor.getByText('Still reading the attached files. Send again in a moment.')).toBeInTheDocument();
      // Not closing either: that takes a moment.
      await editor.findByText(/^pasted-text-/);
      expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open');
    });
  });

  it('shows the attached files, and queues while the agent works', async () => {
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    messageStore.requestPromptInsert(SID, 'see this', { attachments: [{ type: 'text', name: 'notes.txt', content: 'hi' }] });
    await tick();

    await openEditor();
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByText('notes.txt')).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: /Queue/ }));
    expect(messageStore.getQueue(SID)[0].typed).toEqual({ text: 'see this', attachments: [{ type: 'text', name: 'notes.txt', content: 'hi' }] });
  });
});

describe('PromptEditor: comments on the thread', () => {
  const quote = { exact: 'x', prefix: '', suffix: '' };

  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'text', id: 'm1', text: 'Use Redis? Which port?', uuid: 'u1' },
      ] as ChatMessage[],
    };
    threadCommentStore.clear(SID);
    // Made out of order: they go in the order of the thread.
    threadCommentStore.add(SID, { msgId: 'm1', messageUuid: 'u1', quote, at: 10, passage: 'Which port?', body: '8080' });
    threadCommentStore.add(SID, { msgId: 'm1', messageUuid: 'u1', quote, at: 0, passage: 'Use Redis?', body: 'No.' });
  });
  afterEach(() => {
    cleanup();
    threadCommentStore.clear(SID);
  });

  it('lists them above the box, and sends them with the message', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    const { container } = render(PromptEditor, { sessionId: SID });
    expect(screen.getByText(/2 comments/)).toBeInTheDocument();

    const box = container.querySelector('textarea')!;
    await fireEvent.input(box, { target: { value: 'Thanks.' } });
    await fireEvent.keyDown(box, { key: 'Enter' });

    const sent = 'Thanks.\n\n> Use Redis?\n\nNo.\n\n> Which port?\n\n8080';
    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ displayText: sent, outgoing: sent }));
    expect(threadCommentStore.list(SID)).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId('thread-comments')).not.toBeInTheDocument());
  });

  it('sends the comments alone, with nothing typed', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    render(PromptEditor, { sessionId: SID });
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeEnabled();

    await fireEvent.click(send);

    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ outgoing: '> Use Redis?\n\nNo.\n\n> Which port?\n\n8080' }));
  });

  it('sends what is typed in a comment box still open in the thread', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    threadCommentStore.openDraft(SID, { id: null, msgId: 'm1', messageUuid: 'u1', quote, at: 5, passage: 'Redis', body: 'Not yet' });
    render(PromptEditor, { sessionId: SID });

    await fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({
      outgoing: '> Use Redis?\n\nNo.\n\n> Redis\n\nNot yet\n\n> Which port?\n\n8080',
    }));
    expect(threadCommentStore.draft(SID)).toBeNull();
    expect(threadCommentStore.list(SID)).toEqual([]);
  });

  it('sends a comment open for editing as it now reads', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage');
    onTestFinished(() => submit.mockRestore());
    const port = threadCommentStore.list(SID).find((c) => c.body === '8080')!;
    threadCommentStore.openDraft(SID, { ...port, quote, body: '9000' });
    render(PromptEditor, { sessionId: SID });

    await fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(submit).toHaveBeenCalledWith(SID, expect.objectContaining({ outgoing: '> Use Redis?\n\nNo.\n\n> Which port?\n\n9000' }));
    expect(threadCommentStore.draft(SID)).toBeNull();
  });

  it('can send what is typed in an open comment box alone', async () => {
    threadCommentStore.clear(SID);
    render(PromptEditor, { sessionId: SID });
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();

    threadCommentStore.openDraft(SID, { id: null, msgId: 'm1', messageUuid: 'u1', quote, at: 0, passage: 'Use Redis?', body: '' });
    await tick();
    expect(send).toBeDisabled();
    threadCommentStore.draft(SID)!.body = 'No.';
    await tick();
    expect(send).toBeEnabled();
  });

  it('keeps them for the next message when a slash command is sent', async () => {
    const command = vi.spyOn(messageStore, 'submitCommand');
    onTestFinished(() => command.mockRestore());
    const { container } = render(PromptEditor, { sessionId: SID });
    const box = container.querySelector('textarea')!;
    await fireEvent.input(box, { target: { value: '/compact' } });
    await fireEvent.keyDown(box, { key: 'Enter' });

    expect(command).toHaveBeenCalledWith(SID, '/compact');
    expect(threadCommentStore.list(SID)).toHaveLength(2);
  });

  it('puts them in the box as text with To prompt, with an open box', async () => {
    threadCommentStore.openDraft(SID, { id: null, msgId: 'm1', messageUuid: 'u1', quote, at: 5, passage: 'Redis', body: 'Not yet' });
    const { container } = render(PromptEditor, { sessionId: SID });
    await fireEvent.click(screen.getByRole('button', { name: 'To prompt' }));

    expect(threadCommentStore.list(SID)).toEqual([]);
    expect(threadCommentStore.draft(SID)).toBeNull();
    await waitFor(() => expect(container.querySelector('textarea')!.value).toBe('> Use Redis?\n\nNo.\n\n> Redis\n\nNot yet\n\n> Which port?\n\n8080'));
  });

  it('deletes one from the list', async () => {
    render(PromptEditor, { sessionId: SID });
    await fireEvent.click(screen.getAllByRole('button', { name: 'Delete comment' })[0]);
    expect(threadCommentStore.list(SID).map((c) => c.body)).toEqual(['8080']);
  });
});

describe('PromptEditor: lists for a screen reader and the keyboard', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
    mockGroveBench.listFiles.mockResolvedValue(['src/app.ts', 'src/apple.ts']);
    messageStore.systemInfoBySession = { [SID]: { slashCommands: Array.from({ length: 12 }, (_, i) => `cmd-${i}`) } } as never;
  });
  afterEach(() => { cleanup(); messageStore.systemInfoBySession = {}; });

  async function type(text: string) {
    render(PromptEditor, { sessionId: SID });
    const box = document.querySelector('textarea')!;
    box.focus();
    box.value = text;
    box.setSelectionRange(text.length, text.length);
    await fireEvent.input(box);
    return box;
  }
  /** The row the box says the keys are on. */
  const active = (box: HTMLElement) => document.getElementById(box.getAttribute('aria-activedescendant') ?? '');

  it('is a named text box, and a combobox only while a list is open', async () => {
    const box = await type('hello');
    expect(box).toHaveAccessibleName('Message');
    expect(box).not.toHaveAttribute('role');
    expect(box).not.toHaveAttribute('aria-expanded');
  });

  it('points at the slash command the arrows are on, and scrolls to it', async () => {
    const box = await type('/cmd');
    expect(box).toHaveAttribute('role', 'combobox');
    const list = document.getElementById(box.getAttribute('aria-controls')!);
    expect(list).toHaveAccessibleName('Commands');
    await waitFor(() => expect(active(box)).toHaveAttribute('aria-selected', 'true'));
    expect(active(box)).toHaveTextContent('/cmd-0');

    scrollIntoView.mockClear();
    for (let i = 0; i < 9; i++) await fireEvent.keyDown(box, { key: 'ArrowDown' });
    await waitFor(() => expect(active(box)).toHaveAttribute('aria-selected', 'true'));
    expect(active(box)).toHaveTextContent('/cmd-9');
    expect(screen.getAllByRole('option', { selected: true })).toEqual([active(box)]);
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(active(box)));
  });

  it('Shift+Tab leaves the box without taking a command, and closes the list', async () => {
    const box = await type('/cmd');
    expect(await fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(box).toHaveValue('/cmd');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('points at the file the arrows are on', async () => {
    const box = await type('see @app');
    await screen.findByTitle('src/app.ts');
    await waitFor(() => expect(active(box)).toHaveAttribute('aria-selected', 'true'));
    const first = active(box);
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    await waitFor(() => expect(active(box)).not.toBe(first));
    expect(active(box)).toHaveAttribute('aria-selected', 'true');
  });

  it("leaves an input method's Enter alone", async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
    const box = await type('こんにちは');
    expect(await fireEvent.keyDown(box, { key: 'Enter', isComposing: true })).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(submit).toHaveBeenCalledOnce();
    submit.mockRestore();
  });

  it('goes back to the box when Send is pressed with the keyboard', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
    const box = await type('go');
    const send = screen.getByRole('button', { name: 'Send' });
    send.focus();
    await fireEvent.click(send);
    await waitFor(() => expect(box).toHaveFocus());
    submit.mockRestore();
  });
});

describe('PromptEditor: messages put aside', () => {
  const image = { type: 'image' as const, name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' };
  const altS = { key: 's', code: 'KeyS', altKey: true };
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  const type = (text: string) => fireEvent.input(box(), { target: { value: text } });
  const aside = () => promptStash.list(SID).map((p) => p.text);
  /** The note button's list, opened. */
  async function openList() {
    await fireEvent.click(screen.getByRole('button', { name: /[Pp]ut aside$/ }));
    return within(screen.getByRole('dialog', { name: 'Put aside' }));
  }

  beforeEach(() => {
    messageStore.destroyAllSessions();
    messageStore.messagesBySession = { [SID]: [] };
    promptStash.clear(SID);
  });
  afterEach(() => { cleanup(); promptStash.clear(SID); });

  it('Alt+S puts the text and files aside, and brings them back into the empty box', async () => {
    messageStore.setAttachments(SID, [image]);
    render(PromptEditor, { sessionId: SID });
    await type('half a\nmessage');
    await fireEvent.keyDown(box(), altS);

    expect(box().value).toBe('');
    expect(screen.queryByRole('button', { name: /Remove shot\.png/ })).not.toBeInTheDocument();
    expect(screen.getByText(/^Put aside\. Alt\+S in the empty box brings it back/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 message put aside' })).toHaveTextContent('1');
    const list = await openList();
    expect(list.getByText('half a')).toBeInTheDocument();
    expect(list.getByText('+1 line')).toBeInTheDocument();
    expect(list.getByText('1 file')).toBeInTheDocument();

    await fireEvent.keyDown(box(), altS);
    expect(box().value).toBe('half a\nmessage');
    expect(messageStore.getAttachments(SID)).toEqual([image]);
    expect(aside()).toEqual([]);
    expect(screen.queryByText(/^Put aside\./)).not.toBeInTheDocument();
  });

  it('works on a Russian layout, once while held, and not with Ctrl (AltGr)', async () => {
    render(PromptEditor, { sessionId: SID });
    await type('later');
    await fireEvent.keyDown(box(), { ...altS, ctrlKey: true });
    expect(box().value).toBe('later');
    await fireEvent.keyDown(box(), { ...altS, key: 'ы' });
    await fireEvent.keyDown(box(), { ...altS, key: 'ы', repeat: true });
    expect(box().value).toBe('');
    expect(aside()).toEqual(['later']);
  });

  it('swaps what is typed with the one clicked', async () => {
    promptStash.add(SID, 'older', []);
    promptStash.add(SID, 'newer', []);
    render(PromptEditor, { sessionId: SID });
    await type('typed');
    await fireEvent.click((await openList()).getByRole('button', { name: 'older' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(box().value).toBe('older');
    await waitFor(() => expect(box()).toHaveFocus());
    expect(aside()).toEqual(['newer', 'typed']);
    // The box isn't empty, so Alt+S wouldn't bring it back.
    expect(screen.getByText('What you had typed is put aside. The note button, "2 messages put aside", brings it back.')).toBeInTheDocument();
  });

  it('has a button in its list too, off with nothing to put aside', async () => {
    render(PromptEditor, { sessionId: SID });
    const list = await openList();
    const button = list.getByRole('button', { name: /^Put this message aside/ });
    expect(button).toBeDisabled();
    expect(list.getByText('Messages you put aside in this thread wait here.')).toBeInTheDocument();
    await type('later');
    await fireEvent.click(button);
    expect(aside()).toEqual(['later']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(box()).toHaveFocus());
  });

  it('deletes one, with Undo', async () => {
    promptStash.add(SID, 'older', []);
    promptStash.add(SID, 'newer', []);
    render(PromptEditor, { sessionId: SID });
    const [first] = (await openList()).getAllByRole('button', { name: 'Delete message put aside' });
    first.focus();
    await fireEvent.click(first);
    expect(aside()).toEqual(['older']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete message put aside' })).toHaveFocus());

    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(aside()).toEqual(['newer', 'older']);
  });

  it('leaves a queued message being edited alone', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued', typed: { text: 'queued', attachments: [] } });
    promptStash.add(SID, 'later', []);
    render(PromptEditor, { sessionId: SID });
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    const el = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Queued message' });
    await waitFor(() => expect(el.value).toBe('queued'));
    await fireEvent.keyDown(el, altS);
    await fireEvent.click((await openList()).getByRole('button', { name: 'later' }));

    expect(el.value).toBe('queued');
    expect(aside()).toEqual(['later']);
    expect(screen.getByText('Finish editing the queued message first.')).toBeInTheDocument();
  });

  it('waits for files still being read', async () => {
    const file = new File(['x'], 'log.txt', { type: 'text/plain' });
    render(PromptEditor, { sessionId: SID });
    await type('see the log');
    void fireEvent.drop(box(), { dataTransfer: { files: [file], types: ['Files'] } });
    void fireEvent.keyDown(box(), altS);
    await tick();

    expect(aside()).toEqual([]);
    expect(screen.getByText(/Still reading the attached files/)).toBeInTheDocument();
    await waitFor(() => expect(messageStore.getAttachments(SID)).toHaveLength(1));
    await fireEvent.keyDown(box(), altS);
    expect(promptStash.list(SID)[0].attachments.map((a) => a.name)).toEqual(['log.txt']);
  });

  it('works in the larger editor, and says so there', async () => {
    sessionStore.activeSessionId = SID;
    onTestFinished(() => { sessionStore.activeSessionId = null; });
    render(PromptEditor, { sessionId: SID });
    await type('long one');
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the message box' }));
    const dialog = await screen.findByRole('dialog', undefined, { timeout: 20_000 });
    const editor = within(dialog).getByRole<HTMLTextAreaElement>('textbox');
    await fireEvent.keyDown(editor, altS);
    expect(editor.value).toBe('');
    expect(within(dialog).getByText(/Alt\+S in the empty box brings it back/)).toBeInTheDocument();
    await fireEvent.keyDown(editor, altS);
    expect(editor.value).toBe('long one');
  }, 30_000);
});
