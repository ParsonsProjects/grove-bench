/**
 * Keys in the Preview pages. Your page: shortcuts pressed while it has
 * focus. The page swallows keys, so browser keys are handled here and
 * Grove's own shortcuts are sent back to the Grove window. The agent's page:
 * the keys preview_press_key sends, as DevTools protocol key events.
 */
import { isGroveWindowShortcut } from '../shared/grove-shortcuts.js';

export interface KeyInput {
  type: string;
  key: string;
  /** The key's place, for other layouts. */
  code?: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

export type PreviewKeyAction =
  | { kind: 'page'; command: 'reload' | 'hardReload' | 'devtools' | 'back' | 'forward' }
  | { kind: 'focusAddress' }
  | { kind: 'find' }
  /** A Grove shortcut: replay it in the Grove window. */
  | { kind: 'grove' };

export function previewKeyAction(input: KeyInput): PreviewKeyAction | null {
  if (input.type !== 'keyDown') return null;
  const ctrl = input.control || input.meta;
  const { key, shift, alt } = input;
  // A layout with no Latin letters (Russian, Greek) goes by where the key is.
  // One that moves them (Dvorak, Turkish F) goes by the letter it types.
  const place = /^[^\p{ASCII}\p{Script=Latin}]$/u.test(key) ? /^Key([A-Z])$/.exec(input.code ?? '')?.[1] : undefined;
  const lower = (place ?? key).toLowerCase();

  if (key === 'F5') return { kind: 'page', command: ctrl || shift ? 'hardReload' : 'reload' };
  if (ctrl && !alt && lower === 'r') return { kind: 'page', command: shift ? 'hardReload' : 'reload' };
  if (key === 'F12' || (ctrl && shift && lower === 'i')) return { kind: 'page', command: 'devtools' };
  if (alt && !ctrl && key === 'ArrowLeft') return { kind: 'page', command: 'back' };
  if (alt && !ctrl && key === 'ArrowRight') return { kind: 'page', command: 'forward' };
  if ((ctrl && !alt && !shift && lower === 'l') || (alt && !ctrl && lower === 'd')) return { kind: 'focusAddress' };
  if (ctrl && !alt && !shift && lower === 'f') return { kind: 'find' };

  if (isGroveWindowShortcut({ key, code: input.code, ctrl, shift, alt })) return { kind: 'grove' };
  return null;
}

// ─── Keys the agent presses (preview_press_key) ───

interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  /** 1 for the left-hand modifier keys. */
  location?: number;
}

/** A key press as DevTools protocol key events need it. */
export interface KeyPress {
  /** How the result names it: "Control+Shift+A". */
  label: string;
  /** Input.dispatchKeyEvent's bitmask: Alt 1, Control 2, Meta 4, Shift 8. */
  modifiers: number;
  modifierKeys: KeyDef[];
  main: KeyDef;
}

const MODIFIERS: Record<string, { name: string; bit: number; def: KeyDef }> = {
  alt: { name: 'Alt', bit: 1, def: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1 } },
  control: { name: 'Control', bit: 2, def: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1 } },
  meta: { name: 'Meta', bit: 4, def: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1 } },
  shift: { name: 'Shift', bit: 8, def: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 } },
};

const MODIFIER_ALIASES: Record<string, string> = {
  ctrl: 'control', control: 'control', shift: 'shift', alt: 'alt', option: 'alt',
  meta: 'meta', cmd: 'meta', command: 'meta', win: 'meta', windows: 'meta', super: 'meta',
};

const NAMED_KEYS: Record<string, KeyDef> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  contextmenu: { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 },
};

const KEY_ALIASES: Record<string, string> = {
  return: 'enter', esc: 'escape', del: 'delete', ins: 'insert', spacebar: 'space',
  left: 'arrowleft', up: 'arrowup', right: 'arrowright', down: 'arrowdown',
  pgup: 'pageup', pgdn: 'pagedown', menu: 'contextmenu',
};

/** US layout punctuation: the physical key and its Windows key code. */
const PUNCTUATION: Record<string, [code: string, keyCode: number]> = {
  ';': ['Semicolon', 186], '=': ['Equal', 187], ',': ['Comma', 188], '-': ['Minus', 189], '.': ['Period', 190],
  '/': ['Slash', 191], '`': ['Backquote', 192], '[': ['BracketLeft', 219], '\\': ['Backslash', 220],
  ']': ['BracketRight', 221], '\'': ['Quote', 222],
};

/** US layout: what each digit and punctuation key types with Shift. */
const SHIFTED: Record<string, string> = {
  '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
  ';': ':', '=': '+', ',': '<', '-': '_', '.': '>', '/': '?', '`': '~', '[': '{', '\\': '|', ']': '}', '\'': '"',
};
const UNSHIFTED: Record<string, string> = Object.fromEntries(Object.entries(SHIFTED).map(([plain, shifted]) => [shifted, plain]));

const KEY_HELP = 'Use a key name (Enter, Escape, Tab, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown, Space, F1 to F12) or a single character, with any modifiers first, joined by "+": Control+A, Shift+Tab.';

/**
 * The key for `name`, as a US keyboard sends it. A character that takes
 * Shift there (?, !, a capital letter typed on its own) comes back with
 * `needsShift`, so the press holds Shift as a real one would. A capital
 * letter in a shortcut (Control+A) is just the letter, as menus write it.
 */
