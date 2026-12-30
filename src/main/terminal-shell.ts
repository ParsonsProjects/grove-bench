import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TERMINAL_SHELLS, type TerminalShell } from '../shared/types.js';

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

function pathDirs(env: Env): string[] {
  return (env.PATH ?? env.Path ?? '')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => win.isAbsolute(dir));
}

/** Git Bash comes with Git for Windows: beside the git on PATH, else where
 *  its installer puts it. Never a bash.exe from PATH, which can be WSL's. */
async function findGitBash(env: Env): Promise<string | null> {
  for (const dir of pathDirs(env)) {
    if (!(await isFile(win.join(dir, 'git.exe')))) continue;
    const found = await firstFile([
      win.join(dir, '..', 'bin', 'bash.exe'), // Git\cmd
      win.join(dir, '..', '..', 'bin', 'bash.exe'), // Git\mingw64\bin
      win.join(dir, '..', 'apps', 'git', 'current', 'bin', 'bash.exe'), // scoop\shims
    ]);
    if (found) return found;
  }
  return firstFile([
    ...under(env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
    ...under(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'),
    ...under(env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
  ]);
}

/** The program for a shell, or null when it isn't on this PC. */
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
        ...pathDirs(env).map((dir) => win.join(dir, 'pwsh.exe')),
        ...under(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
        ...under(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe'),
      ]), ['-NoLogo']);
    case 'git-bash': {
      const file = await findGitBash(env);
      // Stay in the worktree: some setups' login scripts go to the home
      // folder without it.
      return file ? { file, args: ['--login', '-i'], env: { CHERE_INVOKING: '1' } } : null;
    }
    case 'wsl':
      return program(await firstFile([win.join(system, 'wsl.exe')]));
  }
}

/** The shells on this PC, to pick from in Settings. */
export async function foundShells(env: Env = process.env, platform = process.platform): Promise<TerminalShell[]> {
  if (platform !== 'win32') return [];
  const found = await Promise.all(TERMINAL_SHELLS.map(async (shell) => (await findShell(shell, env)) !== null));
  return TERMINAL_SHELLS.filter((_, i) => found[i]);
}

/** What to start in a terminal. A picked shell that is gone gives Command
 *  Prompt, with `missingShell` to say so. */
export async function shellToStart(
  picked: TerminalShell, env: Env = process.env, platform = process.platform,
): Promise<{ program: ShellProgram; missingShell?: TerminalShell }> {
  if (platform !== 'win32') return { program: { file: env.SHELL || '/bin/bash', args: [] } };
  const program = await findShell(picked, env);
  if (program) return { program };
  return { program: { file: env.COMSPEC || 'cmd.exe', args: [] }, missingShell: picked };
}
