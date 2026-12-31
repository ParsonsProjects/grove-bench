import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import type { ThreadDiskUsage } from '../../shared/types.js';
import { diskSpaceStore } from '../stores/diskSpace.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import DiskSpaceDialog from './DiskSpaceDialog.svelte';

const MB = 1024 * 1024;
const api = vi.mocked(window.groveBench);
let sizes: Record<string, ThreadDiskUsage | null>;

const add = (id: string, status: 'running' | 'stopped', direct = false) =>
  store.addSession({ id, branch: id, repoPath: '/repo/app', status, direct, createdAt: 1, lastActiveAt: 1 }, false);
const packages = (mb: number): ThreadDiskUsage => ({ bytes: (mb + 1) * MB, refilled: [{ path: 'node_modules', bytes: mb * MB }] });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-disk-row="${id}"]`)!;
const box = (id: string) => row(id).querySelector<HTMLElement>('[role="checkbox"]')!;
const deleteButton = () => screen.getByRole('button', { name: /^Delet/ });

async function open() {
  diskSpaceStore.show();
  render(DiskSpaceDialog);
  await waitFor(() => expect(screen.getByTestId('disk-total').textContent).not.toContain('Measuring'));
}

beforeEach(() => {
  store.sessions = [];
  store.activeSessionId = null;
  add('small', 'stopped');
  add('big', 'stopped');
  add('open', 'running');
  add('shared', 'stopped');
  add('in-project', 'stopped', true);
  sizes = { small: packages(10), big: packages(300), open: packages(50), shared: null };
  api.threadDiskUsage.mockReset().mockImplementation(async (id) => sizes[id]);
  api.freeThreadSpace.mockReset().mockImplementation(async (id) => {
    sizes[id] = { bytes: MB, refilled: [] };
    return { failed: [] };
  });
});

afterEach(() => {
  cleanup();
  diskSpaceStore.hide();
  store.sessions = [];
});

describe('DiskSpaceDialog', () => {
  it('lists the threads with a worktree of their own, largest first', async () => {
    await open();
    expect([...document.querySelectorAll('[data-disk-row]')].map((r) => r.getAttribute('data-disk-row'))).toEqual(['big', 'open', 'small']);
    expect(screen.getByTestId('disk-total')).toHaveTextContent('3 threads take 363.0 MB');
    expect(row('big')).toHaveTextContent('300.0 MB in node_modules');
    expect(api.threadDiskUsage).not.toHaveBeenCalledWith('in-project');
  });

  it('deletes only from the closed threads ticked, and says what that freed', async () => {
    await open();
    expect(box('open')).toBeDisabled();
    expect(row('open')).toHaveTextContent('still open');
    expect(deleteButton()).toBeDisabled();

    await fireEvent.click(screen.getByRole('button', { name: 'Select all closed (2)' }));
    await fireEvent.click(box('small'));
    expect(deleteButton()).toHaveTextContent('Delete 300.0 MB from 1 thread');
    await fireEvent.click(deleteButton());

    await waitFor(() => expect(screen.getByTestId('disk-total')).toHaveTextContent('300.0 MB freed'));
    expect(api.freeThreadSpace.mock.calls).toEqual([['big']]);
    expect(row('big')).toHaveTextContent('no packages or caches');
  });

  it('goes on after a thread that fails, and says why', async () => {
    api.freeThreadSpace.mockImplementationOnce(async () => { throw new Error('The thread is open. Close it first.'); })
      .mockImplementationOnce(async () => ({ failed: ['node_modules'] }));
    await open();
    await fireEvent.click(screen.getByRole('button', { name: 'Select all closed (2)' }));
    await fireEvent.click(deleteButton());
    await waitFor(() => expect(diskSpaceStore.freeing.size).toBe(0));
    flushSync();
    expect(row('small')).toHaveTextContent('The thread is open. Close it first.');
    expect(row('big')).toHaveTextContent('In use, so not deleted: node_modules');
    expect(screen.getByTestId('disk-total')).not.toHaveTextContent('freed');
  });

  it('says so when a thread could not be measured', async () => {
    api.threadDiskUsage.mockImplementation(async (id) => { if (id === 'big') throw new Error('no'); return sizes[id]; });
    await open();
    expect(row('big')).toHaveTextContent("couldn't be measured");
    expect(box('big')).toBeDisabled();
  });
});
