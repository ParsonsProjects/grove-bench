<script lang="ts">
  /**
   * After Done closes a thread and moves on to the next, offers it back for
   * a few seconds: a click too many shouldn't cost a hunt through the closed
   * ones. Undo opens the thread again, which resumes its agent. The same
   * after a snooze, whose Undo puts the thread back on the list.
   */
  import { threadActionsStore } from '../stores/threadActions.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { snoozeStore } from '../stores/snooze.svelte.js';
  import { formatSnoozeTime } from '../lib/snooze.js';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';

  let done = $derived(threadActionsStore.finished);

  const hold = (current: typeof done) =>
    toastTimer(8000, () => { if (threadActionsStore.finished === current) threadActionsStore.finished = null; });

  // Opened again another way (Ctrl+Shift+T, its row): nothing left to undo.
  $effect(() => {
    if (done && store.activeSessionId === done.id) threadActionsStore.finished = null;
  });

  function undo() {
    if (done?.snoozed) {
      snoozeStore.end(done.id);
      if (done.snoozed.wasUnread && !done.snoozed.wasOpen) store.markNeedsAttention(done.id);
    }
    const reopen = done && (!done.snoozed || done.snoozed.wasOpen);
    if (reopen && store.sessions.some((s) => s.id === done.id)) store.activeSessionId = done.id;
    threadActionsStore.finished = null;
  }
</script>

{#if done}
  <!-- Placed by the toast stack in App.svelte. -->
  <div role="status" {@attach hold(done)} class="animate-in flex max-w-full items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground">
    {#if done.snoozed}
      <span class="truncate">Snoozed {done.label}</span>
      <span class="shrink-0 text-muted-foreground">until {formatSnoozeTime(done.snoozed.until, Date.now())}</span>
      <Button size="xs" variant="subtle-primary" onclick={undo}>Undo</Button>
    {:else}
      <span class="truncate">Done with {done.label}</span>
      <Button size="xs" variant="subtle-primary" onclick={undo} aria-keyshortcuts="Control+Shift+T">Undo</Button>
      <Kbd keys="Ctrl+Shift+T" class="pr-1.5" />
    {/if}
  </div>
{/if}
