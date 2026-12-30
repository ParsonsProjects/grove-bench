import type { TerminalShell } from './types.js';

/** A command's line for each kind of shell. */
export type ShellLines = Record<Exclude<TerminalShell, 'pwsh'>, string>;

/** A command for the user to copy into a terminal: one line that every
 *  Windows shell takes, or a line for each kind. */
export type ShellCommand = string | ShellLines;

/** A line for Windows PowerShell, such as an installer's `irm ... | iex`, for
 *  every shell: the others run PowerShell with it. `cmd`: the installer's own
 *  line for Command Prompt, when it has one. No double quotes in `line`. */
export function powershellCommand(line: string, cmd?: string): ShellLines {
  const run = `powershell.exe -NoProfile -Command "${line}"`;
  return { cmd: cmd ?? run, powershell: line, 'git-bash': run, wsl: run };
}

/** `command` as typed in `shell`, always to run on Windows, where Grove
 *  Bench and its agents are: in WSL a plain one would install, sign in or
 *  configure the Linux side instead. */
export function commandFor(command: ShellCommand, shell: TerminalShell): string {
  if (typeof command !== 'string') return command[shell === 'pwsh' ? 'powershell' : shell];
  if (shell !== 'wsl') return command;
  return command.startsWith('git ') ? command.replace('git', 'git.exe') : `cmd.exe /c ${command}`;
}
