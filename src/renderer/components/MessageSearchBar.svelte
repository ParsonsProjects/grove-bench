<script lang="ts">
  import { onMount, tick } from 'svelte';
  import HighlightedText from './HighlightedText.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { menuItem, menuPanel } from '$lib/components/ui/menu/index.js';
  import { comboboxAria, optionId } from '$lib/combobox.js';
  import { cn } from '$lib/utils.js';
  import XIcon from '@lucide/svelte/icons/x';
  import type { EventSearchHit } from '../../shared/types.js';

  let {
    sessionId,
    onclose,
    onjump,
  }: {
    sessionId: string;
    onclose: () => void;
    /** `searched`: what the hit was found with. */
    onjump: (hit: EventSearchHit, searched: string) => void;
  } = $props();

  let query = $state('');
  let hits = $state<EventSearchHit[]>([]);
  /** The query `hits` are for. The last one's stay in view while a new one is
   *  searched for, so the list doesn't flicker, but go nowhere. */
  let hitsQuery = $state('');
  let selected = $state(0);
  let loading = $state(false);
  let inputEl: HTMLInputElement;
  let listEl = $state<HTMLElement>();
  const uid = $props.id();
  const listId = `${uid}-results`;

  // Monotonic request token so a slow earlier search can't overwrite a newer one.
  let reqToken = 0;

  // Debounced full-history search in the main process (150ms). The effect's
  // cleanup cancels an in-flight debounce when the query changes or we unmount.
  $effect(() => {
    const q = query.trim();
    if (!q) {
      reqToken++; // a search still in flight is for a query that's gone
      hits = [];
      loading = false;
      return;
    }
    loading = true;
    const token = ++reqToken;
    const search = async () => {
      try {
        const results = await window.groveBench.searchEventHistory(sessionId, q);
        if (token !== reqToken) return; // a newer query superseded this one
        hits = results;
        hitsQuery = q;
        selected = 0;
      } catch (e) {
        if (token === reqToken) hits = []; // the last query's
        throw e;
      } finally {
        if (token === reqToken) loading = false;
      }
    };
    const timer = setTimeout(() => void search(), 150);
    return () => clearTimeout(timer);
  });

  function jumpTo(index: number) {
    const hit = hits[index];
    if (hit && hitsQuery === query.trim()) onjump(hit, hitsQuery);
  }

  /** Move the selection with the keys, and keep it in view. */
  function move(by: 1 | -1) {
    if (!hits.length) return;
    selected = (selected + by + hits.length) % hits.length;
    void tick().then(() => listEl?.children[selected]?.scrollIntoView?.({ block: 'nearest' }));
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      jumpTo(selected);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  }

  const KIND_COLORS: Record<string, string> = {
    user: 'text-primary',
    assistant: 'text-foreground',
    thinking: 'text-purple-400',
    tool: 'text-yellow-400',
    permission: 'text-amber-500',
    result: 'text-muted-foreground',
    system: 'text-muted-foreground',
  };

  onMount(() => {
    inputEl?.focus();
  });
</script>

<div class="relative shrink-0">
  <div class="flex min-h-8 items-center gap-2 px-3 py-1.5 bg-card/50 border-b border-border text-xs">
    <input
      bind:this={inputEl}
      bind:value={query}
      onkeydown={handleKeydown}
      type="text"
      placeholder="Search full history..."
      aria-label="Search full history"
      {...comboboxAria(hits.length > 0, listId, optionId(listId, selected))}
      class="flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground min-w-0"
    />

    {#if query.trim()}
      <span class="text-muted-foreground whitespace-nowrap" role="status">
        {#if loading}
          searching…
        {:else if hits.length > 0}
          {hits.length}{hits.length === 100 ? '+' : ''} match{hits.length === 1 ? '' : 'es'}
        {:else}
          no results<span>, subagents aren't searched</span>
        {/if}
      </span>
    {/if}

    <Button
      variant="quiet"
      size="icon-2xs"
      onclick={onclose}
      title="Close (Esc)"
      aria-label="Close search"
    ><XIcon /></Button>
  </div>

  {#if hits.length > 0}
    <!-- Not Tab stops: the arrow keys in the box choose, Enter goes. -->
    <div bind:this={listEl} id={listId} role="listbox" aria-label="Matches" tabindex="-1" class={cn(menuPanel(), 'absolute left-0 right-0 top-full z-40 max-h-72 overflow-y-auto border-t-0 py-0')}>
      {#each hits as hit, i (hit.eventIndex)}
        <button
          type="button"
          role="option"
          id={optionId(listId, i)}
          aria-selected={i === selected}
          tabindex="-1"
          onclick={() => jumpTo(i)}
          onmouseenter={() => (selected = i)}
          class={cn(menuItem(), 'items-baseline px-3 py-1.5 border-b border-b-border/50 last:border-b-0', i === selected && 'bg-accent text-accent-foreground')}
        >
          <span class="text-micro uppercase font-semibold shrink-0 w-16 {KIND_COLORS[hit.kind] ?? 'text-muted-foreground'}">{hit.kind}</span>
          <span class="text-xs text-muted-foreground truncate"><HighlightedText text={hit.snippet} {query} /></span>
        </button>
      {/each}
    </div>
  {/if}
</div>
