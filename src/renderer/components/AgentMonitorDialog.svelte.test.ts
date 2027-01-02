import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import AgentMonitorDialog from './AgentMonitorDialog.svelte';
import AgentMonitorTrigger from './AgentMonitorTrigger.svelte';
import { agentMonitorStore } from '../stores/agentMonitor.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore, type ChatMessage, type ChatToolCallMessage } from '../stores/messages.svelte.js';
import { FINISHED_KEEP_MS } from '../lib/agent-monitor.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

function call(toolUseId: string, toolName: string, toolInput: unknown, extra: Partial<ChatToolCallMessage> = {}): ChatToolCallMessage {
  return { kind: 'tool_call', id: toolUseId, uuid: toolUseId, toolUseId, toolName, toolInput, pending: false, ...extra };
}

const permission: ChatMessage = { kind: 'permission', id: 'p1', requestId: 'r1', toolName: 'Edit', toolInput: { file_path: '/repo/a.ts' }, toolUseId: 'tp', resolved: false };

/** A working thread with a subagent in the turn, one in the background and a
 *  dev server; one waiting on you; one idle. */
function seed() {
  store.sessions = [
    { id: 'work', branch: 'feat-work', repoPath: 'C:/dev/grove-bench', status: 'running', displayName: 'Sidebar revamp' },
    { id: 'wait', branch: 'feat-wait', repoPath: 'C:/dev/api', status: 'running', displayName: 'Fix OAuth refresh' },
    { id: 'idle', branch: 'feat-idle', repoPath: 'C:/dev/api', status: 'running', displayName: 'Flaky e2e retries' },
  ];
  messageStore.messagesBySession = {
    work: [
      call('fg', 'Agent', { subagent_type: 'Explore', description: 'Find the callers', prompt: 'Find every caller of setActiveTab.' }, { pending: true }),
      call('fg-grep', 'Grep', { pattern: 'setActiveTab' }, { pending: true, parentToolUseId: 'fg' }),
      call('bg', 'Agent', { subagent_type: 'general-purpose', description: 'Check the light theme', prompt: 'Run light-theme.test.ts.' }),
    ],
    wait: [permission],
  };
  messageStore.setIsRunning('work', true);
  messageStore.setIsRunning('wait', true);
  messageStore.activityBySession = { work: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' } };
  backgroundTaskStore.start('work', { type: 'task_started', taskId: 'task-bg', toolUseId: 'bg', description: 'Check the light theme', taskType: 'local_agent' });
  backgroundTaskStore.setLive('work', [{ taskId: 'sh1', taskType: 'local_bash', description: 'npm start' }]);
}

async function openMonitor() {
  agentMonitorStore.open = true;
  render(AgentMonitorDialog);
  await tick();
  return screen.findByRole('dialog', { name: 'Agent monitor' });
}

beforeEach(() => {
  mockGroveBench.stopSession.mockClear();
  seed();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.sessions = [];
  store.activeSessionId = null;
  // Every per-thread entry, the task store's included: Interrupt leaves a
  // stop in progress and a paused queue, Open thread a tab choice.
  messageStore.destroyAllSessions();
  subagentPanelStore.open = false;
  agentMonitorStore.open = false;
  agentMonitorStore.error = '';
  agentMonitorStore.show = 'running';
  agentMonitorStore.query = '';
  agentMonitorStore.selection = null;
  agentMonitorStore.threads = [];
});

describe('AgentMonitorDialog', () => {
  it('lists the running threads with what each is doing, their subagents and shells', async () => {
    const dialog = await openMonitor();
    const threads = within(dialog).getAllByTestId('monitor-thread');
    expect(threads.map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('Sidebar revamp'),
      expect.stringContaining('Fix OAuth refresh'),
    ]);
    expect(threads[0]).toHaveTextContent('Bash npm test');
    expect(threads[1]).toHaveTextContent('Needs you');
    const subagents = within(dialog).getAllByTestId('monitor-subagent');
    expect(subagents).toHaveLength(2);
    expect(subagents[0]).toHaveTextContent('Explore');
    expect(subagents[0]).toHaveTextContent('Grep');
    expect(within(dialog).getByTestId('monitor-shell')).toHaveTextContent('npm start');
    expect(within(dialog).getByTestId('monitor-totals')).toHaveTextContent('1 working 1 needs you 2 subagents 1 in the background');
  });

  it('shows idle threads under All threads, and filters by what is typed', async () => {
    const dialog = await openMonitor();
    expect(within(dialog).queryByText('Flaky e2e retries')).toBeNull();
    await fireEvent.click(within(dialog).getByRole('radio', { name: 'All threads' }));
    expect(within(dialog).getByText('Flaky e2e retries')).toBeInTheDocument();

    await fireEvent.input(within(dialog).getByRole('textbox', { name: 'Filter' }), { target: { value: 'npm start' } });
    const rows = within(dialog).getAllByTestId('monitor-thread');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Sidebar revamp');
  });

  it('stops a background subagent, but only the turn stops one it waits on', async () => {
    const dialog = await openMonitor();
    expect(within(dialog).getByRole('button', { name: "Can't stop Find the callers on its own" })).toBeDisabled();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Stop Check the light theme' }));
    expect(mockGroveBench.stopBackgroundTask).toHaveBeenCalledWith('work', 'task-bg');
  });

  it('stops a shell and interrupts a turn', async () => {
    const dialog = await openMonitor();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Stop npm start' }));
    expect(mockGroveBench.stopBackgroundTask).toHaveBeenCalledWith('work', 'sh1');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Interrupt the turn in Sidebar revamp' }));
    expect(mockGroveBench.stopSession).toHaveBeenCalledWith('work');
  });

  it("shows the command a shell runs under the agent's words for it", async () => {
    backgroundTaskStore.setLive('work', [{ taskId: 'sh1', taskType: 'local_bash', description: 'Start the server', command: 'npm run dev' }]);
    const dialog = await openMonitor();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Start the server' }));
    expect(within(dialog).getByText('npm run dev')).toBeInTheDocument();
  });

  it('keeps the keyboard by a row whose Stop button goes', async () => {
    const dialog = await openMonitor();
    const stop = within(dialog).getByRole('button', { name: 'Interrupt the turn in Fix OAuth refresh' });
    stop.focus();
    await fireEvent.click(stop);
    // Nothing runs in it now: its row stays while the keyboard is there.
    expect(stop).toHaveFocus();
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    await fireEvent.click(stop);
    expect(mockGroveBench.stopSession).toHaveBeenCalledTimes(1);

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + FINISHED_KEEP_MS);
    agentMonitorStore.refresh();
    await tick();
    expect(stop).not.toBeInTheDocument();
    // The one before it.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Show npm start' })).toHaveFocus(), { timeout: 5000 });
  });

  /** The thread's turn ends, and the monitor reads it. */
  async function endTurn(id: string) {
    messageStore.setIsRunning(id, false);
    messageStore.messagesBySession = { ...messageStore.messagesBySession, [id]: [] };
    agentMonitorStore.refresh();
    await tick();
  }

  it('keeps the row of what finished while the pointer is in the list, and counts only what runs', async () => {
    const dialog = await openMonitor();
    const list = within(dialog).getAllByTestId('monitor-thread')[0].closest('section')!.parentElement!;
    const titles = () => within(dialog).getAllByTestId('monitor-thread').map((r) => r.textContent?.includes('Fix OAuth refresh'));
    await fireEvent.pointerEnter(list);
    await endTurn('wait');
    expect(titles()).toEqual([false, true]);
    expect(within(dialog).getByRole('button', { name: 'Interrupt the turn in Fix OAuth refresh' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getByTestId('monitor-totals')).toHaveTextContent('1 working 0 need you');
    await fireEvent.pointerLeave(list);
    agentMonitorStore.refresh();
    await tick();
    expect(titles()).toEqual([false]);
  });

  it('opens fresh after it was closed with the pointer in the list', async () => {
    const dialog = await openMonitor();
    await fireEvent.pointerEnter(within(dialog).getAllByTestId('monitor-thread')[0].closest('section')!.parentElement!);
    agentMonitorStore.toggle();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 });
    messageStore.setIsRunning('work', false);
    backgroundTaskStore.destroy('work');
    messageStore.setIsRunning('wait', false);
    messageStore.messagesBySession = { work: [], wait: [] };
    store.sessions = store.sessions.filter((s) => s.id !== 'work');
    agentMonitorStore.toggle();
    expect(await screen.findByText('Nothing running', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId('monitor-thread')).toBeNull();
    expect(screen.getByText(/Pick a row/)).toBeInTheDocument();
  });

  it("doesn't keep a row a new filter leaves out", async () => {
    const dialog = await openMonitor();
    await fireEvent.pointerEnter(within(dialog).getAllByTestId('monitor-thread')[0].closest('section')!.parentElement!);
    await fireEvent.input(within(dialog).getByRole('textbox', { name: 'Filter' }), { target: { value: 'oauth' } });
    expect(within(dialog).getAllByTestId('monitor-thread')).toHaveLength(1);
  });

  it('still stops a thread that no longer matches the filter as you go to press it', async () => {
    const dialog = await openMonitor();
    await fireEvent.input(within(dialog).getByRole('textbox', { name: 'Filter' }), { target: { value: 'npm test' } });
    await fireEvent.pointerEnter(within(dialog).getByTestId('monitor-thread').closest('section')!.parentElement!);
    messageStore.activityBySession = { work: { activity: 'tool_starting', toolName: 'Edit', toolSummary: 'src/a.ts' } };
    agentMonitorStore.refresh();
    await tick();
    expect(within(dialog).getByTestId('monitor-thread')).toHaveTextContent('Edit src/a.ts');
    const stop = within(dialog).getByRole('button', { name: 'Interrupt the turn in Sidebar revamp' });
    expect(stop).not.toHaveAttribute('aria-disabled');
    await fireEvent.click(stop);
    expect(mockGroveBench.stopSession).toHaveBeenCalledWith('work');
  });

  it('stays on the thread it opened with in the side pane, until you pick another', async () => {
    const dialog = await openMonitor();
    const details = within(dialog).getByRole('complementary', { name: 'Details' });
    expect(within(details).getByRole('heading', { name: 'Sidebar revamp' })).toBeInTheDocument();
    backgroundTaskStore.tasksBySession = {};
    backgroundTaskStore.shellsBySession = {};
    await endTurn('work');
    expect(within(dialog).queryByRole('button', { name: 'Show Sidebar revamp' })).toBeNull();
    expect(within(details).getByRole('heading', { name: 'Sidebar revamp' })).toBeInTheDocument();
    expect(within(details).queryByRole('button', { name: 'Interrupt turn' })).toBeNull();
    // Closed since: nothing, rather than another thread.
    store.sessions = store.sessions.filter((s) => s.id !== 'work');
    agentMonitorStore.refresh();
    await tick();
    expect(within(details).getByText(/Pick a row/)).toBeInTheDocument();
  });

  it('stays on a subagent or a shell that has finished, with nothing left to stop', async () => {
    const dialog = await openMonitor();
    const details = within(dialog).getByRole('complementary', { name: 'Details' });
    const stops = () => within(details).queryAllByRole('button', { name: /Stop|Interrupt/ }).map((b) => b.textContent?.trim());

    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show npm start' }));
    expect(stops()).toEqual(['Stop shell']);
    backgroundTaskStore.shellsBySession = {};
    agentMonitorStore.refresh();
    await tick();
    expect(within(dialog).queryByTestId('monitor-shell')).toBeNull();
    expect(within(details).getByRole('heading', { name: 'npm start' })).toBeInTheDocument();
    expect(within(details).getByText('It has finished.')).toBeInTheDocument();
    expect(stops()).toEqual([]);

    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Check the light theme' }));
    expect(stops()).toEqual(['Stop subagent']);
    backgroundTaskStore.tasksBySession = {};
    agentMonitorStore.refresh();
    await tick();
    expect(within(details).getByRole('heading', { name: 'Check the light theme' })).toBeInTheDocument();
    expect(within(details).getByText('Finished')).toBeInTheDocument();
    // Its thread's turn still runs, but isn't what was picked.
    expect(stops()).toEqual([]);
  });

  it('shows a finished subagent picked from the row it left', async () => {
    const dialog = await openMonitor();
    await fireEvent.pointerEnter(within(dialog).getAllByTestId('monitor-thread')[0].closest('section')!.parentElement!);
    backgroundTaskStore.tasksBySession = {};
    agentMonitorStore.refresh();
    await tick();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Check the light theme' }));
    const details = within(dialog).getByRole('complementary', { name: 'Details' });
    expect(within(details).getByText('Run light-theme.test.ts.')).toBeInTheDocument();
    expect(within(details).queryByRole('button', { name: /Stop|Interrupt/ })).toBeNull();
  });

  it('stops nothing with a click on a Stop that came under a pointer lying still', async () => {
    const dialog = await openMonitor();
    const stop = within(dialog).getByRole('button', { name: 'Interrupt the turn in Fix OAuth refresh' });
    // jsdom lays nothing out: nothing is under the pointer before the redraw,
    // and the Stop after it.
    document.elementFromPoint = vi.fn().mockReturnValueOnce(null).mockReturnValue(stop);
    try {
      await fireEvent.pointerMove(stop, { clientX: 10, clientY: 10 });
      messageStore.setIsRunning('idle', true);
      agentMonitorStore.refresh();
      await tick();
      await fireEvent.click(stop, { detail: 1 });
      // The browser's own move, from the same place.
      await fireEvent.pointerMove(stop, { clientX: 10, clientY: 10 });
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000);
      await fireEvent.click(stop, { detail: 1 });
      expect(mockGroveBench.stopSession).not.toHaveBeenCalled();
      await fireEvent.pointerMove(stop, { clientX: 11, clientY: 10 });
      await fireEvent.click(stop, { detail: 1 });
      expect(mockGroveBench.stopSession).toHaveBeenCalledWith('wait');
    } finally {
      delete (document as Partial<Document>).elementFromPoint;
    }
  });

  it('holds back a click only on a Stop that has just moved there, and not for long', async () => {
    store.sessions = [store.sessions[0], store.sessions[2], store.sessions[1]];
    // Rows of 28px, one under another.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = [...document.querySelectorAll('[data-monitor-row]')].indexOf(this.closest('[data-monitor-row]')!);
      return new DOMRect(0, at * 28, 20, 20);
    });
    const dialog = await openMonitor();
    const stop = (name: string) => within(dialog).getByRole('button', { name: `Interrupt the turn in ${name}` });
    const press = (el: HTMLElement, detail = 1) => fireEvent.click(el, { detail, clientX: 10, clientY: el.getBoundingClientRect().top + 10 });
    const stopped = () => mockGroveBench.stopSession.mock.calls.map(([id]: unknown[]) => id);
    const now = performance.now() + 10_000;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);

    // One listed above it starts, and takes its place.
    messageStore.setIsRunning('idle', true);
    agentMonitorStore.refresh();
    await tick();
    await press(stop('Fix OAuth refresh'));
    await press(stop('Flaky e2e retries'));
    expect(stopped()).toEqual([]);
    // The one above both hasn't moved, and the keyboard is on the button itself.
    await press(stop('Sidebar revamp'));
    await press(stop('Flaky e2e retries'), 0);
    expect(stopped()).toEqual(['work', 'idle']);

    clock.mockReturnValue(now + 600);
    await press(stop('Fix OAuth refresh'));
    expect(stopped()).toEqual(['work', 'idle', 'wait']);
  });

  it('is one Tab stop with the arrow keys, the side pane following', async () => {
    const dialog = await openMonitor();
    const show = (name: string) => within(dialog).getByRole('button', { name: `Show ${name}` });
    const stops = () => [...dialog.querySelectorAll<HTMLElement>('[data-monitor-row] button')].filter((b) => b.tabIndex === 0 && !b.hasAttribute('disabled')).map((b) => b.getAttribute('aria-label'));
    expect(stops()).toEqual(['Show Sidebar revamp', 'Interrupt the turn in Sidebar revamp']);
    show('Sidebar revamp').focus();
    await fireEvent.keyDown(show('Sidebar revamp'), { key: 'ArrowDown' });
    expect(show('Find the callers')).toHaveFocus();
    expect(within(dialog).getByRole('complementary', { name: 'Details' })).toHaveTextContent('Find every caller of setActiveTab.');
    await fireEvent.keyDown(show('Find the callers'), { key: 'End' });
    expect(show('Fix OAuth refresh')).toHaveFocus();
    expect(stops()).toEqual(['Show Fix OAuth refresh', 'Interrupt the turn in Fix OAuth refresh']);
    // From a row's Stop too, to a row, never to another Stop.
    const stop = within(dialog).getByRole('button', { name: 'Interrupt the turn in Fix OAuth refresh' });
    stop.focus();
    await fireEvent.keyDown(stop, { key: 'ArrowUp' });
    expect(show('npm start')).toHaveFocus();
    await fireEvent.keyDown(show('npm start'), { key: 'Home' });
    expect(show('Sidebar revamp')).toHaveFocus();
    expect(mockGroveBench.stopSession).not.toHaveBeenCalled();
  });

  it('goes through the rows in the order drawn, when the projects take turns', async () => {
    store.sessions = [...store.sessions, { id: 'late', branch: 'feat-late', repoPath: 'C:/dev/grove-bench', status: 'running', displayName: 'Board columns' }];
    messageStore.setIsRunning('late', true);
    const dialog = await openMonitor();
    const drawn = [...dialog.querySelectorAll<HTMLElement>('[data-monitor-show]')];
    expect(drawn.map((b) => b.getAttribute('aria-label')).slice(-3)).toEqual(['Show npm start', 'Show Board columns', 'Show Fix OAuth refresh']);
    drawn[0].focus();
    for (const next of drawn.slice(1)) {
      await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
      expect(next).toHaveFocus();
    }
    await fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(drawn[0]).toHaveFocus();
    await fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(drawn.at(-1)).toHaveFocus();
  });

  it("leaves room for what a subagent was asked, however long its kind's name", async () => {
    messageStore.messagesBySession = { work: [call('fg', 'Agent', { subagent_type: 'pr-review-toolkit:silent-failure-hunter', description: 'Check the errors', prompt: 'p' }, { pending: true })] };
    const dialog = await openMonitor();
    // In the list, and under its thread in the side pane.
    const names = within(dialog).getAllByText('pr-review-toolkit:silent-failure-hunter');
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toHaveClass('truncate', 'max-w-1/2');
  });

  it("shows a subagent's ask, and opens the thread it is in", async () => {
    const dialog = await openMonitor();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Find the callers' }));
    expect(within(dialog).getByRole('button', { name: 'Show Find the callers' })).toHaveAttribute('aria-current', 'true');
    const details = within(dialog).getByRole('complementary', { name: 'Details' });
    expect(within(details).getByText('Find every caller of setActiveTab.')).toBeInTheDocument();
    expect(within(details).getByText('in the turn')).toBeInTheDocument();

    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Fix OAuth refresh' }));
    await fireEvent.click(within(details).getByRole('button', { name: 'Open thread' }));
    expect(store.activeSessionId).toBe('wait');
    expect(agentMonitorStore.open).toBe(false);
  });

  it('counts and lists a thread starting up as working, as the title bar does', async () => {
    store.sessions = [...store.sessions, { id: 'boot', branch: 'feat-boot', repoPath: 'C:/dev/api', status: 'starting', displayName: 'Rate limiter' }];
    const dialog = await openMonitor();
    expect(within(dialog).getByTestId('monitor-totals')).toHaveTextContent('2 working');
    expect(within(dialog).getByText('Rate limiter')).toBeInTheDocument();
  });

  it('lists a background workflow from its task, and opens its thread', async () => {
    backgroundTaskStore.start('idle', { type: 'task_started', taskId: 'wf', description: 'Release checklist', taskType: 'local_workflow' });
    const dialog = await openMonitor();
    const row = within(dialog).getAllByTestId('monitor-subagent').find((r) => r.textContent?.includes('Release checklist'));
    expect(row).toHaveTextContent('workflow');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show Release checklist' }));
    const details = within(dialog).getByRole('complementary', { name: 'Details' });
    await fireEvent.click(within(details).getByRole('button', { name: 'Open thread' }));
    expect(store.activeSessionId).toBe('idle');
    expect(subagentPanelStore.open).toBe(false);
  });

  it('says when nothing is running', async () => {
    messageStore.messagesBySession = {};
    messageStore.isRunning = {};
    backgroundTaskStore.tasksBySession = {};
    backgroundTaskStore.shellsBySession = {};
    const dialog = await openMonitor();
    expect(within(dialog).getByText('Nothing running')).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Show all threads' }));
    expect(within(dialog).getAllByTestId('monitor-thread')).toHaveLength(3);
  });
});

describe('AgentMonitorTrigger', () => {
  it('counts the threads that need you and are working, as the chips do, and opens the monitor', async () => {
    render(AgentMonitorTrigger);
    const trigger = screen.getByTestId('agent-monitor-trigger');
    expect(trigger).toHaveAttribute('title', 'Agent monitor (Ctrl+Shift+A): 1 needs you, 1 working');
    expect(within(trigger).getByTitle('1 needs you')).toBeInTheDocument();
    expect(within(trigger).getByTitle('1 working')).toBeInTheDocument();
    await fireEvent.click(trigger);
    expect(agentMonitorStore.open).toBe(true);
  });

  it('says when nothing is running', () => {
    messageStore.messagesBySession = {};
    messageStore.isRunning = {};
    // A background subagent still running keeps its thread working, as in the sidebar.
    backgroundTaskStore.tasksBySession = {};
    render(AgentMonitorTrigger);
    expect(screen.getByTestId('agent-monitor-trigger')).toHaveAttribute('title', 'Agent monitor (Ctrl+Shift+A): nothing running');
  });
});
