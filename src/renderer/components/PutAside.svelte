<script lang="ts">
  /**
   * The message box's note button: how many messages are put aside in the
   * thread (Alt+S), and the list of them. Clicking one puts it back in the
   * box.
   */
  import { promptStash, type StashedPrompt } from '../stores/promptStash.svelte.js';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import { keepFocus } from '$lib/return-focus.js';
  import { toastTimer } from '$lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import StickyNoteIcon from '@lucide/svelte/icons/sticky-note';
  import XIcon from '@lucide/svelte/icons/x';

  let { sessionId, canPutAside, onputaside, onpick }: {
    sessionId: string;
    canPutAside: boolean;
    onputaside: () => void;
    onpick: (id: string) => void;
  } = $props();

  let open = $state(false);
  let items = $derived(promptStash.list(sessionId));
  let removed = $state.raw<{ item: StashedPrompt; at: number } | null>(null);
  /** Each one deleted gets the time in full. */
  const hold = (_removed: typeof removed) => toastTimer(5000, () => { removed = null; });

  const lines = (item: StashedPrompt) => item.text.trim().split('\n');
  const names = (item: StashedPrompt) => item.attachments.map((a) => a.name).join(', ');

  let panel = $state<HTMLElement>();
  const firstButton = () => panel?.querySelector('button:not(:disabled)');
  /** On to the next one's Delete, or the last's; with none left, Undo. */
  function remove(item: StashedPrompt, at: number) {
    removed = { item, at };
    promptStash.remove(sessionId, item.id);
    void keepFocus(() => {
      const left = panel?.querySelectorAll('[data-delete-stashed]');
      return left?.[Math.min(at, left.length - 1)];
    }, firstButton);
  }

  function undo() {
    if (removed) promptStash.restore(sessionId, removed.item, removed.at);
    removed = null;
    void keepFocus(firstButton);
  }

  function choose(act: () => void) {
    open = false;
    act();
  }

  let label = $derived(items.length === 0 ? 'Put aside' : items.length === 1 ? '1 message put aside' : `${items.length} messages put aside`);
</script>

<StatusBarPopover bind:open class="shrink-0" panelClass="w-96" label="Put aside">
  {#snippet trigger()}
    <Button
      variant="quiet"
      size={items.length > 0 ? 'xs' : 'icon-xs'}
      class={items.length > 0 ? 'px-1 gap-1' : ''}
      onclick={() => (open = !open)}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      title={items.length > 0 ? label : 'Put a message aside for later (Alt+S)'}
    >
      <StickyNoteIcon />{#if items.length > 0}<span class="tabular-nums">{items.length}</span>{/if}
    </Button>
  {/snippet}
  <div bind:this={panel} class="flex flex-col gap-2 text-xs">
    <Button variant="subtle" size="xs" class="w-full justify-between" disabled={!canPutAside} onclick={() => choose(onputaside)}>
      Put this message aside <Kbd variant="key">Alt+S</Kbd>
    </Button>
    {#if items.length > 0}
      <ul class="flex flex-col gap-1 max-h-60 overflow-y-auto" data-testid="prompt-stash">
        {#each items as item, i (item.id)}
          {@const more = lines(item).length - 1}
          {@const files = item.attachments.length}
          <li class="shrink-0 flex items-center gap-2 border border-border/70 bg-card/60 px-2 py-1">
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left cursor-pointer text-foreground/90"
              onclick={() => choose(() => onpick(item.id))}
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
    {/if}
    {#if removed}
      <div class="flex items-center justify-between gap-2" role="status" {@attach hold(removed)}>
        <span class="text-muted-foreground">Message deleted.</span>
        <Button size="2xs" variant="subtle-primary" onclick={undo}>Undo</Button>
      </div>
    {:else}
      <p class="text-muted-foreground">
        {items.length > 0 ? 'Alt+S in the empty box brings the first one back.' : 'Messages you put aside in this thread wait here.'}
      </p>
    {/if}
  </div>
</StatusBarPopover>
