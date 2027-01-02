import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';

import { prStore, prActionError, updateBranchNote } from './pr.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { messageStore } from './messages.svelte.js';
import { windowBack, windowLeft } from '../lib/looking-at.js';
import { settingsStore } from './settings.svelte.js';
import { gitStatusStore } from './gitStatus.svelte.js';
import { checkoutId } from '../../shared/checkout-id.js';
import type { GitStatusResult, PrInfo, PrReviewComment, SessionStatus } from '../../shared/types.js';
import { NOT_ON_GITHUB } from '../../shared/github-links.js';
import { CI_RERUN_UNANSWERED } from '../../shared/ci-log.js';

const SID = 'pr-test-session';

function pr(over: Partial<PrInfo> = {}): PrInfo {
  return {
    number: 7,
    url: 'https://example.com/pull/7',
    state: 'OPEN',
    headSha: 'sha-1',
    checks: { total: 1, passed: 1, failed: 0, pending: 0 },
    failingChecks: [],
    commentSignature: [],
    ...over,
  };
}

function setStatus(status: SessionStatus) {
  sessionStore.sessions = [{ id: SID, branch: 'feat/x', repoPath: 'C:/repo', status }];
}

/** Refresh with one or more PRs (primary first, as main sorts them). */
async function refreshWith(...prs: PrInfo[]) {
  mockGroveBench.getPrs.mockResolvedValue(prs);
  await prStore.refresh(SID, true);
}

beforeEach(() => {
  // Reset, not cleared: that keeps the answers the last test gave the bridge.
  vi.resetAllMocks();
  prStore.clear(SID);
  // One left running would have the next test's turns wait.
  messageStore.destroySession(SID);
  sessionStore.needsAttention = {};
  sessionStore.activeSessionId = null;
});

describe('PR actions', () => {
  beforeEach(() => {
    setStatus('running');
    localStorage.clear();
  });

  it("merges the commit the confirm showed, remembers the project's method, and refetches", async () => {
    await refreshWith(pr({ headSha: 'def5678', headRefName: 'feat/x' }));
    expect(prStore.mergeMethod(SID, ['merge', 'rebase'])).toBe('merge');
    mockGroveBench.mergePr.mockResolvedValueOnce({ merged: true, branchDeleted: true });

    // The store has a newer head by now: the confirm's commit is what goes.
    await prStore.mergePr(SID, { method: 'rebase', headSha: 'abc1234', deleteBranch: true });

    expect(mockGroveBench.mergePr).toHaveBeenCalledWith(SID, { number: 7, url: 'https://example.com/pull/7', method: 'rebase', headSha: 'abc1234', deleteBranch: true }, 'feat/x');
    expect(prStore.mergeMethod(SID, ['squash', 'merge', 'rebase'])).toBe('rebase');
    // Not allowed any more: the first the repository allows.
    expect(prStore.mergeMethod(SID, ['squash'])).toBe('squash');
    expect(prStore.branchDeleted(SID)).toBe(true);
    expect(mockGroveBench.getPrs).toHaveBeenCalledTimes(2);
  });

  it('names the threads working now when it updates the branch, for main to check against', async () => {
    await refreshWith(pr({ headRefName: 'feat/x' }));
    messageStore.setIsRunning(SID, true);
    await prStore.updateBranch(SID, true);
    expect(mockGroveBench.updatePrBranch).toHaveBeenLastCalledWith(SID, { number: 7, url: 'https://example.com/pull/7' }, true, 'feat/x', [SID]);
    messageStore.setIsRunning(SID, false);
    await prStore.updateBranch(SID, false);
    expect(mockGroveBench.updatePrBranch).toHaveBeenLastCalledWith(SID, { number: 7, url: 'https://example.com/pull/7' }, false, 'feat/x', []);
  });

  it('words what became of the thread\'s copy, and errors without the IPC wrapper', () => {
    expect(updateBranchNote({ pulled: true })).toBeNull();
    expect(updateBranchNote({ pulled: false, skipped: 'busy' })).toMatch(/agent is working/);
    expect(updateBranchNote({ pulled: false, skipped: 'other-branch' })).toMatch(/another branch/);
    expect(updateBranchNote({ pulled: false, skipped: 'diverged' })).toMatch(/doesn't match/);
    expect(updateBranchNote({ pulled: false, skipped: 'not-yet' })).toMatch(/hadn't finished/);
    expect(updateBranchNote({ pulled: false, pullError: 'fatal: nope' })).toBe("Updated on GitHub. The thread's copy wasn't: fatal: nope");
    expect(prActionError(new Error("Error invoking remote method 'pr:merge': Error: Head branch was modified"), 'Merge')).toBe('Head branch was modified');
    expect(prActionError(new Error(''), 'Merge')).toBe('Merge failed');
  });

  it('asks GitHub what it may offer once per state of the PR', async () => {
    await refreshWith(pr({ headRefName: 'feat/x' }));
    await Promise.all([prStore.loadActionOptions(SID), prStore.loadActionOptions(SID)]);
    await prStore.loadActionOptions(SID);
    expect(mockGroveBench.getPrActionOptions).toHaveBeenCalledTimes(1);
    expect(prStore.getActionOptions(SID)?.methods).toEqual(['squash', 'merge', 'rebase']);

    // Approved since: GitHub's answers may have changed.
    await refreshWith(pr({ headRefName: 'feat/x', reviewDecision: 'APPROVED' }));
    expect(prStore.getActionOptions(SID)).toBeNull();
    await prStore.loadActionOptions(SID);
    expect(mockGroveBench.getPrActionOptions).toHaveBeenCalledTimes(2);
  });
});

describe('PR alert gating by session status', () => {
  it('alerts a running session about comments that arrived after the baseline', async () => {
    setStatus('running');
    await refreshWith(pr({ commentSignature: ['c1'] })); // seeds silently
    expect(prStore.getAlerts(SID)).toEqual([]);

    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);
    expect(mockGroveBench.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'pr_alert', sessionId: SID }),
    );
  });

  /** An open thread as a restart leaves it: its agent starts once it is opened. */
  const restored = () => {
    setStatus('stopped');
    sessionStore.deferResume(SID);
  };

  it('alerts a thread not opened since the launch, from what it finds first on, and not again as it opens', async () => {
    restored();
    try {
      const old = pr({ commentSignature: ['c1'], checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['lint'] });
      await refreshWith(old);
      expect(mockGroveBench.notify).not.toHaveBeenCalled();

      const now = pr({ headSha: 'sha-2', commentSignature: ['c1', 'c2'], checks: { total: 2, passed: 1, failed: 1, pending: 0 }, failingChecks: ['build'] });
      await refreshWith(now);
      expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'ci_failed', checks: ['build'] }, { kind: 'new_comments', count: 1 }]);
      expect(mockGroveBench.notify).toHaveBeenCalledTimes(2);
      expect(sessionStore.needsAttention[SID]).toBe(true);

      setStatus('running');
      await refreshWith(now);
      expect(mockGroveBench.notify).toHaveBeenCalledTimes(2);
    } finally {
      sessionStore.clearDeferredResume(SID);
    }
  });

  it('alerts an open thread whose agent could not start', async () => {
    setStatus('error');
    await refreshWith(pr({ commentSignature: ['c1'] }));
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);
    expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);
  });

  it('starts no automatic turn, and no agent, in a thread not opened since the launch', async () => {
    vi.useFakeTimers();
    restored();
    prStore.setAuto(SID, { fixCi: true, addressReviews: true });
    try {
      await refreshWith(pr());
      await refreshWith(pr({ commentSignature: ['c1'], checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['build'] }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'ci_failed' }, { kind: 'new_comments', count: 1 }]);
      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      expect(mockGroveBench.resumeSession).not.toHaveBeenCalled();
      expect(mockGroveBench.wakeSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      prStore.clear(SID);
      sessionStore.clearDeferredResume(SID);
    }
  });

  it('says an edited comment is edited, not new', async () => {
    setStatus('running');
    const bodies = () => (mockGroveBench.notify.mock.calls as unknown as [{ body: string }][]).map(([req]) => req.body);
    await refreshWith(pr({ commentSignature: ['c1#a', 'c2#a'] }));
    await refreshWith(pr({ commentSignature: ['c1#b', 'c2#a'] }));
    await refreshWith(pr({ commentSignature: ['c1#c', 'c2#b'] }));
    await refreshWith(pr({ commentSignature: ['c1#d', 'c2#b', 'c3#a'] }));
    await refreshWith(pr({ commentSignature: ['c1#d', 'c2#b', 'c3#a', 'c4#a', 'c5#a'] }));
    expect(bodies()).toEqual([
      '1 review comment on the PR was edited',
      '2 review comments on the PR were edited',
      '1 new review comment on the PR, and 1 edited',
      '2 new review comments on the PR',
    ]);
  });

  it('marks the open thread unread when one comes while you are in another app, and not otherwise', async () => {
    setStatus('running');
    sessionStore.activeSessionId = SID;
    try {
      await refreshWith(pr({ commentSignature: ['c1'] }));
      await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
      expect(sessionStore.needsAttention[SID]).toBeUndefined();
      windowLeft();
      await refreshWith(pr({ commentSignature: ['c1', 'c2', 'c3'] }));
      expect(sessionStore.needsAttention[SID]).toBe(true);
    } finally {
      windowBack();
      sessionStore.activeSessionId = null;
      sessionStore.needsAttention = {};
    }
  });

  it('alerts a sleeping session: it is still open and a message wakes it', async () => {
    setStatus('sleeping');
    await refreshWith(pr({ commentSignature: ['c1'] }));
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);
  });

  it('never alerts or notifies for a stopped session', async () => {
    setStatus('stopped');
    await refreshWith(pr({ commentSignature: ['c1'] }));
    await refreshWith(pr({
      commentSignature: ['c1', 'c2'],
      checks: { total: 1, passed: 0, failed: 1, pending: 0 },
      failingChecks: ['build'],
    }));
    expect(prStore.getAlerts(SID)).toEqual([]);
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
    expect(sessionStore.needsAttention[SID]).toBeUndefined();
  });

  it('defers feedback that arrived while stopped and flags it once running again', async () => {
    setStatus('running');
    await refreshWith(pr({ commentSignature: ['c1'] })); // seeds

    setStatus('stopped');
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] })); // detection skipped, state not advanced
    expect(prStore.getAlerts(SID)).toEqual([]);

    setStatus('running');
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);
  });

  it('still records PR data for a stopped session (status bar display)', async () => {
    setStatus('stopped');
    const info = pr();
    await refreshWith(info);
    expect(prStore.getPr(SID)).toEqual(info);
  });

  it('markAlertsSeen drops what was only "new", but keeps a request to step in', async () => {
    setStatus('running');
    await refreshWith(pr({ commentSignature: ['c1'] }));
    prStore.alertsBySession = {
      [SID]: [
        { kind: 'ci_failed', checks: ['build'], id: 1, prNumber: 7 },
        { kind: 'new_comments', count: 1, id: 2, prNumber: 7 },
        { kind: 'needs_human', reason: 'Auto-fix gave up', id: 3, prNumber: 7 },
      ],
    };

    prStore.markAlertsSeen(SID);

    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'needs_human' }]);
  });
});

