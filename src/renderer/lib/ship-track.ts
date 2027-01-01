import type { GitSyncStatus, PrChecksSummary, PrInfo } from '../../shared/types.js';

/**
 * A branch's ship track: where a thread's branch is on its way to
 * merged, as five steps (push, PR, checks, review, merge), each named with
 * a dot in the PR tab. `stage` sums them up as the PR button's one
 * icon. `actionable` puts the green mark on the PR button: there is something
 * in the PR tab for you to do now.
 */

export type ShipStepId = 'push' | 'pr' | 'checks' | 'review' | 'merge';

/** done: green. next: the step to take now, hollow and bright. running:
 *  blue, moving. failed: red. attention: amber, waiting on you. merged:
 *  purple, as a merged PR is. closed: grey. todo: hollow and faint. */
export type ShipStepState = 'done' | 'next' | 'running' | 'failed' | 'attention' | 'merged' | 'closed' | 'todo';

export interface ShipStep {
  id: ShipStepId;
  label: string;
  state: ShipStepState;
  /** What the step stands at, in words, for the PR tab. Empty when there's
   *  nothing to say yet. */
  detail: string;
}

/** The PR button's icon shape, how far the branch has got: a branch until
 *  there is a PR, then the PR as it stands. */
export type ShipStageIcon = 'branch' | 'draft' | 'pr' | 'merged' | 'closed';

/** The icon's colour, the step that matters most now: a failure, then one
 *  waiting on you, then one running, then how the PR ended. done (green)
 *  once every step before the merge is and the PR isn't a draft, which
 *  can't be merged yet, nor blocked for a reason not seen here; todo (plain)
 *  otherwise. */
export type ShipStageState = Exclude<ShipStepState, 'next'>;

export interface ShipStage {
  icon: ShipStageIcon;
  state: ShipStageState;
}

/** What the Next notice offers: an action this app takes, a page on
 *  GitHub, or nothing while waiting. The PR actions (merge, mark ready,
 *  auto-merge, update the branch, tidy up after a merge) run gh in the
 *  project (pr-actions.ts); the PR tab offers each only where GitHub says
 *  this account may (PrActionOptions). */
export type ShipAction = 'publish' | 'push-base' | 'retry-push' | 'push' | 'create-pr' | 'fix-ci' | 'address-reviews' | 'open-pr'
  | 'catch-up' | 'resolve-conflicts' | 'merge' | 'mark-ready' | 'auto-merge' | 'disable-auto-merge' | 'update-branch' | 'tidy';

/** The one thing to do now, for the PR tab. act: something
 *  for you to do (the PR button's green mark). wait: nothing to do but wait.
 *  done: finished, or ready for you to finish on GitHub. */
export interface ShipNext {
  step: ShipStepId;
  headline: string;
  detail?: string;
  action?: ShipAction;
  tone: 'act' | 'wait' | 'done';
  /** GitHub would merge the PR as it stands, though this comes first: the PR
   *  tab offers the merge beside it. */
  canMerge?: true;
  /** What merging now would skip, in words, when it waits on the base
   *  branch's rules: the PR tab offers Merge anyway to an account that may
   *  bypass them, and its confirm lists these. */
  skips?: string[];
}

export interface ShipTrack {
  steps: ShipStep[];
  stage: ShipStage;
  /** Null when there's nothing to say: no PR, and none can be made here. */
  next: ShipNext | null;
  actionable: boolean;
  /** The steps in one line, for the PR button's tooltip and screen readers. */
  summary: string;
}

export interface ShipTrackInput {
  sync: GitSyncStatus;
  /** The PR the thread follows (prStore.getPr), if any. */
  pr: PrInfo | null | undefined;
  /** The last push failed and the error is still standing. */
  pushFailed: boolean;
  /** A PR can be created from here (gh is available and none exists). */
  canCreatePr: boolean;
  /** gh is available, so the project can be put on GitHub. */
  canPublish?: boolean;
  /** The thread's branch, as pushes go to origin's branch of that name. */
  branch?: string;
  /** How many of the PR's comments are left to answer, when that is known. */
  openComments?: number;
}

/** Both sides have commits the other lacks, so git refuses a push. Only
 *  against the branch's own copy on GitHub, by origin or its open PR: a new
 *  branch can follow the one it was made from (origin/main), and its first
 *  push makes its own. */
