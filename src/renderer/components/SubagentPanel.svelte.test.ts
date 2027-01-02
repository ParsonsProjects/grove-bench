import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window rather than stubbing it out.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

import OutputPanel from './OutputPanel.svelte';
import SubagentPanel from './SubagentPanel.svelte';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import type { AgentEvent } from '../../shared/types.js';

const SID = 'subagent-session';

// jsdom has no Web Animations, so each animation here finishes at once.
const realAnimate = Element.prototype.animate;

const agentCall: ChatMessage = {
  kind: 'tool_call', id: 'm1', toolName: 'Agent', toolUseId: 'tu-agent', uuid: 'a1', pending: false,
  toolInput: { description: 'Find what fires the burst', subagent_type: 'Explore', prompt: 'Look for the scheduler' },
  result: 'The burst comes from the 11:00 cron job.',
};
const subagentThread: ChatMessage[] = [
  { kind: 'tool_call', id: 's1', toolName: 'Grep', toolInput: { pattern: 'cron' }, toolUseId: 'tu-grep', uuid: 'b1', pending: false, result: 'serverless.ts', parentToolUseId: 'tu-agent' },
  { kind: 'text', id: 's2', text: 'I sent the full report to your caller.', uuid: 'b2', parentToolUseId: 'tu-agent' },
];

beforeEach(() => {
  Element.prototype.animate = function () {
    const animation = { onfinish: null as null | (() => void), cancel() {}, currentTime: 0 };
    queueMicrotask(() => animation.onfinish?.());
    return animation as unknown as Animation;
  };
  store.activeSessionId = SID;
  messageStore.messagesBySession = {
    [SID]: [{ kind: 'user', id: 'u1', text: 'why the burst?' }, agentCall, ...subagentThread, { kind: 'text', id: 'm2', text: 'The cause is the cron job.', uuid: 'a2' }],
  };
  messageStore.viewModeBySession = { [SID]: 'focus' };
  messageStore.setHistoryLoaded(SID, true);
  backgroundTaskStore.tasksBySession = {};
  subagentPanelStore.close();
  markdownPreviewStore.close();
});

afterEach(() => {
  // Unmount first: an outro still needs the animate stub.
  cleanup();
  Element.prototype.animate = realAnimate;
});

describe('the thread and a subagent', () => {
  it('shows the subagent as one line, and none of its messages, even in Focus', () => {
    const { getByRole, queryByText, getByText } = render(OutputPanel, { sessionId: SID });

    const line = getByRole('button', { name: /Find what fires the burst/ });
    expect(line).toHaveTextContent('Explore');
    expect(line).toHaveTextContent('1 call');
    expect(line).toHaveTextContent('done');
    expect(queryByText('I sent the full report to your caller.')).toBeNull();
    expect(getByText('The cause is the cron job.')).toBeInTheDocument();
  });

  it('opens the subagent\'s thread from its line', async () => {
    const { getByRole } = render(OutputPanel, { sessionId: SID });
    await fireEvent.click(getByRole('button', { name: /Find what fires the burst/ }));
    expect(subagentPanelStore.isShowing(SID, 'tu-agent')).toBe(true);
  });

  it('shows a background subagent as running while its task is', () => {
    backgroundTaskStore.tasksBySession = {
      [SID]: { bg: { taskId: 'bg', toolUseId: 'tu-agent', description: '', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 } },
    };
    const { getByRole } = render(OutputPanel, { sessionId: SID });
    const line = getByRole('button', { name: /Find what fires the burst/ });
    expect(line).not.toHaveTextContent('done');
    expect(line).toHaveTextContent('running');
  });
});

describe('a background subagent that ended', () => {
  const start: AgentEvent = { type: 'task_started', taskId: 'bg', toolUseId: 'tu-agent', description: 'Find it', taskType: 'local_agent' };
  const listed: AgentEvent = { type: 'background_tasks_changed', tasks: [{ taskId: 'bg', taskType: 'local_agent', description: 'Find it' }], at: 1 };
  const exit: AgentEvent = { type: 'process_exit' };
  const ended = (taskStatus: 'completed' | 'failed' | 'stopped'): AgentEvent => ({ type: 'task_notification', taskId: 'bg', taskStatus, summary: 'x', outputFile: '' });

  afterEach(() => backgroundTaskStore.destroy(SID));

  async function shown() {
    subagentPanelStore.show(SID, 'tu-agent');
    render(SubagentPanel);
    const { getByRole } = render(OutputPanel, { sessionId: SID });
    await tick();
    return {
      line: getByRole('button', { name: /Explore.*Find what fires the burst/ }),
      panel: getByRole('complementary', { name: 'Subagent thread' }),
    };
  }

  it.each([
    ['failed', ended('failed'), 'failed'],
    ['stopped', ended('stopped'), 'stopped'],
    ['went with its agent', exit, 'stopped'],
    ['finished', ended('completed'), 'done'],
  ])('%s: its line and its panel say so', async (_, end, word) => {
    for (const e of [start, listed, end]) messageStore.ingestEvent(SID, e);
    const { line, panel } = await shown();
    expect(line).toHaveAccessibleName(new RegExp(`${word} \u203a$`));
    expect(panel).toHaveTextContent(new RegExp(`Explore\\s*·\\s*${word}`));
  });

  it('runs again once resumed', async () => {
    for (const e of [start, listed, ended('failed'), { ...start, toolUseId: 'tu-message' }]) messageStore.ingestEvent(SID, e);
    const { line, panel } = await shown();
    expect(line).toHaveTextContent('running');
    expect(panel).toHaveTextContent('running');
  });
});

