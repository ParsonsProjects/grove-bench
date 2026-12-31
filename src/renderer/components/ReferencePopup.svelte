<script lang="ts">
  /**
   * The list over a message box while # and a pull request are typed, or @
   * and a thread in a new thread's box, which has no files to pick yet. The
   * keyboard stays in the box (comboboxAria). With nothing to offer it shows
   * nothing: a # is often only a heading or an issue's number.
   */
  import { untrack } from 'svelte';
  import { moveSelection } from '$lib/file-picker.js';
  import { ListSelection } from '$lib/list-selection.svelte.js';
  import { knownOpenPrs, openPrs, type OpenPrs } from '$lib/open-prs.js';
  import { prChoices, threadChoices } from '$lib/prompt-references.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItem, menuItemActive, menuPanel } from '$lib/components/ui/menu/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { cn } from '$lib/utils.js';
  import { optionId } from '$lib/combobox.js';
  import GitPullRequestIcon from '@lucide/svelte/icons/git-pull-request';
  import ThreadChoiceRow from './ThreadChoiceRow.svelte';

  let { kind, repoPath, query, listId, listed = $bindable(false), activeId = $bindable(), onthread, onpr, onclose, class: className = '' }: {
    kind: 'pr' | 'thread';
    repoPath: string;
    query: string;
    /** The list's id, for the message box's aria-controls. */
    listId: string;
    /** Whether there is a list to point a screen reader at. */
    listed?: boolean;
    activeId?: string;
    onthread?: (id: string) => void;
    onpr?: (number: number) => void;
    onclose: () => void;
    class?: string;
  } = $props();

  const LIMIT = 20;

  let read = $state.raw<OpenPrs | null>(null);
  $effect(() => {
    if (kind !== 'pr') return;
    read = knownOpenPrs(repoPath);
    let stale = false;
    void openPrs(repoPath).then((prs) => { if (!stale) read = prs; });
    return () => { stale = true; };
  });

  /** A project that isn't on GitHub has none to offer, which isn't worth
   *  saying at every #. */
  const error = $derived(read?.error && !/no git remotes|known GitHub host/i.test(read.error) ? read.error : null);

  type Row =
    | { key: string; kind: 'thread'; thread: ReturnType<typeof threadChoices>[number] }
    | { key: string } & ReturnType<typeof prChoices>[number];
  const rows = $derived.by((): Row[] => {
    if (kind === 'thread') {
      // In the order they had when this was typed: another thread at work
      // would otherwise move the rows while you choose.
      const [q, repo] = [query, repoPath];
      return untrack(() => threadChoices(q, { repoPath: repo, limit: LIMIT })).map((thread) => ({ key: thread.id, kind: 'thread', thread }));
    }
    if (!read || read.error) return [];
    return prChoices(read.prs, query, LIMIT).map((c) => ({ key: String(c.kind === 'pr' ? c.pr.number : c.number), ...c }));
  });

  const shown = $derived(rows.length > 0 || !!error || (kind === 'pr' && !read));

  const selection = new ListSelection(() => rows.map((r) => r.key), () => `${kind} ${query}`);
  const selected = $derived(selection.index);
  /** An arrow key moved to the row. */
  let moved = false;
  $effect(() => {
    void kind;
    void query;
    moved = false;
  });

  $effect(() => {
    listed = rows.length > 0;
    activeId = selected >= 0 ? optionId(listId, selected) : undefined;
  });

  let listEl = $state<HTMLDivElement>();
  $effect(() => {
    // scrollIntoView isn't implemented in jsdom.
    listEl?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });

  function pick(row: Row) {
    if (row.kind === 'thread') onthread?.(row.thread.id);
    else onpr?.(row.kind === 'pr' ? row.pr.number : row.number);
  }

  export function handleKeydown(e: KeyboardEvent): boolean {
    if (e.shiftKey && e.key !== 'Escape') return false;
    if (e.key === 'Escape' && shown) {
      e.preventDefault();
      onclose();
      return true;
    }
    const next = moveSelection(e.key, selected, rows.length);
    if (next !== null) {
      e.preventDefault();
      selection.select(next);
      moved = true;
      return true;
    }
    if (rows.length === 0 || (e.key !== 'Enter' && e.key !== 'Tab')) return false;
    if (!selection.settle()) {
      e.preventDefault();
      return true;
    }
    const row = rows[selected];
    // "Fixes #12" is mostly an issue: Enter sends that, unless its row was
    // moved to.
    if (row.kind === 'number' && e.key === 'Enter' && !moved) return false;
    e.preventDefault();
    pick(row);
    return true;
  }
</script>

{#if shown}
  <!-- mousedown is cancelled so the scrollbar and heading keep the cursor in the box. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class={cn(menuPanel(), 'absolute bottom-full left-0 right-0 mb-1 z-50 py-0', className)} onmousedown={(e) => e.preventDefault()}>
    {#if rows.length > 0}
      <div bind:this={listEl} id={listId} role="listbox" aria-label={kind === 'pr' ? 'Pull requests' : 'Threads'} class="max-h-60 overflow-y-auto">
        <SectionLabel role="presentation" class="px-3 pt-1.5 pb-0.5">{kind === 'pr' ? 'Attach a pull request' : 'Attach a thread'}</SectionLabel>
        {#each rows as row, i (row.key)}
          <div
            role="option"
            tabindex="-1"
            id={optionId(listId, i)}
            data-index={i}
            aria-selected={i === selected}
            title={row.kind === 'thread' ? row.thread.label : row.kind === 'pr' ? `#${row.pr.number} ${row.pr.title}` : undefined}
            class={cn(menuItem(), 'gap-1.5 min-w-0 px-3 cursor-pointer', i === selected && menuItemActive)}
            onmousemove={() => { if (selected !== i) { selection.select(i); moved = false; } }}
            onmousedown={(e) => { if (e.button === 0) pick(row); }}
          >
            {#if row.kind === 'thread'}
              <ThreadChoiceRow thread={row.thread} />
            {:else}
              <GitPullRequestIcon class="size-3 text-muted-foreground" aria-hidden="true" />
              {#if row.kind === 'pr'}
                <span class="shrink-0 text-muted-foreground tabular-nums">#{row.pr.number}</span>
                <span dir="auto" class="min-w-0 truncate text-foreground">{row.pr.title}</span>
                {#if row.pr.isDraft}<Badge tone="muted">Draft</Badge>{/if}
                <span class="ms-auto shrink-0 text-muted-foreground">{row.pr.author}</span>
              {:else}
                <span class="text-foreground">Pull request #{row.number}</span>
                <span class="min-w-0 truncate text-muted-foreground">not an open one, so it's looked up</span>
                <Kbd variant="key" class="ms-auto">Tab</Kbd>
              {/if}
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <p class="px-3 py-2 text-xs text-muted-foreground" role="status">
        {error ? `Couldn't list pull requests: ${error}` : 'Loading pull requests…'}
      </p>
    {/if}
  </div>
{/if}