describe('refresh — partial failure', () => {
  it('keeps the last PR snapshot and flags it stale when the gh fetch fails', async () => {
    setStatus('running');
    await refreshWith(pr({ number: 7 }));
    expect(prStore.getPr(SID)?.number).toBe(7);

    mockGroveBench.getPrs.mockRejectedValue(new Error('gh pr list failed: timed out'));
    mockGroveBench.getGitSyncStatus.mockResolvedValue({ upstream: 'origin/feat/x', ahead: 2, behind: 0 });
    await prStore.refresh(SID, true);

    expect(prStore.getPr(SID)?.number).toBe(7);
    expect(prStore.fetchFailedBySession[SID]).toBe(true);
    // The local sync count is independent of gh and still lands.
    expect(prStore.getSync(SID).ahead).toBe(2);
  });

  it('clears the stale flag on the next successful fetch', async () => {
    setStatus('running');
    mockGroveBench.getPrs.mockRejectedValue(new Error('offline'));
    await prStore.refresh(SID, true);
    expect(prStore.fetchFailedBySession[SID]).toBe(true);

    await refreshWith(pr({ number: 8 }));
    expect(prStore.fetchFailedBySession[SID]).toBe(false);
    expect(prStore.getPr(SID)?.number).toBe(8);
  });

  it('has no PRs, nothing stale and none to open for a project that is not on GitHub', async () => {
    setStatus('running');
    sessionStore.prerequisites = { gh: { available: true } } as any;
    try {
      mockGroveBench.getPrs.mockRejectedValue(new Error(`Error invoking remote method 'pr:list': Error: ${NOT_ON_GITHUB}`));
      await prStore.refresh(SID, true);
      expect(prStore.getPrs(SID)).toEqual([]);
      expect(prStore.fetchFailedBySession[SID]).toBeFalsy();
      expect(prStore.canCreatePr(SID)).toBe(false);
      // Its origin was changed to one on GitHub.
      await refreshWith();
      expect(prStore.canCreatePr(SID)).toBe(true);
    } finally {
      sessionStore.prerequisites = null;
    }
  });

  it('does not flag the PR as stale when only the local sync check fails', async () => {
    setStatus('running');
    mockGroveBench.getGitSyncStatus.mockRejectedValueOnce(new Error('not a git repository'));
    await refreshWith(pr({ number: 7 }));

    expect(prStore.getPr(SID)?.number).toBe(7);
    expect(prStore.fetchFailedBySession[SID]).toBeFalsy();
  });

  it('still records a "no PR" answer as null', async () => {
    setStatus('running');
    await refreshWith(pr({ number: 7 }));
    await refreshWith();
    expect(prStore.getPr(SID)).toBeNull();
    expect(prStore.getPrs(SID)).toEqual([]);
    expect(prStore.fetchFailedBySession[SID]).toBeFalsy();
  });
});

describe('branchShip: the branch icon and its words, for the status bar and the sidebar', () => {
  afterEach(() => {
    sessionStore.prerequisites = null;
  });

  it('says nothing until the sync status or a PR has come in, not "not pushed yet"', async () => {
    setStatus('running');
    expect(prStore.branchShip(SID).summary).toBe('');
    expect(prStore.branchShip(SID).track.stage).toEqual({ icon: 'branch', state: 'todo' });

    // The sync fetch fails: still nothing known about the push.
    mockGroveBench.getGitSyncStatus.mockRejectedValueOnce(new Error('git timed out'));
    await refreshWith();
    expect(prStore.branchShip(SID).summary).toBe('');

    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: null, ahead: 0, behind: 0 });
    await refreshWith();
    expect(prStore.branchShip(SID).summary).toBe('not pushed yet');
  });

  it("takes a PR's word without the sync status: its push step doesn't need it", async () => {
    setStatus('running');
    mockGroveBench.getGitSyncStatus.mockRejectedValueOnce(new Error('git timed out'));
    await refreshWith(pr({ checks: null }));
    expect(prStore.branchShip(SID).summary).toBe('PR #7 open');
  });

  it('offers a PR only with gh, a branch, and no open PR', async () => {
    setStatus('running');
    expect(prStore.canCreatePr(SID)).toBe(false);
    sessionStore.prerequisites = { gh: { available: true } } as any;
    expect(prStore.canCreatePr(SID)).toBe(true);
    await refreshWith(pr());
    expect(prStore.canCreatePr(SID)).toBe(false);
    await refreshWith(pr({ state: 'MERGED' }));
    expect(prStore.canCreatePr(SID)).toBe(true);
    sessionStore.sessions = [{ id: SID, branch: '', repoPath: 'C:/repo', status: 'running' }];
    expect(prStore.canCreatePr(SID)).toBe(false);
  });

  it('carries the failed fetch and unseen activity the icon shows', async () => {
    setStatus('running');
    await refreshWith(pr());
    expect(prStore.branchShip(SID)).toMatchObject({ stale: false, alert: false });
    prStore.fetchFailedBySession = { [SID]: true };
    prStore.alertsBySession = { [SID]: [{ kind: 'new_comments', count: 1, id: 1, prNumber: 7 }] };
    expect(prStore.branchShip(SID)).toMatchObject({ stale: true, alert: true });
  });
});

describe('refresh: answers that come back out of order', () => {
  /** Start a refresh whose two answers are settled by hand. */
  function slowRefresh() {
    const settle = {} as { prs: (v: PrInfo[]) => void; noPrs: (e: Error) => void; sync: (ahead: number) => void };
    mockGroveBench.getPrs.mockImplementationOnce(() => new Promise((resolve, reject) => { settle.prs = resolve; settle.noPrs = reject; }));
    mockGroveBench.getGitSyncStatus.mockImplementationOnce(() => new Promise((resolve) => { settle.sync = (ahead) => resolve({ upstream: 'origin/feat/x', ahead, behind: 0 }); }));
    return { done: prStore.refresh(SID, true), settle };
  }
  beforeEach(() => setStatus('running'));

  it('keeps the newer PR and sync answers when an older refresh ends last', async () => {
    const older = slowRefresh();
    const newer = slowRefresh();
    newer.settle.prs([pr({ headSha: 'new' })]);
    newer.settle.sync(0);
    await newer.done;
    older.settle.prs([pr({ headSha: 'old' })]);
    older.settle.sync(2);
    await older.done;
    expect(prStore.getPr(SID)?.headSha).toBe('new');
    expect(prStore.getSync(SID).ahead).toBe(0);
  });

  it("doesn't call the PR out of date for an older refresh that failed", async () => {
    const older = slowRefresh();
    const newer = slowRefresh();
    newer.settle.prs([pr()]);
    newer.settle.sync(0);
    await newer.done;
    older.settle.noPrs(new Error('timed out'));
    older.settle.sync(0);
    await older.done;
    expect(prStore.fetchFailedBySession[SID] ?? false).toBe(false);
  });

  it('takes an older answer when the newer refresh failed, and still says it may be out of date', async () => {
    const older = slowRefresh();
    const newer = slowRefresh();
    newer.settle.noPrs(new Error('offline'));
    newer.settle.sync(0);
    await newer.done;
    older.settle.prs([pr({ headSha: 'old' })]);
    older.settle.sync(2);
    await older.done;
    expect(prStore.getPr(SID)?.headSha).toBe('old');
    expect(prStore.getSync(SID).ahead).toBe(0);
    expect(prStore.fetchFailedBySession[SID]).toBe(true);
  });

  it('keeps a PR just made here when a list asked for before it lands', async () => {
    const older = slowRefresh();
    mockGroveBench.createPr.mockResolvedValueOnce(pr({ number: 8 }));
    // Its own refresh is still going.
    mockGroveBench.getPrs.mockImplementationOnce(() => new Promise(() => {}));
    await prStore.createPr(SID, { title: 'T', body: '', base: 'main' });
    older.settle.prs([]);
    older.settle.sync(0);
    await older.done;
    expect(prStore.getPr(SID)?.number).toBe(8);
  });

  it('reads where the branch stands by itself, over a refresh that began before', async () => {
    const older = slowRefresh();
    mockGroveBench.getPrs.mockClear();
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: 'origin/feat/x', ahead: 1, behind: 0 });
    expect(await prStore.readPosition(SID)).toBe(true);
    expect(mockGroveBench.getPrs).not.toHaveBeenCalled();
    older.settle.prs([]);
    older.settle.sync(0);
    await older.done;
    expect(prStore.getSync(SID).ahead).toBe(1);
  });

  it("says when that couldn't be read, and keeps the last answer", async () => {
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: 'origin/feat/x', ahead: 1, behind: 0 });
    await prStore.readPosition(SID);
    mockGroveBench.getGitSyncStatus.mockRejectedValueOnce(new Error('git timed out'));
    expect(await prStore.readPosition(SID)).toBe(false);
    expect(prStore.getSync(SID).ahead).toBe(1);
  });

  it('leaves out an answer for a thread cleared meanwhile', async () => {
    const older = slowRefresh();
    prStore.clear(SID);
    older.settle.prs([pr()]);
    older.settle.sync(1);
    await older.done;
    expect(prStore.getPr(SID)).toBeNull();
  });
});

