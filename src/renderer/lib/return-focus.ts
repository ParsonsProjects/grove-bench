import { tick } from 'svelte';
import { store } from '../stores/sessions.svelte.js';

/** Nothing has the keyboard: what had it left the page, or was disabled
 *  (Chromium names a disabled button as the active element until it next draws). */
export function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.matches(':disabled');
}

/** Give the keyboard back to what had it before a panel opened, or to the
 *  open thread's message box when that is gone or hidden. */
export function returnFocus(to: Element | null): void {
  if (to instanceof HTMLElement && to !== document.body && to.isConnected) to.focus({ preventScroll: true });
  if (focusLost() && store.activeSessionId) store.messageBoxFocus = store.activeSessionId;
}

type Candidate = () => Element | null | undefined;

function focusFirst(candidates: Candidate[]): boolean {
  for (const find of candidates) {
    const el = find();
    if (!(el instanceof HTMLElement) || !el.isConnected || el.matches(':disabled')) continue;
    el.focus();
    if (document.activeElement === el) return true;
  }
  return false;
}

/** After a control has gone (its row was closed, its button gave way to
 *  another): once the page is updated, put the keyboard on the first of these
 *  that can take it, or else in the open thread's message box. Does nothing
 *  if something still has the keyboard, so it is safe to call after any
 *  action, also one made with the mouse. */
export async function keepFocus(...candidates: Candidate[]): Promise<void> {
  await tick();
  if (focusLost() && !focusFirst(candidates)) returnFocus(null);
}

/** Once the page is updated, move the keyboard to the first of these that can
 *  take it, wherever it is now. For content that swaps inside a dialog, whose
 *  focus trap has already sent it to the dialog's first control. */
export async function moveFocus(...candidates: Candidate[]): Promise<void> {
  await tick();
  focusFirst(candidates);
}

/** How often a key or the mouse was pressed, to tell whether the user went on
 *  to something else while an action ran. */
let presses = 0;
for (const type of ['keydown', 'pointerdown']) {
  window.addEventListener(type, (e) => { if (!(e instanceof KeyboardEvent && e.repeat)) presses++; }, true);
}

/** Call it to start watching: what it returns says whether nothing was
 *  pressed in Grove since. */
export function notPressedSince(): () => boolean {
  const at = presses;
  return () => presses === at;
}

/** For an action that takes a while: call it as the action starts, and what
 *  it returns once done, as `moveFocus`. If the user pressed something in
 *  between, the keyboard stays where they took it, unless it was lost. */
export function focusWhenDone(): (...candidates: Candidate[]) => Promise<void> {
  const untouched = notPressedSince();
  return (...candidates) => (untouched() ? moveFocus(...candidates) : keepFocus(...candidates));
}

/** Put the keyboard in a thread's message box, once it shows. */
export function focusMessageBox(sessionId: string | null = store.activeSessionId): void {
  if (sessionId) store.messageBoxFocus = sessionId;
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
}
