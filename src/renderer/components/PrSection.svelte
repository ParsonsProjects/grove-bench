<script lang="ts">
  /**
   * One part of the PR tab: its heading, how it stands on the right, and
   * what is under it. Always open: the tab scrolls, so nothing has to be
   * folded away to make room.
   */
  import type { Snippet } from 'svelte';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';

  let { label, value, note, children, testid }: {
    label: string;
    /** How it stands, in a word or two. */
    value?: Snippet | string;
    /** After the label: a "new" chip. */
    note?: Snippet;
    children?: Snippet;
    testid?: string;
  } = $props();
</script>

<section class="flex flex-col gap-2 border-t border-border px-4 py-3" aria-label={label} data-testid={testid}>
  <div class="flex min-w-0 items-center gap-2">
    <SectionLabel as="h3">{label}</SectionLabel>
    {@render note?.()}
    {#if value}
      <span class="ml-auto flex min-w-0 items-center gap-2 truncate text-foreground">{#if typeof value === 'string'}{value}{:else}{@render value()}{/if}</span>
    {/if}
  </div>
  {@render children?.()}
</section>
