<script lang="ts">
  /**
   * Threads can't be saved right now (main's session-event-store.ts): their
   * history files are locked, or the disk is full. Nothing is lost while
   * Grove Bench stays open, so this stays until closed or saving works again.
   */
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import XIcon from '@lucide/svelte/icons/x';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import type { SaveTrouble } from '../../shared/types.js';

  let trouble = $state<SaveTrouble | null>(null);

  onMount(() => {
    const read = () => {
      window.groveBench.getSaveTrouble().then((now) => { trouble = now; })
        .catch((e: unknown) => console.error('Could not tell whether threads are being saved:', e));
    };
    read();
    return window.groveBench.onSaveTroubleChanged(read);
  });
</script>

{#if trouble}
  <!-- Placed by the toast stack in App.svelte. -->
  <div transition:fly={{ y: 8, duration: 140 }} {@attach toastTimer(null, () => {})} data-testid="save-trouble-toast">
    <div class="bg-popover border border-border shadow-xl">
      <Notice tone="warning" title={trouble.full ? 'The disk is full' : "Your threads can't be saved right now"}>
        {#snippet actions()}
          <Button size="icon-2xs" variant="quiet" aria-label="Close" onclick={() => { trouble = null; }}>
            <XIcon />
          </Button>
        {/snippet}
        <p>
          Grove Bench keeps the newest messages in memory and tries again by itself.
          {trouble.full ? 'Free some space' : 'Another program may have their files open. Close it'}, and keep Grove Bench open until this goes.
        </p>
      </Notice>
    </div>
  </div>
{/if}
