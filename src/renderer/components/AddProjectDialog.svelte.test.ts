import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';

import AddProjectDialog from './AddProjectDialog.svelte';
import AddProjectToast from './AddProjectToast.svelte';
import { addProjectStore } from '../stores/addProject.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { movedProjectStore } from '../stores/movedProject.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { ClonedProject } from '../../shared/types.js';
import { NO_GIT_IDENTITY, type CloneProgress } from '../../shared/new-project.js';

const api = window.groveBench;

/** A clone that ends when the test says. */
function heldClone() {
  let resolve!: (project: ClonedProject | null) => void;
  let reject!: (e: Error) => void;
  let progress!: (p: CloneProgress) => void;
  vi.mocked(api.onCloneProgress).mockImplementationOnce((callback) => { progress = callback; return () => {}; });
  vi.mocked(api.cloneProject).mockImplementationOnce(() => new Promise((res, rej) => { resolve = res; reject = rej; }));
  return { end: (p: ClonedProject | null) => resolve(p), fail: (why: string) => reject(new Error(`Error invoking remote method 'repo:clone': Error: ${why}`)), progress: (p: CloneProgress) => progress(p) };
}

/** As App mounts them: the dialog while a view is set, the toast always. */
async function open(view: 'choose' | 'clone' | 'new' = 'choose') {
  addProjectStore.show(view);
  await waitFor(() => expect(addProjectStore.parent).not.toBe(''));
  render(AddProjectToast);
  return render(AddProjectDialog);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (label: string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  cleanup();
  Object.assign(addProjectStore, { view: null, cloning: null, failed: null, added: null, parent: '' });
  movedProjectStore.ask = null;
  store.repos = [];
  store.prerequisites = null;
  store.clearError();
});

describe('A folder on this computer', () => {
  it('goes to the folder picker, and adds a git repository as a git project', async () => {
    vi.mocked(api.addRepo).mockResolvedValueOnce({ kind: 'git', path: '/repo/new' });
    store.setMissingProject('/repo/new', true);
    await open();
    await fireEvent.click(button(/^A folder on this computer/));
    await waitFor(() => expect(store.repos).toEqual(['/repo/new']));
    expect(store.isFolderProject('/repo/new')).toBe(false);
    // Its folder was gone when Grove Bench started.
    expect(store.isMissingProject('/repo/new')).toBe(false);
    expect(addProjectStore.view).toBeNull();
  });

  it('adds one that is not a repository straight away, as a plain folder', async () => {
    vi.mocked(api.addRepo).mockResolvedValueOnce({ kind: 'folder', path: 'C:\\notes' });
    await addProjectStore.addFolder();
    expect(store.isFolderProject('C:\\notes')).toBe(true);
    store.setFolderProject('C:\\notes', false);
  });

  it('lists the threads a removed project still had, and asks for none when it is listed already', async () => {
    vi.mocked(api.addRepo).mockResolvedValue({ kind: 'git', path: '/repo/back' });
    vi.mocked(api.listWorktrees).mockResolvedValueOnce([{ id: 'kept', path: '/wt/kept', branch: 'feat', repoPath: '/repo/back', createdAt: 1 }]);
    try {
      await addProjectStore.addFolder();
      await waitFor(() => expect(store.sessions.map((s) => s.id)).toEqual(['kept']));
      await addProjectStore.addFolder();
      expect(api.listWorktrees).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(api.addRepo).mockReset();
      store.sessions = [];
    }
  });

  it('says why a picked folder could not be added', async () => {
    vi.mocked(api.addRepo).mockRejectedValueOnce(new Error("Error invoking remote method 'repo:select': Error: C:\\app\\.git is inside a .git folder."));
    await addProjectStore.addFolder();
    expect(store.error).toBe('C:\\app\\.git is inside a .git folder.');
    expect(store.repos).toEqual([]);
  });
});