describe('where the branch stands against its PR', () => {
  const head = 'a'.repeat(40);
  beforeEach(() => setStatus('running'));

  it("asks main to count against the head of the branch's PR, and again when the answer moves it", async () => {
    await refreshWith(pr({ number: 9, headRefName: 'other', headSha: 'c'.repeat(40) }), pr({ headRefName: 'feat/x', headSha: head }));
    expect(mockGroveBench.getGitSyncStatus.mock.calls).toEqual([[SID, undefined], [SID, { headSha: head, headRefName: 'feat/x' }]]);

    mockGroveBench.getGitSyncStatus.mockClear();
    await refreshWith(pr({ headRefName: 'feat/x', headSha: head }));
    expect(mockGroveBench.getGitSyncStatus.mock.calls).toEqual([[SID, { headSha: head, headRefName: 'feat/x' }]]);

    mockGroveBench.getGitSyncStatus.mockClear();
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: null, ahead: 5, behind: 0 }).mockResolvedValueOnce({ upstream: null, ahead: 1, behind: 0 });
    await refreshWith(pr({ headRefName: 'feat/x', headSha: head, state: 'MERGED', baseRefName: 'main', closedAt: '2026-06-01T12:00:00Z' }));
    expect(mockGroveBench.getGitSyncStatus).toHaveBeenLastCalledWith(SID, { headSha: head, headRefName: 'feat/x', over: true, mergedInto: 'main', endedAt: '2026-06-01T12:00:00Z' });
    expect(prStore.unpushedCount(SID)).toBe(1);
  });

  it("tells main when the PR's branch is in a fork, and the agent where to push it", async () => {
    const fork = pr({ headRefName: 'feat/x', headSha: head, headRepo: 'alice/app' });
    mockGroveBench.getGitSyncStatus.mockResolvedValue({ upstream: null, ahead: 1, behind: 1 });
    await refreshWith(fork);
    expect(mockGroveBench.getGitSyncStatus).toHaveBeenLastCalledWith(SID, { headSha: head, headRefName: 'feat/x', fork: true });
    const submit = vi.spyOn(messageStore, 'submitAbout').mockReturnValue('sent');
    prStore.catchUpWithAgent(SID);
    expect(submit.mock.calls[0][1]).toContain('The branch is in alice/app, not on origin');
    submit.mockRestore();
    mockGroveBench.getGitSyncStatus.mockReset();
    mockGroveBench.getGitSyncStatus.mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
  });

  it('counts no unpushed commits while that is not known', async () => {
    expect(prStore.unpushedCount('no-such-thread')).toBe(0);
    mockGroveBench.getGitSyncStatus.mockRejectedValueOnce(new Error('git timed out'));
    await refreshWith();
    expect(prStore.unpushedCount(SID)).toBe(0);
  });
});

describe('uncommittedIn', () => {
  const file = (filePath: string) => ({ status: 'modified' as const, staged: false, filePath });
  afterEach(() => gitStatusStore.clear(SID));

  it('counts the files not committed, not all the branch changed', () => {
    const read = (status: GitStatusResult) => {
      gitStatusStore.statusBySession = { [SID]: status };
      return prStore.uncommittedIn(SID);
    };
    expect(read({ entries: [file('a.ts'), file('b.ts'), file('c.ts')], baseRef: 'main', uncommitted: 1 })).toBe(1);
    expect(read({ entries: [file('a.ts'), file('b.ts')], uncommitted: 2 })).toBe(2);
  });

  it("doesn't take a status that couldn't be read, or wasn't yet, for none", () => {
    expect(prStore.uncommittedIn(SID)).toBeNull();
    gitStatusStore.statusBySession = { [SID]: { entries: [], error: 'git timed out' } };
    expect(prStore.uncommittedIn(SID)).toBeNull();
    gitStatusStore.statusBySession = { [SID]: { entries: [], scopeError: 'No merge base with dev' } };
    expect(prStore.uncommittedIn(SID)).toBeNull();
    // A linked project main couldn't read.
    expect(prStore.uncommittedIn(checkoutId(SID, '/api'))).toBeNull();
  });
});

const AUTO_KEY = `grove-bench:pr-auto:${SID}`;
/** The store as a new run of the app finds it: with what was saved, and
 *  nothing else. */
async function restart() {
  const saved = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((key) => [key, localStorage.getItem(key)!]);
  prStore.clear(SID);
  for (const [key, value] of saved) localStorage.setItem(key, value);
}

