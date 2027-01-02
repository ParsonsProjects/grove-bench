import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { mockGroveBench } from '../__mocks__/setup.js';

import ThreadHeader from './ThreadHeader.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { threadItemsStore } from '../stores/threadItems.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { threadActionsStore } from '../stores/threadActions.svelte.js';
import { terminalStore } from '../stores/terminal.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';

const skills = [
  { name: 'triage', description: 'Sort new issues', source: 'project' as const },
  { name: 'release-notes', description: 'Draft release notes', source: 'project' as const },
];

function thread(agentType: string) {
  store.sessions = [{ id: 't1', branch: 'b', repoPath: '/repo', status: 'running', agentType, createdAt: 0 }] as typeof store.sessions;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.repos = ['/repo'];
  agentsStore.list = [
    { id: 'claude-code', displayName: 'Claude Code', capabilities: { skills: true }, isDefault: true },
    { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: { skills: false } },
  ];
  agentsStore.loaded = true;
  settingsStore.current = { ...settingsStore.current, disabledSkills: ['release-notes'] };
  skillsPanelStore.close();
  mockGroveBench.listSkills.mockResolvedValue(skills);
  mockGroveBench.getSkillSuggestions.mockResolvedValue([]);
  mockGroveBench.listMcpServers.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  messageStore.destroyAllSessions();
  store.sessions = [];
  store.repos = [];
  settingsStore.current = { ...settingsStore.current, disabledSkills: [] };
});

const props = (over = {}) => ({ sessionId: 't1', workOpen: false, onopen: vi.fn(), ...over });
/** Open the ⋯ menu, and read it. */
async function openMenu() {
  await fireEvent.click(screen.getByRole('button', { name: 'About this thread' }));
  return screen.getByRole('dialog', { name: 'About this thread' });
}
const row = (name: RegExp) => screen.findByRole('button', { name });

