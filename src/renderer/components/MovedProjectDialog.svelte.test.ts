import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

import MovedProjectDialog from './MovedProjectDialog.svelte';
import { addProjectStore } from '../stores/addProject.svelte.js';
import { movedProjectStore } from '../stores/movedProject.svelte.js';
import { store } from '../stores/sessions.svelte.js';

const api = window.groveBench;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.addRepo).mockResolvedValue({ kind: 'git', path: 'C:\\new\\api' });
  vi.mocked(api.leftBehind).mockResolvedValue({ from: 'C:\\old\\api', notes: 12, followUps: 1, settings: false });
});

afterEach(() => {
  cleanup();
  movedProjectStore.ask = null;
  store.repos = [];
  store.clearError();
  vi.mocked(api.addRepo).mockResolvedValue(null);
  vi.mocked(api.leftBehind).mockResolvedValue(null);
});

describe('MovedProjectDialog', () => {
  it('asks after a project is added, with the old path and what it has, and brings it over', async () => {
    render(MovedProjectDialog);
    await addProjectStore.addFolder();
    const dialog = await screen.findByRole('dialog');
    expect(api.leftBehind).toHaveBeenCalledWith('C:\\new\\api');
    expect(dialog).toHaveTextContent('C:\\old\\api');
    expect(dialog).toHaveTextContent('12 memory files and 1 follow-up are still here');
    await fireEvent.click(screen.getByRole('button', { name: 'Bring over' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.bringOver).toHaveBeenCalledWith('C:\\old\\api', 'C:\\new\\api');
  });

  it('names its own settings too', async () => {
    vi.mocked(api.leftBehind).mockResolvedValue({ from: 'C:\\old\\api', notes: 1, followUps: 2, settings: true });
    render(MovedProjectDialog);
    await addProjectStore.addFolder();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('its 1 memory file, 2 follow-ups and own settings are still here');
    expect(dialog).toHaveTextContent('bring its memory, follow-ups and settings over');
  });

  it('names only what there is, and moves nothing on Not now', async () => {
    vi.mocked(api.leftBehind).mockResolvedValue({ from: 'C:\\old\\api', notes: 1, followUps: 0, settings: false });
    render(MovedProjectDialog);
    await addProjectStore.addFolder();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('its 1 memory file is still here');
    expect(dialog).not.toHaveTextContent('follow-up');
    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.bringOver).not.toHaveBeenCalled();
  });

  it('stays open with the reason when it fails, to try again', async () => {
    vi.mocked(api.bringOver).mockRejectedValueOnce(new Error("Error invoking remote method 'repo:bringOver': Error: Couldn't move it."));
    render(MovedProjectDialog);
    await addProjectStore.addFolder();
    await fireEvent.click(await screen.findByRole('button', { name: 'Bring over' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't move it.");
    await fireEvent.click(screen.getByRole('button', { name: 'Bring over' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('adds the project without a word when there is nothing, or looking failed', async () => {
    render(MovedProjectDialog);
    vi.mocked(api.leftBehind).mockResolvedValueOnce(null);
    await addProjectStore.addFolder();
    vi.mocked(api.leftBehind).mockRejectedValueOnce(new Error('locked'));
    await addProjectStore.addFolder();
    expect(store.repos).toEqual(['C:\\new\\api']);
    expect(store.error).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
