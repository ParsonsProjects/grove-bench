import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import SettingsPanel from './SettingsPanel.svelte';
import { typedInSettings } from '../lib/unsaved-key.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { mcpConfigStore } from '../stores/mcpConfig.svelte.js';
import { pluginStore } from '../stores/plugins.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { searchSettings, SETTINGS_INDEX, SETTINGS_SECTIONS } from '$lib/settings-search.js';
import type { AgentSummary, ControlDescriptor, GroveBenchSettings } from '../../shared/types.js';

const claude: AgentSummary = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true };

const MODE: ControlDescriptor = {
  id: 'permissionMode',
  label: 'Mode',
  default: 'default',
  options: [
    { value: 'default', label: 'Ask', description: 'Check with you before each edit or command (reading files and read-only commands run freely)' },
    { value: 'plan', label: 'Plan' },
    { value: 'acceptEdits', label: 'Edit', description: 'Auto-accept file edits inside the worktree' },
    { value: 'auto', label: 'Auto' },
    { value: 'readSafe', label: 'Read-safe', group: 'Grove Bench' },
  ],
};

function settings(adapterDefaults: GroveBenchSettings['adapterDefaults'] = {}): GroveBenchSettings {
  return {
    toolAllowRules: [], toolDenyRules: [], disabledSkills: [], autoSkillSuggestions: false, showConversationGoal: true, promptSuggestions: true, backgroundPromptSuggestions: false,
    defaultModels: {}, adapterDefaults, showThinkingSummaries: true, cavemanMode: 'off', workingDirectories: [], defaultSystemPromptAppend: '', acpAgents: [], claudeAccounts: [], enabledAlphaAgents: [], defaultAgent: '',
    memoryAutoSave: true, memoryCompactTimeoutSeconds: 300, backgroundModels: {}, plainModel: { provider: '', baseUrl: '', model: '', jobs: [] },
    autoInstallDeps: false, submoduleSetup: 'off', worktreeFolder: '', previewAgentTools: true, idleSleepMinutes: 30, defaultBaseBranch: '', branchNamingRule: '', projectSettings: {}, theme: 'system', alwaysOnTop: false, logLevel: 'debug', autoDownloadUpdates: true,
    repoColors: {}, groveCharacters: true, boardView: false, groveMap: false, diffViewMode: 'unified', defaultActivityView: 'summary', spellcheck: true, steerOnEnter: false, closeWindow: 'quit', terminalShell: 'cmd',
    notifyOnTurnComplete: true, notifyOnPermission: true, notifyOnPrAlert: true, notifyTaskbarFlash: true, notifyTaskbarBadge: true, notifyOnPlanUsage: true,
    planUsageAlertPercent: 80, threadSpendLimitUsd: 0, dailySpendLimitUsd: 0, turnToolCallLimit: 0, turnMinutesLimit: 0,
    analyticsEnabled: false, analyticsPrompted: false, crashReportsEnabled: false, onlineCatalogs: true,
  };
}

/** The settings passed to the last save. */
function lastSaved(): GroveBenchSettings {
  return mockGroveBench.saveSettings.mock.calls.at(-1)![0] as GroveBenchSettings;
}

// jsdom lacks scrollIntoView, which bits-ui calls on the highlighted option.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

async function openModeSelect() {
  const trigger = await screen.findByRole('combobox', { name: 'Claude Agent default mode' });
  trigger.focus();
  await fireEvent.keyDown(trigger, { key: 'Enter' });
  await screen.findByRole('option', { name: 'Ask' });
  return trigger;
}

// jsdom has no pointer capture, so pick from the keyboard.
async function pick(name: string) {
  const option = screen.getByRole('option', { name });
  option.focus();
  await fireEvent.pointerMove(option);
  await fireEvent.keyDown(document.activeElement ?? option, { key: 'Enter' });
}

/** Render Settings, open as the sidebar would; closing it re-renders it closed. */
async function renderPanel() {
  const onclose = vi.fn(() => { void result.rerender({ open: false, onclose }); });
  const result = render(SettingsPanel, { open: true, onclose });
  await waitFor(() => expect(settingsStore.loaded).toBe(true));
  return { ...result, onclose };
}

/** A section's tab, by its plain name (shown under its grove name). */
function sectionTab(label: string) {
  return screen.getByRole('tab', { name: new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) });
}

async function openSection(label: string) {
  await fireEvent.click(sectionTab(label));
}

async function openAgentSection() {
  await renderPanel();
  await openSection('Agents');
}

beforeEach(() => {
  vi.clearAllMocks();
  settingsStore.folds.clear();
  agentsStore.list = [claude];
  agentsStore.loaded = true;
  settingsStore.loaded = false;
  settingsStore.loading = false;
  settingsStore.savedAt = null;
  settingsStore.error = null;
  mockGroveBench.getSettings.mockResolvedValue(settings());
  mockGroveBench.saveSettings.mockResolvedValue(undefined);
  mockGroveBench.getModels.mockResolvedValue([{ id: 'claude-opus-5-5', label: 'Opus 5.5' }]);
  mockGroveBench.getAdapterControls.mockResolvedValue([MODE]);
  // Settings > Agents checks again while an agent is signed out; that finds
  // what the test put in the store, unless the test says otherwise.
  mockGroveBench.checkPrerequisites.mockImplementation(() => Promise.resolve(store.prerequisites ?? { git: { available: true }, agents: {} }));
});

afterEach(async () => {
  cleanup();
  // An edit saves itself a moment later: let it, or it lands in the next test.
  mockGroveBench.saveSettings.mockResolvedValue(undefined);
  await settingsStore.save();
  agentsStore.list = [];
  agentsStore.loaded = false;
});

describe('SettingsPanel opened at a section', () => {
  it('shows the section asked for, e.g. Agents from a sign-in error', async () => {
    settingsStore.requestedSection = 'agents';
    await renderPanel();
    await waitFor(() => expect(sectionTab('Agents')).toHaveAttribute('aria-selected', 'true'));
    expect(settingsStore.requestedSection).toBeNull();
  });
});

