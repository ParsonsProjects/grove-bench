<script lang="ts">
  /**
   * The PR tab's body (PrPanel): first the next step, with the tab's one
   * main action (lib/ship-track.ts `next`); then a line each for
   * the checks and the review, and the thread's other PRs. Each unfolds to
   * what stands behind it: failed jobs with their logs and a rerun, running
   * checks, reviewers, and its automation. An
   * action that isn't the next step is inside, in grey, so nothing is
   * offered twice. Leaving the tab counts as having looked, so the "new"
   * marks and the branch icons' pulse clear (see markAlertsSeen).
   */
  import { prStore } from '../stores/pr.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { menuSeparator } from '$lib/components/ui/menu/index.js';
  import { plural, prShipTrack, type ShipAction, type ShipStepId, type ShipStepState, type ShipTrack } from '../lib/ship-track.js';
  import type { FailingJob, FailingRun, GitSyncStatus, PrInfo, PrReviewer } from '../../shared/types.js';
  import { errorMessage } from '../../shared/error-message.js';
  import ShipDot from './ShipDot.svelte';
  import PrNext from './PrNext.svelte';
  import NextStep from './NextStep.svelte';
  import PopupRow from './PopupRow.svelte';

  /** Next steps PrNext handles: PR actions the app takes itself. */
  const PR_ACTIONS = new Set<ShipAction>(['merge', 'mark-ready', 'auto-merge', 'disable-auto-merge', 'update-branch', 'tidy']);

  let {
    sessionId,
    track,
    prInfo,
    sync,
    canAgentCreatePr,
    pushing,
    retrying,
    showCreatePr,
    preparingPrTurn,
    isRunning,
    onpush,
    onretrypush,
    oncreatepr,
  }: {
    sessionId: string;
    track: ShipTrack;
    /** The primary PR: what the steps, alerts and auto turns follow. */
    prInfo: PrInfo | null | undefined;
    sync: GitSyncStatus;
    /** Agent turns need a live, idle session (PrPanel decides, so
     *  the Create PR button and these can't drift apart). */
    canAgentCreatePr: boolean;
    pushing: boolean;
    retrying: boolean;
    /** A PR can be made here: offered under the next step when it isn't it. */
    showCreatePr: boolean;
    preparingPrTurn: boolean;
    isRunning: boolean;
    onpush: () => void;
    onretrypush: () => void;
    oncreatepr: (how: 'agent' | 'manual') => void;
  } = $props();

  let next = $derived(track.next);
  const stepState = (id: ShipStepId): ShipStepState => track.steps.find((s) => s.id === id)?.state ?? 'todo';
  /** Origin's copy of the branch has commits this one lacks, so a push
   *  would be refused (pushRefused in lib/ship-track.ts). */
  let pushRefused = $derived(next?.step === 'push' && !next.action);

  /** The session's other PRs (replaced, stacked, or from another branch). */
  let otherPrs = $derived(prInfo ? prStore.getPrs(sessionId).filter((p) => p.number !== prInfo.number) : []);
  /** The lines the reader opened or folded. */
  let folds = $state<Record<string, boolean>>({});

  // ── PR watching: alerts + auto mode ──
  let prAlerts = $derived(prStore.getAlerts(sessionId));
  let prAuto = $derived(prStore.getAuto(sessionId));
  let prFetchFailed = $derived(prStore.fetchFailedBySession[sessionId] ?? false);
  // Each alert shows on its step's row; one that needs you gets its own.
  let ciAlert = $derived(prAlerts.find((a) => a.kind === 'ci_failed'));
  let commentsAlert = $derived(prAlerts.find((a) => a.kind === 'new_comments'));
  let humanAlert = $derived(prAlerts.find((a) => a.kind === 'needs_human'));

  /** Only an open PR is watched (see detectPrEvents), so only an open one
   *  gets the agent actions and automation. */
  let prOpen = $derived(prInfo?.state === 'OPEN');
  let checks = $derived(prInfo?.checks);
  /** The failed GitHub Actions jobs, by run: each with its log, each run
   *  with a rerun. */
  let failingRuns = $derived(prInfo?.failingRuns ?? []);
  /** Failing checks with no Actions job here to show: other CI services',
   *  whose logs are with the service that ran them. Without failing runs,
   *  every failing check. */
  let otherFailing = $derived(failingRuns.length > 0 ? (prInfo?.otherFailingChecks ?? []) : (prInfo?.failingChecks ?? []));
  let runningChecks = $derived(prInfo?.runningChecks ?? []);
  let canFixCi = $derived(prOpen && (checks?.failed ?? 0) > 0);
  let canAddressReviews = $derived(prOpen && (prInfo?.reviewDecision === 'CHANGES_REQUESTED' || !!commentsAlert));
  let base = $derived(prInfo?.baseRefName ?? 'the base branch');

  /** What an action said when it couldn't go ahead: the agent busy, a log
   *  that couldn't be read. Under the Next notice. */
  let notice = $state<string | null>(null);
  let addressingReviews = $state(false);
  let loadingLog = $state<string | null>(null);

  // Mounted only while the tab is open. Leaving it, or its thread, counts
  // as having looked.
  $effect(() => {
    if (store.activeSessionId === sessionId) return () => prStore.markAlertsSeen(sessionId);
  });

  function fixCi() {
    notice = null;
    if (prStore.fixCiWithAgent(sessionId)) messageStore.showThread(sessionId);
    else notice = 'The agent is busy: try again when it goes idle';
  }

  async function addressReviews() {
    if (addressingReviews) return;
    addressingReviews = true;
    notice = null;
    try {
      const result = await prStore.addressReviewsWithAgent(sessionId);
      if (result === 'sent') messageStore.showThread(sessionId);
      else if (result === 'empty') notice = 'No review comments found on the PR';
      else notice = 'The agent is busy: try again when it goes idle';
    } catch {
      notice = 'Could not fetch review comments: check gh auth';
    } finally {
      addressingReviews = false;
    }
  }

  async function openLog(run: FailingRun, job: FailingJob) {
    if (loadingLog || !job.id) return;
    loadingLog = job.id;
    notice = null;
    try {
      await prStore.openJobLog(sessionId, run, job);
    } catch (e) {
      notice = errorMessage(e, 'Could not read the log');
    } finally {
      loadingLog = null;
    }
  }

  async function rerun(run: FailingRun) {
    notice = null;
    try {
      await prStore.rerunFailedJobs(sessionId, run);
    } catch (e) {
      notice = errorMessage(e, 'Rerun failed');
    }
  }

  function rerunTitle(run: FailingRun, state: 'requesting' | 'requested' | undefined): string {
    if (state === 'requested') return 'Rerun requested. The checks show it once GitHub starts it';
    if (run.pending) return 'Wait for this run to finish: GitHub reruns failed jobs only once every job in it is done';
    return 'Rerun this run\'s failed jobs, and the jobs that need them, on GitHub';
  }

  function openPr() {
    if (prInfo) void window.groveBench.openExternal(prInfo.url);
  }

  const AGENT_BUSY = 'The agent must be idle and running';

  function duration(seconds: number | undefined): string {
    if (seconds === undefined) return '';
    const m = Math.floor(seconds / 60);
    return m > 0 ? `${m}m ${seconds % 60}s` : `${seconds}s`;
  }

  /** One reviewer's latest review, in words and its colour. */
  function reviewWords(r: PrReviewer): { text: string; tone: string } {
    if (r.state === 'approved') return { text: 'approved', tone: 'text-green-400' };
    if (r.state === 'changes_requested') return { text: 'requested changes', tone: 'text-status-attention' };
    return { text: 'commented', tone: 'text-muted-foreground' };
  }

  let checksText = $derived(
    !checks ? 'none reported'
      : checks.failed > 0 ? `${checks.failed} of ${checks.total} failed`
      : checks.pending > 0 ? `${checks.pending} of ${checks.total} running`
      : `${checks.passed} passed`,
  );
  let reviewText = $derived(
    prInfo?.reviewDecision === 'APPROVED' ? 'approved'
      : prInfo?.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested'
      : prInfo?.reviewDecision === 'REVIEW_REQUIRED' ? 'none yet'
      : 'not required',
  );

  /** What GitHub says about merging, when the next step is something else
   *  and doesn't say it: a conflict to come back to, or that it can merge
   *  even so. */
  let mergeText = $derived.by((): string | null => {
    if (!prInfo || !prOpen || prInfo.isDraft || next?.step === 'merge') return null;
    if (prInfo.mergeState === 'dirty') return `conflicts with ${base}`;
    if (prInfo.mergeState === 'behind') return `behind ${base}`;
    if (prInfo.autoMerge) return 'auto-merge is on';
    return prInfo.mergeState === 'unstable' && (checks?.failed ?? 0) > 0 ? 'can, the failed checks aren\'t required' : null;
  });

  let checksMore = $derived(prOpen || failingRuns.length > 0 || otherFailing.length > 0 || runningChecks.length > 0);
  let checksOpen = $derived(checksMore && (folds.checks ?? true));
  let reviewMore = $derived(prOpen || !!prInfo?.reviewers?.length || !!prInfo?.requestedReviewers?.length);
  let reviewOpen = $derived(reviewMore && (folds.review ?? true));
  let othersOpen = $derived(folds.others ?? false);

  const detail = 'px-3 pl-7 text-muted-foreground';
