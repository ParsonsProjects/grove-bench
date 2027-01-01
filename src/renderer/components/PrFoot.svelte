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
  import PushUnderWay from './PushUnderWay.svelte';
  import { onDestroy } from 'svelte';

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
    onpublish,
    onlost,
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
    /** Put the project on GitHub, in the dialog. */
    onpublish: () => void;
    /** A button here went as it was pressed: find the keyboard a place. */
    onlost: () => void;
  } = $props();

  let next = $derived(track.next);
  /** Origin's copy of the branch has commits this one lacks, so a push
   *  would be refused (pushRefused in lib/ship-track.ts). */
  let pushRefused = $derived(next?.action === 'catch-up' && sync.ahead > 0);
  let tone = $derived<'danger' | 'warning' | 'plain'>(next?.action === 'retry-push' ? 'danger' : pushRefused ? 'warning' : 'plain');
  let fetchFailed = $derived(prStore.fetchFailedBySession[id] ?? false);
  let humanAlert = $derived(prStore.getAlerts(id).find((a) => a.kind === 'needs_human'));

  let uncommitted = $derived(prStore.uncommittedIn(id) ?? 0);
  let creatingPr = $derived(prStore.isUnderWay(id, 'create'));
  let createState = $derived(prStore.askState(id, 'create-pr'));

  /** PrNext draws the next step: a PR action the app takes itself, or a
   *  merge offered beside another step. */
  let isPrAction = $derived(!!next && !!prInfo && (!!next.canMerge || (!!next.action && PR_ACTIONS.has(next.action))));
  /** Why the last PR action here failed, once it isn't the next step any
   *  more. PrNext says it until then. */
  let actionError = $derived.by(() => {
    const last = prStore.prActionBySession[id];
    return !isPrAction && last?.from === 'next' ? last.error : null;
  });
  onDestroy(() => prStore.clearPrAction(id, 'next')); // read, unless it's still running

  function openPr() {
    if (prInfo) void window.groveBench.openExternal(prInfo.url);
  }
</script>