describe('SettingsPanel background models', () => {
  it('says what Default is for an agent with no cheap model of its own, there and at auto-save', async () => {
    agentsStore.list = [claude, { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {}, noCheapModel: true }];
    await openAgentSection();
    // Once, for Gemini CLI: Claude Agent has a cheap one.
    const note = await screen.findByText(/Default may be a large one/);
    expect(note.closest('section')).toHaveTextContent('Gemini CLI');
    expect(note.closest('section')).not.toHaveTextContent('Claude Agent');

    await openSection('Background work');
    expect(await screen.findByText(/For agents other than Claude Agent, pick a cheap background model first/)).toBeInTheDocument();
  });

  it('says which background jobs a model API can do, and which stay on the agent', async () => {
    await renderPanel();
    await openSection('Background work');
    expect(await screen.findByText(/Memory notes, compaction, skill suggestions and thread goals run on each thread's own agent/)).toHaveTextContent(/Of these, only memory notes and thread goals can go to a model API instead/);
  });
});

describe('SettingsPanel usage', () => {
  it('closes as a thread opens from its row, with the keyboard for its message box', async () => {
    const used = { usd: 1, input: 10, output: 1, ms: 1000, turns: 1 };
    mockGroveBench.getUsageSummary.mockResolvedValueOnce({
      total: used, byModel: [], byDay: [], undated: used, recordingSince: null, backfilling: false,
      byThread: [{ thread: 't1', title: 'Fix the parser', repoPath: '/r', agent: 'claude-code', removed: false, ...used }],
    });
    store.sessions = [{ id: 't1', branch: 'fix', repoPath: '/r', status: 'stopped' }] as never;
    const gear = document.body.appendChild(document.createElement('button'));
    try {
      gear.focus();
      settingsStore.panelOpen = true;
      const { rerender, onclose } = await renderPanel();
      await openSection('Usage');
      const row = await screen.findByRole('button', { name: 'Fix the parser' });
      row.focus();
      await fireEvent.click(row);
      expect(store.activeSessionId).toBe('t1');
      expect(settingsStore.panelOpen).toBe(false);
      await rerender({ open: settingsStore.panelOpen, onclose });
      await waitFor(() => expect(store.messageBoxFocus).toBe('t1'));
      expect(document.body).toHaveFocus();
    } finally {
      gear.remove();
      store.sessions = [];
      store.activeSessionId = null;
      store.messageBoxFocus = null;
      settingsStore.panelOpen = false;
    }
  });
});

describe('SettingsPanel default permission mode', () => {
  it('is not under Permissions, which points to Agents instead', async () => {
    await renderPanel();
    await openSection('Permissions');

    expect(screen.queryByText('Default permission mode')).not.toBeInTheDocument();
    expect(screen.queryByText(/bypass/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Each agent's default permission mode is under/)).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Grovekeepers (Agents)' }));
    expect(await screen.findByText('Default permission mode')).toBeInTheDocument();
    // The link went with its section
    await waitFor(() => expect(screen.getByRole('tab', { name: /Agents/ })).toHaveFocus());
  });

  it('lists the agent\'s own modes, with Grove Bench\'s under its own heading and no Bypass', async () => {
    await openAgentSection();
    await openModeSelect();

    for (const name of ['Ask', 'Plan', 'Edit', 'Auto', 'Read-safe']) {
      expect(screen.getByRole('option', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('Grove Bench')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /bypass/i })).not.toBeInTheDocument();
  });

  it('saves the picked mode under the agent, and clears it when set back to the default', async () => {
    await openAgentSection();
    const trigger = await openModeSelect();

    await pick('Edit');
    await waitFor(() => expect(trigger).toHaveTextContent('Edit'));
    await waitFor(() => expect(lastSaved().adapterDefaults).toEqual({ 'claude-code': { permissionMode: 'acceptEdits' } }));

    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await screen.findByRole('option', { name: 'Ask' });
    await pick('Ask');
    await waitFor(() => expect(trigger).toHaveTextContent('Ask'));
    await waitFor(() => expect(lastSaved().adapterDefaults).toEqual({}));
  });

  it('shows a saved mode', async () => {
    mockGroveBench.getSettings.mockResolvedValue(settings({ 'claude-code': { permissionMode: 'readSafe' } }));
    await openAgentSection();

    expect(await screen.findByRole('combobox', { name: 'Claude Agent default mode' })).toHaveTextContent('Read-safe');
  });
});

describe('SettingsPanel auto-save', () => {
  it('saves a change straight away, with no Save button', async () => {
    await renderPanel();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Always on top' }));

    await waitFor(() => expect(lastSaved().alwaysOnTop).toBe(true));
    expect(await screen.findByText('All changes saved')).toBeInTheDocument();
  });

  it('saves text still waiting for a pause when Settings closes', async () => {
    const { onclose } = await renderPanel();
    await openSection('Git & worktrees');
    await fireEvent.input(screen.getByLabelText('Default base branch'), { target: { value: 'develop' } });

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(onclose).toHaveBeenCalled());

    // Well inside the half-second typing pause.
    await waitFor(() => expect(lastSaved().defaultBaseBranch).toBe('develop'), { timeout: 200 });
  });

  it('says what is wrong with a worktree folder as it is typed, and saves a good one', async () => {
    await renderPanel();
    await openSection('Git & worktrees');
    const folder = screen.getByLabelText('Worktree folder');

    await fireEvent.input(folder, { target: { value: 'wt' } });
    expect(await screen.findByText('Use a full path, such as D:\\worktrees.')).toBeInTheDocument();

    await fireEvent.input(folder, { target: { value: `D:\\${'projects\\'.repeat(8)}wt` } });
    expect(await screen.findByText(/stop at 260 characters/)).toBeInTheDocument();
    expect(screen.queryByText('Use a full path, such as D:\\worktrees.')).not.toBeInTheDocument();

    await fireEvent.input(folder, { target: { value: 'D:\\wt' } });
    await waitFor(() => expect(screen.queryByText(/stop at 260 characters/)).not.toBeInTheDocument());
    await waitFor(() => expect(lastSaved().worktreeFolder).toBe('D:\\wt'), { timeout: 2000 });
  });

  it('shows a failed save, keeps the change and retries', async () => {
    mockGroveBench.saveSettings.mockRejectedValueOnce(new Error('disk full'));
    await renderPanel();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Spell checking' }));

    expect(await screen.findByText(/Couldn't save: disk full/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(lastSaved().spellcheck).toBe(false));
    expect(await screen.findByText('All changes saved')).toBeInTheDocument();
  });

  describe('a key pasted but not saved', () => {
    const foot = () => screen.getByRole('button', { name: 'Help' }).parentElement!;
    beforeEach(() => { settingsStore.panelOpen = true; });
    afterEach(() => {
      settingsStore.panelOpen = false;
      settingsStore.unsavedKeys.clear();
      store.prerequisites = null;
    });

    it('is never passed off as saved, for the model API', async () => {
      mockGroveBench.getSettings.mockResolvedValue({ ...settings(), plainModel: { provider: 'openai', baseUrl: '', model: 'small', jobs: [] } });
      await renderPanel();
      await openSection('Background work');
      const field = await screen.findByLabelText('API key');
      await fireEvent.input(field, { target: { value: 'sk-pasted' } });
      await fireEvent.click(screen.getByRole('checkbox', { name: 'Commit messages' }));
      await waitFor(() => expect(lastSaved().plainModel.jobs).toEqual(['commitMessages']));
      await waitFor(() => expect(foot()).toHaveTextContent("The OpenAI API key isn't saved yet. Click Save key beside it."));
      expect(foot()).not.toHaveTextContent('All changes saved');
      expect(JSON.stringify(mockGroveBench.saveSettings.mock.calls)).not.toContain('sk-pasted');

      await openSection('Git & worktrees');
      await waitFor(() => expect(foot()).toHaveTextContent("The OpenAI API key you pasted wasn't saved."));

      await openSection('Background work');
      await fireEvent.input(await screen.findByLabelText('API key'), { target: { value: 'sk-again' } });
      await fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
      await waitFor(() => expect(foot()).toHaveTextContent('All changes saved'));
      expect(mockGroveBench.savePlainModelKey).toHaveBeenCalledWith({ provider: 'openai', baseUrl: '' }, 'sk-again');
    });

    it('is never passed off as saved, for an agent, also when it is refused after leaving', async () => {
      store.prerequisites = {
        git: { available: true },
        agents: { 'claude-code': { available: true, apiKey: { label: 'Anthropic API key', helpUrl: 'https://example.com', saved: false, canStore: true } } },
      };
      let refuse!: (e: Error) => void;
      mockGroveBench.setApiKey.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
      await renderPanel();
      await openSection('Agents');
      await fireEvent.input(await screen.findByLabelText('Anthropic API key'), { target: { value: 'sk-pasted' } });
      expect(await screen.findByText("This key isn't saved yet. Click Save key to use it.")).toBeInTheDocument();
      await waitFor(() => expect(foot()).toHaveTextContent("The Anthropic API key isn't saved yet."));
      await fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
      await openSection('Git & worktrees');
      refuse(new Error('Anthropic refused this key.'));
      await waitFor(() => expect(foot()).toHaveTextContent("The Anthropic API key you pasted wasn't saved."));
    });
  });

  it('says so when Settings closes on a change it could not save', async () => {
    store.setError(null);
    const { rerender } = await renderPanel();
    mockGroveBench.saveSettings.mockRejectedValue(new Error("Error invoking remote method 'settings:save': Error: disk full"));
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Spell checking' }));
    expect(await screen.findByText(/Couldn't save: disk full/)).toBeInTheDocument();
    // Open, the panel itself says it.
    expect(store.error).toBeNull();

    await rerender({ open: false });
    await waitFor(() => expect(store.error).toBe("Your settings changes weren't saved. Open Settings to try again. Reason: disk full"));
    expect(settingsStore.draft.spellcheck).toBe(false);

    // Leave nothing unsaved for the next test.
    mockGroveBench.saveSettings.mockResolvedValue(undefined);
    await settingsStore.save();
    store.setError(null);
  });

  it('does not reload settings, or lose edits, when an agent reports new models', async () => {
    await renderPanel();
    settingsStore.draft.alwaysOnTop = true;

    // What the models-changed listener does.
    await agentsStore.refresh();
    await new Promise((r) => setTimeout(r, 0));

    expect(mockGroveBench.getSettings).toHaveBeenCalledTimes(1);
    expect(settingsStore.draft.alwaysOnTop).toBe(true);
  });
});

describe('SettingsPanel permission rules', () => {
  async function openRules() {
    await renderPanel();
    await openSection('Permissions');
    return screen.getByRole('textbox', { name: 'Tool deny rules' });
  }

  it('refuses a rule that can never match, and says how to fix it', async () => {
    const field = await openRules();
    await fireEvent.input(field, { target: { value: 'shell(rm -rf *' } });
    await fireEvent.keyDown(field, { key: 'Enter' });

    expect(screen.getByRole('alert')).toHaveTextContent('Did you mean shell(rm -rf *)?');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();

    await fireEvent.input(field, { target: { value: 'shell(rm -rf *)' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(lastSaved().toolDenyRules).toEqual([{ pattern: 'shell(rm -rf *)' }]));
  });

  it('shows a hint first, then adds the rule on a second Add', async () => {
    const field = await openRules();
    await fireEvent.input(field, { target: { value: 'shel(npm *)' } });
    const group = field.closest<HTMLElement>('[data-setting]')!;
    // Green as the field's main action, then grey once the hint warns against it
    expect(within(group).getByRole('button', { name: 'Add' })).toHaveClass('text-primary');
    await fireEvent.click(within(group).getByRole('button', { name: 'Add' }));

    expect(within(group).getByRole('status')).toHaveTextContent('"shel" isn\'t a rule keyword');
    expect(within(group).getByRole('button', { name: 'Add anyway' })).toHaveClass('text-muted-foreground');
    await fireEvent.click(within(group).getByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(lastSaved().toolDenyRules).toEqual([{ pattern: 'shel(npm *)' }]));
  });

  it('adds a rule typed and left without Add, and says what is wrong with a broken one', async () => {
    const field = await openRules();
    await fireEvent.input(field, { target: { value: 'shell(rm -rf *)' } });
    await fireEvent.focusOut(field, { relatedTarget: screen.getByRole('textbox', { name: 'Tool allow rules' }) });
    await waitFor(() => expect(lastSaved().toolDenyRules).toEqual([{ pattern: 'shell(rm -rf *)' }]));
    expect(field).toHaveValue('');

    await fireEvent.input(field, { target: { value: 'shell(npm *' } });
    await fireEvent.focusOut(field, { relatedTarget: null });
    expect(screen.getByRole('alert')).toHaveTextContent('Did you mean shell(npm *)?');
  });

  it('adds a rule still in the field when another section is opened, but not an example left as it was', async () => {
    const field = await openRules();
    await fireEvent.input(field, { target: { value: 'shell(rm -rf *)' } });
    await openSection('General');
    await waitFor(() => expect(lastSaved().toolDenyRules).toEqual([{ pattern: 'shell(rm -rf *)' }]));

    await openSection('Permissions');
    const group = screen.getByRole('textbox', { name: 'Tool deny rules' }).closest<HTMLElement>('[data-setting]')!;
    await fireEvent.click(within(group).getAllByTitle('Start from this rule')[0]);
    await openSection('General');
    expect(settingsStore.draft.toolDenyRules).toHaveLength(1);
  });

  it('adds an allow rule only on Add: one left says so, and is still in the field later', async () => {
    await openRules();
    const allow = () => screen.getByRole('textbox', { name: 'Tool allow rules' });
    await fireEvent.input(allow(), { target: { value: 'shell' } });
    await fireEvent.focusOut(allow(), { relatedTarget: null });
    expect(typedInSettings()).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('Not added yet.');
    await openSection('General');
    await openSection('Permissions');
    expect(allow()).toHaveValue('shell');
    expect(screen.getByRole('status')).toHaveTextContent('Not added yet.');
    expect(settingsStore.draft.toolAllowRules).toEqual([]);

    await fireEvent.input(allow(), { target: { value: 'shell(npm run *)' } });
    await fireEvent.keyDown(allow(), { key: 'Enter' });
    await waitFor(() => expect(lastSaved().toolAllowRules).toEqual([{ pattern: 'shell(npm run *)' }]));
    await openSection('General');
    await openSection('Permissions');
    expect(allow()).toHaveValue('');
  });

  it('puts a clicked example in the field to edit', async () => {
    const field = await openRules();
    await fireEvent.click(screen.getByRole('button', { name: 'shell(git push *)' }));

    expect(field).toHaveValue('shell(git push *)');
    expect(field).toHaveFocus();
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();
  });

  it('stays by a removed rule: on the next one, the one before, then the field', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), toolDenyRules: ['a*', 'b*', 'c*'].map((p) => ({ pattern: `shell(${p})` })) });
    const field = await openRules();
    const remove = async (rule: string) => {
      const button = screen.getByRole('button', { name: `Remove deny rule shell(${rule})` });
      button.focus();
      await fireEvent.click(button);
    };
    await remove('b*');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove deny rule shell(c*)' })).toHaveFocus());
    await remove('c*');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove deny rule shell(a*)' })).toHaveFocus());
    await remove('a*');
    await waitFor(() => expect(field).toHaveFocus());
  });

  it('marks a saved rule that never matches', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), toolDenyRules: [{ pattern: 'shell(rm *' }, { pattern: 'shell(git push *)' }] });
    await openRules();

    const list = screen.getByRole('list', { name: 'Tool deny rules' });
    expect(within(list).getByText('shell(rm *').closest('li')).toHaveTextContent('(never matches)');
    expect(within(list).getByText('shell(git push *)').closest('li')).not.toHaveTextContent('(never matches)');
  });
});