it('offers only a folder without git, and says why', async () => {
  store.prerequisites = { git: { available: false }, agents: {} };
  await open();
  expect(button(/^Clone a repository/)).toBeDisabled();
  expect(button(/^A new project/)).toBeDisabled();
  expect(button(/^A folder on this computer/)).toBeEnabled();
  expect(screen.getByText(/Git isn't installed/)).toBeInTheDocument();
});

describe('Cloning', () => {
  it('names the folder after the address until the user does', async () => {
    await open();
    await fireEvent.click(button(/^Clone a repository/));
    expect(button('Clone')).toBeDisabled();
    await type('Address', 'sveltejs/svelte');
    expect(screen.getByLabelText('Folder name')).toHaveValue('svelte');
    expect(screen.getByTestId('project-where')).toHaveTextContent('Makes /code/svelte');
    await type('Folder name', 'mine');
    await type('Address', 'sveltejs/kit');
    expect(screen.getByLabelText('Folder name')).toHaveValue('mine');
    expect(button('Clone')).toBeEnabled();
    await type('Address', 'not an address');
    expect(screen.getByText("That isn't an address git can clone.")).toBeInTheDocument();
    expect(button('Clone')).toBeDisabled();
  });

  it('shows how far it is, with the keyboard off Stop, then adds the project', async () => {
    const clone = heldClone();
    await open('clone');
    await type('Address', 'sveltejs/svelte');
    await fireEvent.submit(screen.getByLabelText('Address').closest('form')!);
    expect(api.cloneProject).toHaveBeenCalledWith({ address: 'sveltejs/svelte', parent: '/code', name: 'svelte' });
    expect(screen.getByTestId('clone-progress')).toHaveTextContent('Connecting');
    expect(button('Stop')).not.toHaveFocus();
    clone.progress({ text: 'Receiving objects: 45%', percent: 45 });
    await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '45'));
    clone.end({ kind: 'git', path: '/code/svelte' });
    await waitFor(() => expect(store.repos).toEqual(['/code/svelte']));
    expect(addProjectStore.view).toBeNull();
    const started = vi.spyOn(draftStore, 'open').mockImplementation(() => {});
    await fireEvent.click(button('Start a thread'));
    expect(started).toHaveBeenCalledWith('/code/svelte');
    started.mockRestore();
  });

  it('carries on with the dialog closed, and offers what the project left behind in its toast', async () => {
    const clone = heldClone();
    vi.mocked(api.leftBehind).mockResolvedValueOnce({ from: '/old/svelte', notes: 2, followUps: 0, settings: false });
    const { unmount } = await open('clone');
    await type('Address', 'sveltejs/svelte');
    await fireEvent.click(button('Clone'));
    addProjectStore.close();
    unmount();
    clone.progress({ text: 'Receiving objects: 45%, 1.20 MiB, 3.00 MiB/s', percent: 45 });
    await waitFor(() => expect(screen.getByTestId('clone-toast')).toHaveTextContent('Receiving objects: 45%, 1.20 MiB'));
    await fireEvent.click(button('Stop'));
    expect(api.stopClone).toHaveBeenCalledOnce();
    // It had just finished.
    clone.end({ kind: 'git', path: '/code/svelte' });
    const more = await screen.findByRole('button', { name: 'Did it move?' });
    // No dialog takes the keyboard by itself.
    expect(movedProjectStore.ask).toBeNull();
    await fireEvent.click(more);
    expect(movedProjectStore.ask).toEqual({ from: '/old/svelte', notes: 2, followUps: 0, settings: false, repoPath: '/code/svelte' });
  });

  it('says why it failed, and keeps the form to try again', async () => {
    const clone = heldClone();
    await open('clone');
    await type('Address', 'sveltejs/svelt');
    await fireEvent.click(button('Clone'));
    clone.fail('Repository not found.');
    expect(await screen.findByRole('alert')).toHaveTextContent('Repository not found.');
    expect(screen.getByLabelText('Address')).toHaveValue('sveltejs/svelt');
    // The name was never typed, so it goes on following the address.
    await type('Address', 'sveltejs/svelte');
    expect(screen.getByLabelText('Folder name')).toHaveValue('svelte');
    // Read in the dialog, so closing it brings no toast.
    addProjectStore.close();
    expect(addProjectStore.failed).toBeNull();
  });

  it('keeps a failed clone apart from the new project being filled in', async () => {
    const clone = heldClone();
    await open('clone');
    await type('Address', 'sveltejs/svelte');
    await fireEvent.click(button('Clone'));
    addProjectStore.show('new');
    await waitFor(() => expect(screen.getByLabelText('Folder name')).toHaveValue(''));
    await type('Folder name', 'fresh');
    clone.fail('The network went away.');
    await waitFor(() => expect(screen.getByTestId('clone-toast')).toHaveTextContent("Couldn't clone svelte"));
    expect(screen.getByLabelText('Folder name')).toHaveValue('fresh');
    await fireEvent.click(button('Try again'));
    expect(screen.getByLabelText('Address')).toHaveValue('sveltejs/svelte');
    expect(screen.getByLabelText('Folder name')).toHaveValue('svelte');
  });

  it('adds nothing when it was stopped', async () => {
    const clone = heldClone();
    await open('clone');
    await type('Address', 'sveltejs/svelte');
    await fireEvent.click(button('Clone'));
    clone.end(null);
    await waitFor(() => expect(addProjectStore.cloning).toBeNull());
    expect(store.repos).toEqual([]);
    expect(addProjectStore.failed).toBeNull();
  });

  it('says which files are missing from one git could not write whole', async () => {
    vi.mocked(api.cloneProject).mockResolvedValueOnce({ kind: 'git', path: '/code/svelte', warning: "Cloned, but git couldn't write all of its files:\nerror: invalid path 'aux.c'" });
    await open('clone');
    await type('Address', 'sveltejs/svelte');
    await fireEvent.click(button('Clone'));
    expect(await screen.findByTestId('project-added-toast')).toHaveTextContent("invalid path 'aux.c'");
    expect(store.repos).toEqual(['/code/svelte']);
  });
});

describe('A new project', () => {
  it('is made in the folder picked', async () => {
    vi.mocked(api.pickProjectParent).mockResolvedValueOnce('D:\\work\\');
    await open('new');
    await fireEvent.click(button('Browse…'));
    await type('Folder name', 'fresh');
    expect(screen.getByTestId('project-where')).toHaveTextContent('Makes D:\\work\\fresh');
    await fireEvent.click(button('Create'));
    expect(api.createProject).toHaveBeenCalledWith({ parent: 'D:\\work\\', name: 'fresh' });
    await waitFor(() => expect(addProjectStore.view).toBeNull());
    expect(store.repos).toHaveLength(1);
  });

  it('shows how to set a name and email when git has none', async () => {
    vi.mocked(api.createProject).mockRejectedValueOnce(new Error(`Error invoking remote method 'repo:create': Error: ${NO_GIT_IDENTITY}`));
    await open('new');
    await type('Folder name', 'fresh');
    await fireEvent.click(button('Create'));
    expect(await screen.findByText(/Git doesn't have your name and email/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(NO_GIT_IDENTITY);
  });

  it('says what is wrong with a name', async () => {
    await open('new');
    await type('Folder name', 'a:b');
    expect(screen.getByText(/A folder name can't contain/)).toBeInTheDocument();
    expect(button('Create')).toBeDisabled();
  });
});
