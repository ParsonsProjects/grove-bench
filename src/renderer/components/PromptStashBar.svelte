<script lang="ts">
  import { promptStash, type StashedPrompt } from '../stores/promptStash.svelte.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { toastTimer } from '$lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';

  // Messages put aside (Alt+S), above the message box. Clicking one puts it
  // back in the box.
  let { sessionId, onpick }: { sessionId: string; onpick: (id: string) => void } = $props();

  let items = $derived(promptStash.list(sessionId));
  let removed = $state.raw<{ item: StashedPrompt; at: number } | null>(null);
  /** Each one deleted gets the time in full. */
  const hold = (_removed: typeof removed) => toastTimer(5000, () => { removed = null; });

  const lines = (item: StashedPrompt) => item.text.trim().split('\n');
  const names = (item: StashedPrompt) => item.attachments.map((a) => a.name).join(', ');

  let listEl = $state<HTMLElement>();
  /** On to the next one's Delete, or the last's; with none left, the
   *  message box. */
  function remove(item: StashedPrompt, at: number) {
    removed = { item, at };
    promptStash.remove(sessionId, item.id);
    void keepFocus(() => {
      const left = listEl?.querySelectorAll('[data-delete-stashed]');
      return left?.[Math.min(at, left.length - 1)];
    });
  }

  function undo() {
    if (removed) promptStash.restore(sessionId, removed.item, removed.at);
    removed = null;
    void keepFocus();
  }
</script>

<!-- In a small window it shrinks, down to its heading and one row. -->
<div class="relative shrink-[4] flex flex-col {items.length > 0 ? 'min-h-13.5' : 'min-h-0'}">
  {#if items.length > 0}
    <div class="px-4 pt-2 min-h-0 flex flex-col" data-testid="prompt-stash">
      <p class="text-xs text-muted-foreground mb-1 shrink-0 truncate">
        {items.length} put aside · Alt+S in the empty box brings {items.length === 1 ? 'it' : 'the first'} back
      </p>
      <ul bind:this={listEl} class="flex flex-col gap-1 min-h-6.5 max-h-32 overflow-y-auto">
        {#each items as item, i (item.id)}
          {@const more = lines(item).length - 1}
          {@const files = item.attachments.length}
          <li class="shrink-0 flex items-center gap-2 text-xs border border-border/70 bg-card/60 px-2 py-1">
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left cursor-pointer text-foreground/90"
              onclick={() => onpick(item.id)}
              title="Put it back in the message box. What you have typed there is put aside instead."
            >{lines(item)[0] || names(item)}</button>
            {#if more > 0}
              <span class="text-muted-foreground shrink-0">+{more} {more === 1 ? 'line' : 'lines'}</span>
            {/if}
            {#if files > 0}
              <span class="text-muted-foreground shrink-0" title={names(item)}>{files} {files === 1 ? 'file' : 'files'}</span>
            {/if}
            <Button
              variant="quiet-destructive"
              size="icon-2xs"
              onclick={() => remove(item, i)}
              data-delete-stashed
              class="-my-0.5"
              title="Delete this message"
              aria-label="Delete message put aside"
            ><XIcon /></Button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <!-- As the queue's (MessageQueue). -->
  {#if removed}
    <div class="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 z-50 animate-in" role="status" {@attach hold(removed)}>
      <div class="flex items-center gap-3 bg-popover border border-border shadow-xl pl-3 pr-1.5 py-1.5 text-xs text-foreground whitespace-nowrap">
        <span>Message deleted.</span>
        <Button size="xs" variant="subtle-primary" onclick={undo}>Undo</Button>
      </div>
    </div>
  {/if}
</div>
