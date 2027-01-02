export type WorkspaceTab = 'activity' | 'changes' | 'checkpoints' | 'plan' | 'terminal' | 'preview' | 'pr' | 'files';

export const TAB_BY_KEY: Record<string, WorkspaceTab> = {
  '1': 'activity',
  '2': 'changes',
  '3': 'checkpoints',
  '4': 'terminal',
  '5': 'preview',
  '6': 'pr',
  '7': 'files',
};

/**
 * Whether a key press is the letter `letter`, or a comma (Ctrl+, for
 * Settings), whatever Caps Lock and Shift do to a letter's case. A layout with no Latin letters (Russian, Greek) goes by where
 * the key is instead; one that only moves them (AZERTY, Dvorak) goes by the
 * letter it types.
 */
export function matchesKey(e: { key: string; code?: string }, letter: string): boolean {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase() === letter;
  if (e.key === letter) return true;
  return e.key.length === 1 && e.key > '\u007f' && e.code === (letter === ',' ? 'Comma' : `Key${letter.toUpperCase()}`);
}

/**
 * Map an Alt+<n> keyboard event to the workspace tab it selects, or null if the
 * event isn't a tab shortcut. Pure so the tab-switch wiring can be unit-tested
 * without mounting a component.
 *
 * AZERTY types a digit only with Shift, so the key's place counts too. The
 * number pad doesn't: there, Alt and digits type a character by its code.
 */
export function parseTabShortcut(e: { altKey: boolean; key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): WorkspaceTab | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.code?.startsWith('Numpad')) return null;
  const digit = e.shiftKey ? undefined : /^Digit(\d)$/.exec(e.code ?? '')?.[1];
  return TAB_BY_KEY[e.key] ?? (digit ? TAB_BY_KEY[digit] : undefined) ?? null;
}

/**
 * The number of the thread Ctrl+1 to Ctrl+9 opens (Cmd too), or null for
 * another key. Digits are read as for the tabs above: by place too, and not
 * from the number pad.
 */
export function parseThreadShortcut(e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }): number | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code?.startsWith('Numpad')) return null;
  const digit = /^\d$/.test(e.key) ? e.key : /^Digit(\d)$/.exec(e.code ?? '')?.[1];
  return Number(digit) || null;
}

/** Ctrl+F (Cmd too). */
export function isFindKey(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchesKey(e, 'f');
}

/** The panel with a find of its own (data-find) that the keyboard is in, or
 *  in the tabs and switches over it beside the chat. */
export function findPanel(): Element | null {
  const at = document.activeElement;
  return at?.closest('[data-find]') ?? at?.closest('[data-dock="work"]')?.querySelector('[data-find]') ?? null;
}

/** Whether Ctrl+F is for `panel`: the keyboard is there, or it covers the
 *  chat, which has it otherwise. */
export function findIsFor(e: KeyboardEvent, panel: Element | null | undefined, chatShown: boolean): boolean {
  if (!panel || !isFindKey(e) || modalOpen()) return false;
  return !chatShown || findPanel() === panel;
}

/** How many dialogs are open over the page, not counting one on its way out. */
export function modalCount(): number {
  return [...document.querySelectorAll('[aria-modal="true"]:not([data-state="closed"])')]
    .filter((el) => el.checkVisibility?.() ?? true).length;
}

/** A dialog is over the page. Shortcuts that act on the page (or open
 *  something else over it) wait: the user can't see what they would do. */
export function modalOpen(): boolean {
  return modalCount() > 0;
}
