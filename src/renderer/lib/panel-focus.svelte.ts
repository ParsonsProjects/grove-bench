import { untrack } from 'svelte';
import { keepFocus } from './return-focus.js';

/**
 * Keep the keyboard in a panel as what it shows changes by itself: a merge
 * went through and its button gave way to the next step, a page went back as
 * far as it can and Back greyed. Call it as the component is set up.
 * `changes` reads what the panel's controls depend on. When one of those
 * changes and the control with the keyboard went (or was disabled), the first
 * of `candidates`, told what had it, takes it. Nothing moves when the
 * keyboard was elsewhere.
 */
export function keepPanelFocus(
  panel: () => Element | null | undefined,
  changes: () => unknown,
  ...candidates: Array<(was: Element) => Element | null | undefined>
): void {
  let was: Element | null = null;
  // Before the page is updated: after it, there is no telling where it was.
  $effect.pre(() => {
    changes();
    const at = document.activeElement;
    was = untrack(() => panel()?.contains(at)) ? at : null;
  });
  $effect(() => {
    changes();
    const had = was;
    if (!had) return;
    // The browser takes it from a disabled button only when it next draws.
    if (had instanceof HTMLButtonElement && had.disabled) had.blur();
    void keepFocus(...candidates.map((find) => () => find(had)));
  });
}