describe('multiple PRs per session', () => {
  const open = () => pr({ number: 50, state: 'OPEN', headRefName: 'feat/x', baseRefName: 'main', commentSignature: ['c50'] });
  const merged = () => pr({ number: 41, state: 'MERGED', headRefName: 'feat/x', baseRefName: 'main', commentSignature: ['c41'] });
  const stacked = () => pr({ number: 52, state: 'OPEN', headRefName: 'feat/x-part-2', baseRefName: 'feat/x', commentSignature: ['c52'] });

  it('follows the first (main-sorted) PR as primary and lists the rest', async () => {
    setStatus('running');
    await refreshWith(open(), merged());
    expect(prStore.getPr(SID)?.number).toBe(50);
    expect(prStore.getPrs(SID).map((p) => p.number)).toEqual([50, 41]);
  });

  it('lets the user pick another PR as primary and forgets the pick once it is gone', async () => {
    setStatus('running');
    await refreshWith(open(), merged());
    prStore.setPrimary(SID, 41);
    expect(prStore.getPr(SID)?.number).toBe(41);

    prStore.setPrimary(SID, 999); // unknown → ignored
    expect(prStore.getPr(SID)?.number).toBe(41);

    await refreshWith(open()); // 41 dropped off the list → back to the head
    expect(prStore.getPr(SID)?.number).toBe(50);
  });

  it("leaves another branch's PR in the list, to follow or not, and lets this branch have its own", async () => {
    setStatus('running');
    sessionStore.prerequisites = { gh: { available: true } } as any;
    try {
      await refreshWith(stacked());
      expect(prStore.getPr(SID)).toBeNull();
      expect(prStore.getPrs(SID).map((p) => p.number)).toEqual([52]);
      expect(prStore.canCreatePr(SID)).toBe(true);
      prStore.setPrimary(SID, 52);
      expect(prStore.getPr(SID)?.number).toBe(52);
      expect(prStore.canCreatePr(SID)).toBe(true);
      await refreshWith(stacked(), open());
      expect(prStore.getPr(SID)?.number).toBe(52);
      expect(prStore.canCreatePr(SID)).toBe(false);
      prStore.followBranch(SID);
      expect(prStore.getPr(SID)?.number).toBe(50);
    } finally {
      sessionStore.prerequisites = null;
    }
  });

  it('goes on following the picked PR after a restart, until told to go back', async () => {
    setStatus('running');
    await refreshWith(open(), stacked());
    prStore.setPrimary(SID, 52);
    await restart();
    await refreshWith(open(), stacked());
    expect(prStore.getPr(SID)?.number).toBe(52);
    expect(prStore.isFollowing(SID)).toBe(true);
    expect(prStore.getAuto(SID)).toEqual({ fixCi: false, addressReviews: false });

    prStore.followBranch(SID);
    expect(prStore.getPr(SID)?.number).toBe(50);
    expect(localStorage.getItem(AUTO_KEY)).toBeNull();

    prStore.setPrimary(SID, 52);
    prStore.clear(SID);
    expect(localStorage.getItem(AUTO_KEY)).toBeNull();
  });

  describe('once its worktree is back on the base branch', () => {
    const on = (branch: string) => { sessionStore.sessions = [{ id: SID, branch, repoPath: 'C:/repo', status: 'running' }]; };
    beforeEach(() => { sessionStore.prerequisites = { gh: { available: true } } as any; });
    afterEach(() => {
      sessionStore.prerequisites = null;
      settingsStore.current = { ...settingsStore.current, defaultBaseBranch: '' };
    });

    it('keeps the last merged PR, and offers a push but no PR for commits made there', async () => {
      on('main');
      await refreshWith(merged(), pr({ number: 30, state: 'CLOSED', headRefName: 'feat/old' }));
      expect(prStore.getPr(SID)?.number).toBe(41);
      expect(prStore.isFollowing(SID)).toBe(false);
      expect(prStore.moreSinceEnded(SID)).toBe(false);
      expect(prStore.canCreatePr(SID)).toBe(false);
      expect(prStore.branchShip(SID).track.next).toMatchObject({ action: 'tidy', tone: 'done' });

      mockGroveBench.getGitSyncStatus.mockResolvedValue({ upstream: 'origin/main', ahead: 2, behind: 0 });
      await refreshWith(merged());
      expect(prStore.moreSinceEnded(SID)).toBe(true);
      expect(prStore.branchShip(SID).track.next).toMatchObject({ action: 'push', headline: '2 commits not pushed' });
    });

    it('goes by the base set for the project too, and not by another branch, or while a PR is open', async () => {
      on('develop');
      await refreshWith(merged());
      expect(prStore.getPr(SID)).toBeNull();
      expect(prStore.canCreatePr(SID)).toBe(true);
      settingsStore.current = { ...settingsStore.current, defaultBaseBranch: 'develop' };
      expect(prStore.getPr(SID)?.number).toBe(41);
      await refreshWith(stacked(), merged());
      expect(prStore.getPr(SID)).toBeNull();
    });
  });

  it('only watches the primary PR: feedback on another PR raises no alert', async () => {
    setStatus('running');
    await refreshWith(open(), stacked()); // seeds #50 only
    await refreshWith(open(), pr({ ...stacked(), commentSignature: ['c52', 'c52b'] }));
    expect(prStore.getAlerts(SID)).toEqual([]);
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
  });

  it('seeds a newly chosen primary from its current feedback instead of replaying it', async () => {
    setStatus('running');
    await refreshWith(open(), pr({ ...stacked(), commentSignature: ['c52', 'c52b'] }));
    prStore.setPrimary(SID, 52); // seeds #52 silently
    expect(prStore.getAlerts(SID)).toEqual([]);

    await refreshWith(open(), pr({ ...stacked(), commentSignature: ['c52', 'c52b', 'c52c'] }));
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1, prNumber: 52 }]);
  });

  it('keeps alerts with their PR: switching primary hides them, switching back shows them', async () => {
    setStatus('running');
    await refreshWith(open(), stacked());
    await refreshWith(pr({ ...open(), commentSignature: ['c50', 'c50b'] }), stacked());
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', prNumber: 50 }]);

    prStore.setPrimary(SID, 52);
    expect(prStore.getAlerts(SID)).toEqual([]);
    prStore.setPrimary(SID, 50);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', prNumber: 50 }]);
  });

  it('remembers each PR\'s own baseline across primary switches', async () => {
    setStatus('running');
    await refreshWith(open(), stacked()); // #50 seeded with c50
    prStore.setPrimary(SID, 52); // #52 seeded with c52
    prStore.setPrimary(SID, 50);
    await refreshWith(open(), stacked()); // nothing new on #50
    expect(prStore.getAlerts(SID)).toEqual([]);
  });

  it('addresses the primary PR on its own head branch, not the session branch', async () => {
    setStatus('running');
    await refreshWith(stacked(), open());
    prStore.setPrimary(SID, 52);
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [
      { id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' },
    ], more: false });
    expect(await prStore.addressReviewsWithAgent(SID)).toBe('sent');
    expect(mockGroveBench.getPrReviewComments).toHaveBeenCalledWith(SID, 52);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, expect.stringContaining('PR #52 for this branch (feat/x-part-2)'), undefined, undefined, { uuid: expect.any(String) });
  });

  it('has comments to send again when the agent never got them', async () => {
    messageStore.destroySession(SID); // free, whatever a test before left running
    setStatus('running');
    await refreshWith(open());
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [{ id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' }], more: false });
    expect(await prStore.addressReviewsWithAgent(SID)).toBe('sent');
    expect(prStore.getSentComments(SID)).toEqual(['r1']);
    messageStore.ingestEvent(SID, { type: 'process_exit' });
    messageStore.ingestEvent(SID, { type: 'error', message: 'Message not delivered', undelivered: true });
    expect(prStore.getSentComments(SID)).toEqual([]);
    messageStore.destroySession(SID);
  });

  it('makes a PR created from the app the primary, ahead of any pick', async () => {
    setStatus('running');
    await refreshWith(open(), merged());
    prStore.setPrimary(SID, 41);
    mockGroveBench.createPr.mockResolvedValue(pr({ number: 60, state: 'OPEN' }));
    await prStore.createPr(SID, { title: 't', body: 'b', base: 'main' });
    expect(prStore.getPr(SID)?.number).toBe(60);
    expect(prStore.getPrs(SID).map((p) => p.number)).toEqual([60, 50, 41]);
  });

  it('reads the pull requests again when making one, or an action on one, fails', async () => {
    await refreshWith(open());
    mockGroveBench.getPrs.mockClear();
    mockGroveBench.createPr.mockRejectedValueOnce(new Error('timed out'));
    await expect(prStore.createPr(SID, { title: 't', body: 'b', base: 'main' })).rejects.toThrow('timed out');
    await vi.waitFor(() => expect(mockGroveBench.getPrs).toHaveBeenCalledTimes(1));

    const closing = { from: 'menu', label: 'Closing', doing: 'Closing…', left: () => false } as const;
    expect(await prStore.runPrAction(SID, closing, () => Promise.reject(new Error('no answer')))).toBe(false);
    await vi.waitFor(() => expect(mockGroveBench.getPrs).toHaveBeenCalledTimes(2));
    expect(prStore.prActionBySession[SID].error).toContain('no answer');
  });

  it("tells the agent of the branch's merged PR when it asks for a new one", async () => {
    setStatus('running');
    await refreshWith(pr({ number: 41, state: 'MERGED', headRefName: prStore.branchOf(SID) }));
    expect(await prStore.createPrWithAgent(SID)).toBe('sent');
    expect(JSON.stringify(mockGroveBench.sendMessage.mock.calls.at(-1))).toContain('PR #41 for this branch is merged');
    messageStore.destroySession(SID);
  });
});

describe('a comment edited since it was sent or dismissed', () => {
  const STORED = `grove-bench:pr-comments:${SID}`;
  const said = (id: string, body: string) => ({ id, author: 'alice', authorAssociation: 'MEMBER', body });
  const read = async (...list: ReturnType<typeof said>[]) => {
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list, more: false });
    await prStore.loadComments(SID, true);
  };
  beforeEach(async () => {
    messageStore.destroySession(SID);
    prStore.clearCheckout(SID);
    localStorage.removeItem(STORED);
    setStatus('running');
    await refreshWith(pr({ headRefName: 'feat/x' }));
  });
  afterEach(() => {
    messageStore.destroySession(SID);
    prStore.clearCheckout(SID);
    localStorage.removeItem(STORED);
  });

  it('comes back as one to answer', async () => {
    await read(said('c1', 'Fix this'), said('c2', 'Looks good'), said('c3', 'Why?'));
    prStore.setDismissed(SID, ['c2', 'c3'], true);
    expect(await prStore.addressReviewsWithAgent(SID)).toBe('sent');
    expect(prStore.getSentComments(SID)).toEqual(['c1']);

    // Read again as it was, or with only a bot's hidden note changed: still done with.
    await read(said('c1', 'Fix this'), said('c2', 'Looks good<!-- 2 -->'), said('c3', 'Why?'));
    expect(prStore.getSentComments(SID)).toEqual(['c1']);
    expect(prStore.getDismissedComments(SID)).toEqual(['c2', 'c3']);

    await read(said('c1', 'Fix this, and the test'), said('c2', 'Looks good, but for the name'), said('c3', 'Why?'));
    expect(prStore.getSentComments(SID)).toEqual([]);
    expect(prStore.getDismissedComments(SID)).toEqual(['c3']);
    // After a restart as well.
    prStore.setDismissed(SID, ['c2'], true);
    expect(JSON.parse(localStorage.getItem(STORED)!).dismissed).toEqual(['c3', 'c2']);
  });

  it('is found by the send itself, which reads them anew', async () => {
    await read(said('c1', 'Fix this'), said('c2', 'Looks good'));
    prStore.setDismissed(SID, ['c2'], true);
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [said('c1', 'Fix this'), said('c2', 'Rename it too')], more: false });
    expect(await prStore.addressReviewsWithAgent(SID)).toBe('sent');
    expect(mockGroveBench.sendMessage).toHaveBeenLastCalledWith(SID, expect.stringContaining('Rename it too'), undefined, undefined, { uuid: expect.any(String) });
  });

  it('is not every one marked by an earlier version of the app, which kept no text', async () => {
    localStorage.setItem(STORED, JSON.stringify({ sent: ['c1'], dismissed: ['c2'] }));
    await read(said('c1', 'Fix this'), said('c2', 'Looks good'));
    expect(prStore.getSentComments(SID)).toEqual(['c1']);
    expect(prStore.getDismissedComments(SID)).toEqual(['c2']);
    // Known from here on.
    await read(said('c1', 'Fix that'), said('c2', 'Looks good'));
    expect(prStore.getSentComments(SID)).toEqual([]);
    expect(prStore.getDismissedComments(SID)).toEqual(['c2']);
  });
});

