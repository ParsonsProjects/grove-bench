import { afterEach, describe, it, expect } from 'vitest';
import { matchesKey, modalCount, modalOpen, parseTabShortcut, parseThreadShortcut, TAB_BY_KEY } from './keyboard-shortcuts.js';
import { isGroveWindowShortcut } from '../../shared/grove-shortcuts.js';

describe('parseTabShortcut', () => {
  it('maps Alt+1..7 to the corresponding tab', () => {
    expect(parseTabShortcut({ altKey: true, key: '1' })).toBe('activity');
    expect(parseTabShortcut({ altKey: true, key: '2' })).toBe('changes');
    expect(parseTabShortcut({ altKey: true, key: '3' })).toBe('checkpoints');
    expect(parseTabShortcut({ altKey: true, key: '4' })).toBe('terminal');
    expect(parseTabShortcut({ altKey: true, key: '5' })).toBe('preview');
    expect(parseTabShortcut({ altKey: true, key: '6' })).toBe('pr');
    expect(parseTabShortcut({ altKey: true, key: '7' })).toBe('files');
  });

  it('returns null without the Alt modifier', () => {
    expect(parseTabShortcut({ altKey: false, key: '1' })).toBeNull();
  });

  it('returns null for unrelated keys', () => {
    expect(parseTabShortcut({ altKey: true, key: '8' })).toBeNull();
    expect(parseTabShortcut({ altKey: true, key: 'a' })).toBeNull();
  });

  it('goes by the key on a layout that types digits with Shift (AZERTY)', () => {
    expect(parseTabShortcut({ altKey: true, key: 'é', code: 'Digit2' })).toBe('changes');
    expect(parseTabShortcut({ altKey: true, shiftKey: true, key: '2', code: 'Digit2' })).toBe('changes');
  });

  it('leaves Alt codes on the number pad, and AltGr, alone', () => {
    expect(parseTabShortcut({ altKey: true, key: '2', code: 'Numpad2' })).toBeNull();
    expect(parseTabShortcut({ altKey: true, ctrlKey: true, key: '2', code: 'Digit2' })).toBeNull();
    expect(parseTabShortcut({ altKey: true, shiftKey: true, key: '@', code: 'Digit2' })).toBeNull();
  });
});

describe('parseThreadShortcut', () => {
  it('maps Ctrl+1..9, and Cmd, to the thread by number', () => {
    for (let n = 1; n <= 9; n++) {
      expect(parseThreadShortcut({ ctrlKey: true, key: String(n), code: `Digit${n}` })).toBe(n);
      expect(parseThreadShortcut({ metaKey: true, key: String(n) })).toBe(n);
    }
  });

  it('returns null for other keys, and without Ctrl alone', () => {
    expect(parseThreadShortcut({ ctrlKey: true, key: '0', code: 'Digit0' })).toBeNull();
    expect(parseThreadShortcut({ ctrlKey: true, key: 'a', code: 'KeyA' })).toBeNull();
    expect(parseThreadShortcut({ ctrlKey: true, key: 'F1', code: 'F1' })).toBeNull();
    expect(parseThreadShortcut({ key: '1' })).toBeNull();
    expect(parseThreadShortcut({ ctrlKey: true, shiftKey: true, key: '1' })).toBeNull();
    // AltGr, which types a character.
    expect(parseThreadShortcut({ ctrlKey: true, altKey: true, key: '2', code: 'Digit2' })).toBeNull();
  });

  it('goes by the key on AZERTY, and leaves the number pad alone', () => {
    expect(parseThreadShortcut({ ctrlKey: true, key: 'é', code: 'Digit2' })).toBe(2);
    expect(parseThreadShortcut({ ctrlKey: true, key: '2', code: 'Numpad2' })).toBeNull();
  });
});

