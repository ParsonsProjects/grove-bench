import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Notification, type BrowserWindow } from 'electron';
import { IPC } from '../shared/types.js';
import type { GroveBenchSettings, OsNotificationRequest } from '../shared/types.js';
import { isKept, kindEnabled, MAX_KEPT, shouldAnnounce, shouldNotify, showOsNotification, showTestNotification } from './notifications.js';

const mockNotification = vi.mocked(Notification);

function makeSettings(overrides: Partial<GroveBenchSettings> = {}): GroveBenchSettings {
  return {
    notifyOnTurnComplete: true,
    notifyOnPermission: true,
    notifyOnPrAlert: true,
    notifyTaskbarFlash: true,
    ...overrides,
  } as GroveBenchSettings;
}

function makeWin(overrides: Record<string, unknown> = {}) {
  return {
    isFocused: vi.fn(() => false),
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    flashFrame: vi.fn(),
    webContents: { send: vi.fn() },
    ...overrides,
  } as unknown as BrowserWindow;
}

const REQ: OsNotificationRequest = {
  kind: 'turn_complete',
  sessionId: 'abc123',
  title: 'feat/x',
  body: 'Agent finished a turn',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Notification.isSupported).mockReturnValue(true);
});

describe('kindEnabled()', () => {
  it('maps each kind to its settings flag', () => {
    const s = makeSettings({ notifyOnTurnComplete: false, notifyOnPermission: true, notifyOnPrAlert: false });
    expect(kindEnabled(s, 'turn_complete')).toBe(false);
    expect(kindEnabled(s, 'permission_request')).toBe(true);
    expect(kindEnabled(s, 'pr_alert')).toBe(false);
  });
});

describe('shouldNotify()', () => {
  it('never notifies while the window is focused', () => {
    expect(shouldNotify(makeSettings(), 'turn_complete', true)).toBe(false);
  });

  it('notifies when unfocused and the kind is enabled', () => {
    expect(shouldNotify(makeSettings(), 'turn_complete', false)).toBe(true);
  });

  it('respects the per-kind setting', () => {
    expect(shouldNotify(makeSettings({ notifyOnPrAlert: false }), 'pr_alert', false)).toBe(false);
  });
});

describe('shouldAnnounce()', () => {
  it('is for the focused window, with the same switches', () => {
    expect(shouldAnnounce(makeSettings(), 'turn_complete', true)).toBe(true);
    expect(shouldAnnounce(makeSettings(), 'turn_complete', false)).toBe(false);
    expect(shouldAnnounce(makeSettings({ notifyOnTurnComplete: false }), 'turn_complete', true)).toBe(false);
  });
});