describe('global sweep', () => {
  const A = 'sweep-a';
  const B = 'sweep-b';
  let hidden = false;

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    sessionStore.sessions = [
      { id: A, branch: 'a', repoPath: 'C:/repo', status: 'running' },
      { id: B, branch: 'b', repoPath: 'C:/repo', status: 'running' },
    ];
    prStore.setViewing(null);
    prStore.clear(A);
    prStore.clear(B);
  });

  afterEach(() => {
    hidden = false; // the getter stays on document after these tests
    prStore.stopGlobalPolling();
    vi.useRealTimers();
  });

  it('moves on to the next session when one fetch never resolves', async () => {
    mockGroveBench.getPrs.mockImplementation((id: string) =>
      id === A ? new Promise<never>(() => {}) : Promise.resolve([pr({ number: 42 })]));
    prStore.startGlobalPolling(() => [A, B]);

    await vi.advanceTimersByTimeAsync(60_000); // first sweep starts; A hangs
    expect(prStore.getPr(B)).toBeNull();

    await vi.advanceTimersByTimeAsync(45_000); // per-session backstop fires
    expect(prStore.getPr(B)?.number).toBe(42);
  });

  it('re-arms the next sweep after a hung session instead of stopping for good', async () => {
    let calls = 0;
    mockGroveBench.getPrs.mockImplementation((id: string) => {
      calls++;
      return id === A ? new Promise<never>(() => {}) : Promise.resolve([pr()]);
    });
    prStore.startGlobalPolling(() => [A, B]);

    await vi.advanceTimersByTimeAsync(60_000 + 45_000); // sweep 1: A hangs, B done
    const afterFirst = calls;
    // Neither is on screen, so the next refresh is due after the idle
    // interval, and the hang spaced the sweeps out a little.
    await vi.advanceTimersByTimeAsync(10 * 60_000); // later sweeps must still run
    expect(calls).toBeGreaterThan(afterFirst);
  });

  it('spaces sweeps out while refreshes are slow, up to 8 minutes, and goes back to every minute once they are quick', async () => {
    const at: number[] = [];
    const start = Date.now();
    mockGroveBench.getPrs.mockImplementation(() => {
      at.push(Math.round((Date.now() - start) / 1000));
      // The first six take 6 s: the PC is busy.
      const ms = at.length <= 6 ? 6_000 : 0;
      return new Promise((resolve) => setTimeout(() => resolve([pr()]), ms));
    });
    prStore.setViewing(A); // on screen: due every sweep
    prStore.startGlobalPolling(() => [A]);

    await vi.advanceTimersByTimeAsync(2_000_000);
    // On open, then sweeps 1, 2, 4 and 8 minutes apart (from each one's end),
    // then, quick again, a minute apart.
    expect(at.slice(0, 8)).toEqual([0, 60, 186, 432, 918, 1404, 1890, 1950]);
  });

  /** With desktop notifications of PRs on or off. */
  async function withPrAlerts(on: boolean, run: () => Promise<void>) {
    const before = settingsStore.current;
    settingsStore.current = { ...before, notifyOnPrAlert: on, closeWindow: 'quit' };
    try {
      await run();
    } finally {
      settingsStore.current = before;
    }
  }

  it('checks every 5 minutes while minimised, also the thread on screen, when PR notifications are on', () => withPrAlerts(true, async () => {
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9 })]);
    prStore.setViewing(A);
    await vi.advanceTimersByTimeAsync(0);
    mockGroveBench.getPrs.mockClear();
    hidden = true;
    prStore.startGlobalPolling(() => [A, B]);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    for (const id of [A, B]) {
      expect(fetchesOf(id)).toBeGreaterThanOrEqual(11);
      expect(fetchesOf(id)).toBeLessThanOrEqual(13);
    }
  }));

  it('notifies of a check that fails while the window is minimised', () => withPrAlerts(true, async () => {
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9 })]);
    prStore.startGlobalPolling(() => [A]);
    await vi.advanceTimersByTimeAsync(60_000);
    hidden = true;
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9, checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['test'] })]);
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    expect(mockGroveBench.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'pr_alert', sessionId: A, body: 'CI failing: test' }));
  }));

  it('checks only the threads with an automatic turn ticked while minimised with PR notifications off', () => withPrAlerts(false, async () => {
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9 })]);
    prStore.setAuto(B, { fixCi: true });
    hidden = true;
    prStore.startGlobalPolling(() => [A, B]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchesOf(A)).toBe(0);
    expect(fetchesOf(B)).toBe(1);
  }));

  it('skips sweeps while hidden with PR notifications off, and runs one immediately when shown again', () => withPrAlerts(false, async () => {
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9 })]);
    prStore.startGlobalPolling(() => [A]);

    hidden = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockGroveBench.getPrs).not.toHaveBeenCalled();

    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(mockGroveBench.getPrs).toHaveBeenCalledWith(A);
    expect(prStore.getPr(A)?.number).toBe(9);
  }));

  it('keeps sweeping while the window is hidden in the tray', async () => {
    mockGroveBench.getPrs.mockResolvedValue([pr({ number: 9 })]);
    settingsStore.current = { ...settingsStore.current, closeWindow: 'tray' };
    try {
      prStore.startGlobalPolling(() => [A]);
      hidden = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockGroveBench.getPrs).toHaveBeenCalledWith(A);
    } finally {
      settingsStore.current = { ...settingsStore.current, closeWindow: 'quit' };
    }
  });

  const fetchesOf = (id: string) => mockGroveBench.getPrs.mock.calls.filter(([s]) => s === id).length;

  it('refreshes a conversation nobody has looked at only every 5 minutes', async () => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    prStore.startGlobalPolling(() => [A]);

    await vi.advanceTimersByTimeAsync(60_000); // first sweep: never fetched, so due
    expect(fetchesOf(A)).toBe(1);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(fetchesOf(A)).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000); // 5 minutes since the last fetch
    expect(fetchesOf(A)).toBe(2);
  });

  it('refreshes the conversation on screen every sweep', async () => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    prStore.startGlobalPolling(() => [A, B]);
    prStore.setViewing(A);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchesOf(A)).toBe(1); // never fetched, so opening it fetches now

    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(fetchesOf(A)).toBe(4);
    expect(fetchesOf(B)).toBe(1); // idle: only the first sweep
  });

  it('refreshes threads with a PR every sweep while the board shows, and sweeps as it opens', async () => {
    // A has a PR, B has none.
    mockGroveBench.getPrs.mockImplementation(async (id: string) => (id === A ? [{ number: 7, url: 'u', state: 'OPEN' }] : []));
    prStore.startGlobalPolling(() => [A, B]);
    await vi.advanceTimersByTimeAsync(60_000); // first sweep: both fetched
    expect([fetchesOf(A), fetchesOf(B)]).toEqual([1, 1]);

    prStore.setBoardShowing(true);
    await vi.advanceTimersByTimeAsync(0); // the board opening sweeps at once
    expect(fetchesOf(A)).toBe(2);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(fetchesOf(A)).toBe(4);
    expect(fetchesOf(B)).toBe(1); // no PR: idle cadence still

    prStore.setBoardShowing(false);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(fetchesOf(A)).toBe(4); // back to idle once the board closes
  });

  it('keeps a conversation on the full rate for 10 minutes after leaving it', async () => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    prStore.startGlobalPolling(() => [A]);
    prStore.setViewing(A);
    await vi.advanceTimersByTimeAsync(0);
    prStore.setViewing(B); // leave A

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(fetchesOf(A)).toBe(10); // on open, then all 9 sweeps

    // Past 10 minutes: idle cadence, so nothing until 5 minutes after the last fetch.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(fetchesOf(A)).toBe(10);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchesOf(A)).toBe(11);
  });

  it('keeps the full rate while PR automation is on', async () => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    prStore.setAuto(A, { fixCi: true });
    prStore.startGlobalPolling(() => [A]);

    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(fetchesOf(A)).toBe(3);
  });

  it('fetches on opening only when the data is older than one poll', async () => {
    mockGroveBench.getPrs.mockResolvedValue([]);
    await prStore.refresh(A, true);
    expect(fetchesOf(A)).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    prStore.setViewing(A);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchesOf(A)).toBe(1); // fresh enough

    prStore.setViewing(null);
    await vi.advanceTimersByTimeAsync(60_000);
    prStore.setViewing(A);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchesOf(A)).toBe(2);
  });
});

describe('auto-fix CI limit', () => {
  const failing = (sha: string) => pr({ headSha: sha, checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['build'] });
  const passing = (sha: string) => pr({ headSha: sha });
  const fixTurns = () => mockGroveBench.sendMessage.mock.calls.filter(([id]) => id === SID).length;
  /** The fix turn ran and ended; the agent pushed a new commit. */
  const turnEnds = () => messageStore.setIsRunning(SID, false);

  beforeEach(() => {
    setStatus('running');
    turnEnds(); // idle, whatever earlier tests left
    prStore.setAuto(SID, { fixCi: true });
  });

  afterEach(() => {
    prStore.setAuto(SID, { fixCi: false });
    messageStore.destroySession(SID);
  });

  it('stops after 2 fix turns on a PR, even though each fix is a new commit', async () => {
    await refreshWith(passing('sha-1')); // seeds
    await refreshWith(failing('sha-2'));
    turnEnds();
    await refreshWith(failing('sha-3'));
    turnEnds();
    await refreshWith(failing('sha-4'));

    expect(fixTurns()).toBe(2);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'needs_human' }]);
  });

  it('gives the attempts back once CI goes green, but not while it is still running', async () => {
    await refreshWith(passing('sha-1'));
    await refreshWith(failing('sha-2'));
    turnEnds();
    await refreshWith(pr({ headSha: 'sha-3', checks: { total: 1, passed: 0, failed: 0, pending: 1 } }));
    await refreshWith(failing('sha-3'));
    turnEnds();
    await refreshWith(passing('sha-4'));
    await refreshWith(failing('sha-5'));

    expect(fixTurns()).toBe(3);
    expect(prStore.getAlerts(SID).some((a) => a.kind === 'needs_human')).toBe(false);
  });

  it('alerts instead of sending a fix turn while the thread is at a usage limit', async () => {
    const limited = vi.spyOn(messageStore, 'isRateLimited').mockReturnValue(true);
    try {
      await refreshWith(passing('sha-1'));
      await refreshWith(failing('sha-2'));

      expect(fixTurns()).toBe(0);
      expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'ci_failed' }]);
    } finally {
      limited.mockRestore();
    }
  });
});

