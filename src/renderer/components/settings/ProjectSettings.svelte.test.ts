import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/svelte';
import { mockGroveBench } from '../../__mocks__/setup.js';
import { settingsStore } from '../../stores/settings.svelte.js';
import { store } from '../../stores/sessions.svelte.js';
import { agentsStore } from '../../stores/agents.svelte.js';
import { projectSettingsStore } from '../../stores/projectSettings.svelte.js';
import ProjectSettings from './ProjectSettings.svelte';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= vi.fn();

const MODE = { id: 'permissionMode', label: 'Permission mode', default: 'default', options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }] };
const saved = () => JSON.parse(JSON.stringify(settingsStore.draft.projectSettings)) as unknown;
const ongoto = vi.fn();

async function pick(trigger: HTMLElement, option: string) {
  trigger.focus();
  await fireEvent.keyDown(trigger, { key: 'Enter' });
  await fireEvent.pointerUp(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  store.repos = ['/api', '/web'];
  settingsStore.draft.projectSettings = {};
  settingsStore.draft.defaultBaseBranch = '';
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', isDefault: true, capabilities: {} }];
  agentsStore.loaded = true;
  mockGroveBench.getAdapterControls.mockResolvedValue([MODE]);
  mockGroveBench.listBranches.mockResolvedValue(['main', 'next']);
  mockGroveBench.projectCopyFiles.mockResolvedValue({ patterns: ['.env'], files: [], tracked: 0, more: false, unignored: [] });
  projectSettingsStore.pick('/api');
});
afterEach(() => {
  cleanup();
  store.repos = [];
  settingsStore.draft.projectSettings = {};
});

