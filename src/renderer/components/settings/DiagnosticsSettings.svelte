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
    description="What Grove Bench did and what went wrong, such as why a background job failed. It stays on this computer."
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
      description="From now on. Everything helps most when you report a problem; the log never takes more than about 50 MB."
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
    description="Freezes, how long each new thread, resume and wake took step by step, and a summary every 10 minutes are written to performance.log in the logs folder. It stays on this computer; send it along when reporting something slow."
  >
    <div>
      <Button size="sm" variant="subtle" onclick={() => window.groveBench.showPerformanceFile('log')}>Show performance log</Button>
    </div>
  </SettingRow>

  <SettingRow
    setting="performance-trace"
    label="Record a performance trace"
    description="Records what every part of the app does for {PERFORMANCE_TRACE_SECONDS} seconds and saves it as a file. Start it, then do the slow thing, such as starting a new thread. Open the file at ui.perfetto.dev. It stays on this computer; it holds timings, file paths and page addresses, not thread text. The newest 5 are kept."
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
