<script lang="ts">
  /**
   * The list over a message box while a / command or skill is typed. The
   * keyboard stays in the box, which says the row it is on (`selected`, -1
   * for none) and points a screen reader at it (`comboboxAria`).
   */
  import { tick, type Snippet } from 'svelte';
  import * as Command from '$lib/components/ui/command/index.js';
  import { optionId } from '../lib/combobox.js';

  let { items, heading, listId, selected, onmove, onpick, listClass = 'max-h-48', class: className = '', empty }: {
    items: readonly { name: string; label: string; description?: string }[];
    heading: string;
    listId: string;
    selected: number;
    /** The mouse moved onto a row. */
    onmove: (index: number) => void;
    onpick: (index: number) => void;
    /** The list's height limit. */
    listClass?: string;
    class?: string;
    /** Shown when there is nothing to list. */
    empty?: Snippet;
  } = $props();

  $effect(() => {
    const id = optionId(listId, selected);
    void items;
    // scrollIntoView isn't implemented in jsdom.
    void tick().then(() => document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' }));
  });
</script>

<!-- mousedown is cancelled so picking with the mouse keeps the cursor in the box. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="absolute bottom-full mb-1 z-50 {className}" onmousedown={(e) => e.preventDefault()}>
  <!-- Rows go by their place: two commands can share a name. Command picks a
       row itself when the chosen one goes, which isn't taken: the box says. -->
  <Command.Root shouldFilter={false} bind:value={() => String(selected), () => {}} class="border border-border shadow-xl">
    <Command.List id={listId} aria-label={heading} class={listClass}>
      {#if items.length > 0}
        <Command.Group {heading}>
          {#each items as item, i (i)}
            <Command.Item id={optionId(listId, i)} value={String(i)} onpointermove={() => { if (selected !== i) onmove(i); }} onSelect={() => onpick(i)}>
              <span class="font-mono text-primary shrink-0">{item.label}</span>
              {#if item.description}
                <span class="ms-auto min-w-0 truncate text-xs text-muted-foreground" title={item.description}>{item.description}</span>
              {/if}
            </Command.Item>
          {/each}
        </Command.Group>
      {:else}
        {@render empty?.()}
      {/if}
    </Command.List>
  </Command.Root>
</div>
