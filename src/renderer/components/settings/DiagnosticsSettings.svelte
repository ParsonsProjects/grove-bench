<script lang="ts">
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { PERFORMANCE_TRACE_SECONDS, type LogLevel } from '../../../shared/types.js';
  import { appLogStore } from '../../stores/appLog.svelte.js';
  import { perfTraceStore } from '../../stores/perfTrace.svelte.js';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import SettingRow from './SettingRow.svelte';
  import SettingsGroup from './SettingsGroup.svelte';

  // A countdown while the trace records.
  let now = $state(Date.now());
  $effect(() => {
    if (perfTraceStore.state !== 'recording') return;
    now = Date.now();
    const timer = setInterval(() => { now = Date.now(); }, 250);
    return () => clearInterval(timer);
  });
  const secondsLeft = $derived(Math.max(1, PERFORMANCE_TRACE_SECONDS - Math.floor((now - perfTraceStore.startedAt) / 1000)));

  const sizeMb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
</script>

<SettingsGroup title="App log">
  <SettingRow
    setting="app-log"
    label="Read the app log"
    description="What Grove Bench did and what went wrong. It stays on this computer."
  >
    <div>
      <Button size="sm" variant="subtle" onclick={() => { settingsStore.panelOpen = false; appLogStore.show(); }}>Show app log</Button>
    </div>
  </SettingRow>
  <!-- This section shows before the settings have loaded, so that the log can
       say why they didn't. Setting this then would save the defaults over
       all of the user's own. -->
  {#if settingsStore.loaded}
    <SettingRow
      setting="log-level"
      label="What the app log keeps"
      description="Everything helps most when you report a problem."
    >
      <Segmented.Root
        bind:value={() => settingsStore.draft.logLevel, (v) => { settingsStore.draft.logLevel = v as LogLevel; }}
        class="self-start"
        aria-label="What the app log keeps"
      >
        <Segmented.Item value="debug">Everything</Segmented.Item>
        <Segmented.Item value="info">No debug lines</Segmented.Item>
        <Segmented.Item value="warn">Warnings and errors</Segmented.Item>
      </Segmented.Root>
    </SettingRow>
  {/if}
</SettingsGroup>

<SettingsGroup title="Slowness">
  <SettingRow
    setting="performance-log"
    label="Performance log"
    description="Freezes, and how long threads took to start. It stays on this computer; send it along when reporting something slow."
  >
    <div>
      <Button size="sm" variant="subtle" onclick={() => window.groveBench.showPerformanceFile('log')}>Show performance log</Button>
    </div>
  </SettingRow>

  <SettingRow
    setting="performance-trace"
    label="Record a performance trace"
    description="Start it, then do the slow thing. The file stays on this computer, and opens at ui.perfetto.dev. It holds timings, file paths and page addresses, not thread text."
  >
    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="subtle" onclick={() => perfTraceStore.record()} busy={perfTraceStore.state === 'recording'}>
        {perfTraceStore.state === 'recording' ? `Recording... ${secondsLeft} s` : `Record ${PERFORMANCE_TRACE_SECONDS} seconds`}
      </Button>
      <span class="text-xs text-muted-foreground" aria-live="polite">
        {#if perfTraceStore.state === 'saved' && perfTraceStore.result}
          Saved {perfTraceStore.result.name} ({sizeMb(perfTraceStore.result.sizeBytes)} MB).
        {:else if perfTraceStore.state === 'error'}
          <span class="text-destructive">Couldn't record a trace: {perfTraceStore.error}</span>
        {/if}
      </span>
      {#if perfTraceStore.state === 'saved'}
        <Button size="sm" variant="quiet" onclick={() => window.groveBench.showPerformanceFile('trace')}>Show in folder</Button>
      {/if}
    </div>
  </SettingRow>
</SettingsGroup>