function pushRefused({ sync, branch, pr }: Pick<ShipTrackInput, 'sync' | 'branch' | 'pr'>): boolean {
  return sync.ahead > 0 && moreThere(sync) && !!branch && (sync.upstream === `origin/${branch}` || (pr?.state === 'OPEN' && (!sync.upstream || !!pr.headRepo)));
}

/** The branch has commits its PR, merged or closed, doesn't: here, or pushed
 *  since the merge. */
export const moreWork = (sync: GitSyncStatus) => sync.ahead > 0 || (sync.sinceMerge ?? 0) > 0;

/** GitHub has commits of the branch it doesn't have here. */
const moreThere = (sync: GitSyncStatus) => sync.behind > 0 || !!sync.unfetched;

/** The PR is of the branch checked out, so what that has to push or pull is
 *  about it. One followed from another branch isn't. */
export function isBranchPr(pr: PrInfo, branch: string | undefined): boolean {
  return !pr.headRefName || !branch || pr.headRefName === branch;
}

/** Steps a merge can be offered beside, if GitHub would take one. */
const BEFORE_MERGE = new Set<ShipAction | undefined>([undefined, 'push', 'retry-push', 'catch-up', 'fix-ci', 'address-reviews', 'open-pr']);

/** GitHub's verdict on the PR lets it be merged. */
const mergeable = (pr: PrInfo) => !pr.isDraft && (pr.mergeState === 'clean' || pr.mergeState === 'has_hooks' || pr.mergeState === 'unstable');

/** GitHub counts a check that hasn't passed, and none of those it listed is
 *  it. */
const unseenCheck = ({ mergeState, checks }: PrInfo) => mergeState === 'unstable' && !checks?.failed && !checks?.pending;

/** GitHub says the base branch's rules stop the merge, and nothing it told of
 *  the PR is why: a required check that never reported isn't in its list, nor
 *  is a conversation left open. */
export const unseenBlock = ({ mergeState, isDraft, checks, reviewDecision }: Pick<PrInfo, 'mergeState' | 'isDraft' | 'checks' | 'reviewDecision'>) =>
  mergeState === 'blocked' && !isDraft && !checks?.failed && !checks?.pending
  && reviewDecision !== 'REVIEW_REQUIRED' && reviewDecision !== 'CHANGES_REQUESTED';

/** The checks that run: a skipped one is in no count but its own. */
export const checksRun = (checks: PrChecksSummary) => checks.total - (checks.skipped ?? 0);

/** How finished checks went, none of them failed: "3 passed, 2 skipped". */
export function passedText({ passed, skipped }: PrChecksSummary): string {
  return [(passed > 0 || !skipped) && `${passed} passed`, skipped && `${skipped} skipped`].filter(Boolean).join(', ');
}

