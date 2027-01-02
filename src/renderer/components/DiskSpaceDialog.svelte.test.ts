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
const packages = (mb: number): ThreadDiskUsage => ({ bytes: (mb + 1) * MB, refilled: [{ path: 'node_modules', bytes: mb * MB }], partial: false, sharers: [] });
const empty: ThreadDiskUsage = { bytes: MB, refilled: [], partial: false, sharers: [] };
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
    sizes[id] = empty;
    return { inUse: [], pending: [] };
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

  it('leaves the rows where they are while it deletes', async () => {
    const order = () => [...document.querySelectorAll('[data-disk-row]')].map((r) => r.getAttribute('data-disk-row'));
    let done = () => {};
    api.freeThreadSpace.mockImplementation(() => new Promise((resolve) => { done = () => resolve({ inUse: [], pending: [] }); }));
    await open();
    await fireEvent.click(box('big'));
    await fireEvent.click(deleteButton());
    expect(deleteButton()).toHaveTextContent('Deleting…');
    expect(order()).toEqual(['big', 'open', 'small']);
    // One started meanwhile goes last, measured or not.
    sizes.new = packages(900);
    add('new', 'running');
    flushSync();
    expect(order()).toEqual(['big', 'open', 'small', 'new']);
    await waitFor(() => expect(row('new')).toHaveTextContent('900.0 MB in node_modules'), { timeout: 5000 });
    expect(order()).toEqual(['big', 'open', 'small', 'new']);
    done();
    await waitFor(() => expect(order()).toEqual(['new', 'big', 'open', 'small']), { timeout: 5000 });
  });

  it('goes on after a thread that fails, and says why', async () => {
    api.freeThreadSpace.mockImplementationOnce(async () => { throw new Error('The thread is open. Close it first.'); })
      .mockImplementationOnce(async () => ({ inUse: [{ path: 'node_modules' }], pending: [] }));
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

  it('measures a thread started while it is open', async () => {
    await open();
    sizes.late = packages(20);
    add('late', 'running');
    await waitFor(() => expect(row('late')).toHaveTextContent('20.0 MB in node_modules'));
    expect(screen.getByTestId('disk-total')).toHaveTextContent('4 threads take');
    expect(api.threadDiskUsage.mock.calls.filter(([id]) => id === 'big')).toHaveLength(1);
  });

  it("doesn't offer a closed thread that another open one works in", async () => {
    sizes.big = { ...packages(300), sharers: ['open'] };
    sizes.small = { ...packages(10), sharers: ['shared'] };
    await open();
    expect(row('big')).toHaveTextContent('another thread is open in it');
    expect(box('big')).toBeDisabled();
    expect(box('small')).toBeEnabled();
  });

  it("doesn't count a folder that is still on disk as freed", async () => {
    sizes.big = { ...packages(300), refilled: [{ path: 'node_modules', bytes: 200 * MB }, { path: 'node_modules', repoPath: '/repo/web', bytes: 100 * MB }] };
    api.freeThreadSpace.mockImplementation(async (id) => {
      sizes[id] = empty;
      return { inUse: [], pending: [{ path: 'node_modules', repoPath: '/repo/web' }] };
    });
    await open();
    await fireEvent.click(box('big'));
    await fireEvent.click(deleteButton());
    await waitFor(() => expect(screen.getByTestId('disk-total')).toHaveTextContent('200.0 MB freed'));
    expect(row('big')).toHaveTextContent('tries again later: web/node_modules');
  });

  it("leaves a run's threads to it when opened again meanwhile", async () => {
    let finish = () => {};
    api.freeThreadSpace.mockImplementation((id) => new Promise((resolve) => {
      finish = () => { sizes[id] = empty; resolve({ inUse: [], pending: [] }); };
    }));
    await open();
    await fireEvent.click(box('big'));
    await fireEvent.click(deleteButton());
    diskSpaceStore.hide();
    cleanup();
    api.threadDiskUsage.mockClear();

    await open();
    expect(row('big')).toHaveTextContent('deleting');
    expect(api.threadDiskUsage).not.toHaveBeenCalledWith('big');
    finish();
    await waitFor(() => expect(screen.getByTestId('disk-total')).toHaveTextContent('300.0 MB freed'));
    expect(row('big')).toHaveTextContent('no packages or caches');
  });

  it("says when git couldn't list a worktree's packages", async () => {
    sizes.big = { ...empty, partial: true };
    await open();
    expect(row('big')).toHaveTextContent("couldn't look for packages");
  });
});