describe('SubagentPanel', () => {
  it('shows the subagent\'s prompt, tool calls and report in its own view', async () => {
    subagentPanelStore.setViewMode('detailed');
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByRole, getByText, getByLabelText } = render(SubagentPanel);
    await tick();

    const panel = getByRole('complementary', { name: 'Subagent thread' });
    expect(panel).toHaveTextContent('Find what fires the burst');
    expect(panel).toHaveTextContent('Subagent · Explore');
    expect(getByText('Look for the scheduler')).toBeInTheDocument();
    expect(getByText('I sent the full report to your caller.')).toBeInTheDocument();
    expect(panel).toHaveTextContent('Grep');
    // Not the conversation's own messages.
    expect(panel).not.toHaveTextContent('The cause is the cron job.');
    // Its view picker, without the dot that sets it apart from the Thread tab's name.
    expect(getByLabelText(/Subagent view: Detailed/).textContent?.trim()).toBe('Detailed');
  });

  const pressEsc = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

  it('closes on Esc from inside it, but not from the message box beside it', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByRole } = render(SubagentPanel);
    await tick();

    const box = document.body.appendChild(document.createElement('textarea'));
    pressEsc(box);
    expect(subagentPanelStore.open).toBe(true);
    box.remove();

    // Focused as it opens, so Esc works at once.
    const panel = getByRole('complementary', { name: 'Subagent thread' });
    expect(panel.contains(document.activeElement)).toBe(true);
    pressEsc(document.activeElement!);
    expect(subagentPanelStore.open).toBe(false);
  });

  it('gives the keyboard back when it closes', async () => {
    const before = document.body.appendChild(document.createElement('button'));
    try {
      before.focus();
      render(SubagentPanel);
      subagentPanelStore.show(SID, 'tu-agent');
      await waitFor(() => expect(before).not.toHaveFocus());
      pressEsc(document.activeElement!);
      await waitFor(() => expect(before).toHaveFocus());
    } finally {
      before.remove();
    }
  });

  it('leaves Esc to its view picker while the list is open', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByLabelText } = render(SubagentPanel);
    await tick();
    const picker = getByLabelText(/Subagent view/);
    picker.focus();
    await fireEvent.keyDown(picker, { key: 'Enter' });
    await waitFor(() => expect(picker).toHaveAttribute('aria-expanded', 'true'));
    pressEsc(picker);
    expect(subagentPanelStore.open).toBe(true);
    await waitFor(() => expect(picker).toHaveAttribute('aria-expanded', 'false'));
  });

  it('leaves Esc to a dialog or menu open in it', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByRole } = render(SubagentPanel);
    await tick();

    // As bits-ui does for its dialogs and menus.
    const inner = getByRole('button', { name: /Prompt/ });
    inner.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    pressEsc(inner);
    expect(subagentPanelStore.open).toBe(true);
  });

  it('stays open in its thread when another thread is opened', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    render(SubagentPanel);
    await tick();

    store.activeSessionId = 'another';
    await tick();
    expect(subagentPanelStore.open).toBe(true);
  });

  it('stays open while its thread\'s history replays, and closes if its call never comes back', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    render(SubagentPanel);
    await tick();

    // A pane mounting again (a thread resumed) empties its messages to replay them.
    messageStore.setHistoryLoaded(SID, false);
    messageStore.messagesBySession = { [SID]: [] };
    await tick();
    expect(subagentPanelStore.open).toBe(true);

    messageStore.setHistoryLoaded(SID, true);
    await tick();
    expect(subagentPanelStore.open).toBe(false);
  });

  it('closes once its call is gone (rewound away)', async () => {
    subagentPanelStore.show(SID, 'tu-agent');
    render(SubagentPanel);
    await tick();

    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'u1', text: 'why the burst?' }] };
    await tick();
    expect(subagentPanelStore.open).toBe(false);
  });

  it('says what a running subagent is doing when the view hides its calls', async () => {
    messageStore.messagesBySession = {
      [SID]: [
        { ...agentCall, pending: true, result: undefined },
        { kind: 'tool_call', id: 's1', toolName: 'Bash', toolInput: { command: 'node runs.mjs' }, toolUseId: 'tu-bash', uuid: 'b1', pending: true, parentToolUseId: 'tu-agent' },
      ],
    };
    subagentPanelStore.setViewMode('focus');
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByText } = render(SubagentPanel);
    await tick();
    expect(getByText('Working...').parentElement).toHaveTextContent('Working... Bash node runs.mjs');
  });

  it('falls back to the result for a subagent recorded without its thread', async () => {
    messageStore.messagesBySession = { [SID]: [agentCall] };
    subagentPanelStore.show(SID, 'tu-agent');
    const { getByText } = render(SubagentPanel);
    await tick();
    expect(getByText('The burst comes from the 11:00 cron job.')).toBeInTheDocument();
  });
});
