/**
 * Folders added to PATH since Grove Bench started. An installer adds its own
 * to the PATH Windows saves for the user, but a running program keeps the one
 * it was started with, so an agent installed from the command Grove shows
 * would stay "not installed" until a restart.
 */
import { runInAgentHost } from './process-host-run.js';
import { logger } from './logger.js';

/** The saved PATHs, the computer's and then the user's, with the variables in
 *  them filled in. PowerShell rather than reg.exe, which writes a folder
 *  under a user name such as José in the console's own code page. */
const READ_SAVED_PATH = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path', 'Machine'); [Environment]::GetEnvironmentVariable('Path', 'User')";

const folders = (value: string) => value.split(/[;\r\n]+/).map((f) => f.trim()).filter(Boolean);
const key = (folder: string) => folder.replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase();

/** `current` with the folders of `saved` it doesn't have at the end, so what
 *  it finds today it still finds in the same place. */
export function withSavedPath(current: string, saved: string): string {
  const have = new Set(folders(current).map(key));
  const added = folders(saved).filter((f) => {
    if (have.has(key(f))) return false;
    have.add(key(f));
    return true;
  });
  return added.length > 0 ? [current.replace(/;+$/, ''), ...added].filter(Boolean).join(';') : current;
}

let running: Promise<boolean> | null = null;

/** Take new folders into Grove's own PATH, which the programs it starts get.
 *  True when there were any. Agents checked together share one read. */
export function refreshWindowsPath(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  running ??= readSavedPath().finally(() => { running = null; });
  return running;
}

async function readSavedPath(): Promise<boolean> {
  try {
    const { stdout } = await runInAgentHost('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', READ_SAVED_PATH], { timeout: 10_000, idempotent: true });
    const current = process.env.PATH ?? '';
    const next = withSavedPath(current, String(stdout));
    if (next === current) return false;
    process.env.PATH = next;
    return true;
  } catch (e) {
    logger.warn('[windows-path] could not read the saved PATH:', e);
    return false;
  }
}
