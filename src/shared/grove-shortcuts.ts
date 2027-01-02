/**
 * Grove shortcuts that work anywhere in the window (keydown listeners on
 * `window`). Your Preview page swallows keys while it has focus, so the main
 * process hands these back to Grove.
 *
 * Keep this in step with the handlers: keyboard-shortcuts.ts (Alt+1..7, a
 * test checks it), Sidebar.svelte (Ctrl+1..9, checked there too),
 * StatusBar.svelte (Alt+M/T/E), TitleBar.svelte (F1, Help) and App.svelte
 * (Ctrl+B, Ctrl+G, Ctrl+K, Ctrl+N, Ctrl+Shift+T, Ctrl+Shift+A, Ctrl+,, F6).
 * Ctrl+R is left out on purpose: in the page it reloads, like a browser. So
 * is Ctrl+F, which finds in the page there.
 */

export interface ShortcutKey {
  /** Lower-case `KeyboardEvent.key`. */
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export const GROVE_WINDOW_SHORTCUTS: readonly ShortcutKey[] = [
  ...['1', '2', '3', '4', '5', '6', '7'].map((key) => ({ key, alt: true })),
  ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((key) => ({ key, ctrl: true })),
  { key: 'm', alt: true },
  { key: 't', alt: true },
  { key: 'e', alt: true },
  { key: 'b', ctrl: true },
  { key: 'g', ctrl: true },
  { key: 'k', ctrl: true },
  { key: 'n', ctrl: true },
  { key: ',', ctrl: true },
  { key: 't', ctrl: true, shift: true },
  { key: 'a', ctrl: true, shift: true },
  { key: 'f1' },
  { key: 'f6' },
  { key: 'f6', shift: true },
];

/** `ctrl` covers Cmd too. `code` is the key's place, for the layouts that type
 *  something else there, as matchesKey, parseTabShortcut and
 *  parseThreadShortcut (renderer/lib/keyboard-shortcuts.ts) read them:
 *  letters and the comma on one with no Latin ones (Russian, Greek), and
 *  digits on AZERTY. */
export function isGroveWindowShortcut(input: { key: string; code?: string; ctrl: boolean; shift: boolean; alt: boolean }): boolean {
  // Alt and digits on the number pad type a character by its code.
  if (input.code?.startsWith('Numpad')) return false;
  const key = input.key.toLowerCase();
  const place = key.length === 1 && key > '\u007f' ? input.code : undefined;
  const letter = place === 'Comma' ? ',' : /^Key([A-Z])$/.exec(place ?? '')?.[1].toLowerCase();
  const digit = /^Digit(\d)$/.exec(input.code ?? '')?.[1];
  return GROVE_WINDOW_SHORTCUTS.some((s) =>
    (s.key === key || s.key === letter || s.key === digit)
    && !!s.ctrl === input.ctrl && !!s.shift === input.shift && !!s.alt === input.alt);
}
