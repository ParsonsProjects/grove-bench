import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { store } from '../stores/sessions.svelte.js';
import { toastTimer } from './toast-timer.js';

let toast: HTMLElement;
let before: HTMLButtonElement;
let button: HTMLButtonElement;
let detach: (() => void) | void;
const dismiss = vi.fn();
const attach = (ms: number | null = 1000) => { detach = toastTimer(ms, dismiss)(toast); };

beforeEach(() => {
  vi.useFakeTimers();
  dismiss.mockClear();
  document.body.innerHTML = '<button id="before"></button><button id="after"></button><div id="toast"><button id="act"></button></div>';
  toast = document.getElementById('toast')!;
  before = document.getElementById('before') as HTMLButtonElement;
  button = document.getElementById('act') as HTMLButtonElement;
  // When nothing had the keyboard, jsdom says the body did, unless something
  // was blurred first. Chromium says nothing did.
  before.focus();
  before.blur();
});
afterEach(() => {
  detach?.();
  detach = undefined;
  vi.useRealTimers();
  document.body.innerHTML = '';
  store.activeSessionId = null;
  store.messageBoxFocus = null;
});

describe('toastTimer', () => {
  it('waits while the keyboard is on the toast, then starts again in full', async () => {
    attach();
    before.focus();
    vi.advanceTimersByTime(900);
    button.focus();
    vi.advanceTimersByTime(5000);
    expect(dismiss).not.toHaveBeenCalled();
    document.getElementById('after')!.focus();
    await tick();
    vi.advanceTimersByTime(999);
    expect(dismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('waits while the pointer is on it', () => {
    attach();
    toast.dispatchEvent(new Event('pointerenter'));
    vi.advanceTimersByTime(5000);
    expect(dismiss).not.toHaveBeenCalled();
    toast.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(1000);
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('waits while the window is minimised or in the tray, then starts again in full', () => {
    let hidden = true;
    const spy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const change = (to: boolean) => {
      hidden = to;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      attach();
      vi.advanceTimersByTime(5000);
      expect(dismiss).not.toHaveBeenCalled();
      change(false);
      vi.advanceTimersByTime(900);
      change(true);
      vi.advanceTimersByTime(5000);
      change(false);
      vi.advanceTimersByTime(999);
      expect(dismiss).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(dismiss).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it('stays until answered without a time', () => {
    attach(null);
    vi.advanceTimersByTime(100_000);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('gives the keyboard back before the button acts, so a dialog it opens returns there', () => {
    attach();
    let had: Element | null = null;
    button.addEventListener('click', () => { had = document.activeElement; });
    before.focus();
    button.focus();
    button.click();
    expect(had).toBe(before);
  });

  it.each([['a key', 0, 's1'], ['the mouse', 1, null]] as const)('pressed with %s when nothing had the keyboard', async (_by, detail, box) => {
    store.activeSessionId = 's1';
    attach();
    button.focus();
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    toast.remove();
    detach?.();
    detach = undefined;
    await tick();
    expect(store.messageBoxFocus).toBe(box);
  });

  it('gives the keyboard back when the toast goes with it', async () => {
    attach();
    before.focus();
    button.focus();
    toast.remove();
    detach?.();
    detach = undefined;
    await tick();
    expect(document.activeElement).toBe(before);
  });
});
