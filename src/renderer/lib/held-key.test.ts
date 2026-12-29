import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardHeldKeys } from './held-key.js';

let stop: () => void;
const el = (id: string) => document.getElementById(id)!;
/** False when the key was stopped. */
const press = (id: string, key: string, repeat = false) =>
  el(id).dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));

beforeEach(() => {
  document.body.innerHTML = '<button id="a"></button><button id="b"></button><textarea id="box"></textarea><div id="row" tabindex="0"></div>';
  stop = guardHeldKeys();
});
afterEach(() => {
  stop();
  document.body.innerHTML = '';
});

describe('guardHeldKeys', () => {
  it('stops a held key on what the press moved the keyboard to', () => {
    const heard = vi.fn();
    el('box').addEventListener('keydown', heard);
    expect(press('a', 'Enter')).toBe(true);
    expect(press('b', 'Enter', true)).toBe(false);
    expect(press('box', 'Enter', true)).toBe(false);
    expect(press('box', ' ', true)).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    // Let go, and pressed again
    expect(press('b', 'Enter')).toBe(true);
  });

  it('presses a button once, also when the next row is drawn with the same button', () => {
    press('a', 'Enter');
    expect(press('a', 'Enter', true)).toBe(false);
  });

  it('lets text and lists have their repeats', () => {
    press('box', 'Enter');
    expect(press('box', 'Enter', true)).toBe(true);
    press('box', ' ');
    expect(press('box', ' ', true)).toBe(true);
    press('row', 'ArrowDown');
    expect(press('a', 'ArrowDown', true)).toBe(true);
  });
});