function keyDef(name: string, shift: boolean, shortcut: boolean): (KeyDef & { needsShift?: boolean }) | null {
  const lower = name.toLowerCase();
  const named = NAMED_KEYS[KEY_ALIASES[lower] ?? lower];
  if (named) return named;
  const fn = /^f([1-9]|1[0-2])$/.exec(lower);
  if (fn) return { key: `F${fn[1]}`, code: `F${fn[1]}`, keyCode: 111 + Number(fn[1]) };
  if ([...name].length !== 1) return null;
  if (/^[a-z]$/i.test(name)) {
    const needsShift = !shift && !shortcut && name !== lower;
    const key = shift || needsShift ? name.toUpperCase() : lower;
    return { key, code: `Key${name.toUpperCase()}`, keyCode: name.toUpperCase().charCodeAt(0), text: key, ...(needsShift ? { needsShift } : {}) };
  }
  const unshifted = UNSHIFTED[name];
  if (unshifted) return { ...keyDef(unshifted, true, shortcut)!, needsShift: true };
  const typed = shift ? SHIFTED[name] ?? name : name;
  if (/^\d$/.test(name)) return { key: typed, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: typed };
  const punct = PUNCTUATION[name];
  if (punct) return { key: typed, code: punct[0], keyCode: punct[1], text: typed };
  // Any other character (é, €): the page sees the character, with no key code.
  return { key: name, code: '', keyCode: 0, text: name };
}

/** Read "Control+Shift+A", "Escape" or "a". Throws with a readable reason. */
export function parseKeyPress(input: string): KeyPress {
  const trimmed = input.trim();
  if (!trimmed) throw new Error(`No key given. ${KEY_HELP}`);
  // "+" itself, alone or after modifiers ("Control++").
  const plusKey = trimmed.endsWith('+') && (trimmed === '+' || trimmed.endsWith('++'));
  const parts = (plusKey ? trimmed.slice(0, -1) : trimmed).split('+').map((p) => p.trim());
  const keyName = plusKey ? '+' : parts.pop() ?? '';
  if (plusKey) parts.pop();
  if (!keyName) throw new Error(`"${input}" has no key after the modifiers. ${KEY_HELP}`);

  const mods = new Set<string>();
  for (const part of parts) {
    const mod = MODIFIER_ALIASES[part.toLowerCase()];
    if (!mod) throw new Error(`"${part}" isn't a modifier. Use Control, Shift, Alt or Meta, joined by "+".`);
    mods.add(mod);
  }
  // Control, Alt and Meta make a shortcut, not typing.
  const types = !mods.has('control') && !mods.has('alt') && !mods.has('meta');
  const found = keyDef(keyName, mods.has('shift'), !types);
  if (!found) throw new Error(`Unknown key "${keyName}". ${KEY_HELP}`);
  const { needsShift, ...def } = found;
  // The label names the modifiers asked for: "?" rather than "Shift+?".
  const named = ['control', 'alt', 'shift', 'meta'].filter((m) => mods.has(m));
  if (needsShift) mods.add('shift');
  const ordered = ['control', 'alt', 'shift', 'meta'].filter((m) => mods.has(m));

  const main: KeyDef = { ...def };
  if (!types) delete main.text;
  // Letters with modifiers are written as capitals, as menus show them.
  // Other characters are named as given ("Shift+/" rather than "Shift+?").
  const keyLabel = def.key === ' ' ? 'Space'
    : /^[a-z]$/i.test(keyName) ? (named.length > 0 ? keyName.toUpperCase() : def.key)
    : [...keyName].length === 1 ? keyName : def.key;
  return {
    label: [...named.map((m) => MODIFIERS[m].name), keyLabel].join('+'),
    modifiers: ordered.reduce((bits, m) => bits | MODIFIERS[m].bit, 0),
    modifierKeys: ordered.map((m) => MODIFIERS[m].def),
    main,
  };
}

/** The Input.dispatchKeyEvent calls for a press, in order: modifiers down,
 *  the key down and up, modifiers up. A key that types sends keyDown with
 *  its text; the rest send rawKeyDown, which is how Chromium tells them
 *  apart (so Control+A selects all). */
export function keyPressEvents(press: KeyPress): Array<Record<string, unknown>> {
  const event = (type: string, def: KeyDef, modifiers: number): Record<string, unknown> => ({
    type,
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
    modifiers,
    ...(def.location ? { location: def.location } : {}),
    ...(type === 'keyDown' && def.text ? { text: def.text, unmodifiedText: def.text } : {}),
  });
  const events: Array<Record<string, unknown>> = [];
  let held = 0;
  for (const def of press.modifierKeys) {
    held |= MODIFIERS[def.key.toLowerCase()].bit;
    events.push(event('rawKeyDown', def, held));
  }
  events.push(event(press.main.text ? 'keyDown' : 'rawKeyDown', press.main, press.modifiers));
  events.push(event('keyUp', press.main, press.modifiers));
  for (const def of [...press.modifierKeys].reverse()) {
    held &= ~MODIFIERS[def.key.toLowerCase()].bit;
    events.push(event('keyUp', def, held));
  }
  return events;
}
