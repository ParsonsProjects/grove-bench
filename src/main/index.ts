import { app, BrowserWindow, ipcMain, Menu, nativeTheme, powerMonitor, screen } from 'electron';
import path from 'node:path';
import { registerHandlers, appEvents } from './ipc.js';
import { sessionManager } from './agent-session.js';
import { folderHolding } from './worktree-files.js';
import { worktreeManager } from './worktree-manager.js';
import { keepOnScreen, loadWindowState, trackWindowState } from './window-state.js';
import { flushPendingSaves, loadTrayIntroduced, saveTrayIntroduced } from './app-state.js';
import { closeToTray } from './close-to-tray.js';
import { restoreAttentionBadge } from './attention-badge.js';
import * as settings from './settings.js';
import { catalogs } from './catalogs.js';
import { logger } from './logger.js';
import { terminalManager } from './terminal.js';
import { previewManager } from './preview.js';
import { IPC, type CutOffReason } from '../shared/types.js';
import { followDefaultAgent, initAdapters, refreshAgentModels } from './adapters/index.js';
import { initAutoUpdater, installOnQuit, reopenWithUpdate } from './auto-updater.js';
import { tellUpdateUnderway, updateUnderway } from './update-note.js';
import { installProcessErrorHandlers, reloadWhenPageCrashes, tellOfDamagedFiles } from './crash-handling.js';
import { removeOldTempFiles, takeDamagedFiles } from './json-file.js';
import { appMenuTemplate } from './app-menu.js';
import { installSpellcheckMenu } from './spellcheck.js';
import { loadOnlyAppFiles, lockToAppPage } from './window-guard.js';
import { runQuitCleanup } from './quit-cleanup.js';
import { linksUnderway } from './link-project.js';
import { cloneRunning, stopClone } from './new-project.js';
import { handleAttachmentProtocol, registerAttachmentScheme, removeDeletedFolders } from './attachments.js';
import { freezeLog, startStallWatch } from './freeze-log.js';
import { closePerfLog } from './perf-log.js';
import { startHealthLog } from './perf-health.js';
import { measureSystem } from './perf-system.js';
import { agentHostPid, startProcessHost, stopProcessHost } from './process-host.js';
import { gitSettled, gitUnderway } from './git-underway.js';
import { measureProcesses, windowsExeName } from './process-memory.js';
import { startSkillScheduler, stopSkillScheduler } from './skill-schedules.js';
import { recheckGhLogin } from './gh.js';
import { ChildProcess } from 'node:child_process';

// Time every process launch from the start: on Windows each one blocks the
// main process until the OS has created it (freeze-log.ts).
freezeLog.timeProcessLaunches(ChildProcess.prototype);

// Keep userData path consistent across dev and packaged builds.
// In dev mode Electron defaults to "Electron"; electron-builder uses productName
// "Grove Bench".  Force it to the package.json "name" so all builds share the
// same data directory as the original Electron Forge build.
app.name = 'grove-bench';
app.setPath('userData', path.join(app.getPath('appData'), 'grove-bench'));

// One copy at a time. Every build uses the data folder above, so a second
// copy (a second launch, or the installed app beside `npm start`) would
// resume the same threads, start a second agent on each transcript and
// write the same event logs. It hands over to the first, which shows its
// window, and quits. Electron keys the lock on the data folder, so it is
// taken after setPath.
const isFirstCopy = app.requestSingleInstanceLock();
if (!isFirstCopy) {
  const message = 'Grove Bench is already running with this data folder; showing its window instead';
  logger.info(message);
  console.log(message);
  app.quit();
}

// The version an installer is putting in place right now. This copy then says
// so and closes, before any thread comes back: the installer stops whatever
// runs from the install folder. The lock is let go, as the installer may open
// the new version at any moment.
const updatingTo = isFirstCopy && app.isPackaged ? updateUnderway(app.getVersion()) : null;
if (updatingTo) {
  logger.info(`Version ${updatingTo} is being installed; closing until it is`);
  app.releaseSingleInstanceLock();
}

