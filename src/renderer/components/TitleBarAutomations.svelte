<script lang="ts">
  /**
   * The automation gate in the title bar, beside the agent monitor (docs/inbox-plan.md),
   * as it is about the whole app, not one thread: whether
   * automatic work runs or is paused, how many threads automations run
   * against the cap, and each plan account's usage against the limits set
   * in Settings, and what automations have waiting to start, with why.
   * Shown only while there is automatic work to hold: a schedule that isn't
   * paused, PR auto mode on a thread, something waiting, or Pause pressed.
   */
  import StatusBarPopover from './StatusBarPopover.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { formatResetTime } from '../lib/reset-time.js';
  import { threadLabel } from '../lib/thread-label.js';
  import { automationGate } from '../stores/automationGate.svelte.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { usageStore } from '../stores/usage.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { STALE_USAGE_MS, windowLimit } from '../../shared/automation-gate.js';
  import { usageUpdatedAt, windowHasReset } from '../../shared/usage.js';

  let open = $state(false);
  let saving = $state(false);

  let gate = $derived(automationGate.settings);
  let threadIds = $derived(schedulesStore.threadIds);
  let running = $derived(automationGate.running(threadIds));
  let anyPrAuto = $derived(store.sessions.some((s) => { const a = prStore.getAuto(s.id); return a.fixCi || a.addressReviews; }));
  let queue = $derived(schedulesStore.queue);
  let shown = $derived(gate.paused || anyPrAuto || queue.length > 0 || schedulesStore.list.some((s) => !s.paused));
  /** Follow-ups shown before "and n more". */
  const QUEUE_ROWS = 5;
  /** The queue by automation, in its order, each with why it waits once:
   *  its follow-ups all wait for the same reason. Cut at QUEUE_ROWS. */
  let queueGroups = $derived.by(() => {
    const groups: { id: string; skill: string; reason: string; items: typeof queue }[] = [];
    for (const item of queue.slice(0, QUEUE_ROWS)) {
      const last = groups.at(-1);
      if (last?.id === item.schedule.id) last.items.push(item);
      else groups.push({ id: item.schedule.id, skill: item.schedule.skill, reason: item.reason, items: [item] });
    }
    return groups;
  });

  /** The agents that report plan usage: one per Claude account. */
  let accounts = $derived(agentsStore.list.filter((a) => agentsStore.declares(a.id, 'usage')));

  /** An account's plan windows that have a limit set, as percent used. */
  function windowsOf(accountId: string, now: number) {
    const usage = usageStore.get(accountId);
    if (!usage?.available) return { usage, rows: [] };
    const rows = usage.windows
      .map((w) => {
        const limit = windowLimit(w.id, gate);
        const percent = windowHasReset(w, now) ? 0 : Math.round(w.utilization * 100);
        return { id: w.id, label: w.label, percent, limit, resetsAt: w.resetsAt, held: limit > 0 && percent >= limit };
      })
      .filter((r) => r.limit > 0);
    return { usage, rows };
  }

  let label = $derived(
    (gate.paused
      ? 'Automatic work paused'
      : `Automatic work: ${running.length}${gate.maxThreads > 0 ? ` of ${gate.maxThreads}` : ''} threads running`)
    + (queue.length > 0 ? `, ${queue.length} waiting to start` : ''),
  );

  function openFollowUp(id: string) {
    open = false;
    followUpsStore.reveal(id);
  }

  function toggleOpen() {
    open = !open;
    // Seed accounts no thread has fetched for yet with their saved figures.
    if (open) for (const a of accounts) void usageStore.loadCached(a.id);
  }

  async function setPaused(paused: boolean) {
    saving = true;
    try {
      await automationGate.setPaused(paused);
    } catch (e) {
      console.error('[automations] could not save the pause:', e);
    } finally {
      saving = false;
    }
  }

  function openThread(id: string) {
    open = false;
    store.activeSessionId = id;
    store.clearNeedsAttention(id);
  }

  function openSettings() {
    open = false;
    settingsStore.openAt('limits');
  }
</script>

