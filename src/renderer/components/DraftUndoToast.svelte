<script lang="ts">
  /**
   * After the Discard button drops a draft with a message or files, offers
   * it back for a few seconds. Sits above the message box and status bar,
   * centred on the main pane rather than the window (App.svelte).
   */
  import { draftStore } from '../stores/draft.svelte.js';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';

  /** Each discarded draft gets the time in full. */
  const hold = (_draft: typeof draftStore.discarded) => toastTimer(8000, () => { draftStore.discarded = null; });
</script>

{#if draftStore.discarded && !draftStore.draft}
  <div class="absolute bottom-24 left-1/2 -translate-x-1/2 z-50 animate-in" role="status" data-region="over" data-notice {@attach hold(draftStore.discarded)}>
    <div class="flex items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground">
      <span>Draft discarded.</span>
      <Button size="xs" variant="subtle-primary" onclick={() => draftStore.undoDiscard()}>Undo</Button>
    </div>
  </div>
{/if}
