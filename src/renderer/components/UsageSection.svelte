<script lang="ts">
  /**
   * Plan usage ("runway") for one agent, as a line of Agent settings: the
   * window nearest its limit, and under it how much of each is used and when
   * it resets. Shared by a running conversation's Agent settings and
   * a draft's, which has no session to fetch through, so it shows the last
   * figures the agent reported, saved across conversations and launches.
   */
  import { usageStore } from '../stores/usage.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { formatResetTime } from '../lib/reset-time.js';
  // The same scale as the context meter, so the two read alike.
  import { usageTextClass, usageBarClass } from '../lib/usage-tone.js';
  import { usageUpdatedAt, windowHasReset } from '../../shared/usage.js';
  import PixelMeter from './PixelMeter.svelte';
  import PopupRow from './PopupRow.svelte';

  /** Figures older than this say when they were last updated. */
  const STALE_MS = 10 * 60 * 1000;

  let { providerId, agentName, open, ontoggle }: {
    providerId: string;
    agentName: string;
    open: boolean;
    ontoggle: () => void;
  } = $props();

  let usage = $derived(usageStore.get(providerId));
  let loading = $derived(usageStore.loading[providerId] ?? false);
  let reports = $derived(agentsStore.supports(providerId, 'usage'));
  let updatedAt = $derived(usage ? usageUpdatedAt(usage) : 0);
  let stale = $derived(updatedAt > 0 && Date.now() - updatedAt > STALE_MS);

  /** The window that runs out first, for the folded line. */
  let nearest = $derived(usage?.available
    ? usage.windows.filter((w) => !windowHasReset(w)).sort((a, b) => b.utilization - a.utilization)[0]
    : undefined);

  $effect(() => {
    void agentsStore.load();
    if (providerId) void usageStore.loadCached(providerId);
  });

  function clock(ms: number): string {
    const d = new Date(ms);
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return Date.now() - ms >= 24 * 3600 * 1000
      ? `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`
      : time;
  }
</script>

{#snippet value()}
  {#if nearest}
    {nearest.label} <span class={usageTextClass(nearest.utilization * 100)}>{Math.round(nearest.utilization * 100)}%</span>
  {:else}
    <span class="text-muted-foreground">{reports && usage?.available ? 'reset' : 'not reported'}</span>
  {/if}
{/snippet}

<PopupRow label="Plan usage" {value} {open} {ontoggle} testid="usage">
  <div class="px-3">
    {#if usage?.plan}<div class="text-muted-foreground">{usage.plan} plan</div>{/if}
    {#if !reports}
      <div class="py-1 text-muted-foreground">{agentName} doesn't report plan usage.</div>
    {:else if usage && usage.available && usage.windows.length > 0}
      {#each usage.windows as w (w.id)}
        {@const reset = windowHasReset(w)}
        <div
          class="py-1"
          title={w.resetsAt ? `Resets ${new Date(w.resetsAt * 1000).toLocaleString()}` : undefined}
        >
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-muted-foreground">{w.label}</span>
            {#if reset}
              <span class="text-muted-foreground">reset</span>
            {:else}
              <span class="font-medium {usageTextClass(w.utilization * 100)}">{Math.round(w.utilization * 100)}%</span>
            {/if}
          </div>
          <!-- Pixel blocks of 5%, like the message box's context meter. -->
          <PixelMeter
            percent={reset ? 0 : Math.min(100, w.utilization * 100)}
            cells={20}
            fillClass={usageBarClass(w.utilization * 100)}
            class="h-1.5 mt-1"
            data-testid="usage-bar-{w.id}"
          />
          {#if w.resetsAt && !reset}
            <div class="text-micro text-muted-foreground mt-0.5">resets {formatResetTime(w.resetsAt)}</div>
          {/if}
        </div>
      {/each}
      {#if stale}
        <div class="text-micro text-muted-foreground mt-1" data-testid="usage-updated">Last updated {clock(updatedAt)}</div>
      {/if}
    {:else if usage && !usage.available}
      <div class="py-1 text-muted-foreground">Plan usage isn't reported for this sign-in (API key or third-party provider).</div>
    {:else if loading}
      <div class="py-1 text-muted-foreground">Loading usage…</div>
    {:else}
      <div class="py-1 text-muted-foreground">No usage reported yet. Available once the agent has connected.</div>
    {/if}
  </div>
</PopupRow>