describe('SettingsPanel test notification', () => {
  it('sends one and says what to check if it did not show', async () => {
    await renderPanel();
    await openSection('Notifications');
    await fireEvent.click(screen.getByRole('button', { name: 'Send a test notification' }));

    expect(mockGroveBench.testNotification).toHaveBeenCalled();
    expect(await screen.findByText(/^Sent\. If it didn't appear/)).toBeInTheDocument();
  });

  it('says when Windows refused it', async () => {
    mockGroveBench.testNotification.mockResolvedValueOnce('failed');
    await renderPanel();
    await openSection('Notifications');
    await fireEvent.click(screen.getByRole('button', { name: 'Send a test notification' }));

    expect(await screen.findByText(/Windows couldn't show it/)).toBeInTheDocument();
  });
});

describe('SettingsPanel diff view', () => {
  it('shows both views with an example, and saves the one picked', async () => {
    await renderPanel();
    const group = screen.getByRole('radiogroup', { name: 'Default diff view' });
    const unified = within(group).getByRole('radio', { name: /Unified/ });
    const sideBySide = within(group).getByRole('radio', { name: /Side-by-side/ });
    expect(unified).toBeChecked();

    await fireEvent.click(sideBySide);
    await waitFor(() => expect(lastSaved().diffViewMode).toBe('side-by-side'));
    expect(sideBySide).toBeChecked();
  });
});

describe('SettingsPanel background work', () => {
  it('groups the one-off settings under Conversations', async () => {
    await renderPanel();
    await openSection('Background work');
    const group = screen.getByRole('heading', { name: 'Threads' }).closest('section')!;

    for (const name of ['Suggest skills automatically', 'Show the thread goal']) {
      expect(within(group).getByRole('checkbox', { name })).toBeInTheDocument();
    }
    expect(within(group).getByLabelText('Sleep idle threads after')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Skill suggestions' })).not.toBeInTheDocument();
  });
});

describe('SettingsPanel number settings', () => {
  it('refuses a compaction timeout out of range and saves a valid one', async () => {
    await renderPanel();
    await openSection('Background work');
    const field = screen.getByLabelText('Compaction timeout');

    await fireEvent.input(field, { target: { value: '5000' } });
    await fireEvent.blur(field);
    expect(screen.getByText(/Enter a number from 30 to 3600\. Not saved\./)).toBeInTheDocument();
    await fireEvent.input(field, { target: { value: '5' } });
    await fireEvent.blur(field);
    expect(screen.getByText(/Enter a number from 30 to 3600\. Not saved\./)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();

    await fireEvent.input(field, { target: { value: '60' } });
    await fireEvent.blur(field);
    await waitFor(() => expect(lastSaved().memoryCompactTimeoutSeconds).toBe(60));
    expect(screen.queryByText(/Not saved/)).not.toBeInTheDocument();
  });

  it('does not flag a saved value it is only showing', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), idleSleepMinutes: 2.5 });
    await renderPanel();
    await openSection('Background work');

    expect(screen.getByLabelText('Sleep idle threads after')).toHaveValue('2.5');
    expect(screen.queryByText(/Not saved/)).not.toBeInTheDocument();
  });

  it('does not save a cleared idle time as the default', async () => {
    await renderPanel();
    await openSection('Background work');
    const field = screen.getByLabelText('Sleep idle threads after');

    await fireEvent.input(field, { target: { value: '' } });
    await fireEvent.blur(field);

    expect(screen.getByText(/Enter a whole number, 0 or more\. Not saved\./)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel sections and search', () => {
  it('shows each section by its grove name, with its plain name under it', async () => {
    await renderPanel();
    expect(sectionTab('Notifications')).toHaveTextContent('Bells');
    await openSection('Notifications');
    expect(screen.getByRole('heading', { name: 'Bells' })).toBeInTheDocument();
  });

  it('opens a search result in its section', async () => {
    await renderPanel();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'taskbar' } });

    await fireEvent.click(await screen.findByRole('button', { name: /Flash the taskbar button/ }));

    expect(sectionTab('Notifications')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('checkbox', { name: 'Flash the taskbar button' })).toBeInTheDocument();
  });

  it('starts on the sections again after closing with a search typed', async () => {
    const { rerender, onclose } = await renderPanel();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'idle' } });

    await rerender({ open: false, onclose });
    await rerender({ open: true, onclose });

    expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveValue('');
    expect(screen.getByRole('tablist')).not.toHaveClass('hidden');
  });

  it('does not offer a setting this setup does not show', async () => {
    await renderPanel();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'thinking summaries' } });

    expect(screen.queryByRole('button', { name: /Show thinking summaries/ })).not.toBeInTheDocument();
  });

  describe('with every setting shown', () => {
    beforeEach(() => {
      agentsStore.list = [
        { ...claude, capabilities: { thinkingSummaries: true, mcpConfig: true, plugins: true, accounts: true } },
        { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' },
        // A second agent offered for new threads, so there is a default to pick.
        { id: 'gemini', displayName: 'Gemini CLI', capabilities: {} },
      ];
      store.repos = ['C:/dev/grove-bench'];
      store.prerequisites = {
        git: { available: true },
        agents: { 'claude-code': { available: true, apiKey: { label: 'API key', helpUrl: 'https://example.com', saved: false, canStore: true } } },
      };
      mockGroveBench.getSettings.mockResolvedValue({
        ...settings(), plainModel: { provider: 'custom', baseUrl: 'http://localhost:8080/v1', model: '', jobs: [] },
      });
    });
    afterEach(() => {
      store.repos = [];
      store.prerequisites = null;
    });

    /** Each section's panel, once every searchable setting in it has a row. */
    async function eachSection(check: (panel: Element) => void) {
      await renderPanel();
      for (const section of SETTINGS_SECTIONS) {
        await openSection(section.label);
        // By value: Plugins has its own tabs inside.
        const panel = document.querySelector(`[data-tabs-content][data-value="${section.id}"]`)!;
        for (const entry of SETTINGS_INDEX.filter((e) => e.section === section.id)) {
          await waitFor(() => expect(panel.querySelector(`[data-setting="${entry.id}"]`), entry.id).not.toBeNull(), { timeout: 5000 });
        }
        check(panel);
      }
    }

    it('has a row for every searchable setting', async () => {
      await eachSection(() => {});
    });

    it('finds every row by the label it shows', async () => {
      const all = SETTINGS_SECTIONS.map((s) => s.id);
      const indexed = (row: Element | null | undefined) => SETTINGS_INDEX.some((e) => e.id === row?.getAttribute('data-setting'));
      const missed: string[] = [];
      let labels = 0;
      await eachSection((panel) => {
        for (const row of panel.querySelectorAll('[data-setting]')) {
          // A row in a group that is found as one (an agent's defaults) is found by that.
          const found = indexed(row) ? row : row.parentElement?.closest('[data-setting]');
          // Its own label (SettingRow, CheckboxSetting), not one of a control in it.
          const label = row.querySelector(':scope > label, :scope > div.justify-between > label')?.textContent?.trim();
          if (!indexed(found)) {
            missed.push(`${row.getAttribute('data-setting')} (not in SETTINGS_INDEX)`);
          } else if (label) {
            labels++;
            if (!searchSettings(label, all).some((e) => e.id === found!.getAttribute('data-setting'))) missed.push(`${label} (${row.getAttribute('data-setting')})`);
          }
        }
      });
      expect(missed).toEqual([]);
      expect(labels).toBeGreaterThan(50);
    });
  });

  it('offers the Model API\'s own settings only once they show', async () => {
    const offered = async (plainModel: GroveBenchSettings['plainModel'], query: string, name: RegExp) => {
      mockGroveBench.getSettings.mockResolvedValue({ ...settings(), plainModel });
      settingsStore.loaded = false;
      await renderPanel();
      await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: query } });
      const there = screen.queryByRole('button', { name }) !== null;
      cleanup();
      return there;
    };
    const off = { provider: '', baseUrl: '', model: '', jobs: [] } as const;
    const api = (plainModel: Partial<GroveBenchSettings['plainModel']>) => ({ ...off, jobs: [], ...plainModel });
    expect(await offered(api({}), 'address', /Model API address/)).toBe(false);
    expect(await offered(api({ provider: 'custom' }), 'address', /Model API address/)).toBe(true);
    expect(await offered(api({ provider: 'custom' }), 'model api', /Model API model/)).toBe(false);
    expect(await offered(api({ provider: 'openai' }), 'model api', /Model API model/)).toBe(true);
    expect(await offered(api({ provider: 'openai' }), 'api key', /Model API key/)).toBe(true);
    expect(await offered(api({ provider: 'ollama' }), 'api key', /Model API key/)).toBe(false);
  });
});