describe('auto turns: checks already failing, and a thread that was busy', () => {
  const failing = (sha: string) => pr({ headSha: sha, checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['build'] });
  const running = (sha: string) => pr({ headSha: sha, checks: { total: 1, passed: 0, failed: 0, pending: 1 } });
  const turns = () => mockGroveBench.sendMessage.mock.calls.filter(([id]) => id === SID);
  const busy = () => messageStore.setIsRunning(SID, true);
  const free = () => messageStore.setIsRunning(SID, false);
  /** The wait after the thread is seen free (AUTO_SETTLE_MS), then the fetch it starts. */
  const settle = () => vi.advanceTimersByTimeAsync(10_000);

  beforeEach(() => {
    vi.useFakeTimers();
    setStatus('running');
    free();
  });

  afterEach(() => {
    prStore.setAuto(SID, { fixCi: false, addressReviews: false });
    messageStore.destroySession(SID);
    vi.useRealTimers();
  });

  it('sends the fix when the box is ticked while checks already fail', async () => {
    await refreshWith(failing('sha-1')); // seen before the box: old news to detection
    expect(turns()).toHaveLength(0);

    prStore.setAuto(SID, { fixCi: true });
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('CI is failing on PR #7');

    // Not sent again by the next poll of the same failure.
    free();
    await refreshWith(failing('sha-1'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('does nothing when the box is ticked with checks passing', async () => {
    await refreshWith(pr());
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(pr());
    await settle();
    expect(turns()).toHaveLength(0);
  });

  it('ticked on a thread that is not running, sends the fix once it is', async () => {
    setStatus('stopped');
    await refreshWith(failing('sha-1'));
    prStore.setAuto(SID, { fixCi: true });
    expect(turns()).toHaveLength(0);

    setStatus('running');
    await refreshWith(failing('sha-1'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('counts a failure fixed from the box as handled, so a later poll does not raise it again', async () => {
    await refreshWith(running('sha-1')); // seeds
    setStatus('stopped');
    await refreshWith(failing('sha-1')); // not looked at while stopped
    setStatus('running');
    prStore.setAuto(SID, { fixCi: true });
    expect(turns()).toHaveLength(1);

    await refreshWith(failing('sha-1')); // the fix turn is still going
    expect(prStore.getAlerts(SID)).toEqual([]);
    free();
    await refreshWith(failing('sha-1'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('gives 2 more tries when the box is ticked again after auto-fix gave up', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-1'));
    await refreshWith(failing('sha-2'));
    free();
    await refreshWith(failing('sha-3'));
    free();
    await refreshWith(failing('sha-4'));
    expect(turns()).toHaveLength(2);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'needs_human' }]);

    prStore.setAuto(SID, { fixCi: false });
    prStore.setAuto(SID, { fixCi: true });
    expect(turns()).toHaveLength(3);
    expect(prStore.getAlerts(SID)).toEqual([]);
  });

  it('ticked while the agent is busy, sends the fix once the thread has been free a while', async () => {
    await refreshWith(failing('sha-1'));
    busy();
    prStore.setAuto(SID, { fixCi: true });
    expect(turns()).toHaveLength(0);

    free();
    await refreshWith(failing('sha-1')); // the fetch as the turn ends
    expect(turns()).toHaveLength(0);
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('sends a fix for checks that failed mid-turn once the turn is over, and only once', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2')); // seeds
    busy();
    await refreshWith(failing('sha-2'));
    expect(turns()).toHaveLength(0);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'ci_failed' }]);

    free();
    await refreshWith(failing('sha-2'));
    await settle();
    expect(turns()).toHaveLength(1);
    expect(prStore.getAlerts(SID)).toEqual([]);

    free();
    await refreshWith(failing('sha-2'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('waits again if a turn starts before the thread has been free long enough', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    free();
    await refreshWith(failing('sha-2'));

    busy(); // the user sent a message
    await settle();
    expect(turns()).toHaveLength(0);

    free();
    await refreshWith(failing('sha-2'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('waits the full time again when the fetch after the wait failed and a turn has run since', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    free();
    await refreshWith(failing('sha-2'));
    mockGroveBench.getPrs.mockRejectedValueOnce(new Error('gh timed out'));
    await settle();
    expect(turns()).toHaveLength(0);

    // A turn between two polls, which no fetch saw.
    busy();
    free();
    await refreshWith(failing('sha-2')); // as it ends: GitHub may not show its push yet
    expect(turns()).toHaveLength(0);
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it('does not count a turn that started and ended within the wait as free time', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    free();
    await refreshWith(failing('sha-2'));
    busy();
    free();
    await settle();
    expect(turns()).toHaveLength(0);
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it("drops a queued turn when the user presses Stop, but not when the agent's process ends", async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    messageStore.markSessionStopped(SID, { byUser: true });
    await refreshWith(failing('sha-2'));
    await settle();
    expect(turns()).toHaveLength(0);

    await refreshWith(running('sha-3'));
    busy();
    await refreshWith(failing('sha-3'));
    messageStore.markSessionStopped(SID); // the process ended on its own
    await refreshWith(failing('sha-3'));
    await settle();
    expect(turns()).toHaveLength(1);
  });

  it.each(['quit', 'tray'] as const)("doesn't wait while the window is hidden (close button: %s)", async (closeWindow) => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    settingsStore.current = { ...settingsStore.current, closeWindow };
    try {
      prStore.setAuto(SID, { fixCi: true });
      await refreshWith(running('sha-2'));
      busy();
      await refreshWith(failing('sha-2'));
      free();
      await refreshWith(failing('sha-2'));
      hidden = true;
      mockGroveBench.getPrs.mockClear();
      await settle();
      // The settle's own fetch, with the window still hidden, sends it.
      expect(mockGroveBench.getPrs).toHaveBeenCalled();
      expect(turns()).toHaveLength(1);
    } finally {
      settingsStore.current = { ...settingsStore.current, closeWindow: 'quit' };
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    }
  });

  it('stops the wait with the global polling', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    free();
    await refreshWith(failing('sha-2'));
    mockGroveBench.getPrs.mockClear();
    prStore.stopGlobalPolling();
    await settle();
    expect(mockGroveBench.getPrs).not.toHaveBeenCalled();
    expect(turns()).toHaveLength(0);
  });

  it('drops the queued fix once the agent pushed a new commit, or the checks stop failing', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    free();
    // The push that ended the turn shows on GitHub before the wait is over.
    await refreshWith(failing('sha-2'));
    mockGroveBench.getPrs.mockResolvedValue([running('sha-3')]);
    await settle();
    expect(turns()).toHaveLength(0);

    // A rerun of the same commit: no longer failing, so nothing to fix.
    await refreshWith(running('sha-3'));
    busy();
    await refreshWith(failing('sha-3'));
    free();
    await refreshWith(failing('sha-3'));
    mockGroveBench.getPrs.mockResolvedValue([running('sha-3')]);
    await settle();
    expect(turns()).toHaveLength(0);
  });

  it('drops the queued fix when the box is unticked, or Fix with agent is used', async () => {
    prStore.setAuto(SID, { fixCi: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith(failing('sha-2'));
    prStore.setAuto(SID, { fixCi: false });
    free();
    await refreshWith(failing('sha-2'));
    await settle();
    expect(turns()).toHaveLength(0);

    prStore.setAuto(SID, { fixCi: true }); // still failing: sends now
    expect(turns()).toHaveLength(1);
    await refreshWith(failing('sha-3')); // the agent's fix failed too
    expect(turns()).toHaveLength(1); // busy: queued
    free();
    await refreshWith(failing('sha-3'));
    expect(prStore.fixCiWithAgent(SID)).toBe('sent'); // by hand, before the wait is over
    free();
    await settle();
    expect(turns()).toHaveLength(2);
  });

  it('holds a queued fix while the thread is at a usage limit', async () => {
    const limited = vi.spyOn(messageStore, 'isRateLimited').mockReturnValue(true);
    try {
      prStore.setAuto(SID, { fixCi: true });
      await refreshWith(running('sha-2'));
      await refreshWith(failing('sha-2'));
      await settle();
      expect(turns()).toHaveLength(0);

      limited.mockReturnValue(false);
      await refreshWith(failing('sha-2'));
      await settle();
      expect(turns()).toHaveLength(1);
    } finally {
      limited.mockRestore();
    }
  });

  it('addresses new comments that came in mid-turn once the thread is free', async () => {
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [
      { id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' },
    ], more: false });
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c1'] })); // seeds
    busy();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await vi.advanceTimersByTimeAsync(0); // the comments fetch
    expect(turns()).toHaveLength(0);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);

    free();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await settle();
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('please rename this');
  });

  /** So many minutes before now, as GitHub writes it. */
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const note = (id: string, body: string, over: Partial<PrReviewComment> = {}): PrReviewComment => ({ id, author: 'amy', authorAssociation: 'MEMBER', body, createdAt: ago(0), ...over });
  /** Polls until nothing more would be sent. */
  async function pollOn(signature: string[], over: Partial<PrInfo> = {}) {
    for (let i = 0; i < 4; i++) {
      await refreshWith(pr({ ...over, commentSignature: signature }));
      await settle();
      free();
    }
  }

  it('leaves what was there before the box was ticked for you to send', async () => {
    const old = Array.from({ length: 40 }, (_, i) => note(`comment-${i}`, `old ${i}.`, { createdAt: ago(60) }));
    await refreshWith(pr({ commentSignature: ['c:old'] }));
    prStore.setAuto(SID, { addressReviews: true });
    comments(...old);
    await pollOn(['c:old']);
    expect(turns()).toHaveLength(0);

    // In the same second as the tick still counts as after it.
    comments(...old, note('comment-50', 'Rename this.'));
    await pollOn(['c:old', 'c:new']);
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('Rename this.');
    expect(turns()[0][1]).not.toMatch(/old \d|for another turn/);
    expect(prStore.getSentComments(SID)).toEqual(['comment-50']);

    expect(await prStore.addressReviewsWithAgent(SID)).toBe('sent');
    expect(turns()[1][1]).toContain('old 0.');
  });

  it('sends the thread a new reply is in, and no other', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c:1', 'c:2'] }));
    comments(
      note('comment-1', 'Why a loop?', { createdAt: ago(60), path: 'a.ts', line: 1 }),
      note('comment-2', 'Typo', { createdAt: ago(60), path: 'b.ts', line: 1 }),
      note('comment-3', 'Use a map', { path: 'a.ts', line: 1, replyTo: 'comment-1' }),
    );
    await pollOn(['c:1', 'c:2', 'c:3']);
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('Why a loop?');
    expect(turns()[0][1]).toContain('Use a map');
    expect(turns()[0][1]).not.toContain('Typo');
  });

  it('sends what came in while the app was closed, and not what was there before the box was ticked', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    const old = note('comment-1', 'Before', { createdAt: ago(60) });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await restart();
    comments(old, note('comment-2', 'While closed', { createdAt: ago(30) }));
    await pollOn(['c:1', 'c:2']);
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('While closed');
    expect(turns()[0][1]).not.toContain('Before');

    // Once: another restart has nothing new.
    await restart();
    await pollOn(['c:1', 'c:2']);
    expect(turns()).toHaveLength(1);
  });

  it("doesn't send a backlog for a box ticked in a version that kept no time", async () => {
    localStorage.setItem(AUTO_KEY, JSON.stringify({ fixCi: false, addressReviews: true }));
    await restart();
    comments(note('comment-1', 'Before', { createdAt: ago(60) }));
    await pollOn(['c:1']);
    expect(turns()).toHaveLength(0);

    // From here on it has one.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await restart();
    comments(note('comment-1', 'Before', { createdAt: ago(200) }), note('comment-2', 'After the update', { createdAt: ago(30) }));
    await pollOn(['c:1', 'c:2']);
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).not.toContain('Before');
  });

  it('starts from now for a PR you follow, and sends what came for one closed and opened again', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    comments(note('comment-1', 'On the other PR', { createdAt: ago(30) }));
    const other = { number: 9, headRefName: 'feat/y', commentSignature: ['c:1'] };
    await refreshWith(pr({ headRefName: 'feat/x' }), pr(other));
    prStore.setPrimary(SID, 9);
    await pollOn(['c:1'], other);
    expect(turns()).toHaveLength(0);

    await refreshWith(pr({ ...other, state: 'CLOSED' }));
    await vi.advanceTimersByTimeAsync(60_000);
    comments(note('comment-1', 'On the other PR', { createdAt: ago(31) }), note('comment-2', 'Reopened this', { createdAt: ago(0) }));
    await pollOn(['c:1', 'c:2'], other);
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('Reopened this');
    expect(turns()[0][1]).not.toContain('On the other PR');
  });

  it("doesn't bring back after a restart what Stop dropped", async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr());
    busy();
    comments(note('comment-1', 'Rename this'));
    await refreshWith(pr({ commentSignature: ['c:1'] }));
    await vi.advanceTimersByTimeAsync(5_000);
    const stops = vi.spyOn(messageStore, 'userStopCount').mockReturnValue(messageStore.userStopCount(SID) + 1);
    try {
      free();
      await pollOn(['c:1']);
      await restart();
      await pollOn(['c:1']);
      expect(turns()).toHaveLength(0);
    } finally {
      stops.mockRestore();
    }
  });

  /** Each edit is a new version of the same comment. */
  const c1 = (body: string) => ({ id: 'comment-1', author: 'ci', authorAssociation: 'MEMBER', body });
  const comments = (...list: PrReviewComment[]) => mockGroveBench.getPrReviewComments.mockResolvedValue({ list, more: false });

  it('alerts for an edited comment, but never starts a turn for it', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c:1#0'] })); // seeds
    for (const n of [1, 2, 3]) {
      comments({ ...c1(`Coverage 8${n}%`), createdAt: ago(1) });
      await refreshWith(pr({ commentSignature: [`c:1#${n}`] }));
      await settle();
      expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 1 }]);
    }
    expect(turns()).toHaveLength(0);
  });

  it('starts one for a new comment, with the edited one as it is now, and none for the next edit', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    comments(c1('Coverage 80%'));
    await refreshWith(pr({ commentSignature: [] })); // seeds
    await refreshWith(pr({ commentSignature: ['c:1#0'] }));
    await settle();
    expect(turns()).toHaveLength(1);

    free();
    comments(c1('Coverage 81%'), { id: 'discussion-2', author: 'amy', authorAssociation: 'MEMBER', body: 'Rename this' });
    await refreshWith(pr({ commentSignature: ['c:1#1', 'r:2'] }));
    await settle();
    expect(turns()).toHaveLength(2);
    expect(turns()[1][1]).toContain('Rename this');
    expect(turns()[1][1]).toContain('Coverage 81%');

    // A stranger's comment isn't sent by itself, and nor does it send an edit.
    free();
    comments(c1('Coverage 82%'), { id: 'comment-3', author: 'eve', authorAssociation: 'NONE', body: 'Hello' });
    await refreshWith(pr({ commentSignature: ['c:1#2', 'r:2', 'c:3'] }));
    await settle();
    expect(turns()).toHaveLength(2);
    expect(prStore.getAlerts(SID)).toMatchObject([{ kind: 'new_comments', count: 2 }]);
  });

  it('sends a comment edited while its turn waits as it is now, once', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: [] })); // seeds
    busy();
    comments(c1('Rename this'));
    await refreshWith(pr({ commentSignature: ['c:1#0'] }));
    await settle();
    comments(c1('Rename that'));
    await refreshWith(pr({ commentSignature: ['c:1#1'] }));
    free();
    await refreshWith(pr({ commentSignature: ['c:1#1'] }));
    await settle();
    await settle();
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('Rename that');
  });

  const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `comment-${from + i}`, author: 'amy', authorAssociation: 'MEMBER', body: `note ${from + i}.` }));

  it('sends what is new first when one turn can\'t hold them all, and only calls those sent', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: [] })); // seeds
    comments(...many(1, 30));
    await refreshWith(pr({ commentSignature: ['c:1'] }));
    await settle();
    free();
    comments(...many(1, 31));
    await refreshWith(pr({ commentSignature: ['c:1', 'c:31'] }));
    await settle();
    expect(turns()).toHaveLength(2);
    expect(turns()[1][1]).toContain('note 31.');
    expect(turns()[1][1]).not.toContain('for another turn');
  });

  it('sends the rest in later turns, each comment once, and then stops', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: [] })); // seeds
    comments(...many(1, 70));
    await refreshWith(pr({ commentSignature: ['c:1'] }));
    await settle();
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('40 more comments are for another turn');
    expect(prStore.getSentComments(SID)).toEqual(many(1, 30).map((c) => c.id));
    for (let i = 0; i < 5; i++) {
      free();
      await refreshWith(pr({ commentSignature: ['c:1'] }));
      await settle();
    }
    expect(turns()).toHaveLength(3);
    for (const { id, body } of many(1, 70)) {
      expect(prStore.getSentComments(SID), id).toContain(id);
      expect(turns().filter(([, text]) => String(text).includes(body)).length, body).toBeGreaterThan(0);
    }
  });

  /** A review comments fetch that answers when told to. */
  function slowComments() {
    let answer!: () => void;
    mockGroveBench.getPrReviewComments.mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => resolve({ list: [{ id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' }], more: false });
    }));
    return () => answer();
  }

  it('sends one turn when Address with agent runs while comments are queued', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c1'] }));
    busy();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await vi.advanceTimersByTimeAsync(0);
    free();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] })); // the wait starts

    const answer = slowComments();
    const byHand = prStore.addressReviewsWithAgent(SID);
    await settle(); // the queued one's turn comes while the fetch by hand is out
    answer();
    expect(await byHand).toBe('sent');

    free();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await settle();
    await settle();
    expect(turns()).toHaveLength(1);
    expect(mockGroveBench.getPrReviewComments).toHaveBeenCalledTimes(1);
  });

  it('sends one turn for comments that come in while the last ones are still being fetched', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c1'] }));
    const answer = slowComments();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await refreshWith(pr({ commentSignature: ['c1', 'c2', 'c3'] }));
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(turns()).toHaveLength(1);

    free();
    await refreshWith(pr({ commentSignature: ['c1', 'c2', 'c3'] }));
    await settle();
    await settle();
    expect(turns()).toHaveLength(1);
    expect(mockGroveBench.getPrReviewComments).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind for a thread deleted while its comments were being fetched', async () => {
    prStore.setAuto(SID, { addressReviews: true });
    await refreshWith(pr({ commentSignature: ['c1'] }));
    const answer = slowComments();
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));

    // As forgetConversation does.
    sessionStore.sessions = [];
    messageStore.destroySession(SID);
    prStore.clear(SID);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(prStore.alertsBySession[SID]).toBeUndefined();

    // Nothing queued: a thread with the same id later sends nothing by
    // itself, though there are comments to address.
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [
      { id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' },
    ], more: false });
    setStatus('running');
    await refreshWith(pr({ commentSignature: ['c1', 'c2'] }));
    await settle();
    await settle();
    expect(turns()).toHaveLength(0);
  });

  it('sends the queued fix first, then the comments the next time the thread is free', async () => {
    mockGroveBench.getPrReviewComments.mockResolvedValue({ list: [
      { id: 'r1', author: 'reviewer', authorAssociation: 'MEMBER', body: 'please rename this' },
    ], more: false });
    prStore.setAuto(SID, { fixCi: true, addressReviews: true });
    await refreshWith(running('sha-2'));
    busy();
    await refreshWith({ ...failing('sha-2'), commentSignature: ['c1'] });
    await vi.advanceTimersByTimeAsync(0);

    free();
    await refreshWith({ ...failing('sha-2'), commentSignature: ['c1'] });
    await settle();
    expect(turns()).toHaveLength(1);
    expect(turns()[0][1]).toContain('CI is failing');

    free();
    await refreshWith({ ...failing('sha-2'), commentSignature: ['c1'] });
    await settle();
    expect(turns()).toHaveLength(2);
    expect(turns()[1][1]).toContain('please rename this');
  });
});

