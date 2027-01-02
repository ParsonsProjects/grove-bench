import { describe, it, expect } from 'vitest';
import { keyPressEvents, parseKeyPress, previewKeyAction, type KeyInput } from './preview-keys.js';

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  type: 'keyDown', key: k, control: false, shift: false, alt: false, meta: false, ...mods,
});

describe('previewKeyAction', () => {
  it('reloads with F5 and Ctrl+R, hard reloads with modifiers', () => {
    expect(previewKeyAction(key('F5'))).toEqual({ kind: 'page', command: 'reload' });
    expect(previewKeyAction(key('r', { control: true }))).toEqual({ kind: 'page', command: 'reload' });
    expect(previewKeyAction(key('F5', { control: true }))).toEqual({ kind: 'page', command: 'hardReload' });
    expect(previewKeyAction(key('R', { control: true, shift: true }))).toEqual({ kind: 'page', command: 'hardReload' });
  });

  it('opens DevTools with F12 and Ctrl+Shift+I', () => {
    expect(previewKeyAction(key('F12'))).toEqual({ kind: 'page', command: 'devtools' });
    expect(previewKeyAction(key('I', { control: true, shift: true }))).toEqual({ kind: 'page', command: 'devtools' });
  });

  it('goes back and forward with Alt+arrows', () => {
    expect(previewKeyAction(key('ArrowLeft', { alt: true }))).toEqual({ kind: 'page', command: 'back' });
    expect(previewKeyAction(key('ArrowRight', { alt: true }))).toEqual({ kind: 'page', command: 'forward' });
    expect(previewKeyAction(key('ArrowLeft'))).toBeNull();
  });

  it('focuses the address bar with Ctrl+L and Alt+D', () => {
    expect(previewKeyAction(key('l', { control: true }))).toEqual({ kind: 'focusAddress' });
    expect(previewKeyAction(key('d', { alt: true }))).toEqual({ kind: 'focusAddress' });
  });

  it('finds in the page with Ctrl+F', () => {
    expect(previewKeyAction(key('f', { control: true }))).toEqual({ kind: 'find' });
    expect(previewKeyAction(key('F', { control: true }))).toEqual({ kind: 'find' });
    expect(previewKeyAction(key('а', { control: true, code: 'KeyF' }))).toEqual({ kind: 'find' });
    expect(previewKeyAction(key('f'))).toBeNull();
    expect(previewKeyAction(key('F', { control: true, shift: true }))).toBeNull();
  });

  it("hands Grove's shortcuts back to Grove", () => {
    for (const n of ['1', '2', '3', '4', '5', '6', '7']) expect(previewKeyAction(key(n, { alt: true }))).toEqual({ kind: 'grove' });
    // The threads in the sidebar.
    for (const n of ['1', '5', '9']) {
      expect(previewKeyAction(key(n, { control: true }))).toEqual({ kind: 'grove' });
      expect(previewKeyAction(key(n, { meta: true }))).toEqual({ kind: 'grove' });
    }
    expect(previewKeyAction(key('b', { control: true }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('n', { control: true }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('k', { control: true }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('T', { control: true, shift: true }))).toEqual({ kind: 'grove' });
    // Mode, thinking and effort.
    for (const k of ['m', 't', 'e']) expect(previewKeyAction(key(k, { alt: true }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('A', { control: true, shift: true }))).toEqual({ kind: 'grove' });
    // The next part of the window, or the one before.
    expect(previewKeyAction(key('F6'))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('F6', { shift: true }))).toEqual({ kind: 'grove' });
    // Help.
    expect(previewKeyAction(key('F1'))).toEqual({ kind: 'grove' });
  });

  it('goes by where the key is on other layouts, but not on the number pad', () => {
    expect(previewKeyAction(key('т', { control: true, code: 'KeyN' }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('é', { alt: true, code: 'Digit2' }))).toEqual({ kind: 'grove' });
    expect(previewKeyAction(key('é', { control: true, code: 'Digit2' }))).toEqual({ kind: 'grove' });
    // A layout that moves the letters: by the letter it types.
    expect(previewKeyAction(key('x', { control: true, code: 'KeyB' }))).toBeNull();
    // Alt and digits there type a character by its code.
    expect(previewKeyAction(key('2', { alt: true, code: 'Numpad2' }))).toBeNull();
    expect(previewKeyAction(key('2', { control: true, code: 'Numpad2' }))).toBeNull();
  });

  it('goes by where a letter is on a layout with no Latin ones, and by the letter on one that moves them', () => {
    // Russian.
    expect(previewKeyAction(key('к', { control: true, code: 'KeyR' }))).toEqual({ kind: 'page', command: 'reload' });
    expect(previewKeyAction(key('К', { control: true, shift: true, code: 'KeyR' }))).toEqual({ kind: 'page', command: 'hardReload' });
    expect(previewKeyAction(key('Ш', { control: true, shift: true, code: 'KeyI' }))).toEqual({ kind: 'page', command: 'devtools' });
    expect(previewKeyAction(key('д', { control: true, code: 'KeyL' }))).toEqual({ kind: 'focusAddress' });
    expect(previewKeyAction(key('в', { alt: true, code: 'KeyD' }))).toEqual({ kind: 'focusAddress' });
    // Greek.
    expect(previewKeyAction(key('ρ', { control: true, code: 'KeyR' }))).toEqual({ kind: 'page', command: 'reload' });
    // Dvorak types its r on the O key, and a p on the R key.
    expect(previewKeyAction(key('r', { control: true, code: 'KeyO' }))).toEqual({ kind: 'page', command: 'reload' });
    expect(previewKeyAction(key('p', { control: true, code: 'KeyR' }))).toBeNull();
    // Turkish F has an r elsewhere, and a letter outside ASCII on the R key.
    expect(previewKeyAction(key('ı', { control: true, code: 'KeyR' }))).toBeNull();
    // Typing stays typing.
    expect(previewKeyAction(key('к', { code: 'KeyR' }))).toBeNull();
    expect(previewKeyAction(key('в', { code: 'KeyD' }))).toBeNull();
  });

  it('keeps Ctrl+R in the page', () => {
    expect(previewKeyAction(key('r', { control: true }))).toEqual({ kind: 'page', command: 'reload' });
  });

  it('leaves normal typing and editing keys to the page', () => {
    for (const k of [key('a'), key('c', { control: true }), key('v', { control: true }), key('z', { control: true }), key('8', { alt: true }), key('0', { control: true }), key('1', { control: true, shift: true }), key('Enter')]) {
      expect(previewKeyAction(k)).toBeNull();
    }
  });

  it('ignores key-up events', () => {
    expect(previewKeyAction({ ...key('F5'), type: 'keyUp' })).toBeNull();
  });
});

describe('parseKeyPress', () => {
  it('reads named keys, aliases and single characters', () => {
    expect(parseKeyPress('Escape')).toMatchObject({ label: 'Escape', modifiers: 0, main: { key: 'Escape', code: 'Escape', keyCode: 27 } });
    expect(parseKeyPress('esc').label).toBe('Escape');
    expect(parseKeyPress(' arrowdown ').main).toMatchObject({ key: 'ArrowDown', keyCode: 40 });
    expect(parseKeyPress('Enter').main).toMatchObject({ key: 'Enter', text: '\r' });
    expect(parseKeyPress('Space')).toMatchObject({ label: 'Space', main: { key: ' ', code: 'Space', text: ' ' } });
    expect(parseKeyPress('F12').main).toMatchObject({ key: 'F12', keyCode: 123 });
    expect(parseKeyPress('a').main).toEqual({ key: 'a', code: 'KeyA', keyCode: 65, text: 'a' });
    // A capital on its own is typed with Shift, as on a keyboard.
    expect(parseKeyPress('A')).toMatchObject({ label: 'A', modifiers: 8, main: { key: 'A', code: 'KeyA', keyCode: 65, text: 'A' } });
    expect(parseKeyPress('7').main).toEqual({ key: '7', code: 'Digit7', keyCode: 55, text: '7' });
    expect(parseKeyPress('/').main).toEqual({ key: '/', code: 'Slash', keyCode: 191, text: '/' });
    expect(parseKeyPress('?')).toMatchObject({ label: '?', modifiers: 8, main: { key: '?', code: 'Slash', keyCode: 191, text: '?' } });
    expect(parseKeyPress('é').main).toEqual({ key: 'é', code: '', keyCode: 0, text: 'é' });
  });

  it('reads modifiers in any case and order, and labels them in order', () => {
    const press = parseKeyPress('shift+ctrl+k');
    expect(press.label).toBe('Control+Shift+K');
    expect(press.modifiers).toBe(2 | 8);
    expect(press.modifierKeys.map((m) => m.key)).toEqual(['Control', 'Shift']);
    // A shortcut, so no text is typed.
    expect(press.main).toEqual({ key: 'K', code: 'KeyK', keyCode: 75 });
    expect(parseKeyPress('Shift+a').main).toMatchObject({ key: 'A', text: 'A' });
    expect(parseKeyPress('Cmd+Option+x')).toMatchObject({ label: 'Alt+Meta+X', main: { key: 'x' } });
    expect(parseKeyPress('x').label).toBe('x');
    expect(parseKeyPress('Shift+Tab')).toMatchObject({ label: 'Shift+Tab', modifiers: 8 });
  });

  it('types what Shift gives on a US keyboard', () => {
    expect(parseKeyPress('Shift+/')).toMatchObject({ label: 'Shift+/', modifiers: 8, main: { key: '?', code: 'Slash', text: '?' } });
    expect(parseKeyPress('Shift+1').main).toMatchObject({ key: '!', code: 'Digit1', keyCode: 49, text: '!' });
    expect(parseKeyPress('!')).toMatchObject({ modifiers: 8, main: { key: '!', code: 'Digit1' } });
    expect(parseKeyPress('Control+A')).toMatchObject({ label: 'Control+A', modifiers: 2, main: { key: 'a' } });
  });

  it('reads the plus key itself', () => {
    expect(parseKeyPress('+').main).toMatchObject({ key: '+', text: '+' });
    // + takes Shift on a US keyboard (Shift+=).
    expect(parseKeyPress('Control++')).toMatchObject({ label: 'Control++', modifiers: 2 | 8, main: { key: '+', code: 'Equal' } });
  });

  it('explains what it cannot read', () => {
    expect(() => parseKeyPress('')).toThrow('No key given.');
    expect(() => parseKeyPress('Control+')).toThrow('has no key after the modifiers');
    expect(() => parseKeyPress('Hyper+a')).toThrow('"Hyper" isn\'t a modifier.');
    expect(() => parseKeyPress('Foo')).toThrow('Unknown key "Foo". Use a key name');
    expect(() => parseKeyPress('F13')).toThrow('Unknown key "F13"');
  });
});

describe('keyPressEvents', () => {
  it('types a character with keyDown and its text', () => {
    expect(keyPressEvents(parseKeyPress('x'))).toEqual([
      { type: 'keyDown', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88, modifiers: 0, text: 'x', unmodifiedText: 'x' },
      { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88, modifiers: 0 },
    ]);
  });

  it('holds modifiers around a shortcut, sent as rawKeyDown', () => {
    const events = keyPressEvents(parseKeyPress('Control+Shift+a'));
    expect(events.map((e) => [e.type, e.key, e.modifiers])).toEqual([
      ['rawKeyDown', 'Control', 2],
      ['rawKeyDown', 'Shift', 10],
      ['rawKeyDown', 'A', 10],
      ['keyUp', 'A', 10],
      ['keyUp', 'Shift', 2],
      ['keyUp', 'Control', 0],
    ]);
    expect(events[0]).toMatchObject({ code: 'ControlLeft', windowsVirtualKeyCode: 17, location: 1 });
    expect(events.some((e) => 'text' in e)).toBe(false);
  });

  it('sends a non-typing key as rawKeyDown', () => {
    expect(keyPressEvents(parseKeyPress('Escape')).map((e) => e.type)).toEqual(['rawKeyDown', 'keyUp']);
  });
});