{#if shown}
  <!-- In the title bar, beside the agent monitor: seen whatever is open,
       the board (which folds the sidebar) included. -->
  <StatusBarPopover bind:open panelClass="w-72" class="h-full" side="below" align="right" label="Automatic work">
    {#snippet trigger()}
      <button
        type="button"
        class="win-btn flex h-full items-center gap-1.5 px-2.5 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground {open ? 'bg-muted text-foreground' : ''}"
        onclick={toggleOpen}
        title="{label}. Click for the limits and Pause"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-popover-trigger
        data-testid="automations"
      >
        <span class="size-1.5 shrink-0 {gate.paused ? 'bg-muted-foreground/40' : running.length > 0 ? 'bg-status-working' : 'bg-green-500'}" aria-hidden="true"></span>
        <span class="whitespace-nowrap">{gate.paused ? 'Auto paused' : `Auto ${running.length}${gate.maxThreads > 0 ? `/${gate.maxThreads}` : ''}`}{queue.length > 0 ? ` · ${queue.length} waiting` : ''}</span>
      </button>
    {/snippet}

    <div class="flex flex-col gap-3 text-xs">
      <div class="flex items-center justify-between gap-2">
        <span class="text-foreground">{gate.paused ? 'Automatic work is paused' : 'Automatic work runs'}</span>
        <Button size="xs" variant={gate.paused ? 'subtle-primary' : 'subtle'} disabled={saving} onclick={() => setPaused(!gate.paused)}>
          {gate.paused ? 'Resume' : 'Pause'}
        </Button>
      </div>

      <div class="flex flex-col gap-1">
        <SectionLabel>Threads from automations</SectionLabel>
        <span class="text-muted-foreground">
          {running.length} running{#if gate.maxThreads > 0}, at most {gate.maxThreads} at once{/if}
        </span>
        {#each running as id (id)}
          {@const session = store.sessions.find((s) => s.id === id)}
          {#if session}
            <button class="text-left truncate text-foreground hover:underline" onclick={() => openThread(id)}>{threadLabel(session)}</button>
          {/if}
        {/each}
      </div>

      {#if queue.length > 0}
        <div class="flex flex-col gap-1.5">
          <SectionLabel>Waiting to start</SectionLabel>
          {#each queueGroups as group (group.id)}
            <div class="flex flex-col min-w-0">
              <span class="text-muted-foreground"><span class="font-mono text-foreground/80">{group.skill}</span>: {group.reason}</span>
              {#each group.items as item (item.followUp.id)}
                <button class="text-left truncate text-foreground hover:underline pl-2" title="Show it in Follow-ups" onclick={() => openFollowUp(item.followUp.id)}>
                  {#if item.followUp.source}#{item.followUp.source.number}{' '}{/if}{item.followUp.title}
                </button>
              {/each}
            </div>
          {/each}
          {#if queue.length > QUEUE_ROWS}
            <span class="text-muted-foreground">and {queue.length - QUEUE_ROWS} more</span>
          {/if}
        </div>
      {/if}

      {#each accounts as account (account.id)}
        {@const now = Date.now()}
        {@const { usage, rows } = windowsOf(account.id, now)}
        <div class="flex flex-col gap-1">
          <SectionLabel>{account.displayName}</SectionLabel>
          {#if !usage}
            <span class="text-muted-foreground">No plan figures yet. A thread's first turn brings them.</span>
          {:else if !usage.available}
            <span class="text-muted-foreground">No plan limits (signed in with an API key)</span>
          {:else}
            {#each rows as row (row.id)}
              <div class="flex items-center justify-between gap-2">
                <span class={row.held ? 'text-status-attention' : 'text-muted-foreground'}>{row.label}</span>
                <span class={row.held ? 'text-status-attention' : 'text-foreground'}>
                  {row.percent}% <span class="text-muted-foreground">of {row.limit}%</span>
                </span>
              </div>
              {#if row.held}
                <span class="text-muted-foreground">Holding new work{#if row.resetsAt}, until it resets {formatResetTime(row.resetsAt, now)}{/if}</span>
              {/if}
            {/each}
            {#if now - usageUpdatedAt(usage) > STALE_USAGE_MS}
              <span class="text-muted-foreground">Figures from over 15 minutes ago</span>
            {/if}
          {/if}
        </div>
      {/each}

      <Button size="xs" variant="link" class="self-start px-0" onclick={openSettings}>Limits in Settings</Button>
    </div>
  </StatusBarPopover>
{/if}

<style>
  /* Out of the title bar's drag region, like its other buttons. */
  .win-btn {
    -webkit-app-region: no-drag;
  }
</style>
