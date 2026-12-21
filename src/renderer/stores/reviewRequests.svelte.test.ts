import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { reviewRequestsStore } from './reviewRequests.svelte.js';
import { store } from './sessions.svelte.js';
import type { OpenPrSummary } from '../../shared/types.js';

const pr = (number: number): OpenPrSummary => ({
  number, title: `PR ${number}`, headRefName: `b${number}`, author: 'sam', isDraft: false, isCrossRepository: false, url: '',
});
const list = mockGroveBench.listReviewRequests;

let repos: string[];

beforeEach(() => {
  vi.useFakeTimers();
  repos = ['/a', '/b'];
  reviewRequestsStore.byRepo = {};
  list.mockReset();
  list.mockImplementation(async (repo: string) => (repo === '/a' ? [pr(1)] : [pr(2)]));
});

afterEach(() => {
  reviewRequestsStore.stop();
  store.setFolderProject('/b', false);
  vi.useRealTimers();
});

describe('reviewRequestsStore', () => {
  it('waits a little after launch, then lists every project, one at a time', async () => {
    reviewRequestsStore.start(() => repos);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(list.mock.calls.map((c) => c[0])).toEqual(['/a', '/b']);
    expect(reviewRequestsStore.byRepo).toEqual({ '/a': [pr(1)], '/b': [pr(2)] });
  });

  it('looks again every five minutes', async () => {
    reviewRequestsStore.start(() => repos);
    await vi.advanceTimersByTimeAsync(15_000);
    list.mockClear();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps a project's last list when gh fails for it, and drops a removed project", async () => {
    reviewRequestsStore.start(() => repos);
    await reviewRequestsStore.refresh();
    list.mockImplementation(async (repo: string) => {
      if (repo === '/a') throw new Error('GitHub is unreachable');
      return [];
    });
    await reviewRequestsStore.refresh();
    expect(reviewRequestsStore.byRepo).toEqual({ '/a': [pr(1)], '/b': [] });
    repos = ['/b'];
    await reviewRequestsStore.refresh();
    expect(reviewRequestsStore.byRepo).toEqual({ '/b': [] });
  });

  it("doesn't ask about a folder project (no git)", async () => {
    store.setFolderProject('/b', true);
    reviewRequestsStore.start(() => repos);
    await reviewRequestsStore.refresh();
    expect(list.mock.calls.map((c) => c[0])).toEqual(['/a']);
  });

  it("doesn't look while the window is hidden", async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      reviewRequestsStore.start(() => repos);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(list).not.toHaveBeenCalled();
    } finally {
      hidden.mockRestore();
    }
  });

  it('stops looking once stopped', async () => {
    reviewRequestsStore.start(() => repos);
    reviewRequestsStore.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(list).not.toHaveBeenCalled();
  });

  it('keeps the fold for next time', () => {
    const folded = reviewRequestsStore.folded;
    reviewRequestsStore.toggleFold();
    expect(reviewRequestsStore.folded).toBe(!folded);
    expect(localStorage.getItem('grove-review-requests-folded')).toBe(folded ? '0' : '1');
    reviewRequestsStore.toggleFold();
  });
});