{#snippet createPr(isNext: boolean)}
  <AgentAsk {id} next={isNext} variant={isNext ? 'default' : 'subtle'} label="Create PR with agent" title="Ask the agent to commit, push and open the PR" asked={createState} busy={preparing || creatingPr} onclick={() => onask('create-pr')} />
  <!-- Waits for the turn, so the push can't catch the agent part way
       through committing. -->
  <Button
    size="xs"
    variant="quiet"
    onclick={oncreatepr}
    disabled={isRunning || pushing}
    class="disabled:cursor-not-allowed"
    title={isRunning ? 'Create a pull request once the agent finishes its turn' : pushing ? 'The branch is being pushed' : 'Open the PR dialog: title and description prefilled from the branch\'s commits'}
  >
    Create PR manually…
  </Button>
{/snippet}

{#snippet nextActions()}
  {@render nextAction(next?.action)}
{/snippet}

{#snippet nextAction(action: ShipAction | undefined)}
  {#if action === 'retry-push'}
    <Button size="xs" onclick={onretrypush} busy={retrying || pushing} data-region-focus class="aria-disabled:cursor-wait">{retrying ? 'Pushing…' : 'Retry push'}</Button>
  {:else if action === 'publish'}
    <Button size="xs" onclick={onpublish} data-region-focus title="Make a GitHub repository for this project and push its base branch">Publish to GitHub…</Button>
  {:else if action === 'push-base'}
    <Button size="xs" onclick={onpush} busy={pushing} data-region-focus class="aria-disabled:cursor-wait" title="Push the project's base branch to origin">{pushing ? 'Pushing…' : 'Push base branch'}</Button>
  {:else if action === 'push'}
    <Button size="xs" onclick={onpush} busy={pushing} data-region-focus class="aria-disabled:cursor-wait" title="Push this branch's commits to origin">
      {pushing ? 'Pushing…' : `Push ${plural(sync.ahead, 'commit')}`}
    </Button>
  {:else if action === 'create-pr'}
    <div class="flex flex-wrap items-center gap-2">{@render createPr(true)}</div>
  {:else if action === 'fix-ci'}
    <AgentAsk {id} next label="Fix with agent" title="Ask the agent to read the CI logs and fix the failures" asked={prInfo ? prStore.askState(id, `fix-ci:${prInfo.number}`) : null} onclick={() => onask('fix-ci')} />
  {:else if action === 'address-reviews'}
    <AgentAsk {id} next label={preparing ? 'Reading…' : 'Send comments to agent'} title="Ask the agent to answer the comments that are open" asked={prStore.commentsAskState(id)} busy={preparing} onclick={() => onask('address-reviews')} />
  {:else if action === 'resolve-conflicts'}
    <AgentAsk {id} next label="Resolve with agent" title="Ask the agent to merge the base branch in, resolve the conflicts and push" asked={prInfo ? prStore.askState(id, `conflicts:${prInfo.number}`) : null} onclick={() => onask('resolve-conflicts')} />
    <Button size="xs" variant="external" onclick={openPr}>Open on GitHub<ExternalLink class="size-3" /></Button>
  {:else if action === 'catch-up'}
    <AgentAsk {id} next label={sync.ahead > 0 ? 'Sort it out with agent' : 'Pull with agent'} title={sync.ahead > 0 ? 'Ask the agent to pull those commits in and push. It asks you before any force push' : 'Ask the agent to pull those commits in and say what they change'} asked={prStore.askState(id, 'catch-up')} onclick={() => onask('catch-up')} />
  {:else if action === 'open-pr'}
    <Button size="xs" variant="external" onclick={openPr} data-region-focus>Open on GitHub<ExternalLink class="size-3" /></Button>
  {/if}
{/snippet}

{#if next || pushing || actionError || pushError || humanAlert || notice || fetchFailed || showCreatePr}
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
      <Button variant="quiet" size="icon-2xs" onclick={() => { prStore.dismissAlert(id, ha.id); onlost(); }} title="Dismiss" aria-label="Dismiss">
        <XIcon />
      </Button>
    </div>
  {/if}
  {#if pushError}
    <div class="flex items-start gap-1" data-testid="push-error">
      <pre class="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono text-caption text-red-400">{pushError}</pre>
      <CopyButton text={pushError} class="size-5 shrink-0" />
      <Button variant="quiet" size="2xs" onclick={() => { prStore.dismissPushError(id); onlost(); }} disabled={retrying}>Dismiss</Button>
    </div>
  {/if}
  {#if actionError}
    <div class="flex items-start gap-1">
      <p class="min-w-0 flex-1 text-red-400" role="alert">{actionError}</p>
      <Button variant="quiet" size="2xs" onclick={() => { prStore.clearPrAction(id, 'next'); onlost(); }}>Dismiss</Button>
    </div>
  {/if}
  {#if pushing}<PushUnderWay {id} />{/if}
  {#if notice}<p class="text-amber-500" role="status">{notice}</p>{/if}

  {#if next && prInfo && isPrAction}
    <PrNext {id} {next} {prInfo} {tone} {onlost} step={next.canMerge ? nextActions : undefined} />
  {:else if next}
    <NextStep
      title={next.headline}
      {tone}
      actions={next.action ? nextActions : undefined}
    >
      {#if next.detail}<p>{next.detail}</p>{/if}
    </NextStep>
  {/if}
  {#if showCreatePr && next?.action !== 'create-pr'}
    <!-- Never out of reach while something else comes first. -->
    <div class="flex flex-wrap items-center gap-1" data-testid="step-pr">
      {#if prInfo?.state === 'MERGED' && uncommitted > 0}<span class="text-muted-foreground">{plural(uncommitted, 'file')} here not committed.</span>{/if}
      {@render createPr(false)}
    </div>
  {/if}
</div>
</div>
{/if}
