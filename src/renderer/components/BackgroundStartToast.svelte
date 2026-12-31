<script lang="ts">
  /**
   * After a new thread starts in the background (Alt+Enter), says so for a
   * few seconds, with a way to it: only its row in the sidebar shows it
   * otherwise, which the rail or a filter can leave out.
   */
  import { draftStore } from '../stores/draft.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';

  let started = $derived(draftStore.startedOutOfSight);
  let thread = $derived(store.sessions.find((s) => s.id === started?.id));

  const hold = (current: typeof started) =>
    toastTimer(8000, () => { if (draftStore.startedOutOfSight === current) draftStore.startedOutOfSight = null; });

  // Opened another way, or deleted: nothing left to say.
  $effect(() => {
    if (started && (!thread || store.activeSessionId === thread.id)) draftStore.startedOutOfSight = null;
  });
</script>

{#if started && thread}
  <!-- Placed by the toast stack in App.svelte. -->
  <div role="status" {@attach hold(started)} class="animate-in flex max-w-full items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground">
    <span class="flex min-w-0 gap-1.5">
      <span class="shrink-0">Started</span>
      <span dir="auto" class="truncate">{thread.displayName || 'the thread'}</span>
      <span class="shrink-0">in the background</span>
    </span>
    <Button size="xs" variant="subtle-primary" onclick={() => { store.activeSessionId = thread.id; }}>Open</Button>
  </div>
{/if}
