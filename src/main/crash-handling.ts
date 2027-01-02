/**
 * Global error handling for the main process.
 *
 * Without these handlers an uncaught exception shows Electron's generic
 * "A JavaScript error occurred in the main process" dialog and kills the app,
 * taking every agent session with it. Instead we log the error to the file
 * log, forward it to the renderer (toast + optional crash report), and keep
 * running: a stray rejection in one session's git call is not a reason to
 * drop the other sessions.
 */
import path from 'node:path';
import { app, dialog, type BrowserWindow } from 'electron';
import { IPC } from '../shared/types.js';
import type { AppErrorReport } from '../shared/types.js';
import type { DamagedFile } from './json-file.js';
import { logger } from './logger.js';

/** Forwarding is rate-limited so a tight error loop can't flood the renderer. */
const FORWARD_WINDOW_MS = 60_000;
const FORWARD_MAX_PER_WINDOW = 20;

/**
 * Rejections the agent SDK leaves behind while a query is torn down. Stopping
 * or closing a conversation closes the SDK transport; control responses still
 * in flight (e.g. a permission decision written back after pending
 * permissions were denied) then fail to write, and the SDK's retry in its
 * catch block escapes as an unhandled rejection. Expected and harmless, so
 * they are logged at debug level instead of reported.
 */
const SDK_TEARDOWN_REJECTIONS = [
  'Operation aborted',
  'ProcessTransport is not ready for writing',
  'Cannot write to terminated process',
  'Cannot write to process that exited', // followed by a variable code/signal
  'Claude Code process aborted by user',
];

export function isExpectedTeardownRejection(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : String(reason);
  return SDK_TEARDOWN_REJECTIONS.some((m) => message.startsWith(m));
}

/** Message + stack for anything `throw`n or rejected with. */
export function describeError(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) {
    return { message: err.message || err.name || 'Error', stack: err.stack };
  }
  if (typeof err === 'string') return { message: err };
  if (err && typeof err === 'object') {
    const maybe = err as { message?: unknown; stack?: unknown };
    if (typeof maybe.message === 'string') {
      return { message: maybe.message, stack: typeof maybe.stack === 'string' ? maybe.stack : undefined };
    }
    try { return { message: JSON.stringify(err) }; } catch { /* fall through */ }
  }
  return { message: String(err) };
}

export function buildReport(kind: string, err: unknown, source: AppErrorReport['source'] = 'main', now = Date.now()): AppErrorReport {
  const { message, stack } = describeError(err);
  return { source, kind, message, ...(stack ? { stack } : {}), timestamp: now };
}

/** Sliding-window limiter. Exported for tests. */
export class ForwardLimiter {
  private stamps: number[] = [];
  constructor(private readonly max = FORWARD_MAX_PER_WINDOW, private readonly windowMs = FORWARD_WINDOW_MS) {}
  allow(now = Date.now()): boolean {
    this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
    if (this.stamps.length >= this.max) return false;
    this.stamps.push(now);
    return true;
  }
}

export interface ProcessErrorHandlerOptions {
  getWindow: () => BrowserWindow | null;
  /** Injected for tests; defaults to the real `process`. */
  proc?: Pick<NodeJS.Process, 'on'>;
  limiter?: ForwardLimiter;
}

/** Log a report and forward it to the renderer (subject to the limiter). */
export function handleMainError(
  report: AppErrorReport,
  getWindow: () => BrowserWindow | null,
  limiter: ForwardLimiter,
): void {
  logger.error(`[${report.kind}] ${report.message}`, report.stack ?? '');
  if (!limiter.allow(report.timestamp)) return;
  try {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC.APP_ERROR, report);
    }
  } catch (e) {
    // Never let the error handler itself throw.
    logger.warn('Failed to forward main-process error to renderer:', e);
  }
}

/** Page crashes in a minute before the user is asked whether to go on. */
const RELOADS_PER_MINUTE = 3;

/** Load the window's page again when its process dies, which leaves it blank
 *  while the threads work on in this one. */
export function reloadWhenPageCrashes(win: BrowserWindow, limiter = new ForwardLimiter(RELOADS_PER_MINUTE)): void {
  win.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (reason === 'clean-exit') return;
    logger.error(`The window's page crashed: ${reason} (${exitCode})`);
    const reload = () => { if (!win.isDestroyed()) win.webContents.reload(); };
    if (limiter.allow()) return reload();
    void dialog.showMessageBox(win, {
      type: 'error',
      message: "Grove Bench's window keeps crashing",
      detail: 'Your threads are still running. Load the window again, or quit, which stops them; they reopen the next time.',
      buttons: ['Load again', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).then(({ response }) => (response === 1 ? app.quit() : reload()));
  });
}

/** What the files hold that can't be fetched again, by name. */
const SAVED: Record<string, string> = {
  'app-state.json': 'your projects, open threads and layout',
  'settings.json': 'your settings',
  'credentials.json': 'your saved API keys',
  'bookmarks.json': 'your bookmarks',
  'follow-ups.json': 'your follow-ups',
};

/** Tell the user of saved files that were damaged, so start afresh. */
export function tellOfDamagedFiles(win: BrowserWindow | null, files: readonly DamagedFile[]): void {
  const lost = files.filter(({ file }) => path.basename(file) in SAVED);
  if (lost.length === 0 || !win || win.isDestroyed()) return;
  void dialog.showMessageBox(win, {
    type: 'warning',
    message: "Some of what Grove Bench had saved couldn't be read",
    detail: lost.map(({ file, copy }) => `The file with ${SAVED[path.basename(file)]} was damaged, so they start afresh. ${
      copy ? `What was in it is kept in:\n${copy}` : `It couldn't be copied, so what was in it may be lost:\n${file}`}`).join('\n\n'),
    buttons: ['OK'],
    noLink: true,
  });
}

/** Log a renderer-reported error to the file log (the renderer already
 *  showed it). */
export function logRendererError(report: AppErrorReport): void {
  const where = report.sessionId ? ` session=${report.sessionId}` : '';
  logger.error(`[renderer:${report.kind}${where}] ${report.message}`, report.stack ?? '');
}

/** Install `uncaughtException` / `unhandledRejection` handlers. Idempotent
 *  per `proc`. */
export function installProcessErrorHandlers(opts: ProcessErrorHandlerOptions): void {
  const proc = opts.proc ?? process;
  const limiter = opts.limiter ?? new ForwardLimiter();
  proc.on('uncaughtException', (err: unknown) => {
    handleMainError(buildReport('uncaughtException', err), opts.getWindow, limiter);
  });
  proc.on('unhandledRejection', (reason: unknown) => {
    if (isExpectedTeardownRejection(reason)) {
      logger.debug(`[unhandledRejection] Suppressed expected SDK teardown error: ${describeError(reason).message}`);
      return;
    }
    handleMainError(buildReport('unhandledRejection', reason), opts.getWindow, limiter);
  });
}
