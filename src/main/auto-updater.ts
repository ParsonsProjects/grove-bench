import fs from 'node:fs';
import path from 'node:path';
import { autoUpdater } from 'electron-updater';
import { BrowserWindow, app } from 'electron';
import { IPC } from '../shared/types.js';
import type { GroveBenchSettings, UpdateInfo, UpdateState, UpdateStatus } from '../shared/types.js';
import { getSettings } from './settings.js';
import { logger } from './logger.js';
import { noteUpdateStarting } from './update-note.js';
import { noRoomToInstall } from './update-space.js';

/** Wait until session restore has settled before touching the network. */
const FIRST_CHECK_DELAY_MS = 60_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** Sent in place of the random id electron-updater makes and keeps for each
 *  PC, which would let GitHub tell one install from another. It is only for
 *  releases to a share of the PCs, which Grove Bench doesn't do. */
const SAME_ID_FOR_ALL = { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' };

let mainWindow: BrowserWindow | null = null;
/** Stops every agent and shell, as quitting does. Set by initAutoUpdater. */
let shutdown: () => Promise<void> = async () => {};
let listening = false;
let firstCheck: ReturnType<typeof setTimeout> | null = null;
let checkInterval: ReturnType<typeof setInterval> | null = null;

let status: UpdateStatus | null = null;
/** The version the latest check found, for the download statuses. */
let found: UpdateInfo | null = null;
/** An update found or ready, which a later check that fails, or finds the
 *  same one, leaves as it was. */
let standing: Extract<UpdateStatus, { state: 'available' | 'downloaded' }> | null = null;
/** The installer downloaded. */
let installer: string | null = null;
/** The download under way, which a check made meanwhile goes back to. */
let download: Extract<UpdateStatus, { state: 'downloading' }> | null = null;
/** Whether the user asked for the check, and for the latest download. */
let manualCheck = false;
let manualDownload = false;
let restarting = false;
/** The "Download updates automatically" setting. */
let downloadByItself = true;

/** Downloaded, but something (antivirus, a clean-up) has deleted it since. */
const installerGone = () => !!installer && !fs.existsSync(installer);

/** Why the downloaded update can't be installed now, if so. */
function whyNotInstall(): string | undefined {
  if (!installer) return undefined;
  return noRoomToInstall({ tempDir: app.getPath('temp'), installDir: path.dirname(process.execPath), installer }) ?? undefined;
}

function setStatus(next: UpdateStatus) {
  if (next.state === 'downloaded') next = { ...next, cantInstall: whyNotInstall() };
  status = next;
  if (next.state === 'available' || next.state === 'downloaded') standing = { state: next.state, info: next.info };
  else if (next.state === 'downloading' || next.state === 'not-available') standing = null;
  if (next.state === 'downloading') download = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.UPDATE_STATUS, next);
  }
}

function extractInfo(info: { version: string; releaseNotes?: unknown; releaseName?: string | null; releaseDate?: string }): UpdateInfo {
  return {
    version: info.version,
    releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
    releaseName: info.releaseName ?? undefined,
    releaseDate: info.releaseDate,
  };
}

function listen() {
  if (listening) return;
  listening = true;

  // electron-updater logs every step (and every error) through this.
  autoUpdater.logger = {
    info: (message?: unknown) => logger.info(`[updater] ${String(message)}`),
    warn: (message?: unknown) => logger.warn(`[updater] ${String(message)}`),
    error: (message?: unknown) => logger.error(`[updater] ${String(message)}`),
    debug: (message: string) => logger.debug(`[updater] ${message}`),
  };

  autoUpdater.on('checking-for-update', () => {
    // Background checks stay quiet until they find something.
    if (manualCheck) setStatus({ state: 'checking', manual: true });
  });

  autoUpdater.on('update-available', (info) => {
    found = extractInfo(info);
    // An update that's ready stays, even with a newer one out: a download
    // clears it first, and would leave nothing to install if it failed or the
    // app quit before its end. The newer one comes after the restart.
    const ready = standing?.state === 'downloaded' && !installerGone() ? standing : null;
    // electron-updater reads this after the event.
    autoUpdater.autoDownload = downloadByItself && !ready && !download;
    if (download) {
      setStatus(download);
    } else if (ready) {
      setStatus(ready);
    } else if (autoUpdater.autoDownload) {
      // electron-updater starts the download itself.
      manualDownload = manualCheck;
      setStatus({ state: 'downloading', info: found, percent: 0, manual: manualDownload });
    } else {
      setStatus({ state: 'available', info: found });
    }
  });

  autoUpdater.on('update-not-available', () => {
    // One downloaded already, or on its way, goes in all the same.
    setStatus(download ?? (standing?.state === 'downloaded' ? standing : { state: 'not-available', manual: manualCheck }));
  });

  autoUpdater.on('download-progress', (progress) => {
    if (download) setStatus({ ...download, percent: progress.percent });
  });

  autoUpdater.on('update-downloaded', (info) => {
    found = extractInfo(info);
    download = null;
    installer = info.downloadedFile;
    setStatus({ state: 'downloaded', info: found });
  });

  autoUpdater.on('error', (err, details) => {
    // Checks and downloads share this event, and can run at the same time.
    // Only the details say which one failed (AppUpdater.checkForUpdates).
    if (!details?.startsWith('Cannot check for updates')) {
      download = null;
      setStatus({ state: 'error', message: err.message, during: 'download', manual: manualDownload });
    } else if (download) {
      setStatus(download);
    } else if (standing) {
      setStatus(manualCheck ? { ...standing, checkError: err.message } : standing);
    } else {
      setStatus({ state: 'error', message: err.message, during: 'check', manual: manualCheck });
    }
  });
}

