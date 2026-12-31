<script lang="ts">
  /**
   * A status-bar popover: its trigger, and a panel that opens above it. The
   * owner keeps `open` and decides what opening does; this closes it on a
   * click outside and on Escape, keeps the panel inside the window, and
   * lifts it clear of the bar's top edge (a chip low in the bar would
   * otherwise open it over the bar, a two-line stack right on its edge).
   *
   * Escape closes it while it is on screen (every conversation's pane stays
   * mounted, and one left open in a hidden pane must not react to Escape
   * meant for what is on screen). Only when focus was inside does it keep the
   * key, in the capture phase, and give focus back to the trigger: Escape
   * pressed in a dialog opened over it (Ctrl+,), the conversation finder or
   * the prompt must still reach them. A menu over it (DropdownMenu,
   * ContextMenu) takes Escape first: the key closes that, not the panel.
   *
   * Tabbed out of, it closes, as it would lie over what has the keyboard. A
   * choice that closes it takes the button pressed with it, so the keyboard
   * goes back to the trigger, unless something else has taken it by then.
   *
   * Opening another thread closes it as well, or it would lie over that one,
   * or be back with its own thread later. The keyboard is then that thread's.
   *
   * Closes when it unmounts too: a chip that goes away and comes back (the
   * pending tools count, say) must not reopen its popover by itself.
   */
  import { onDestroy, tick, untrack, type Snippet } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cn } from '$lib/utils.js';
  import { menuPanel } from '$lib/components/ui/menu/index.js';
  import { aboveBar, fitHeight, keepInViewport } from '../lib/keep-in-viewport.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { store } from '../stores/sessions.svelte.js';

  let {
    open = $bindable(false),
    trigger,
    children,
    align = 'left',
    side = 'above',
    anchored = true,
    animate = false,
    surface = 'content',
    panelClass = 'w-80',
    class: className = '',
    testid,
    label,
    id,
  }: {
    open?: boolean;
    /** What opens it. Mark the toggle with data-popover-trigger when it isn't
     *  the first button, so Escape hands focus back to the right one. */
    trigger: Snippet;
    children: Snippet;
    /** Which edge of the anchor the panel lines up with. */
    align?: 'left' | 'right';
    /** Above the anchor (the status bar's chips), or below it (the
     *  sidebar's view row, at the top of the window). */
    side?: 'above' | 'below';
    /** False when a parent stack is the anchor, so popovers that share it
     *  open above the whole stack rather than over each other. */
    anchored?: boolean;
    /** Slide in (the PR popover and the branch picker do). */
    animate?: boolean;
    /** The panel's box, from the kit's menuPanel so every popover here
     *  looks the same: 'content' (padded, the default), 'list' (rows edge to
     *  edge, as a menu), or 'none' when what is inside draws its own box
     *  (BranchPicker) and scrolls in it when there is little room. */
    surface?: 'content' | 'list' | 'none';
    /** Added to the box: its width, and a height limit where it should be
     *  lower than the room it has (fitHeight). */
    panelClass?: string;
    class?: string;
    testid?: string;
    /** Names the panel as a dialog, for screen readers and getByRole. */
    label?: string;
    /** For the trigger's aria-controls. */
    id?: string;
  } = $props();

  let root = $state<HTMLDivElement | null>(null);

  const triggerButton = () =>
    root?.querySelector<HTMLElement>('[data-popover-trigger]') ?? root?.querySelector<HTMLElement>('button');

  // The thread on screen, and whether this was open, as of the last check:
  // one opened along with its thread stays.
  let thread = store.activeSessionId;
  let wasOpen = false;
  /** Closed for another thread, so its trigger doesn't take the keyboard. */
  let leftThread = false;
  $effect.pre(() => {
    const now = store.activeSessionId;
    const isOpen = open;
    if (now !== thread && wasOpen && isOpen) {
      leftThread = true;
      untrack(() => { open = false; });
    }
    thread = now;
    wasOpen = isOpen;
  });

  // Before the panel goes: is the keyboard in it?
  $effect.pre(() => {
    if (open) return;
    const candidates = leftThread ? [] : [triggerButton];
    leftThread = false;
    if (!root?.contains(document.activeElement)) return;
    // A tick late, so what the choice opened comes first.
    void tick().then(() => keepFocus(...candidates));
  });

  /** Drawn over the page by something in the panel, or asked by it: still
   *  part of it. */
  const PART_OF_IT = '[role="menu"], [role="listbox"], [aria-modal="true"]';

  function onfocusout(e: FocusEvent) {
    const to = e.relatedTarget;
    // Nothing has it now (what had it went), or a box around all this does (a
    // click on the panel's text): neither is leaving.
    if (!open || !(to instanceof Element) || !root || root.contains(to) || to.contains(root)) return;
    if (!to.closest(PART_OF_IT)) open = false;
  }

  $effect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      // isConnected: a click that swaps its own button out of the panel
      // (Enable/Disable, "Start fresh…", a re-keyed row) has left the DOM by
      // the time it bubbles here, and must not read as a click outside.
      if (root && target.isConnected && !root.contains(target)) open = false;
    };
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !(root?.checkVisibility?.() ?? true)) return;
      // A menu listens on window in the capture phase too, so its
      // stopPropagation can't keep the key from this one. It marks the key
      // handled; and if this runs first, the menu is still open in here.
      // (Not only the mark: the page runs pending updates between listeners
      // on a real key press, so the menu may be gone by the time this looks.)
      if (e.defaultPrevented || root?.querySelector('[role="menu"]')) return;
      // A text box with its list of choices showing closes that first.
      if (root?.querySelector('[role="combobox"][aria-expanded="true"]:focus')) return;
      open = false;
      const focused = document.activeElement;
      if (focused && focused !== document.body && !root?.contains(focused)) return;
      e.stopPropagation();
      if (focused && root?.contains(focused)) {
        triggerButton()?.focus();
      }
    };
    window.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeydown, true);
    return () => {
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeydown, true);
    };
  });

  // whitespace-normal: a panel inside a no-wrap row must still wrap its text.
  onDestroy(() => { open = false; });

  let placement = $derived(cn(
    side === 'below' ? 'absolute top-full mt-1 z-50 whitespace-normal' : 'absolute bottom-full mb-2 z-50 whitespace-normal',
    align === 'right' ? 'right-0' : 'left-0',
    surface === 'none' ? 'flex flex-col' : ['overflow-y-auto', menuPanel({ padding: surface })],
    panelClass,
  ));
</script>

<div bind:this={root} {onfocusout} class="{anchored ? 'relative' : ''} {className}">
  {@render trigger()}
  <!-- One block, not an {#if animate} inside {#if open}: a transition is
       local, so it only plays when its own block opens or closes. -->
  {#if open && animate}
    <div transition:fly={{ y: side === 'below' ? -6 : 6, duration: 140 }} use:keepInViewport use:aboveBar use:fitHeight={{ side }} class={placement} data-testid={testid} {id} role={label ? 'dialog' : undefined} aria-label={label}>
      {@render children()}
    </div>
  {:else if open}
    <div use:keepInViewport use:aboveBar use:fitHeight={{ side }} class={placement} data-testid={testid} {id} role={label ? 'dialog' : undefined} aria-label={label}>
      {@render children()}
    </div>
  {/if}
</div>
