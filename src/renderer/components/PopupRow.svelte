<script lang="ts">
  /**
   * One line of a popup or panel: what it is, how it stands, and an arrow
   * when there is more under it (Agent settings, a new thread's Where it
   * runs, the PR tab). It keeps to a few lines this way, with the detail a
   * click away. The owner keeps `open`, so it can fold one line as another
   * unfolds.
   */
  import type { Snippet } from 'svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { menuItem } from '$lib/components/ui/menu/index.js';

  let { label, value, open = false, ontoggle, title, before, note, children, class: className = '', testid }: {
    label: string;
    /** How it stands, in a word or two, on the right. */
    value: Snippet | string;
    open?: boolean;
    /** Opens or folds it. Without it the line is only read. */
    ontoggle?: () => void;
    title?: string;
    /** Before the label: a dot for its state. */
    before?: Snippet;
    /** After the label: a shortcut, or a "new" chip. */
    note?: Snippet;
    children?: Snippet;
    class?: string;
    testid?: string;
  } = $props();
</script>

{#snippet line()}
  {@render before?.()}
  <span class="shrink-0 text-muted-foreground">{label}</span>
  {@render note?.()}
  <span class="ml-auto min-w-0 truncate text-right text-foreground">{#if typeof value === 'string'}{value}{:else}{@render value()}{/if}</span>
{/snippet}

<div class={className} data-testid={testid}>
  {#if ontoggle}
    <button type="button" class={menuItem({ class: 'border-l-0 px-3 py-1.5' })} aria-expanded={open} onclick={ontoggle} {title}>
      {@render line()}
      <ChevronDown class="size-3 text-muted-foreground transition-transform {open ? 'rotate-180' : ''}" />
    </button>
  {:else}
    <div class="flex min-w-0 items-center gap-2 px-3 py-1.5" {title}>{@render line()}</div>
  {/if}
  {#if open && children}<div class="pb-1.5">{@render children()}</div>{/if}
</div>