describe('ThreadHeader', () => {
  it('names the thread and its project, and opens its work', async () => {
    thread('claude-code');
    store.sessions[0].displayName = 'Fix the login';
    const onopen = vi.fn();
    const { rerender } = render(ThreadHeader, props({ onopen }));
    expect(screen.getByRole('heading', { name: 'Fix the login' })).toHaveAttribute('dir', 'auto');
    for (const [name, tab] of [['Changes', 'changes'], ['Terminal', 'terminal'], ['Preview', 'preview']]) {
      await fireEvent.click(screen.getByRole('button', { name }));
      expect(onopen).toHaveBeenLastCalledWith(tab);
    }

    // The work's own tabs are open: those buttons go, and the rest stay.
    // PrButton is only hidden, as it keeps the PRs read.
    await rerender({ workOpen: true });
    expect(screen.getByTestId('pr-button').closest('[data-open-work]')).toHaveClass('hidden');
    expect(screen.getByRole('button', { name: 'Terminal' }).closest('[data-open-work]')).toHaveClass('hidden');
    for (const name of ['Done', 'About this thread']) expect(screen.getByRole('button', { name }).closest('[data-open-work]')).toBeNull();
  });

  describe('with no room for all of it', () => {
    // jsdom has no layout: each button that isn't hidden is 40px, beside 200px
    // of everything else, or less of it once that shrinks.
    const observer = globalThis.ResizeObserver;
    const rect = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')!;
    let width = 0;
    let resized: (() => void)[] = [];
    const resize = async (px: number) => { width = px; resized.forEach((cb) => cb()); await tick(); };
    beforeEach(() => {
      resized = [];
      vi.stubGlobal('ResizeObserver', class {
        constructor(cb: () => void) { resized.push(cb); }
        observe() {} unobserve() {} disconnect() {}
      });
      Object.defineProperty(Element.prototype, 'getBoundingClientRect', { ...rect, value(this: HTMLElement) {
        const buttons = [...this.querySelectorAll<HTMLElement>('[data-fold]')].filter((b) => !b.hidden).length;
        const narrow = this.closest<HTMLElement>('header')?.dataset.narrow;
        return { right: this.tagName === 'HEADER' ? width : (narrow === 'bare' ? 40 : narrow ? 120 : 200) + buttons * 40 };
      } });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
    });
    afterEach(() => {
      vi.stubGlobal('ResizeObserver', observer);
      Object.defineProperty(Element.prototype, 'getBoundingClientRect', rect);
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      store.activeSessionId = null;
      delete messageStore.mcpLiveBySession['t1'];
    });
    const gone = () => [...document.querySelectorAll<HTMLElement>('[data-fold]')].filter((b) => b.hidden).map((b) => b.dataset.fold);

    it('puts the last buttons in the menu, and brings them back with the room', async () => {
      thread('claude-code');
      const onopen = vi.fn();
      render(ThreadHeader, props({ onopen }));
      await resize(400);
      expect(gone()).toEqual([]);

      const preview = screen.getByRole('button', { name: 'Preview' });
      preview.focus();
      await resize(330);
      expect(gone()).toEqual(['terminal', 'preview']);
      // The button with the keyboard went into the menu, so the menu has it.
      expect(screen.getByRole('button', { name: 'About this thread' })).toHaveFocus();

      const menu = await openMenu();
      expect(within(menu).queryByRole('button', { name: 'Changes' })).toBeNull();
      await fireEvent.click(within(menu).getByRole('button', { name: 'Terminal' }));
      expect(onopen).toHaveBeenLastCalledWith('terminal');
      expect(screen.queryByRole('dialog', { name: 'About this thread' })).toBeNull();

      await resize(210);
      expect(gone()).toEqual(['done', 'changes', 'pr', 'terminal', 'preview']);
      expect(within(await openMenu()).getByRole('button', { name: 'Done' })).toBeInTheDocument();
      await resize(400);
      expect(gone()).toEqual([]);
      expect(within(screen.getByRole('dialog', { name: 'About this thread' })).queryByRole('button', { name: 'Terminal' })).toBeNull();
    });

    it("leaves the work's own out of the menu while its tabs are open", async () => {
      thread('claude-code');
      render(ThreadHeader, props({ workOpen: true }));
      await resize(210);
      const menu = await openMenu();
      expect(within(menu).getByRole('button', { name: 'Done' })).toBeInTheDocument();
      expect(within(menu).queryByRole('button', { name: 'Terminal' })).toBeNull();
    });

    it('keeps the way back to the thread and the menu when nothing else fits, and brings the rest back', async () => {
      store.repos = ['/repo', '/other'];
      store.activeSessionId = 't1';
      thread('claude-code');
      messageStore.mcpLiveBySession['t1'] = [{ name: 'linear', status: 'failed' }] as never;
      render(ThreadHeader, props({ workOpen: true, covered: true }));
      const header = document.querySelector<HTMLElement>('[data-thread-header]')!;
      await resize(600);
      const mcp = await screen.findByTestId('mcp-down');
      expect(gone()).toEqual([]);

      mcp.focus();
      await resize(210);
      expect(gone()).toEqual(expect.arrayContaining(['mcp', 'done']));
      expect(header.dataset.narrow).toBeUndefined();
      expect(screen.getByRole('button', { name: 'About this thread' })).toHaveFocus();
      expect(within(await openMenu()).getByRole('button', { name: /^MCP servers/ })).toBeInTheDocument();

      await resize(130);
      expect(header.dataset.narrow).toBe('compact');
      const back = screen.getByRole('button', { name: 'Thread' });
      expect(back).toHaveAttribute('title', 'Back to the thread (Alt+1)');
      back.focus();

      await resize(60);
      expect(header.dataset.narrow).toBe('bare');
      expect(screen.getByRole('button', { name: 'Thread' })).toHaveFocus();
      expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();

      await resize(130);
      screen.getByTestId('thread-project-button').focus();
      await resize(60);
      expect(screen.getByRole('button', { name: 'About this thread' })).toHaveFocus();

      await resize(600);
      expect(header.dataset.narrow).toBeUndefined();
      expect(gone()).toEqual([]);
    });

    it('brings a button back when one that had gone as well is no longer needed', async () => {
      store.activeSessionId = 't1';
      thread('claude-code');
      messageStore.mcpLiveBySession['t1'] = [{ name: 'linear', status: 'failed' }] as never;
      render(ThreadHeader, props({ workOpen: true }));
      await resize(600);
      await screen.findByTestId('mcp-down');
      // jsdom counts the hidden work's buttons too: room for all but one.
      const all = document.querySelectorAll('[data-fold]').length;
      await resize(200 + (all - 1) * 40);
      expect(gone()).toHaveLength(1);
      messageStore.mcpLiveBySession['t1'] = [{ name: 'linear', status: 'connected' }] as never;
      await vi.waitFor(() => expect(gone()).toEqual([]), { timeout: 5000 });
    });
  });

  it('has a Files button once the thread has files', async () => {
    thread('claude-code');
    const onopen = vi.fn();
    render(ThreadHeader, props({ onopen }));
    expect(screen.queryByRole('button', { name: /^Files/ })).toBeNull();
    mockGroveBench.getThreadItems.mockResolvedValueOnce({
      tasks: [], tasksEventIndex: null, files: [{ kind: 'made', made: { path: 'out/report.pdf', kind: 'pdf', size: 1 }, eventIndex: 0 }],
    });
    await threadItemsStore.load('t1');
    await fireEvent.click(await screen.findByRole('button', { name: 'Files, 1' }));
    expect(onopen).toHaveBeenLastCalledWith('files');
    threadItemsStore.destroy('t1');
  });

  it('says on the button that the terminal is running', () => {
    thread('claude-code');
    vi.spyOn(terminalStore, 'isAlive').mockReturnValue(true);
    render(ThreadHeader, props());
    expect(screen.getByRole('button', { name: 'Terminal, running' })).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('has the thread\'s actions in its menu, and closes on picking one', async () => {
    thread('claude-code');
    const rename = vi.fn();
    const remove = threadActionsStore.provide({ items: (id) => [{ label: `Rename ${id}`, icon: 'rename', action: rename }], finish: vi.fn(), open: vi.fn() });
    render(ThreadHeader, props());
    await openMenu();
    await fireEvent.click(await row(/^Rename t1/));
    expect(rename).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    remove();
    expect(threadActionsStore.for('t1')).toEqual([]);
  });

  it('gives the keyboard back to the menu button before an action, and closes the menu when it is tabbed out of', async () => {
    thread('claude-code');
    const trigger = () => screen.getByRole('button', { name: 'About this thread' });
    let had: Element | null = null;
    const remove = threadActionsStore.provide({ items: () => [{ label: 'Rename', icon: 'rename', action: () => { had = document.activeElement; } }], finish: vi.fn(), open: vi.fn() });
    render(ThreadHeader, props());
    await openMenu();
    (await row(/^Rename/)).focus();
    await fireEvent.click(await row(/^Rename/));
    expect(had).toBe(trigger());

    await openMenu();
    (await row(/^Rename/)).focus();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    screen.getByRole('button', { name: 'Done' }).focus();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    remove();
  });

  it('opens its menu when two actions share a name, as with two groups called New group', async () => {
    thread('claude-code');
    const add = { label: 'Add to New group', icon: 'folder' as const, action: vi.fn() };
    const remove = threadActionsStore.provide({ items: () => [add, { ...add }], finish: vi.fn(), open: vi.fn() });
    try {
      render(ThreadHeader, props());
      await openMenu();
      expect(await screen.findAllByRole('button', { name: 'Add to New group' })).toHaveLength(2);
    } finally {
      remove();
    }
  });

  it('keeps its menu as it opened while the thread changes, and runs only what still applies', async () => {
    thread('claude-code');
    const before = settingsStore.current.showConversationGoal;
    const [snooze, close] = ['Snooze…', 'Close Thread'].map((label) => ({ label, icon: 'snooze' as const, action: vi.fn() }));
    let items = $state.raw([snooze, close]);
    const remove = threadActionsStore.provide({ items: () => items, finish: vi.fn(), open: vi.fn() });
    try {
      goalStore.goals = { t1: { text: null, source: null, hidden: false } };
      settingsStore.current = { ...settingsStore.current, showConversationGoal: true };
      render(ThreadHeader, props());
      const menu = await openMenu();
      const rows = () => within(menu).getAllByRole('button').map((b) => b.textContent?.trim());
      const opened = rows();
      expect(opened).toEqual(expect.arrayContaining(['Snooze…', 'Close Thread']));

      // It replies, and asks something: another goal row, and no snooze.
      messageStore.messagesBySession = { t1: [{ kind: 'text', id: 'x', text: 'Done.', uuid: 'a' }] };
      items = [close];
      await tick();
      expect(rows()).toEqual(opened);
      await fireEvent.click(await row(/^Snooze/));
      expect(snooze.action).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();

      await openMenu();
      await fireEvent.click(await row(/^Close Thread/));
      expect(close.action).toHaveBeenCalledOnce();
    } finally {
      remove();
      goalStore.goals = {};
      settingsStore.current = { ...settingsStore.current, showConversationGoal: before };
    }
  });

  it('offers a goal in its menu when there is none on show', async () => {
    const before = settingsStore.current.showConversationGoal;
    const none = { text: null, source: null, hidden: false };
    const items = async () => {
      const menu = await openMenu();
      const names = within(menu).getAllByRole('button').map((b) => b.textContent?.trim()).filter((n) => /goal/i.test(n ?? ''));
      await fireEvent.click(screen.getByRole('button', { name: 'About this thread' }));
      return names;
    };
    try {
      thread('claude-code');
      goalStore.goals = { t1: none };
      settingsStore.current = { ...settingsStore.current, showConversationGoal: false };
      render(ThreadHeader, props({ covered: true }));
      expect(await items()).toEqual([]);

      settingsStore.current = { ...settingsStore.current, showConversationGoal: true };
      expect(await items()).toEqual(['Add a goal…']);
      messageStore.messagesBySession = { t1: [{ kind: 'text', id: 'x', text: 'Done.', uuid: 'a' }] };
      expect(await items()).toEqual(['Add a goal…', 'Write a goal from the thread']);
      goalStore.goals = { t1: { text: 'Ship it', source: 'auto', hidden: true } };
      expect(await items()).toEqual(['Show the thread goal']);
      goalStore.goals = { t1: { text: 'Ship it', source: 'auto', hidden: false } };
      expect(await items()).toEqual([]);

      // Over the chat, so it comes back when something covers it.
      goalStore.goals = { t1: none };
      messageStore.setActiveTab('t1', 'changes');
      await openMenu();
      await fireEvent.click(screen.getByRole('button', { name: 'Add a goal…' }));
      expect(goalStore.editRequest).toBe('t1');
      expect(messageStore.getActiveTab('t1')).toBe('activity');
    } finally {
      goalStore.goals = {};
      goalStore.editRequest = null;
      settingsStore.current = { ...settingsStore.current, showConversationGoal: before };
    }
  });

  it('opens the Skills drawer on This thread from its menu', async () => {
    thread('claude-code');
    render(ThreadHeader, props());
    await openMenu();
    await fireEvent.click(await row(/^Skills/));
    expect(skillsPanelStore.open).toBe(true);
    expect(skillsPanelStore.tab).toBe('thread');
    expect(screen.queryByRole('dialog', { name: 'About this thread' })).toBeNull();
  });

  it("counts Claude Code's turned-off skills for Claude Code only", async () => {
    thread('claude-code');
    render(ThreadHeader, props());
    await openMenu();
    expect(await row(/^Skills/)).toHaveTextContent('1 of 2 on');
    cleanup();

    // Another agent reading the same folder still uses the skill.
    thread('gemini-cli');
    render(ThreadHeader, props());
    await openMenu();
    expect(await row(/^Skills/)).toHaveTextContent('2 of 2 on');
  });

  it('counts the skills again as the thread wakes: some may have been added while it slept', async () => {
    store.sessions = [{ id: 't1', branch: 'b', repoPath: '/repo', status: 'sleeping', agentType: 'claude-code', createdAt: 0 }] as typeof store.sessions;
    render(ThreadHeader, props());
    await openMenu();
    expect(await row(/^Skills/)).toHaveTextContent('1 of 2 on');
    mockGroveBench.listSkills.mockResolvedValue([...skills, { name: 'deploy', description: 'Ship it', source: 'project' }]);

    store.updateStatus('t1', 'running');

    await waitFor(async () => expect(await row(/^Skills/)).toHaveTextContent('2 of 3 on'));
  });

  it('says in the header when an MCP server is down, and nothing while all are up', async () => {
    thread('claude-code');
    messageStore.updateMcpServers('t1', [
      { name: 'github', status: 'failed' },
      { name: 'linear', status: 'connected' },
    ]);
    render(ThreadHeader, props());
    expect(await screen.findByTestId('mcp-down')).toHaveTextContent('MCP 1/2');
    await openMenu();
    expect(await row(/^MCP servers/)).toHaveTextContent('1 of 2 connected');

    messageStore.updateMcpServers('t1', [
      { name: 'github', status: 'connected' },
      { name: 'linear', status: 'connected' },
    ]);
    await waitFor(() => expect(screen.queryByTestId('mcp-down')).toBeNull());
    expect(await row(/^MCP servers/)).toHaveTextContent('2 connected');
  });

  it("shows Skills while they are read, and when they couldn't be, rather than as if there were none", async () => {
    thread('gemini-cli');
    let fail!: (err: Error) => void;
    mockGroveBench.listSkills.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    render(ThreadHeader, props());
    await openMenu();
    expect(await row(/^Skills/)).toHaveTextContent('Reading…');
    fail(new Error('EBUSY'));
    await waitFor(async () => expect(await row(/^Skills/)).toHaveTextContent("Couldn't be read"));
  });

  it('leaves out MCP and Skills when the agent has neither', async () => {
    thread('claude-code');
    mockGroveBench.listSkills.mockResolvedValue([]);
    render(ThreadHeader, props());
    const menu = await openMenu();
    await new Promise((r) => setTimeout(r, 0));
    expect(within(menu).queryByRole('button', { name: /^(MCP servers|Skills)/ })).toBeNull();
  });
});

describe('ThreadHeader MCP controls follow the agent', () => {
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

  /** The drawer opens from the thread's menu. */
  async function openMcp() {
    await fireEvent.click(screen.getByRole('button', { name: 'About this thread' }));
    await fireEvent.click(await screen.findByRole('button', { name: /^MCP servers/ }));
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

    await openMcp();

    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it("uses the agent's own words for Disconnect", async () => {
    useAgent({ controls: { ...NONE, list: true, toggle: true }, disconnectHint: 'Off until this thread restarts' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

    await openMcp();

    expect(screen.getByRole('button', { name: 'Disconnect' }).getAttribute('title')).toBe('Off until this thread restarts');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('counts the servers main lists as the agent starts, before it reports them', async () => {
    // Main asks the agent and sends its live status (AGENT_MCP_STATUS).
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
    messageStore.updateMcpServers(ID, [{ name: 'docs', status: 'connected' }]);

    await openMenu();
    expect(await row(/^MCP servers/)).toHaveTextContent('1 connected');
  });

  it('makes Reconnect green only for a server that failed', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'failed' }, { name: 'search', status: 'connected' }] };
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });

    await openMcp();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await screen.findByRole('button', { name: 'Waiting...' });
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('shows Refresh working while it checks', async () => {
    useAgent({ controls: { ...NONE, list: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'docs', status: 'connected' }] };
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
    await openMcp();

    await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await screen.findByRole('button', { name: 'Refresh' });
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();
  });

  it('reconnects a server in the other threads once a sign-in connects it here', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true, signIn: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'claude.ai Linear', status: 'needs-auth' }] };
    vi.mocked(window.groveBench.authenticateMcpServer).mockResolvedValueOnce({ authUrl: 'https://claude.ai/connect', callbackExpected: false });
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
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
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
    await openMcp();

    await fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(window.groveBench.reconnectMcpServer).toHaveBeenCalledWith(ID, 'linear'));
    await screen.findByRole('button', { name: 'Reconnect' });
    expect(window.groveBench.reconnectDownMcpServers).not.toHaveBeenCalled();
  });

  it('shows the status a reconnect in another thread sent for this one', async () => {
    useAgent({ controls: { ...NONE, list: true, reconnect: true }, disconnectHint: '' });
    messageStore.systemInfoBySession[ID] = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [{ name: 'linear', status: 'needs-auth' }] };
    render(ThreadHeader, { props: { sessionId: ID, workOpen: false, onopen: () => {} } });
    await openMcp();
    await screen.findByText('needs-auth');

    messageStore.updateMcpServers(ID, [{ name: 'linear', status: 'connected', toolCount: 2, tools: [{ name: 'a' }, { name: 'b' }] }]);

    await screen.findByText('connected');
    expect(screen.getByRole('button', { name: '2 tools' })).toBeTruthy();
  });
});
