import { describe, it, expect, vi, beforeEach } from 'vitest';
import { app, nativeImage, type BrowserWindow } from 'electron';
import { applyAttentionBadge, badgeDescription, restoreAttentionBadge } from './attention-badge.js';

function makeWin() {
  return { setOverlayIcon: vi.fn(), isDestroyed: vi.fn(() => false) } as unknown as BrowserWindow;
}

beforeEach(() => vi.clearAllMocks());

describe('badgeDescription', () => {
  it('pluralises and clears at zero', () => {
    expect(badgeDescription(0)).toBe('');
    expect(badgeDescription(1)).toBe('1 thread needs attention');
    expect(badgeDescription(3)).toBe('3 threads need attention');
  });
});

describe('applyAttentionBadge', () => {
  it('sets a Windows overlay from the renderer-drawn image', () => {
    const win = makeWin();
    applyAttentionBadge(win, 2, 'data:image/png;base64,AAA', 'win32');
    expect(nativeImage.createFromDataURL).toHaveBeenCalledWith('data:image/png;base64,AAA');
    expect(win.setOverlayIcon).toHaveBeenCalledWith(expect.anything(), '2 threads need attention');
  });

  it('clears the Windows overlay at zero or without an image', () => {
    const win = makeWin();
    applyAttentionBadge(win, 0, 'data:image/png;base64,AAA', 'win32');
    applyAttentionBadge(win, 2, null, 'win32');
    expect(win.setOverlayIcon).toHaveBeenNthCalledWith(1, null, '');
    expect(win.setOverlayIcon).toHaveBeenNthCalledWith(2, null, '2 threads need attention');
    expect(nativeImage.createFromDataURL).not.toHaveBeenCalled();
  });

  it('uses the dock badge on macOS and the badge count elsewhere', () => {
    const win = makeWin();
    applyAttentionBadge(win, 4, null, 'darwin');
    expect(app.dock?.setBadge).toHaveBeenCalledWith('4');
    applyAttentionBadge(win, 0, null, 'darwin');
    expect(app.dock?.setBadge).toHaveBeenLastCalledWith('');
    applyAttentionBadge(win, 5, null, 'linux');
    expect(app.setBadgeCount).toHaveBeenCalledWith(5);
    expect(win.setOverlayIcon).not.toHaveBeenCalled();
  });

  it('swallows native errors', () => {
    const win = makeWin();
    (win.setOverlayIcon as any).mockImplementation(() => { throw new Error('no taskbar'); });
    expect(() => applyAttentionBadge(win, 1, 'data:x', 'win32')).not.toThrow();
  });
});

describe('restoreAttentionBadge', () => {
  it('puts the badge as it was last set back on, and again once the taskbar has made the button', () => {
    vi.useFakeTimers();
    try {
      const win = makeWin();
      applyAttentionBadge(win, 2, 'data:image/png;base64,AAA', 'win32');
      vi.mocked(win.setOverlayIcon).mockClear();
      restoreAttentionBadge(win, 'win32');
      expect(win.setOverlayIcon).toHaveBeenCalledExactlyOnceWith(expect.anything(), '2 threads need attention');

      // Gone down meanwhile: the later one doesn't bring the old count back.
      applyAttentionBadge(win, 0, null, 'win32');
      vi.runAllTimers();
      expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a window alone that has closed since', () => {
    vi.useFakeTimers();
    try {
      const win = makeWin();
      restoreAttentionBadge(win, 'win32');
      vi.mocked(win.setOverlayIcon).mockClear();
      vi.mocked(win.isDestroyed).mockReturnValue(true);
      vi.runAllTimers();
      expect(win.setOverlayIcon).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
