<script lang="ts">
  /** A thread paused at one of the user's limits (Settings > Limits): why,
   *  and whether to go on for another round of it or stop the turn. */
  import { messageStore } from '../stores/messages.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { limitGrantText, limitReachedText, limitSetting, localDay, type LimitKind } from '../../shared/limits.js';
  import { PERMISSION_TIMEOUT_MINUTES } from '../../shared/types.js';

  let {
    sessionId,
    requestId,
    limit,
    used,
    reachedAt,
    resolved,
    decision,
    timedOut = false,
    askedAt,
    granted,
  }: {
    sessionId: string;
    requestId: string;
    limit: LimitKind;
    used: number;
    reachedAt: number;
    resolved: boolean;
    decision?: 'continue' | 'stop';
    timedOut?: boolean;
    askedAt?: number;
    granted?: number;
  } = $props();

  let busy = $state(false);

  const spend = $derived(limit === 'dailySpend' || limit === 'threadSpend');

  let today = $state(localDay());
  $effect(() => {
    if (resolved || limit !== 'dailySpend') return;
    const timer = setInterval(() => { today = localDay(); }, 30_000);
    return () => clearInterval(timer);
  });

  // Continue gives another round of the setting as it is now. With the limit
  // off, or today's spend started again at midnight, the thread just goes on.
  const setting = $derived(limitSetting(settingsStore.current, limit));
  const newDay = $derived(limit === 'dailySpend' && askedAt !== undefined && localDay(askedAt) !== today);
  const grant = $derived(setting > 0 && !newDay ? ` for ${limitGrantText(limit, setting)}` : '');

  const resolvedLabel = $derived(
    decision === 'continue' ? `continued${granted !== undefined ? ` for ${limitGrantText(limit, granted)}` : ''}`
      : timedOut ? `stopped: no answer within ${PERMISSION_TIMEOUT_MINUTES} minutes`
        : 'stopped',
  );

  async function respond(choice: 'continue' | 'stop') {
    if (busy || resolved) return;
    busy = true;
    try {
      await messageStore.respondToLimit(sessionId, requestId, choice);
    } finally {
      busy = false;
    }
  }
</script>

<div
  class="py-1 my-1 border-l-4 {resolved ? 'border-border' : 'border-status-attention'} pl-3"
  role="group"
  aria-label="Limit reached"
  data-request={requestId}
  data-waiting={resolved ? undefined : sessionId}
  data-testid="limit-block"
>
  <div class="flex items-center gap-2 text-xs">
    <span class="{resolved ? 'text-muted-foreground' : 'text-status-attention'} font-bold">limit reached</span>
  </div>
  <p class="text-sm text-foreground mt-1">{limitReachedText(limit, used, reachedAt)}</p>
  {#if spend && !resolved}
    <p class="text-xs text-muted-foreground mt-0.5">Spend is the agent's own estimate, counted when each turn ends.</p>
  {/if}

  {#if resolved}
    <div class="text-xs mt-2 text-muted-foreground">{resolvedLabel}</div>
  {:else}
    <div class="flex flex-wrap items-center gap-2 mt-2">
      <Button variant="outline-success" size="sm" onclick={() => respond('continue')} {busy}>
        Continue{grant}
      </Button>
      <Button variant="quiet" size="sm" onclick={() => respond('stop')} {busy} data-waiting-focus>Stop the turn</Button>
      <Button variant="link" size="inline" class="text-xs" onclick={() => settingsStore.openAt('limits')}>Change limits</Button>
    </div>
  {/if}
</div>
