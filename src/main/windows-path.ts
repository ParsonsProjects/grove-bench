/**
 * Folders added to PATH since Grove Bench started. An installer adds its own
 * to the PATH Windows saves for the user, but a running program keeps the one
 * it was started with, so an agent installed from the command Grove shows
 * would stay "not installed" until a restart.
 */
import path from 'node:path';
import { runInAgentHost } from './process-host-run.js';
import { logger } from './logger.js';

/**
 * The command that reads the saved PATHs, the computer's and then the
 * user's, for cmd.exe: reg.exe, from System32 as chcp.com is, so nothing on
 * PATH can stand in for them. reg.exe writes in its console's code page,
 * which has no é on many PCs and no Ł on most, so that is set to UTF-8 first;
 * the console is this command's own, and hidden. With no PATH of the user's
 * own reg.exe exits 1, which is no failure.
 *
 * Never PowerShell, which would print them filled in: AVG and Avast take a
 * hidden PowerShell started by the app for malware, and quarantine the app
 * (process-tree-kill.ts).
 */
function readSavedPathCommand(): string[] {
  const program = (name: string) => `"${path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name)}"`;
  const query = (registryKey: string) => `${program('reg.exe')} query "${registryKey}" /v Path`;
  return [
    program('chcp.com'), '65001', '>nul', '&&',
    `(${query('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')} & ${query('HKCU\\Environment')} & exit 0)`,
  ];
}

/** Values a folder can't hold: what a character that didn't survive the
 *  console's code page was replaced with. */
const GARBLED = /[\uFFFD?]/;

/**
 * The folders in what reg.exe printed, each on PATH's own separator. Those
 * in a REG_EXPAND_SZ value get their variables (%USERPROFILE%) from `env`, as
 * Windows fills them in. One that came back garbled, or with a variable this
 * process doesn't have, is left out: it would name a folder that isn't there.
 */
export function savedPathIn(printed: string, env: Record<string, string | undefined> = process.env): string {
  const variables = new Map(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  return [...printed.matchAll(/^ +Path +REG_(EXPAND_)?SZ +(.*)$/gim)].flatMap(([, expand, value]) => folders(value).flatMap((folder) => {
    let whole = !GARBLED.test(folder);
    const filled = expand === undefined ? folder : folder.replace(/%([^%]+)%/g, (_, name: string) => {
      const variable = variables.get(name.toUpperCase());
      if (variable === undefined) whole = false;
      return variable ?? '';
    });
    // A variable can hold several folders.
    return whole ? folders(filled) : [];
  })).join(';');
}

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

/** What `look` finds. When the last look found nothing either (`missing`),
 *  the program may have been installed since: it looks again with the folders
 *  added to PATH meanwhile, by this or by another check. */
export async function findInstalled<T>(look: () => Promise<T | null | undefined>, missing: boolean): Promise<T | null | undefined> {
  const before = process.env.PATH;
  const found = await look();
  if (found || !missing) return found;
  await refreshWindowsPath();
  return process.env.PATH === before ? found : look();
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
    const [file, ...args] = readSavedPathCommand();
    const { stdout } = await runInAgentHost(file, args, { shell: true, timeout: 10_000, idempotent: true });
    const current = process.env.PATH ?? '';
    const next = withSavedPath(current, savedPathIn(String(stdout)));
    if (next === current) return false;
    process.env.PATH = next;
    return true;
  } catch (e) {
    logger.warn('[windows-path] could not read the saved PATH:', e);
    return false;
  }
}
