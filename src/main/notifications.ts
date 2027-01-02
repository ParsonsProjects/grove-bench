import { Notification, BrowserWindow } from 'electron';
import { IPC } from '../shared/types.js';
import type { GroveBenchSettings, OsNotificationRequest, TestNotificationResult } from '../shared/types.js';
import { logger } from './logger.js';

/** References to notifications that may still be clicked, oldest first — see
 *  the GC note in showOsNotification. */
const liveNotifications = new Set<Notification>();

/** How many of them are kept: Windows says nothing when one is cleared from
 *  its notification centre, so they would pile up. */
export const MAX_KEPT = 50;

function keep(notification: Notification): void {
  liveNotifications.add(notification);
  for (const oldest of liveNotifications) {
    if (liveNotifications.size <= MAX_KEPT) break;
    liveNotifications.delete(oldest);
  }
}

/** Whether a click on it would still be heard (tests). */
export function isKept(notification: Notification): boolean {
  return liveNotifications.has(notification);
}

/** Which settings flag gates each notification kind. */
export function kindEnabled(settings: GroveBenchSettings, kind: OsNotificationRequest['kind']): boolean {
  switch (kind) {
    case 'turn_complete':
    case 'schedule_failed': return settings.notifyOnTurnComplete;
    case 'permission_request': return settings.notifyOnPermission;
    case 'pr_alert': return settings.notifyOnPrAlert;
    case 'plan_usage': return settings.notifyOnPlanUsage;
  }
}

/** Whether the window says it to a screen reader instead. Main knows the
 *  focus best: with the keyboard in the Preview tab's page, the window's own
 *  document says it has none. */
export function shouldAnnounce(
  settings: GroveBenchSettings,
  kind: OsNotificationRequest['kind'],
  windowFocused: boolean,
): boolean {
  return windowFocused && kindEnabled(settings, kind);
}

/** OS notifications only fire while the window is unfocused — a focused user
 *  already sees the in-app indicators (attention flash, alert chips). */
export function shouldNotify(
  settings: GroveBenchSettings,
  kind: OsNotificationRequest['kind'],
  windowFocused: boolean,
): boolean {
  return !windowFocused && kindEnabled(settings, kind);
}

/** Show a desktop notification for a session event. Clicking it restores and
 *  focuses the window and tells the renderer to switch to the session.
 *  Returns whether a notification was actually shown. */
export function showOsNotification(
  win: BrowserWindow,
  req: OsNotificationRequest,
  settings: GroveBenchSettings,
): boolean {
  if (!shouldNotify(settings, req.kind, win.isFocused())) return false;
  if (!Notification.isSupported()) return false;

  try {
    const notification = new Notification({ title: req.title, body: req.body });
    // Keep a reference — an unreferenced Notification can be
    // garbage-collected while it can still be clicked, which silently drops
    // its click handler. Also once it closes: Windows says so when its time on
    // screen is up, and it then waits in the notification centre.
    keep(notification);
    const release = () => liveNotifications.delete(notification);
    notification.on('click', () => {
      release();
      if (win.isDestroyed()) return;
      // Before the window has the focus: the thread left open would be taken
      // for the one you came back to, and lose its unread mark.
      if (req.sessionId) win.webContents.send(IPC.NOTIFY_FOCUS_SESSION, req.sessionId);
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    notification.on('failed', release);
    notification.show();
  } catch (e) {
    logger.warn('Failed to show OS notification:', e);
    return false;
  }

  // flashFrame is cleared by the window's focus handler (see index.ts).
  if (settings.notifyTaskbarFlash && !win.isDestroyed()) {
    win.flashFrame(true);
  }
  return true;
}

/** A sample notification for Settings, shown whatever the window focus and
 *  notification settings, so the user can see whether Windows lets Grove
 *  Bench's notifications through. Waits briefly for Windows to report a
 *  failure ('failed' is Windows-only); with none, it was handed over. */
export function showTestNotification(timeoutMs = 2000): Promise<TestNotificationResult> {
  if (!Notification.isSupported()) return Promise.resolve('unsupported');
  return new Promise((resolve) => {
    let notification: Notification;
    try {
      notification = new Notification({
        title: 'Grove Bench',
        body: 'Test notification. Threads that finish or need you will show like this.',
      });
    } catch (e) {
      logger.warn('Failed to create test notification:', e);
      resolve('failed');
      return;
    }
    liveNotifications.add(notification);
    const release = () => liveNotifications.delete(notification);
    const timer = setTimeout(() => resolve('sent'), timeoutMs);
    const settle = (result: TestNotificationResult) => {
      clearTimeout(timer);
      resolve(result);
    };
    notification.on('show', () => settle('sent'));
    notification.on('failed', (_event, error) => {
      release();
      logger.warn('Test notification failed:', error);
      settle('failed');
    });
    notification.on('close', release);
    try {
      notification.show();
    } catch (e) {
      release();
      logger.warn('Failed to show test notification:', e);
      settle('failed');
    }
  });
}
