import { tick } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import { modalOpen } from './keyboard-shortcuts.js';
import { focusLost, returnFocus } from './return-focus.js';

/**
 * How long a toast stays, and where the keyboard goes when it leaves. Attach
 * it to the toast's outer element.
 *
 * The time stands still while the pointer or the keyboard is on the toast,
 * and starts again in full once both have left: F6 to it and its buttons
 * wait for you. So does it while the window is minimised or in the tray, where
 * nobody can read it. A press on one of its buttons ends the toast, so the keyboard
 * goes back to where it came from first; what the button opens (Settings, a
 * thread) can then take it, and give it back there when it closes.
 *
 * `ms` null is a toast that stays until it's answered: only the keyboard is
 * looked after.
 */
export function toastTimer(ms: number | null, dismiss: () => void): Attachment<HTMLElement> {
  return (el) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Asked of the page, not assumed false: a new message in the same toast
    // attaches this again, maybe under the pointer or with focus in it.
    let hovered = el.matches(':hover');
    let focused = el.contains(document.activeElement);
    /** What had the keyboard before the toast. */
    let from: Element | null = null;

    function run() {
      clearTimeout(timer);
      if (ms !== null && !hovered && !focused && !document.hidden) timer = setTimeout(dismiss, ms);
    }

    const enter = () => { hovered = true; run(); };
    const leave = () => { hovered = false; run(); };
    const focusIn = (e: FocusEvent) => {
      if (focused) return;
      focused = true;
      from = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      run();
    };
    const focusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
      // Told from a button removed with the keyboard on it by looking again
      // once that is over: a toast on its way out still has it to give back.
      queueMicrotask(() => {
        if (!el.isConnected || el.contains(document.activeElement)) return;
        focused = false;
        run();
      });
    };
    // Before the button's own action (capture).
    const click = (e: MouseEvent) => {
      if (!focused || !(e.target instanceof Element) || !e.target.closest('button')) return;
      if (from) returnFocus(from);
      // Pressed with the mouse and nothing had the keyboard: leave it so.
      else if (e.detail > 0) focused = false;
    };

    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('focusin', focusIn);
    el.addEventListener('focusout', focusOut);
    el.addEventListener('click', click, true);
    document.addEventListener('visibilitychange', run);
    run();

    return () => {
      clearTimeout(timer);
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('focusin', focusIn);
      el.removeEventListener('focusout', focusOut);
      el.removeEventListener('click', click, true);
      document.removeEventListener('visibilitychange', run);
      // It went some other way with the keyboard in it (its thread was opened).
      if (focused) void tick().then(() => { if (focusLost() && !modalOpen()) returnFocus(from); });
    };
  };
}
