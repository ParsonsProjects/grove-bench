<script lang="ts">
  /**
   * After a thread is closed (Done, its row's ✕, a whole group), offers it
   * back for a few seconds: a click too many, or on a row that had just
   * moved, shouldn't cost a hunt through the closed ones. Undo puts each one
   * back as it was: on the list, and on screen if it was there, which starts
   * its agent. A turn that closing stopped stays stopped. The same after a
   * snooze.
   */
  import { threadActionsStore, type Finished } from '../stores/threadActions.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { snoozeStore } from '../stores/snooze.svelte.js';
  import { formatSnoozeTime } from '../lib/snooze.js';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';

  let done = $derived(threadActionsStore.finished);
  /** Ctrl+Shift+T opens the thread closed last: what Undo does for one that was open. */
  let shortcut = $derived(done?.what !== 'Snoozed' && done?.threads.length === 1 && done.threads[0].wasOpen);

  const hold = (current: Finished) =>
    toastTimer(8000, () => { if (threadActionsStore.finished === current) threadActionsStore.finished = null; });

  // Opened again another way (Ctrl+Shift+T, its row): nothing left to undo.
  $effect(() => {
    if (!done) return;
    const back = done.threads.every(({ id }) => store.activeSessionId === id
      || (done.what !== 'Snoozed' && store.sessions.some((s) => s.id === id && store.isOpenTab(s))));
    if (back) threadActionsStore.finished = null;
  });

  function undo() {
    if (!done) return;
    for (const { id, wasOpen, wasUnread, snoozedUntil } of done.threads) {
      const session = store.sessions.find((s) => s.id === id);
      if (!session || store.deleting.has(id)) continue;
      if (done.what !== 'Snoozed') {
        if (store.isOpenTab(session)) continue;
        store.deferResume(id);
        store.removeFromRecentlyClosed(id);
      }
      if (snoozedUntil === null) snoozeStore.end(id);
      else snoozeStore.set(id, snoozedUntil);
      if (wasOpen) store.activeSessionId = id;
      else if (wasUnread) store.markNeedsAttention(id);
    }
    threadActionsStore.finished = null;
  }
</script>

{#if done}
  <!-- Placed by the toast stack in App.svelte. -->
  <div role="status" {@attach hold(done)} class="animate-in flex max-w-full items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground">
    <span class="flex min-w-0 gap-1.5">
      <span class="shrink-0">{done.what}</span>
      <span dir="auto" class="truncate">{done.threads.length === 1 ? done.threads[0].label : `${done.threads.length} threads`}</span>
    </span>
    {#if done.until !== undefined}<span class="shrink-0 text-muted-foreground">until {formatSnoozeTime(done.until, Date.now())}</span>{/if}
    <Button size="xs" variant="subtle-primary" onclick={undo} aria-keyshortcuts={shortcut ? 'Control+Shift+T' : undefined}>Undo</Button>
    {#if shortcut}<Kbd keys="Ctrl+Shift+T" class="pr-1.5" />{/if}
  </div>
{/if}
