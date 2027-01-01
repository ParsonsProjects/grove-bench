import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import DraftStartPicker from './DraftStartPicker.svelte';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import type { OpenPrSummary } from '../../shared/types.js';

const pr = (over: Partial<OpenPrSummary>): OpenPrSummary => ({
  number: 1, title: 'A PR', headRefName: 'feat/a', author: 'sam', isDraft: false, isCrossRepository: false, url: '', ...over,
});

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  vi.clearAllMocks();
  store.repos = ['/repo/one'];
  store.sessions = [{ id: 'old', branch: 'taken', repoPath: '/repo/one', status: 'running' }];
  store.activeSessionId = null;
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: { permissionModes: true }, isDefault: true }];
  agentsStore.loaded = true;
  mockGroveBench.getAdapterControls.mockResolvedValue([
    { id: 'permissionMode', label: 'Mode', default: 'default', options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }] },
  ]);
  mockGroveBench.listBranches.mockResolvedValue(['main', 'feat/a', 'fix/b', 'taken']);
  mockGroveBench.listOpenPrs.mockResolvedValue([
    pr({ number: 7, title: 'Add login', headRefName: 'feat/a' }),
    pr({ number: 8, title: 'From a fork', headRefName: 'patch-1', isCrossRepository: true }),
  ]);
  draftStore.discard();
  draftStore.open('/repo/one');
  await settle();
  store.activeSessionId = null;
});

afterEach(() => {
  cleanup();
  draftStore.discard();
  store.repos = [];
  store.sessions = [];
  agentsStore.list = [];
  agentsStore.loaded = false;
});

async function openExisting() {
  render(DraftStartPicker, { onclose: vi.fn() });
  await fireEvent.click(screen.getByRole('button', { name: 'Branch or PR' }));
}

