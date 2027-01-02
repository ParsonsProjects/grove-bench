<script lang="ts" module>
  import Fuse, { type IFuseOptions } from 'fuse.js';
  import { toEntries, type FileEntry } from '$lib/file-picker.js';

  // Module-level so the listing and the Fuse index survive the popup closing
  // (it is unmounted on every '@'). Shown at once on the next '@' while a
  // fresh listing loads, so new files appear without waiting on a timer.
  // Tens of megabytes in a big project: only the threads that used it last
  // keep theirs, and none once '@' hasn't been used for a while.
  const fileCache = new Map<string, { paths: string[]; files: FileEntry[]; fuse: Fuse<FileEntry> }>();
  const CACHED_THREADS = 3;
  const CACHE_MS = 10 * 60_000;
  let emptyCacheTimer: ReturnType<typeof setTimeout> | undefined;

  function keepCached(id: string, listing: { paths: string[]; files: FileEntry[]; fuse: Fuse<FileEntry> }): void {
    fileCache.delete(id);
    fileCache.set(id, listing);
    for (const oldest of fileCache.keys()) {
      if (fileCache.size <= CACHED_THREADS) break;
      fileCache.delete(oldest);
    }
  }

  const fuseOpts: IFuseOptions<FileEntry> = {
    keys: [
      { name: 'filename', weight: 2 },
      { name: 'path', weight: 1 },
    ],
    threshold: 0.4,
    ignoreLocation: true,
  };

  function sameList(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((p, i) => p === b[i]);
  }
</script>

<script lang="ts">
  import { searchFiles, initialItems, moveSelection, PICKER_KEYS, type PickerResults } from '$lib/file-picker.js';
  import { ListSelection } from '$lib/list-selection.svelte.js';
  import { threadChoices } from '$lib/prompt-references.js';
  import ThreadChoiceRow from './ThreadChoiceRow.svelte';
  import { untrack } from 'svelte';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItem, menuItemActive, menuPanel } from '$lib/components/ui/menu/index.js';
  import { cn } from '$lib/utils.js';
  import { optionId } from '$lib/combobox.js';
  import FileIcon from '@lucide/svelte/icons/file';
  import FolderIcon from '@lucide/svelte/icons/folder';

  let {
    sessionId,
    query,
    listId,
    activeId = $bindable(),
    onselect,
    threadsFrom = null,
    onthread,
    onclose,
  }: {
    sessionId: string;
    query: string;
    /** The list's id, for the message box's aria-controls. */
    listId: string;
    /** The id of the row the keys are on, when there is one. */
    activeId?: string;
    onselect: (path: string) => void;
    /** Offer the other threads too, this project's first. Null: only files. */
    threadsFrom?: string | null;
    onthread?: (id: string) => void;
    onclose: () => void;
  } = $props();

  // Raw: the list is replaced wholesale, never mutated, and Fuse reads every
  // entry per search — a deep proxy would add a trap per property access.
  let files = $state.raw<FileEntry[]>([]);
  let fuse = $state.raw<Fuse<FileEntry> | null>(null);
  let loading = $state(true);
  let listEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    const id = sessionId;
    const cached = fileCache.get(id);
    clearTimeout(emptyCacheTimer);
    if (cached) {
      keepCached(id, cached);
      files = cached.files;
      fuse = cached.fuse;
      loading = false;
    } else {
      loading = true;
    }
    // Changed files lead the list for a bare '@'. Untracked: refresh reads
    // store state this effect must not depend on.
    untrack(() => void gitStatusStore.refresh(id));
    let stale = false;
    window.groveBench.listFiles(id).then((paths) => {
      const current = fileCache.get(id);
      if (current && sameList(current.paths, paths)) {
        if (!stale) loading = false;
        return;
      }
      const entries = toEntries(paths);
      const index = new Fuse(entries, fuseOpts);
      keepCached(id, { paths, files: entries, fuse: index });
      if (stale) return;
      files = entries;
      fuse = index;
      loading = false;
    }).catch(() => {
      if (!stale) loading = false;
    });
    return () => {
      stale = true;
      clearTimeout(emptyCacheTimer);
      emptyCacheTimer = setTimeout(() => fileCache.clear(), CACHE_MS);
    };
  });

  let changedPaths = $derived(
    gitStatusStore.getChanged(sessionId).filter((f) => !f.gone).map((f) => f.filePath),
  );

  let results = $derived.by((): PickerResults => {
    if (!query) return initialItems(files, changedPaths);
    return searchFiles(files, query, fuse);
  });

  /** Few enough beside files that those stay in view under them. */
  let threadLimit = $derived(results.items.length > 0 ? 3 : 20);
  // In the order they had when this was typed: another thread at work would
  // otherwise move the rows while you choose.
  let threads = $derived.by(() => {
    if (threadsFrom === null || loading) return [];
    const opts = { repoPath: threadsFrom, exclude: sessionId, limit: threadLimit };
    const q = query;
    return untrack(() => threadChoices(q, opts));
  });
  let count = $derived(threads.length + results.items.length);

  // A list starts at its first file, or first thread when no file matches:
  // threads are listed over the files, but @ is mostly for files.
  const selection = new ListSelection(
    () => (loading ? [] : [...threads.map((t) => `thread ${t.id}`), ...results.items.map((i) => i.entry.path)]),
    () => query,
    () => (results.items.length > 0 ? threads.length : 0),
  );
  const selectedIndex = $derived(selection.index);

  $effect(() => {
    const i = selectedIndex;
    const row = listEl?.querySelector<HTMLElement>(`[data-index="${i}"]`);
    // Not implemented in jsdom.
    row?.scrollIntoView?.({ block: 'nearest' });
  });

  $effect(() => {
    activeId = selectedIndex >= 0 ? optionId(listId, selectedIndex) : undefined;
  });

  function pick(index: number) {
    if (index < threads.length) onthread?.(threads[index].id);
    else onselect(results.items[index - threads.length].entry.path);
  }

  export function handleKeydown(e: KeyboardEvent): boolean {
    // With Shift the keys are the box's own: a new line, back a control,
    // selecting text.
    if (e.shiftKey && e.key !== 'Escape') return false;
    // Nothing to pick yet: Enter would send the half-typed name.
    if (loading && PICKER_KEYS.has(e.key)) {
      e.preventDefault();
      return true;
    }
    const next = moveSelection(e.key, selectedIndex, count);
    if (next !== null) {
      e.preventDefault();
      selection.select(next);
      return true;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && count > 0) {
      e.preventDefault();
      if (selection.settle()) pick(selectedIndex);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
      return true;
    }
    // With nothing to pick, Enter sends and Tab moves on as usual.
    return false;
  }

  function dirOf(entry: FileEntry): string {
    return entry.isDir ? '' : entry.path.slice(0, entry.path.length - entry.filename.length);
  }