describe('SettingsPanel agent loading', () => {
  it('fetches the Agents section\'s models once per models-changed event', async () => {
    let fire!: () => void;
    mockGroveBench.onModelsChanged.mockImplementation(((cb: () => void) => { fire = cb; return () => {}; }) as never);
    mockGroveBench.listAdapters.mockResolvedValue([claude]);
    await openAgentSection();
    await waitFor(() => expect(mockGroveBench.getModels).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    mockGroveBench.getModels.mockClear();

    fire();
    await waitFor(() => expect(mockGroveBench.getModels).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));

    expect(mockGroveBench.getModels).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsPanel agent models', () => {
  it('does not fetch models again when another save replaces the draft', async () => {
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default mode' });
    mockGroveBench.getModels.mockClear();

    // What a status-bar toggle does.
    await settingsStore.updateNow({ disabledSkills: ['lint'] });
    await new Promise((r) => setTimeout(r, 20));

    expect(mockGroveBench.getModels).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel project colors', () => {
  it('saves a picked color once, when the picker closes', async () => {
    store.repos = ['C:/dev/grove-bench'];
    try {
      await renderPanel();
      const picker = screen.getByLabelText('Color for grove-bench');

      await fireEvent.input(picker, { target: { value: '#112233' } });
      await new Promise((r) => setTimeout(r, 20));
      expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();

      await fireEvent.change(picker, { target: { value: '#112233' } });
      await waitFor(() => expect(lastSaved().repoColors).toEqual({ 'C:/dev/grove-bench': '#112233' }));
    } finally {
      store.repos = [];
    }
  });
});

describe('SettingsPanel Claude accounts', () => {
  const claudeWithAccounts: AgentSummary = { ...claude, capabilities: { accounts: true } };
  const work: AgentSummary = {
    id: 'claude-account-work', displayName: 'Claude Agent (Work)', capabilities: { accounts: true },
    account: { name: 'Work', configDir: 'C:\\Users\\me\\.claude-work' },
  };

  it('adds an account from the Claude agent\'s group, ready to sign in without a restart', async () => {
    agentsStore.list = [claudeWithAccounts];
    mockGroveBench.previewClaudeAccount.mockResolvedValue({ ok: true, configDir: 'C:\\Users\\me\\.claude-work' });
    mockGroveBench.addClaudeAccount.mockResolvedValue({ setting: { id: 'work', name: 'Work', configDir: '' }, adapterId: 'claude-account-work' });
    mockGroveBench.listAdapters.mockResolvedValue([claudeWithAccounts, work]);
    await openAgentSection();

    await fireEvent.click(await screen.findByRole('button', { name: 'Add account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a Claude account' });
    const submit = within(dialog).getByRole('button', { name: 'Add account' });
    expect(submit).toBeDisabled();

    await fireEvent.input(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Work' } });
    await waitFor(() => expect(within(dialog).getByTestId('claude-account-folder-help')).toHaveTextContent('Uses C:\\Users\\me\\.claude-work'));
    await fireEvent.click(submit);

    await waitFor(() => expect(lastSaved().claudeAccounts).toEqual([{ id: 'work', name: 'Work', configDir: '' }]));
    expect(mockGroveBench.addClaudeAccount).toHaveBeenCalledWith({ name: 'Work', configDir: '' });
    // Its own group shows up straight away, with its folder.
    const group = (await screen.findByRole('button', { name: 'Remove the Work account' })).closest('section')!;
    expect(group).toHaveTextContent('Claude Agent (Work)');
    expect(group).toHaveTextContent('Claude Code folder: C:\\Users\\me\\.claude-work');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a Claude account' })).not.toBeInTheDocument());
  });

  it('says why an account can\'t be added, and doesn\'t add it', async () => {
    agentsStore.list = [claudeWithAccounts];
    mockGroveBench.previewClaudeAccount.mockResolvedValue({ ok: false, error: 'You already have an account called "Work". Pick another name.' });
    await openAgentSection();

    await fireEvent.click(await screen.findByRole('button', { name: 'Add account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a Claude account' });
    await fireEvent.input(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'work' } });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('You already have an account called "Work"');
    expect(within(dialog).getByRole('button', { name: 'Add account' })).toBeDisabled();
    expect(mockGroveBench.addClaudeAccount).not.toHaveBeenCalled();
  });

  it('removes an account after asking, and stops showing it', async () => {
    agentsStore.list = [claudeWithAccounts, work];
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), claudeAccounts: [{ id: 'work', name: 'Work', configDir: '' }] });
    mockGroveBench.listAdapters.mockResolvedValue([claudeWithAccounts, { ...work, account: { ...work.account!, removed: true } }]);
    await openAgentSection();

    await fireEvent.click(await screen.findByRole('button', { name: 'Remove the Work account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove the Work account?' });
    expect(dialog).toHaveTextContent('keep working until Grove Bench restarts');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Remove account' }));

    await waitFor(() => expect(lastSaved().claudeAccounts).toEqual([]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the Work account' })).not.toBeInTheDocument());
  });

  it("deletes an account's saved key with it, and keeps both when it can't be removed", async () => {
    agentsStore.list = [claudeWithAccounts, work];
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), claudeAccounts: [{ id: 'work', name: 'Work', configDir: '' }] });
    store.prerequisites = { agents: { [work.id]: { available: true, authenticated: true, apiKey: { saved: true } } } } as never;
    await openAgentSection();
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove the Work account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove the Work account?' });
    expect(dialog).toHaveTextContent('Its saved API key is deleted.');
    mockGroveBench.saveSettings.mockRejectedValueOnce(new Error('disk full'));
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Remove account' }));
    await within(dialog).findByText(/disk full/);
    expect(settingsStore.draft.claudeAccounts).toHaveLength(1);
    expect(mockGroveBench.clearApiKey).not.toHaveBeenCalled();

    await fireEvent.click(within(dialog).getByRole('button', { name: 'Remove account' }));
    await waitFor(() => expect(mockGroveBench.clearApiKey).toHaveBeenCalledWith(work.id, true));
  });

  it('offers Add account only on the agent that can add accounts', async () => {
    agentsStore.list = [claude];
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    expect(screen.queryByRole('button', { name: 'Add account' })).not.toBeInTheDocument();
  });
});

describe('SettingsPanel other agents (ACP)', () => {
  const type = (name: string, value: string) => fireEvent.input(screen.getByLabelText(name), { target: { value } });
  async function openForm() {
    agentsStore.list = [claude];
    await openAgentSection();
    await fireEvent.click((await screen.findByText('Other agents (ACP)', { selector: 'h4' })).closest('summary')!);
    await type('Agent name', 'Kiro');
    await type('Agent command', 'kiro-cli');
    await type('Agent arguments', 'acp');
  }

  it('saves an agent with its variables encrypted, a half-added one included, and shows only their names', async () => {
    mockGroveBench.sealSecret.mockImplementation((v: string) => Promise.resolve(`enc:${v.length}`));
    await openForm();
    await type('Variable name', 'KIRO_API_KEY');
    await type('Variable value', 'first');
    await fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    expect(await screen.findByRole('button', { name: 'Remove variable KIRO_API_KEY' })).toBeInTheDocument();
    expect(screen.getByLabelText('Variable value')).toHaveValue('');

    // The same name in another case replaces it, as Windows reads them alike.
    await type('Variable name', 'kiro_api_key');
    await type('Variable value', 'ksk-secret');
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));

    await waitFor(() => expect(lastSaved().acpAgents).toEqual([{ id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: ['acp'], env: { kiro_api_key: 'enc:10' } }]));
    expect(JSON.stringify(mockGroveBench.saveSettings.mock.calls)).not.toContain('ksk-secret');
    expect(screen.getByRole('list', { name: 'Other agents' })).toHaveTextContent('kiro-cli acp with kiro_api_key');
    expect(screen.queryByRole('list', { name: 'Variables to add' })).not.toBeInTheDocument();
  });

  it("shows the registry's variables with their values, and saves them encrypted with the agent", async () => {
    mockGroveBench.sealSecret.mockImplementation((v: string) => Promise.resolve(`enc:${v}`));
    mockGroveBench.listRegistryAgents.mockResolvedValue([{
      id: 'muse-code', name: 'Muse Code', version: '1', install: { download: 'https://example.com/m.zip' }, builtIn: false,
      launch: { command: '', program: 'muse.exe', args: ['acp'], env: { MUSE_EXPERIMENTAL_ACP: 'on', MUSE_EXTRA: '1' } },
    }]);
    await openForm();
    await fireEvent.click(await screen.findByRole('button', { name: /Muse Code/ }));
    await fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(screen.getByRole('list', { name: 'Variables to add' })).toHaveTextContent('MUSE_EXPERIMENTAL_ACP=on');
    await waitFor(() => expect(screen.getByLabelText('Agent command')).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Add agent' })).toBeDisabled();
    await fireEvent.click(screen.getByRole('button', { name: 'Remove variable MUSE_EXTRA' }));
    await type('Agent command', 'C:\\muse.exe');
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => expect(lastSaved().acpAgents).toEqual([
      { id: 'muse-code', name: 'Muse Code', command: 'C:\\muse.exe', args: ['acp'], env: { MUSE_EXPERIMENTAL_ACP: 'enc:on' } },
    ]));
  });

  it.each(['Agent name', 'Variable name', 'Variable value'])('counts one not added yet as typed: %s', async (field) => {
    await openForm();
    for (const name of ['Agent name', 'Agent command', 'Agent arguments']) await type(name, '');
    expect(typedInSettings()).toBe(false);
    await type(field, 'Kiro');
    expect(typedInSettings()).toBe(true);
  });

  it('refuses a name another agent has', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), acpAgents: [{ id: 'kiro', name: 'kiro', command: 'a', args: [] }] });
    await openForm();
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already an agent called Kiro');
    await type('Agent name', 'Claude Agent');
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('already an agent called Claude Agent'));
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();
  });

  it('changes an agent in place, keeping its id and variables, and gives a new one an id of its own', async () => {
    const saved = { id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: ['acp'], env: { K: 'enc:a' } };
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), acpAgents: [saved] });
    await openForm();
    await type('Agent name', 'Unfinished');
    await fireEvent.click(screen.getByRole('button', { name: 'Edit agent Kiro' }));
    expect(screen.getByLabelText('Agent command')).toHaveValue('kiro-cli');
    await type('Agent name', 'Work');
    await type('Agent command', '"C:\\My Files\\kiro.exe"');
    await fireEvent.click(screen.getByRole('button', { name: 'Save agent' }));
    const changed = { ...saved, name: 'Work', command: 'C:\\My Files\\kiro.exe' };
    await waitFor(() => expect(lastSaved().acpAgents).toEqual([changed]));

    // The name is free again, its id isn't.
    await type('Agent name', 'Kiro');
    await type('Agent command', 'kiro-cli');
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => expect(lastSaved().acpAgents).toEqual([changed, { id: 'kiro-2', name: 'Kiro', command: 'kiro-cli', args: [] }]));
  });

  it('keeps the agent in the form while a variable is not right, and says why', async () => {
    await openForm();
    await type('Variable name', 'MY-KEY');
    await type('Variable value', 'x');
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('only letters, digits and _');

    await type('Variable name', 'MY_KEY');
    mockGroveBench.sealSecret.mockRejectedValueOnce(new Error("Error invoking remote method 'credentials:seal': Error: This computer has no secure storage, so the value can't be saved."));
    await fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('no secure storage'));
    expect(screen.getByLabelText('Agent command')).toHaveValue('kiro-cli');
    expect(mockGroveBench.saveSettings).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel alpha agents', () => {
  const opencode = { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' as const };

  it('marks an alpha agent and keeps its settings behind an Enable box, off by default', async () => {
    agentsStore.list = [claude, opencode];
    await openAgentSection();

    const box = await screen.findByRole('checkbox', { name: 'Enable OpenCode' });
    expect(box).not.toBeChecked();
    const group = box.closest('section')!;
    expect(group).toHaveTextContent('Alpha');
    expect(group).toHaveTextContent('Still being tested');
    expect(screen.queryByRole('combobox', { name: 'OpenCode default model' })).not.toBeInTheDocument();
    // Other agents are not marked.
    expect(screen.getByRole('combobox', { name: 'Claude Agent default model' }).closest('section')).not.toHaveTextContent('Alpha');

    await fireEvent.click(box);
    await waitFor(() => expect(lastSaved().enabledAlphaAgents).toEqual(['opencode']));
    expect(await screen.findByRole('combobox', { name: 'OpenCode default model' })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('checkbox', { name: 'Enable OpenCode' }));
    await waitFor(() => expect(lastSaved().enabledAlphaAgents).toEqual([]));
  });

  it('says which version an agent is tested with, and when a newer major one is installed', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), enabledAlphaAgents: ['opencode'] });
    agentsStore.list = [claude, opencode];
    const withVersion = (version?: string) => {
      store.prerequisites = { git: { available: true }, agents: { opencode: { available: true, authenticated: true, authUnchecked: true, testedVersion: '1.18.33', ...(version ? { version } : {}) } } };
    };
    const before = store.prerequisites;
    try {
      withVersion('1.19.6');
      await openAgentSection();
      expect(await screen.findByText('Tested with OpenCode 1.18.33. You have 1.19.6.')).toBeInTheDocument();
      withVersion('2.7.0');
      expect(await screen.findByText(/OpenCode 2\.7\.0 is installed, but Grove Bench is tested with 1\.18\.33\. Threads may fail, or act without asking you first\. Use version 1 for now/)).toBeInTheDocument();
      withVersion();
      expect(await screen.findByText('Tested with OpenCode 1.18.33.')).toBeInTheDocument();
    } finally {
      store.prerequisites = before;
    }
  });

  it('is found by searching, but only when an agent is in alpha', async () => {
    agentsStore.list = [claude];
    await renderPanel();
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await fireEvent.input(search, { target: { value: 'alpha' } });
    expect(screen.queryByRole('button', { name: /Enable an alpha agent/ })).not.toBeInTheDocument();
    cleanup();

    agentsStore.list = [claude, opencode];
    await renderPanel();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'alpha' } });
    expect(screen.getByRole('button', { name: /Enable an alpha agent/ })).toBeInTheDocument();
  });

  it('doesn\'t claim a sign-in it couldn\'t check', async () => {
    agentsStore.list = [claude, opencode];
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), enabledAlphaAgents: ['opencode'] });
    store.prerequisites = {
      git: { available: true },
      agents: { opencode: { available: true, authenticated: true, authUnchecked: true, apiKey: { label: 'OpenRouter API key', helpUrl: 'https://example.com', saved: false, canStore: true } } },
    };
    try {
      await openAgentSection();
      const group = (await screen.findByRole('checkbox', { name: 'Enable OpenCode' })).closest('section')!;
      await waitFor(() => expect(group).toHaveTextContent('No key saved. OpenCode uses its own sign-in if you set one up in a terminal'));
      expect(group).not.toHaveTextContent('Signed in');
    } finally {
      store.prerequisites = null;
    }
  });
});