describe('DraftStartPicker', () => {
  it('lists branches checked out already apart, greyed out, saying where', async () => {
    mockGroveBench.listCheckedOutBranches.mockResolvedValueOnce({
      main: '/repo/one/', taken: '/worktrees/old', 'fix/b': '/elsewhere/hotfix',
    });
    await openExisting();
    expect(await screen.findByText('Checked out already')).toBeInTheDocument();
    const main = screen.getByRole('button', { name: /^main/ });
    expect(main).toBeDisabled();
    expect(main).toHaveTextContent('checked out in the project folder');
    expect(screen.getByRole('button', { name: /^taken/ })).toHaveTextContent('used by another thread');
    expect(screen.getByRole('button', { name: /^fix\/b/ })).toHaveTextContent('checked out at /elsewhere/hotfix');
    await fireEvent.click(main);
    expect(draftStore.draft?.start.kind).toBe('new');
  });

  it("offers the branch a thread in the project folder was on, once the folder has left it", async () => {
    store.sessions = [{ id: 'old', branch: 'taken', repoPath: '/repo/one', status: 'stopped', direct: true }];
    mockGroveBench.listCheckedOutBranches.mockResolvedValueOnce({ main: '/repo/one' });
    await openExisting();
    expect(await screen.findByRole('button', { name: 'taken' })).toBeEnabled();
  });

  it('lists two pull requests from one branch that is checked out', async () => {
    mockGroveBench.listOpenPrs.mockResolvedValue([
      pr({ number: 7, title: 'To main', headRefName: 'taken' }), pr({ number: 9, title: 'To next', headRefName: 'taken' }),
    ]);
    await openExisting();
    expect(await screen.findByRole('button', { name: /#7 To main/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /#9 To next/ })).toBeDisabled();
  });

  it('lists open PRs and the branches not already covered or in use', async () => {
    await openExisting();
    expect(await screen.findByRole('button', { name: /#7 Add login/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /From a fork/ })).not.toBeInTheDocument();
    expect(screen.getByText(/1 pull request from a fork is/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'fix/b' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'feat/a' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'taken' })).not.toBeInTheDocument();
  });

  it('picks a PR, keeping the default mode', async () => {
    const onclose = vi.fn();
    render(DraftStartPicker, { onclose });
    await fireEvent.click(screen.getByRole('button', { name: 'Branch or PR' }));
    await fireEvent.click(await screen.findByRole('button', { name: /#7 Add login/ }));
    expect(draftStore.draft?.start).toEqual({ kind: 'existing', branch: 'feat/a', pr: { number: 7, title: 'Add login' } });
    expect(draftStore.controlValue('permissionMode')).toBe('default');
    expect(onclose).toHaveBeenCalled();
  });

  it('filters by search', async () => {
    await openExisting();
    await screen.findByRole('button', { name: /#7 Add login/ });
    await fireEvent.input(screen.getByLabelText('Search pull requests and branches'), { target: { value: 'fix' } });
    expect(screen.queryByRole('button', { name: /#7 Add login/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'fix/b' })).toBeInTheDocument();
  });

  it('keeps listing branches when PRs cannot be listed', async () => {
    mockGroveBench.listOpenPrs.mockRejectedValue(new Error('gh not signed in'));
    await openExisting();
    expect(await screen.findByText(/Pull requests could not be listed/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'feat/a' })).toBeInTheDocument();
  });

  it('sets a branch name and base for a new branch', async () => {
    render(DraftStartPicker, { onclose: vi.fn() });
    await fireEvent.input(screen.getByLabelText('Branch name'), { target: { value: 'feat/API-12' } });
    await fireEvent.input(screen.getByLabelText('Base branch'), { target: { value: 'develop' } });
    expect(draftStore.draft?.start).toEqual({ kind: 'new', branchName: 'feat/API-12', baseBranch: 'develop' });
  });

  it('switches to the project folder', async () => {
    render(DraftStartPicker, { onclose: vi.fn() });
    await fireEvent.click(screen.getByRole('button', { name: 'Project folder' }));
    await waitFor(() => expect(draftStore.draft?.start).toEqual({ kind: 'folder' }));
  });

  describe('base branch suggestions', () => {
    async function openBase(typed = '') {
      render(DraftStartPicker, { onclose: vi.fn() });
      const box = screen.getByLabelText('Base branch');
      box.focus();
      await fireEvent.input(box, { target: { value: typed } });
      await screen.findByRole('listbox', { name: 'Branches' });
      return box;
    }

    it('are picked with the arrows and Enter', async () => {
      const box = await openBase();
      expect(box).toHaveAttribute('role', 'combobox');
      expect(box).not.toHaveAttribute('aria-activedescendant');
      await fireEvent.keyDown(box, { key: 'ArrowDown' });
      await fireEvent.keyDown(box, { key: 'ArrowDown' });
      const second = screen.getAllByRole('option')[1];
      expect(second).toHaveAttribute('aria-selected', 'true');
      expect(box).toHaveAttribute('aria-activedescendant', second.id);
      const name = second.textContent!.trim();
      await fireEvent.keyDown(box, { key: 'Enter' });
      expect(box).toHaveValue(name);
      expect(box).toHaveFocus();
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('leave what was typed on Enter with none picked', async () => {
      const box = await openBase('fix');
      await fireEvent.keyDown(box, { key: 'Enter' });
      expect(box).toHaveValue('fix');
    });

    it('close on Escape, which goes no further, and when the box loses the keyboard', async () => {
      const box = await openBase();
      const outer = vi.fn();
      document.body.addEventListener('keydown', outer);
      await fireEvent.keyDown(box, { key: 'Escape' });
      document.body.removeEventListener('keydown', outer);
      expect(outer).not.toHaveBeenCalled();
      expect(screen.queryByRole('listbox')).toBeNull();

      await fireEvent.keyDown(box, { key: 'ArrowDown' });
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      screen.getByLabelText('Branch name').focus();
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    });
  });
});
