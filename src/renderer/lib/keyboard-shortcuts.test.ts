import { describe, it, expect } from 'vitest';
import { parseTabShortcut, TAB_BY_KEY } from './keyboard-shortcuts.js';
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
});

describe('tab shortcuts inside the Preview page', () => {
  it('are all handed back to Grove, so a new tab key also works there', () => {
    for (const key of Object.keys(TAB_BY_KEY)) {
      expect(isGroveWindowShortcut({ key, ctrl: false, shift: false, alt: true })).toBe(true);
    }
  });
});

describe('Settings shortcut inside the Preview page', () => {
  it('is handed back to Grove', () => {
    expect(isGroveWindowShortcut({ key: ',', ctrl: true, shift: false, alt: false })).toBe(true);
  });
});

describe('Ctrl+G inside the Preview page', () => {
  it('is handed back to Grove, so it still goes back to Pick a thread', () => {
    expect(isGroveWindowShortcut({ key: 'g', ctrl: true, shift: false, alt: false })).toBe(true);
    expect(isGroveWindowShortcut({ key: 'G', ctrl: true, shift: false, alt: false })).toBe(true);
  });
});