describe('showOsNotification()', () => {
  it('shows a notification and flashes the taskbar when unfocused', () => {
    const win = makeWin();
    const shown = showOsNotification(win, REQ, makeSettings());
    expect(shown).toBe(true);
    expect(mockNotification).toHaveBeenCalledWith({ title: 'feat/x', body: 'Agent finished a turn' });
    const instance = mockNotification.mock.instances[0] as unknown as { show: ReturnType<typeof vi.fn> };
    expect(instance.show).toHaveBeenCalled();
    expect(win.flashFrame).toHaveBeenCalledWith(true);
  });

  it('does nothing while the window is focused', () => {
    const win = makeWin({ isFocused: vi.fn(() => true) });
    expect(showOsNotification(win, REQ, makeSettings())).toBe(false);
    expect(mockNotification).not.toHaveBeenCalled();
    expect(win.flashFrame).not.toHaveBeenCalled();
  });

  it('does nothing when the kind is disabled in settings', () => {
    const win = makeWin();
    const shown = showOsNotification(win, REQ, makeSettings({ notifyOnTurnComplete: false }));
    expect(shown).toBe(false);
    expect(mockNotification).not.toHaveBeenCalled();
  });

  it('does nothing when notifications are unsupported', () => {
    vi.mocked(Notification.isSupported).mockReturnValue(false);
    const win = makeWin();
    expect(showOsNotification(win, REQ, makeSettings())).toBe(false);
  });

  it('skips the taskbar flash when disabled', () => {
    const win = makeWin();
    showOsNotification(win, REQ, makeSettings({ notifyTaskbarFlash: false }));
    expect(win.flashFrame).not.toHaveBeenCalled();
  });

  type Instance = { on: ReturnType<typeof vi.fn> };
  const emit = (instance: Instance, event: string, details: unknown = {}) => {
    for (const [name, handler] of instance.on.mock.calls as [string, (d: unknown) => void][]) if (name === event) handler(details);
  };
  /** Show one, and give back what was made. */
  const showOne = (req = REQ) => {
    showOsNotification(makeWin(), req, makeSettings());
    return mockNotification.mock.instances.at(-1) as unknown as Instance & Notification;
  };

  it('keeps one Windows closed by itself, as a click in the notification centre still has to find it', () => {
    const shown = showOne();
    emit(shown, 'close', { reason: 'timedOut' });
    expect(isKept(shown)).toBe(true);
  });

  it('lets go of one that was clicked or failed', () => {
    const clicked = showOne();
    emit(clicked, 'click');
    expect(isKept(clicked)).toBe(false);
    const failed = showOne();
    emit(failed, 'failed');
    expect(isKept(failed)).toBe(false);
  });

  it('keeps the newest only, so the ones never clicked do not pile up', () => {
    const first = showOne();
    for (let i = 0; i < MAX_KEPT - 1; i++) showOne();
    expect(isKept(first)).toBe(true);
    const last = showOne();
    expect(isKept(first)).toBe(false);
    expect(isKept(last)).toBe(true);
  });

  it('names the thread before the window comes back, so the one left open is not taken for the one looked at', () => {
    const order: string[] = [];
    const win = makeWin({
      show: vi.fn(() => order.push('show')),
      focus: vi.fn(() => order.push('focus')),
      webContents: { send: vi.fn((channel: string) => order.push(channel)) },
    });
    showOsNotification(win, REQ, makeSettings());
    emit(mockNotification.mock.instances.at(-1) as unknown as Instance, 'click');
    expect(order).toEqual([IPC.NOTIFY_FOCUS_SESSION, 'show', 'focus']);
  });

  it('click restores + focuses the window and tells the renderer which session', () => {
    const win = makeWin({ isMinimized: vi.fn(() => true) });
    showOsNotification(win, REQ, makeSettings());

    const instance = mockNotification.mock.instances[0] as unknown as { on: ReturnType<typeof vi.fn> };
    const clickHandler = instance.on.mock.calls.find((c: unknown[]) => c[0] === 'click')?.[1] as () => void;
    expect(clickHandler).toBeTypeOf('function');
    clickHandler();

    expect(win.restore).toHaveBeenCalled();
    expect(win.show).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.NOTIFY_FOCUS_SESSION, 'abc123');
  });
});

describe("a scheduled run's notification, which has no thread", () => {
  it('goes by the turn setting, and a click only brings the window back', () => {
    const req = { kind: 'schedule_failed' as const, title: 't', body: 'b' };
    expect(kindEnabled(makeSettings({ notifyOnTurnComplete: false }), 'schedule_failed')).toBe(false);
    const win = makeWin();
    expect(showOsNotification(win, req, makeSettings())).toBe(true);
    const instance = mockNotification.mock.instances[0] as unknown as { on: ReturnType<typeof vi.fn> };
    (instance.on.mock.calls.find((c: unknown[]) => c[0] === 'click')?.[1] as () => void)();
    expect(win.focus).toHaveBeenCalled();
    expect(win.webContents.send).not.toHaveBeenCalled();
  });
});

describe('showTestNotification()', () => {
  type Instance = { show: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };
  const handler = (instance: Instance, event: string) =>
    instance.on.mock.calls.find((c: unknown[]) => c[0] === event)?.[1] as (...args: unknown[]) => void;

  it('shows a notification without a window or settings, and reports it shown', async () => {
    const result = showTestNotification();
    const instance = mockNotification.mock.instances[0] as unknown as Instance;
    expect(instance.show).toHaveBeenCalled();
    handler(instance, 'show')({});
    await expect(result).resolves.toBe('sent');
  });

  it('reports a failure Windows sends back', async () => {
    const result = showTestNotification();
    const instance = mockNotification.mock.instances[0] as unknown as Instance;
    handler(instance, 'failed')({}, 'toast blocked');
    await expect(result).resolves.toBe('failed');
  });

  it('reports it sent when nothing comes back in time', async () => {
    await expect(showTestNotification(5)).resolves.toBe('sent');
  });

  it('reports a system without notifications', async () => {
    vi.mocked(Notification.isSupported).mockReturnValue(false);
    await expect(showTestNotification()).resolves.toBe('unsupported');
    expect(mockNotification).not.toHaveBeenCalled();
  });
});
