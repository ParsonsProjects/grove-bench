/**
 * F6 and Shift+F6 move the keyboard between the window's regions: the thread
 * list, the thread, the message box, the panel beside it, and any toasts.
 *
 * A region is an element marked `data-region`. Inside it, `data-region-focus`
 * marks what takes the keyboard (the message box's text, the selected file);
 * without one, the first control does. One region around others (the main
 * area) counts only while it shows none of them.
 */

const TABBABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]';

function shown(el: Element): boolean {
  return el.checkVisibility?.() ?? true;
}

/** Where the keyboard was in each region when F6 left it. */
const lastIn = new WeakMap<Element, HTMLElement>();

function tryFocus(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement) || !el.isConnected || !shown(el)) return false;
  el.focus();
  return document.activeElement === el;
}

/** Put the keyboard on what `container` marks with `data-region-focus`. */
export function focusMarked(container: Element | null | undefined): boolean {
  return !!container && [...container.querySelectorAll('[data-region-focus]')].some(tryFocus);
}

/** Put the keyboard in `container`: on what it marks, else on its first control. */
export function focusInto(container: Element | null | undefined): boolean {
  if (!container) return false;
  if (focusMarked(container)) return true;
  for (const el of container.querySelectorAll<HTMLElement>(TABBABLE)) if (el.tabIndex >= 0 && tryFocus(el)) return true;
  return false;
}

/** The regions on screen, in reading order. */
export function regions(): Element[] {
  const all = [...document.querySelectorAll('[data-region]')].filter(shown);
  return all.filter((r) => !all.some((other) => other !== r && r.contains(other)));
}

/** Move to the next region (or the previous, with -1), where the keyboard
 *  last was in it. False when there is nowhere to go. */
export function cycleRegion(dir: 1 | -1): boolean {
  const list = regions();
  const active = document.activeElement;
  const at = list.findIndex((r) => r.contains(active));
  if (at >= 0 && active instanceof HTMLElement) lastIn.set(list[at], active);
  const start = at >= 0 ? at : dir === 1 ? -1 : list.length;
  for (let i = 1; i <= list.length; i++) {
    const next = list[(((start + dir * i) % list.length) + list.length) % list.length];
    if (next === list[at]) break;
    if (tryFocus(lastIn.get(next)) || focusInto(next)) return true;
  }
  return false;
}