describe('matchesKey', () => {
  it('ignores case, so Caps Lock changes nothing', () => {
    expect(matchesKey({ key: 'r', code: 'KeyR' }, 'r')).toBe(true);
    expect(matchesKey({ key: 'R', code: 'KeyR' }, 'r')).toBe(true);
  });

  it('goes by the letter typed where a layout moves the letters (Dvorak)', () => {
    expect(matchesKey({ key: 'p', code: 'KeyR' }, 'r')).toBe(false);
    expect(matchesKey({ key: 'r', code: 'KeyO' }, 'r')).toBe(true);
  });

  it('goes by the key where a layout has no Latin letters', () => {
    expect(matchesKey({ key: 'к', code: 'KeyR' }, 'r')).toBe(true);
    expect(matchesKey({ key: 'к', code: 'KeyR' }, 'b')).toBe(false);
  });

  it('finds the comma by its key there too, and by what it types elsewhere', () => {
    expect(matchesKey({ key: ',', code: 'Comma' }, ',')).toBe(true);
    expect(matchesKey({ key: 'б', code: 'Comma' }, ',')).toBe(true);
    expect(matchesKey({ key: ',', code: 'KeyW' }, ',')).toBe(true);
    expect(matchesKey({ key: 'w', code: 'Comma' }, ',')).toBe(false);
    expect(matchesKey({ key: ';', code: 'Comma' }, ',')).toBe(false);
    expect(matchesKey({ key: 'к', code: 'KeyR' }, ',')).toBe(false);
  });

  it('does not take a named key or punctuation for a letter', () => {
    expect(matchesKey({ key: 'Process', code: 'KeyR' }, 'r')).toBe(false);
    expect(matchesKey({ key: ';', code: 'KeyR' }, 'r')).toBe(false);
  });
});

describe('modalCount', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('counts dialogs over the page, but not popovers or one closing', () => {
    expect(modalOpen()).toBe(false);
    document.body.innerHTML = '<div role="dialog"></div><div role="dialog" aria-modal="true" data-state="closed"></div>';
    expect(modalOpen()).toBe(false);
    document.body.innerHTML = '<div role="dialog" aria-modal="true" data-state="open"></div><div role="dialog" aria-modal="true"></div>';
    expect(modalCount()).toBe(2);
  });
});

describe('tab shortcuts inside the Preview page', () => {
  it('are all handed back to Grove, so a new tab key also works there', () => {
    for (const key of Object.keys(TAB_BY_KEY)) {
      expect(isGroveWindowShortcut({ key, ctrl: false, shift: false, alt: true })).toBe(true);
    }
  });
});

describe('thread shortcuts inside the Preview page', () => {
  it('are handed back to Grove, those keys and no others', () => {
    for (const key of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      const taken = parseThreadShortcut({ key, ctrlKey: true }) !== null;
      expect(isGroveWindowShortcut({ key, ctrl: true, shift: false, alt: false })).toBe(taken);
    }
    expect(isGroveWindowShortcut({ key: 'é', code: 'Digit2', ctrl: true, shift: false, alt: false })).toBe(true);
    expect(isGroveWindowShortcut({ key: '1', ctrl: true, shift: true, alt: false })).toBe(false);
  });
});

describe('Settings shortcut inside the Preview page', () => {
  it('is handed back to Grove', () => {
    expect(isGroveWindowShortcut({ key: ',', ctrl: true, shift: false, alt: false })).toBe(true);
    expect(isGroveWindowShortcut({ key: 'б', code: 'Comma', ctrl: true, shift: false, alt: false })).toBe(true);
  });
});

describe('Ctrl+K inside the Preview page', () => {
  it('is handed back to Grove, so the command palette opens from there', () => {
    expect(isGroveWindowShortcut({ key: 'k', ctrl: true, shift: false, alt: false })).toBe(true);
    expect(isGroveWindowShortcut({ key: 'k', ctrl: true, shift: true, alt: false })).toBe(false);
  });
});

describe('Ctrl+G inside the Preview page', () => {
  it('is handed back to Grove, so it still goes back to Pick a thread', () => {
    expect(isGroveWindowShortcut({ key: 'g', ctrl: true, shift: false, alt: false })).toBe(true);
    expect(isGroveWindowShortcut({ key: 'G', ctrl: true, shift: false, alt: false })).toBe(true);
  });
});
