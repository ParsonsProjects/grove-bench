import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, watchHeldCtrl } from './held-ctrl.js';

describe('watchHeldCtrl', () => {
  const change = vi.fn();
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    change.mockClear();
    stop = watchHeldCtrl(change);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const key = (type: 'keydown' | 'keyup', k: string, init: KeyboardEventInit = {}) =>
    document.body.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, ...init }));
  const ctrlDown = (init: KeyboardEventInit = {}) => key('keydown', 'Control', { ctrlKey: true, ...init });
  const hold = () => { ctrlDown(); vi.advanceTimersByTime(HOLD_MS); };
  const openDialog = () => { document.body.innerHTML = '<div role="dialog" aria-modal="true"><input></div>'; };

  it('says so once Ctrl is held for a moment, and when it is let go of', () => {
    ctrlDown();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(change).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(change.mock.calls).toEqual([[true]]);
    // The key repeats while it is held.
    ctrlDown({ repeat: true });
    expect(change).toHaveBeenCalledOnce();
    key('keyup', 'Control');
    expect(change.mock.calls).toEqual([[true], [false]]);
  });

  it('takes Cmd too', () => {
    key('keydown', 'Meta', { metaKey: true });
    vi.advanceTimersByTime(HOLD_MS);
    expect(change).toHaveBeenLastCalledWith(true);
  });

  it("doesn't flash for a shortcut, or for Ctrl with another modifier", () => {
    ctrlDown();
    key('keydown', 'c', { ctrlKey: true });
    // Ctrl, still down, needs a new press.
    ctrlDown({ repeat: true });
    vi.advanceTimersByTime(HOLD_MS * 2);
    key('keyup', 'Control');
    ctrlDown({ shiftKey: true });
    vi.advanceTimersByTime(HOLD_MS * 2);
    // AltGr: Windows sends Ctrl, then Alt.
    ctrlDown();
    key('keydown', 'AltGraph', { ctrlKey: true, altKey: true });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(change).not.toHaveBeenCalled();
  });

  it('ends on another key, though something keeps that key to itself', () => {
    const terminal = document.body.appendChild(document.createElement('textarea'));
    terminal.addEventListener('keydown', (e) => e.stopPropagation());
    hold();
    terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true }));
    expect(change).toHaveBeenLastCalledWith(false);
  });

  it('stays while a key pressed before Ctrl comes up', () => {
    hold();
    key('keyup', 'a', { ctrlKey: true });
    expect(change.mock.calls).toEqual([[true]]);
  });

  it('ends when the window loses the keyboard (Alt+Tab)', () => {
    hold();
    window.dispatchEvent(new Event('blur'));
    expect(change).toHaveBeenLastCalledWith(false);
    ctrlDown();
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(HOLD_MS);
    expect(change).toHaveBeenCalledTimes(2);
  });

  it("isn't stuck when the release goes unseen: the pointer says Ctrl is up", () => {
    hold();
    window.dispatchEvent(new MouseEvent('pointermove', { ctrlKey: true }));
    expect(change).toHaveBeenLastCalledWith(true);
    window.dispatchEvent(new MouseEvent('pointermove'));
    expect(change).toHaveBeenLastCalledWith(false);
  });

  it('ends on a Ctrl+click or zooming with the wheel', () => {
    for (const type of ['pointerdown', 'wheel']) {
      hold();
      window.dispatchEvent(new MouseEvent(type, { ctrlKey: true }));
      expect(change).toHaveBeenLastCalledWith(false);
      key('keyup', 'Control');
    }
  });

  it('ends when a dialog opens, and does nothing behind one', () => {
    hold();
    openDialog();
    document.querySelector('input')!.focus();
    expect(change).toHaveBeenLastCalledWith(false);
    change.mockClear();
    hold();
    expect(change).not.toHaveBeenCalled();
    document.body.innerHTML = '';
    // One that opens just before the numbers would show.
    ctrlDown();
    openDialog();
    vi.advanceTimersByTime(HOLD_MS);
    expect(change).not.toHaveBeenCalled();
  });

  it('says it is over when it stops watching', () => {
    hold();
    stop();
    expect(change).toHaveBeenLastCalledWith(false);
    hold();
    expect(change).toHaveBeenCalledTimes(2);
  });
});
