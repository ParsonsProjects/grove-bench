<script lang="ts" module>
  import type { ShipAction } from '../lib/ship-track.js';

  /** The next steps the agent does when asked. */
  export type AskAction = Extract<ShipAction, 'fix-ci' | 'address-reviews' | 'create-pr' | 'resolve-conflicts' | 'catch-up'>;
</script>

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
  import { plural, type ShipTrack } from '../lib/ship-track.js';
  import type { GitSyncStatus, PrInfo } from '../../shared/types.js';
  import CopyButton from './CopyButton.svelte';
  import AgentAsk from './AgentAsk.svelte';
  import PrNext from './PrNext.svelte';
  import NextStep from './NextStep.svelte';

  /** Next steps PrNext handles: PR actions the app takes itself. */
  const PR_ACTIONS = new Set<ShipAction>(['merge', 'mark-ready', 'auto-merge', 'disable-auto-merge', 'update-branch', 'tidy']);

  let {
    id,
    track,
    prInfo,
    sync,
    pushing,
    retrying,
    pushError,
    showCreatePr,
    preparing,
    isRunning,
    notice,
    onpush,
    onretrypush,
    onask,
    oncreatepr,
  }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string;
    track: ShipTrack;
    /** The primary PR: what the steps, alerts and auto turns follow. */
    prInfo: PrInfo | null | undefined;
    sync: GitSyncStatus;
    pushing: boolean;
    retrying: boolean;
    /** The last failed push's words, kept while a retry runs. */
    pushError: string | null;
    /** A PR can be made here: offered under the next step when it isn't it. */
    showCreatePr: boolean;
    /** Something is being read before the agent is asked. */
    preparing: boolean;
    isRunning: boolean;
    /** Why an action couldn't go ahead. */
    notice: string | null;
    onpush: () => void;
    onretrypush: () => void;
    onask: (what: AskAction) => void;
    /** Make the PR yourself, in the dialog. */
    oncreatepr: () => void;
  } = $props();

  let next = $derived(track.next);
  /** Origin's copy of the branch has commits this one lacks, so a push
   *  would be refused (pushRefused in lib/ship-track.ts). */
  let pushRefused = $derived(next?.action === 'catch-up');
  let fetchFailed = $derived(prStore.fetchFailedBySession[id] ?? false);
  let humanAlert = $derived(prStore.getAlerts(id).find((a) => a.kind === 'needs_human'));

  let uncommitted = $derived(prStore.uncommittedIn(id));
  let createState = $derived(prStore.askState(id, 'create-pr'));

  function openPr() {
    if (prInfo) void window.groveBench.openExternal(prInfo.url);
  }
</script>

{#snippet createPr(variant: 'default' | 'subtle')}
  <AgentAsk {id} {variant} label="Create PR with agent" title="Ask the agent to commit, push and open the PR" asked={createState} disabled={preparing} onclick={() => onask('create-pr')} />
  <!-- Waits for the turn, so the push can't catch the agent part way
       through committing. -->
  <Button
    size="xs"
    variant="quiet"
    onclick={oncreatepr}
    disabled={isRunning}
    class="disabled:cursor-not-allowed"
    title={isRunning ? 'Create a pull request once the agent finishes its turn' : 'Open the PR dialog: title and description prefilled from the branch\'s commits'}
  >
    Create PR manually…
  </Button>
{/snippet}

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
    <div class="flex flex-wrap items-center gap-2">{@render createPr('default')}</div>
  {:else if action === 'fix-ci'}
    <AgentAsk {id} label="Fix with agent" title="Ask the agent to read the CI logs and fix the failures" asked={prInfo ? prStore.askState(id, `fix-ci:${prInfo.number}`) : null} onclick={() => onask('fix-ci')} />
  {:else if action === 'address-reviews'}
    <AgentAsk {id} label={preparing ? 'Reading…' : 'Send comments to agent'} title="Ask the agent to answer the comments that are open" asked={prStore.commentsAskState(id)} disabled={preparing} onclick={() => onask('address-reviews')} />
  {:else if action === 'resolve-conflicts'}
    <AgentAsk {id} label="Resolve with agent" title="Ask the agent to merge the base branch in, resolve the conflicts and push" asked={prInfo ? prStore.askState(id, `conflicts:${prInfo.number}`) : null} onclick={() => onask('resolve-conflicts')} />
    <Button size="xs" variant="external" onclick={openPr}>Open on GitHub<ExternalLink class="size-3" /></Button>
  {:else if action === 'catch-up'}
    <AgentAsk {id} label="Sort it out with agent" title="Ask the agent to pull those commits in and push. It asks you before any force push" asked={prStore.askState(id, 'catch-up')} onclick={() => onask('catch-up')} />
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
      <Button variant="quiet" size="icon-2xs" onclick={() => prStore.dismissAlert(id, ha.id)} title="Dismiss" aria-label="Dismiss">
        <XIcon />
      </Button>
    </div>
  {/if}
  {#if pushError}
    <div class="flex items-start gap-1" data-testid="push-error">
      <pre class="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono text-caption text-red-400">{pushError}</pre>
      <CopyButton text={pushError} class="size-5 shrink-0" />
      <Button variant="quiet" size="2xs" onclick={() => prStore.dismissPushError(id)} disabled={retrying}>Dismiss</Button>
    </div>
  {/if}
  {#if notice}<p class="text-amber-500" role="status">{notice}</p>{/if}

  <!-- A PR action the app takes itself has its own (PrNext). -->
  {#if next && prInfo && next.action && PR_ACTIONS.has(next.action)}
    <PrNext {id} {next} {prInfo} />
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
    <div class="flex flex-wrap items-center gap-1" data-testid="step-pr">
      {#if prInfo?.state === 'MERGED' && uncommitted > 0}<span class="text-muted-foreground">{plural(uncommitted, 'file')} here not committed.</span>{/if}
      {@render createPr('subtle')}
    </div>
  {/if}
</div>
</div>
{/if}
