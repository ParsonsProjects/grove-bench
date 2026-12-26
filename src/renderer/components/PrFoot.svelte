<script lang="ts">
  /**
   * The PR tab's foot, always in view while the rest scrolls: the one thing
   * to do now, with the tab's one main action (lib/ship-track.ts `next`),
   * and what went wrong with the last one. An action that isn't the next
   * step is in its own part of the tab, in grey, so nothing is offered
   * twice.
   */
  import { prStore } from '../stores/pr.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { plural, type ShipAction, type ShipTrack } from '../lib/ship-track.js';
  import type { GitSyncStatus, PrInfo } from '../../shared/types.js';
  import CopyButton from './CopyButton.svelte';
  import PrNext from './PrNext.svelte';
  import NextStep from './NextStep.svelte';

  /** Next steps PrNext handles: PR actions the app takes itself. */
  const PR_ACTIONS = new Set<ShipAction>(['merge', 'mark-ready', 'auto-merge', 'disable-auto-merge', 'update-branch', 'tidy']);

  let {
    sessionId,
    track,
    prInfo,
    sync,
    canAgent,
    pushing,
    retrying,
    pushError,
    showCreatePr,
    preparingPrTurn,
    isRunning,
    addressing,
    notice,
    onpush,
    onretrypush,
    oncreatepr,
    onfix,
    onaddress,
  }: {
    sessionId: string;
    track: ShipTrack;
    /** The primary PR: what the steps, alerts and auto turns follow. */
    prInfo: PrInfo | null | undefined;
    sync: GitSyncStatus;
    /** The agent can take a turn now (PrPanel decides, for the whole tab). */
    canAgent: boolean;
    pushing: boolean;
    retrying: boolean;
    /** The last failed push's words, kept while a retry runs. */
    pushError: string | null;
    /** A PR can be made here: offered under the next step when it isn't it. */
    showCreatePr: boolean;
    preparingPrTurn: boolean;
    isRunning: boolean;
    /** The comments are being fetched to send. */
    addressing: boolean;
    /** Why an action couldn't go ahead: the agent busy, say. */
    notice: string | null;
    onpush: () => void;
    onretrypush: () => void;
    oncreatepr: (how: 'agent' | 'manual') => void;
    onfix: () => void;
    onaddress: () => void;
  } = $props();

  let next = $derived(track.next);
  /** Origin's copy of the branch has commits this one lacks, so a push
   *  would be refused (pushRefused in lib/ship-track.ts). */
  let pushRefused = $derived(next?.step === 'push' && !next.action);
  let fetchFailed = $derived(prStore.fetchFailedBySession[sessionId] ?? false);
  let humanAlert = $derived(prStore.getAlerts(sessionId).find((a) => a.kind === 'needs_human'));

  const AGENT_BUSY = 'The agent must be idle and running';

  function openPr() {
    if (prInfo) void window.groveBench.openExternal(prInfo.url);
  }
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
        disabled={!canAgent || preparingPrTurn}
        class="disabled:cursor-not-allowed"
        title={!canAgent ? 'The agent must be idle and running to take this turn' : 'Send a turn asking the agent to commit, push, and open the PR'}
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
    <Button size="xs" onclick={onfix} disabled={!canAgent} class="disabled:cursor-not-allowed" title={canAgent ? 'Send a turn asking the agent to read the CI logs and fix the failures' : AGENT_BUSY}>
      Fix with agent
    </Button>
  {:else if action === 'address-reviews'}
    <Button size="xs" onclick={onaddress} disabled={!canAgent || addressing} class="disabled:cursor-not-allowed" title={canAgent ? 'Send a turn asking the agent to address the open review comments' : AGENT_BUSY}>
      {addressing ? 'Fetching…' : 'Send comments to agent'}
    </Button>
  {:else if action === 'open-pr'}
    <Button size="xs" variant="external" onclick={openPr}>Open on GitHub<ExternalLink class="size-3" /></Button>
  {/if}
{/snippet}

{#if next || pushError || humanAlert || notice || fetchFailed || showCreatePr}
<div class="shrink-0 border-t border-border bg-card {prInfo ? '' : 'border-b'}" data-testid="pr-foot">
<div class="mx-auto flex max-w-3xl flex-col gap-2 px-4 py-3">
  {#if fetchFailed}
    <p class="text-amber-500" title="The last gh fetch failed: check network and gh auth status">
      May be out of date: the last GitHub fetch failed
    </p>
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
  {#if pushError}
    <div class="flex items-start gap-1" data-testid="push-error">
      <pre class="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono text-caption text-red-400">{pushError}</pre>
      <CopyButton text={pushError} class="size-5 shrink-0" />
      <Button variant="quiet" size="2xs" onclick={() => prStore.dismissPushError(sessionId)} disabled={retrying}>Dismiss</Button>
    </div>
  {/if}
  {#if notice}<p class="text-amber-500" role="status">{notice}</p>{/if}

  <!-- A PR action the app takes itself has its own (PrNext). -->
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
  {#if showCreatePr && next?.action !== 'create-pr'}
    <!-- Never out of reach while something else comes first. -->
    <div class="flex items-center gap-1" data-testid="step-pr">
      <Button size="xs" variant="subtle" onclick={() => oncreatepr('agent')} disabled={!canAgent || preparingPrTurn} title={!canAgent ? 'The agent must be idle and running to take this turn' : 'Send a turn asking the agent to commit, push, and open the PR'}>
        Create PR with agent
      </Button>
      <Button size="xs" variant="quiet" onclick={() => oncreatepr('manual')} disabled={isRunning} title={isRunning ? 'Create a pull request once the agent finishes its turn' : 'Open the PR dialog: title and description prefilled from the branch\'s commits'}>
        manually…
      </Button>
    </div>
  {/if}
</div>
</div>
{/if}
