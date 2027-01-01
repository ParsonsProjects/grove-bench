import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import TrashedThreadsToast from './TrashedThreadsToast.svelte';
import { formatDayTime } from '../lib/message-dates.js';
import { TRASH_RETENTION_MS, type TrashedThread } from '../../shared/types.js';

const shownAt = Date.UTC(2026, 11, 1, 12);
const trashed = (name: string, more: Partial<TrashedThread> = {}): TrashedThread =>
  ({ name, repoPath: '/work/shop', path: `/data/.trash/${name}`, shownAt, ...more });

// jsdom has no Web Animations; the toast flies in and out with them (as CleanupToast's test).
const realAnimate = Element.prototype.animate;
let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => {
  vi.clearAllMocks();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  Element.prototype.animate = vi.fn(() => {
    const animation = { onfinish: null as (() => void) | null, cancel() {}, finish() {}, currentTime: 0 };
    setTimeout(() => animation.onfinish?.());
    return animation as unknown as Animation;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.animate = realAnimate;
  mockGroveBench.trashedThreadsShown.mockResolvedValue([]);
  mockGroveBench.getTrashedThreads.mockResolvedValue([]);
});

describe('TrashedThreadsToast', () => {
  it('shows nothing when no thread went', async () => {
    render(TrashedThreadsToast);
    await waitFor(() => expect(mockGroveBench.trashedThreadsShown).toHaveBeenCalled());
    expect(screen.queryByTestId('trashed-threads-toast')).toBeNull();
  });

  it('names the threads once each, and says until when their files are kept', async () => {
    // One thread's own worktree and its linked project's.
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login'), trashed('Fix login', { path: '/data/.trash/2' }), trashed('Tidy up')]);
    render(TrashedThreadsToast);

    const toast = await screen.findByTestId('trashed-threads-toast');
    expect(toast).toHaveTextContent('2 threads lost their worktrees');
    expect(toast).toHaveTextContent('Git in shop no longer lists them');
    expect(toast).toHaveTextContent('Threads: Fix login and Tidy up.');
    expect(toast).toHaveTextContent(`the files are deleted after ${formatDayTime(shownAt + TRASH_RETENTION_MS)}.`);
    await fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(mockGroveBench.openTrashedThreads).toHaveBeenCalled();
    expect(mockGroveBench.dismissTrashedThreads).not.toHaveBeenCalled();
  });

  it('says where the commits are of threads whose folders were deleted, with no folder to open', async () => {
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login', { path: undefined, branch: 'feat-a' })]);
    const { unmount } = render(TrashedThreadsToast);
    const toast = await screen.findByTestId('trashed-threads-toast');
    expect(toast).toHaveTextContent('1 thread lost its worktree');
    expect(toast).toHaveTextContent('The worktree folder of this thread was deleted outside Grove Bench, so it was removed: Fix login (its commits are on feat-a in shop).');
    expect(toast).not.toHaveTextContent('the files are deleted');
    expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
    unmount();

    // With others whose files are in the trash.
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login', { path: undefined }), trashed('Tidy up')]);
    render(TrashedThreadsToast);
    expect(await screen.findByText('2 threads lost their worktrees')).toBeInTheDocument();
    expect(screen.getByTestId('trashed-threads-toast')).toHaveTextContent('Thread: Tidy up.');
    expect(screen.getByTestId('trashed-threads-toast')).toHaveTextContent('Fix login in shop.');
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeInTheDocument();
  });

  it("doesn't say a thread is gone when only its worktree of a linked project is", async () => {
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login', { repoPath: '/work/billing', linked: true })]);
    const { unmount } = render(TrashedThreadsToast);
    const toast = await screen.findByTestId('trashed-threads-toast');
    expect(toast).toHaveTextContent("A linked project's worktree is in the trash");
    expect(toast).toHaveTextContent('as it may hold work: billing in Fix login. The thread itself is still there.');
    expect(toast).toHaveTextContent(`the files are deleted after ${formatDayTime(shownAt + TRASH_RETENTION_MS)}.`);
    expect(toast).not.toHaveTextContent('lost its worktree');
    expect(toast).not.toHaveTextContent('no longer lists');
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeInTheDocument();
    unmount();

    // With one that did go.
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login', { repoPath: '/work/billing', linked: true }), trashed('Tidy up')]);
    render(TrashedThreadsToast);
    expect(await screen.findByText('1 thread lost its worktree')).toBeInTheDocument();
    expect(screen.getByTestId('trashed-threads-toast')).toHaveTextContent('Git in shop no longer lists it');
    expect(screen.getByTestId('trashed-threads-toast')).toHaveTextContent('Thread: Tidy up.');
  });

  // The week the files are kept starts when the notice is seen.
  it('counts as shown only once the window can be seen', async () => {
    visibility = 'hidden';
    mockGroveBench.getTrashedThreads.mockResolvedValue([trashed('Fix login', { shownAt: undefined })]);
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login')]);
    render(TrashedThreadsToast);
    expect(await screen.findByTestId('trashed-threads-toast')).toHaveTextContent('the files are deleted in a week.');
    expect(mockGroveBench.trashedThreadsShown).not.toHaveBeenCalled();

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mockGroveBench.trashedThreadsShown).toHaveBeenCalled());
  });

  it('shows threads that go while the app runs, and closes for good', async () => {
    render(TrashedThreadsToast);
    await waitFor(() => expect(mockGroveBench.onTrashedThreadsChanged).toHaveBeenCalled());
    mockGroveBench.trashedThreadsShown.mockResolvedValue([trashed('Fix login')]);
    mockGroveBench.onTrashedThreadsChanged.mock.calls[0][0]();

    expect(await screen.findByTestId('trashed-threads-toast')).toHaveTextContent('1 thread lost its worktree');
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mockGroveBench.dismissTrashedThreads).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('trashed-threads-toast')).toBeNull());
  });
});
