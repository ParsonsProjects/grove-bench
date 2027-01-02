<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { menuPanel, menuItem, menuItemActive, menuSeparator } from '$lib/components/ui/menu/index.js';
  import { cn } from '$lib/utils.js';
  import TodoMark from './TodoMark.svelte';
  import PinIcon from '@lucide/svelte/icons/pin';
  import AlarmClockIcon from '@lucide/svelte/icons/alarm-clock';

  interface ContextMenuItem {
    label: string;
    /** Names the item where its label can change, as one with a count does. */
    id?: string;
    icon?: string;
    action: () => void;
    variant?: 'default' | 'destructive';
    separator?: boolean;
    disabled?: boolean;
    /** Shown on hover: why it is disabled, say. */
    title?: string;
  }

  let {
    x,
    y,
    items: live,
    onclose,
    label,
  }: {
    x: number;
    y: number;
    items: ContextMenuItem[];
    onclose: () => void;
    /** Accessible name for the menu. */
    label?: string;
  } = $props();

  /** The items as it opened. What a thread offers changes as its agent works,
   *  and an item that came or went would move the others under the pointer. */
  const items = untrack(() => live);

  // Nothing left to act on (its thread was deleted).
  $effect(() => { if (live.length === 0) close(); });

  let menuEl: HTMLDivElement | undefined = $state();
  const uid = $props.id();

  /** Highlighted item, shared by mouse hover and the arrow keys. -1 = none. */
  let activeIndex = $state(-1);

  /** The arrow keys chose the highlighted item: it gets the focus ring, which
   *  one under the pointer doesn't need. */
  let byKey = $state(false);
  /** It opened over a text box, where Space, Home and End are for the text. */
  let overText = false;

  // When any item has an icon, the others get an empty slot so labels line up.
  const hasIcons = items.some((item) => item.icon);

  /** What had focus before the menu took it, to give it back. */
  let returnTo: HTMLElement | null = null;

  function openedByKey(from: Element | null): boolean {
    return !!from && from !== document.body && from.matches(':focus-visible');
  }

  /** Take focus, so a screen reader reads the menu and, through
   *  aria-activedescendant, each item the arrow keys reach. Not from a text
   *  box, where typing carries on (the spell check menu), nor from a dialog,
   *  which keeps focus inside itself. */
  function takeFocus() {
    const from = document.activeElement;
    overText = !!from?.closest('input, textarea, select, [contenteditable]');
    // Opened from the keyboard (Shift+F10, Enter on a ⋯ button): start on
    // the first item, as a native menu does.
    if (!overText && openedByKey(from)) {
      activeIndex = step(1);
      byKey = true;
    }
    if (from?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
    returnTo = from instanceof HTMLElement ? from : null;
    menuEl?.focus({ preventScroll: true });
  }

  /** Give focus back, unless it has moved on since. */
  function giveFocusBack() {
    if (menuEl && document.activeElement === menuEl) returnTo?.focus({ preventScroll: true });
  }

  function close() {
    giveFocusBack();
    onclose();
  }

  function choose(item: ContextMenuItem) {
    if (item.disabled) return;
    // First, so a dialog the item opens returns there when it closes.
    giveFocusBack();
    // One that no longer applies does nothing.
    if (live.some((i) => (i.id ?? i.label) === (item.id ?? item.label) && !i.disabled)) item.action();
    onclose();
  }

  /** Next enabled item in direction `dir`, wrapping round. */
  function step(dir: 1 | -1): number {
    const n = items.length;
    const start = activeIndex < 0 ? (dir === 1 ? -1 : n) : activeIndex;
    for (let i = 1; i <= n; i++) {
      const idx = (((start + dir * i) % n) + n) % n;
      if (!items[idx].disabled) return idx;
    }
    return activeIndex;
  }

  /** The arrow keys' item, in sight when the menu is taller than the window. */
  function moveTo(index: number) {
    activeIndex = index;
    byKey = true;
    menuEl?.querySelectorAll('[role="menuitem"]')[index]?.scrollIntoView?.({ block: 'nearest' });
  }

  function handleDismiss(e: MouseEvent) {
    if (menuEl && !menuEl.contains(e.target as Node)) {
      onclose();
    }
  }

  /** The pointer came to an item. Not one the arrow keys scrolled under it,
   *  which the browser reports too. */
  function pointAt(e: MouseEvent, index: number) {
    if (byKey && !e.movementX && !e.movementY) return;
    activeIndex = items[index].disabled ? -1 : index;
    byKey = false;
  }

  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

  // Runs in the capture phase so the keys the menu uses never reach whatever
  // has focus underneath (e.g. Enter would otherwise send the prompt).
  function handleKeydown(e: KeyboardEvent) {
    if (MODIFIER_KEYS.has(e.key)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveTo(step(e.key === 'ArrowDown' ? 1 : -1));
    } else if (!overText && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = -1;
      moveTo(step(e.key === 'Home' ? 1 : -1));
    } else if (e.key === 'Enter' || (!overText && e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      // Still held from opening the menu
      if (e.repeat) return;
      const item = items[activeIndex];
      if (item) choose(item);
      else close();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else {
      // Typing carries on as normal; the menu just gets out of the way.
      close();
    }
  }

  function handleWindowChange() {
    close();
  }

  // Adjust position if menu overflows viewport
  let offsetX = $state(0);
  let offsetY = $state(0);
  let adjustedX = $derived(x + offsetX);
  let adjustedY = $derived(y + offsetY);

  onMount(() => {
    if (menuEl) {
      const rect = menuEl.getBoundingClientRect();
      if (rect.right > window.innerWidth) {
        offsetX = window.innerWidth - rect.width - 4 - x;
      }
      if (rect.bottom > window.innerHeight) {
        // Open upwards from the pointer, like a native menu, so what was
        // clicked (e.g. the misspelled word) stays visible.
        const above = y - rect.height;
        offsetY = (above >= 4 ? above : window.innerHeight - rect.height - 4) - y;
      }
    }
    takeFocus();
    document.addEventListener('click', handleDismiss, true);
    document.addEventListener('contextmenu', handleDismiss, true);
    window.addEventListener('keydown', handleKeydown, true);
    window.addEventListener('blur', handleWindowChange);
    window.addEventListener('resize', handleWindowChange);
  });

  onDestroy(() => {
    document.removeEventListener('click', handleDismiss, true);
    document.removeEventListener('contextmenu', handleDismiss, true);
    window.removeEventListener('keydown', handleKeydown, true);
    window.removeEventListener('blur', handleWindowChange);
    window.removeEventListener('resize', handleWindowChange);
  });
</script>

<!-- mousedown is cancelled so choosing an item never moves focus: the spell
     check menu relies on the text box keeping its caret.
     It can also open over a dialog, which turns off pointer events on the
     page and closes on any pointerdown outside itself. So the menu sits above
     dialogs, turns pointer events back on, and keeps its pointerdowns to
     itself.
     Many groups, or one with a long name, don't push it off the window: it
     scrolls, and names wrap. -->
<div
  bind:this={menuEl}
  role="menu"
  tabindex="-1"
  aria-label={label}
  aria-activedescendant={activeIndex >= 0 ? `${uid}-${activeIndex}` : undefined}
  class={menuPanel({ padding: 'list', class: 'outline-none fixed z-[100] pointer-events-auto w-max min-w-40 max-w-80 max-h-[calc(100vh-8px)] overflow-y-auto' })}
  style="left: {adjustedX}px; top: {adjustedY}px;"
  onmousedown={(e) => e.preventDefault()}
  onpointerdown={(e) => e.stopPropagation()}
  onmouseleave={() => activeIndex = -1}
>
  {#each items as item, i (i)}
    {#if item.separator}
      <div class={menuSeparator} role="separator"></div>
    {/if}
    <button
      id="{uid}-{i}"
      role="menuitem"
      tabindex="-1"
      disabled={item.disabled}
      title={item.title}
      aria-disabled={item.disabled || undefined}
      data-highlighted={i === activeIndex || undefined}
      onclick={() => choose(item)}
      onmouseenter={(e) => pointAt(e, i)}
      class={cn(
        menuItem({ tone: item.variant === 'destructive' ? 'destructive' : 'default' }),
        item.disabled && 'cursor-default',
        // The highlighted row (hover or arrow keys) looks like a hovered one.
        i === activeIndex && byKey && menuItemActive,
        i === activeIndex && (item.variant === 'destructive' ? 'bg-destructive/10' : 'bg-accent text-accent-foreground'),
      )}
    >
      {#if item.icon === 'add'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
      {:else if item.icon === 'destroy'}
        <!-- A bin, like the sidebar row's delete: ✕ is 'close'. -->
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
      {:else if item.icon === 'folder'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
      {:else if item.icon === 'export'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>
      {:else if item.icon === 'rename'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>
      {:else if item.icon === 'close'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      {:else if item.icon === 'ungroup'}
        <!-- Not an ✕: that closes a conversation, and this keeps it. -->
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="6" x="5" y="4" rx="1"/><rect width="8" height="6" x="11" y="14" rx="1"/></svg>
      {:else if item.icon === 'todo'}
        <!-- The sidebar row's To do mark, in the 12px slot the others take. -->
        <span class="w-3 shrink-0 flex justify-center"><TodoMark /></span>
      {:else if item.icon === 'pin'}
        <PinIcon size={12} />
      {:else if item.icon === 'snooze'}
        <AlarmClockIcon size={12} />
      {:else if item.icon === 'unread'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
      {:else if item.icon === 'link'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/></svg>
      {:else if item.icon === 'read'}
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/></svg>
      {:else if hasIcons}
        <span class="w-3 shrink-0" aria-hidden="true"></span>
      {/if}
      <span class="min-w-0 wrap-anywhere">{item.label}</span>
    </button>
  {/each}
</div>
