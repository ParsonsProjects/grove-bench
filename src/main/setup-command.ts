/**
 * A project's setup command (Settings > Projects): the user's own line, run
 * in each new worktree after its dependencies are installed and before the
 * agent starts, to build, generate code or get a database ready.
 *
 * It comes from Grove's settings, never from the project's files, so a
 * project can't have one run by being added.
 */
import { stripVTControlCharacters } from 'node:util';
import { projectSettings } from '../shared/project-settings.js';
import { decodeConsoleOutput, unfinishedChar } from './console-output.js';
import { logger } from './logger.js';
import { spawnProcess } from './process-host.js';
import { getSettings } from './settings.js';

/** How long it may take. A thread waits for it, so one that never ends (a
 *  dev server) can't hold the thread up for good. */
export const SETUP_LIMIT_MS = 20 * 60_000;
/** How long after it has ended, or been stopped, its output may stay open: a
 *  program it left running in the background keeps it open. */
export const CLOSE_WAIT_MS = 2_000;
/** How much of its output a failure shows, from the end: in bytes, as it is
 *  decoded only then. */
const MAX_ERROR_LINES = 20;
const MAX_ERROR_BYTES = 8_000;

/** Said when it ended but something it started is still running. Nothing
 *  ties that to the thread any more, so Grove can't stop it later. */
export const leftRunningNote = (project?: string): string =>
  `${project ? `${project}'s` : 'The'} setup command left a program running. Grove Bench won't stop it when this thread is closed or deleted, and its worktree can't be removed while the program has it open.`;

/** The setup command set for a project, or ''. */
export const setupCommand = (repoPath: string): string => projectSettings(getSettings(), repoPath).setupCommand?.trim() ?? '';

/** What a thread is told when it failed. `project` names a linked one. */
export const setupCommandFailed = (e: unknown, project?: string): string =>
  `${project ? `${project}'s` : 'The'} setup command ${e instanceof Error ? e.message : String(e)}`;

/** The last lines worth reading: one rewritten with \r as it last was, with
 *  no colours. */
function lastLines(output: string): string {
  return stripVTControlCharacters(output)
    .split(/\r?\n/)
    .map((line) => line.split('\r').filter((part) => part.trim()).pop()?.trimEnd() ?? '')
    .filter(Boolean)
    .slice(-MAX_ERROR_LINES)
    .join('\n');
}

/**
 * Run `command` in `cwd`, in Command Prompt as npm runs scripts on Windows
 * (/bin/sh elsewhere). It starts in the agent host, as the dependency
 * install does (deps-install.ts), and gets no input, so one that asks a
 * question is told there is no answer rather than wait for one.
 *
 * `closed` stops it too, for a thread closed meanwhile: its worktree stays,
 * so that counts as a failure.
 *
 * Resolves with whether a program it started was left running in the
 * background. Rejects when it fails, is closed or takes longer than
 * SETUP_LIMIT_MS, its message going on from "The setup command", and with
 * `signal`'s reason when that aborts: by then it has been stopped, with what
 * it was running, as the worktree may be about to go.
 */
export async function runSetupCommand(command: string, cwd: string, signal: AbortSignal, closed?: AbortSignal): Promise<{ leftRunning: boolean }> {
  signal.throwIfAborted();
  if (closed?.aborted) throw new Error("wasn't run, as the thread was closed, so the worktree may not be fully set up.");
  const [file, args] = process.platform === 'win32'
    ? [process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`]] as const
    : ['/bin/sh', ['-c', command]] as const;
  const proc = spawnProcess(file, [...args], { cwd, verbatimArgs: true, encoding: 'latin1', agentOutput: false });
  proc.stdin.on('error', () => { /* it ended without reading it */ });
  proc.stdin.end();
  let output = '';
  let cut = false;
  const add = (chunk: string) => {
    output += chunk;
    cut ||= output.length > MAX_ERROR_BYTES;
    output = output.slice(-MAX_ERROR_BYTES);
  };
  // The start of a character waits for the rest of it, as the other output
  // may write in between.
  const held = { stdout: '', stderr: '' };
  for (const from of ['stdout', 'stderr'] as const) {
    proc[from].on('data', (chunk: string) => {
      const all = held[from] + chunk;
      held[from] = unfinishedChar(all);
      add(all.slice(0, all.length - held[from].length));
    });
  }

  const ended: { code: number | null; exited: boolean; leftRunning: boolean; timedOut: boolean; stopFailed: boolean; startError?: Error } =
    { code: null, exited: false, leftRunning: false, timedOut: false, stopFailed: false };
  const timers: ReturnType<typeof setTimeout>[] = [];
  let onAbort: (() => void) | undefined;
  await new Promise<void>((resolve) => {
    const endSoon = () => { timers.push(setTimeout(() => { ended.leftRunning = ended.exited; resolve(); }, CLOSE_WAIT_MS)); };
    const stop = () => {
      proc.killTree()
        .catch((e: unknown) => {
          ended.stopFailed = true;
          logger.warn(`Failed to stop the setup command in ${cwd}:`, e);
        })
        .finally(endSoon);
    };
    onAbort = stop;
    signal.addEventListener('abort', stop, { once: true });
    closed?.addEventListener('abort', stop, { once: true });
    timers.push(setTimeout(() => { ended.timedOut = true; stop(); }, SETUP_LIMIT_MS));
    proc.on('error', (e: Error) => { ended.startError ??= e; });
    proc.once('exit', (exitCode: number | null) => { ended.code = exitCode; ended.exited = true; endSoon(); });
    proc.once('close', () => resolve());
  });
  for (const timer of timers) clearTimeout(timer);
  if (onAbort) {
    signal.removeEventListener('abort', onAbort);
    closed?.removeEventListener('abort', onAbort);
  }

  signal.throwIfAborted();
  const { code, timedOut, stopFailed, leftRunning, startError } = ended;
  if (startError) throw new Error(`couldn't start: ${startError.message}`);
  if (code === 0 && !timedOut) return { leftRunning };
  const stopped = stopFailed ? "couldn't be stopped, so it may still be running and" : 'was stopped, so';
  const how = timedOut ? `hadn't finished after ${SETUP_LIMIT_MS / 60_000} minutes and ${stopped}`
    : closed?.aborted ? `${stopFailed ? stopped : 'was stopped when the thread was closed, so'}`
    : code === null ? 'was stopped, so' : `failed with exit code ${code}, so`;
  add(held.stdout + held.stderr);
  const said = lastLines(await decodeConsoleOutput(output, { cut }));
  throw new Error(`${how} the worktree may not be fully set up${said ? `:\n${said}` : '.'}`);
}
