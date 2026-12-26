<script lang="ts">
  /**
   * The PR tab's next step: what it is, a line on it, and its button beside
   * them (under them, in a narrow tab).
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
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="next">
    <div class="flex min-w-48 flex-1 flex-col gap-1">
      <p class="font-medium text-foreground">{title}</p>
      <div class="flex flex-col gap-1.5 text-muted-foreground empty:hidden">{@render children?.()}</div>
    </div>
    {#if actions}<div class="flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
  </div>
{:else}
  <Notice {tone} {title} {actions} layout="stacked" data-testid="next">{@render children?.()}</Notice>
{/if}
