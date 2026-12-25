import { tick } from 'svelte';
import { store } from '../stores/sessions.svelte.js';

/** Nothing has the keyboard: what had it left the page. */
export function focusLost(): boolean {
  return !document.activeElement || document.activeElement === document.body;
}

/** Give the keyboard back to what had it before a panel opened, or to the
 *  open thread's message box when that is gone or hidden. */
export function returnFocus(to: Element | null): void {
  if (to instanceof HTMLElement && to !== document.body && to.isConnected) to.focus({ preventScroll: true });
  if (focusLost() && store.activeSessionId) store.messageBoxFocus = store.activeSessionId;
}

/** The keyboard while a drawer (Bookmarks, Follow-ups) is open. One per
 *  drawer, for the app's life: the drawer mounts again whenever it moves to
 *  the thread you switch to, and that leaves the keyboard where it is. */
export class DrawerFocus {
  /** The opening (dock.svelte: nextOpening) it last took the keyboard for. */
  private opening = 0;
  private returnTo: Element | null = null;

  /** Focus the drawer as it opens, so Esc and the arrow keys work on it. */
  take(list: HTMLElement, opening: number): void {
    if (opening === this.opening) return;
    this.opening = opening;
    this.returnTo = document.activeElement;
    list.focus({ preventScroll: true });
  }

  /** The drawer went, or moved: closed with the keyboard in it, give it back. */
  async giveBack(isOpen: () => boolean): Promise<void> {
    await tick();
    if (this.returnTo && !isOpen() && focusLost()) returnFocus(this.returnTo);
  }

  /** The drawer closes to open a thread: that takes the keyboard instead. */
  goTo(sessionId: string): void {
    this.returnTo = null;
    store.messageBoxFocus = sessionId;
  }

  /** The button or box with the keyboard may have gone with a change to the
   *  list: keep the keyboard in the drawer, so Esc still closes it. */
  async keep(list: HTMLElement | null, last: Element | null): Promise<void> {
    await tick();
    if (last && !last.isConnected && focusLost()) list?.focus({ preventScroll: true });
  }
}