/** "1 commit", "2 commits". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function shipTrack({ sync, pr, pushFailed, canCreatePr, canPublish, branch, openComments }: ShipTrackInput): ShipTrack {
  const refused = pushRefused({ sync, branch, pr });
  const open = pr?.state === 'OPEN' || (!!pr && !pr.state);
  const pushed = !!sync.upstream && sync.ahead === 0 && !pushFailed;

  // A branch that was never pushed reports nothing ahead (there is no
  // upstream to count against), so it can't be told apart from one with
  // nothing to push: neither gets the green mark for pushing.
  const push: ShipStep = pushFailed
    ? { id: 'push', label: 'Push', state: 'failed', detail: 'push failed' }
    : refused
      ? { id: 'push', label: 'Push', state: 'attention', detail: `${plural(sync.ahead, 'commit')} to push, ${sync.unfetched ? 'some' : sync.behind} to pull first` }
    : sync.ahead > 0
      ? { id: 'push', label: 'Push', state: 'next', detail: `${plural(sync.ahead, 'commit')} to push` }
      : sync.unfetched
        ? { id: 'push', label: 'Push', state: 'done', detail: 'GitHub has newer commits' }
      : !sync.upstream && sync.behind === 0
        ? { id: 'push', label: 'Push', state: pr ? 'done' : 'todo', detail: pr ? (sync.uncounted ? "can't tell what isn't pushed" : '') : sync.unpublished === 'no-remote' ? 'project not on GitHub' : 'not pushed yet' }
        : { id: 'push', label: 'Push', state: 'done', detail: sync.behind > 0 ? `up to date, ${sync.behind} behind` : 'up to date' };

  const prStep: ShipStep = !pr
    ? { id: 'pr', label: 'PR', state: canCreatePr && pushed ? 'next' : 'todo', detail: canCreatePr ? 'none yet' : '' }
    : pr.state === 'CLOSED'
      ? { id: 'pr', label: 'PR', state: 'closed', detail: `#${pr.number} closed` }
      : { id: 'pr', label: 'PR', state: 'done', detail: `#${pr.number} ${pr.state === 'MERGED' ? 'merged' : pr.isDraft ? 'draft' : 'open'}` };

  const checks = pr?.checks;
  const checksStep: ShipStep = open && pr && unseenCheck(pr)
    ? { id: 'checks', label: 'Checks', state: 'todo', detail: "some haven't passed" }
    : !pr || !checks
    ? { id: 'checks', label: 'Checks', state: pr ? 'done' : 'todo', detail: pr ? 'none reported' : '' }
    : checks.failed > 0
      ? { id: 'checks', label: 'Checks', state: open ? 'failed' : 'closed', detail: `${checks.failed} of ${checksRun(checks)} failed${checks.pending > 0 ? `, ${checks.pending} running` : ''}` }
      : checks.pending > 0
        ? { id: 'checks', label: 'Checks', state: open ? 'running' : 'closed', detail: `${checks.passed} of ${checksRun(checks)} passed, ${checks.pending} running` }
        : { id: 'checks', label: 'Checks', state: 'done', detail: passedText(checks) };

  const review: ShipStep = !pr
    ? { id: 'review', label: 'Review', state: 'todo', detail: '' }
    : pr.reviewDecision === 'APPROVED'
      ? { id: 'review', label: 'Review', state: 'done', detail: 'approved' }
      : pr.reviewDecision === 'CHANGES_REQUESTED'
        ? { id: 'review', label: 'Review', state: open ? 'attention' : 'closed', detail: 'changes requested' }
        : pr.reviewDecision === 'REVIEW_REQUIRED'
          ? { id: 'review', label: 'Review', state: open ? 'todo' : 'closed', detail: 'review required' }
          : { id: 'review', label: 'Review', state: 'done', detail: 'none required' };

  // GitHub's verdict on an open PR: conflicts or a branch behind its base
  // wait on you; nothing in the way makes merging the step to take.
  const merge: ShipStep = pr?.state === 'MERGED'
    ? { id: 'merge', label: 'Merge', state: 'merged', detail: 'merged' }
    : pr?.state === 'CLOSED'
      ? { id: 'merge', label: 'Merge', state: 'closed', detail: 'closed without merging' }
      : open && (pr?.mergeState === 'dirty' || pr?.mergeState === 'behind')
        ? { id: 'merge', label: 'Merge', state: 'attention', detail: pr.mergeState === 'dirty' ? 'conflicts' : 'behind its base' }
        : open && pr && mergeable(pr) && !unseenCheck(pr)
          ? { id: 'merge', label: 'Merge', state: 'next', detail: 'ready' }
        : open && pr && unseenBlock(pr)
          ? { id: 'merge', label: 'Merge', state: 'todo', detail: 'blocked' }
          : { id: 'merge', label: 'Merge', state: 'todo', detail: '' };

  const steps = [push, prStep, checksStep, review, merge];
  const has = (state: ShipStepState) => steps.some((s) => s.state === state);
  const stage: ShipStage = {
    icon: !pr ? 'branch' : pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'pr',
    state: has('failed') ? 'failed'
      : has('attention') ? 'attention'
      : has('running') ? 'running'
      : pr?.state === 'MERGED' ? 'merged'
      : pr?.state === 'CLOSED' ? 'closed'
      : !pr?.isDraft && !(pr && unseenBlock(pr)) && [push, prStep, checksStep, review].every((s) => s.state === 'done') ? 'done'
      : 'todo',
  };
  const step = nextStep({ sync, pr, pushFailed, canCreatePr, canPublish, branch, openComments }, open, pushed);
  const next: ShipNext | null = step && open && pr && BEFORE_MERGE.has(step.action) && mergeable(pr) ? { ...step, canMerge: true } : step;
  // The green mark: something to do now, or a PR GitHub says is ready that
  // you merge (Grove doesn't). Not for one someone else opened, such as a PR
  // you watch to another repository: its author or a maintainer merges it.
  const actionable = !!next && (next.tone === 'act' || (next.action === 'merge' && pr?.viewerIsAuthor !== false));
  const summary = [
    push.detail,
    pr ? `PR ${prStep.detail}` : canCreatePr ? 'no PR yet' : '',
    pr && checks ? `checks: ${checksStep.detail}` : '',
    pr?.reviewDecision ? review.detail : '',
  ].filter(Boolean).join(', ');
  return { steps, stage, next, actionable, summary: summary || 'nothing to push yet' };
}

/** A PR's own track, apart from the thread's branch, for the PR tab's list
 *  of a thread's other PRs: coloured by the same rule as the PR button's icon.
 *  Their branch's push state isn't fetched, so it counts as done and says
 *  nothing. */
