import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { BrowserWindow } from 'electron';
import { keepOnScreen, trackWindowState } from './window-state.js';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 2560, height: 1400 };

describe('trackWindowState', () => {
  afterEach(() => vi.restoreAllMocks());

  it('leaves what was saved when the window is closed while minimised', () => {
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    let minimized = true;
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, isMinimized: () => minimized, isMaximized: () => false,
      getNormalBounds: () => ({ x: 100, y: 100, width: 1400, height: 900 }),
    });
    trackWindowState(win as unknown as BrowserWindow);
    win.emit('close');
    expect(write).not.toHaveBeenCalled();
    minimized = false;
    win.emit('close');
    expect(write).toHaveBeenCalledOnce();
  });

  it('saves where the window goes back to while it is maximised or full screen, on the display it is on now', () => {
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    // Where it was before it was maximised on the second display.
    vi.spyOn(fs, 'readFileSync').mockReturnValue(JSON.stringify({ x: 100, y: 50, width: 1000, height: 700, isMaximized: false }));
    let maximized = true;
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, isMinimized: () => false, isMaximized: () => maximized,
      getBounds: () => ({ x: 1912, y: -8, width: 2576, height: 1416 }),
      getNormalBounds: () => ({ x: 2020, y: 50, width: 1400, height: 900 }),
    });
    const saved = () => JSON.parse(write.mock.lastCall![1] as string) as unknown;
    trackWindowState(win as unknown as BrowserWindow);
    win.emit('close');
    expect(saved()).toEqual({ x: 2020, y: 50, width: 1400, height: 900, isMaximized: true });
    maximized = false;
    win.emit('close');
    expect(saved()).toEqual({ x: 2020, y: 50, width: 1400, height: 900, isMaximized: false });
  });
});

describe('keepOnScreen', () => {
  it('keeps a position that is on a display', () => {
    const state = { x: 100, y: 100, width: 1400, height: 900 };
    expect(keepOnScreen(state, [primary])).toEqual(state);
  });

  it('keeps a position on a second display', () => {
    const state = { x: 2000, y: 50, width: 1400, height: 900 };
    expect(keepOnScreen(state, [primary, right])).toEqual(state);
  });

  it('drops the position when its display is gone', () => {
    const state = { x: 2000, y: 50, width: 1400, height: 900, isMaximized: false };
    expect(keepOnScreen(state, [primary])).toEqual({ width: 1400, height: 900, isMaximized: false });
  });

  it('drops the position when the title bar is above or below every display', () => {
    expect(keepOnScreen({ x: 100, y: -500, width: 1400, height: 900 }, [primary])).toEqual({ width: 1400, height: 900 });
    expect(keepOnScreen({ x: 100, y: 1030, width: 1400, height: 900 }, [primary])).toEqual({ width: 1400, height: 900 });
  });

  it('tolerates a snapped window a few pixels past the edge', () => {
    const state = { x: -7, y: -7, width: 960, height: 1047 };
    expect(keepOnScreen(state, [primary])).toEqual(state);
  });

  it('drops a position that is not a number', () => {
    const state = { x: 'a' as unknown as number, y: 10, width: 1400, height: 900 };
    expect(keepOnScreen(state, [primary])).toEqual({ width: 1400, height: 900 });
  });

  it('leaves a state without a position alone', () => {
    expect(keepOnScreen({ width: 1400, height: 900 }, [primary])).toEqual({ width: 1400, height: 900 });
  });
});
