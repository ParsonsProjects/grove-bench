<script lang="ts">
  /**
   * The branch lozenge: one icon for where the branch is on its way to
   * merged (ShipIcon: its shape the stage, its colour the step that matters
   * most; lib/ship-track.ts), then the branch's name. It opens and closes
   * the PR tab (PrPanel), where the branch is pushed, switched and merged.
   * A green mark at its end says there is something to do there now
   * (ship-track's Next: push, create a PR, fix failed checks, address
   * requested changes, conflicts, a branch behind its base, or a PR GitHub
   * says is ready to merge). A merge or rebase stopped part way adds its
   * word in amber ("rebasing 1/2").
   *
   * Also keeps the PR and sync status polled while the bar is mounted.
   */
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { operationShort, operationTitle } from '../lib/git-operation.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { lozenge, lozengeMark } from '../lib/lozenge.js';
  import ShipIcon from './ShipIcon.svelte';

  let { sessionId }: { sessionId: string } = $props();

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let sessionBranch = $derived(session?.branch ?? '');
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  /** A merge, rebase, cherry-pick or revert stopped part way in the worktree. */
  let operation = $derived(gitStatusStore.getStatus(sessionId).operation);
  /** The primary PR: what the lozenge, alerts, and automation follow. */
  let prInfo = $derived(prStore.getPr(sessionId));
  let gitSync = $derived(prStore.getSync(sessionId));
  let pushError = $derived(prStore.getPushError(sessionId));

  let open = $derived(messageStore.getActiveTab(sessionId) === 'pr');
  function toggle() {
    messageStore.setActiveTab(sessionId, open ? 'activity' : 'pr');
  }

  // ── Polling ──
  // Poll PR + branch sync status while this status bar is mounted
  $effect(() => prStore.watch(sessionId));

  // Re-fetch PR info when a turn finishes (agent may have committed/pushed/created a PR)
  let prevRunning = $state(false);
  $effect(() => {
    if (prevRunning && !isRunning) {
      void prStore.refresh(sessionId, true);
    }
    prevRunning = isRunning;
  });

  // Ahead/behind counts belong to the branch shown next to them: re-fetch when
  // it changes (e.g. the agent switched mid-turn). Not forced, so a picker
  // switch that already refreshed doesn't fetch twice.
  let prevBranch = '';
  $effect(() => {
    const branch = sessionBranch;
    if (prevBranch && branch && branch !== prevBranch) void prStore.refresh(sessionId);
    prevBranch = branch;
  });

  // ── The ship track ──
  let prAuto = $derived(prStore.getAuto(sessionId));
  let otherPrCount = $derived(prInfo ? prStore.getPrs(sessionId).filter((p) => p.number !== prInfo.number).length : 0);
  /** The same icon and words as the sidebar's row for this thread. */
  let ship = $derived(prStore.branchShip(sessionId));
  let track = $derived(ship.track);
  let repoName = $derived(session?.repoPath ? store.repoDisplayName(session.repoPath) : '');
  /** The lozenge's icon is shape and colour only: the tooltip says it in words. */
  let lozengeTitle = $derived.by(() => {
    const parts = [`${repoName ? `${repoName} / ` : ''}${sessionBranch || 'no branch'}${ship.summary ? `: ${ship.summary}` : ''}`];
    if (operation) parts.push(`${operationTitle(operation)} stopped part way`);
    if (ship.alert) parts.push('new PR activity');
    if (ship.stale) parts.push('may be out of date, the last GitHub fetch failed');
    // Saved across restarts, so say when it is on rather than leave it hidden.
    const auto = [prAuto.fixCi && 'fix CI', prAuto.addressReviews && 'address reviews'].filter(Boolean);
    if (prInfo?.state === 'OPEN' && auto.length > 0) parts.push(`auto: ${auto.join(' + ')}`);
    if (otherPrCount > 0) parts.push(`+${otherPrCount} more PR${otherPrCount === 1 ? '' : 's'} in this thread`);
    return `${parts.join(', ')}. ${open ? 'Click to close the PR tab' : 'Click to push, open a pull request or switch branch'} (Alt+6)`;
  });
</script>

{#if sessionBranch || prInfo || pushError || gitSync.ahead > 0 || gitSync.behind > 0}
  <button
    onclick={toggle}
    class={lozenge({ open, class: 'min-w-10 shrink' })}
    title={lozengeTitle}
    aria-label="Branch {sessionBranch || 'none'}{ship.summary ? `: ${ship.summary}` : ''}{track.actionable ? ', something to do' : ''}{operation ? `, ${operationTitle(operation)} stopped part way` : ''}"
    aria-expanded={open}
    data-testid="branch"
  >
    <!-- Dimmed when the last GitHub fetch failed, so it may be old;
         pulsing while there is PR activity you haven't looked at. -->
    <ShipIcon stage={track.stage} stale={ship.stale} alert={ship.alert && !open} data-testid="ship-icon" />
    <span class="hidden @[16rem]:inline min-w-0 truncate max-w-16 @xs:max-w-24 @sm:max-w-32 @2xl:max-w-56">{sessionBranch || 'no branch'}</span>
    {#if operation}
      <span class="text-status-attention">{operationShort(operation)}</span>
    {/if}
    {#if track.actionable}
      <span class={lozengeMark({ place: 'inside' })}></span>
    {/if}
  </button>
{/if}
