import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';

import ReviewRequests from './ReviewRequests.svelte';
import { reviewRequestsStore } from '../stores/reviewRequests.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { ReviewRequest } from '../../shared/types.js';

const pr = (number: number, extra: Partial<ReviewRequest> = {}): ReviewRequest => ({
  number, title: `PR ${number}`, headRefName: `b${number}`, author: 'sam', isDraft: false, isCrossRepository: false,
  url: `https://github.com/o/r/pull/${number}`, ...extra,
});

beforeEach(() => {
  store.repos = ['/repo-a'];
  store.sessions = [];
  store.activeSessionId = null;
  reviewRequestsStore.byRepo = {};
  if (reviewRequestsStore.folded) reviewRequestsStore.toggleFold();
  draftStore.discard();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  draftStore.discard();
  store.repos = [];
});

describe('ReviewRequests', () => {
  it('is hidden while nothing asks you for a review', () => {
    reviewRequestsStore.byRepo = { '/repo-a': [] };
    render(ReviewRequests);
    expect(screen.queryByRole('region', { name: 'Waiting for my review' })).toBeNull();
  });

  it('lists the requests with a count, and leaves out a PR that has a thread', () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7, { title: 'Fix login', isDraft: true }), pr(8)] };
    store.sessions = [{ id: 's1', repoPath: '/repo-a', branch: 'b8', status: 'running' } as never];
    render(ReviewRequests);
    const section = screen.getByRole('region', { name: 'Waiting for my review' });
    expect(section).toHaveTextContent(/Waiting for my review\s*1/);
    expect(section).toHaveTextContent('#7 Fix login');
    expect(section).toHaveTextContent('sam · draft');
    expect(screen.queryByRole('button', { name: 'Review #8' })).toBeNull();
  });

  it('Review opens the draft on the PR branch with the review prompt, unsent', async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7, { title: 'Fix login' })] };
    render(ReviewRequests);
    await fireEvent.click(screen.getByRole('button', { name: 'Review #7' }));
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo-a', start: { kind: 'existing', branch: 'b7' } });
    expect(draftStore.draft?.text).toMatch(/^Review pull request #7, titled "Fix login"/);
  });

  it("says why when you're already writing a thread", async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7)] };
    draftStore.open('/repo-a');
    draftStore.setText('my own words');
    render(ReviewRequests);
    await fireEvent.click(screen.getByRole('button', { name: 'Review #7' }));
    expect(draftStore.draft?.text).toBe('my own words');
    expect(screen.getByText(/You're already writing a new thread/)).toBeInTheDocument();
  });

  it('opens the PR on GitHub from its number', async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7)] };
    render(ReviewRequests);
    await fireEvent.click(screen.getByRole('button', { name: '#7' }));
    expect(mockGroveBench.openExternal).toHaveBeenCalledWith('https://github.com/o/r/pull/7');
  });

  it('offers a closed thread on the branch instead of a new one, and opens it', async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7, { checkedOutAt: '/wt/s1' })] };
    store.sessions = [{ id: 's1', repoPath: '/repo-a', branch: 'b7', status: 'stopped' } as never];
    render(ReviewRequests);
    expect(screen.queryByRole('button', { name: 'Review #7' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Open the thread for #7' }));
    expect(store.activeSessionId).toBe('s1');
    expect(draftStore.draft).toBeNull();
  });

  it('says where a branch is checked out, with no Review', () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7, { checkedOutAt: '/repo-a' })] };
    render(ReviewRequests);
    expect(screen.getByText(/checked out in the project folder/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review #7' })).toBeNull();
  });

  it('counts fork PRs it can not list', () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(9, { isCrossRepository: true })] };
    render(ReviewRequests);
    expect(screen.getByText(/1 pull request from a fork is not listed yet/)).toBeInTheDocument();
  });

  it('folds to its heading', async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7)] };
    render(ReviewRequests);
    await fireEvent.click(screen.getByRole('button', { name: /^Waiting for my review/ }));
    expect(screen.queryByRole('button', { name: 'Review #7' })).toBeNull();
    reviewRequestsStore.toggleFold();
  });

  it('gives the keyboard to the message box when it opens a closed thread, as its line goes', async () => {
    reviewRequestsStore.byRepo = { '/repo-a': [pr(7)] };
    store.sessions = [{ id: 's7', repoPath: '/repo-a', branch: 'b7', status: 'stopped' } as never];
    render(ReviewRequests);
    await fireEvent.click(screen.getByRole('button', { name: 'Open the thread for #7' }));
    expect(store.activeSessionId).toBe('s7');
    expect(store.messageBoxFocus).toBe('s7');
    store.messageBoxFocus = null;
  });
});