export function prShipTrack(pr: PrInfo): ShipTrack {
  return shipTrack({ sync: { upstream: null, ahead: 0, behind: 0 }, pr, pushFailed: false, canCreatePr: false });
}

function nextStep({ sync, pr, pushFailed, canCreatePr, canPublish, branch, openComments }: ShipTrackInput, open: boolean, pushed: boolean): ShipNext | null {
  const base = pr?.baseRefName ?? 'the base branch';
  // Which of the two is right depends on how it got here, so the agent looks
  // first, and asks before a force push (buildCatchUpPrompt).
  const here = !pr || isBranchPr(pr, branch);
  const there = `GitHub has ${sync.unfetched ? 'commits' : plural(sync.behind, 'commit')} this branch doesn't`;
  // Once the PR shown is over, what there is to push is this branch's again.
  if ((here || !open) && pushRefused({ sync, branch, pr })) {
    return {
      step: 'push',
      headline: there,
      detail: `Git refuses a push until ${sync.behind === 1 && !sync.unfetched ? "it's" : "they're"} pulled in. The agent can do that. If commits were rewritten on one side (a rebase or an amend), the agent works out which, and asks you before any force push.`,
      action: 'catch-up',
      tone: 'act',
    };
  }
  // A project can stay on this computer, so this doesn't call for anything.
  if (!pr && sync.unpublished === 'no-remote') {
    return {
      step: 'push',
      headline: "This project isn't on GitHub",
      ...(canPublish ? { detail: 'Publish it to push branches and open pull requests.', action: 'publish' as const } : {}),
      tone: 'wait',
    };
  }
  if (!pr && sync.unpublished === 'empty') {
    return {
      step: 'push',
      headline: 'Nothing pushed to origin yet',
      detail: 'The base branch goes first, so this one has something to be merged into.',
      action: 'push-base',
      tone: 'act',
    };
  }
  if (pushFailed) return { step: 'push', headline: 'Push failed', detail: 'The error is above.', action: 'retry-push', tone: 'act' };

  if (!open) {
    if (canCreatePr && (moreWork(sync) || (!pr && pushed))) {
      return {
        step: 'pr',
        headline: pr && here ? `More work since #${pr.number} ${pr.state === 'MERGED' ? 'merged' : 'closed'}` : pr ? `No open PR from ${branch}` : 'No PR yet',
        detail: 'The agent commits, pushes and opens one.',
        action: 'create-pr',
        tone: 'act',
      };
    }
    if (sync.ahead > 0) return { step: 'push', headline: `${plural(sync.ahead, 'commit')} not pushed`, action: 'push', tone: 'act' };
    if (pr?.state === 'MERGED') {
      return { step: 'merge', headline: `Merged into ${pr.baseRefName ?? 'its base'}`, ...(here && sync.uncounted ? { detail: "Its last commit was never fetched, so Grove Bench can't tell if this branch has more work since." } : {}), action: 'tidy', tone: 'done' };
    }
    if (pr?.state === 'CLOSED') {
      return { step: 'merge', headline: `#${pr.number} closed without merging`, ...(canCreatePr ? { detail: 'Open a new PR for more work on this branch.', action: 'create-pr' as const } : {}), tone: 'wait' };
    }
    // Not pushed yet: nothing to call for, but the way there.
    return canCreatePr ? { step: 'pr', headline: 'Not pushed yet', detail: 'When the work is ready, the agent can commit, push and open a PR.', action: 'create-pr', tone: 'wait' } : null;
  }

  const checks = pr!.checks;
  if (here && sync.ahead > 0 && pr!.headRepo) {
    return { step: 'push', headline: `${plural(sync.ahead, 'commit')} not pushed`, detail: `The PR's branch is in ${pr!.headRepo}, and Grove Bench only pushes to origin. Push there from the terminal, or ask the agent.`, tone: 'act' };
  }
  if (here && sync.ahead > 0) {
    const push = checks && checks.failed > 0 ? 'The failed checks ran on the last pushed commit. Push to check this one.' : 'Push to run the checks on them.';
    return {
      step: 'push',
      headline: `${plural(sync.ahead, 'commit')} not pushed`,
      detail: pr!.autoMerge ? `${push} Auto-merge is on, so GitHub may merge the PR without them.` : push,
      action: 'push',
      tone: 'act',
    };
  }
  if (checks && checks.failed > 0) {
    return { step: 'checks', headline: `${checks.failed} of ${plural(checksRun(checks), 'check')} failed`, action: 'fix-ci', tone: 'act' };
  }
  const changesAsked = pr!.reviewDecision === 'CHANGES_REQUESTED';
  const from = (pr!.reviewers ?? []).filter((r) => r.state === 'changes_requested').map((r) => r.login);
  if (changesAsked && openComments !== 0) {
    return { step: 'review', headline: 'Changes requested', ...(from.length ? { detail: `From ${from.join(', ')}.` } : {}), action: 'address-reviews', tone: 'act' };
  }
  if (pr!.mergeState === 'dirty') {
    return { step: 'merge', headline: `Conflicts with ${base}`, detail: `The agent can merge ${base} into the branch, resolve them and push.`, action: 'resolve-conflicts', tone: 'act' };
  }
  if (pr!.isDraft) return { step: 'pr', headline: 'Draft PR', detail: 'Mark it ready when the work is done. GitHub then asks its reviewers, and it can be merged.', action: 'mark-ready', tone: 'wait' };
  if (pr!.mergeState === 'behind') {
    return { step: 'merge', headline: `Behind ${base}`, detail: `${base} has commits this branch doesn't, and it needs them before it merges.`, action: 'update-branch', tone: 'act' };
  }
  if (changesAsked) {
    return { step: 'review', headline: 'Waiting for another review', detail: `No comments are left to answer. ${from.join(', ') || 'The reviewer'} asked for changes and has to look again.`, action: 'open-pr', tone: 'wait' };
  }
  if (pr!.autoMerge) return { step: 'merge', headline: 'Auto-merge is on', detail: 'GitHub merges it as soon as nothing stops it.', action: 'disable-auto-merge', tone: 'wait' };
  // Waiting on the base branch's rules: auto-merge merges it once they're
  // met, and an account that may bypass them can merge now (skips).
  const reviewSkip = pr!.reviewDecision === 'REVIEW_REQUIRED' ? ['An approving review (it has none yet)'] : [];
  if (checks && checks.pending > 0) {
    return { step: 'checks', headline: 'Checks running', detail: `${checks.passed} of ${checksRun(checks)} passed.`, action: 'auto-merge', tone: 'wait', skips: [`${plural(checks.pending, 'check')} still running`, ...reviewSkip] };
  }
  if (pr!.reviewDecision === 'REVIEW_REQUIRED') {
    const asked = pr!.requestedReviewers ?? [];
    return { step: 'review', headline: 'Waiting for a review', detail: `It needs an approving review to merge into ${base}.${asked.length ? ` Asked of ${asked.join(', ')}.` : ''}`, action: 'auto-merge', tone: 'wait', skips: reviewSkip };
  }
  if (mergeable(pr!) && unseenCheck(pr!)) {
    return { step: 'checks', headline: "Some checks haven't passed", detail: "GitHub says so, but Grove Bench can't see which. The pull request on GitHub lists them all.", action: 'open-pr', tone: 'act' };
  }
  if (here && moreThere(sync) && mergeable(pr!)) {
    return { step: 'push', headline: there, detail: 'A merge takes them too. Pull them in to look at them here first.', action: 'catch-up', tone: 'act' };
  }
  if (mergeable(pr!)) {
    return { step: 'merge', headline: 'Ready to merge', action: 'merge', tone: 'done' };
  }
  if (pr!.mergeState === 'blocked') return { step: 'merge', headline: 'Blocked', detail: `A rule on ${base} isn't met, and GitHub doesn't say which here: a required check that hasn't started, say, or an open conversation, which you can resolve under Comments. Open the pull request on GitHub to see which.`, action: 'auto-merge', tone: 'wait', skips: [`A rule on ${base} that blocks it`] };
  // GitHub hasn't given a verdict yet (unknown, or none).
  return { step: 'merge', headline: 'Waiting for GitHub', detail: 'It hasn\'t said yet whether the PR can merge.', action: 'open-pr', tone: 'wait' };
}