describe('SettingsPanel Claude sign-in', () => {
  const cliSignIn = { accountLabel: 'Claude plan', accountDetail: 'Pro, Max, Team or Enterprise', cliName: 'Claude Code', command: 'claude auth login', setupUrl: 'https://example.com' };
  const apiKey = { label: 'Anthropic API key', helpUrl: 'https://example.com', saved: false, canStore: true };
  const signedOut = { git: { available: true }, agents: { 'claude-code': { available: true, authenticated: false, authMethod: 'none', cliSignIn, apiKey } } };
  const signedIn = { git: { available: true }, agents: { 'claude-code': { available: true, authenticated: true, authMethod: 'claude.ai', email: 'me@example.com', cliSignIn, apiKey } } };

  afterEach(() => { store.prerequisites = null; });

  /** The Claude agent's group, folded or not. */
  function claudeGroup() {
    return screen.getByText('Claude Agent', { selector: 'h4' }).closest('section')!;
  }

  it('shows the state on the group, so it reads with the group folded', async () => {
    store.prerequisites = signedOut;
    settingsStore.folds.set('agent:claude-code', false);
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });

    expect(claudeGroup().querySelector('details')).not.toHaveAttribute('open');
    expect(within(claudeGroup()).getByTestId('sign-in-badge')).toHaveTextContent('Not signed in');
  });

  it('lays out the two ways in when signed out: the plan first, then a key', async () => {
    store.prerequisites = signedOut;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });

    const group = claudeGroup();
    expect(within(group).getByTestId('sign-in-state')).toHaveTextContent('Not signed in.');
    const plan = within(group).getByRole('region', { name: 'Sign in with Claude Code' });
    expect(plan).toHaveTextContent('Use your Claude plan (Pro, Max, Team or Enterprise)');
    expect(plan).toHaveTextContent('Run this in a terminal and sign in when it asks. Grove Bench checks again when you come back.');
    expect(within(plan).getByRole('group', { name: 'Sign-in command' })).toHaveTextContent('claude auth login');
    expect(within(group).getByLabelText('Or use your Anthropic API key')).toBeVisible();
  });

  it('checks with `claude auth status` (the core check) for Claude, which has no agent-started check', async () => {
    store.prerequisites = signedOut;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    await waitFor(() => expect(mockGroveBench.checkPrerequisites).toHaveBeenCalled());
    mockGroveBench.checkPrerequisites.mockClear();

    mockGroveBench.checkPrerequisites.mockResolvedValueOnce(signedOut);
    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Check sign-in' }));
    expect(await within(claudeGroup()).findByRole('alert')).toHaveTextContent('Still not signed in.');

    mockGroveBench.checkPrerequisites.mockResolvedValueOnce(signedIn);
    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Check sign-in' }));
    await waitFor(() => expect(within(claudeGroup()).getByTestId('sign-in-badge')).toHaveTextContent('Signed in'));
    expect(within(claudeGroup()).getByTestId('sign-in-state')).toHaveTextContent('Signed in as me@example.com via claude.ai.');
    expect(within(claudeGroup()).queryByRole('alert')).not.toBeInTheDocument();
    expect(mockGroveBench.checkAgentSignIn).not.toHaveBeenCalled();
  });

  it('folds the ways in away once signed in, under one line for switching', async () => {
    store.prerequisites = signedIn;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });

    const group = claudeGroup();
    expect(within(group).getByTestId('sign-in-badge')).toHaveTextContent('Signed in');
    expect(within(group).getByRole('group', { name: 'Sign-in command' })).not.toBeVisible();
    expect(within(group).getByLabelText('Or use your Anthropic API key')).not.toBeVisible();

    await fireEvent.click(within(group).getByText('Switch account or use an API key'));
    expect(within(group).getByRole('group', { name: 'Sign-in command' })).toBeVisible();
    expect(within(group).getByRole('region', { name: 'Sign in with Claude Code' })).toHaveTextContent('To use another account, run this in a terminal and sign in when it asks. Then click Check sign-in.');
  });

  it('checks again when the section opens and when the window comes back, only while signed out', async () => {
    store.prerequisites = signedOut;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    await waitFor(() => expect(mockGroveBench.checkPrerequisites).toHaveBeenCalledTimes(1));

    // The shared mock is typed without its callback.
    const [onFocus] = mockGroveBench.onWindowFocus.mock.calls.at(-1) as unknown as [() => void];
    mockGroveBench.checkPrerequisites.mockResolvedValueOnce(signedIn);
    onFocus();
    await waitFor(() => expect(within(claudeGroup()).getByTestId('sign-in-badge')).toHaveTextContent('Signed in'));
    expect(mockGroveBench.checkPrerequisites).toHaveBeenCalledTimes(2);

    // Signed in now: coming back to the window checks nothing.
    onFocus();
    expect(mockGroveBench.checkPrerequisites).toHaveBeenCalledTimes(2);
  });

  it('drops a failed check\'s message once the state moves on, and doesn\'t bring it back', async () => {
    store.prerequisites = signedOut;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });

    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Check sign-in' }));
    expect(await within(claudeGroup()).findByRole('alert')).toHaveTextContent('Still not signed in.');

    const keySaved = { git: { available: true }, agents: { 'claude-code': { ...signedOut.agents['claude-code'], apiKey: { ...apiKey, saved: true } } } };
    mockGroveBench.setApiKey.mockResolvedValueOnce(keySaved);
    await fireEvent.input(within(claudeGroup()).getByLabelText('Or use your Anthropic API key'), { target: { value: 'sk-test' } });
    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(within(claudeGroup()).getByTestId('sign-in-state')).toHaveTextContent('Using the saved API key.'));
    expect(within(claudeGroup()).queryByRole('alert')).not.toBeInTheDocument();

    mockGroveBench.clearApiKey.mockResolvedValueOnce(signedOut);
    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Remove saved key' }));
    await waitFor(() => expect(within(claudeGroup()).getByTestId('sign-in-state')).toHaveTextContent('Not signed in.'));
    expect(within(claudeGroup()).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when the check itself failed, not that the agent is still signed out', async () => {
    store.prerequisites = signedOut;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    await waitFor(() => expect(mockGroveBench.checkPrerequisites).toHaveBeenCalled());

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGroveBench.checkPrerequisites.mockRejectedValueOnce(new Error('The process host stopped.'));
    await fireEvent.click(within(claudeGroup()).getByRole('button', { name: 'Check sign-in' }));
    expect(await within(claudeGroup()).findByRole('alert')).toHaveTextContent("Couldn't check: The process host stopped. Try again.");
    consoleError.mockRestore();
  });

  it('opens the folded ways in when search goes to the key while signed in', async () => {
    store.prerequisites = signedIn;
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    const field = within(claudeGroup()).getByLabelText('Or use your Anthropic API key');
    expect(field).not.toBeVisible();

    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'api key' } });
    await fireEvent.click(await screen.findByRole('button', { name: /^Sign-in/ }));

    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toBeVisible();
  });

  it('shows a saved key in place of the CLI sign-in', async () => {
    store.prerequisites = { git: { available: true }, agents: { 'claude-code': { ...signedOut.agents['claude-code'], apiKey: { ...apiKey, saved: true } } } };
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });

    const group = claudeGroup();
    expect(within(group).getByTestId('sign-in-badge')).toHaveTextContent('API key');
    expect(within(group).getByTestId('sign-in-state')).toHaveTextContent('Using the saved API key.');
    expect(within(group).queryByRole('group', { name: 'Sign-in command' })).not.toBeInTheDocument();
    expect(within(group).getByLabelText('Anthropic API key')).toBeVisible();
    expect(group).toHaveTextContent('While saved, it is used instead of a CLI sign-in.');
  });

  it("doesn't say a saved key is used when it couldn't be checked", async () => {
    store.prerequisites = { git: { available: true }, agents: { 'claude-code': { ...signedOut.agents['claude-code'], apiKey: { ...apiKey, saved: true, unverified: true } } } };
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default model' });
    // Settings looks again when it opens: a thread may have found out more.
    await waitFor(() => expect(mockGroveBench.checkPrerequisites).toHaveBeenCalled());

    const group = claudeGroup();
    expect(within(group).getByTestId('sign-in-badge')).toHaveTextContent('Key not checked');
    expect(within(group).getByTestId('sign-in-state')).toHaveTextContent("An API key is saved, but Grove Bench couldn't check it yet.");
    expect(group).not.toHaveTextContent('it is used instead');
  });
});

