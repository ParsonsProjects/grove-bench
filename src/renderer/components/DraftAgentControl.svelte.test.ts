import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import DraftAgentControl from './DraftAgentControl.svelte';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { usageStore } from '../stores/usage.svelte.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  vi.clearAllMocks();
  store.repos = ['/repo/one'];
  store.activeSessionId = null;
  agentsStore.list = [
    { id: 'claude-code', displayName: 'Claude Agent', capabilities: { permissionModes: true }, isDefault: true },
    { id: 'codex', displayName: 'Codex', capabilities: {} },
  ];
  agentsStore.loaded = true;
  mockGroveBench.getModels.mockImplementation(async (id?: string) => id === 'codex'
    ? [{ id: 'gpt-x', label: 'GPT X' }]
    : [{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }]);
  mockGroveBench.getAdapterControls.mockImplementation(async (id?: string) => id === 'codex' ? [] : [
    { id: 'permissionMode', label: 'Mode', default: 'default', options: [
      { value: 'default', label: 'Ask', tone: 'info', description: 'Check with you first' },
      { value: 'plan', label: 'Plan', tone: 'warning', description: 'Plan without editing' },
    ] },
  ]);
  draftStore.discard();
  draftStore.open('/repo/one');
  await settle();
});

afterEach(() => {
  cleanup();
  draftStore.discard();
  store.repos = [];
  agentsStore.list = [];
  agentsStore.loaded = false;
  usageStore.reset();
});

async function openPopover() {
  render(DraftAgentControl);
  await fireEvent.click(screen.getByTitle(/Agent settings/));
  return screen.getByRole('dialog', { name: 'Agent settings' });
}

/** Unfold one of its lines (the model's is open already). */
const unfold = (line: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${line}\\b`), expanded: false }));

describe('Also send to', () => {
  const ready = { available: true, authenticated: true };
  const status = (codexIn: boolean) => ({ git: { available: true, meetsMinimum: true }, agents: { 'claude-code': ready, codex: { ...ready, authenticated: codexIn } } }) as never;
  afterEach(() => { store.prerequisites = null; });

  it('lists the other models of the agents that are ready, and counts the picked ones on the button', async () => {
    store.prerequisites = status(true);
    await openPopover();
    await unfold('Also send to');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'GPT X' })).toBeInTheDocument());
    expect(screen.getAllByRole('checkbox').map((c) => c.textContent?.trim())).toEqual(['Haiku', 'GPT X']);
    await fireEvent.click(screen.getByRole('checkbox', { name: 'GPT X' }));
    expect(screen.getByRole('checkbox', { name: 'GPT X' })).toBeChecked();
    expect(screen.getByRole('button', { name: /^Also send to/ })).toHaveTextContent('GPT X');
    expect(screen.getByRole('button', { name: /^Agent settings.*and 1 more/ })).toHaveTextContent('+1');
  });

  it('leaves out an agent that is not signed in, and says so', async () => {
    store.prerequisites = status(false);
    mockGroveBench.checkPrerequisites.mockResolvedValue(status(false));
    await openPopover();
    await unfold('Also send to');
    expect(await screen.findByText(/Not set up or signed in: Codex/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'GPT X' })).not.toBeInTheDocument();
  });

  it('is off, and says why, in the project folder', async () => {
    draftStore.setStart({ kind: 'folder' });
    await openPopover();
    expect(screen.getByTestId('draft-also-to').firstElementChild).toHaveAttribute('title', expect.stringContaining('branch of its own'));
    expect(screen.queryByRole('button', { name: /^Also send to/, expanded: false })).not.toBeInTheDocument();
  });
});

describe('DraftAgentControl', () => {
  it('shows the plan usage the agent last reported, before anything has started', async () => {
    mockGroveBench.getCachedUsage.mockResolvedValue({
      available: true, plan: 'max', fetchedAt: Date.now(),
      windows: [{ id: 'five_hour', label: '5-hour', utilization: 0.42 }],
    });

    const dialog = await openPopover();

    await waitFor(() => expect(dialog.querySelector('[data-testid="usage"]')).toHaveTextContent('42%'));
    expect(mockGroveBench.getCachedUsage).toHaveBeenCalledWith('claude-code');
  });

  it('shows the agent, model and mode the draft would start on', () => {
    render(DraftAgentControl);
    const trigger = screen.getByTitle(/Agent settings/);
    expect(trigger).toHaveAccessibleName(/\(Claude Agent\)$/);
    expect(trigger).toHaveTextContent('Opus · Ask');
  });

  it("says so when the agent picked loads a project's settings without asking", async () => {
    agentsStore.list = [
      { id: 'claude-code', displayName: 'Claude Agent', capabilities: { asksProjectSettings: true }, isDefault: true },
      { id: 'codex', displayName: 'Codex', capabilities: { asksProjectSettings: false } },
    ];
    await openPopover();
    await unfold('Agent');
    expect(screen.queryByText(/loads a project's own settings/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    expect(await screen.findByText(/^Codex loads a project's own settings without asking you first/)).toBeInTheDocument();
  });

  it('says what each mode does, under it', async () => {
    await openPopover();
    await unfold('Mode');
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveAccessibleDescription('Check with you first');
    expect(screen.getByRole('button', { name: 'Plan' })).toHaveAccessibleDescription('Plan without editing');
  });

  it('lets any agent be picked, then shows that agent\'s models', async () => {
    await openPopover();
    await unfold('Agent');
    await fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    await unfold('Model');
    await waitFor(() => expect(screen.getByRole('button', { name: 'GPT X' })).toBeInTheDocument());
    expect(draftStore.draft?.agentId).toBe('codex');
    expect(screen.queryByRole('button', { name: 'Opus' })).not.toBeInTheDocument();
  });

  it('lists an alpha agent, marked Alpha, only once it is turned on', async () => {
    agentsStore.list = [...agentsStore.list, { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' }];
    const dialog = await openPopover();
    await unfold('Agent');
    expect(screen.getByRole('button', { name: 'Codex' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('OpenCode');
    cleanup();

    settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: ['opencode'] };
    try {
      await openPopover();
      await unfold('Agent');
      const button = screen.getByRole('button', { name: /OpenCode/ });
      expect(button).toHaveTextContent('Alpha');
      expect(screen.getByRole('button', { name: 'Codex' })).not.toHaveTextContent('Alpha');
    } finally {
      settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: [] };
    }
  });

  it('picks a model and a mode', async () => {
    await openPopover();
    await fireEvent.click(screen.getByRole('button', { name: 'Haiku' }));
    await unfold('Mode');
    await fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(draftStore.draft).toMatchObject({ model: 'haiku', controls: { permissionMode: 'plan' } });
    expect(screen.getByTitle(/Agent settings/)).toHaveTextContent('Haiku · Plan');
  });

  it('Alt+M changes the mode and says which, but not behind a dialog', async () => {
    render(DraftAgentControl);
    const said = () => screen.getByRole('status');
    expect(said()).toHaveTextContent(/^$/);
    await fireEvent.keyDown(window, { key: 'm', code: 'KeyM', altKey: true });
    expect(draftStore.draft?.controls).toMatchObject({ permissionMode: 'plan' });
    expect(said()).toHaveTextContent('Mode: Plan');

    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    await fireEvent.keyDown(window, { key: 'm', code: 'KeyM', altKey: true });
    dialog.remove();
    expect(draftStore.draft?.controls).toMatchObject({ permissionMode: 'plan' });
  });
});
