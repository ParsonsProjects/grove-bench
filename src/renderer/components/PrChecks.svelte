<script lang="ts">
  /**
   * The PR tab's checks: each failed one with its log and a rerun, then the
   * running ones, then the ones that passed (behind a button when there are
   * many). Fixing them is here too, in grey, while something else is next.
   */
  import { untrack } from 'svelte';
  import { prStore } from '../stores/pr.svelte.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { FailingJob, FailingRun, PrInfo } from '../../shared/types.js';
  import type { ShipStepState } from '../lib/ship-track.js';
  import { errorMessage } from '../../shared/error-message.js';
  import ShipDot from './ShipDot.svelte';
  import PrSection from './PrSection.svelte';

  let { sessionId, prInfo, state: standing, canAgent, offerFix, onfix }: {
    sessionId: string;
    prInfo: PrInfo;
    state: ShipStepState;
    /** The agent can take a turn now. */
    canAgent: boolean;
    /** Fixing them isn't the next step, so it is offered here. */
    offerFix: boolean;
    onfix: () => void;
  } = $props();

  let prOpen = $derived(prInfo.state === 'OPEN');
  let checks = $derived(prInfo.checks);
  let auto = $derived(prStore.getAuto(sessionId));
  let isNew = $derived(prStore.getAlerts(sessionId).some((a) => a.kind === 'ci_failed'));
  /** The failed GitHub Actions jobs, by run: each with its log, each run
   *  with a rerun. */
  let failingRuns = $derived(prInfo.failingRuns ?? []);
  /** Failing checks with no Actions job here to show: other CI services',
   *  whose logs are with the service that ran them. Without failing runs,
   *  every failing check. */
  let otherFailing = $derived(failingRuns.length > 0 ? (prInfo.otherFailingChecks ?? []) : (prInfo.failingChecks ?? []));
  let running = $derived(prInfo.runningChecks ?? []);
  let passed = $derived(prInfo.passedChecks ?? []);

  /** More than this many passed are behind a button: it's the others you
   *  came for. */
  const FEW = 5;
  let showPassed = $state(false);

  let standingText = $derived(
    !checks ? 'none reported'
      : checks.failed > 0 ? `${checks.failed} of ${checks.total} failed`
      : checks.pending > 0 ? `${checks.pending} of ${checks.total} running`
      : `${checks.passed} passed`,
  );

  let error = $state<string | null>(null);
  let loadingLog = $state<string | null>(null);

  // Another commit's checks: what was said about the last one's goes.
  $effect(() => {
    void prInfo.headSha;
    untrack(() => { error = null; });
  });

  async function openLog(run: FailingRun, job: FailingJob) {
    if (loadingLog || !job.id) return;
    loadingLog = job.id;
    error = null;
    try {
      await prStore.openJobLog(sessionId, run, job);
    } catch (e) {
      error = errorMessage(e, 'Could not read the log');
    } finally {
      loadingLog = null;
    }
  }

  async function rerun(run: FailingRun) {
    error = null;
    try {
      await prStore.rerunFailedJobs(sessionId, run);
    } catch (e) {
      error = errorMessage(e, 'Rerun failed');
    }
  }

  function rerunTitle(run: FailingRun, asked: 'requesting' | 'requested' | undefined): string {
    if (asked === 'requested') return 'Rerun requested. The checks show it once GitHub starts it';
    if (run.pending) return 'Wait for this run to finish: GitHub reruns failed jobs only once every job in it is done';
    return 'Rerun this run\'s failed jobs, and the jobs that need them, on GitHub';
  }

  function duration(seconds: number | undefined): string {
    if (seconds === undefined) return '';
    const m = Math.floor(seconds / 60);
    return m > 0 ? `${m}m ${seconds % 60}s` : `${seconds}s`;
  }

  const line = 'flex min-w-0 items-center gap-2';
</script>