describe('SettingsPanel agent groups', () => {
  const gemini: AgentSummary = { id: 'gemini', displayName: 'Gemini CLI', capabilities: {} };

  it('say when an agent with its own sign-in is signed out, with the command and a real check', async () => {
    agentsStore.list = [claude, gemini];
    const signedOut = {
      git: { available: true },
      agents: { gemini: {
        available: true, authenticated: false, authMessage: 'This client is no longer supported', signInCheckable: true,
        cliSignIn: { accountLabel: 'Google account', cliName: 'Gemini CLI', command: 'gemini', setupUrl: 'https://example.com' },
      } },
    };
    store.prerequisites = signedOut;
    mockGroveBench.checkAgentSignIn.mockResolvedValue(signedOut);
    try {
      await openAgentSection();
      await screen.findByRole('combobox', { name: 'Gemini CLI default model' });
      await fireEvent.click(fold('Gemini CLI').querySelector('summary')!);
      const group = fold('Gemini CLI');
      expect(within(group).getByTestId('sign-in-state')).toHaveTextContent('Not signed in (Gemini CLI said: This client is no longer supported).');
      expect(within(group).getByRole('group', { name: 'Sign-in command' })).toHaveTextContent('gemini');

      await fireEvent.click(within(group).getByRole('button', { name: 'Check sign-in' }));
      expect(mockGroveBench.checkAgentSignIn).toHaveBeenCalledWith('gemini');
      expect(await within(group).findByRole('alert')).toHaveTextContent('Still not signed in.');
    } finally {
      store.prerequisites = null;
    }
  });

  /** The fold an agent's settings sit in. */
  function fold(name: string) {
    return screen.getByText(name, { selector: 'h4' }).closest('details')!;
  }

  it('fold, with only the default agent open', async () => {
    agentsStore.list = [claude, gemini];
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Gemini CLI default model' });

    expect(fold('Claude Agent')).toHaveAttribute('open');
    expect(fold('Gemini CLI')).not.toHaveAttribute('open');
    expect(fold('All agents')).toHaveAttribute('open');
  });

  it('stay as left when you come back to the section', async () => {
    agentsStore.list = [claude, gemini];
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Gemini CLI default model' });

    await fireEvent.click(fold('Gemini CLI').querySelector('summary')!);
    await waitFor(() => expect(fold('Gemini CLI')).toHaveAttribute('open'));
    await new Promise((r) => setTimeout(r, 20));
    await openSection('General');
    await openSection('Agents');

    await screen.findByRole('combobox', { name: 'Gemini CLI default model' });
    expect(fold('Gemini CLI')).toHaveAttribute('open');
  });

  it('unfold when search goes to a setting in one', async () => {
    agentsStore.list = [gemini, claude];
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Gemini CLI default model' });
    fold('Claude Agent').open = false;

    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'default model' } });
    await fireEvent.click(await screen.findByRole('button', { name: /^Default model/ }));

    await waitFor(() => expect(fold('Gemini CLI')).toHaveAttribute('open'));
  });

  it('go to the open agent when search finds the same setting in each', async () => {
    agentsStore.list = [gemini, claude];
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Gemini CLI default model' });

    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'default model' } });
    await fireEvent.click(await screen.findByRole('button', { name: /^Default model/ }));

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Claude Agent default model' })).toHaveFocus());
    expect(fold('Gemini CLI')).not.toHaveAttribute('open');
  });
});

