import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { store } from '../stores/sessions.svelte.js';
import { focusWhenDone, keepFocus, moveFocus } from './return-focus.js';

const at = () => document.activeElement?.id;
const byId = (id: string) => () => document.getElementById(id);

beforeEach(() => {
  document.body.innerHTML = '<button id="a"></button><button id="off" disabled></button><button id="b"></button>';
  store.activeSessionId = 's1';
  store.messageBoxFocus = null;
});
afterEach(() => {
  document.body.innerHTML = '';
  store.activeSessionId = null;
  store.messageBoxFocus = null;
});

describe('keepFocus', () => {
  it('takes the first one that is there and can have the keyboard', async () => {
    await keepFocus(byId('gone'), byId('off'), byId('b'), byId('a'));
    expect(at()).toBe('b');
    expect(store.messageBoxFocus).toBeNull();
  });

  it('leaves the keyboard alone while something has it', async () => {
    document.getElementById('a')!.focus();
    await keepFocus(byId('b'));
    expect(at()).toBe('a');
  });

  it('takes over from a button that was just disabled', async () => {
    const a = document.getElementById('a') as HTMLButtonElement;
    a.focus();
    a.disabled = true;
    await keepFocus(byId('a'), byId('b'));
    expect(at()).toBe('b');
  });

  it("falls back to the open thread's message box", async () => {
    await keepFocus(byId('gone'));
    expect(store.messageBoxFocus).toBe('s1');
  });
});

describe('moveFocus', () => {
  it('moves the keyboard even from something else', async () => {
    document.getElementById('a')!.focus();
    await moveFocus(byId('gone'), byId('b'));
    expect(at()).toBe('b');
  });
});

describe('focusWhenDone', () => {
  it('moves the keyboard when nothing else was pressed meanwhile', async () => {
    document.getElementById('a')!.focus();
    const focus = focusWhenDone();
    await focus(byId('b'));
    expect(at()).toBe('b');
  });

  it('leaves it where the user went on to, unless that has gone', async () => {
    const focus = focusWhenDone();
    window.dispatchEvent(new Event('pointerdown'));
    document.getElementById('a')!.focus();
    await focus(byId('b'));
    expect(at()).toBe('a');
    document.getElementById('a')!.remove();
    await focus(byId('b'));
    expect(at()).toBe('b');
  });
});