// Set the App User Model ID so Windows can associate the pinned taskbar
// shortcut with the running application (prevents icon from disappearing).
app.setAppUserModelId('com.parsonsprojects.grove-bench');

// Register agent adapters before anything else uses them. The user's own
// ACP agents and other Claude accounts come from settings, so a change
// applies after a restart. The default agent follows Settings as it changes.
const launchSettings = settings.loadSettings();
initAdapters(launchSettings.acpAgents, launchSettings.claudeAccounts);
followDefaultAgent(settings.getSettings);

// Custom schemes can only be registered before the app is ready.
registerAttachmentScheme();

// Time IPC handlers before they are registered, so the freeze log can name
// the calls that ran while the main process was blocked.
freezeLog.timeIpcHandlers(ipcMain);
registerHandlers();

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;

// Log uncaught errors and forward them to the renderer instead of letting
// Electron's crash dialog take every agent session down with it.
installProcessErrorHandlers({ getWindow: () => mainWindow });

/** The app's .ico, for the window and the tray. */
function appIcon(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.ico')
    : path.join(__dirname, '..', '..', 'src', 'main', 'icon.ico');
}

function createWindow() {
  const state = keepOnScreen(loadWindowState(), screen.getAllDisplays().map((d) => d.workArea));

  mainWindow = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
    title: 'Grove Bench',
    show: false,
  });

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  trackWindowState(mainWindow);
  previewManager.setWindow(mainWindow);

  // Apply persisted settings on startup, the theme before the page loads so
  // it doesn't open dark and then switch
  settings.applyImmediateEffects(mainWindow, settings.loadSettings());
  // With the theme on System, Windows can switch it while the app runs
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(settings.windowBackground());
  });

  // Spell checker setup (the renderer draws the suggestion menu)
  installSpellcheckMenu(mainWindow.webContents);
  lockToAppPage(mainWindow.webContents);
  reloadWhenPageCrashes(mainWindow);
  loadOnlyAppFiles(mainWindow.webContents.session, path.join(__dirname, '../renderer'));

  if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Stop the taskbar flash (started by OS notifications) once the user returns,
  // and tell the renderer, which reads the git status again: the page's own
  // focus event misses a return to the Preview tab's page.
  mainWindow.on('focus', () => {
    mainWindow?.flashFrame(false);
    mainWindow?.webContents.send(IPC.WINDOW_FOCUS);
    recheckGhLogin();
  });
  // What comes in the open thread from here on hasn't been seen. A window
  // that closes loses the focus too, with its page gone or going.
  mainWindow.on('blur', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(IPC.WINDOW_BLUR);
  });

  initAutoUpdater(mainWindow, { shutdown: () => shutdown('update') });

  // Close to tray (close-to-tray.ts): hides the window instead of closing
  // it when the setting says so, or first offers that.
  mainWindow.on('close', (event) => closeToTray.onClose(event));
  mainWindow.on('show', () => {
    closeToTray.onShow();
    if (mainWindow) restoreAttentionBadge(mainWindow);
  });
  // Windows is logging off or shutting down: it closes for real. Electron
  // emits no before-quit then ("will not be emitted if the app is closed due
  // to a shutdown/restart of the system or a user logout"), so what a quit
  // saves is saved here, synchronously. The turns cut off go first: app-state
  // is at most half a second behind, and each write leaves its file whole.
  // Chromium writes what the window saved (unsent messages, the queue) a few
  // seconds late, and may not get to it once the session ends.
  mainWindow.on('query-session-end', () => {
    sessionManager.noteWorking();
    mainWindow?.webContents.session.flushStorageData();
  });
  mainWindow.on('session-end', () => {
    quitReason = 'windows';
    closeToTray.markQuitting();
    sessionManager.endWithWindows();
    flushPendingSaves();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    // The agent's Preview pages are hidden windows; close them so the app quits.
    previewManager.setWindow(null);
    previewManager.closeAll();
  });

  logger.info('Grove Bench started');
}

/** Quitting has begun. */
let closing = false;
/** Started again while it was closing: it opens again once it has. */
let openAgain = false;

