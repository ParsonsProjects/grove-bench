import { store } from '../stores/sessions.svelte.js';

/**
 * Which thread you can see: the open one, while the window is in front.
 * Main says when it comes and goes (App.svelte): the page's own focus also
 * goes to the page in the Preview tab.
 */
let away = false;
/** The open thread, when its news came while you were away. */
let missed: string | null = null;

/** The window went behind another app, or was minimised or hidden. */
export function windowLeft(): void {
  away = true;
}

/** It is in front again: the thread it shows is looked at. */
export function windowBack(): void {
  away = false;
  if (missed !== null && missed === store.activeSessionId) store.clearNeedsAttention(missed);
  missed = null;
}

export function threadInView(): string | null {
  return away ? null : store.activeSessionId;
}

/** Something new in a thread: unread, unless you can see it. The open one is
 *  read again as you come back, but not if you marked it unread yourself. */
export function markNews(id: string): void {
  if (id === threadInView() || store.needsAttention[id]) return;
  store.markNeedsAttention(id);
  if (id === store.activeSessionId) missed = id;
}