describe('SettingsPanel thinking summaries', () => {
  it('is offered only when an agent can show thinking summaries', async () => {
    await openAgentSection();
    await screen.findByRole('combobox', { name: 'Claude Agent default mode' });
    expect(screen.queryByText('Show thinking summaries')).not.toBeInTheDocument();
  });

  it('is one setting for all agents, on by default, and turns off from the checkbox', async () => {
    agentsStore.list = [{ ...claude, capabilities: { thinkingSummaries: true } }];
    await openAgentSection();

    const box = await screen.findByRole('checkbox', { name: 'Show thinking summaries' });
    expect(box).toBeChecked();
    await fireEvent.click(box);
    await waitFor(() => expect(lastSaved().showThinkingSummaries).toBe(false));
  });
});

describe('SettingsPanel system prompt', () => {
  const PROMPT = '## Style\n\n- Use **British** spelling';

  it('says which threads get a change to it, and to the response style', async () => {
    await openAgentSection();
    for (const id of ['system-prompt', 'response-style']) {
      expect(document.querySelector(`[data-setting="${id}"]`)).toHaveTextContent(/new threads\. An open thread gets a change from its next \/clear\./);
    }
  });

  it('shows its Markdown rendered in Preview, and the text again in Write', async () => {
    mockGroveBench.getSettings.mockResolvedValue({ ...settings(), defaultSystemPromptAppend: PROMPT });
    await openAgentSection();
    const views = screen.getByRole('radiogroup', { name: 'System prompt view' });

    await fireEvent.click(within(views).getByRole('radio', { name: 'Preview' }));

    const preview = await screen.findByRole('region', { name: 'System prompt append preview' });
    expect(within(preview).getByRole('heading', { name: 'Style' })).toBeInTheDocument();
    expect(within(preview).getByText('British').tagName).toBe('STRONG');
    expect(screen.queryByLabelText('System prompt append')).not.toBeInTheDocument();

    await fireEvent.click(within(views).getByRole('radio', { name: 'Write' }));
    expect(screen.getByLabelText('System prompt append')).toHaveValue(PROMPT);
  });

  it('opens in a larger editor that edits and saves the same setting', async () => {
    await openAgentSection();
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the system prompt' }));
    const editor = await screen.findByRole('dialog', { name: 'System prompt append' });

    await fireEvent.input(within(editor).getByRole('textbox'), { target: { value: PROMPT } });

    expect(screen.getByLabelText('System prompt append', { selector: '#settings-prompt' })).toHaveValue(PROMPT);
    await waitFor(() => expect(lastSaved().defaultSystemPromptAppend).toBe(PROMPT), { timeout: 2000 });

    await fireEvent.click(within(editor).getByRole('radio', { name: 'Preview' }));
    expect(within(editor).getByRole('heading', { name: 'Style' })).toBeInTheDocument();
  });

  it('is found by searching, with the cursor in its text box', async () => {
    await renderPanel();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'system prompt' } });

    await fireEvent.click(await screen.findByRole('button', { name: /System prompt append/ }));

    await waitFor(() => expect(screen.getByLabelText('System prompt append')).toHaveFocus());
  });

  it('closes on Escape and leaves Settings open', async () => {
    const { onclose } = await renderPanel();
    await openSection('Agents');
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the system prompt' }));
    const editor = await screen.findByRole('dialog', { name: 'System prompt append' });

    await fireEvent.keyDown(within(editor).getByRole('textbox'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'System prompt append' })).not.toBeInTheDocument());
    expect(onclose).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel MCP servers', () => {
  beforeEach(() => {
    agentsStore.list = [{ ...claude, capabilities: { mcpConfig: true } }];
    mcpConfigStore.loaded = false;
    mcpConfigStore.attempted = false;
    mcpConfigStore.servers = [];
    mcpConfigStore.error = null;
    mcpConfigStore.errorKind = null;
    mcpConfigStore.cwd = undefined;
    mcpConfigStore.adapterType = undefined;
  });

  afterEach(() => {
    mockGroveBench.mcpConfigList.mockResolvedValue({ servers: [] });
    mockGroveBench.mcpConfigAdd.mockResolvedValue(undefined);
  });

  it('does not retry a failed listing in a loop', async () => {
    mockGroveBench.mcpConfigList.mockRejectedValue(new Error('claude: command not found'));
    await renderPanel();

    await openSection('MCP servers');
    await waitFor(() => expect(mcpConfigStore.error).toMatch(/command not found/));
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));

    expect(mockGroveBench.mcpConfigList).toHaveBeenCalledTimes(1);
  });

  it("says when a project's servers are left out", async () => {
    mockGroveBench.mcpConfigList.mockResolvedValue({ servers: [], projectLeftOut: true });
    await renderPanel();
    await openSection('MCP servers');
    expect(await screen.findByText(/^Only your own servers are listed/)).toBeInTheDocument();
  });

  it('asks before removing a server', async () => {
    mockGroveBench.mcpConfigList.mockResolvedValue({ servers: [{ name: 'github', target: 'npx github-mcp', status: 'connected' }] });
    await renderPanel();
    await openSection('MCP servers');

    await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(mockGroveBench.mcpConfigRemove).not.toHaveBeenCalled();
    expect(screen.getByText('Remove github?')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus());
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    // The section names the agent it shows (the default one here).
    await waitFor(() => expect(mockGroveBench.mcpConfigRemove).toHaveBeenCalledWith('github', undefined, undefined, 'claude-code'));
  });

  it('asks where to remove a server from when it is set up in two places', async () => {
    mockGroveBench.mcpConfigList.mockResolvedValue({ servers: [{ name: 'same', target: 'npx same', status: 'not-checked', statusHint: 'Trust the folder first.' }] });
    mockGroveBench.mcpConfigRemove.mockResolvedValueOnce(['local', 'user']);
    await renderPanel();
    await openSection('MCP servers');
    expect(await screen.findByText('Trust the folder first.')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    const places = await screen.findByRole('group', { name: 'Where to remove same from' });
    await fireEvent.click(within(places).getByRole('button', { name: /^user$/i }));
    await waitFor(() => expect(mockGroveBench.mcpConfigRemove).toHaveBeenLastCalledWith('same', 'user', undefined, 'claude-code'));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Where to remove same from' })).toBeNull());
  });

  it("starts on an agent that can edit MCP config, not a default agent that can't", async () => {
    const gemini = { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} };
    agentsStore.list = [{ ...claude, capabilities: { mcpConfig: true } }, gemini];
    const saved = settingsStore.current;
    settingsStore.current = { ...saved, defaultAgent: 'gemini-cli' };
    try {
      await renderPanel();
      await openSection('MCP servers');
      await waitFor(() => expect(mockGroveBench.mcpConfigList).toHaveBeenCalledWith(undefined, 'claude-code'));
    } finally {
      settingsStore.current = saved;
    }
  });

  it('drops a pending Remove when the list changes', async () => {
    mockGroveBench.mcpConfigList.mockResolvedValue({ servers: [{ name: 'github', target: 'npx github-mcp', status: 'connected' }] });
    await renderPanel();
    await openSection('MCP servers');
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.getByText('Remove github?')).toBeInTheDocument();

    // Another project's list, with a server of the same name.
    await mcpConfigStore.showProject('C:/dev/other');

    await waitFor(() => expect(screen.queryByText('Remove github?')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  /** Open the Add server dialog from the section's top right. */
  async function openAddDialog() {
    await renderPanel();
    await openSection('MCP servers');
    await waitFor(() => expect(mcpConfigStore.attempted).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    return screen.findByRole('dialog', { name: 'Add MCP server' });
  }

  it('adds a server from a dialog, then closes it and says so', async () => {
    const dialog = await openAddDialog();

    await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'github' } });
    await fireEvent.input(within(dialog).getByLabelText('Command'), { target: { value: 'npx' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Add server' }));

    await waitFor(() => expect(mockGroveBench.mcpConfigAdd).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add MCP server' })).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Added github.');
  });

  it("says a server added to the project reaches threads once it is committed, not on a restart", async () => {
    const scopes = [{ value: 'project', label: 'Project', description: 'In .mcp.json' }];
    agentsStore.list = [{ ...claude, capabilities: { mcpConfig: true }, mcp: { controls: {}, config: { scopes, namePattern: '.', nameRule: '' } } } as never];
    mcpConfigStore.cwd = '/dev/app';
    const dialog = await openAddDialog();
    expect(dialog).not.toHaveTextContent('New and restarted threads pick it up');
    await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'github' } });
    await fireEvent.input(within(dialog).getByLabelText('Command'), { target: { value: 'npx' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(mockGroveBench.mcpConfigAdd).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', cwd: '/dev/app' }), 'claude-code'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Added github to the project\. Commit/), { timeout: 5000 });
    expect(screen.getByRole('status')).not.toHaveTextContent('Restart threads to connect');
  });

  it('shows a failed add in the dialog, and keeps it open', async () => {
    mockGroveBench.mcpConfigAdd.mockRejectedValue(new Error('name already exists'));
    const dialog = await openAddDialog();

    await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'github' } });
    await fireEvent.input(within(dialog).getByLabelText('Command'), { target: { value: 'npx' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Add server' }));

    expect(await within(dialog).findByText('name already exists')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('github');
  });

  it('starts the dialog empty again after Cancel', async () => {
    let dialog = await openAddDialog();
    await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'github' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add MCP server' })).not.toBeInTheDocument());

    await fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    dialog = await screen.findByRole('dialog', { name: 'Add MCP server' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('');
  });
});

describe('SettingsPanel plugins', () => {
  afterEach(() => {
    mockGroveBench.pluginList.mockResolvedValue({ installed: [], available: [] });
    // The store outlives the panel: a list one test loaded would still be
    // known when the next one's fails to load.
    Object.assign(pluginStore, { installed: [], available: [], error: null, failed: null, running: null });
  });

  it('asks before removing a plugin', async () => {
    mockGroveBench.pluginList.mockResolvedValue({
      installed: [{ id: 'lint@market', version: '1.0.0', scope: 'user', enabled: true }],
      available: [],
    } as never);
    await renderPanel();
    await openSection('Plugins');
    await waitFor(() => expect(pluginStore.installed).toHaveLength(1));

    await fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(mockGroveBench.pluginUninstall).not.toHaveBeenCalled();
    expect(screen.getByText('Remove lint?')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus());

    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mockGroveBench.pluginUninstall).toHaveBeenCalledWith('lint@market', { scope: 'user' }));
  });

  it("says so when it isn't known whether a project's plugin is on", async () => {
    mockGroveBench.pluginList.mockResolvedValue({
      installed: [{ id: 'lint@market', version: '1.0.0', scope: 'project', projectPath: '/gone/app' }], available: [],
    } as never);
    await renderPanel();
    await openSection('Plugins');
    expect(await screen.findByText('not checked')).toHaveAttribute('title', expect.stringMatching(/folder/));
    expect(screen.queryByText('disabled')).toBeNull();
  });

  it('lists one plugin in two places, and changes the one clicked', async () => {
    const copy = { id: 'lint@market', version: '1.0.0', enabled: true };
    mockGroveBench.pluginList.mockResolvedValue({
      installed: [{ ...copy, scope: 'user' }, { ...copy, scope: 'project', projectPath: '/dev/app' }, { id: 'flag@builtin', version: 'unknown', scope: 'user', enabled: true }],
      available: [],
    } as never);
    await renderPanel();
    await openSection('Plugins');
    const disable = await screen.findAllByRole('button', { name: 'Disable' });
    expect(disable).toHaveLength(3);
    // The one that comes with Claude Code can only be turned off.
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    expect(screen.queryByText('vunknown')).toBeNull();
    await fireEvent.click(disable[1]);
    await waitFor(() => expect(mockGroveBench.pluginDisable).toHaveBeenCalledWith('lint@market', { scope: 'project', projectPath: '/dev/app' }));
  });

  it('draws the first hundred to discover, once that is opened', async () => {
    const available = Array.from({ length: 250 }, (_, i) => ({ pluginId: `p${i}@m`, name: `plugin-${i}`, description: '', marketplaceName: 'm', version: '1' }));
    mockGroveBench.pluginList.mockResolvedValue({ installed: [], available } as never);
    await renderPanel();
    await openSection('Plugins');
    await waitFor(() => expect(pluginStore.available).toHaveLength(250));
    expect(document.querySelectorAll('[data-plugin]')).toHaveLength(0);
    await fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
    expect(await screen.findByText(/^Showing 100 of 250/)).toBeInTheDocument();
    expect(document.querySelectorAll('[data-plugin]')).toHaveLength(100);
  });

  it('keeps the keyboard on a plugin turned off, and moves on when one is removed', async () => {
    const plugin = (name: string, enabled = true) => ({ id: `${name}@market`, version: '1.0.0', scope: 'user', enabled });
    const list = (...installed: object[]) => mockGroveBench.pluginList.mockResolvedValue({ installed, available: [] } as never);
    list(plugin('fmt'), plugin('lint'));
    await renderPanel();
    await openSection('Plugins');
    const off = (await screen.findAllByRole('button', { name: 'Disable' }))[0];
    off.focus();
    list(plugin('fmt', false), plugin('lint'));
    await fireEvent.click(off);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enable' })).toHaveFocus());

    await fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    list(plugin('lint'));
    await fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Disable' })).toHaveFocus());
    expect(screen.queryByText('fmt')).toBeNull();
  });

  it("says the list didn't load, not that there are no plugins", async () => {
    mockGroveBench.pluginList.mockRejectedValue(new Error("Error invoking remote method 'plugin:list': Error: claude not found"));
    await renderPanel();
    await openSection('Plugins');
    expect(await screen.findByText("Couldn't load your plugins: claude not found")).toBeInTheDocument();
    expect(screen.queryByText(/No plugins installed yet/)).toBeNull();
    expect(screen.queryByRole('tab', { name: /Installed \(0\)/ })).toBeNull();

    mockGroveBench.pluginList.mockResolvedValue({ installed: [], available: [] });
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/No plugins installed yet/)).toBeInTheDocument();
  });

  it('says a plugin is installing, and on its card when that fails', async () => {
    const plugin = (name: string) => ({ pluginId: `${name}@market`, name, description: '', marketplaceName: 'market', version: '1.0.0' });
    mockGroveBench.pluginList.mockResolvedValue({ installed: [], available: [plugin('fmt'), plugin('lint')] } as never);
    let fail!: (e: Error) => void;
    mockGroveBench.pluginInstall.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    await renderPanel();
    await openSection('Plugins');
    await fireEvent.click(await screen.findByRole('tab', { name: 'Discover' }));
    await fireEvent.click((await screen.findAllByRole('button', { name: 'Install' }))[0]);
    expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByRole('button', { name: 'Install' })).toHaveLength(1);

    fail(new Error("Error invoking remote method 'plugin:install': Error: network down"));
    expect(await screen.findByRole('alert')).toHaveTextContent('network down');
    expect(screen.getAllByRole('button', { name: 'Install' })).toHaveLength(2);
  });
});
