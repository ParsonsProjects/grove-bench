import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, waitFor, screen } from '@testing-library/svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
import GitOpsDialog from './GitOpsDialog.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import type { CommitEntry } from '../../shared/types.js';

const SID = 'gitops-session';
const commit = (sha: string, subject: string): CommitEntry => ({ sha, shortSha: sha, subject });

beforeEach(() => {
  vi.clearAllMocks();
  store.sessions = [];
  messageStore.isRunning = {};
});
afterEach(() => cleanup());

async function openCherryPick() {
  render(GitOpsDialog, { sessionId: SID, onclose: () => {}, initialMode: 'cherry-pick' });
  const source = await screen.findByLabelText<HTMLInputElement>('Pick from branch');
  // The last one is the run button; the first is the mode tab.
  const button = () => screen.getAllByRole('button', { name: 'Cherry-pick' }).at(-1)!;
  return { source, button };
}

describe('GitOpsDialog', () => {
  it("says why when git can't say what the base is, and fills in no guess", async () => {
    mockGroveBench.getDefaultBranch.mockRejectedValueOnce(new Error('git was still reading'));
    render(GitOpsDialog, { sessionId: SID, onclose: () => {} });
    expect(await screen.findByText('git was still reading')).toBeInTheDocument();
    expect(screen.getByLabelText('Rebase onto')).toHaveValue('');
  });
});

describe('GitOpsDialog cherry-pick', () => {
  it('disables Cherry-pick once the branch field is cleared', async () => {
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first')]);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');
    expect(button()).toBeEnabled();

    await fireEvent.input(source, { target: { value: '' } });

    expect(button()).toBeDisabled();
  });

  it('keeps the keyboard while it runs, and goes to Close once there is nothing left to pick', async () => {
    let finish!: (v: { success: boolean }) => void;
    mockGroveBench.gitCherryPick.mockReturnValueOnce(new Promise((r) => { finish = r; }) as never);
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first')]);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');
    const run = button();
    run.focus();
    await fireEvent.click(run);
    expect(run).toBeEnabled();
    expect(run).toHaveAttribute('aria-busy', 'true');
    expect(run).toHaveFocus();

    finish({ success: true });
    await waitFor(() => expect(screen.getByText('Close', { selector: '[data-slot="button"]' })).toHaveFocus());
  });

  it('keeps the list for the latest branch typed when an older reply lands last', async () => {
    let finishOld: ((v: CommitEntry[]) => void) | undefined;
    mockGroveBench.gitLogCommits.mockImplementation(((_sid: string, from: string) =>
      from === 'fe'
        ? new Promise<CommitEntry[]>((res) => { finishOld = res; })
        : Promise.resolve([commit('new1', 'from feature')])) as never);
    const { source } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'fe' } });
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('from feature');

    finishOld!([commit('old1', 'from fe')]);
    await waitFor(() => expect(screen.queryByText('Loading commits…')).toBeNull());

    expect(screen.queryByText('from fe')).toBeNull();
    expect(screen.getByText('from feature')).toBeInTheDocument();
  });

  it('moves the selection to the next commit after a pick', async () => {
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first'), commit('s2', 'second')]);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');

    await fireEvent.click(button());
    await waitFor(() => expect(screen.queryByText('first')).toBeNull());
    await fireEvent.click(button());

    expect(mockGroveBench.gitCherryPick.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['s1', 's2']);
  });
});

describe('GitOpsDialog while an agent works in the checkout', () => {
  it('disables Run while a conversation sharing the checkout is mid-turn, and enables it after', async () => {
    mockGroveBench.getCheckoutSharers.mockResolvedValue([SID, 'attached']);
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first')]);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');
    expect(button()).toBeEnabled();

    messageStore.setIsRunning('attached', true);
    await waitFor(() => expect(button()).toBeDisabled());
    expect(screen.getByRole('status')).toHaveTextContent('An agent is working in this checkout');

    messageStore.setIsRunning('attached', false);
    await waitFor(() => expect(button()).toBeEnabled());
  });

  it('waits for a background agent working in the checkout', async () => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/repo', status: 'running' }] as any;
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first')]);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');
    expect(button()).toBeEnabled();

    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    try {
      await waitFor(() => expect(button()).toBeDisabled());
      expect(screen.getByRole('status')).toHaveTextContent('An agent is working in this checkout. Wait for it to finish');
    } finally {
      backgroundTaskStore.destroy(SID);
    }
    await waitFor(() => expect(button()).toBeEnabled());
  });

  it('ignores conversations working in other checkouts', async () => {
    mockGroveBench.gitLogCommits.mockResolvedValue([commit('s1', 'first')]);
    messageStore.setIsRunning('elsewhere', true);
    const { source, button } = await openCherryPick();
    await fireEvent.input(source, { target: { value: 'feature' } });
    await screen.findByText('first');

    expect(button()).toBeEnabled();
  });
});