describe('Settings > Projects', () => {
  it("sets a project's base branch, warns about one it doesn't have, and an empty field goes back to the usual one", async () => {
    render(ProjectSettings, { ongoto });
    const input = screen.getByLabelText('Base branch');
    await waitFor(() => expect(input).toHaveAttribute('placeholder', 'main'));
    await fireEvent.input(input, { target: { value: 'nex' } });
    expect(await screen.findByText(/no branch called nex/)).toBeInTheDocument();
    await fireEvent.input(input, { target: { value: 'next' } });
    expect(screen.queryByText(/no branch called/)).toBeNull();
    expect(saved()).toEqual({ '/api': { baseBranch: 'next' } });

    await fireEvent.input(input, { target: { value: '' } });
    expect(saved()).toEqual({});
    settingsStore.draft.defaultBaseBranch = 'develop';
    await waitFor(() => expect(input).toHaveAttribute('placeholder', 'develop'));
  });

  it("sets a project's setup command, and an empty field runs none", async () => {
    render(ProjectSettings, { ongoto });
    const input = screen.getByLabelText('Setup command');
    await fireEvent.input(input, { target: { value: 'npm run build' } });
    expect(saved()).toEqual({ '/api': { setupCommand: 'npm run build' } });
    await fireEvent.input(input, { target: { value: '' } });
    expect(saved()).toEqual({});
  });

  it('keeps each project to its own', async () => {
    settingsStore.draft.projectSettings = { '/web': { baseBranch: 'next' } };
    render(ProjectSettings, { ongoto });
    expect(screen.getByLabelText('Base branch')).toHaveValue('');
    await pick(screen.getByRole('combobox', { name: 'Project' }), 'web');
    await waitFor(() => expect(screen.getByLabelText('Base branch')).toHaveValue('next'));
  });

  it('shows, changes and clears what was saved under the same folder in other letters', async () => {
    settingsStore.draft.projectSettings = { '/API': { baseBranch: 'next' } };
    render(ProjectSettings, { ongoto });
    const input = screen.getByLabelText('Base branch');
    expect(input).toHaveValue('next');
    await fireEvent.input(input, { target: { value: 'main' } });
    expect(saved()).toEqual({ '/API': { baseBranch: 'main' } });
    await fireEvent.input(input, { target: { value: '' } });
    expect(saved()).toEqual({});
  });

  it("sets an agent's mode here, naming the default it has otherwise", async () => {
    render(ProjectSettings, { ongoto });
    const mode = await screen.findByLabelText('Claude Agent');
    expect(mode).toHaveTextContent("Agent's default (Ask)");
    await pick(mode, 'Plan');
    expect(saved()).toEqual({ '/api': { permissionModes: { 'claude-code': 'plan' } } });
    await pick(mode, "Agent's default (Ask)");
    expect(saved()).toEqual({});
  });

  it("starts from Grove's list of files to copy, says what is copied, and can go back to it", async () => {
    mockGroveBench.projectCopyFiles.mockImplementation(async (_repo, patterns) => ({
      patterns: patterns ?? ['.env', '.npmrc'], files: patterns?.length === 0 ? [] : ['.env'], tracked: 0, more: false, unignored: [],
    }));
    render(ProjectSettings, { ongoto });
    const list = await screen.findByRole('list', { name: 'Files to copy' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent?.trim())).toEqual(['.env', '.npmrc']);
    expect(await screen.findByText(/Copied now:\s+\.env\./)).toBeInTheDocument();
    expect(saved()).toEqual({});

    const field = screen.getByLabelText('Files to copy', { selector: 'input' });
    await fireEvent.input(field, { target: { value: 'C:\\x\\.env' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use a path inside the project');
    await fireEvent.input(field, { target: { value: 'apps\\*\\.env' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(saved()).toEqual({ '/api': { copyFiles: ['.env', '.npmrc', 'apps/*/.env'] } });

    for (const name of ['.env', '.npmrc', 'apps/*/.env']) await fireEvent.click(screen.getByRole('button', { name: `Don't copy ${name}` }));
    // An empty list is the user's own: nothing, not Grove's.
    expect(saved()).toEqual({ '/api': { copyFiles: [] } });
    expect(await screen.findByText('Nothing is copied.')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: "Use Grove's list" }));
    expect(saved()).toEqual({});
  });

  it("offers the list only once Grove's is known, so adding to it can't drop it", async () => {
    let answer!: (found: Awaited<ReturnType<typeof window.groveBench.projectCopyFiles>>) => void;
    mockGroveBench.projectCopyFiles.mockImplementation((_repo, patterns) => (patterns
      ? Promise.resolve({ patterns, files: [], tracked: 0, more: false, unignored: [] })
      : new Promise((resolve) => { answer = resolve; })));
    render(ProjectSettings, { ongoto });
    await screen.findByLabelText('Claude Agent');
    expect(screen.queryByLabelText('Files to copy', { selector: 'input' })).toBeNull();

    // The files can't be looked for: the list is still Grove's.
    answer({ patterns: ['.env', '.npmrc'], files: [], tracked: 0, more: false, unignored: [], error: 'git was not found' });
    const field = await screen.findByLabelText('Files to copy', { selector: 'input' });
    expect(screen.getByText(/git was not found/)).toBeInTheDocument();
    await fireEvent.input(field, { target: { value: 'a.pem' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(saved()).toEqual({ '/api': { copyFiles: ['.env', '.npmrc', 'a.pem'] } });
  });

  it("warns about copied files git doesn't ignore", async () => {
    mockGroveBench.projectCopyFiles.mockResolvedValue({ patterns: ['.env', 'secrets.json'], files: ['.env', 'secrets.json'], tracked: 0, more: false, unignored: ['secrets.json'] });
    render(ProjectSettings, { ongoto });
    expect(await screen.findByText(/Git doesn't ignore secrets\.json, so it shows as a change/)).toBeInTheDocument();
  });

  it('has only the permission mode for a project without git', async () => {
    vi.spyOn(store, 'isFolderProject').mockReturnValue(true);
    render(ProjectSettings, { ongoto });
    expect(await screen.findByLabelText('Claude Agent')).toBeInTheDocument();
    expect(screen.getByText(/isn't a git repository/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Base branch')).toBeNull();
    expect(screen.queryByLabelText('Files to copy')).toBeNull();
    vi.restoreAllMocks();
  });
});
