import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import StatusBar from './StatusBar.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { agentModelsStore } from '../stores/agentModels.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { rateLimitStore } from '../stores/rateLimit.svelte.js';
import { usageStore } from '../stores/usage.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
import { usageReportStore } from '../stores/usageReport.svelte.js';
import { CONTROL_IDS } from '../../shared/types.js';
import type { ThreadUsage } from '../../shared/types.js';

const ACTIVE = 's-active';
const HIDDEN = 's-hidden';

beforeEach(() => {
  store.sessions = [
    { id: ACTIVE, branch: 'feat-a', repoPath: '/repo', status: 'running', agentType: 'claude-code' },
    { id: HIDDEN, branch: 'feat-b', repoPath: '/repo', status: 'running', agentType: 'claude-code' },
  ] as any;
  store.activeSessionId = ACTIVE;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.sessions = [];
  store.activeSessionId = null;
});

describe('StatusBar keyboard shortcuts', () => {
  // Every conversation's WorkspacePane (and so its StatusBar) is mounted at
  // once, so a window shortcut must only reach the active conversation.
  it.each([
    ['m', CONTROL_IDS.permissionMode],
    ['t', CONTROL_IDS.thinking],
    ['e', CONTROL_IDS.effort],
  ])('Alt+%s cycles %s on the active conversation only', async (key, controlId) => {
    const cycle = vi.spyOn(messageStore, 'cycleControl').mockImplementation(() => {});
    render(StatusBar, { props: { sessionId: ACTIVE } });
    render(StatusBar, { props: { sessionId: HIDDEN } });

    await fireEvent.keyDown(window, { key, altKey: true });

    expect(cycle).toHaveBeenCalledTimes(1);
    expect(cycle).toHaveBeenCalledWith(ACTIVE, controlId);
  });

  it('does nothing when no conversation is active', async () => {
    store.activeSessionId = null;
    const cycle = vi.spyOn(messageStore, 'cycleControl').mockImplementation(() => {});
    render(StatusBar, { props: { sessionId: ACTIVE } });
    render(StatusBar, { props: { sessionId: HIDDEN } });

    await fireEvent.keyDown(window, { key: 'm', altKey: true });

    expect(cycle).not.toHaveBeenCalled();
  });

  it('says what the shortcut set, to a screen reader', async () => {
    messageStore.controlsBySession[ACTIVE] = {
      descriptors: [{ id: 'effort', label: 'Effort', default: 'high', options: [{ value: 'high', label: 'High' }, { value: 'max', label: 'Max' }] }],
      values: {},
    };
    vi.spyOn(messageStore, 'cycleControl').mockImplementation(() => {
      messageStore.controlsBySession[ACTIVE].values = { effort: 'max' };
    });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await fireEvent.keyDown(window, { key: 'e', altKey: true });
    expect(screen.getByText('Effort: Max')).toHaveAttribute('role', 'status');
    delete messageStore.controlsBySession[ACTIVE];
  });
});

describe('StatusBar rate limit', () => {
  afterEach(() => rateLimitStore.destroy(ACTIVE));

  it('marks the activity lozenge amber, and says why in its popup', async () => {
    rateLimitStore.set(ACTIVE, { status: 'allowed_warning', utilization: 0.85 });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    const lozenge = screen.getByTestId('activity');
    expect(lozenge).toHaveAccessibleName('Activity: Ready');
    expect(lozenge.querySelector('.bg-status-attention')).not.toBeNull();
    expect(lozenge.getAttribute('title')).toContain('rate limit warning');

    await fireEvent.click(lozenge);
    expect(screen.getByTestId('rate-limit').textContent).toMatch(/Rate limit warning\s+\(85%\)/);
  });

  it('says so in the lozenge once requests are refused', () => {
    rateLimitStore.set(ACTIVE, { status: 'rejected' });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity')).toHaveTextContent('Rate limited');
  });

  it('shows nothing while requests are allowed', async () => {
    rateLimitStore.set(ACTIVE, { status: 'allowed' });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity').querySelector('.bg-status-attention')).toBeNull();
    await fireEvent.click(screen.getByTestId('activity'));
    expect(screen.queryByTestId('rate-limit')).toBeNull();
  });
});

