<script lang="ts">
  /**
   * The thread header's Branch button: one icon for where the branch is on its
   * way to merged (ShipIcon, as on the sidebar's row), and a green mark when
   * the Branch tab has something for you to do, in any of the thread's projects.
   * It opens that tab, and says the rest in its tooltip: the branch, its
   * checks, automatic turns, and what is left in linked projects.
   *
   * Every thread's header stays mounted, so this is also what keeps the PRs
   * read, whether or not the tab is open.
   */
  import { untrack } from 'svelte';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { operationShort, operationTitle } from '../lib/git-operation.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import ShipIcon from './ShipIcon.svelte';

  let { sessionId, open, onopen }: {
    sessionId: string;
    /** The PR tab is on show. */
    open: boolean;
    /** Opens the tab, or closes it when it's open. */
    onopen: () => void;
  } = $props();

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let sessionBranch = $derived(session?.branch ?? '');
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  /** A merge, rebase, cherry-pick or revert stopped part way in the worktree. */
  let operation = $derived(gitStatusStore.getStatus(sessionId).operation);
  /** The primary PR: what the button, alerts, and automation follow. */
  let prInfo = $derived(prStore.getPr(sessionId));

  // ── Polling ──
  // At once, and as a project is linked. From then on prStore polls them.
  let checkouts = $derived(prStore.checkouts(sessionId));
  let checkoutKey = $derived(checkouts.join('\n'));
  $effect(() => {
    void checkoutKey;
    untrack(() => prStore.refreshThread(sessionId));
  });

  // Re-fetch PR info when a turn finishes (agent may have committed/pushed/created a PR)
  let prevRunning = $state(false);
  $effect(() => {
    if (prevRunning && !isRunning) {
      prStore.refreshThread(sessionId, true);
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
  /** The linked projects' branches, for what is left to do in them. */
  let linked = $derived(checkouts.slice(1).map((id) => ({ name: store.repoDisplayName(prStore.repoOf(id)), ship: prStore.branchShip(id) })));
  let toDo = $derived(track.actionable || linked.some((l) => l.ship.track.actionable));
  let alert = $derived(ship.alert || linked.some((l) => l.ship.alert));
  let repoName = $derived(session?.repoPath ? store.repoDisplayName(session.repoPath) : '');
  /** The icon is shape and colour only: the tooltip says it in words. */
  let title = $derived.by(() => {
    if (session?.noGit) return 'Branch (Alt+6)';
    const parts = [`${repoName ? `${repoName} / ` : ''}${sessionBranch || 'no branch'}${ship.summary ? `: ${ship.summary}` : ''}`];
    if (operation) parts.push(`${operationTitle(operation)} stopped part way`);
    if (alert) parts.push('new PR activity');
    if (ship.stale) parts.push('may be out of date, the last GitHub fetch failed');
    // Saved across restarts, so say when it is on rather than leave it hidden.
    const auto = [prAuto.fixCi && 'fix CI', prAuto.addressReviews && 'address reviews'].filter(Boolean);
    if (prInfo?.state === 'OPEN' && auto.length > 0) parts.push(`auto: ${auto.join(' + ')}`);
    if (otherPrCount > 0) parts.push(`+${otherPrCount} more PR${otherPrCount === 1 ? '' : 's'} in this thread`);
    parts.push(...linked.flatMap((l) => (l.ship.track.actionable && l.ship.track.next ? [`${l.name}: ${l.ship.track.next.headline}`] : [])));
    return `Branch (Alt+6). ${parts.join(', ')}`;
  });
  let label = $derived(
    session?.noGit ? 'Branch'
      : `Branch${ship.summary ? `, ${ship.summary}` : ''}${toDo ? ', something to do' : ''}${operation ? `, ${operationTitle(operation)} stopped part way` : ''}`,
  );
</script>

<Button
  variant="quiet"
  size="sm"
  class="relative px-2 gap-1.5 {open ? 'bg-accent text-foreground' : ''}"
  onclick={onopen}
  aria-pressed={open}
  aria-label={label}
  {title}
  data-testid="pr-button"
>
  {#if session?.noGit}
    <GitBranchIcon />
  {:else}
    <!-- Dimmed when the last GitHub fetch failed, so it may be old; pulsing
         while there is PR activity you haven't looked at. -->
    <ShipIcon stage={track.stage} stale={ship.stale} alert={alert && !open} iconClass="size-4" data-testid="ship-icon" />
    {#if operation}<span class="text-xs text-status-attention">{operationShort(operation)}</span>{/if}
    {#if toDo}<span class="absolute top-1 right-1 size-1.5 bg-primary" aria-hidden="true"></span>{/if}
  {/if}
</Button>
