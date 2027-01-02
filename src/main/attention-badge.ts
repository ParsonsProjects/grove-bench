/**
 * Taskbar / dock badge showing how many sessions need the user.
 *
 * The renderer owns the count (it has the triage state) and, for Windows,
 * draws the overlay bitmap itself — the main process has no canvas. Main
 * just applies it with the platform's native API.
 */
import { app, nativeImage, type BrowserWindow } from 'electron';
import { logger } from './logger.js';

export function badgeDescription(count: number): string {
  if (count <= 0) return '';
  return count === 1 ? '1 thread needs attention' : `${count} threads need attention`;
}

/** The badge as last set. */
let badge: { count: number; dataUrl: string | null } = { count: 0, dataUrl: null };

export function applyAttentionBadge(
  win: BrowserWindow,
  count: number,
  dataUrl: string | null,
  platform: NodeJS.Platform = process.platform,
): void {
  badge = { count, dataUrl };
  try {
    if (platform === 'win32') {
      const image = count > 0 && dataUrl ? nativeImage.createFromDataURL(dataUrl) : null;
      win.setOverlayIcon(image, badgeDescription(count));
    } else if (platform === 'darwin') {
      app.dock?.setBadge(count > 0 ? String(count) : '');
    } else {
      app.setBadgeCount(count);
    }
  } catch (e) {
    logger.warn('Failed to apply attention badge:', e);
  }
}

/** How long the taskbar gets to make the window's button. */
const TASKBAR_BUTTON_MS = 1000;

/** Put the badge back as the window shows again: its button left the taskbar
 *  while it was in the tray, and the badge with it. Again a moment later, as
 *  one set before the taskbar has made the new button is lost. */
export function restoreAttentionBadge(win: BrowserWindow, platform: NodeJS.Platform = process.platform): void {
  const apply = () => { if (!win.isDestroyed()) applyAttentionBadge(win, badge.count, badge.dataUrl, platform); };
  apply();
  setTimeout(apply, TASKBAR_BUTTON_MS);
}
