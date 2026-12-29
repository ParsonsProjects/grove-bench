<script lang="ts">
  /**
   * The list over a message box while a / command or skill is typed. The
   * keyboard stays in the box, which moves `selected` and points a screen
   * reader at the row (`comboboxAria`).
   */
  import { tick, type Snippet } from 'svelte';
  import type { Command as CommandPrimitive } from 'bits-ui';
  import * as Command from '$lib/components/ui/command/index.js';
  import { optionId } from '../lib/combobox.js';

  let { items, heading, listId, selected = $bindable(0), onpick, listClass = 'max-h-48', class: className = '', empty }: {
    items: readonly { name: string; label: string; description?: string }[];
    heading: string;
    listId: string;
    selected?: number;
    onpick: (index: number) => void;
    /** The list's height limit. */
    listClass?: string;
    class?: string;
    /** Shown when there is nothing to list. */
    empty?: Snippet;
  } = $props();

  let api = $state<CommandPrimitive.Root | null>(null);

  // Command marks the row for a screen reader and scrolls it into view.
  $effect(() => {
    const index = selected;
    void items;
    void tick().then(() => api?.updateSelectedToIndex(index));
  });
</script>

<!-- mousedown is cancelled so picking with the mouse keeps the cursor in the box. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="absolute bottom-full mb-1 z-50 {className}" onmousedown={(e) => e.preventDefault()}>
  <!-- Rows go by their place: two commands can share a name. -->
  <Command.Root bind:api shouldFilter={false} value="0" onValueChange={(v) => { if (v !== '') selected = Number(v); }} class="border border-border shadow-xl">
    <Command.List id={listId} aria-label={heading} class={listClass}>
      {#if items.length > 0}
        <Command.Group {heading}>
          {#each items as item, i (i)}
            <Command.Item id={optionId(listId, i)} value={String(i)} onSelect={() => onpick(i)}>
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
