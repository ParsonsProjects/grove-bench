<script lang="ts">
  /**
   * The command palette (Ctrl+K): every action that can be run now
   * (lib/app-commands.ts), by name. Built as the thread finder is, not on
   * ui/command, which moves its selection up on Ctrl+K and picks another row
   * when the list changes.
   */
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { commandPaletteStore } from '../stores/commandPalette.svelte.js';
  import { allCommands } from '../lib/app-commands.js';
  import { COMMAND_GROUPS, type Command } from '../lib/commands.js';
  import { mayLead, searchCommands } from '../lib/command-search.js';
  import { returnFocus } from '../lib/return-focus.js';
  import { errorMessage } from '../../shared/error-message.js';
  import HighlightedText from './HighlightedText.svelte';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItemActive, menuPanel } from '$lib/components/ui/menu/index.js';

  let { onclose }: { onclose: () => void } = $props();

  let query = $state('');
  let inputEl: HTMLInputElement;
  let listEl: HTMLDivElement;
  const uid = $props.id();
  const listId = `${uid}-list`;
  const rowId = (index: number) => `${uid}-row-${index}`;

  /** How many recent commands show before a query. */
  const SHOWN_RECENT = 5;

  // The keyboard goes back to where it was, before a command runs too: what
  // the command opens then gives it back there.
  const before = document.activeElement;
  let picked = false;
  onDestroy(() => {
    if (!picked) void tick().then(() => returnFocus(before));
  });
  onMount(() => inputEl?.focus());

  let commands = $derived(allCommands());
  let recent = $derived(
    commandPaletteStore.recent
      .flatMap((id) => commands.find((c) => c.id === id) ?? [])
      .slice(0, SHOWN_RECENT),
  );

  /** The list: the best matches under no heading, or everything by group,
   *  each command once. */
  let sections = $derived.by((): { heading: string | null; commands: Command[] }[] => {
    if (query.trim()) return [{ heading: null, commands: searchCommands(commands, query, recent.map((c) => c.id)) }];
    return [
      { heading: 'Recent', commands: recent },
      ...COMMAND_GROUPS.map((group) => ({ heading: group, commands: commands.filter((c) => c.group === group && !recent.includes(c)) })),
    ].filter((s) => s.commands.length > 0);
  });
  let rows = $derived(sections.flatMap((s) => s.commands));

  // The highlighted row is kept by its command: the list changes while it is
  // open (a turn ends, a push finishes), and Enter must run what the user was
  // looking at. If that goes from the list, nothing is highlighted.
  let selectedId = $state<string | null>(null);
  let selectedIndex = $derived(rows.findIndex((c) => c.id === selectedId));
  /** Where the highlighted row was last, for the arrows to go on from. */
  let place = 0;
  $effect(() => {
    if (selectedIndex >= 0) place = selectedIndex;
  });

  // Back to the top when the query changes. Not onto a destructive command
  // the query doesn't name, nor one from Recent that closes a thread, stops
  // the agent or changes its mode: those take an arrow key or a click.
  $effect(() => {
    const q = query;
    untrack(() => {
      const top = rows.at(0);
      selectedId = top && mayLead(top, q) ? top.id : null;
      place = 0;
      if (listEl) listEl.scrollTop = 0;
    });
  });

  /** How many rows Page Up and Page Down go: about what the list shows. */
  const PAGE_ROWS = 10;

  /** The keys move the highlighted row, and the list scrolls to keep it in
   *  view (the pointer's row already is). */
  async function moveTo(index: number) {
    const to = Math.max(0, Math.min(index, rows.length - 1));
    selectedId = rows.at(to)?.id ?? null;
    await tick();
    // The first row's heading too.
    if (to === 0) listEl.scrollTop = 0;
    else document.getElementById(rowId(to))?.scrollIntoView?.({ block: 'nearest' });
  }

  function moveBy(by: number) {
    // With nothing highlighted, the row that took the old one's place is next.
    const from = selectedIndex >= 0 ? selectedIndex : by > 0 ? place - 1 : place;
    void moveTo(from + by);
  }

  /** The row under a pointer that moved. Not one the keys scrolled under a
   *  resting pointer, which the browser also reports as entered. */
  function pointAt(e: MouseEvent, command: Command) {
    if (e.movementX || e.movementY) selectedId = command.id;
  }

  /** Close, give the keyboard back, then run: once, however often it is
   *  pressed. */
  async function choose(command: Command) {
    if (picked) return;
    picked = true;
    commandPaletteStore.ran(command.id);
    onclose();
    await tick();
    returnFocus(before);
    // The message box takes the keyboard two updates after it is asked to.
    await tick();
    await tick();
    try {
      command.run();
    } catch (e) {
      store.setError(errorMessage(e));
    }
  }

  /** The mouse picks as the button goes down; a click with no button (a
   *  screen reader's) picks too. */
  function rowActions(command: Command) {
    return {
      onmousedown: (e: MouseEvent) => {
        e.preventDefault();
        if (e.button === 0) void choose(command);
      },
      onclick: () => void choose(command),
      onmousemove: (e: MouseEvent) => pointAt(e, command),
    };
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') moveBy(1);
    else if (e.key === 'ArrowUp') moveBy(-1);
    else if (e.key === 'PageDown') moveBy(PAGE_ROWS);
    else if (e.key === 'PageUp') moveBy(-PAGE_ROWS);
    // With Shift or Ctrl they still move in the text.
    else if ((e.key === 'Home' || e.key === 'End') && !e.shiftKey && !e.ctrlKey) void moveTo(e.key === 'Home' ? 0 : rows.length - 1);
    else if (e.key === 'Enter') {
      if (selectedIndex >= 0) void choose(rows[selectedIndex]);
    } else if (e.key === 'Escape') onclose();
    // Tab would leave the palette for the app behind it, so it does nothing.
    else if (e.key !== 'Tab') return;
    e.preventDefault();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) onclose();
  }
