<script lang="ts">
  /**
   * The activity popup's usage rows: how long the last turn took and, on
   * an API sign-in, what it cost; what the thread has used so far (its
   * tokens) and, with a cost, what it and today have cost (main's figures,
   * the ones the spend limits count). The thread's and today's figures are
   * asked for while `active` (the popup is open) and again when a turn ends.
   * Before the first turn ends there are only the links under them.
   */
  import { untrack } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { usageStore } from '../stores/usage.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { usageReportStore } from '../stores/usageReport.svelte.js';
  import { formatUsd } from '../../shared/limits.js';
  import { formatTokens } from '../lib/context-usage.js';
  import { coveredByPlan } from '../lib/plan-cost.svelte.js';
  import { threadMessages } from '../lib/message-view.js';
  import { lastTurnFigures } from '../lib/turns.js';
  import type { ThreadUsage } from '../../shared/types.js';
  import { Button } from '$lib/components/ui/button/index.js';

  let {
    sessionId,
    active,
    onclose,
  }: {
    sessionId: string;
    /** The popup is open: ask for the thread's and today's figures. */
    active: boolean;
    /** Called before Settings opens at Limits & alerts, or the Usage
     *  dialog opens. */
    onclose?: () => void;
  } = $props();

  let turn = $derived(lastTurnFigures(threadMessages(messageStore.getMessages(sessionId))));
  // On their own, so only a turn's end runs the effects below, not each message.
  let endId = $derived(turn.result?.id);
  let costUsd = $derived(turn.costUsd);

  /** On a plan the cost is left out (coveredByPlan). */
  let onPlan = $derived(coveredByPlan(sessionId));
  // A restored conversation can have a cost before anything asked for plan
  // usage: ask (the store throttles and shares it across conversations).
  $effect(() => {
    if (costUsd !== undefined && onPlan === null) void untrack(() => usageStore.refresh(sessionId).catch(() => {}));
  });
  let lastTurnCost = $derived.by(() => {
    const usd = costUsd;
    return usd === undefined || onPlan !== false ? '' : formatUsd(usd);
  });
  /** Claude Code's figure is list price; other agents pass on what their
   *  provider reported (OpenCode through OpenRouter, for example). */
  let reportsPlanUsage = $derived.by(() => {
    const agentType = store.sessions.find((s) => s.id === sessionId)?.agentType ?? agentsStore.defaultId;
    return agentsStore.get(agentType)?.capabilities.usage !== false;
  });
  /** How long the last turn took, as "18.4s". */
  let took = $derived(turn.durationMs !== undefined ? `${(turn.durationMs / 1000).toFixed(1)}s` : '');
  /** A turn has ended, with something to say about it. */
  let hasLastTurn = $derived(!!lastTurnCost || turn.durationMs !== undefined);
  let lastTurnTitle = $derived.by(() => {
    const usd = costUsd;
    const tookText = took ? `took ${took}` : '';
    const basis = reportsPlanUsage ? 'at list price (an estimate)' : 'as the agent reported it';
    if (lastTurnCost && usd !== undefined) return `Last turn: $${usd.toFixed(4)} ${basis}${tookText ? `, ${tookText}` : ''}`;
    return `Last turn ${tookText}${onPlan ? '. Your plan covers it: see Usage in Agent settings' : ''}`;
  });

  /** A figure in the popup: null while it's being asked for. */
  type Asked<T> = T | 'unknown' | null;
  /** The thread's usage and today's spend, asked for when the popup opens
   *  and again when a turn ends while it is open. Each settles on its own. */
  let thread = $state<Asked<ThreadUsage>>(null);
  let todayUsd = $state<Asked<number>>(null);
  /** Only the latest ask's answers are shown. */
  let asking = 0;
  $effect(() => {
    if (!active || !hasLastTurn) {
      // Answers still on their way are for an open that has ended.
      asking++;
      thread = null;
      todayUsd = null;
      return;
    }
    void endId;
    const withCost = !!lastTurnCost;
    const ask = ++asking;
    const settle = <T,>(set: (value: Asked<T>) => void) => [
      (value: T) => { if (ask === asking) set(value); },
      () => { if (ask === asking) set('unknown'); },
    ] as const;
    untrack(() => {
      void window.groveBench.getThreadUsage(sessionId).then(...settle<ThreadUsage>((v) => { thread = v; }));
      if (withCost) void window.groveBench.getDailySpend().then(...settle<number>((v) => { todayUsd = v; }));
    });
  });
  const pending = (value: Asked<unknown>) => (value === null ? '…' : 'unknown');
  let threadUsd = $derived(typeof thread === 'object' && thread ? formatUsd(thread.spendUsd) : pending(thread));
  let today = $derived(typeof todayUsd === 'number' ? formatUsd(todayUsd) : pending(todayUsd));
  /** Tokens as "in / out", or why there are none to show. */
  let tokens = $derived.by(() => {
    if (typeof thread !== 'object' || !thread) return { in: pending(thread), out: pending(thread) };
    const { input, output } = thread.tokens;
    if (input === 0 && output === 0) return null;
    return { in: formatTokens(input), out: formatTokens(output) };
  });
</script>

{#if hasLastTurn}
  <dl class="space-y-1.5 text-muted-foreground">
    <div class="flex justify-between gap-3" title={lastTurnTitle} data-testid="last-turn">
      <dt>Last turn</dt>
      <dd class="text-foreground">{[took, lastTurnCost].filter(Boolean).join(' · ')}</dd>
    </div>
    {#if lastTurnCost}
      <div class="flex justify-between gap-3"><dt>This thread</dt><dd class="text-foreground">{threadUsd}</dd></div>
      <div class="flex justify-between gap-3"><dt>Today, all threads</dt><dd class="text-foreground">{today}</dd></div>
    {/if}
    {#if tokens}
      <div class="flex justify-between gap-3"><dt>Tokens in, this thread</dt><dd class="text-foreground">{tokens.in}</dd></div>
      <div class="flex justify-between gap-3"><dt>Tokens out, this thread</dt><dd class="text-foreground">{tokens.out}</dd></div>
    {:else}
      <div class="flex justify-between gap-3"><dt>Tokens, this thread</dt><dd>none reported</dd></div>
    {/if}
  </dl>
  {#if lastTurnCost || reportsPlanUsage}
    <p class="mt-2 text-caption text-muted-foreground">
      {#if lastTurnCost}Costs are estimates{reportsPlanUsage ? ", this thread's at list price" : ''}.{/if}
      {#if reportsPlanUsage}Tokens in include the prompt cache.{/if}
    </p>
  {/if}
{/if}
<div class="flex gap-3 {hasLastTurn ? 'mt-2' : ''}">
  <Button variant="link" size="inline" onclick={() => { onclose?.(); usageReportStore.open = true; }} data-testid="all-usage">
    All usage
  </Button>
  <Button variant="link" size="inline" onclick={() => { onclose?.(); settingsStore.openAt('limits'); }}>
    Limits & alerts
  </Button>
</div>
