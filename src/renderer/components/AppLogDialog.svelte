<script lang="ts">
  /** The newest part of the app log, to look through and copy from. */
  import type { AppLogPart } from '../../shared/types.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { appLogStore } from '../stores/appLog.svelte.js';
  import { filterAppLog, parseAppLog, type LogEntry } from '../lib/app-log.js';
  import { dayLabel, dayStart } from '../lib/message-dates.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';

  /** Entries drawn at first, and by each Show older. */
  const PAGE = 300;

  const LEVELS: { value: LogEntry['level']; label: string; title: string }[] = [
    { value: 'debug', label: 'All', title: 'Everything in the log' },
    { value: 'info', label: 'Info', title: 'Info, warnings and errors' },
    { value: 'warn', label: 'Warnings', title: 'Warnings and errors' },
    { value: 'error', label: 'Errors', title: 'Errors only' },
  ];
  const LEVEL_COLOR: Record<LogEntry['level'], string> = {
    debug: 'text-muted-foreground',
    info: 'text-foreground/80',
    warn: 'text-amber-400',
    error: 'text-red-400',
  };

  let part = $state.raw<AppLogPart | null>(null);
  let problem = $state<string | null>(null);
  let reading = $state(false);
  let least = $state<LogEntry['level']>('debug');
  let query = $state('');
  let pages = $state(1);
  let copied = $state(false);
  let list = $state<HTMLElement | null>(null);

  const entries = $derived(parseAppLog(part?.text ?? ''));
  const matches = $derived(filterAppLog(entries, least, query));
  const shown = $derived(matches.slice(0, pages * PAGE));
  const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}`;

  /** Back to the newest: what is asked for has changed. */
  function toTop() {
    pages = 1;
    copied = false;
    list?.scrollTo?.({ top: 0 });
  }
  $effect(() => {
    void [least, query, part];
    toTop();
  });

  async function read() {
    reading = true;
    try {
      part = await window.groveBench.readAppLog();
      problem = null;
    } catch (e) {
      problem = errorMessage(e);
    } finally {
      reading = false;
    }
  }
  void read();

  const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  /** The day to write above an entry: where it changes, and at the top when
   *  that isn't today. */
  const today = dayStart(Date.now());
  function dayAbove(i: number): string | null {
    const day = dayStart(shown[i].at);
    return day === (i === 0 ? today : dayStart(shown[i - 1].at)) ? null : dayLabel(day, today);
  }

  async function copy() {
    // In the file's own order, to read or send on.
    const text = [...matches].reverse().map((e) => e.raw).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      problem = null;
    } catch (e) {
      problem = `Couldn't copy it: ${errorMessage(e)}`;
    }
  }
</script>

<Dialog.Root open={true} onOpenChange={(o: boolean) => { if (!o) appLogStore.hide(); }}>
  <Dialog.Content class="sm:max-w-4xl h-[85vh] flex flex-col">
    <Dialog.Header>
      <Dialog.Title>App Log</Dialog.Title>
      <Dialog.Description>
        What Grove Bench did and what went wrong, newest first. It stays on this computer. It can hold file paths, branch names
        and command output, so look it over before you send any of it to someone.
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-wrap items-center gap-2">
      <Segmented.Root bind:value={() => least, (v) => { least = v as LogEntry['level']; }} aria-label="Least serious entries to show">
        {#each LEVELS as level (level.value)}
          <Segmented.Item value={level.value} title={level.title}>{level.label}</Segmented.Item>
        {/each}
      </Segmented.Root>
      <Input class="h-7 min-w-40 flex-1 text-xs" type="search" placeholder="Search the log" aria-label="Search the log" bind:value={query} />
      <Button size="xs" variant="subtle" onclick={read} busy={reading}>Refresh</Button>
    </div>

    {#if problem}<p class="text-xs text-destructive break-words" role="alert">{problem}</p>{/if}

    <!-- svelte-ignore a11y_no_noninteractive_tabindex (so the arrow and Page keys scroll it) -->
    <div bind:this={list} class="min-h-0 flex-1 overflow-auto border border-border bg-card" tabindex="0" role="region" aria-label="Log entries">
      {#if part && matches.length === 0}
        <p class="p-3 text-sm text-muted-foreground">{entries.length === 0 ? 'The log is empty.' : 'Nothing in this part of the log matches.'}</p>
      {/if}
      <ul class="text-caption">
        {#each shown as entry, i (entry.id)}
          {@const day = dayAbove(i)}
          {#if day}<li class="border-b border-border/50 bg-muted/50 px-2 py-0.5 text-muted-foreground">{day}</li>{/if}
          <li data-log-entry class="flex gap-2 border-b border-border/50 px-2 py-0.5">
            <time class="shrink-0 tabular-nums text-muted-foreground" datetime={new Date(entry.at).toISOString()} title={new Date(entry.at).toISOString()}>{timeOf(entry.at)}</time>
            <span class="w-10 shrink-0 uppercase {LEVEL_COLOR[entry.level]}">{entry.level}</span>
            <span class="min-w-0 flex-1 whitespace-pre-wrap break-words select-text {LEVEL_COLOR[entry.level]}">{entry.message}</span>
          </li>
        {/each}
      </ul>
      {#if shown.length < matches.length}
        <Button size="xs" variant="quiet" class="m-2" onclick={() => { pages++; }}>Show older ({(matches.length - shown.length).toLocaleString()})</Button>
      {:else if part?.more}
        <p class="p-2 text-xs text-muted-foreground">Only the newest part of the log is read here. The files in its folder go further back.</p>
      {/if}
    </div>

    <Dialog.Footer class="items-center">
      <span class="mr-auto text-xs text-muted-foreground" aria-live="polite" data-testid="log-count">
        {#if part}{matches.length === entries.length ? count(entries.length) : `${matches.length.toLocaleString()} of ${count(entries.length)}`}{:else if reading}Reading…{/if}
      </span>
      <Button size="sm" variant="subtle" onclick={() => window.groveBench.showAppLog()}>Show in folder</Button>
      <Button size="sm" variant="subtle" disabled={matches.length === 0} onclick={copy}>{copied ? 'Copied' : matches.length === entries.length ? 'Copy all' : `Copy ${count(matches.length)}`}</Button>
      <Button size="sm" variant="subtle" onclick={() => appLogStore.hide()}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