describe('StatusBar context grove', () => {
  afterEach(() => {
    vi.useRealTimers();
    settingsStore.current = { ...settingsStore.current, groveCharacters: true };
    for (const id of [ACTIVE, HIDDEN]) {
      delete messageStore.usageBySession[id];
      delete messageStore.contextWindowBySession[id];
    }
  });

  function useContext(tokens: number) {
    messageStore.contextWindowBySession[ACTIVE] = 200_000;
    messageStore.usageBySession[ACTIVE] = { inputTokens: tokens, cacheReadTokens: 0, cacheCreationTokens: 0 };
  }

  /** Every drawn run, as path data: more grove, more of it. */
  const drawn = (el: HTMLElement) => [...el.querySelectorAll('path')].map((p) => p.getAttribute('d')).join('');

  it('stands a few small plants before any context is used', () => {
    const { getByTestId } = render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(getByTestId('context-grove').querySelectorAll('path').length).toBeGreaterThan(0);
  });

  it('grows as the context fills', async () => {
    vi.useFakeTimers();
    const empty = render(StatusBar, { props: { sessionId: ACTIVE } });
    const before = drawn(empty.getByTestId('context-grove')).length;
    empty.unmount();
    useContext(100_000);
    const { getByTestId } = render(StatusBar, { props: { sessionId: ACTIVE } });
    // The open conversation's grove grows in, so give it time to.
    await vi.advanceTimersByTimeAsync(5000);
    expect(drawn(getByTestId('context-grove')).length).toBeGreaterThan(before);
  });

  it('shows a hidden conversation\'s grove at once', () => {
    messageStore.contextWindowBySession[HIDDEN] = 200_000;
    messageStore.usageBySession[HIDDEN] = { inputTokens: 100_000, cacheReadTokens: 0, cacheCreationTokens: 0 };
    const { getByTestId } = render(StatusBar, { props: { sessionId: HIDDEN } });
    expect(getByTestId('context-grove').querySelectorAll('path').length).toBeGreaterThan(0);
  });

  it('is hidden with grove characters off', () => {
    settingsStore.current = { ...settingsStore.current, groveCharacters: false };
    useContext(100_000);
    const { queryByTestId } = render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(queryByTestId('context-grove')).toBeNull();
  });
});

/** The thread's agent, which can summarise the thread unless told not to. */
function claudeAgent(compact = true) {
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: { compact }, isDefault: true }];
  agentsStore.loaded = true;
}

