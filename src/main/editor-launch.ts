import path from 'node:path';
import { runProcess } from './process-host.js';
import { NO_CWD_LOOKUP } from './process-host-launch.js';

/** Args for a VS Code-style CLI (code / cursor): the file, or `-g file:line`. */
export function editorArgs(resolvedPath: string, line: unknown): string[] {
  return Number.isInteger(line) && (line as number) > 0
    ? ['-g', `${resolvedPath}:${line}`]
    : [resolvedPath];
}

/**
 * Open a file in an editor CLI. Resolves false if the CLI isn't installed or
 * fails, so the caller can try the next one.
 *
 * On Windows the VS Code and Cursor CLIs are `.cmd` shims: Node's execFile
 * won't find them (no PATHEXT lookup) and they have to run through cmd.exe.
 * cmd.exe ignores Node's argument quoting, so passing the path as a plain
 * argv entry to `cmd /c` lets a file name like `x&calc` run `calc`. execa
 * (through cross-spawn) resolves the shim via PATHEXT and escapes every
 * cmd.exe metacharacter, so the path reaches the editor as one argument.
 * It runs in the process host (runProcess), which runs it with execa too, so
 * the launch never holds up the window. The CLI hands the file to the editor
 * and exits; the editor runs on its own.
 *
 * It starts in Grove's own folder and without NO_CWD_LOOKUP: an editor that
 * wasn't open yet would hand that on to every terminal and task in it.
 */
export async function launchEditor(editor: string, resolvedPath: string, line: unknown): Promise<boolean> {
  try {
    await runProcess(editor, editorArgs(resolvedPath, line), { cwd: path.dirname(process.execPath), env: { [NO_CWD_LOOKUP]: undefined } });
    return true;
  } catch {
    return false;
  }
}
