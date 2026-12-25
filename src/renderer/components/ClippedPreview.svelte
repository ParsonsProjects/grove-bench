<script lang="ts">
  /**
   * What a permission prompt asks about (a command, an edit, a plan), shown
   * up to half the window high. When that cuts it off, "Show all" says so and
   * opens it in full: a thin scrollbar is easy to miss, and what it hides
   * would be allowed unseen.
   */
  import type { Snippet } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';

  let { what, children }: {
    /** What is shown, for the button ("command", "edit", "plan"). */
    what: string;
    /** The preview; its last element is the box to give this `max-height`. */
    children: Snippet<[maxHeight: string]>;
  } = $props();

  let showAll = $state(false);
  let clipped = $state(false);
  let holder: HTMLDivElement;

  $effect(() => {
    const measure = () => {
      const box = holder.lastElementChild;
      clipped = !!box && box.scrollHeight > box.clientHeight + 1;
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(holder);
    measure();
    return () => observer?.disconnect();
  });
</script>

<div bind:this={holder}>{@render children(showAll ? 'none' : '50vh')}</div>
{#if showAll || clipped}
  <Button variant="subtle" size="2xs" class="mt-1" aria-expanded={showAll} onclick={() => (showAll = !showAll)}>
    {showAll ? `Show less of the ${what}` : `Cut off here. Show all of the ${what}`}
  </Button>
{/if}