</script>

{#snippet row(command: Command, i: number)}
  <button
    id={rowId(i)}
    role="option"
    aria-selected={i === selectedIndex}
    tabindex="-1"
    class="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 transition-colors {i === selectedIndex ? `${menuItemActive} text-accent-foreground` : 'text-popover-foreground/80 hover:bg-accent/50'}"
    {...rowActions(command)}
  >
    <span class="font-medium truncate min-w-0 {command.destructive ? 'text-destructive' : ''}"><HighlightedText text={command.label} {query} words /></span>
    {#if command.project}<span class="truncate min-w-0 shrink-[2] text-muted-foreground"><HighlightedText text={command.project} {query} words /></span>{/if}
    <span class="ml-auto flex shrink-0 items-center gap-2">
      {#if command.current}<span class="text-muted-foreground text-micro">current</span>{/if}
      {#if command.shortcut}<Kbd keys={command.shortcut} />{/if}
    </span>
  </button>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/50 flex justify-center pt-[15vh]"
  onmousedown={handleBackdropClick}
  onkeydown={handleKeydown}
>
  <div class={menuPanel({ class: 'w-full max-w-lg h-fit py-0 flex flex-col' })} role="dialog" aria-modal="true" aria-label="Run a command">
    <div class="px-3 py-2 border-b border-border">
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        role="combobox"
        aria-label="Search commands"
        aria-autocomplete="list"
        aria-expanded={rows.length > 0}
        aria-controls={listId}
        aria-activedescendant={selectedIndex >= 0 ? rowId(selectedIndex) : undefined}
        placeholder="Search commands..."
        class="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
    </div>

    {#if rows.length === 0}
      <div class="px-3 py-4 text-xs text-muted-foreground text-center" role="status">No matches found</div>
    {/if}
    <div bind:this={listEl} id={listId} class="max-h-96 overflow-y-auto overflow-x-hidden scroll-py-1" role="listbox" aria-label="Commands">
      {#each sections as section, s (section.heading)}
        {@const start = sections.slice(0, s).reduce((sum, above) => sum + above.commands.length, 0)}
        {#if section.heading}
          <div role="group" aria-label={section.heading}>
            <SectionLabel class="px-3 pt-2 pb-1">{section.heading}</SectionLabel>
            {#each section.commands as command, n (command.id)}{@render row(command, start + n)}{/each}
          </div>
        {:else}
          {#each section.commands as command, n (command.id)}{@render row(command, start + n)}{/each}
        {/if}
      {/each}
    </div>

    <div class="px-3 py-1.5 border-t border-border text-micro text-muted-foreground flex gap-3">
      <span class="flex items-center gap-1"><Kbd variant="key">↑</Kbd><Kbd variant="key">↓</Kbd> navigate</span>
      <span class="flex items-center gap-1"><Kbd variant="key">↵</Kbd> run</span>
      <span class="flex items-center gap-1"><Kbd variant="key">esc</Kbd> close</span>
    </div>
  </div>
</div>
