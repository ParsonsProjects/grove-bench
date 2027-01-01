<script lang="ts">
  /**
   * A message at the window's bottom right, above the message box and status
   * bar so it covers neither Send nor Stop, that goes after a few seconds, or
   * on its ✕: an error (ErrorToast), or what saving an image came to
   * (ImageLightbox). It sits above dialogs and keeps its
   * pointerdowns from them, as ContextMenu does, so dismissing it never
   * closes one. Key it by the message to give a repeat the full time.
   */
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { toastTimer } from '../lib/toast-timer.js';

  let {
    text,
    tone = 'info',
    ondismiss,
    timeout = 5000,
    height = $bindable(0),
  }: {
    text: string;
    tone?: 'info' | 'danger';
    ondismiss: () => void;
    timeout?: number;
    /** Its height in pixels, for what has to sit above it (App.svelte). */
    height?: number;
  } = $props();

  // Once: its text stays the same while it shows (keyed by the message).
  let el: HTMLElement;
  onMount(() => { height = el.offsetHeight; });
</script>

<div
  bind:this={el}
  {@attach toastTimer(timeout, () => ondismiss())}
  data-region
  data-notice
  class="fixed bottom-24 right-4 z-[100] pointer-events-auto max-w-md animate-in"
  role="presentation"
  onpointerdown={(e) => e.stopPropagation()}
  onmousedown={(e) => e.preventDefault()}
>
  <div class="bg-popover border border-border shadow-xl">
    <Notice {tone}>
      {#snippet actions()}
        <Button size="icon-2xs" variant="quiet" aria-label="Dismiss" onclick={() => ondismiss()}>
          <XIcon />
        </Button>
      {/snippet}
      <p>{text}</p>
    </Notice>
  </div>
</div>