describe('push errors', () => {
  const IPC_WRAPPED = "Error invoking remote method 'git:push': Error: ! [rejected] feat/x -> feat/x (fetch first)";

  async function failPush() {
    mockGroveBench.push.mockRejectedValueOnce(new Error(IPC_WRAPPED));
    await expect(prStore.push(SID)).rejects.toThrow();
  }

  it("keeps git's own words, without Electron's IPC wrapper", async () => {
    setStatus('running');
    await failPush();
    expect(prStore.getPushError(SID)).toBe('! [rejected] feat/x -> feat/x (fetch first)');
  });

  it('clears on the next successful push', async () => {
    setStatus('running');
    await failPush();
    await prStore.push(SID);
    expect(prStore.getPushError(SID)).toBe('');
  });

  it('clears once the branch has nothing left to push (pushed from elsewhere)', async () => {
    setStatus('running');
    await failPush();
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: 'origin/feat/x', ahead: 0, behind: 0 });
    await prStore.refresh(SID, true);
    expect(prStore.getPushError(SID)).toBe('');
  });

  it('is not cleared by a poll that started before the push failed', async () => {
    setStatus('running');
    let finishSync!: (v: { upstream: string; ahead: number; behind: number }) => void;
    mockGroveBench.getGitSyncStatus.mockReturnValueOnce(new Promise((r) => { finishSync = r; }));
    const poll = prStore.refresh(SID, true); // counted before the new commit

    await failPush();
    finishSync({ upstream: 'origin/feat/x', ahead: 0, behind: 0 });
    await poll;

    expect(prStore.getPushError(SID)).toContain('rejected');
  });

  it('stays for a branch that was never pushed, which also reports ahead 0', async () => {
    setStatus('running');
    await failPush();
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: null, ahead: 0, behind: 0 });
    await prStore.refresh(SID, true);
    expect(prStore.getPushError(SID)).toContain('rejected');
  });

  it('is told in a message, naming the branch, when the thread is on another one by then', async () => {
    setStatus('running');
    sessionStore.clearError();
    await failPush();
    expect(sessionStore.error).toBeNull();

    const failsElsewhere = async (push: 'push' | 'pushBaseBranch', said: string) => {
      setStatus('running');
      mockGroveBench[push].mockImplementationOnce(async () => {
        sessionStore.sessions = [{ id: SID, branch: 'feat/y', repoPath: 'C:/repo', status: 'running' }];
        throw new Error(said);
      });
      await expect(push === 'push' ? prStore.push(SID) : prStore.pushBase(SID)).rejects.toThrow();
      return sessionStore.error;
    };
    expect(await failsElsewhere('push', '2 tests failed')).toBe('Pushing feat/x failed: 2 tests failed');
    expect(await failsElsewhere('push', `${'x'.repeat(4000)}2 tests failed`)).toMatch(/^Pushing feat\/x failed: …x+2 tests failed$/);
    expect(await failsElsewhere('pushBaseBranch', 'refused')).toBe('Pushing the base branch failed: refused');
    // Still there under its own branch.
    setStatus('running');
    expect(prStore.getPushError(SID)).toBe('refused');
    sessionStore.clearError();
  });

  it('only applies to the branch it was pushing', async () => {
    setStatus('running');
    await failPush();
    sessionStore.sessions = [{ id: SID, branch: 'feat/y', repoPath: 'C:/repo', status: 'running' }];
    expect(prStore.getPushError(SID)).toBe('');
  });
});