</script>

<!-- mousedown is cancelled so the scrollbar and headings keep the cursor in the box. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class={cn(menuPanel(), 'absolute bottom-full left-0 right-0 mb-1 z-50 py-0')} onmousedown={(e) => e.preventDefault()}>
  <div
    bind:this={listEl}
    id={listId}
    role="listbox"
    aria-label={threads.length > 0 ? 'Threads and files' : 'Files'}
    class="max-h-60 overflow-y-auto"
  >
    {#if loading}
      <div class="px-3 py-2 text-xs text-muted-foreground">Loading files...</div>
    {:else if count === 0}
      <div class="px-3 py-2 text-xs text-muted-foreground">{query ? 'No matches' : 'No files'}</div>
    {:else}
      {#each threads as thread, i (thread.id)}
        {#if i === 0}<SectionLabel role="presentation" class="px-3 pt-1.5 pb-0.5">Threads</SectionLabel>{/if}
        <div
          role="option"
          tabindex="-1"
          id={optionId(listId, i)}
          data-index={i}
          aria-selected={i === selectedIndex}
          title="Attach {thread.label}"
          class={cn(menuItem(), 'gap-1.5 min-w-0 px-3 cursor-pointer', i === selectedIndex && menuItemActive)}
          onmousemove={() => { if (selectedIndex !== i) selection.select(i); }}
          onmousedown={(e) => { if (e.button === 0) pick(i); }}
        >
          <ThreadChoiceRow {thread} />
        </div>
      {/each}
      {#each results.items as item, at (item.entry.path)}
        {@const i = threads.length + at}
        {#if !item.group && at === 0 && threads.length > 0}
          <SectionLabel role="presentation" class="px-3 pt-1.5 pb-0.5">Files</SectionLabel>
        {/if}
        {#if item.group && item.group !== results.items[at - 1]?.group}
          <SectionLabel role="presentation" class="px-3 pt-1.5 pb-0.5">
            {item.group === 'Changed' ? 'Changed files' : 'Project'}
          </SectionLabel>
        {/if}
        <div
          role="option"
          tabindex="-1"
          id={optionId(listId, i)}
          data-index={i}
          aria-selected={i === selectedIndex}
          title={item.entry.path}
          class={cn(menuItem(), 'gap-1.5 min-w-0 px-3 cursor-pointer', i === selectedIndex && menuItemActive)}
          onmousemove={() => { if (selectedIndex !== i) selection.select(i); }}
          onmousedown={(e) => { if (e.button === 0) pick(i); }}
        >
          {#if item.entry.isDir}<FolderIcon class="size-3 text-muted-foreground" aria-hidden="true" />{:else}<FileIcon class="size-3 text-muted-foreground" aria-hidden="true" />{/if}
          <span class="shrink-0 text-foreground">{item.entry.filename}{item.entry.isDir ? '/' : ''}</span>
          <span class="min-w-0 truncate text-muted-foreground">{dirOf(item.entry)}</span>
        </div>
      {/each}
    {/if}
  </div>
  {#if !loading && results.more > 0}
    <div class="px-3 py-1 border-t border-border text-micro text-muted-foreground">
      +{results.more}{results.moreIsLowerBound ? '+' : ''} more, keep typing to narrow
    </div>
  {/if}
</div>
