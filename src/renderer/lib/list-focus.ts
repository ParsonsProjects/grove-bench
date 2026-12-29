import { tick } from 'svelte';
import { focusLost } from './return-focus.js';
import { focusInto } from './regions.js';

/** Where the keyboard was in a list just before the list changed. */
export interface HeldFocus {
  /** The control it was on. */
  el: HTMLElement;
  /** The item that control is in, or null outside every item. */
  item: Element | null;
  /** The list's other items, nearest first: the ones after it, then before. */
  others: Element[];
}

/**
 * What has the keyboard in `list`, or null when it is elsewhere. Read it in an
 * `$effect.pre` on what the list is drawn from, while the old items are still
 * there, then hand it to `keepFocus` in the `$effect` after, so the keyboard
 * stays by an item that went, moved or was drawn again.
 */
export function heldFocus(list: Element | null | undefined, items: string): HeldFocus | null {
  const el = document.activeElement;
  if (!list || !(el instanceof HTMLElement) || !list.contains(el)) return null;
  const all = [...list.querySelectorAll(items)];
  const at = all.findIndex((i) => i.contains(el));
  return { el, item: all[at] ?? null, others: at < 0 ? [] : [...all.slice(at + 1), ...all.slice(0, at).reverse()] };
}

/** The nearest other item that is still in the list. */
export function nearestLeft(held: HeldFocus): Element | undefined {
  return held.others.find((i) => i.isConnected);
}

/**
 * For what fills the main area (the board, the landing), as it shows: take the
 * keyboard if what had it went with the view before, on what `root` marks with
 * `data-region-focus`. Leaves it where it is otherwise, and as the app starts,
 * before anything was pressed.
 *
 * Two ticks: a control that closed the last view may have a better place for
 * the keyboard (`keepFocus`, one tick), and goes first.
 */
export async function takeFocusOnShow(root: () => Element | null | undefined): Promise<void> {
  await tick();
  await tick();
  const active = document.activeElement;
  const lost = focusLost() ? navigator.userActivation?.hasBeenActive ?? true : !(active?.checkVisibility?.() ?? true);
  if (lost) focusInto(root());
}

/** Esc in a picker's open list is the picker's: Bits UI closes it from the
 *  document, after a panel around it has seen the key, so the panel has to
 *  know. */
export function pickerHasEscape(e: KeyboardEvent): boolean {
  return e.target instanceof Element && !!e.target.closest('[role="combobox"][aria-expanded="true"]');
}