describe('auto toggles', () => {
  const OTHER = 'pr-test-restored';
  afterEach(() => prStore.clear(OTHER));

  it('are saved per conversation', () => {
    prStore.setAuto(SID, { fixCi: true });
    expect(JSON.parse(localStorage.getItem(`grove-bench:pr-auto:${SID}`)!)).toEqual({ fixCi: true, addressReviews: false });
    expect(prStore.getAuto(OTHER)).toEqual({ fixCi: false, addressReviews: false });
  });

  it('come back after a restart', () => {
    localStorage.setItem(`grove-bench:pr-auto:${OTHER}`, JSON.stringify({ addressReviews: true }));
    expect(prStore.getAuto(OTHER)).toEqual({ fixCi: false, addressReviews: true });
  });

  it('are forgotten when turned off or the conversation is deleted', () => {
    prStore.setAuto(SID, { fixCi: true });
    prStore.setAuto(SID, { fixCi: false });
    expect(localStorage.getItem(`grove-bench:pr-auto:${SID}`)).toBeNull();

    prStore.setAuto(OTHER, { addressReviews: true });
    prStore.clear(OTHER);
    expect(localStorage.getItem(`grove-bench:pr-auto:${OTHER}`)).toBeNull();
    expect(prStore.getAuto(OTHER)).toEqual({ fixCi: false, addressReviews: false });
  });
});

describe('reruns of failed jobs', () => {
  const run = { repo: 'o/r', runId: '900', jobs: [{ id: '901', name: 'e2e' }] };
  const failing = () => pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [run] });

  beforeEach(() => {
    // What GitHub shows just after the request: the run still failed.
    mockGroveBench.getPrs.mockResolvedValue([failing()]);
  });

  afterEach(() => {
    vi.useRealTimers();
    prStore.clear(SID);
  });

  it('marks a run as requested, and lets it be asked again once the mark runs out', async () => {
    vi.useFakeTimers();
    await prStore.rerunFailedJobs(SID, run);
    expect(mockGroveBench.rerunPrFailedJobs).toHaveBeenCalledTimes(1);
    expect(prStore.getRerun(SID, '900')).toBe('requested');

    await prStore.rerunFailedJobs(SID, run);
    expect(mockGroveBench.rerunPrFailedJobs).toHaveBeenCalledTimes(1);

    // A change to the state, so a screen showing it redraws.
    vi.advanceTimersByTime(3 * 60_000);
    expect(prStore.rerunsBySession[SID]).toEqual({});
    await prStore.rerunFailedJobs(SID, run);
    expect(mockGroveBench.rerunPrFailedJobs).toHaveBeenCalledTimes(2);
  });

  it('drops the mark when GitHub refuses, passing on the reason without the IPC wrapping', async () => {
    mockGroveBench.rerunPrFailedJobs.mockRejectedValueOnce(new Error("Error invoking remote method 'pr:rerunFailed': Error: GitHub refused the rerun: HTTP 403: Must have admin rights to Repository."));
    await expect(prStore.rerunFailedJobs(SID, run)).rejects.toThrow(/^GitHub refused the rerun: HTTP 403: Must have admin rights to Repository\.$/);
    expect(prStore.getRerun(SID, '900')).toBeUndefined();
  });

  it('keeps the mark when GitHub didn\'t answer in time, as the rerun may have started', async () => {
    mockGroveBench.rerunPrFailedJobs.mockRejectedValueOnce(new Error(`Error invoking remote method 'pr:rerunFailed': Error: ${CI_RERUN_UNANSWERED}`));
    await expect(prStore.rerunFailedJobs(SID, run)).rejects.toThrow(CI_RERUN_UNANSWERED);
    expect(prStore.getRerun(SID, '900')).toBe('requested');
  });

  it('drops the mark once the failed jobs are a new attempt\'s, or the run is going', async () => {
    setStatus('running');
    await prStore.rerunFailedJobs(SID, run);
    expect(prStore.getRerun(SID, '900')).toBe('requested');

    // Still the same failed job: GitHub hasn't started the rerun yet.
    await refreshWith(failing());
    expect(prStore.getRerun(SID, '900')).toBe('requested');

    // The rerun ran and failed again, between two polls: a new job id.
    await refreshWith(pr({ checks: { total: 1, passed: 0, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [{ ...run, jobs: [{ id: '911', name: 'e2e' }] }] }));
    expect(prStore.getRerun(SID, '900')).toBeUndefined();

    await refreshWith(failing());
    await prStore.rerunFailedJobs(SID, run);
    await refreshWith(pr({ checks: { total: 2, passed: 0, failed: 1, pending: 1 }, failingChecks: ['e2e'], failingRuns: [{ ...run, pending: true }] }));
    expect(prStore.getRerun(SID, '900')).toBeUndefined();
  });
});
