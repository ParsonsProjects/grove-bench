<script lang="ts">
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import ChevronUpIcon from '@lucide/svelte/icons/chevron-up';
  import XIcon from '@lucide/svelte/icons/x';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { Found } from '$lib/diff-find.js';

  /** The row Ctrl+F opens over a diff or a Preview page. The thread's own is
   *  MessageSearchBar, which lists its matches. */
  let {
    query = $bindable(),
    label,
    found,
    none = 'No matches',
    onstep,
    onclose,
  }: {
    query: string;
    /** What it looks in: "Find in this file". */
    label: string;
    /** Null while nothing has been looked for, or it's still looking. */
    found: Found | null;
    /** Said when there are no matches. */
    none?: string;
    onstep: (by: 1 | -1) => void;
    onclose: () => void;
  } = $props();

  let inputEl: HTMLInputElement;

  /** Take the keyboard, with what was typed picked to type over. */
  export function focus() {
    inputEl.focus();
    inputEl.select();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      onstep(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  }
</script>

<div role="search" class="flex min-h-8 shrink-0 items-center gap-2 border-b border-border bg-card/50 px-3 py-1 text-xs">
  <input
    bind:this={inputEl}
    bind:value={query}
    onkeydown={handleKeydown}
    type="text"
    spellcheck="false"
    autocomplete="off"
    placeholder={label}
    aria-label={label}
    class="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
  />
  <span class="whitespace-nowrap tabular-nums text-muted-foreground" role="status">
    {#if found}{found.of > 0 ? `${found.at} of ${found.of}${found.more ? '+' : ''}` : none}{/if}
  </span>
  <div class="flex items-center">
    <Button variant="quiet" size="icon-2xs" onclick={() => onstep(-1)} disabled={!found?.of} title="Previous match (Shift+Enter)" aria-label="Previous match"><ChevronUpIcon /></Button>
    <Button variant="quiet" size="icon-2xs" onclick={() => onstep(1)} disabled={!found?.of} title="Next match (Enter)" aria-label="Next match"><ChevronDownIcon /></Button>
    <Button variant="quiet" size="icon-2xs" onclick={onclose} title="Close (Esc)" aria-label="Close find"><XIcon /></Button>
  </div>
</div>
