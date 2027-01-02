<script lang="ts">
  /**
   * What each thread's worktrees take on disk, and deleting the packages and
   * caches in those of closed threads, which stay as they are otherwise.
   */
  import { untrack } from 'svelte';
  import { canFree, diskSpaceStore, type Measured } from '../stores/diskSpace.svelte.js';
  import { store, type SessionEntry } from '../stores/sessions.svelte.js';
  import { formatFileSize } from '../lib/file-attachments.js';
  import { threadLabel } from '../lib/thread-label.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';

  $effect(() => {
    void diskSpaceStore.threads;
    untrack(() => diskSpaceStore.measureNew());
  });

  let picks = $state<Record<string, boolean>>({});

  const threads = $derived(diskSpaceStore.threads);
  const measuring = $derived(diskSpaceStore.measured < threads.length);
  const running = $derived(diskSpaceStore.freeing.size > 0);
  const bytesOf = (m: Measured) => (m && m !== 'unread' ? m.bytes : -1);
  let order: string[] = [];
  /** Where a thread was last drawn; a new one goes last. */
  const placeOf = (s: SessionEntry) => { const at = order.indexOf(s.id); return at < 0 ? order.length : at; };
  /** Largest first, once all are measured: rows that move while they are
   *  read are hard to tick. While some are deleted they stay as they were. */
  const rows = $derived.by(() => {
    const sorted = running && order.length > 0 ? [...threads].sort((a, b) => placeOf(a) - placeOf(b))
      : measuring ? threads
        : [...threads].sort((a, b) => bytesOf(diskSpaceStore.usage[b.id]) - bytesOf(diskSpaceStore.usage[a.id]));
    order = sorted.map((s) => s.id);
    return sorted;
  });

  const canPick = (s: SessionEntry) => !diskSpaceStore.openIn(s) && canFree(diskSpaceStore.usage[s.id]) > 0;
  const pickable = $derived(threads.filter(canPick));
  const picked = $derived(pickable.filter((s) => picks[s.id]));
  const pickedBytes = $derived(picked.reduce((sum, s) => sum + canFree(diskSpaceStore.usage[s.id]), 0));
  const allPicked = $derived(pickable.length > 0 && picked.length === pickable.length);

  /** "node_modules (3), .next": each name once. */
  function namesOf(m: Measured): string {
    if (!m || m === 'unread') return '';
    const counts: Record<string, number> = {};
    for (const { path } of m.refilled) {
      const name = path.split('/').at(-1) ?? path;
      counts[name] = (counts[name] ?? 0) + 1;
    }
    return Object.entries(counts).map(([name, n]) => (n > 1 ? `${name} (${n})` : name)).join(', ');
  }

  function pickAll() {
    picks = allPicked ? {} : Object.fromEntries(pickable.map((s) => [s.id, true]));
  }

  function free() {
    const ids = picked.map((s) => s.id);
    picks = {};
    void diskSpaceStore.free(ids);
  }
</script>

<Dialog.Root open={true} onOpenChange={(o: boolean) => { if (!o) diskSpaceStore.hide(); }}>
  <Dialog.Content class="sm:max-w-xl max-h-[85vh] flex flex-col">
    <Dialog.Header>
      <Dialog.Title>Disk Space</Dialog.Title>
      <Dialog.Description>
        Delete the packages and caches, such as node_modules, of closed threads. The thread, its branch and its changes stay,
        but its packages need installing again if you reopen it.
      </Dialog.Description>
    </Dialog.Header>

    {#if threads.length === 0}
      <p class="text-sm text-muted-foreground py-2">No thread has a worktree of its own.</p>
    {:else}
      <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span aria-live="polite" data-testid="disk-total">
          {#if measuring}
            Measuring: {diskSpaceStore.measured} of {threads.length}
          {:else}
            {threads.length} {threads.length === 1 ? 'thread takes' : 'threads take'} {formatFileSize(diskSpaceStore.total)}
          {/if}
          {#if diskSpaceStore.freed > 0}<span class="text-green-400">· {formatFileSize(diskSpaceStore.freed)} freed</span>{/if}
        </span>
        <Button variant="quiet" size="inline" class="hover:underline" disabled={running || pickable.length === 0} onclick={pickAll}>
          {allPicked ? 'Select none' : `Select all closed (${pickable.length})`}
        </Button>
      </div>
      <ul class="flex min-h-0 flex-1 flex-col gap-1 overflow-auto" aria-label="Threads">
        {#each rows as thread (thread.id)}
          {@const usage = diskSpaceStore.usage[thread.id]}
          {@const freeable = canFree(usage)}
          {@const openIn = diskSpaceStore.openIn(thread)}
          {@const problem = diskSpaceStore.problems[thread.id]}
          <li data-disk-row={thread.id}>
            <label class="flex items-center gap-2 px-2 py-1.5 bg-card border border-border {canPick(thread) && !running ? 'cursor-pointer' : ''}">
              <Checkbox
                checked={!!picks[thread.id] && canPick(thread)}
                disabled={running || !canPick(thread)}
                onCheckedChange={(v) => { picks[thread.id] = v === true; }}
              />
              <span class="min-w-0 flex-1">
                <span class="block text-sm text-foreground truncate" title={thread.branch}>{threadLabel(thread)}</span>
                <span class="block text-xs text-muted-foreground truncate">
                  {store.repoDisplayName(thread.repoPath)} ·
                  {#if diskSpaceStore.freeing.has(thread.id)}
                    deleting…
                  {:else if usage === undefined}
                    measuring…
                  {:else if usage === 'unread'}
                    couldn't be measured
                  {:else if freeable === 0}
                    {usage.partial ? "couldn't look for packages" : 'no packages or caches'}
                  {:else}
                    {#if openIn}
                      <span class="text-foreground/80" title="Close {threadLabel(openIn)} to delete these">{openIn.id === thread.id ? 'still open' : 'another thread is open in it'}</span> ·
                    {/if}
                    <span title={usage.refilled.map((f) => f.path).join('\n')}>{formatFileSize(freeable)} in {namesOf(usage)}</span>
                  {/if}
                </span>
                {#if problem}<span class="block text-xs text-destructive break-words">{problem}</span>{/if}
              </span>
              {#if diskSpaceStore.freeing.has(thread.id)}
                <Pulse size="sm" motion="spin" />
              {:else if usage && usage !== 'unread'}
                <span class="shrink-0 text-xs tabular-nums text-foreground">{formatFileSize(usage.bytes)}</span>
              {/if}
            </label>
          </li>
        {/each}
      </ul>
    {/if}

    <Dialog.Footer>
      <Button size="sm" variant="subtle" onclick={() => diskSpaceStore.hide()}>Close</Button>
      <Button size="sm" variant="outline-destructive" disabled={running || picked.length === 0} onclick={free}>
        {#if running}
          Deleting…
        {:else if picked.length === 0}
          Delete packages and caches
        {:else}
          Delete {formatFileSize(pickedBytes)} from {picked.length} {picked.length === 1 ? 'thread' : 'threads'}
        {/if}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
