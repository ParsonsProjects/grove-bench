import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import PublishDialog from './PublishDialog.svelte';
import PrPanel from './PrPanel.svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { prStore } from '../stores/pr.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { GitSyncStatus } from '../../shared/types.js';

const ID = 's-publish';
const OTHER = 's-other';
const LOCAL: GitSyncStatus = { upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' };
const PUBLISHED: GitSyncStatus = { upstream: null, ahead: 0, behind: 0 };

const onclose = vi.fn();
const button = (name: string | RegExp) => screen.getByRole('button', { name });
async function open() {
  render(PublishDialog, { id: ID, onclose });
  await waitFor(() => expect(button('Publish')).toBeEnabled());
}

beforeEach(async () => {
  store.sessions = [ID, OTHER].map((id) => ({ id, branch: `feat-${id}`, repoPath: 'C:/code/My app', status: 'running', agentType: 'claude-code' }));
  store.prerequisites = { gh: { available: true } } as typeof store.prerequisites;
  mockGroveBench.getGitSyncStatus.mockResolvedValue(LOCAL);
  await Promise.all([prStore.readPosition(ID), prStore.readPosition(OTHER)]);
  onclose.mockClear();
  mockGroveBench.publishProject.mockClear();
});
afterEach(() => {
  cleanup();
  for (const id of [ID, OTHER]) prStore.clear(id);
  mockGroveBench.getGitSyncStatus.mockReset();
  mockGroveBench.getGitSyncStatus.mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
  store.sessions = [];
  store.prerequisites = null;
});

describe('PublishDialog', () => {
  it("publishes privately under the account, with the folder's name, and reads every thread of the project again", async () => {
    await open();
    expect(screen.getByLabelText('Repository name')).toHaveValue('My-app');
    await waitFor(() => expect(screen.getByLabelText('Repository name')).toHaveFocus());
    expect(screen.getByTestId('publish-who')).toHaveTextContent('Only people with access');
    mockGroveBench.getGitSyncStatus.mockResolvedValue(PUBLISHED);
    await fireEvent.click(button('Publish'));
    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(mockGroveBench.publishProject).toHaveBeenCalledWith(ID, { owner: 'me', name: 'My-app', private: true, description: '' });
    expect(prStore.getSync(ID).unpublished).toBeUndefined();
    expect(prStore.getSync(OTHER).unpublished).toBeUndefined();
  });

  it('warns what public means, and sends it', async () => {
    await open();
    await fireEvent.click(screen.getByRole('radio', { name: 'Public' }));
    expect(screen.getByTestId('publish-who')).toHaveTextContent('Anyone can see the code and every past commit');
    await fireEvent.click(button('Publish'));
    await waitFor(() => expect(mockGroveBench.publishProject).toHaveBeenCalledWith(ID, expect.objectContaining({ private: false })));
  });

  it('refuses a name GitHub would, and says why', async () => {
    await open();
    await fireEvent.input(screen.getByLabelText('Repository name'), { target: { value: 'my app' } });
    expect(screen.getByText(/can only have letters/)).toBeInTheDocument();
    expect(button('Publish')).toBeDisabled();
  });

  it('stays open with the reason when GitHub refuses', async () => {
    await open();
    mockGroveBench.publishProject.mockRejectedValueOnce(new Error("Error invoking remote method 'publish:project': Error: There is already a repository called me/My-app. Pick another name."));
    await fireEvent.click(button('Publish'));
    expect(await screen.findByText('There is already a repository called me/My-app. Pick another name.')).toBeInTheDocument();
    expect(onclose).not.toHaveBeenCalled();
    expect(button('Publish')).toBeEnabled();
  });

  it("can't publish until gh answers, and tries again when asked", async () => {
    mockGroveBench.getPublishChoices.mockRejectedValueOnce(new Error('To get started with GitHub CLI, please run:  gh auth login'));
    render(PublishDialog, { id: ID, onclose });
    expect(await screen.findByText(/gh auth login/)).toBeInTheDocument();
    expect(button('Publish')).toBeDisabled();
    await fireEvent.click(button('Try again'));
    await waitFor(() => expect(button('Publish')).toBeEnabled());
    expect(screen.queryByText(/gh auth login/)).toBeNull();
  });
});

describe('the Branch tab of a project with no remote', () => {
  it('offers to publish it, and no push or pull request', async () => {
    render(PrPanel, { props: { sessionId: ID } });
    await fireEvent.click(button('Publish to GitHub…'));
    expect(prStore.publishingFor).toBe(ID);
    expect(screen.queryByRole('button', { name: /^Push|Create PR/ })).toBeNull();
  });

  it('keeps a push that failed after the repository was made, and offers the base branch again', async () => {
    mockGroveBench.publishProject.mockResolvedValueOnce({ url: 'https://github.com/me/app', pushError: 'could not read Username' });
    mockGroveBench.getGitSyncStatus.mockResolvedValue({ ...PUBLISHED, unpublished: 'empty' });
    await prStore.publish(ID, { owner: 'me', name: 'app', private: true });
    render(PrPanel, { props: { sessionId: ID } });
    expect(screen.getByTestId('push-error')).toHaveTextContent('could not read Username');

    mockGroveBench.getGitSyncStatus.mockResolvedValue(PUBLISHED);
    await fireEvent.click(button('Push base branch'));
    await waitFor(() => expect(screen.queryByTestId('push-error')).toBeNull());
    expect(mockGroveBench.pushBaseBranch).toHaveBeenCalledWith(ID);
    expect(await screen.findByRole('button', { name: /Create PR with agent/ })).toBeInTheDocument();
  });
});