// A second copy was started: it quits, and this one comes to the front.
app.on('second-instance', () => {
  // An update opens the app again itself.
  if (closing && quitReason === 'quit') openAgain = true;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

void app.whenReady().then(() => {
  // A second copy only hands over (above), and opens nothing.
  if (!isFirstCopy) return;
  if (updatingTo) {
    void tellUpdateUnderway(updatingTo).finally(() => app.exit(0));
    return;
  }
  // git and gh launch from here on in utility processes, so a slow launch
  // can't freeze the window (process-host.ts). First, before the window
  // starts asking for git status: what it asks for before the host is up
  // waits for it.
  startProcessHost();
  handleAttachmentProtocol((id, filePath) => {
    const worktree = worktreeManager.getWorktree(id);
    return worktree && folderHolding(worktree, filePath).path;
  });
  void removeDeletedFolders();
  void removeOldTempFiles(app.getPath('userData'));
  // Before the window: without one, Electron adds a menu that reloads it.
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(app.isPackaged)));
  createWindow();
  closeToTray.install({
    getWindow: () => mainWindow,
    iconPath: appIcon(),
    closeAction: () => settings.getSettings().closeWindow,
    setCloseAction: (closeWindow) => {
      settings.saveSettings({ ...settings.getSettings(), closeWindow });
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.SETTINGS_CHANGED, { closeWindow });
    },
    working: () => sessionManager.workingCount,
    introduced: loadTrayIntroduced,
    setIntroduced: saveTrayIntroduced,
  });

  // Background worktree sweep. The first run waits until the renderer has
  // finished restoring sessions (disk and CPU are busiest then), with a
  // 60s fallback if that signal never arrives; then every 15 minutes.
  const runSweep = () => {
    worktreeManager.sweepStaleWorktrees().catch((e) => {
      logger.warn('Background worktree sweep failed:', e);
    // After it: a thread whose delete was cut off with its worktree already
    // gone is still listed until then, and would keep its conversation.
    }).finally(() => sessionManager.finishDeletedConversations());
  };
  let firstSweepScheduled = false;
  const scheduleFirstSweep = () => {
    if (firstSweepScheduled) return;
    firstSweepScheduled = true;
    setTimeout(runSweep, 5_000);
  };
  appEvents.once('restore-complete', scheduleFirstSweep);
  // With the same fallback, as a restore that fails never says it is done.
  const tellOfDamage = () => tellOfDamagedFiles(mainWindow, takeDamagedFiles());
  appEvents.once('restore-complete', tellOfDamage);
  setTimeout(tellOfDamage, 60_000);
  setTimeout(scheduleFirstSweep, 60_000);

  // The ACP Registry and models.dev (catalogs.ts): at most once a day, after
  // the restore, and only while the user allows it (Settings > Privacy).
  appEvents.once('restore-complete', () => setTimeout(() => {
    if (settings.getSettings().onlineCatalogs) void catalogs.refresh();
  }, 10_000));
  // Each agent's model list, read from its program once per launch, so the
  // model pickers are current before the first thread starts.
  appEvents.once('restore-complete', () => setTimeout(() => {
    refreshAgentModels().catch((e) => logger.warn('Reading the agents\' model lists failed:', e));
  }, 5_000));
  const scheduleSweep = () => setTimeout(() => { runSweep(); scheduleSweep(); }, 15 * 60_000);
  scheduleSweep();

  // Skills on a schedule (skill-schedules.ts). Started once the window has
  // its threads back, since it starts the scheduled threads, with a 60s
  // fallback as for the sweep: a restore that fails never says it is done.
  const startSchedules = () => startSkillScheduler(() => mainWindow);
  appEvents.once('restore-complete', startSchedules);
  setTimeout(startSchedules, 60_000);

  // Note in the performance log whenever the main process stops
  // responding, and sum up how the app is doing every few minutes.
  startStallWatch(powerMonitor);
  startHealthLog({
    takeFreezeStats: freezeLog.takeStats,
    getAppMetrics: () => app.getAppMetrics(),
    counts: () => {
      const sessions = sessionManager.listSessions();
      return {
        conversations: sessions.length,
        asleep: sessions.filter((s) => s.status === 'sleeping').length,
        terminals: terminalManager.count,
      };
    },
    // The agents' processes aren't Electron's (Windows only, listed in the
    // agent host). In dev mode, also the npm and Vite processes above us.
    processes: () => measureProcesses({
      agents: () => sessionManager.agentProcesses(),
      agentHostPid,
      main: { pid: process.pid, exe: windowsExeName(process.execPath) },
      devServer: !app.isPackaged,
    }),
    // The whole PC's CPU, disks and memory through each period (Windows only,
    // sampled in the agent host), to tell busy cores, a busy disk and paging
    // apart from an antivirus holding launches and writes.
    system: (windowMs) => measureSystem(windowMs),
  });

  // ─── Power monitor: flush state on suspend, health-check on resume ───
  powerMonitor.on('suspend', () => {
    logger.info('System suspending — flushing pending state saves');
    flushPendingSaves();
    sessionManager.captureSuspendState();
  });

  powerMonitor.on('resume', () => {
    logger.info('System resumed — running session health checks');
    const resumeIds = sessionManager.healthCheckAll();
    // Tell the renderer which tabs died during sleep so it can resume them all
    // (not just the focused one) instead of letting them drop to Inactive.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.POWER_RESUME, resumeIds);
    }
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// After shutdown (before-quit waits for it), so the agents' last git calls
// still had the host; stopping it first means its exit isn't taken for a crash.
app.on('will-quit', () => {
  stopProcessHost();
  installOnQuit();
  if (openAgain && !reopenWithUpdate()) app.relaunch();
  // A stall seen at the last tick waits for the next one, which won't come.
  freezeLog.flush();
});

/** Nothing running: no live conversation, none being set up, none still
 *  closing (one closed just before quitting), no project being added to one,
 *  no terminal, no clone, and no thread with messages still to be saved. */
function nothingRunning(): boolean {
  // Nor a commit or a push from the window.
  if (gitUnderway()) return false;
  return sessionManager.count === 0 && sessionManager.pendingSetupCount === 0 && sessionManager.closingCount === 0 && !sessionManager.threadsUnsaved && linksUnderway().length === 0 && terminalManager.count === 0 && !cloneRunning();
}

let shutdownDone: Promise<void> | null = null;

/** Why Grove Bench is quitting, for the turns it cuts off (cut-off.ts):
 *  Windows ending the session sets it before the quit. */
let quitReason: CutOffReason = 'quit';

/**
 * Graceful shutdown: stop every agent and shell, and a clone still running,
 * and let git finish what it is doing (git-underway.ts). Worktrees, branches and
 * checkpoints are left alone; conversations reopen on the next launch.
 * Runs once: quitting and "Restart to update" both wait on it.
 */
function shutdown(reason: CutOffReason = quitReason): Promise<void> {
  closing = true;
  if (reason === 'update') quitReason = reason;
  shutdownDone ??= (async () => {
    // Restart to update comes here before before-quit: no schedule may
    // start a thread while the others are closing.
    stopSkillScheduler();
    if (nothingRunning()) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.APP_CLOSING);
    }
    logger.info(`Closing ${sessionManager.count} sessions...`);
    // closeAll() also waits for conversations already closing or being set up.
    await runQuitCleanup(() => Promise.all([terminalManager.killAll(), sessionManager.closeAll(reason), stopClone(), gitSettled()]));
  })();
  return shutdownDone;
}

app.on('before-quit', (event) => {
  closing = true;
  // The window closes for real from here on, whatever closing it does.
  closeToTray.markQuitting();
  // App-state changes (open tabs, groups, …) not in the file yet, waiting to
  // be saved or on their way in the background: written synchronously, since
  // a background save might not finish before the process exits.
  flushPendingSaves();
  // No schedule starts a thread while the app shuts down.
  stopSkillScheduler();
  if (isQuitting) return;
  if (!shutdownDone && nothingRunning()) {
    void logger.close();
    void closePerfLog();
    return;
  }

  event.preventDefault();
  isQuitting = true;
  void shutdown().finally(() => {
    void logger.close();
    void closePerfLog();
    app.quit();
  });
});