function stopSchedule() {
  if (firstCheck) { clearTimeout(firstCheck); firstCheck = null; }
  if (checkInterval) { clearInterval(checkInterval); checkInterval = null; }
}

export function initAutoUpdater(win: BrowserWindow, options: { shutdown: () => Promise<void> }) {
  mainWindow = win;
  shutdown = options.shutdown;
  downloadByItself = getSettings().autoDownloadUpdates;
  autoUpdater.autoDownload = downloadByItself;
  // An update that's downloaded but not installed goes in when the app quits.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.requestHeaders = SAME_ID_FOR_ALL;
  listen();

  stopSchedule();
  if (app.isPackaged) {
    firstCheck = setTimeout(() => void runCheck(false), FIRST_CHECK_DELAY_MS);
    checkInterval = setInterval(() => void runCheck(false), CHECK_INTERVAL_MS);
  }

  win.on('closed', () => {
    mainWindow = null;
    stopSchedule();
  });
}

async function runCheck(manual: boolean): Promise<UpdateStatus | null> {
  if (!app.isPackaged) return null;
  if (manual) {
    manualCheck = true;
  } else if (status?.state === 'downloading' || status?.state === 'downloaded') {
    // Already on its way in; a background check has nothing to add.
    return status;
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    // With automatic download on, the download carries on after the check
    // and rejects if it fails. The 'error' event reports that; catch it here
    // so it isn't an unhandled rejection.
    result?.downloadPromise?.catch(() => {});
  } catch {
    // Reported through the 'error' event.
  } finally {
    if (manual) manualCheck = false;
  }
  return status;
}

/** Check now, on the user's behalf. Resolves to the status once the check is
 *  done, or null in a dev build. */
export function checkForUpdate(): Promise<UpdateStatus | null> {
  return runCheck(true);
}

async function startDownload(manual: boolean): Promise<void> {
  if (!app.isPackaged) return;
  manualDownload = manual;
  if (found) setStatus({ state: 'downloading', info: found, percent: 0, manual });
  try {
    await autoUpdater.downloadUpdate();
  } catch {
    // Reported through the 'error' event.
  }
}

/** Download the update the last check found (automatic download off). */
export function downloadUpdate(): Promise<void> {
  return startDownload(true);
}

/** Follow the "Download updates automatically" setting. Turning it on with
 *  an update already found starts that download. Nothing in a dev build:
 *  updates are off there, and reaching for the updater can throw (it refuses
 *  an app version that isn't semver), which failed every settings save. */
export function applyUpdateSettings(settings: Pick<GroveBenchSettings, 'autoDownloadUpdates'>) {
  if (!app.isPackaged) return;
  downloadByItself = settings.autoDownloadUpdates;
  autoUpdater.autoDownload = downloadByItself;
  if (settings.autoDownloadUpdates && status?.state === 'available') void startDownload(false);
}

/** The app was started again while it was closing. With an update ready, the
 *  installer runs now and would stop a copy opened beside it: it opens the
 *  app itself when it's done. False without one, when the caller does. */
export function reopenWithUpdate(): boolean {
  if (!app.isPackaged || standing?.state !== 'downloaded' || installerGone() || whyNotInstall()) return false;
  if (installer) noteUpdateStarting(standing.info.version, installer);
  autoUpdater.quitAndInstall(true, true);
  return true;
}

/** The app is closing: electron-updater installs a downloaded update once it
 *  has, unless there is no room to. The update is then kept, and the next
 *  run finds it, downloaded, and says what it needs. */
export function installOnQuit(): void {
  // After Restart to update, the installer already runs.
  if (!app.isPackaged || standing?.state !== 'downloaded' || restarting) return;
  const cantInstall = whyNotInstall();
  if (cantInstall) logger.warn(`Not installing ${standing.info.version}: ${cantInstall}`);
  else if (installer && !installerGone()) noteUpdateStarting(standing.info.version, installer);
  autoUpdater.autoInstallOnAppQuit = !cantInstall;
}

export function getUpdateState(): UpdateState {
  return { currentVersion: app.getVersion(), enabled: app.isPackaged, status };
}

/**
 * Stop every agent and shell the way quitting does, then install the
 * downloaded update and reopen the app. Cleanup has to finish first: the
 * installer stops every process still running from the install folder a
 * second or two after it starts.
 */
export async function restartToUpdate(): Promise<void> {
  // A second quitAndInstall() call clears electron-updater's record of the
  // first, and its quit hook would then start the installer again.
  if (!app.isPackaged || status?.state !== 'downloaded' || restarting) return;
  if (installerGone()) {
    // Restarting would close the app and open nothing.
    logger.warn(`The downloaded update is gone (${installer}); downloading it again`);
    await startDownload(true);
    return;
  }
  // Free space changes, so it is read again.
  setStatus({ state: 'downloaded', info: status.info });
  if (status.cantInstall) {
    logger.warn(`Not installing ${status.info.version}: ${status.cantInstall}`);
    return;
  }
  restarting = true;
  const { version } = status.info;
  logger.info(`Restarting to install ${version}`);
  await shutdown();
  if (installer) noteUpdateStarting(version, installer);
  // Silent, since the user has already chosen to update; reopen afterwards.
  autoUpdater.quitAndInstall(true, true);
}
