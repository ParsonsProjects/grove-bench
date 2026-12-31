import { describe, it, expect } from 'vitest';
import { detectPrEvents, newPrWatchState } from './pr-watch.js';
import type { PrInfo } from '../../shared/types.js';

function pr(overrides: Partial<PrInfo> = {}): PrInfo {
  return {
    number: 1,
    url: 'u',
    state: 'OPEN',
    headSha: 'sha1',
    checks: { total: 3, passed: 3, failed: 0, pending: 0 },
    failingChecks: [],
    commentSignature: [],
    ...overrides,
  };
}

describe('detectPrEvents()', () => {
  it('seeds silently on the first poll — no alerts for pre-existing state', () => {
    const state = newPrWatchState();
    const events = detectPrEvents(state, pr({
      checks: { total: 3, passed: 1, failed: 2, pending: 0 },
      failingChecks: ['test', 'lint'],
      commentSignature: ['c:1', 'r:2'],
    }));
    expect(events).toEqual([]);
    expect(state.seeded).toBe(true);
  });

  it('reports a failure appearing after the baseline', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr()); // seed: green
    const events = detectPrEvents(state, pr({
      checks: { total: 3, passed: 2, failed: 1, pending: 0 },
      failingChecks: ['test'],
    }));
    expect(events).toEqual([{ kind: 'ci_failed', checks: ['test'] }]);
  });

  it('does not re-alert the same failing commit on subsequent polls', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr());
    const failing = pr({ checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['test'] });
    detectPrEvents(state, failing);
    expect(detectPrEvents(state, failing)).toEqual([]);
  });

  it('alerts again when a new commit fails', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr());
    detectPrEvents(state, pr({ headSha: 'sha1', checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['test'] }));
    const events = detectPrEvents(state, pr({ headSha: 'sha2', checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['lint'] }));
    expect(events).toEqual([{ kind: 'ci_failed', checks: ['lint'] }]);
  });

  it('re-arms after checks recover on the same commit', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr());
    const failing = pr({ checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['test'] });
    detectPrEvents(state, failing);       // alert
    detectPrEvents(state, pr());          // green again on sha1 → re-arm
    expect(detectPrEvents(state, failing)).toEqual([{ kind: 'ci_failed', checks: ['test'] }]);
  });

  it('re-arms when the failed checks run again on the same commit (a rerun)', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr());
    const failing = pr({ checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['test'] });
    detectPrEvents(state, failing);                                                          // alert
    detectPrEvents(state, pr({ checks: { total: 3, passed: 2, failed: 0, pending: 1 } }));   // rerun going
    expect(detectPrEvents(state, failing)).toEqual([{ kind: 'ci_failed', checks: ['test'] }]);
  });

  it('does not re-arm while a failed check stays failed and others still run', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr());
    const failingWhileRunning = pr({ checks: { total: 3, passed: 1, failed: 1, pending: 1 }, failingChecks: ['test'] });
    detectPrEvents(state, failingWhileRunning);
    expect(detectPrEvents(state, failingWhileRunning)).toEqual([]);
    expect(detectPrEvents(state, pr({ checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['test'] }))).toEqual([]);
  });

  it('reports new comments once', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr({ commentSignature: ['c:1'] })); // seed
    const events = detectPrEvents(state, pr({ commentSignature: ['c:1', 'c:2', 'r:3'] }));
    expect(events).toEqual([{ kind: 'new_comments', count: 2, edited: 0 }]);
    expect(detectPrEvents(state, pr({ commentSignature: ['c:1', 'c:2', 'r:3'] }))).toEqual([]);
  });

  it('says how many of them are edits of ones seen before', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr({ commentSignature: ['c:1#aa', 'c:2'] })); // seed
    expect(detectPrEvents(state, pr({ commentSignature: ['c:1#bb', 'c:2'] }))).toEqual([{ kind: 'new_comments', count: 1, edited: 1 }]);
    expect(detectPrEvents(state, pr({ commentSignature: ['c:1#cc', 'c:2', 'c:3#aa'] }))).toEqual([{ kind: 'new_comments', count: 2, edited: 1 }]);
  });

  it("doesn't count comments hidden on GitHub as new, and does once they are shown", () => {
    const state = newPrWatchState();
    const poll = (...commentSignature: string[]) => detectPrEvents(state, pr({ commentSignature }));
    poll('c:1#aa', 'c:2'); // seed
    expect(poll('c:1#aa', 'c:2', 'c:3#hidden')).toEqual([]);
    // One hidden since, which leaves the others as they were.
    expect(poll('c:1#hidden', 'c:2', 'c:3#hidden')).toEqual([]);
    expect(poll('c:1#hidden', 'c:2', 'c:3#bb')).toEqual([{ kind: 'new_comments', count: 1, edited: 0 }]);
    expect(poll('c:1#aa', 'c:2', 'c:3#bb')).toEqual([{ kind: 'new_comments', count: 1, edited: 0 }]);
    expect(poll('c:1#aa', 'c:2', 'c:3#bb')).toEqual([]);
  });

  it('reseeds when a different PR number appears on the branch', () => {
    const state = newPrWatchState();
    detectPrEvents(state, pr({ number: 10, commentSignature: ['c:1'] })); // seed PR #10
    detectPrEvents(state, pr({ number: 10, state: 'CLOSED' }));           // closed → ignored
    // New PR #12 with pre-existing comments and a failing check: not news
    const events = detectPrEvents(state, pr({
      number: 12,
      commentSignature: ['c:5', 'r:6'],
      checks: { total: 1, passed: 0, failed: 1, pending: 0 },
      failingChecks: ['test'],
    }));
    expect(events).toEqual([]);
    // ...but feedback arriving after that baseline is
    expect(detectPrEvents(state, pr({ number: 12, commentSignature: ['c:5', 'r:6', 'c:7'] })))
      .toEqual([{ kind: 'new_comments', count: 1, edited: 0 }]);
  });

  it('is silent for null, merged, or closed PRs', () => {
    const state = newPrWatchState();
    expect(detectPrEvents(state, null)).toEqual([]);
    expect(detectPrEvents(state, pr({ state: 'MERGED' }))).toEqual([]);
    expect(state.seeded).toBe(false);
  });
});
