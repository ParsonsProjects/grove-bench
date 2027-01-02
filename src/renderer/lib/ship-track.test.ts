import { describe, it, expect } from 'vitest';
import { shipTrack, prShipTrack, type ShipTrackInput } from './ship-track.js';
import type { PrInfo } from '../../shared/types.js';

const pushed = { upstream: 'origin/feat', ahead: 0, behind: 0 };
const pr = (over: Partial<PrInfo> = {}): PrInfo => ({ number: 42, url: 'https://github.com/o/r/pull/42', state: 'OPEN', ...over });

function track(over: Partial<ShipTrackInput> = {}) {
  return shipTrack({ sync: pushed, pr: null, pushFailed: false, canCreatePr: false, ...over });
}
/** Each step as "Label: state (detail)". */
function steps(over: Partial<ShipTrackInput> = {}) {
  return track(over).steps.map((s) => `${s.label}: ${s.state}${s.detail ? ` (${s.detail})` : ''}`);
}

describe('shipTrack', () => {
  it('asks for a push when commits wait, and marks it', () => {
    const t = track({ sync: { ...pushed, ahead: 2 } });
    expect(t.steps[0]).toMatchObject({ state: 'next', detail: '2 commits to push' });
    expect(t.actionable).toBe(true);
    expect(t.summary).toBe('2 commits to push');
  });

  it('does not mark a branch that was never pushed: git reports nothing ahead', () => {
    const t = track({ sync: { upstream: null, ahead: 0, behind: 0 }, canCreatePr: true });
    expect(steps({ sync: { upstream: null, ahead: 0, behind: 0 }, canCreatePr: true }).slice(0, 2)).toEqual([
      'Push: todo (not pushed yet)',
      'PR: todo (none yet)',
    ]);
    expect(t.actionable).toBe(false);
    expect(t.summary).toBe('not pushed yet, no PR yet');
  });

  it('offers to publish a project with no remote, without calling for it', () => {
    const sync = { upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' as const };
    const t = track({ sync, canPublish: true });
    expect(t.next).toMatchObject({ action: 'publish', tone: 'wait' });
    expect(t.actionable).toBe(false);
    expect(t.summary).toBe('project not on GitHub');
    // Without gh it can't, and says no more than where it stands.
    expect(track({ sync }).next?.action).toBeUndefined();
  });

  it('asks for the base branch first when nothing is on origin, a failed push or not', () => {
    const sync = { upstream: null, ahead: 0, behind: 0, unpublished: 'empty' as const };
    expect(track({ sync }).next).toMatchObject({ action: 'push-base', tone: 'act' });
    expect(track({ sync, pushFailed: true }).next?.action).toBe('push-base');
  });

  it('offers a PR once pushed', () => {
    const t = track({ canCreatePr: true });
    expect(t.steps[1]).toMatchObject({ state: 'next', detail: 'none yet' });
    expect(t.actionable).toBe(true);
  });

  it('marks a failed push, whatever else is true', () => {
    const t = track({ pushFailed: true, pr: pr() });
    expect(t.steps[0]).toMatchObject({ state: 'failed', detail: 'push failed' });
    expect(t.actionable).toBe(true);
  });

  it('says how far behind an up-to-date branch is', () => {
    expect(track({ sync: { ...pushed, behind: 3 } }).steps[0].detail).toBe('up to date, 3 behind');
  });

  it('follows an open PR through checks and review', () => {
    expect(steps({ pr: pr({ checks: { total: 3, passed: 1, failed: 0, pending: 2 }, reviewDecision: 'REVIEW_REQUIRED' }) })).toEqual([
      'Push: done (up to date)',
      'PR: done (#42 open)',
      'Checks: running (1 of 3 passed, 2 running)',
      'Review: todo (review required)',
      'Merge: todo',
    ]);
  });

  it('marks failed checks and requested changes on an open PR', () => {
    const failing = track({ pr: pr({ checks: { total: 2, passed: 1, failed: 1, pending: 0 } }) });
    expect(failing.steps[2].state).toBe('failed');
    expect(failing.actionable).toBe(true);
    expect(failing.summary).toBe('up to date, PR #42 open, checks: 1 of 2 failed');

    // Checks still running on top of a failure are counted too.
    expect(track({ pr: pr({ checks: { total: 4, passed: 1, failed: 1, pending: 2 } }) }).steps[2].detail).toBe('1 of 4 failed, 2 running');

    const changes = track({ pr: pr({ reviewDecision: 'CHANGES_REQUESTED' }) });
    expect(changes.steps[3].state).toBe('attention');
    expect(changes.actionable).toBe(true);
  });

  it('leaves nothing to do on a closed PR, and greys its open steps', () => {
    const t = track({ pr: pr({ state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 }, reviewDecision: 'CHANGES_REQUESTED' }) });
    expect(t.steps.map((s) => s.state)).toEqual(['done', 'closed', 'closed', 'closed', 'closed']);
    expect(t.steps[4].detail).toBe('closed without merging');
    expect(t.actionable).toBe(false);
  });

  it('ends purple once merged', () => {
    const t = track({ pr: pr({ state: 'MERGED', checks: { total: 2, passed: 2, failed: 0, pending: 0 }, reviewDecision: 'APPROVED' }) });
    expect(steps({ pr: pr({ state: 'MERGED', checks: { total: 2, passed: 2, failed: 0, pending: 0 }, reviewDecision: 'APPROVED' }) })).toEqual([
      'Push: done (up to date)',
      'PR: done (#42 merged)',
      'Checks: done (2 passed)',
      'Review: done (approved)',
      'Merge: merged (merged)',
    ]);
    expect(t.actionable).toBe(false);
  });

  it('calls a draft a draft, and a PR with no checks or reviewers done for those steps', () => {
    expect(steps({ pr: pr({ isDraft: true, reviewDecision: '' }) }).slice(1, 4)).toEqual([
      'PR: done (#42 draft)',
      'Checks: done (none reported)',
      'Review: done (none required)',
    ]);
  });

  it('sums the steps up as one icon: shape for how far, colour for what matters most', () => {
    const stage = (over: Partial<ShipTrackInput> = {}) => track(over).stage;
    const passed = { total: 2, passed: 2, failed: 0, pending: 0 };
    expect(stage({ sync: { upstream: null, ahead: 0, behind: 0 } })).toEqual({ icon: 'branch', state: 'todo' });
    expect(stage({ pushFailed: true })).toEqual({ icon: 'branch', state: 'failed' });
    // A draft can't be merged yet: never green, however far its steps got.
    expect(stage({ pr: pr({ isDraft: true, checks: passed, reviewDecision: '' }) })).toEqual({ icon: 'draft', state: 'todo' });
    expect(stage({ pr: pr({ checks: passed, reviewDecision: 'APPROVED' }) })).toEqual({ icon: 'pr', state: 'done' });
    expect(stage({ pr: pr({ checks: passed, reviewDecision: 'REVIEW_REQUIRED' }) })).toEqual({ icon: 'pr', state: 'todo' });
    expect(stage({ pr: pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 } }) })).toEqual({ icon: 'pr', state: 'running' });
    // A failure outranks changes requested, which outranks checks running.
    expect(stage({ pr: pr({ checks: { total: 3, passed: 0, failed: 1, pending: 2 }, reviewDecision: 'CHANGES_REQUESTED' }) }).state).toBe('failed');
    expect(stage({ pr: pr({ checks: { total: 2, passed: 1, failed: 0, pending: 1 }, reviewDecision: 'CHANGES_REQUESTED' }) }).state).toBe('attention');
    // A merged PR's failed checks are greyed as closed; it is still merged.
    expect(stage({ pr: pr({ state: 'MERGED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } }) })).toEqual({ icon: 'merged', state: 'merged' });
    expect(stage({ pushFailed: true, pr: pr({ state: 'MERGED' }) })).toEqual({ icon: 'merged', state: 'failed' });
    expect(stage({ pr: pr({ state: 'CLOSED' }) })).toEqual({ icon: 'closed', state: 'closed' });
  });

  it("reads another PR on its own, not by the thread's branch", () => {
    // Its branch's push state isn't fetched: done, and nothing said about it.
    expect(prShipTrack(pr()).summary).toBe('PR #42 open');
    expect(prShipTrack(pr()).stage).toEqual({ icon: 'pr', state: 'done' });
    expect(prShipTrack(pr({ reviewDecision: 'CHANGES_REQUESTED' })).stage.state).toBe('attention');
    expect(prShipTrack(pr({ state: 'CLOSED', checks: { total: 1, passed: 0, failed: 1, pending: 0 } })).stage).toEqual({ icon: 'closed', state: 'closed' });
  });

  it('has something to say before anything happened', () => {
    expect(track({ sync: { upstream: null, ahead: 0, behind: 0 } }).summary).toBe('not pushed yet');
    expect(track().summary).toBe('up to date');
  });
});

describe('shipTrack next', () => {
  const failing = { total: 3, passed: 2, failed: 1, pending: 0 };
  const running = { total: 3, passed: 2, failed: 0, pending: 1 };
  const green = { total: 3, passed: 3, failed: 0, pending: 0 };
  /** The Next notice as "tone: headline [action]", and whether the lozenge is marked. */
  function next(over: Partial<ShipTrackInput> = {}) {
    const t = track(over);
    return { next: t.next && `${t.next.tone}: ${t.next.headline}${t.next.action ? ` [${t.next.action}]` : ''}`, marked: t.actionable };
  }

  it('says nothing with no PR when none can be made here', () => {
    expect(next()).toEqual({ next: null, marked: false });
  });

  it('puts a failed push first', () => {
    expect(next({ pushFailed: true, pr: pr({ checks: failing }) })).toEqual({ next: 'act: Push failed [retry-push]', marked: true });
  });

  it('says why a push would be refused, rather than offer it, when origin has commits too', () => {
    const sync = { upstream: 'origin/feat', ahead: 2, behind: 1 };
    const refused = { next: "act: GitHub has 1 commit this branch doesn't [catch-up]", marked: true };
    expect(next({ sync, branch: 'feat', pr: pr() })).toEqual(refused);
    expect(next({ sync, branch: 'feat', pr: pr(), pushFailed: true })).toEqual(refused);
    expect(track({ sync, branch: 'feat', pr: pr() }).steps[0]).toMatchObject({ state: 'attention', detail: '2 commits to push, 1 to pull first' });

    // The base branch, under the merged PR of another one: still its own.
    const merged = pr({ state: 'MERGED', headRefName: 'feat', baseRefName: 'main' });
    expect(next({ sync: { ...sync, upstream: 'origin/main' }, branch: 'main', pr: merged })).toEqual(refused);

    // A new branch still following origin/main: its push makes its own copy.
    expect(next({ sync: { ...sync, upstream: 'origin/main' }, branch: 'feat', pr: pr() })).toEqual({ next: 'act: 2 commits not pushed [push]', marked: true });
  });

  it('offers a push over a ready PR, whose branch was pruned here too, and a merge beside it', () => {
    const ready = pr({ checks: green, mergeState: 'clean', headRefName: 'feat', baseRefName: 'main' });
    const t = track({ sync: { upstream: null, ahead: 2, behind: 0 }, branch: 'feat', pr: ready });
    expect(t.next).toMatchObject({ headline: '2 commits not pushed', action: 'push', tone: 'act', canMerge: true });
    expect(t.steps[0]).toMatchObject({ state: 'next', detail: '2 commits to push' });
    // GitHub wouldn't merge it as it stands, or it is a draft: no merge offered.
    expect(track({ sync: { ...pushed, ahead: 2 }, branch: 'feat', pr: { ...ready, mergeState: 'blocked' } }).next?.canMerge).toBeUndefined();
    expect(track({ sync: { ...pushed, ahead: 2 }, branch: 'feat', pr: { ...ready, isDraft: true } }).next?.canMerge).toBeUndefined();
    expect(track({ sync: { ...pushed, ahead: 2 }, branch: 'feat', pr: { ...ready, autoMerge: true } }).next?.detail).toContain('Auto-merge is on');
  });

  it("says a ready PR has commits this branch doesn't, before it is merged", () => {
    const ready = pr({ checks: green, mergeState: 'clean', headRefName: 'feat' });
    const behind = track({ sync: { ...pushed, behind: 2 }, branch: 'feat', pr: ready });
    expect(behind.next).toMatchObject({ headline: "GitHub has 2 commits this branch doesn't", action: 'catch-up', tone: 'act', canMerge: true });
    const unfetched = track({ sync: { ...pushed, unfetched: true }, branch: 'feat', pr: ready });
    expect(unfetched.next).toMatchObject({ headline: "GitHub has commits this branch doesn't", action: 'catch-up', canMerge: true });
    expect(unfetched.steps[0].detail).toBe('GitHub has newer commits');
    // Both ways round, and not fetched: a push would be refused as well.
    expect(next({ sync: { ...pushed, ahead: 1, unfetched: true }, branch: 'feat', pr: ready })).toEqual({ next: "act: GitHub has commits this branch doesn't [catch-up]", marked: true });
    // Once merged or closed there is nothing to pull.
    expect(next({ sync: { upstream: null, ahead: 0, behind: 0, unfetched: true }, branch: 'feat', pr: pr({ state: 'MERGED', baseRefName: 'main' }) }).next).toBe('done: Merged into main [tidy]');
  });

  it("doesn't offer a push to origin for a PR whose branch is in a fork, and says where it goes", () => {
    const fork = pr({ checks: green, mergeState: 'clean', headRefName: 'feat', headRepo: 'alice/app' });
    const t = track({ sync: { upstream: null, ahead: 2, behind: 0 }, branch: 'feat', pr: fork });
    expect(t.next).toMatchObject({ headline: '2 commits not pushed', tone: 'act', canMerge: true });
    expect(t.next?.action).toBeUndefined();
    expect(t.next?.detail).toContain('alice/app');
    expect(next({ sync: { upstream: 'fork/feat', ahead: 2, behind: 1 }, branch: 'feat', pr: fork }).next).toBe("act: GitHub has 1 commit this branch doesn't [catch-up]");
  });

  it("doesn't call a PR ready when GitHub says a check that isn't shown hasn't passed", () => {
    const t = track({ sync: pushed, pr: pr({ checks: { ...green, total: 100, passed: 100 }, mergeState: 'unstable', viewerIsAuthor: true }) });
    expect(t.next).toMatchObject({ headline: "Some checks haven't passed", action: 'open-pr', tone: 'act', canMerge: true });
    expect(t.stage.state).toBe('todo');
    expect(t.steps.find((s) => s.id === 'checks')).toMatchObject({ state: 'todo', detail: "some haven't passed" });
    expect(t.steps.find((s) => s.id === 'merge')?.state).toBe('todo');
  });

  it('counts skipped checks as skipped, not as passed', () => {
    const detail = (checks: PrInfo['checks']) => track({ sync: pushed, pr: pr({ checks }) }).steps.find((s) => s.id === 'checks')?.detail;
    expect(detail({ total: 3, passed: 1, failed: 0, pending: 0, skipped: 2 })).toBe('1 passed, 2 skipped');
    expect(detail({ total: 2, passed: 0, failed: 0, pending: 0, skipped: 2 })).toBe('2 skipped');
    expect(detail({ total: 4, passed: 1, failed: 0, pending: 1, skipped: 2 })).toBe('1 of 2 passed, 1 running');
    expect(detail({ total: 4, passed: 1, failed: 1, pending: 0, skipped: 2 })).toBe('1 of 2 failed');
    const running = track({ sync: pushed, pr: pr({ checks: { total: 4, passed: 1, failed: 0, pending: 1, skipped: 2 } }) }).next;
    expect(running?.detail).toBe('1 of 2 passed.');
    expect(track({ sync: pushed, pr: pr({ checks: { total: 4, passed: 1, failed: 1, pending: 0, skipped: 2 } }) }).next?.headline).toBe('1 of 2 checks failed');
  });

  it('puts changes requested before a merge GitHub would take, which stays beside it', () => {
    const asked = pr({ checks: green, reviewDecision: 'CHANGES_REQUESTED', mergeState: 'clean', reviewers: [{ login: 'alice', state: 'changes_requested' }] });
    expect(track({ sync: pushed, pr: asked }).next).toMatchObject({ headline: 'Changes requested', detail: 'From alice.', action: 'address-reviews', canMerge: true });
    // The branch's rules stop it: no merge to offer.
    expect(track({ sync: pushed, pr: { ...asked, mergeState: 'blocked' } }).next?.canMerge).toBeUndefined();
  });

  it('knows of more work since the merge when the branch is gone from GitHub', () => {
    expect(next({ canCreatePr: true, sync: { upstream: null, ahead: 1, behind: 0 }, pr: pr({ state: 'MERGED' }) })).toEqual({ next: 'act: More work since #42 merged [create-pr]', marked: true });
  });

  it('knows of more work pushed since the merge, and when it can\'t tell', () => {
    const merged = pr({ state: 'MERGED', baseRefName: 'main', headRefName: 'feat' });
    expect(next({ canCreatePr: true, branch: 'feat', sync: { ...pushed, sinceMerge: 2 }, pr: merged })).toEqual({ next: 'act: More work since #42 merged [create-pr]', marked: true });
    const unsure = track({ canCreatePr: true, branch: 'feat', sync: { upstream: null, ahead: 0, behind: 0, uncounted: true }, pr: merged });
    expect(unsure.steps[0].detail).toBe("can't tell what isn't pushed");
    expect(unsure.next).toMatchObject({ headline: 'Merged into main', action: 'tidy', detail: expect.stringContaining("can't tell if this branch has more work") });
    // One followed from another branch isn't what this branch's work came after.
    expect(next({ canCreatePr: true, branch: 'feat', sync: { ...pushed, ahead: 1 }, pr: { ...merged, headRefName: 'other' } }).next).toBe('act: No open PR from feat [create-pr]');
  });

  it("doesn't hold up a PR from another branch for the commits on this one", () => {
    const other = pr({ checks: green, mergeState: 'clean', headRefName: 'part-2' });
    expect(next({ sync: { ...pushed, ahead: 2 }, branch: 'feat', pr: other }).next).toBe('done: Ready to merge [merge]');
  });

  it('offers a PR, by the agent, once pushed or with commits waiting; before that only shows the way', () => {
    expect(next({ canCreatePr: true })).toEqual({ next: 'act: No PR yet [create-pr]', marked: true });
    expect(next({ canCreatePr: true, sync: { upstream: null, ahead: 0, behind: 0 } })).toEqual({ next: 'wait: Not pushed yet [create-pr]', marked: false });
    expect(next({ canCreatePr: true, sync: { ...pushed, ahead: 1 }, pr: pr({ state: 'MERGED' }) })).toEqual({ next: 'act: More work since #42 merged [create-pr]', marked: true });
  });

  it('pushes first on an open PR, and says the failed checks are on the pushed commit', () => {
    const t = track({ sync: { ...pushed, ahead: 1 }, pr: pr({ checks: failing }) });
    expect(t.next).toMatchObject({ step: 'push', headline: '1 commit not pushed', action: 'push', tone: 'act' });
    expect(t.next?.detail).toContain('ran on the last pushed commit');
  });

  it('fixes failed checks, then answers requested changes, naming who asked', () => {
    expect(next({ pr: pr({ checks: failing, reviewDecision: 'CHANGES_REQUESTED' }) })).toEqual({ next: 'act: 1 of 3 checks failed [fix-ci]', marked: true });
    const t = track({ pr: pr({ checks: green, reviewDecision: 'CHANGES_REQUESTED', reviewers: [{ login: 'alice', state: 'changes_requested' }, { login: 'bob', state: 'approved' }] }) });
    expect(t.next).toMatchObject({ headline: 'Changes requested', detail: 'From alice.', action: 'address-reviews', tone: 'act' });
  });

  it('waits for the reviewer once no comment is left to answer, after what else the PR needs', () => {
    const asked = pr({ checks: green, reviewDecision: 'CHANGES_REQUESTED', reviewers: [{ login: 'alice', state: 'changes_requested' }] });
    expect(next({ pr: asked, openComments: 2 })).toEqual({ next: 'act: Changes requested [address-reviews]', marked: true });
    expect(next({ pr: asked, openComments: 0 })).toEqual({ next: 'wait: Waiting for another review [open-pr]', marked: false });
    expect(track({ pr: asked, openComments: 0 }).next?.detail).toBe('No comments are left to answer. alice asked for changes and has to look again.');
    expect(next({ pr: { ...asked, mergeState: 'dirty', baseRefName: 'main' }, openComments: 0 }).next).toContain('Conflicts with main');
  });

  it('calls for conflicts and a branch behind its base, but only waits on a draft, running checks or a review', () => {
    expect(next({ pr: pr({ checks: green, mergeState: 'dirty', baseRefName: 'main' }) })).toEqual({ next: 'act: Conflicts with main [resolve-conflicts]', marked: true });
    expect(next({ pr: pr({ checks: green, mergeState: 'behind', baseRefName: 'main' }) })).toEqual({ next: 'act: Behind main [update-branch]', marked: true });
    expect(next({ pr: pr({ checks: green, isDraft: true, mergeState: 'draft' }) })).toEqual({ next: 'wait: Draft PR [mark-ready]', marked: false });
    expect(next({ pr: pr({ checks: running }) })).toEqual({ next: 'wait: Checks running [auto-merge]', marked: false });
    expect(track({ pr: pr({ checks: green, reviewDecision: 'REVIEW_REQUIRED', requestedReviewers: ['bob', 'api-team'] }) }).next)
      .toMatchObject({ headline: 'Waiting for a review', detail: 'It needs an approving review to merge into the base branch. Asked of bob, api-team.', action: 'auto-merge', tone: 'wait', skips: ['An approving review (it has none yet)'] });
  });

  it('marks a PR GitHub says is ready, unless auto-merge will merge it', () => {
    expect(next({ pr: pr({ checks: green, reviewDecision: 'APPROVED', mergeState: 'clean' }) })).toEqual({ next: 'done: Ready to merge [merge]', marked: true });
    expect(next({ pr: pr({ checks: green, mergeState: 'clean', autoMerge: true }) })).toEqual({ next: 'wait: Auto-merge is on [disable-auto-merge]', marked: false });
    // Ready, but someone else's to merge: no mark.
    expect(next({ pr: pr({ checks: green, mergeState: 'clean', viewerIsAuthor: false }) })).toEqual({ next: 'done: Ready to merge [merge]', marked: false });
  });

  it('colours the merge step, and the lozenge, by GitHub\'s verdict', () => {
    const conflicts = track({ pr: pr({ checks: green, reviewDecision: 'APPROVED', mergeState: 'dirty' }) });
    expect(conflicts.steps[4]).toMatchObject({ state: 'attention', detail: 'conflicts' });
    expect(conflicts.stage.state).toBe('attention');
    expect(track({ pr: pr({ checks: green, mergeState: 'behind' }) }).steps[4]).toMatchObject({ state: 'attention', detail: 'behind its base' });
    expect(track({ pr: pr({ checks: green, mergeState: 'clean' }) }).steps[4]).toMatchObject({ state: 'next', detail: 'ready' });
    expect(track({ pr: pr({ checks: green, mergeState: 'blocked' }) }).steps[4].state).toBe('todo');
  });

  it("isn't green for a PR GitHub blocks for a reason it doesn't list, and says so", () => {
    const blocked = pr({ checks: green, reviewDecision: 'APPROVED', mergeState: 'blocked', baseRefName: 'main' });
    const t = track({ sync: pushed, pr: blocked });
    expect(t.stage.state).toBe('todo');
    expect(t.steps[4]).toMatchObject({ state: 'todo', detail: 'blocked' });
    expect(t.next?.detail).toContain("A rule on main isn't met, and GitHub doesn't say which here");
    expect(t.next?.detail).toContain('which you can resolve under Comments');
    expect(track({ sync: pushed, pr: { ...blocked, mergeState: 'clean' } }).stage.state).toBe('done');
    // One it does list is said in its own words.
    expect(track({ sync: pushed, pr: { ...blocked, reviewDecision: 'REVIEW_REQUIRED' } }).steps[4].detail).toBe('');
  });

  it('waits on a rule or on GitHub\'s verdict, and finishes on a merged PR', () => {
    expect(next({ pr: pr({ checks: green, mergeState: 'blocked' }) })).toEqual({ next: 'wait: Blocked [auto-merge]', marked: false });
    expect(next({ pr: pr({ checks: green }) })).toEqual({ next: 'wait: Waiting for GitHub [open-pr]', marked: false });
    expect(next({ pr: pr({ state: 'MERGED' }) })).toEqual({ next: 'done: Merged into its base [tidy]', marked: false });
    expect(next({ pr: pr({ state: 'MERGED', baseRefName: 'main' }), canCreatePr: true })).toEqual({ next: 'done: Merged into main [tidy]', marked: false });
    expect(next({ pr: pr({ state: 'CLOSED' }), canCreatePr: true })).toEqual({ next: 'wait: #42 closed without merging [create-pr]', marked: false });
  });
});
