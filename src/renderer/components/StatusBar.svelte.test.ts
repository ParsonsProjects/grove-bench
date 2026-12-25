import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';

import StatusBar from './StatusBar.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { rateLimitStore } from '../stores/rateLimit.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { usageStore } from '../stores/usage.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { usageReportStore } from '../stores/usageReport.svelte.js';
import { CONTROL_IDS } from '../../shared/types.js';
import type { PrActionOptions, PrInfo, ThreadUsage } from '../../shared/types.js';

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
});

describe('StatusBar MCP controls follow the agent', () => {
  const ID = 's-mcp';
  const NONE = { list: false, reconnect: false, toggle: false, signIn: false, contextCost: false };

  function useAgent(mcp?: import('../../shared/types.js').McpSupport) {
    agentsStore.list = [{ id: 'agent-x', displayName: 'Agent X', capabilities: {}, isDefault: true, ...(mcp ? { mcp } : {}) }];
    agentsStore.loaded = true;
    store.sessions = [{ id: ID, branch: 'b', repoPath: '/repo', status: 'running', agentType: 'agent-x' }] as any;
    store.activeSessionId = ID;
  }

  // jsdom has no Web Animations, which the drawer's slide runs through. This
  // one ends at once, so a closed drawer leaves the page.
  const realAnimate = Element.prototype.animate;

  beforeEach(() => {
    vi.mocked(window.groveBench.reconnectMcpServer).mockClear();
    vi.mocked(window.groveBench.reconnectDownMcpServers).mockClear();
    Element.prototype.animate = vi.fn(() => {
      const animation = { onfinish: null as (() => void) | null, cancel() {}, finished: Promise.resolve(), currentTime: 0 };
      queueMicrotask(() => animation.onfinish?.());
      return animation as unknown as Animation;
    });
  });

  /** The drawer opens from the MCP · Skills lozenge's menu. */
  async function openMcp() {
    await fireEvent.click(await screen.findByTestId('capabilities'));
    await fireEvent.click(within(screen.getByRole('dialog', { name: 'MCP and Skills' })).getByRole('button', { name: /^MCP servers/ }));
  }

  afterEach(() => {
    // Unmount first: emptying the server list below would close an open
    // drawer, and its slide would need the animate mock restored next.
    cleanup();
    agentsStore.list = [];
    agentsStore.loaded = false;
    delete messageStore.systemInfoBySession[ID];
    delete messageStore.mcpLiveBySession[ID];
    vi.mocked(window.groveBench.listMcpServers).mockResolvedValue([]);
    Element.prototype.animate = realAnimate;
  });

  it('opens the servers in a drawer, and closes it on Escape', async () => {
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();

    const drawer = screen.getByRole('dialog', { name: 'MCP servers' });
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(within(drawer).getByText('docs')).toBeInTheDocument();
    expect(within(drawer).getByText('1 of 1 connected')).toBeInTheDocument();

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes when another thread opens', async () => {
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();
    expect(screen.getByRole('dialog', { name: 'MCP servers' })).toBeInTheDocument();

    store.activeSessionId = 'another-thread';

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  // The sign-in poll belongs to the thread, not the drawer.
  it('keeps waiting on a sign-in after the drawer closes', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true, signIn: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'cloudflare', status: 'needs-auth' }] };
    vi.mocked(window.groveBench.authenticateMcpServer).mockResolvedValueOnce({ authUrl: 'https://example.com/oauth', callbackExpected: true });
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: 'Waiting...' });

    await fireEvent.click(screen.getByRole('button', { name: 'Close MCP servers' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openMcp();

    expect(screen.getByRole('button', { name: 'Waiting...' })).toBeDisabled();
    expect(screen.getByText(/Finish signing in to cloudflare/)).toBeInTheDocument();
  });

  it('offers no controls for an agent without MCP support', async () => {
    useAgent();
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();

    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it("uses the agent's own words for Disconnect", async () => {
    useAgent({ controls: { ...NONE, list: true, toggle: true }, disconnectHint: 'Off until this thread restarts' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();

    expect(screen.getByRole('button', { name: 'Disconnect' }).getAttribute('title')).toBe('Off until this thread restarts');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('counts the servers main lists as the agent starts, before it reports them', async () => {
    // Main asks the agent and sends its live status (AGENT_MCP_STATUS).
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    render(StatusBar, { props: { sessionId: ID } });
    messageStore.updateMcpServers(ID, [{ name: 'docs', status: 'connected' }]);

    await waitFor(() => expect(screen.getByTestId('capabilities')).toHaveTextContent('MCP 1'));
  });

  it('makes Reconnect green only for a server that failed', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'failed' }, { name: 'search', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();

    const [failed, connected] = screen.getAllByRole('button', { name: 'Reconnect' });
    expect(failed).toHaveClass('text-primary');
    expect(connected).toHaveClass('text-muted-foreground');
  });

  // claude.ai connectors sign in on claude.ai, so nothing redirects back to
  // the agent and the server stays needs-auth until it is reconnected.
  it('offers Reconnect after a sign-in the agent will not finish by itself', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true, signIn: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'claude.ai Cloudflare', status: 'needs-auth' }] };
    vi.mocked(window.groveBench.authenticateMcpServer).mockResolvedValueOnce({ authUrl: 'https://claude.ai/connect', callbackExpected: false });
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText(/then click Reconnect/);
    await fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    expect(window.groveBench.reconnectMcpServer).toHaveBeenCalledWith(ID, 'claude.ai Cloudflare');
  });

  it('waits on a sign-in the agent finishes itself, without a Reconnect button', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true, signIn: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'cloudflare', status: 'needs-auth' }] };
    vi.mocked(window.groveBench.authenticateMcpServer).mockResolvedValueOnce({ authUrl: 'https://example.com/oauth', callbackExpected: true });
    render(StatusBar, { props: { sessionId: ID } });

    await openMcp();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await screen.findByRole('button', { name: 'Waiting...' });
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('shows Refresh working while it checks', async () => {
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();

    let answer!: (servers: import('../../shared/types.js').McpServerInfo[]) => void;
    vi.mocked(window.groveBench.listMcpServers).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(screen.getByRole('button', { name: 'Refreshing...' })).toBeDisabled();
    answer([{ name: 'docs', status: 'connected' }]);
    await screen.findByRole('button', { name: 'Refresh' });
  });

  it('Refresh reconnects the servers that are down before checking again', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'needs-auth' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();
    vi.mocked(window.groveBench.listMcpServers).mockClear();

    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(window.groveBench.listMcpServers).toHaveBeenCalled());
    expect(window.groveBench.reconnectDownMcpServers).toHaveBeenCalledWith(ID);
    expect(vi.mocked(window.groveBench.reconnectDownMcpServers).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(window.groveBench.listMcpServers).mock.invocationCallOrder[0]);
  });

  it('Refresh only checks again when the agent cannot reconnect', async () => {
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'failed' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();

    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await screen.findByRole('button', { name: 'Refresh' });
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();
  });

  it('reconnects a server in the other threads once a sign-in connects it here', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true, signIn: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'claude.ai Linear', status: 'needs-auth' }] };
    vi.mocked(window.groveBench.authenticateMcpServer).mockResolvedValueOnce({ authUrl: 'https://claude.ai/connect', callbackExpected: false });
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText(/then click Reconnect/);
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();

    vi.mocked(window.groveBench.listMcpServers).mockResolvedValue([{ name: 'claude.ai Linear', status: 'connected' }]);
    await fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(window.groveBench.reconnectDownMcpServers).toHaveBeenCalledWith(ID, 'claude.ai Linear'));
  });

  it('leaves the other threads alone when the server is still down here', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'failed' }] };
    vi.mocked(window.groveBench.listMcpServers).mockResolvedValue([{ name: 'linear', status: 'failed' }]);
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();

    await fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(window.groveBench.reconnectMcpServer).toHaveBeenCalledWith(ID, 'linear'));
    await screen.findByRole('button', { name: 'Reconnect' });
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();
  });

  it('does not reach the other threads when it cannot read the live status', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    // Only the last known status says connected; the live list can't be read.
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'connected' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();

    await fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(window.groveBench.reconnectMcpServer).toHaveBeenCalledWith(ID, 'linear'));
    await screen.findByRole('button', { name: 'Reconnect' });
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();
  });

  it('shows the status a reconnect in another thread sent for this one', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'needs-auth' }] };
    render(StatusBar, { props: { sessionId: ID } });
    await openMcp();
    await screen.findByText('needs-auth');

    messageStore.updateMcpServers(ID, [{ name: 'linear', status: 'connected', toolCount: 2, tools: [{ name: 'a' }, { name: 'b' }] }]);

    await screen.findByText('connected');
    expect(screen.getByRole('button', { name: '2 tools' })).toBeTruthy();
  });

  // A narrow bar keeps the lozenge's dot, which still shows a server down.
  it.each([
    ['connected', 'bg-green-500', 'MCP 1'],
    ['failed', 'bg-red-500', 'MCP 0/1'],
  ] as const)('keeps only its dot in a narrow bar, coloured by health, when %s', async (status, colour, text) => {
    useAgent();
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status }] };
    render(StatusBar, { props: { sessionId: ID } });

    const lozenge = await screen.findByTestId('capabilities');
    expect(lozenge.querySelector(`.${colour}`)).not.toBeNull();
    expect(within(lozenge).getByText(text)).toHaveClass('hidden', '@3xl:inline');
  });
});

