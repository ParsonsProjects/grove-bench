<script lang="ts">
  /**
   * The PR tab's checks: each failed one with its log, then the running ones,
   * then the ones that passed (behind a button when there are many). Under
   * them, a rerun of the failed jobs, and fixing them, in grey, while
   * something else is next.
   */
  import { untrack } from 'svelte';
  import { prStore } from '../stores/pr.svelte.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { FailingJob, FailingRun, PrInfo } from '../../shared/types.js';
  import { checksRun, passedText, type ShipStepState } from '../lib/ship-track.js';
  import { errorMessage } from '../../shared/error-message.js';
  import ShipDot from './ShipDot.svelte';
  import AgentAsk from './AgentAsk.svelte';
  import PrSection from './PrSection.svelte';

  let { id, prInfo, state: standing, offerFix, onfix }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string;
    prInfo: PrInfo;
    state: ShipStepState;
    /** Fixing them isn't the next step, so it is offered here. */
    offerFix: boolean;
    onfix: () => void;
  } = $props();

  let prOpen = $derived(prInfo.state === 'OPEN');
  let checks = $derived(prInfo.checks);
  let auto = $derived(prStore.getAuto(id));
  let isNew = $derived(prStore.getAlerts(id).some((a) => a.kind === 'ci_failed'));
  /** The failed GitHub Actions jobs, by run. GitHub reruns a run's failed
   *  jobs together, never one of them. */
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
  let restText = $derived.by(() => {
    const skipped = passed.filter((check) => check.skipped).length;
    const ran = passed.length - skipped;
    return [ran > 0 && `the ${ran} that passed`, skipped > 0 && `the ${skipped} skipped`].filter(Boolean).join(' and ');
  });

  let standingText = $derived(
    prOpen && prInfo.mergeState === 'unstable' && !checks?.failed && !checks?.pending ? "some haven't passed"
      : !checks ? 'none reported'
      : checks.failed > 0 ? `${checks.failed} of ${checksRun(checks)} failed`
      : checks.pending > 0 ? `${checks.pending} of ${checksRun(checks)} running`
      : passedText(checks),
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
      await prStore.openJobLog(id, run, job);
    } catch (e) {
      error = errorMessage(e, 'Could not read the log');
    } finally {
      loadingLog = null;
    }
  }

  // ── Rerun: every run's failed jobs, in one go ──
  /** Those GitHub would take: finished, and not asked for already. */
  let canRerun = $derived(failingRuns.filter((run) => !run.pending && !prStore.getRerun(id, run.runId)));
  let rerunAsked = $derived(failingRuns.map((run) => prStore.getRerun(id, run.runId)).filter((asked) => asked !== undefined));
  let rerunText = $derived(
    canRerun.length > 0 || rerunAsked.length === 0 ? 'Rerun failed jobs'
      : rerunAsked.includes('requesting') ? 'Asking GitHub…'
      : 'Rerun requested',
  );
  let rerunTitle = $derived(
    canRerun.length > 0 ? 'Rerun the failed GitHub Actions jobs, and the jobs that need them'
      : rerunAsked.length > 0 ? 'The checks show it once GitHub starts it'
      : 'Wait for the run to finish: GitHub reruns failed jobs only once every job in it is done',
  );

  async function rerun() {
    error = null;
    const results = await Promise.allSettled(canRerun.map((run) => prStore.rerunFailedJobs(id, run)));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) error = errorMessage(failed.reason, 'Rerun failed');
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
        {#each run.jobs as job, i (job.id ?? i)}
          <li class={line} data-testid="failed-job">
            <ShipDot state="failed" />
            <span class="min-w-0 truncate" title="{run.workflow ?? 'Actions'} / {job.name}, GitHub Actions run {run.runId}">{run.workflow ?? 'Actions'} / <span class="text-red-400">{job.name}</span></span>
            {#if job.seconds !== undefined}<span class="shrink-0 text-caption text-muted-foreground">{duration(job.seconds)}</span>{/if}
            <span class="ml-auto flex shrink-0 items-center gap-1">
              {#if job.id}
                <Button variant="subtle" size="2xs" onclick={() => openLog(run, job)} busy={loadingLog !== null} title="Read the end of this job's log" aria-label="Log of {job.name}">
                  {loadingLog === job.id ? 'Loading…' : 'Log'}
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
            {showPassed ? 'Hide' : 'Show'} {restText}
          </Button>
        </li>
      {/if}
    </ul>
  {/if}
  {#if error}<p class="text-amber-500" role="status">{error}</p>{/if}
  {#if prOpen}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
      {#if offerFix && (checks?.failed ?? 0) > 0}
        <AgentAsk {id} variant="subtle" label="Fix with agent" title="Ask the agent to read the CI logs and fix the failures" asked={prStore.askState(id, `fix-ci:${prInfo.number}`)} onclick={onfix} />
      {/if}
      {#if failingRuns.length > 0}
        <Button size="xs" variant="subtle" onclick={rerun} disabled={canRerun.length === 0 && rerunAsked.length === 0} busy={canRerun.length === 0 && rerunAsked.length > 0} title={rerunTitle}>{rerunText}</Button>
      {/if}
      <label class="flex cursor-pointer items-center gap-1.5 hover:text-foreground" title="Send a fix turn when CI fails, and straight away if it is failing now. A busy thread gets it once it is free. After 2 tries without CI going green, it asks for you: tick it again for 2 more. git push and gh may need to be allowed">
        <Checkbox class="size-3.5" checked={auto.fixCi} onCheckedChange={(v) => prStore.setAuto(id, { fixCi: v === true })} />
        Fix automatically when checks fail
      </label>
    </div>
  {/if}
</PrSection>
