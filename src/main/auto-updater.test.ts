import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { UpdateStatus } from '../shared/types.js';

type Handler = (...args: unknown[]) => void;

const { updater, settings, noRoom, noteStarting } = vi.hoisted(() => {
  const handlers = new Map<string, Handler[]>();
  return {
    settings: { autoDownloadUpdates: true },
    noRoom: vi.fn<(where: { tempDir: string; installDir: string; installer: string }) => string | null>(),
    noteStarting: vi.fn(),
    updater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      logger: null,
      requestHeaders: null as Record<string, string> | null,
      handlers,
      on(event: string, fn: Handler) {
        handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      },
      emit(event: string, ...args: unknown[]) {
        for (const fn of handlers.get(event) ?? []) fn(...args);
      },
      checkForUpdates: vi.fn(),
      downloadUpdate: vi.fn(),
      quitAndInstall: vi.fn(),
    },
  };
});

vi.mock('electron-updater', () => ({ autoUpdater: updater }));
vi.mock('./settings.js', () => ({ getSettings: () => settings }));
vi.mock('./update-space.js', () => ({ noRoomToInstall: noRoom }));
vi.mock('./update-note.js', () => ({ noteUpdateStarting: noteStarting }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

type Updater = typeof import('./auto-updater.js');

const appMock = app as unknown as { isPackaged: boolean; getVersion: () => string };
const RELEASE = { version: '1.2.0', releaseName: '1.2.0', releaseDate: '2026-10-01T00:00:00Z' };
const INFO = { version: '1.2.0', releaseNotes: undefined, releaseName: '1.2.0', releaseDate: '2026-10-01T00:00:00Z' };

let mod: Updater;
let win: { webContents: { send: ReturnType<typeof vi.fn> }; isDestroyed: () => boolean; on: ReturnType<typeof vi.fn> };
let shutdown: ReturnType<typeof vi.fn<() => Promise<void>>>;

/** Statuses sent to the window, in order. */
function sent(): UpdateStatus[] {
  return win.webContents.send.mock.calls.map(([, status]) => status as UpdateStatus);
}

/** What electron-updater emits when a check fails: the second argument is all
 *  that tells it from a failed download. */
function checkFails(message: string) {
  const error = new Error(message);
  updater.emit('error', error, `Cannot check for updates: ${error.stack}`);
}

/** Make the next checkForUpdates() emit these events, then resolve. */
function nextCheck(events: Array<[string, unknown?]>) {
  updater.checkForUpdates.mockImplementationOnce(async () => {
    for (const [event, arg] of events) {
      if (event === 'check-fails') checkFails(String(arg));
      else updater.emit(event, arg);
    }
    return {};
  });
}

async function init(opts: { packaged?: boolean; autoDownload?: boolean } = {}) {
  appMock.isPackaged = opts.packaged ?? true;
  settings.autoDownloadUpdates = opts.autoDownload ?? true;
  mod = await import('./auto-updater.js');
  mod.initAutoUpdater(win as unknown as BrowserWindow, { shutdown });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  updater.handlers.clear();
  updater.checkForUpdates.mockReset();
  updater.downloadUpdate.mockReset().mockResolvedValue([]);
  updater.quitAndInstall.mockReset();
  noteStarting.mockReset();
  noRoom.mockReset().mockReturnValue(null);
  win = { webContents: { send: vi.fn() }, isDestroyed: () => false, on: vi.fn() };
  shutdown = vi.fn(async () => {});
});

afterEach(() => {
  vi.useRealTimers();
  appMock.isPackaged = false;
});

describe('auto-updater', () => {
  it('leaves the updater alone in a dev build when settings change', async () => {
    await init({ packaged: false, autoDownload: false });
    const before = updater.autoDownload;
    mod.applyUpdateSettings({ autoDownloadUpdates: !before });
    expect(updater.autoDownload).toBe(before);
  });

  it('keeps a ready update when a later check fails or finds the same one, and says why it failed', async () => {
    await init({ autoDownload: false });
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();
    nextCheck([['checking-for-update'], ['check-fails', 'offline']]);
    expect(await mod.checkForUpdate()).toEqual({ state: 'available', info: INFO, checkError: 'offline' });
    await mod.downloadUpdate();
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: process.execPath });

    nextCheck([['checking-for-update'], ['check-fails', 'offline']]);
    expect(await mod.checkForUpdate()).toEqual({ state: 'downloaded', info: INFO, checkError: 'offline' });
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    expect(await mod.checkForUpdate()).toEqual({ state: 'downloaded', info: INFO });
  });

  it('keeps a ready update when a check finds a newer one, rather than start a download that clears it', async () => {
    await init();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: process.execPath });
    const NEWER = { ...RELEASE, version: '1.3.0' };

    nextCheck([['checking-for-update'], ['update-available', NEWER]]);
    expect(await mod.checkForUpdate()).toEqual({ state: 'downloaded', info: INFO });
    // electron-updater reads this right after the event.
    expect(updater.autoDownload).toBe(false);
    // Changing the setting meanwhile doesn't start it either.
    mod.applyUpdateSettings({ autoDownloadUpdates: true });
    nextCheck([['checking-for-update'], ['update-available', NEWER]]);
    expect(await mod.checkForUpdate()).toEqual({ state: 'downloaded', info: INFO });
    expect(updater.autoDownload).toBe(false);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('downloads what a check finds when the ready installer has gone', async () => {
    await init();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: '/gone/installer.exe' });
    nextCheck([['checking-for-update'], ['update-available', { ...RELEASE, version: '1.3.0' }]]);
    expect(await mod.checkForUpdate()).toMatchObject({ state: 'downloading', info: { version: '1.3.0' } });
    expect(updater.autoDownload).toBe(true);
  });

  it('downloads the update again when its installer has gone, and leaves the app open', async () => {
    await init();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: '/gone/installer.exe' });
    await mod.restartToUpdate();
    expect(shutdown).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).toHaveBeenCalledOnce();
    expect(mod.getUpdateState().status).toMatchObject({ state: 'downloading', manual: true });
  });

  it('sends GitHub the same id from every PC', async () => {
    await init();
    // The name electron-updater sends its own random id under.
    expect(updater.requestHeaders).toEqual({ 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' });
  });

  it('follows the automatic download setting', async () => {
    await init({ autoDownload: false });
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    mod.applyUpdateSettings({ autoDownloadUpdates: true });
    expect(updater.autoDownload).toBe(true);
  });

  it('runs the first check after a minute, quietly, and downloads what it finds', async () => {
    await init();
    // The download carries on after the check and rejects if it fails. The
    // module must catch it, or the test run reports an unhandled rejection.
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit('checking-for-update');
      updater.emit('update-available', RELEASE);
      return { downloadPromise: new Promise((_, reject) => setTimeout(() => reject(new Error('connection reset')), 5_000)) };
    });

    await vi.advanceTimersByTimeAsync(59_000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([{ state: 'downloading', info: INFO, percent: 0, manual: false }]);
    await vi.advanceTimersByTimeAsync(5_000);
  });

  it('reports a manual check as it goes and resolves to the result', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-not-available', RELEASE]]);

    await expect(mod.checkForUpdate()).resolves.toEqual({ state: 'not-available', manual: true });
    expect(sent()).toEqual([
      { state: 'checking', manual: true },
      { state: 'not-available', manual: true },
    ]);
  });

  it('with automatic download off, waits for a click and then shows the download', async () => {
    await init({ autoDownload: false });
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();
    expect(mod.getUpdateState().status).toEqual({ state: 'available', info: INFO });

    updater.downloadUpdate.mockImplementationOnce(async () => {
      updater.emit('download-progress', { percent: 50 });
      updater.emit('update-downloaded', RELEASE);
      return [];
    });
    await mod.downloadUpdate();

    expect(sent().slice(-3)).toEqual([
      { state: 'downloading', info: INFO, percent: 0, manual: true },
      { state: 'downloading', info: INFO, percent: 50, manual: true },
      { state: 'downloaded', info: INFO },
    ]);
  });

  it('says whether an error came from the check or the download, and who asked', async () => {
    await init();
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit('checking-for-update');
      checkFails('offline');
      throw new Error('offline');
    });
    await expect(mod.checkForUpdate()).resolves.toEqual({ state: 'error', message: 'offline', during: 'check', manual: true });

    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['error', new Error('disk full')]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mod.getUpdateState().status).toEqual({ state: 'error', message: 'disk full', during: 'download', manual: false });
  });

  it('goes back to the download under way after a check made meanwhile, whatever it finds', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await vi.advanceTimersByTimeAsync(60_000);
    updater.emit('download-progress', { percent: 40 });
    const download = { state: 'downloading', info: INFO, percent: 40, manual: false };

    const checks: Array<[string, unknown]> = [
      ['check-fails', 'offline'],
      ['update-not-available', RELEASE],
      ['update-available', RELEASE],
      ['update-available', { ...RELEASE, version: '1.3.0' }],
    ];
    for (const result of checks) {
      nextCheck([['checking-for-update'], result]);
      expect(await mod.checkForUpdate(), result[0]).toEqual(download);
    }
    updater.emit('download-progress', { percent: 50 });
    expect(mod.getUpdateState().status).toEqual({ ...download, percent: 50 });
    updater.emit('update-downloaded', RELEASE);
    expect(mod.getUpdateState().status).toEqual({ state: 'downloaded', info: INFO });
  });

  it('blames the download for its own failure, also after or during a check', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await vi.advanceTimersByTimeAsync(60_000);
    nextCheck([['checking-for-update'], ['check-fails', 'offline']]);
    await mod.checkForUpdate();
    updater.emit('error', new Error('disk full'), 'Error: disk full');
    const failed = { state: 'error', message: 'disk full', during: 'download', manual: false };
    expect(mod.getUpdateState().status).toEqual(failed);

    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();
    nextCheck([['checking-for-update'], ['error', new Error('disk full')], ['check-fails', 'offline']]);
    // No download is left to go back to.
    expect(await mod.checkForUpdate()).toEqual({ state: 'error', message: 'offline', during: 'check', manual: true });
    expect(sent()).toContainEqual({ ...failed, manual: true });
  });

  it('keeps showing a clicked download in the title bar after a check', async () => {
    await init({ autoDownload: false });
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();
    await mod.downloadUpdate();
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();
    updater.emit('download-progress', { percent: 50 });
    expect(mod.getUpdateState().status).toEqual({ state: 'downloading', info: INFO, percent: 50, manual: true });
  });

  it('starts the download when automatic download is turned on with an update waiting', async () => {
    await init({ autoDownload: false });
    nextCheck([['checking-for-update'], ['update-available', RELEASE]]);
    await mod.checkForUpdate();

    mod.applyUpdateSettings({ autoDownloadUpdates: true });

    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(mod.getUpdateState().status).toEqual({ state: 'downloading', info: INFO, percent: 0, manual: false });
  });

  it('stops background checks once an update is downloaded, but still checks on request', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', RELEASE]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mod.getUpdateState().status).toEqual({ state: 'downloaded', info: INFO });

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);

    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', RELEASE]]);
    await mod.checkForUpdate();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('restarts only after shutdown has finished, then installs silently and reopens', async () => {
    let finishShutdown!: () => void;
    shutdown.mockImplementation(() => new Promise<void>((resolve) => { finishShutdown = resolve; }));
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', RELEASE]]);
    await mod.checkForUpdate();

    const restarting = mod.restartToUpdate();
    await vi.advanceTimersByTimeAsync(0);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    finishShutdown();
    await restarting;
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('ignores a second restart request', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', RELEASE]]);
    await mod.checkForUpdate();

    await Promise.all([mod.restartToUpdate(), mod.restartToUpdate()]);
    await mod.restartToUpdate();
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('has the installer open the app again when it was started while closing, if an update is ready', async () => {
    await init();
    expect(mod.reopenWithUpdate()).toBe(false);
    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', RELEASE]]);
    await mod.checkForUpdate();
    expect(mod.reopenWithUpdate()).toBe(true);
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  });

  it('leaves opening the app again to the caller when the installer has gone', async () => {
    await init();
    nextCheck([['checking-for-update'], ['update-available', RELEASE], ['update-downloaded', { ...RELEASE, downloadedFile: '/gone/setup.exe' }]]);
    await mod.checkForUpdate();
    expect(mod.reopenWithUpdate()).toBe(false);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('keeps a ready update for later while there is no room to install it, and says so', async () => {
    await init();
    noRoom.mockReturnValue('No room.');
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: process.execPath });
    const waiting = { state: 'downloaded', info: INFO, cantInstall: 'No room.' };
    expect(mod.getUpdateState().status).toEqual(waiting);
    expect(noRoom).toHaveBeenCalledWith({ tempDir: app.getPath('temp'), installDir: path.dirname(process.execPath), installer: process.execPath });

    await mod.restartToUpdate();
    expect(shutdown).not.toHaveBeenCalled();
    expect(mod.reopenWithUpdate()).toBe(false);
    mod.installOnQuit();
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(mod.getUpdateState().status).toEqual(waiting);

    // Room was made.
    noRoom.mockReturnValue(null);
    mod.installOnQuit();
    expect(updater.autoInstallOnAppQuit).toBe(true);
    await mod.restartToUpdate();
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true);
  });

  it('notes that an installer is starting, each way one starts, for the app opened meanwhile', async () => {
    const ready = { ...RELEASE, downloadedFile: process.execPath };
    await init();
    mod.installOnQuit();
    expect(noteStarting).not.toHaveBeenCalled();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', ready);
    mod.installOnQuit();
    expect(noteStarting).toHaveBeenCalledExactlyOnceWith('1.2.0', process.execPath);
    mod.reopenWithUpdate();
    expect(noteStarting).toHaveBeenCalledTimes(2);

    noteStarting.mockImplementation(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(1));
    await mod.restartToUpdate();
    expect(noteStarting).toHaveBeenCalledTimes(3);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(2);
    // Quitting for that restart: the installer already runs.
    mod.installOnQuit();
    expect(noteStarting).toHaveBeenCalledTimes(3);
  });

  it('notes no installer when there is no room, or it has gone', async () => {
    await init();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: '/gone/setup.exe' });
    mod.installOnQuit();
    noRoom.mockReturnValue('No room.');
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: process.execPath });
    mod.installOnQuit();
    await mod.restartToUpdate();
    expect(noteStarting).not.toHaveBeenCalled();
  });

  it('looks for room again at the restart, as it may have gone since the download', async () => {
    await init();
    updater.emit('update-available', RELEASE);
    updater.emit('update-downloaded', { ...RELEASE, downloadedFile: process.execPath });
    noRoom.mockReturnValue('No room.');
    await mod.restartToUpdate();
    expect(shutdown).not.toHaveBeenCalled();
    expect(mod.getUpdateState().status).toMatchObject({ state: 'downloaded', cantInstall: 'No room.' });
  });

  it('does not restart before an update is downloaded', async () => {
    await init();
    await mod.restartToUpdate();
    expect(shutdown).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('does nothing in a dev build', async () => {
    await init({ packaged: false });
    await expect(mod.checkForUpdate()).resolves.toBeNull();
    await mod.downloadUpdate();
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);

    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(mod.getUpdateState()).toEqual({ currentVersion: appMock.getVersion(), enabled: false, status: null });
  });
});
