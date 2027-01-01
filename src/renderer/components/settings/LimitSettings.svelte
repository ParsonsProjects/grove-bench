<script lang="ts">
  /** Plan usage alerts, and the limits that pause a thread before its next
   *  tool call (shared/limits.ts, main's session-limits.ts). */
  import { onMount } from 'svelte';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { formatUsd } from '../../../shared/limits.js';
  import NumberSetting from './NumberSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';

  let todayUsd = $state<number | null>(null);

  onMount(() => {
    window.groveBench.getDailySpend().then((usd) => { todayUsd = usd; }, () => { /* shown without it */ });
  });
</script>

<SettingsGroup
  title="Plan usage alert"
  description="Only for Claude Code signed in with a plan."
>
  <NumberSetting
    setting="plan-usage-alert"
    label="Alert when a usage window reaches"
    unit="%"
    min={0}
    max={100}
    value={settingsStore.draft.planUsageAlertPercent}
    onchange={(v) => { settingsStore.draft.planUsageAlertPercent = v; }}
    description="Once for each 5-hour or weekly window. 0 turns this off."
  />
</SettingsGroup>

<SettingsGroup
  title="Limits"
  description="At a limit, the thread pauses before its next tool call and asks whether to go on. 0 turns a limit off."
>
  <NumberSetting
    setting="thread-spend-limit"
    label="Pause a thread once it has spent"
    unit="USD"
    cents
    value={settingsStore.draft.threadSpendLimitUsd}
    onchange={(v) => { settingsStore.draft.threadSpendLimitUsd = v; }}
  />
  <NumberSetting
    setting="daily-spend-limit"
    label="Pause every thread once today's spend reaches"
    unit="USD"
    cents
    value={settingsStore.draft.dailySpendLimitUsd}
    onchange={(v) => { settingsStore.draft.dailySpendLimitUsd = v; }}
    description={todayUsd !== null ? `Today so far: about ${formatUsd(todayUsd)}.` : undefined}
  />
  <p class="text-xs text-muted-foreground leading-relaxed -mt-2">
    Spend is the agent's own estimate, counted when each turn ends, so a running turn can go over.
    On a Claude plan it is the list price, not what you are billed.
    Agents that don't report a cost are never paused for spend.
  </p>
  <NumberSetting
    setting="turn-tool-call-limit"
    label="Pause a turn after"
    unit="tool calls"
    value={settingsStore.draft.turnToolCallLimit}
    onchange={(v) => { settingsStore.draft.turnToolCallLimit = v; }}
    description="Subagents' tool calls count too."
  />
  <NumberSetting
    setting="turn-minutes-limit"
    label="Pause a turn after"
    unit="minutes"
    value={settingsStore.draft.turnMinutesLimit}
    onchange={(v) => { settingsStore.draft.turnMinutesLimit = v; }}
    description="Time spent waiting on you doesn't count."
  />
  <p class="text-xs text-muted-foreground leading-relaxed -mt-2">
    Agents other than Claude Code can only be paused at calls they ask you about, so one set to act without asking runs on.
  </p>
</SettingsGroup>
