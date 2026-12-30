import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TERMINAL_SHELLS, type TerminalShell } from '../shared/types.js';
import { runProcess } from './process-host.js';

/** A program to start in a thread's terminal. */
export interface ShellProgram {
  file: string;
  args: string[];
  /** Set on top of the app's own environment. */
  env?: Record<string, string>;
}

type Env = Record<string, string | undefined>;
const win = path.win32;

/** Whether there's a file at `file`. Not followed: PowerShell from the
 *  Microsoft Store is a link that Windows starts but Node can't open. */
async function isFile(file: string): Promise<boolean> {
  try {
    return !(await fs.lstat(file)).isDirectory();
  } catch {
    return false;
  }
}

/** The first of `files` that is there. */
async function firstFile(files: string[]): Promise<string | null> {
  for (const file of files) if (await isFile(file)) return file;
  return null;
}

/** `parts` under the folder in an environment variable, if it's set. */
function under(dir: string | undefined, ...parts: string[]): string[] {
  return dir ? [win.join(dir, ...parts)] : [];
}

/** PATH's folders, without network ones: with the network gone, looking in
 *  one can take many seconds, and the terminal waits for it. */
function pathDirs(env: Env): string[] {
  return (env.PATH ?? env.Path ?? '')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => /^[a-z]:[\\/]/i.test(dir));
}

/** Git for Windows' folder: where its installer puts it, else the one the
 *  git on PATH is in. Known by git-bash.exe, so that other bash.exe files
 *  (WSL's, MSYS2's) aren't taken for it. */
async function findGitFolder(env: Env): Promise<string | null> {
  const folders = [
    ...under(env.ProgramFiles, 'Git'),
    ...under(env.LOCALAPPDATA, 'Programs', 'Git'),
    ...under(env['ProgramFiles(x86)'], 'Git'),
  ];
  for (const folder of folders) if (await isFile(win.join(folder, 'git-bash.exe'))) return folder;
  for (const dir of pathDirs(env)) {
    if (!(await isFile(win.join(dir, 'git.exe')))) continue;
    const found = await firstFile([
      win.join(dir, '..', 'git-bash.exe'), // Git\cmd
      win.join(dir, '..', '..', 'git-bash.exe'), // Git\mingw64\bin
      win.join(dir, '..', 'apps', 'git', 'current', 'git-bash.exe'), // scoop\shims
    ]);
    if (found) return win.dirname(found);
  }
  return null;
}

/** bash itself, not Git\bin\bash.exe: that only starts this one and waits.
 *  Closing the terminal ends what the shell started first, which would end
 *  it too, before node-pty closes its console (process-tree.ts). */
async function gitBash(env: Env): Promise<ShellProgram | null> {
  const folder = await findGitFolder(env);
  const file = folder && await firstFile([win.join(folder, 'usr', 'bin', 'bash.exe')]);
  if (!file) return null;
  // Which of its tool folders the login script puts on PATH.
  const system = await firstFile(['mingw64', 'clangarm64', 'mingw32'].map((dir) => win.join(folder, dir, 'bin', 'git.exe')));
  const MSYSTEM = system ? win.basename(win.dirname(win.dirname(system))).toUpperCase() : 'MINGW64';
  // CHERE_INVOKING: stay in the worktree. Some setups' login scripts go to
  // the home folder without it.
  return { file, args: ['--login', '-i'], env: { MSYSTEM, CHERE_INVOKING: '1' } };
}

const REG_TIMEOUT_MS = 5000;

/** WSL, once it has a Linux distribution. Windows comes with a wsl.exe that
 *  only offers to install WSL. */
async function wsl(env: Env, system: string): Promise<ShellProgram | null> {
  const file = await firstFile([
    // The one in System32 may only start this one and wait (see gitBash).
    ...under(env.ProgramFiles, 'WSL', 'wsl.exe'),
    win.join(system, 'wsl.exe'),
  ]);
  if (!file) return null;
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss';
  try {
    const { exitCode } = await runProcess(win.join(system, 'reg.exe'), ['query', key, '/v', 'DefaultDistribution'], { timeout: REG_TIMEOUT_MS, reject: false });
    return exitCode === 0 ? { file, args: [] } : null;
  } catch {
    return null;
  }
}

/** The program for a shell, or null when this PC can't run it. */
export async function findShell(shell: TerminalShell, env: Env = process.env): Promise<ShellProgram | null> {
  const system = win.join(env.SystemRoot ?? 'C:\\Windows', 'System32');
  const program = (file: string | null, args: string[] = []): ShellProgram | null => (file ? { file, args } : null);
  switch (shell) {
    case 'cmd':
      return { file: env.COMSPEC || 'cmd.exe', args: [] };
    case 'powershell':
      return program(await firstFile([win.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')]), ['-NoLogo']);
    case 'pwsh':
      return program(await firstFile([
        ...under(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
        ...under(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
        ...pathDirs(env).map((dir) => win.join(dir, 'pwsh.exe')),
      ]), ['-NoLogo']);
    case 'git-bash':
      return gitBash(env);
    case 'wsl':
      return wsl(env, system);
  }
}

/** The shells on this PC, to pick from in Settings. */
export async function foundShells(env: Env = process.env, platform = process.platform): Promise<TerminalShell[]> {
  if (platform !== 'win32') return [];
  const found = await Promise.all(TERMINAL_SHELLS.map(async (shell) => (await findShell(shell, env)) !== null));
  return TERMINAL_SHELLS.filter((_, i) => found[i]);
}

/** What to start in a terminal. A picked shell that can't run gives Command
 *  Prompt, with `missingShell` to say so. */
export async function shellToStart(
  picked: TerminalShell, env: Env = process.env, platform = process.platform,
): Promise<{ program: ShellProgram; missingShell?: TerminalShell }> {
  if (platform !== 'win32') return { program: { file: env.SHELL || '/bin/bash', args: [] } };
  const program = await findShell(picked, env);
  if (program) return { program };
  return { program: { file: env.COMSPEC || 'cmd.exe', args: [] }, missingShell: picked };
}
