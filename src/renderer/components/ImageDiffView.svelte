<script lang="ts">
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';

  /** Data URLs of the image before and after the change, null on the side
   *  that doesn't have it. */
  let { before, after }: { before: string | null; after: string | null } = $props();
</script>

{#if before || after}
  <div class="flex flex-wrap gap-4 py-2">
    {#if before}
      <div class="flex flex-col gap-1">
        <SectionLabel as="span" class="text-red-400">Before</SectionLabel>
        <img src={before} alt="previous version" class="max-w-xs max-h-80 border border-red-900/40 bg-[repeating-conic-gradient(var(--checker-a)_0_25%,var(--checker-b)_0_50%)] bg-[length:16px_16px]" />
      </div>
    {/if}
    {#if after}
      <div class="flex flex-col gap-1">
        <SectionLabel as="span" class="text-green-400">{before ? 'After' : 'Added'}</SectionLabel>
        <img src={after} alt="current version" class="max-w-xs max-h-80 border border-green-900/40 bg-[repeating-conic-gradient(var(--checker-a)_0_25%,var(--checker-b)_0_50%)] bg-[length:16px_16px]" />
      </div>
    {:else if before}
      <div class="flex flex-col gap-1">
        <SectionLabel as="span">Deleted</SectionLabel>
        <div class="max-w-xs max-h-80 px-4 py-8 text-xs text-muted-foreground border border-border/50">File removed</div>
      </div>
    {/if}
  </div>
{:else}
  <div class="text-xs text-muted-foreground py-3 px-2">Image preview unavailable.</div>
{/if}