describe('StatusBar rate limit', () => {
  afterEach(() => rateLimitStore.destroy(ACTIVE));

  it('marks the activity lozenge amber, and says why in its popup', async () => {
    rateLimitStore.set(ACTIVE, { status: 'allowed_warning', utilization: 0.85 });
    render(StatusBar, { props: { sessionId: ACTIVE } });
    const lozenge = screen.getByTestId('activity');
    expect(lozenge).toHaveTextContent('Ready');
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

describe('StatusBar PR', () => {
  const PR_URL = 'https://github.com/o/r/pull/42';
  /** What setup.ts's getPrActionOptions answers, to change one field of. */
  const OPTIONS: PrActionOptions = {
    methods: ['squash', 'merge', 'rebase'], deleteBranchOnMerge: false, autoMergeAllowed: true, mergeQueue: false, canMergeAsAdmin: false,
    canEnableAutoMerge: true, canDisableAutoMerge: true, canUpdateBranch: false, canDeleteBranch: true, stackedPrs: 0,
  };

  function pr(over: Partial<PrInfo> = {}): PrInfo {
    return {
      number: 42,
      url: 'https://github.com/o/r/pull/42',
      state: 'OPEN',
      title: 'Fix token refresh',
      reviewDecision: '',
      checks: { total: 2, passed: 2, failed: 0, pending: 0 },
      failingChecks: [],
      headSha: 'sha-1',
      headRefName: 'feat-a',
      baseRefName: 'main',
      ...over,
    };
  }

  // The PR popover flies in and out. jsdom has no Web Animations, so each
  // animation here finishes at once.
  const realAnimate = Element.prototype.animate;

  beforeEach(() => {
    prStore.clear(ACTIVE);
    store.prerequisites = { gh: { available: true } } as any;
    Element.prototype.animate = function () {
      const animation = { onfinish: null as null | (() => void), cancel() {}, currentTime: 0 };
      queueMicrotask(() => animation.onfinish?.());
      return animation as unknown as Animation;
    };
  });

  afterEach(() => {
    // Unmount first: clearing the store closes an open popover, and its
    // outro still needs the animate stub.
    cleanup();
    vi.mocked(window.groveBench.getPrs).mockReset();
    vi.mocked(window.groveBench.getGitSyncStatus).mockReset();
    vi.mocked(window.groveBench.push).mockReset();
    // Back to setup.ts's own answers, so no test sees another's calls.
    vi.mocked(window.groveBench.mergePr).mockReset();
    vi.mocked(window.groveBench.getPrActionOptions).mockReset();
    vi.mocked(window.groveBench.setPrOpen).mockReset();
    vi.mocked(window.groveBench.updatePrBranch).mockReset();
    prStore.clear(ACTIVE);
    store.prerequisites = null;
    messageStore.isRunning = {};
    Element.prototype.animate = realAnimate;
  });

  /** The branch lozenge, once the bar has drawn it. */
  const lozenge = () => screen.getByTestId('branch');

  /** Render the active conversation with these PRs (primary first) and
   *  wait for the branch lozenge to know of them. */
  async function renderWithPrs(...prs: PrInfo[]) {
    vi.mocked(window.groveBench.getPrs).mockImplementation(async (id: string) => (id === ACTIVE ? prs : []));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await waitFor(() => expect(lozenge().getAttribute('title')).toContain(`PR #${prs[0].number}`));
    return lozenge();
  }

  /** Open the branch popup. */
  async function openBranch() {
    await fireEvent.click(lozenge());
    return screen.getByRole('dialog', { name: 'Branch' });
  }

  it('says where the branch is in words, not just with the icon', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    expect(branch.getAttribute('title')).toContain('repo / feat-a: PR #42 open, checks: 1 of 2 failed');
    expect(branch).toHaveAccessibleName(/, something to do$/);
  });

  it('marks the lozenge green only when there is something to do', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }));
    expect(branch.querySelector('.bg-primary')).toBeNull();
    // Checks running, nothing for you to do: the lozenge's one icon is the
    // PR's, blue and moving.
    const icons = branch.querySelectorAll('svg');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-git-pull-request', 'text-status-working', 'animate-pulse');

    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 0 });
    await prStore.refresh(ACTIVE, true);
    await waitFor(() => expect(lozenge().querySelector('.bg-primary')).not.toBeNull());
    // Inside the box, last in the line, not on its corner.
    expect(lozenge().lastElementChild).toHaveClass('bg-primary');
    expect(lozenge().lastElementChild).not.toHaveClass('absolute');
  });

  it('dims the icon after a failed fetch and pulses it for unseen activity, and running checks still move when dimmed', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }));
    const icon = () => within(lozenge()).getByTestId('ship-icon');
    expect(within(branch).getByTestId('ship-icon')).not.toHaveClass('opacity-50');
    expect(icon()).not.toHaveClass('animate-pulse');

    prStore.fetchFailedBySession = { ...prStore.fetchFailedBySession, [ACTIVE]: true };
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'new_comments', count: 2, id: 2, prNumber: 42 }] };
    await waitFor(() => expect(icon()).toHaveClass('opacity-50', 'animate-pulse'));
    // The pulse only fades to half, so on the dimmed element itself it would
    // hold still. The checks' pulse is on the icon inside, which isn't dimmed.
    expect(icon().querySelector('svg')).toHaveClass('animate-pulse');
    expect(icon().querySelector('svg')).not.toHaveClass('opacity-50');
  });

  /** Text with its white space folded, as it reads. */
  const words = (el: Element) => el.textContent?.replace(/\s+/g, ' ').trim();
  /** The popup's Next notice, and a step's row. */
  const nextNotice = () => screen.getByTestId('next');
  const row = (step: 'checks' | 'review' | 'merge') => screen.getByTestId(`step-${step}`);

  it('shows the PR and where it goes, then the next step, then a row per step', async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', requestedReviewers: ['bob'] }));
    const popup = await openBranch();

    expect(within(popup).getByText('#42')).toBeInTheDocument();
    expect(within(popup).getByText('Fix token refresh')).toBeInTheDocument();
    expect(within(popup).getByText('feat-a')).toBeInTheDocument();
    expect(within(popup).getByText('→ main')).toBeInTheDocument();
    expect(words(nextNotice())).toBe('Waiting for a review It needs an approving review to merge into main. Asked of bob. Turn on auto-merge (squash)');
    const steps = within(within(popup).getByRole('list', { name: 'Steps to merged' })).getAllByRole('listitem');
    expect(steps.map(words)).toEqual([
      // No upstream read yet, but a PR stands on the pushed branch.
      'Pushed',
      '2 checks passed Fix automatically when checks fail',
      'No approving review yet Asked of bob Address new comments automatically',
      "GitHub hasn't said yet whether it can merge",
    ]);
  });

  it('says each check and review once, on its step', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED' }));
    const popup = await openBranch();
    expect(within(popup).getAllByText(/passed/)).toHaveLength(1);
    expect(within(popup).getAllByText(/approved/i)).toHaveLength(1);
    expect(within(popup).queryByText('Reviews')).toBeNull();
  });

  it('makes fixing failed checks the next step, with the failures and their "new" chip on the Checks row', async () => {
    const fix = vi.spyOn(prStore, 'fixCiWithAgent').mockReturnValue(true);
    await renderWithPrs(pr({ checks: { total: 3, passed: 1, failed: 2, pending: 0 }, failingChecks: ['e2e', 'lint'] }));
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'ci_failed', checks: ['e2e'], id: 1, prNumber: 42 }] };
    await openBranch();

    expect(within(nextNotice()).getByText('2 of 3 checks failed')).toBeInTheDocument();
    expect(within(row('checks')).getByText('e2e, lint')).toBeInTheDocument();
    expect(within(row('checks')).getByRole('button', { name: 'new' })).toBeInTheDocument();
    // Offered once: in the Next notice, not again on the row.
    expect(screen.getAllByRole('button', { name: 'Fix with agent' })).toHaveLength(1);
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Fix with agent' }));
    expect(fix).toHaveBeenCalledWith(ACTIVE);
    expect(screen.queryByRole('dialog', { name: 'Branch' })).toBeNull();
  });

  it('says when the agent is too busy to fix them', async () => {
    vi.spyOn(prStore, 'fixCiWithAgent').mockReturnValue(false);
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    const popup = await openBranch();
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Fix with agent' }));
    expect(within(popup).getByText('The agent is busy: try again when it goes idle')).toBeInTheDocument();
  });

  it('sends the fix when "Fix automatically" is ticked while checks are already failing', async () => {
    vi.mocked(window.groveBench.sendMessage).mockClear();
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    expect(window.groveBench.sendMessage).not.toHaveBeenCalled();

    await fireEvent.click(within(row('checks')).getByRole('checkbox'));

    expect(window.groveBench.sendMessage).toHaveBeenCalledWith(ACTIVE, expect.stringContaining('CI is failing on PR #42'));
    expect(within(row('checks')).getByRole('checkbox')).toBeChecked();
  });

  it('offers the fix on the Checks row, in grey, while pushing is next', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 1, behind: 0 });
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'] }));
    await openBranch();
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Push 1 commit' })).toBeInTheDocument());
    expect(within(nextNotice()).getByText(/ran on the last pushed commit/)).toBeInTheDocument();
    expect(within(row('checks')).getByRole('button', { name: 'Fix with agent' })).toBeInTheDocument();
  });

  const ciRun = { repo: 'o/r', runId: '900', workflow: 'CI', jobs: [{ id: '901', name: 'e2e' }] };

  it('lists the failed Actions jobs with their logs, and other failing checks plainly', async () => {
    vi.mocked(window.groveBench.getPrJobLog).mockResolvedValueOnce({ text: 'build\n##[error]boom\ndone', errorLine: 2 });
    await renderWithPrs(pr({ checks: { total: 3, passed: 1, failed: 2, pending: 0 }, failingChecks: ['e2e', 'codecov'], failingRuns: [ciRun], otherFailingChecks: ['codecov'] }));
    await openBranch();

    const checksRow = row('checks');
    expect(words(within(checksRow).getByTestId('failed-job'))).toBe('CI / e2e log rerun');
    expect(within(checksRow).getByText('codecov')).toBeInTheDocument();
    expect(within(checksRow).queryByText('e2e, codecov')).toBeNull();

    await fireEvent.click(within(checksRow).getByRole('button', { name: 'log' }));
    await waitFor(() => expect(markdownPreviewStore.open).toBe(true));
    // Out of the way, so Escape and clicks reach the log.
    expect(screen.queryByRole('dialog', { name: 'Branch' })).toBeNull();
    expect(window.groveBench.getPrJobLog).toHaveBeenCalledWith(ACTIVE, 'o/r', '901');
    expect(markdownPreviewStore.title).toBe('CI / e2e: end of log');
    expect(markdownPreviewStore.content).toBe('build\n##[error]boom\ndone');
    expect(markdownPreviewStore.code).toEqual({ path: 'CI / e2e: end of log', lines: { start: 2, end: 2 } });
    markdownPreviewStore.close();
  });

  it('shows a job its check names no id for by name, with no log', async () => {
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['build'], failingRuns: [{ ...ciRun, jobs: [{ name: 'build' }] }] }));
    await openBranch();
    const job = within(row('checks')).getByTestId('failed-job');
    expect(words(job)).toBe('CI / build rerun');
    expect(within(job).queryByRole('button', { name: 'log' })).toBeNull();
  });

  it('says on the Checks row when a log can\'t be read', async () => {
    vi.mocked(window.groveBench.getPrJobLog).mockRejectedValueOnce(new Error("Error invoking remote method 'pr:jobLog': Error: GitHub has no log for this job any more."));
    await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] }));
    const popup = await openBranch();
    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'log' }));
    await waitFor(() => expect(within(popup).getByText('GitHub has no log for this job any more.')).toBeInTheDocument());
  });

  it('asks GitHub to rerun a run\'s failed jobs, then says so until the run goes again', async () => {
    const failing = pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] });
    await renderWithPrs(failing);
    await openBranch();

    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'rerun' }));
    expect(window.groveBench.rerunPrFailedJobs).toHaveBeenCalledWith(ACTIVE, 'o/r', '900');
    await waitFor(() => expect(within(row('checks')).getByRole('button', { name: 'rerun requested' })).toBeDisabled());

    // GitHub has started it: the run is going, so the mark goes.
    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 1, passed: 0, failed: 0, pending: 1 } })]);
    await prStore.refresh(ACTIVE, true);
    expect(prStore.getRerun(ACTIVE, '900')).toBeUndefined();
  });

  it('holds the rerun while other jobs of the run still go, and says why a rerun failed', async () => {
    await renderWithPrs(pr({ checks: { total: 2, passed: 0, failed: 1, pending: 1 }, failingChecks: ['e2e'], failingRuns: [{ ...ciRun, pending: true }] }));
    const popup = await openBranch();
    const button = within(row('checks')).getByRole('button', { name: 'rerun' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', expect.stringContaining('Wait for this run to finish'));

    vi.mocked(window.groveBench.getPrs).mockResolvedValue([pr({ checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [ciRun] })]);
    await prStore.refresh(ACTIVE, true);
    vi.mocked(window.groveBench.rerunPrFailedJobs).mockRejectedValueOnce(new Error("Error invoking remote method 'pr:rerunFailed': Error: GitHub refused the rerun: HTTP 403: Must have admin rights to Repository."));
    await waitFor(() => expect(within(row('checks')).getByRole('button', { name: 'rerun' })).toBeEnabled());
    await fireEvent.click(within(row('checks')).getByRole('button', { name: 'rerun' }));
    await waitFor(() => expect(within(popup).getByText(/Must have admin rights/)).toBeInTheDocument());
    expect(within(row('checks')).getByRole('button', { name: 'rerun' })).toBeEnabled();
  });

  it('makes answering requested changes the next step, naming who asked, with the new comments on the Review row', async () => {
    await renderWithPrs(pr({ reviewDecision: 'CHANGES_REQUESTED', reviewers: [{ login: 'alice', state: 'changes_requested' }, { login: 'bob', state: 'approved' }] }));
    prStore.alertsBySession = { [ACTIVE]: [{ kind: 'new_comments', count: 2, id: 2, prNumber: 42 }] };
    await openBranch();

    expect(words(nextNotice())).toBe('Changes requested From alice. Address with agent');
    expect(words(within(row('review')).getByText(/requested changes/).parentElement!)).toBe('alice requested changes · bob approved');
    expect(within(row('review')).getByRole('button', { name: '2 new' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Address with agent' })).toHaveLength(1);
  });

  it('says what GitHub says about merging, and merges it here once it is ready, after asking', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await waitFor(() => expect(lozenge().querySelector('.bg-primary')).not.toBeNull());
    await openBranch();
    expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument();
    expect(within(row('merge')).getByText('Nothing stops the merge')).toBeInTheDocument();
    await waitFor(() => expect(within(nextNotice()).getByRole('checkbox', { name: 'Delete the branch on GitHub after merging' })).toBeChecked());

    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    expect(within(nextNotice()).getByText('Squash and merge #42 into main?')).toBeInTheDocument();
    expect(window.groveBench.mergePr).not.toHaveBeenCalled();
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234', deleteBranch: true }, 'feat-a'));
  });

  it('closes the confirm when new commits arrive while it is open, rather than merge them unseen', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    expect(within(nextNotice()).getByText('Squash and merge #42 into main?')).toBeInTheDocument();

    vi.mocked(window.groveBench.getPrs).mockImplementation(async (id: string) => (id === ACTIVE ? [pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'def5678' })] : []));
    await prStore.refresh(ACTIVE, true);

    await waitFor(() => expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument());
    expect(within(nextNotice()).getByRole('status')).toHaveTextContent('New commits were pushed while this was open');
    expect(window.groveBench.mergePr).not.toHaveBeenCalled();
  });

  it('adds the PR to the merge queue where the base branch has one, and keeps the branch for it', async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, mergeQueue: true });
    vi.mocked(window.groveBench.mergePr).mockResolvedValue({ note: 'In the merge queue: GitHub merges it when its turn comes.' });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Add to merge queue' }));
    expect(within(nextNotice()).queryByRole('button', { name: 'Choose how to merge' })).toBeNull();
    expect(within(nextNotice()).queryByRole('checkbox')).toBeNull();
    expect(within(nextNotice()).getByText("Add #42 to main's merge queue?")).toBeInTheDocument();

    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Add to merge queue' }));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234' }, 'feat-a'));
    expect(await within(nextNotice()).findByRole('status')).toHaveTextContent('In the merge queue');
  });

  it("shows GitHub's reason when it refuses, without Electron's wrapper", async () => {
    vi.mocked(window.groveBench.mergePr).mockRejectedValue(new Error("Error invoking remote method 'pr:merge': Error: Head branch was modified. Review and try the merge again."));
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    expect(await within(nextNotice()).findByRole('alert')).toHaveTextContent(/^Head branch was modified/);
  });

  it('says Merging… while it merges, and keeps a failure for a popup closed meanwhile', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.mergePr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: 'Squash and merge' }));
    // Enter pressed twice must not merge.
    await waitFor(() => expect(within(nextNotice()).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Squash and merge' }));
    expect(await within(nextNotice()).findByRole('button', { name: 'Merging…' })).toBeDisabled();

    await fireEvent.click(lozenge());
    await waitFor(() => expect(screen.queryByTestId('next')).toBeNull());
    await openBranch();
    expect(within(nextNotice()).getByRole('button', { name: 'Merging…' })).toBeDisabled();
    await fireEvent.click(lozenge());
    await waitFor(() => expect(screen.queryByTestId('next')).toBeNull());

    try {
      fail(new Error('Head branch was modified.'));
      await waitFor(() => expect(store.error).toBe('#42: Head branch was modified.'));
      await openBranch();
      expect(within(nextNotice()).getByRole('alert')).toHaveTextContent('Head branch was modified.');
      expect(within(nextNotice()).getByRole('button', { name: 'Squash and merge' })).toBeEnabled();
    } finally {
      store.clearError();
    }
  });

  it('offers no push GitHub would refuse, and says what to do instead', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 1 });
    await renderWithPrs(pr());
    await openBranch();
    await waitFor(() => expect(within(nextNotice()).getByText("GitHub has 1 commit this branch doesn't")).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Push/ })).toBeNull();
    expect(screen.getByText('2 to push · 1 to pull')).toBeInTheDocument();
  });

  it('keeps the Create PR dialog open until GitHub answers, so a failure is seen', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    let fail!: (e: Error) => void;
    vi.mocked(window.groveBench.createPr).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await openBranch();
    await fireEvent.click(await screen.findByRole('button', { name: 'Create PR manually…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create Pull Request' });
    await fireEvent.input(within(dialog).getByLabelText('Title'), { target: { value: 'My PR' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Create PR' }));

    expect(await within(dialog).findByRole('button', { name: 'Cancel' })).toBeDisabled();
    await fireEvent.keyDown(dialog, { key: 'Escape' });
    fail(new Error('No commits between main and feat-a'));
    expect(await within(dialog).findByText('No commits between main and feat-a')).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create Pull Request' })).toBeNull());
  });

  it("opens the PR on GitHub when the next step can't be taken here", async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, canUpdateBranch: false });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'behind' }));
    await openBranch();
    expect(await within(nextNotice()).findByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(within(nextNotice()).queryByRole('button', { name: 'Update branch' })).toBeNull();
  });

  it('offers Merge anyway, with a red confirm listing what it skips, to an account that may bypass the rules', async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValueOnce({ ...OPTIONS, methods: ['squash', 'merge'], canMergeAsAdmin: true });
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', mergeState: 'blocked', headSha: 'abc1234' }));
    await openBranch();
    await fireEvent.click(await within(nextNotice()).findByRole('button', { name: /Merge anyway/ }));
    expect(within(nextNotice()).getByText("Bypass main's rules and merge #42?")).toBeInTheDocument();
    expect(within(nextNotice()).getByText('An approving review (it has none yet)')).toBeInTheDocument();
    await fireEvent.click(within(nextNotice()).getByRole('button', { name: 'Bypass and merge' }));
    await waitFor(() => expect(window.groveBench.mergePr).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL, method: 'squash', headSha: 'abc1234', admin: true, deleteBranch: true }, 'feat-a'));
  });

  it('has the other PR actions in its ⋯ menu', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const popup = await openBranch();
    await fireEvent.click(within(popup).getByRole('button', { name: 'More PR actions' }));
    const menu = within(popup).getByRole('menu', { name: 'More PR actions' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent?.trim().split('  ')[0])).toEqual(
      expect.arrayContaining([expect.stringContaining('Mark as draft'), expect.stringContaining('Close PR')]),
    );
    await fireEvent.click(within(menu).getByRole('menuitem', { name: /Close PR/ }));
    await waitFor(() => expect(window.groveBench.setPrOpen).toHaveBeenCalledWith(ACTIVE, { number: 42, url: PR_URL }, false));
    // The popup stays, to say how it went.
    expect(popup.isConnected).toBe(true);
  });

  it("says in the popup what the ⋯ menu's Update branch did to the thread's copy", async () => {
    vi.mocked(window.groveBench.getPrActionOptions).mockResolvedValue({ ...OPTIONS, canUpdateBranch: true });
    vi.mocked(window.groveBench.updatePrBranch).mockResolvedValue({ pulled: false, skipped: 'busy' });
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const popup = await openBranch();
    await waitFor(() => expect(prStore.getActionOptions(ACTIVE)).not.toBeNull());
    await fireEvent.click(within(popup).getByRole('button', { name: 'More PR actions' }));
    await fireEvent.click(within(popup).getByRole('menuitem', { name: /Update branch/ }));
    await waitFor(() => expect(within(popup).getAllByRole('status').some((el) => /An agent is working in the thread/.test(el.textContent ?? ''))).toBe(true));
  });

  it('closes a menu in the popup on Escape, and leaves the popup open', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean' }));
    const popup = await openBranch();
    const more = within(popup).getByRole('button', { name: 'More PR actions' });
    await fireEvent.click(more);
    expect(within(popup).getByRole('menu', { name: 'More PR actions' })).toBeInTheDocument();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(escape);

    // Marked handled, so the popup leaves it alone however the listeners run.
    expect(escape.defaultPrevented).toBe(true);
    await waitFor(() => expect(within(popup).queryByRole('menu')).toBeNull());
    expect(popup.isConnected).toBe(true);
    expect(document.activeElement).toBe(more);
  });

  it("doesn't offer Merge anyway to an account that can't bypass the rules", async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED', mergeState: 'blocked' }));
    await openBranch();
    await within(nextNotice()).findByRole('button', { name: /Turn on auto-merge/ });
    expect(within(nextNotice()).queryByRole('button', { name: /Merge anyway/ })).toBeNull();
  });

  it('names the PR\'s own head branch, which may not be the thread\'s', async () => {
    await renderWithPrs(pr({ number: 70, headRefName: 'feat-b', baseRefName: 'release' }));
    const popup = await openBranch();
    expect(within(popup).getByText('feat-b')).toBeInTheDocument();
    expect(within(popup).getByText('→ release')).toBeInTheDocument();
  });

  it('shows conflicts on the Merge row even with auto-merge on', async () => {
    await renderWithPrs(pr({ mergeState: 'dirty', autoMerge: true }));
    await openBranch();
    expect(words(nextNotice())).toMatch(/^Conflicts with main/);
    expect(within(row('merge')).getByText('Conflicts with main')).toBeInTheDocument();
  });

  it('keeps Create PR in reach on the PR row while something else is next', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await prStore.push(ACTIVE).catch(() => {});
    await openBranch();
    expect(within(nextNotice()).getByRole('button', { name: 'Retry push' })).toBeInTheDocument();
    const prRow = screen.getByTestId('step-pr');
    expect(within(prRow).getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    expect(within(prRow).getByRole('button', { name: 'manually…' })).toBeInTheDocument();
  });

  it('does not mark a ready PR someone else opened: its author merges it', async () => {
    await renderWithPrs(pr({ mergeState: 'clean', reviewDecision: 'APPROVED', viewerIsAuthor: false }));
    await openBranch();
    expect(within(nextNotice()).getByText('Ready to merge')).toBeInTheDocument();
    expect(lozenge().querySelector('.bg-primary')).toBeNull();
  });

  it('waits, without the green mark, while auto-merge will merge it', async () => {
    await renderWithPrs(pr({ reviewDecision: 'APPROVED', mergeState: 'clean', autoMerge: true }));
    await openBranch();
    expect(words(nextNotice())).toBe('Auto-merge is on GitHub merges it as soon as nothing stops it. Turn off');
    expect(lozenge().querySelector('.bg-primary')).toBeNull();
  });

  it('says in the tooltip when auto turns are on, since they are saved', async () => {
    prStore.setAuto(ACTIVE, { fixCi: true });
    const branch = await renderWithPrs(pr());
    expect(branch.getAttribute('title')).toContain('auto: fix CI');
  });

  it('closes the popup on Escape and hands focus back to the lozenge', async () => {
    const branch = await renderWithPrs(pr());
    await openBranch();
    expect(branch.getAttribute('aria-expanded')).toBe('true');
    screen.getByRole('button', { name: 'Open #42 on GitHub' }).focus();

    await fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open #42 on GitHub' })).toBeNull());
    expect(branch.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(branch);
  });

  it('offers to create a PR with the agent or by hand, and waits for the turn to end', async () => {
    messageStore.isRunning = { [ACTIVE]: true };
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await waitFor(() => expect(lozenge()).toBeTruthy());
    await openBranch();

    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create PR with agent' }).disabled).toBe(true);
    const manual = screen.getByRole<HTMLButtonElement>('button', { name: 'Create PR manually…' });
    expect(manual.disabled).toBe(true);
    expect(manual.getAttribute('title')).toMatch(/once the agent finishes its turn/);
  });

  it('switches branch from the popup, in its place', async () => {
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await openBranch();
    await fireEvent.click(screen.getByRole('button', { name: 'Switch branch…' }));

    expect(screen.queryByRole('dialog', { name: 'Branch' })).toBeNull();
    expect(screen.getByPlaceholderText('Switch to a branch, or type a new name')).toBeInTheDocument();

    // A click on the lozenge puts the picker away rather than open the popup.
    await fireEvent.click(lozenge());
    await waitFor(() => expect(screen.queryByPlaceholderText('Switch to a branch, or type a new name')).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Branch' })).toBeNull();
  });

  it('waits for a background agent before switching branch', async () => {
    backgroundTaskStore.start(ACTIVE, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    try {
      render(StatusBar, { props: { sessionId: ACTIVE } });
      await openBranch();
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Switch branch…' });
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('Switch branches once the agent finishes');
    } finally {
      backgroundTaskStore.destroy(ACTIVE);
    }
  });

  it('clears the "new" chips once the popup is closed, but keeps a needs-human note', async () => {
    const branch = await renderWithPrs(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, reviewDecision: 'CHANGES_REQUESTED' }));
    prStore.alertsBySession = {
      [ACTIVE]: [
        { kind: 'ci_failed', checks: ['e2e'], id: 1, prNumber: 42 },
        { kind: 'new_comments', count: 2, id: 2, prNumber: 42 },
        { kind: 'needs_human', reason: 'Auto-fix gave up', id: 3, prNumber: 42 },
      ],
    };
    await fireEvent.click(branch);
    expect(screen.getByText('2 new')).toBeTruthy();

    await fireEvent.click(branch);

    expect(prStore.getAlerts(ACTIVE)).toMatchObject([{ kind: 'needs_human' }]);
  });

  it('says why "review required" holds the PR up', async () => {
    await renderWithPrs(pr({ reviewDecision: 'REVIEW_REQUIRED' }));
    const popup = await openBranch();
    // Once: in the Next notice, not again on the Review row.
    expect(within(popup).getAllByText('It needs an approving review to merge into main.')).toHaveLength(1);
    expect(within(nextNotice()).getByText('It needs an approving review to merge into main.')).toBeInTheDocument();
  });

  it('offers no agent fixes or automation on a closed PR, and a way to start a new one', async () => {
    await renderWithPrs(pr({ state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } }));
    await openBranch();

    expect(screen.queryByRole('button', { name: /fix with agent/ })).toBeNull();
    expect(screen.queryByText('Auto')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create PR manually…' })).toBeInTheDocument();
    expect(lozenge().querySelector('.bg-primary')).toBeNull();
  });

  it('does not offer a new PR while one is open', async () => {
    await renderWithPrs(pr(), pr({ number: 38, state: 'MERGED' }));
    await openBranch();
    expect(screen.queryByRole('button', { name: /^Create PR/ })).toBeNull();
  });

  it("colours other PRs as the lozenge's icon would be", async () => {
    await renderWithPrs(
      pr(),
      pr({ number: 70, title: 'Stacked', reviewDecision: 'CHANGES_REQUESTED', checks: null, baseRefName: 'release' }),
      // Closed is grey, as on the icon (it used to be red here).
      pr({ number: 60, title: 'Replaced', state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } }),
    );
    await openBranch();
    // Folded until asked for.
    expect(screen.queryByText('#70')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: '2 other PRs in this thread' }));
    const other = screen.getByText('#70').closest('div')!;
    expect(other.querySelector('span')!.className).toContain('bg-amber-500');
    expect(words(other)).toBe('#70 open: Stacked watch');
    expect(other.querySelector('[title]')).toHaveAttribute('title', expect.stringContaining('(PR #70 open, changes requested)'));
    const closed = screen.getByText('#60').closest('div')!;
    expect(closed.querySelector('span')!.className).toContain('bg-muted-foreground/50');
  });

  it('pushes from the popup, and drops a failed push once nothing is left to push', async () => {
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 2, behind: 0 });
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await waitFor(() => expect(lozenge().querySelector('.bg-primary')).not.toBeNull());
    await openBranch();
    // With no PR yet the agent's PR is next (it pushes too); a push on its
    // own is on the branch row.
    expect(within(nextNotice()).getByRole('button', { name: 'Create PR with agent' })).toBeInTheDocument();
    await fireEvent.click(await screen.findByRole('button', { name: 'Push' }));
    expect(await screen.findByTestId('push-error')).toHaveTextContent('rejected: non-fast-forward');
    expect(within(nextNotice()).getByText('Push failed')).toBeInTheDocument();
    expect(nextNotice()).toHaveClass('border-destructive');

    // The agent (or a terminal) pushed it; the next poll sees nothing to push.
    vi.mocked(window.groveBench.getGitSyncStatus).mockResolvedValue({ upstream: 'origin/feat-a', ahead: 0, behind: 0 });
    await prStore.refresh(ACTIVE, true);

    await waitFor(() => expect(screen.queryByTestId('push-error')).toBeNull());
    expect(lozenge().getAttribute('title')).not.toContain('push failed');
  });

  it('shows a push that failed in the Changes tab, with the error in the popup', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValue(new Error('rejected: non-fast-forward'));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    // The Changes tab's "& Push" goes through the same store call.
    await prStore.push(ACTIVE).catch(() => {});

    await waitFor(() => expect(lozenge().getAttribute('title')).toContain('push failed'));
    expect(lozenge().querySelector('svg')).toHaveClass('text-red-500');
    await openBranch();
    expect(screen.getByTestId('push-error').textContent).toContain('rejected: non-fast-forward');

    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByTestId('push-error')).toBeNull();
    expect(lozenge().getAttribute('title')).not.toContain('push failed');
  });

  it('retries a failed push from its popup: the new error on failure, gone on success', async () => {
    vi.mocked(window.groveBench.push).mockRejectedValueOnce(new Error('rejected: non-fast-forward'));
    render(StatusBar, { props: { sessionId: ACTIVE } });
    await prStore.push(ACTIVE).catch(() => {});
    await openBranch();

    vi.mocked(window.groveBench.push).mockRejectedValueOnce(new Error('could not read Username'));
    await fireEvent.click(screen.getByRole('button', { name: 'Retry push' }));
    await waitFor(() => expect(screen.getByTestId('push-error').textContent).toContain('could not read Username'));

    vi.mocked(window.groveBench.push).mockResolvedValueOnce(undefined);
    await fireEvent.click(screen.getByRole('button', { name: 'Retry push' }));
    await waitFor(() => expect(screen.queryByTestId('push-error')).toBeNull());
    expect(window.groveBench.push).toHaveBeenCalledTimes(3);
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
    vi.spyOn(messageStore, 'getActivity').mockReturnValue({ activity: 'tool_starting', toolName: 'Bash', elapsedSeconds: 12 });
    messageStore.messagesBySession[ACTIVE] = [
      { kind: 'tool_call', id: 't', toolName: 'Bash', toolUseId: 'tu1', toolInput: { command: 'npm test' }, pending: true } as any,
    ];
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Bash');

    const popup = await openActivity();
    expect(within(popup).getByTestId('activity-now')).toHaveTextContent(/^Bash\s*12s$/);
    expect(within(popup).getByText('npm test')).toBeInTheDocument();
  });

  it('keeps one width whatever the word, so the bar does not shift', () => {
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('activity')).toHaveClass('w-24', '@2xl:w-32');
  });

  it("keeps a hidden thread's pending tools as they were until it's open", async () => {
    const agentCall = { kind: 'tool_call', id: 'a', toolName: 'Agent', toolUseId: 'tu-agent', toolInput: { subagent_type: 'Explore' }, pending: false } as any;
    const subagentTool = { kind: 'tool_call', id: 't', toolName: 'Bash', toolUseId: 'tu1', toolInput: { command: 'ls' }, pending: true, parentToolUseId: 'tu-agent' } as any;
    messageStore.messagesBySession[HIDDEN] = [agentCall];
    store.activeSessionId = HIDDEN;
    render(StatusBar, { props: { sessionId: HIDDEN } });
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Ready');

    store.activeSessionId = ACTIVE;
    messageStore.messagesBySession[HIDDEN] = [agentCall, subagentTool];
    await tick();
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Ready');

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
    expect(getByTestId('activity').textContent?.trim()).toBe('Ready');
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

      api().getThreadUsage.mockResolvedValue(usage(2));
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
describe('StatusBar: a merge or rebase stopped part way', () => {
  afterEach(() => gitStatusStore.clear(ACTIVE));

  it('shows it on the branch lozenge, and opens the Changes tab from the popup to finish it', async () => {
    const refresh = vi.spyOn(gitStatusStore, 'refresh').mockResolvedValue(undefined);
    gitStatusStore.statusBySession = { ...gitStatusStore.statusBySession, [ACTIVE]: { entries: [], operation: { kind: 'rebase', branch: 'feat-a', incoming: 'main', step: 1, total: 2 } } };
    render(StatusBar, { props: { sessionId: ACTIVE } });

    const lozenge = screen.getByTestId('branch');
    expect(lozenge).toHaveTextContent('rebasing 1/2');
    expect(lozenge.title).toContain('Rebasing feat-a onto main, step 1 of 2 stopped part way');
    await fireEvent.click(lozenge);
    await fireEvent.click(within(screen.getByRole('dialog', { name: 'Branch' })).getByRole('button', { name: /stopped part way/ }));
    expect(messageStore.getActiveTab(ACTIVE)).toBe('changes');
    expect(refresh).toHaveBeenCalledWith(ACTIVE);
    expect(screen.queryByRole('dialog', { name: 'Branch' })).toBeNull();
    refresh.mockRestore();
  });

  it('shows nothing when none is under way', () => {
    render(StatusBar, { props: { sessionId: ACTIVE } });
    expect(screen.getByTestId('branch')).not.toHaveTextContent(/rebasing|merging/);
  });
});