</script>

{#snippet nextActions()}
  {@render nextAction(next?.action)}
{/snippet}

{#snippet nextAction(action: ShipAction | undefined)}
  {#if action === 'retry-push'}
    <Button size="xs" onclick={onretrypush} disabled={retrying || pushing} class="disabled:cursor-wait">{retrying ? 'Pushing…' : 'Retry push'}</Button>
  {:else if action === 'push'}
    <Button size="xs" onclick={onpush} disabled={pushing} class="disabled:cursor-wait" title="Push this branch's commits to its upstream">
      {pushing ? 'Pushing…' : `Push ${plural(sync.ahead, 'commit')}`}
    </Button>
  {:else if action === 'create-pr'}
    <div class="flex flex-wrap items-center gap-2">
      <Button
        size="xs"
        onclick={() => oncreatepr('agent')}
        disabled={!canAgentCreatePr || preparingPrTurn}
        class="disabled:cursor-not-allowed"
        title={!canAgentCreatePr ? 'The agent must be idle and running to take this turn' : 'Send a turn asking the agent to commit, push, and open the PR'}
      >
        Create PR with agent
      </Button>
      <!-- Waits for the turn like the agent's, so the push can't catch the
           agent part way through committing. -->
      <Button
        size="xs"
        variant="quiet"
        onclick={() => oncreatepr('manual')}
        disabled={isRunning}
        class="disabled:cursor-not-allowed"
        title={isRunning ? 'Create a pull request once the agent finishes its turn' : 'Open the PR dialog: title and description prefilled from the branch\'s commits'}
      >
        Create PR manually…
      </Button>
    </div>
  {:else if action === 'fix-ci'}
    <Button size="xs" onclick={fixCi} disabled={!canAgentCreatePr} class="disabled:cursor-not-allowed" title={canAgentCreatePr ? 'Send a turn asking the agent to read the CI logs and fix the failures' : AGENT_BUSY}>
      Fix with agent
    </Button>
  {:else if action === 'address-reviews'}
    <Button size="xs" onclick={addressReviews} disabled={!canAgentCreatePr || addressingReviews} class="disabled:cursor-not-allowed" title={canAgentCreatePr ? 'Fetch the review comments and send a turn asking the agent to address them' : AGENT_BUSY}>
      {addressingReviews ? 'Fetching…' : 'Address with agent'}
    </Button>
  {:else if action === 'open-pr'}
    <Button size="xs" variant="external" onclick={openPr}>Open on GitHub<ExternalLink class="size-3" /></Button>
  {/if}
{/snippet}

<div class="flex flex-col gap-2 px-3 py-2">
  {#if prFetchFailed}
    <p class="text-amber-500" title="The last gh fetch failed: check network and gh auth status">
      May be out of date: the last GitHub fetch failed
    </p>
  {/if}

  <!-- The one thing to do now, with the tab's one main action. A PR
       action the app takes itself has its own (PrNext). -->
  {#if next && prInfo && next.action && PR_ACTIONS.has(next.action)}
    <PrNext {sessionId} {next} {prInfo} />
  {:else if next}
    <NextStep
      title={next.headline}
      tone={next.action === 'retry-push' ? 'danger' : pushRefused ? 'warning' : 'plain'}
      actions={next.action ? nextActions : undefined}
    >
      {#if next.detail}<p>{next.detail}</p>{/if}
    </NextStep>
  {/if}
  {#if notice}<p class="text-amber-500" role="status">{notice}</p>{/if}

  {#if showCreatePr && next?.action !== 'create-pr'}
    <!-- Never out of reach while something else comes first. -->
    <div class="flex items-center gap-1" data-testid="step-pr">
      <Button size="xs" variant="subtle" onclick={() => oncreatepr('agent')} disabled={!canAgentCreatePr || preparingPrTurn} title={!canAgentCreatePr ? 'The agent must be idle and running to take this turn' : 'Send a turn asking the agent to commit, push, and open the PR'}>
        Create PR with agent
      </Button>
      <Button size="xs" variant="quiet" onclick={() => oncreatepr('manual')} disabled={isRunning} title={isRunning ? 'Create a pull request once the agent finishes its turn' : 'Open the PR dialog: title and description prefilled from the branch\'s commits'}>
        manually…
      </Button>
    </div>
  {/if}
  {#if humanAlert}
    {@const ha = humanAlert}
    <div class="flex items-center gap-2 text-amber-500">
      <span class="size-1.5 bg-current shrink-0"></span>
      <span class="flex-1" title={ha.reason}>{ha.reason}</span>
      <Button variant="quiet" size="icon-2xs" onclick={() => prStore.dismissAlert(sessionId, ha.id)} title="Dismiss" aria-label="Dismiss">
        <XIcon />
      </Button>
    </div>
  {/if}
</div>

{#snippet checksDot()}<ShipDot state={stepState('checks')} />{/snippet}
{#snippet checksNote()}
  {#if ciAlert}<Badge tone="warning" class="shrink-0" title="Failed since you last looked">new</Badge>{/if}
  {#if prOpen && prAuto.fixCi}<Badge tone="muted" class="shrink-0" title="The agent fixes failed checks by itself">auto</Badge>{/if}
{/snippet}
{#snippet reviewDot()}<ShipDot state={stepState('review')} />{/snippet}
{#snippet reviewNote()}
  {#if commentsAlert}<Badge tone="warning" class="shrink-0" title="{plural(commentsAlert.count, 'new comment')} since you last looked">{commentsAlert.count} new</Badge>{/if}
  {#if prOpen && prAuto.addressReviews}<Badge tone="muted" class="shrink-0" title="The agent answers new comments by itself">auto</Badge>{/if}
{/snippet}
{#snippet mergeDot()}<ShipDot state={stepState('merge')} />{/snippet}

{#if prInfo}
  <div class={menuSeparator}></div>
  <PopupRow label="Checks" value={checksText} before={checksDot} note={checksNote} open={checksOpen} ontoggle={checksMore ? () => { folds.checks = !checksOpen; } : undefined} testid="step-checks">
    {#each failingRuns as run (run.runId)}
      {@const rerunState = prStore.getRerun(sessionId, run.runId)}
      {#each run.jobs as job, i (job.id ?? job.name)}
        <div class="{detail} flex items-center gap-2 min-w-0" data-testid="failed-job">
          <span class="min-w-0 truncate" title="GitHub Actions run {run.runId}">{run.workflow ?? 'Actions'} / <span class="text-red-400">{job.name}</span></span>
          {#if job.seconds !== undefined}<span class="text-caption shrink-0">{duration(job.seconds)}</span>{/if}
          <span class="ml-auto flex shrink-0 items-center gap-2">
            {#if job.id}
              <Button variant="link" size="inline" class="disabled:no-underline" onclick={() => openLog(run, job)} disabled={loadingLog !== null} title="Read the end of this job's log">
                {loadingLog === job.id ? 'loading…' : 'log'}
              </Button>
            {/if}
            {#if i === 0 && prOpen}
              <Button
                variant="quiet"
                size="inline"
                class="disabled:cursor-not-allowed"
                onclick={() => rerun(run)}
                disabled={run.pending || rerunState !== undefined}
                title={rerunTitle(run, rerunState)}
              >
                {rerunState === 'requesting' ? 'asking…' : rerunState === 'requested' ? 'rerun requested' : 'rerun'}
              </Button>
            {/if}
          </span>
        </div>
      {/each}
    {/each}
    {#if otherFailing.length > 0}
      <div
        class="{detail} truncate"
        title="{otherFailing.join(', ')}{failingRuns.length > 0 ? '. Not GitHub Actions jobs of this repository: their logs are with the service that ran them' : ''}"
      >
        <span class="text-red-400">{otherFailing.join(', ')}</span>
      </div>
    {/if}
    {#if runningChecks.length > 0}
      <div class="{detail} truncate" title={runningChecks.join(', ')}>
        {runningChecks.slice(0, 3).join(', ')}{runningChecks.length > 3 ? ` and ${runningChecks.length - 3} more` : ''} <span class="text-status-working">running</span>
      </div>
    {/if}
    {#if canFixCi && next?.action !== 'fix-ci'}
      <div class="{detail} py-1">
        <Button size="2xs" variant="subtle" onclick={fixCi} disabled={!canAgentCreatePr} title={canAgentCreatePr ? 'Send a turn asking the agent to read the CI logs and fix the failures' : AGENT_BUSY}>
          Fix with agent
        </Button>
      </div>
    {/if}
    {#if prOpen}
      <label class="{detail} mt-1 flex items-center gap-1.5 cursor-pointer hover:text-foreground" title="Send a fix turn when CI fails, and straight away if it is failing now. A busy thread gets it once it is free. After 2 tries without CI going green, it asks for you: tick it again for 2 more. git push and gh may need to be allowed">
        <Checkbox class="size-3.5" checked={prAuto.fixCi} onCheckedChange={(v) => prStore.setAuto(sessionId, { fixCi: v === true })} />
        Fix automatically when checks fail
      </label>
    {/if}
  </PopupRow>

  <PopupRow label="Review" value={reviewText} before={reviewDot} note={reviewNote} open={reviewOpen} ontoggle={reviewMore ? () => { folds.review = !reviewOpen; } : undefined} testid="step-review">
    {#if prInfo.reviewers?.length}
      <div class={detail}>
        {#each prInfo.reviewers as r, i (r.login)}
          {@const words = reviewWords(r)}
          {i > 0 ? ' · ' : ''}{r.login} <span class={words.tone}>{words.text}</span>
        {/each}
      </div>
    {/if}
    {#if prInfo.requestedReviewers?.length}
      <div class="{detail} truncate" title="Review asked of {prInfo.requestedReviewers.join(', ')}">Asked of {prInfo.requestedReviewers.join(', ')}</div>
    {:else if prInfo.reviewDecision === 'REVIEW_REQUIRED' && !prInfo.reviewers?.length && next?.step !== 'review'}
      <div class={detail}>{base} needs an approving review to merge.</div>
    {/if}
    {#if canAddressReviews && next?.action !== 'address-reviews'}
      <div class="{detail} py-1">
        <Button size="2xs" variant="subtle" onclick={addressReviews} disabled={!canAgentCreatePr || addressingReviews} title={canAgentCreatePr ? 'Fetch the review comments and send a turn asking the agent to address them' : AGENT_BUSY}>
          {addressingReviews ? 'Fetching…' : 'Address with agent'}
        </Button>
      </div>
    {/if}
    {#if prOpen}
      <label class="{detail} mt-1 flex items-center gap-1.5 cursor-pointer hover:text-foreground" title="When repository collaborators leave new review feedback, send a turn to address it. A busy thread gets it once it is free">
        <Checkbox class="size-3.5" checked={prAuto.addressReviews} onCheckedChange={(v) => prStore.setAuto(sessionId, { addressReviews: v === true })} />
        Address new comments automatically
      </label>
    {/if}
  </PopupRow>

  {#if mergeText}
    <PopupRow label="Merge" value={mergeText} before={mergeDot} testid="step-merge" />
  {/if}
{/if}

<!-- Other PRs tied to this thread: a replaced PR on the same branch, a
     stacked PR into another base, or one the agent opened from a second
     branch. Only the primary is watched; "watch" swaps it. -->
{#if otherPrs.length > 0}
  <PopupRow label="Other PRs" value={String(otherPrs.length)} open={othersOpen} ontoggle={() => { folds.others = !othersOpen; }} title="{plural(otherPrs.length, 'other PR')} in this thread. Alerts and auto turns follow one PR at a time">
    <div class="space-y-0.5 px-3">
      {#each otherPrs as other (other.number)}
        {@const otherTrack = prShipTrack(other)}
        <!-- Coloured as the lozenge's icon would be, were it watched. -->
        <div class="flex items-center gap-2">
          <ShipDot state={otherTrack.stage.state} />
          <span
            class="flex-1 min-w-0 truncate text-muted-foreground"
            title="{other.title ? `${other.title}: ` : ''}{other.headRefName ?? '?'} → {other.baseRefName ?? '?'} ({otherTrack.summary})"
          ><span class="text-foreground">#{other.number}</span> {other.isDraft ? 'draft' : (other.state ?? 'open').toLowerCase()}{other.title ? `: ${other.title}` : ''}</span>
          <Button
            variant="link"
            size="inline"
            onclick={() => prStore.setPrimary(sessionId, other.number)}
            title="Follow this PR instead: the branch's steps, alerts, and auto turns switch to it"
          >
            watch
          </Button>
          <Button variant="external" size="icon-2xs" onclick={() => window.groveBench.openExternal(other.url)} title="Open #{other.number} on GitHub" aria-label="Open #{other.number} on GitHub">
            <ExternalLink />
          </Button>
        </div>
      {/each}
    </div>
  </PopupRow>
{/if}