{#snippet value()}<ShipDot state={standing} />{standingText}{/snippet}
{#snippet note()}
  {#if isNew}<Badge tone="warning" class="shrink-0" title="Failed since you last looked">new</Badge>{/if}
{/snippet}

<PrSection label="Checks" {value} {note} testid="step-checks">
  {#if failingRuns.length + otherFailing.length + running.length + passed.length > 0}
    <ul class="flex flex-col gap-1.5">
      {#each failingRuns as run (run.runId)}
        {@const asked = prStore.getRerun(sessionId, run.runId)}
        {#each run.jobs as job, i (job.id ?? job.name)}
          <li class={line} data-testid="failed-job">
            <ShipDot state="failed" />
            <span class="min-w-0 truncate" title="{run.workflow ?? 'Actions'} / {job.name}, GitHub Actions run {run.runId}">{run.workflow ?? 'Actions'} / <span class="text-red-400">{job.name}</span></span>
            {#if job.seconds !== undefined}<span class="shrink-0 text-caption text-muted-foreground">{duration(job.seconds)}</span>{/if}
            <span class="ml-auto flex shrink-0 items-center gap-1">
              {#if job.id}
                <Button variant="subtle" size="2xs" onclick={() => openLog(run, job)} disabled={loadingLog !== null} title="Read the end of this job's log">
                  {loadingLog === job.id ? 'loading…' : 'log'}
                </Button>
              {/if}
              {#if i === 0 && prOpen}
                <Button variant="subtle" size="2xs" onclick={() => rerun(run)} disabled={run.pending || asked !== undefined} title={rerunTitle(run, asked)}>
                  {asked === 'requesting' ? 'asking…' : asked === 'requested' ? 'rerun requested' : 'rerun'}
                </Button>
              {/if}
            </span>
          </li>
        {/each}
      {/each}
      {#each otherFailing as name, i (i)}
        <li class={line} title={failingRuns.length > 0 ? 'Not a GitHub Actions job of this repository: its log is with the service that ran it' : undefined}>
          <ShipDot state="failed" />
          <span class="min-w-0 truncate text-red-400" title={name}>{name}</span>
        </li>
      {/each}
      {#each running as name, i (i)}
        <li class={line}>
          <ShipDot state="running" />
          <span class="min-w-0 truncate" title={name}>{name}</span>
          <span class="shrink-0 text-caption text-status-working">running</span>
        </li>
      {/each}
      {#if passed.length <= FEW || showPassed}
        {#each passed as check, i (i)}
          <li class="{line} text-muted-foreground">
            <ShipDot state={check.skipped ? 'todo' : 'done'} />
            <span class="min-w-0 truncate" title={check.name}>{check.name}</span>
            <span class="shrink-0 text-caption">{check.skipped ? 'skipped' : duration(check.seconds)}</span>
          </li>
        {/each}
      {/if}
      {#if passed.length > FEW}
        <li>
          <Button variant="link" size="inline" onclick={() => { showPassed = !showPassed; }} aria-expanded={showPassed}>
            {showPassed ? 'Hide' : 'Show'} the {passed.length} that passed
          </Button>
        </li>
      {/if}
    </ul>
  {/if}
  {#if error}<p class="text-amber-500" role="status">{error}</p>{/if}
  {#if prOpen}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
      {#if offerFix && (checks?.failed ?? 0) > 0}
        <Button size="xs" variant="subtle" onclick={onfix} disabled={!canAgent} title={canAgent ? 'Send a turn asking the agent to read the CI logs and fix the failures' : 'The agent must be idle and running'}>
          Fix with agent
        </Button>
      {/if}
      <label class="flex cursor-pointer items-center gap-1.5 hover:text-foreground" title="Send a fix turn when CI fails, and straight away if it is failing now. A busy thread gets it once it is free. After 2 tries without CI going green, it asks for you: tick it again for 2 more. git push and gh may need to be allowed">
        <Checkbox class="size-3.5" checked={auto.fixCi} onCheckedChange={(v) => prStore.setAuto(sessionId, { fixCi: v === true })} />
        Fix automatically when checks fail
      </label>
    </div>
  {/if}
</PrSection>
