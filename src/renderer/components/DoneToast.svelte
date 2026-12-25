<script lang="ts">
  /**
   * After Done closes a thread and moves on to the next, offers it back for
   * a few seconds: a click too many shouldn't cost a hunt through the closed
   * ones. Undo opens the thread again, which resumes its agent.
   */
  import { threadActionsStore } from '../stores/threadActions.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';

  let done = $derived(threadActionsStore.finished);

  $effect(() => {
    const current = done;
    if (!current) return;
    const timer = setTimeout(() => { if (threadActionsStore.finished === current) threadActionsStore.finished = null; }, 8000);
    return () => clearTimeout(timer);
  });

  function undo() {
    if (done && store.sessions.some((s) => s.id === done.id)) store.activeSessionId = done.id;
    threadActionsStore.finished = null;
  }
</script>

{#if done}
  <!-- Placed by the toast stack in App.svelte. -->
  <div role="status" class="animate-in flex max-w-full items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground">
    <span class="truncate">Done with {done.label}</span>
    <Button size="xs" variant="subtle-primary" onclick={undo}>Undo</Button>
  </div>
{/if}