describe('StatusBar context actions', () => {
  beforeEach(() => claudeAgent());
  afterEach(() => {
    delete messageStore.usageBySession[ACTIVE];
    delete messageStore.contextWindowBySession[ACTIVE];
    agentsStore.list = [];
    agentsStore.loaded = false;
  });

  async function openContext(usage: Partial<(typeof messageStore.usageBySession)[string]> = {}) {
    messageStore.contextWindowBySession[ACTIVE] = 200_000;
    messageStore.usageBySession[ACTIVE] = { inputTokens: 150_000, cacheReadTokens: 0, cacheCreationTokens: 0, ...usage };
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await fireEvent.click(screen.getByRole('button', { name: 'Context 75% used. Click for details.' }));
  }

  it('lists what of the context came from the cache', async () => {
    await openContext({ inputTokens: 2_000, cacheReadTokens: 140_000, cacheCreationTokens: 8_000 });
    expect(screen.getByText('Non-cached').nextElementSibling).toHaveTextContent('2.0k');
    expect(screen.getByText('Cache read').nextElementSibling).toHaveTextContent('140.0k');
  });

  it('leaves the cache split out for a count after a compaction, which has none', async () => {
    await openContext({ noCacheSplit: true });
    expect(screen.getByText('Used (total input)').nextElementSibling).toHaveTextContent('150.0k');
    expect(screen.queryByText('Non-cached')).toBeNull();
  });

  it('shows the thread\'s output from main\'s totals, not the per-reply usage events', async () => {
    const getThreadUsage = window.groveBench.getThreadUsage as ReturnType<typeof vi.fn>;
    getThreadUsage.mockResolvedValueOnce({ spendUsd: 0, tokens: { input: 90_000, output: 12_300 } });
    await openContext();
    expect(getThreadUsage).toHaveBeenCalledWith(ACTIVE);
    await waitFor(() => expect(screen.getByText('Output, this thread').nextElementSibling).toHaveTextContent('12.3k'));
  });

  it('asks for the output again when a turn ends while it is open', async () => {
    const getThreadUsage = window.groveBench.getThreadUsage as ReturnType<typeof vi.fn>;
    getThreadUsage.mockResolvedValueOnce({ spendUsd: 0, tokens: { input: 90_000, output: 12_300 } });
    await openContext();
    const output = () => screen.getByText('Output, this thread').nextElementSibling;
    await waitFor(() => expect(output()).toHaveTextContent('12.3k'));

    getThreadUsage.mockResolvedValueOnce({ spendUsd: 0, tokens: { input: 120_000, output: 15_000 } });
    try {
      messageStore.messagesBySession[ACTIVE] = [{ kind: 'result', id: 'r-next', durationMs: 1000 } as any];
      await waitFor(() => expect(output()).toHaveTextContent('15.0k'));
    } finally {
      delete messageStore.messagesBySession[ACTIVE];
    }
  });

  it('says when the thread\'s output could not be read', async () => {
    (window.groveBench.getThreadUsage as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('gone'));
    await openContext();
    await waitFor(() => expect(screen.getByText('Output, this thread').nextElementSibling).toHaveTextContent('unknown'));
  });

  it('labels the meter and says what context is', async () => {
    await openContext();
    expect(screen.getByRole('button', { name: 'Context 75% used. Click for details.' })).toHaveTextContent(/^Context\s*75%$/);
    expect(screen.getByText(/How much the agent can hold in mind at once/)).toBeTruthy();
  });

  it('asks before clearing the conversation, and Cancel keeps it', async () => {
    const send = vi.spyOn(messageStore, 'sendCommand').mockImplementation(() => {});
    await openContext();

    await fireEvent.click(screen.getByRole('button', { name: 'Start fresh…' }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Your files stay as they are');

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(send).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Start fresh…' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(send).toHaveBeenCalledWith(ACTIVE, '/clear');
  });

  it('summarises without asking', async () => {
    const send = vi.spyOn(messageStore, 'sendCommand').mockImplementation(() => {});
    await openContext();
    await fireEvent.click(screen.getByRole('button', { name: 'Summarise to free space' }));
    expect(send).toHaveBeenCalledWith(ACTIVE, '/compact');
  });

  it("doesn't offer to summarise for an agent that can't", async () => {
    claudeAgent(false);
    await openContext();
    expect(screen.queryByRole('button', { name: 'Summarise to free space' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start fresh…' })).toBeTruthy();
  });

  it('colours the whole used length, cached tokens included', () => {
    // Nearly all of it cached, as it is with prompt caching: the bar still
    // reads as 90% full (four of five blocks and part of the last), in the
    // full colour.
    messageStore.contextWindowBySession[ACTIVE] = 200_000;
    messageStore.usageBySession[ACTIVE] = { inputTokens: 2_000, cacheReadTokens: 170_000, cacheCreationTokens: 8_000 };
    const { getByTestId } = render(StatusBar, { props: { sessionId: ACTIVE } });

    const blocks = [...getByTestId('context-bar').children] as HTMLElement[];
    expect(blocks.map((b) => b.dataset.block)).toEqual([...Array(4).fill('full'), 'part']);
    for (const b of blocks.slice(0, 4)) expect(b.className).toContain('bg-red-400');
    expect(screen.getByText('90%').className).toContain('text-red-400');
  });
});

describe('StatusBar activity', () => {
  afterEach(() => {
    delete messageStore.messagesBySession[ACTIVE];
    delete messageStore.messagesBySession[HIDDEN];
    messageStore.isRunning = {};
  });

  /** Open the activity lozenge's popup. */
  async function openActivity() {
    await fireEvent.click(screen.getByTestId('activity'));
    return screen.getByRole('dialog', { name: 'Activity' });
  }

  it('says it needs you while a permission prompt is open, even mid-turn, and fills amber', async () => {
    messageStore.setIsRunning(ACTIVE, true);
    messageStore.messagesBySession[ACTIVE] = [{ kind: 'permission', id: 'p1', resolved: false } as any];
    render(StatusBar, { props: { sessionId: ACTIVE } });
    const lozenge = screen.getByTestId('activity');
    expect(lozenge.textContent?.trim()).toBe('Needs you');
    expect(lozenge.className).toContain('bg-status-attention/10');

    await openActivity();
    await fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(messageStore.getActiveTab(ACTIVE)).toBe('activity');
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
  });

  it('names the running tool, with its command in the popup', async () => {
    messageStore.setIsRunning(ACTIVE, true);
    vi.spyOn(messageStore, 'getActivity').mockReturnValue({ activity: 'tool_starting', toolName: 'Bash', toolUseId: 'tu1' });
    messageStore.toolProgressBySession[ACTIVE] = { tu1: { since: Date.now() - 12_000 } };
    messageStore.messagesBySession[ACTIVE] = [
      { kind: 'tool_call', id: 't', toolName: 'Bash', toolUseId: 'tu1', toolInput: { command: 'npm test' }, pending: true } as any,
    ];
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Bash');

    const popup = await openActivity();
    expect(within(popup).getByTestId('activity-now')).toHaveTextContent(/^Bash\s*12s$/);
    // It counts on by itself: the agent says how long only now and then.
    await vi.waitFor(() => expect(within(popup).getByTestId('activity-now')).toHaveTextContent(/^Bash\s*1[3-9]s$/), { timeout: 5000 });
    expect(within(popup).getByText('npm test')).toBeInTheDocument();
  });

  it('is only its square while the agent is ready, still named for a screen reader', () => {
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('');
    expect(screen.getByTestId('activity')).toHaveAccessibleName('Activity: Ready');
  });

  it("keeps a hidden thread's pending tools as they were until it's open", async () => {
    const agentCall = { kind: 'tool_call', id: 'a', toolName: 'Agent', toolUseId: 'tu-agent', toolInput: { subagent_type: 'Explore' }, pending: false } as any;
    const subagentTool = { kind: 'tool_call', id: 't', toolName: 'Bash', toolUseId: 'tu1', toolInput: { command: 'ls' }, pending: true, parentToolUseId: 'tu-agent' } as any;
    messageStore.messagesBySession[HIDDEN] = [agentCall];
    store.activeSessionId = HIDDEN;
    render(StatusBar, { props: { sessionId: HIDDEN } });
    expect(screen.getByTestId('activity')).toHaveAccessibleName('Activity: Ready');

    store.activeSessionId = ACTIVE;
    messageStore.messagesBySession[HIDDEN] = [agentCall, subagentTool];
    await tick();
    expect(screen.getByTestId('activity')).toHaveAccessibleName('Activity: Ready');

    store.activeSessionId = HIDDEN;
    await tick();
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Subagent');
  });

  it('closes the popup when its thread is hidden', async () => {
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await openActivity();

    store.activeSessionId = HIDDEN;
    await tick();
    store.activeSessionId = ACTIVE;
    await tick();

    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
  });

  describe('subagents', () => {
    const agentCall = {
      kind: 'tool_call', id: 'a', toolName: 'Agent', toolUseId: 'tu-agent', pending: false,
      toolInput: { description: 'Count failed runs', subagent_type: 'Explore' }, result: 'Async agent launched',
    } as any;
    const subagentBash = {
      kind: 'tool_call', id: 'b', toolName: 'Bash', toolUseId: 'tu-bash', toolInput: { command: 'node runs.mjs' }, pending: true, parentToolUseId: 'tu-agent',
    } as any;
    afterEach(() => {
      backgroundTaskStore.tasksBySession = {};
      subagentPanelStore.close();
    });

    it('says a subagent\'s tool is one, and opens its thread from the list', async () => {
      messageStore.messagesBySession[ACTIVE] = [agentCall, subagentBash];
      render(StatusBar, { props: { sessionId: ACTIVE } });
      expect(screen.getByTestId('activity').textContent?.trim()).toBe('Subagent');
      const popup = await openActivity();
      expect(within(popup).getByText('Subagent tools running')).toBeInTheDocument();

      const row = within(popup).getByRole('button', { name: /node runs\.mjs/ });
      expect(row).toHaveTextContent('in Explore');
      await fireEvent.click(row);
      expect(subagentPanelStore.isShowing(ACTIVE, 'tu-agent')).toBe(true);
      expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    });

    it("doesn't list a shell the turn waits on as a background task, as the sidebar doesn't", async () => {
      backgroundTaskStore.start(ACTIVE, { type: 'task_started', taskId: 'fg', description: 'npm test', taskType: 'local_bash' });
      backgroundTaskStore.start(ACTIVE, { type: 'task_started', taskId: 'bg', description: 'npm run dev', taskType: 'local_bash' });
      backgroundTaskStore.setLive(ACTIVE, [{ taskId: 'bg', taskType: 'local_bash', description: 'npm run dev' }]);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      expect(screen.getByTestId('activity').textContent?.trim()).toBe('Background');
      await openActivity();

      expect(screen.getByText('npm run dev')).toBeInTheDocument();
      expect(screen.queryByText('npm test')).toBeNull();
      backgroundTaskStore.destroy(ACTIVE);
    });

    it('opens a background subagent\'s thread from its task, and leaves other tasks alone', async () => {
      messageStore.messagesBySession[ACTIVE] = [agentCall];
      const task = { description: '', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 } as const;
      backgroundTaskStore.tasksBySession = {
        [ACTIVE]: {
          bg1: { ...task, taskId: 'bg1', toolUseId: 'tu-agent', description: 'Count failed runs' },
          bg2: { ...task, taskId: 'bg2', toolUseId: 'tu-shell', description: 'npm run dev' },
        },
      };
      render(StatusBar, { props: { sessionId: ACTIVE } });
      expect(screen.getByTestId('activity').textContent?.trim()).toBe('Background');
      await openActivity();

      expect(screen.queryByRole('button', { name: /npm run dev/ })).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: /Count failed runs/ }));
      expect(subagentPanelStore.isShowing(ACTIVE, 'tu-agent')).toBe(true);
    });
  });

  it('goes back to the agent\'s state once answered', () => {
    messageStore.messagesBySession[ACTIVE] = [{ kind: 'permission', id: 'p1', resolved: true } as any];
    const { getByTestId } = render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(getByTestId('activity')).toHaveAccessibleName('Activity: Ready');
  });
});

describe('StatusBar context popover closes on Escape', () => {
  afterEach(() => {
    delete messageStore.usageBySession[ACTIVE];
    delete messageStore.contextWindowBySession[ACTIVE];
  });

  it('closes the context popover without stopping anything else', async () => {
    claudeAgent();
    messageStore.contextWindowBySession[ACTIVE] = 200_000;
    messageStore.usageBySession[ACTIVE] = { inputTokens: 50_000, cacheReadTokens: 0, cacheCreationTokens: 0 };
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await fireEvent.click(screen.getByRole('button', { name: /^Context 25% used/ }));
    expect(screen.queryByText('Summarise to free space')).not.toBeNull();

    const later = vi.fn();
    window.addEventListener('keydown', later);
    await fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', later);

    expect(screen.queryByText('Summarise to free space')).toBeNull();
    expect(later).not.toHaveBeenCalled();
    agentsStore.list = [];
    agentsStore.loaded = false;
  });
});

describe("StatusBar context after a change of model", () => {
  afterEach(async () => {
    messageStore.destroySession(ACTIVE);
    vi.mocked(window.groveBench.getModels).mockResolvedValue([]);
    await agentModelsStore.load(undefined);
  });

  it("measures against the new model's window before its first result", async () => {
    const models = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', contextWindow: 1_000_000 }, { id: 'claude-haiku-4-5', label: 'Haiku 4.5', contextWindow: 200_000 }];
    vi.mocked(window.groveBench.getModels).mockResolvedValue(models);
    messageStore.setModelOverride(ACTIVE, 'claude-opus-5-5');
    messageStore.ingestEvent(ACTIVE, { type: 'usage', inputTokens: 150_000, outputTokens: 1 });
    messageStore.ingestEvent(ACTIVE, { type: 'result', subtype: 'success', isError: false, contextWindow: 1_000_000 });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await screen.findByRole('button', { name: /^Context 15% used/ })).toBeInTheDocument();

    messageStore.setModelOverride(ACTIVE, 'claude-haiku-4-5');
    expect(await screen.findByRole('button', { name: /^Context 75% used/ })).toBeInTheDocument();
  });
});

describe('StatusBar last turn', () => {
  afterEach(() => {
    delete messageStore.messagesBySession[ACTIVE];
    usageStore.byProvider = {};
  });

  function finishTurn(totalCostUsd: number) {
    messageStore.messagesBySession[ACTIVE] = [{ kind: 'result', id: 'r1', totalCostUsd, durationMs: 4200 } as any];
  }

  /** The last turn's figures, in the activity popup. */
  async function lastTurn() {
    if (!screen.queryByRole('dialog', { name: 'Activity' })) await fireEvent.click(screen.getByTestId('activity'));
    return screen.getByTestId('last-turn');
  }
  const figures = async () => (await lastTurn()).querySelector('dd')!.textContent?.trim();

  it('keeps the time and cost off the bar', () => {
    usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
    finishTurn(0.0423);
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.queryByTestId('last-turn')).toBeNull();
    expect(document.querySelector('[data-status-bar]')!.textContent).not.toContain('$');
  });

  it('shows the cost for an API key sign-in, rounded to cents', async () => {
    usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
    finishTurn(0.0423);
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await figures()).toBe('4.2s · $0.04');
    expect((await lastTurn()).title).toContain('$0.0423 at list price');
  });

  it('adds up a turn the agent carried on with after it ended', async () => {
    usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
    const end = (id: string, totalCostUsd: number, durationMs: number) => ({ kind: 'result', id, totalCostUsd, durationMs });
    messageStore.messagesBySession[ACTIVE] = [
      { kind: 'user', id: 'u1', text: 'Fix it' }, end('r1', 5, 9000),
      { kind: 'user', id: 'u2', text: 'Test it' }, end('r2', 0.5, 60_000), { kind: 'text', id: 't1', text: 'It passed.' }, end('r3', 0.02, 2500),
    ] as any;
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await figures()).toBe('62.5s · $0.52');
  });

  it('leaves the cost out on a plan, which it is not billed against', async () => {
    usageStore.byProvider = { 'claude-code': { available: true, plan: 'max', windows: [], fetchedAt: Date.now() } };
    finishTurn(0.0423);
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await figures()).toBe('4.2s');
  });

  it('waits to show a cost until it knows the sign-in, and asks', async () => {
    // Claude reports plan usage; nothing has fetched it yet.
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: { usage: true }, isDefault: true }];
    agentsStore.loaded = true;
    const refresh = vi.spyOn(usageStore, 'refresh').mockResolvedValue();
    try {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      expect(await figures()).not.toContain('$');
      expect(refresh).toHaveBeenCalledWith(ACTIVE);
    } finally {
      agentsStore.list = [];
      agentsStore.loaded = false;
    }
  });

  it('shows the cost for an agent that cannot report plan usage', async () => {
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true }];
    agentsStore.loaded = true;
    try {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      expect(await figures()).toContain('$0.04');
    } finally {
      agentsStore.list = [];
      agentsStore.loaded = false;
    }
  });

  it('shows a free turn as $0.00, not under a cent', async () => {
    usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
    finishTurn(0);
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await figures()).toContain('$0.00');
  });

  it('says when a turn cost under a cent', async () => {
    usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
    finishTurn(0.003);
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(await figures()).toContain('<$0.01');
  });

  describe('usage, in the activity popup', () => {
    const api = () => window.groveBench as unknown as { getThreadUsage: ReturnType<typeof vi.fn>; getDailySpend: ReturnType<typeof vi.fn> };
    const usage = (spendUsd: number, input = 0, output = 0): ThreadUsage => ({ spendUsd, tokens: { input, output } });
    const row = (name: string) => within(screen.getByRole('dialog', { name: 'Activity' })).getByText(name).nextElementSibling;
    /** The lozenge opens the popup and, clicked again, closes it. */
    const toggle = () => fireEvent.click(screen.getByTestId('activity'));

    beforeEach(() => {
      usageStore.byProvider = { 'claude-code': { available: false, windows: [], fetchedAt: Date.now() } };
      // Cleared here too, not only after: the popup tests outside this block
      // call them, and in a shuffled run one of them can come just before.
      api().getThreadUsage.mockClear().mockResolvedValue(usage(1.234));
      api().getDailySpend.mockClear().mockResolvedValue(6.3);
    });
    afterEach(() => {
      api().getThreadUsage.mockReset().mockResolvedValue(usage(0));
      api().getDailySpend.mockReset().mockResolvedValue(0);
    });

    it('shows the thread\'s and today\'s totals with the last turn\'s cost', async () => {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();

      expect(api().getThreadUsage).toHaveBeenCalledWith(ACTIVE);
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$1.23'));
      expect(row('Today, all threads')).toHaveTextContent('$6.30');
      expect(row('Last turn')).toHaveTextContent('$0.04');
    });

    it('asks again when a turn ends while it is open', async () => {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$1.23'));

      api().getThreadUsage.mockClear().mockResolvedValue(usage(2));
      messageStore.messagesBySession[ACTIVE] = [
        ...messageStore.messagesBySession[ACTIVE],
        { kind: 'user', id: 'u2', text: 'More' } as any,
      ];
      await tick();
      expect(api().getThreadUsage).not.toHaveBeenCalled();
      messageStore.messagesBySession[ACTIVE] = [
        ...messageStore.messagesBySession[ACTIVE],
        { kind: 'result', id: 'r2', totalCostUsd: 0.5, durationMs: 1000 } as any,
      ];
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$2.00'));
      expect(row('Last turn')).toHaveTextContent('$0.50');
    });

    it('says which total could not be read, and still shows the other', async () => {
      api().getThreadUsage.mockRejectedValue(new Error('gone'));
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('This thread')).toHaveTextContent('unknown'));
      expect(row('Today, all threads')).toHaveTextContent('$6.30');
    });

    it('drops a total it could not read again, rather than show the old one', async () => {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$1.23'));

      api().getThreadUsage.mockRejectedValue(new Error('gone'));
      messageStore.messagesBySession[ACTIVE] = [
        ...messageStore.messagesBySession[ACTIVE],
        { kind: 'user', id: 'u2', text: 'More' } as any,
        { kind: 'result', id: 'r2', totalCostUsd: 0.5, durationMs: 1000 } as any,
      ];
      await waitFor(() => expect(row('This thread')).toHaveTextContent('unknown'));
    });

    it('ignores an answer that arrives after the popup was closed', async () => {
      let answer!: (usage: ThreadUsage) => void;
      api().getThreadUsage.mockReturnValue(new Promise<ThreadUsage>((resolve) => { answer = resolve; }));
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await toggle();
      answer(usage(9));
      await Promise.resolve();

      api().getThreadUsage.mockReturnValue(new Promise(() => {}));
      await toggle();
      expect(row('This thread')).toHaveTextContent('…');
    });

    it('asks afresh each time it opens, without showing the last answers meanwhile', async () => {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$1.23'));
      await toggle();

      api().getThreadUsage.mockReturnValue(new Promise(() => {}));
      await toggle();
      expect(row('This thread')).toHaveTextContent('…');
    });

    it('links to Limits & alerts in Settings', async () => {
      const openAt = vi.spyOn(settingsStore, 'openAt').mockImplementation(() => {});
      try {
        finishTurn(0.0423);
        render(StatusBar, { props: { sessionId: ACTIVE } });
        await toggle();
        await fireEvent.click(screen.getByRole('button', { name: 'Limits & alerts' }));
        expect(openAt).toHaveBeenCalledWith('limits');
        expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
      } finally {
        openAt.mockRestore();
      }
    });

    it('opens the Usage dialog for every thread', async () => {
      usageReportStore.open = false;
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await fireEvent.click(screen.getByRole('button', { name: 'All usage' }));
      expect(usageReportStore.open).toBe(true);
      expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
      usageReportStore.open = false;
    });

    it('links to all usage and the limits before the first turn ends, with no figures', async () => {
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      const dialog = within(screen.getByRole('dialog', { name: 'Activity' }));
      expect(dialog.getByRole('button', { name: 'All usage' })).toBeInTheDocument();
      expect(dialog.getByRole('button', { name: 'Limits & alerts' })).toBeInTheDocument();
      expect(dialog.queryByTestId('last-turn')).toBeNull();
      expect(dialog.queryByText(/Tokens/)).toBeNull();
      expect(api().getThreadUsage).not.toHaveBeenCalled();

      // Its first turn ends while it is open
      finishTurn(0.0423);
      await waitFor(() => expect(row('This thread')).toHaveTextContent('$1.23'));
      expect(api().getThreadUsage).toHaveBeenCalledTimes(1);
    });

    it('shows the thread\'s tokens next to its spend', async () => {
      api().getThreadUsage.mockResolvedValue(usage(1.234, 1_240_000, 45_300));
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('Tokens in, this thread')).toHaveTextContent('1.2M'));
      expect(row('Tokens out, this thread')).toHaveTextContent('45.3k');
    });

    it('says when the thread\'s agent has reported no tokens', async () => {
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();
      await waitFor(() => expect(row('Tokens, this thread')).toHaveTextContent('none reported'));
      expect(screen.queryByText('Tokens in, this thread')).toBeNull();
    });

    it('shows tokens without dollars on a plan, where the cost is left out', async () => {
      usageStore.byProvider = { 'claude-code': { available: true, plan: 'max', windows: [], fetchedAt: Date.now() } };
      api().getThreadUsage.mockResolvedValue(usage(1.234, 5000, 700));
      finishTurn(0.0423);
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await toggle();

      await waitFor(() => expect(row('Tokens in, this thread')).toHaveTextContent('5.0k'));
      expect(row('Tokens out, this thread')).toHaveTextContent('700');
      const dialog = within(screen.getByRole('dialog', { name: 'Activity' }));
      expect(dialog.queryByText('This thread')).toBeNull();
      expect(dialog.queryByText(/\$/)).toBeNull();
      expect(api().getDailySpend).not.toHaveBeenCalled();
    });
  });
});

// The agent may have started it while you were reading the thread.
