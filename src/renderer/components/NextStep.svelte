<script lang="ts">
  /**
   * The PR tab's next step: what it is, a line on it, and its button.
   * Plain while all is well; boxed and coloured when something went wrong
   * or a step can't be taken back (Notice).
   */
  import type { Snippet } from 'svelte';
  import { Notice } from '$lib/components/ui/notice/index.js';

  let { title, tone = 'plain', actions, children }: {
    title: string;
    tone?: 'plain' | 'warning' | 'danger';
    actions?: Snippet;
    children?: Snippet;
  } = $props();
</script>

{#if tone === 'plain'}
  <div class="flex flex-col gap-1.5" data-testid="next">
    <p class="font-medium text-foreground">{title}</p>
    <div class="flex flex-col gap-1.5 text-muted-foreground empty:hidden">{@render children?.()}</div>
    {#if actions}<div class="mt-1 flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
  </div>
{:else}
  <Notice {tone} {title} {actions} layout="stacked" data-testid="next">{@render children?.()}</Notice>
{/if}
