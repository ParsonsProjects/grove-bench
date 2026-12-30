import { modalOpen } from './keyboard-shortcuts.js';

/** How long Ctrl is held before it counts, so Ctrl+C and the like don't
 *  flash what it shows. */
export const HOLD_MS = 400;

/** What tells of a Ctrl let go of (or used for something else, or a dialog
 *  opening) when no key does. Listened to only while Ctrl is down. */
const WATCHED = ['pointermove', 'pointerdown', 'wheel', 'focusin'] as const;

/**
 * Calls `change` with true once Ctrl (or Cmd) has been held on its own for a
 * moment, and with false when it is let go of, another key is pressed, the
 * window loses the keyboard or a dialog opens. The release can go unseen
 * (Ctrl+Alt+Del), so a later event that says Ctrl is up ends it too.
 *
 * Returns what stops watching.
 */
export function watchHeldCtrl(change: (held: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let down = false;
  let told = false;

  function tell(held: boolean) {
    if (told === held) return;
    told = held;
    change(held);
  }

  function start() {
    down = true;
    for (const type of WATCHED) window.addEventListener(type, onOther, { capture: true, passive: true });
    timer = setTimeout(() => { if (modalOpen()) end(); else tell(true); }, HOLD_MS);
  }

  function end() {
    if (!down) return;
    down = false;
    clearTimeout(timer);
    for (const type of WATCHED) window.removeEventListener(type, onOther, true);
    tell(false);
  }

  function onKeydown(e: KeyboardEvent) {
    const alone = !e.altKey && !e.shiftKey && ((e.key === 'Control' && !e.metaKey) || (e.key === 'Meta' && !e.ctrlKey));
    // Still held. After another key ended it, it takes a new press.
    if (alone && e.repeat) return;
    end();
    if (alone && !modalOpen()) start();
  }

  function onKeyup(e: KeyboardEvent) {
    if (e.key === 'Control' || e.key === 'Meta' || !(e.ctrlKey || e.metaKey)) end();
  }

  function onOther(e: Event) {
    // A dialog takes the keyboard as it opens.
    if (e.type === 'focusin') {
      if (modalOpen()) end();
      return;
    }
    // A click or the wheel with Ctrl is something else (a new tab, zoom).
    if (e.type !== 'pointermove' || !(e instanceof MouseEvent) || !(e.ctrlKey || e.metaKey)) end();
  }

  // Before anything else, as the terminal keeps the keys it takes to itself.
  window.addEventListener('keydown', onKeydown, true);
  window.addEventListener('keyup', onKeyup, true);
  window.addEventListener('blur', end);
  return () => {
    end();
    window.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('keyup', onKeyup, true);
    window.removeEventListener('blur', end);
  };
}
