/**
 * A command that has exited while a program it started runs on with its
 * output open: a git hook that leaves a server or a watcher running, say. Its
 * output only ends with that program, hours later if ever, so waiting for
 * the end (as execa does) leaves a commit that is long done unanswered.
 * Once it has exited and gone quiet, its exit code and what it wrote by then
 * are the answer. What it left running is neither stopped nor cut off: its
 * output is still read, and thrown away.
 *
 * For a command run to its end in the git host (runRequest) or the main
 * process (process-host.ts), and in the agent host (process-host-run.ts).
 * Only Node here: the hosts have no `app`.
 */
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { HostedOptions, ProcessResult } from './process-host-protocol.js';

/** How long the output of a command that has exited has to stay quiet before
 *  it is taken to be all of it. What the command itself wrote is there to
 *  read by the time it exits. */
export const LEFTOVER_QUIET_MS = 1_000;
/** The longest to wait for that, while what it left running keeps writing. */
export const LEFTOVER_LIMIT_MS = 10_000;
const TICK_MS = 100;

/**
 * Call `done` once the output of a command that has just exited has been
 * quiet for LEFTOVER_QUIET_MS, or after LEFTOVER_LIMIT_MS. Counted in short
 * ticks rather than one wait: a launch can hold this process for seconds
 * (an antivirus), and a wait that ran out meanwhile would end before the
 * output that came in could be read.
 */
export function onceQuiet(done: () => void): { heard: () => void; stop: () => void } {
  let quiet = 0;
  let waited = 0;
  const timer = setInterval(() => {
    quiet += TICK_MS;
    waited += TICK_MS;
    if (quiet < LEFTOVER_QUIET_MS && waited < LEFTOVER_LIMIT_MS) return;
    clearInterval(timer);
    done();
  }, TICK_MS);
  return { heard: () => { quiet = 0; }, stop: () => clearInterval(timer) };
}

/** Stop keeping a stream's output, and go on reading it: whoever still writes
 *  to it would otherwise be held, or stopped by a closed pipe. */
export function throwAway(stream: Readable): void {
  stream.removeAllListeners('data');
  stream.resume();
}

/** An error shaped like execa's: what went wrong, then stderr and stdout. */
export function commandFailure(prefix: string, command: string, output: { stdout: string; stderr: string }, fields: Partial<ProcessResult>): Error {
  const stdout = stripFinalNewline(output.stdout);
  const stderr = stripFinalNewline(output.stderr);
  const shortMessage = `${prefix}: ${command}`;
  return Object.assign(new Error([shortMessage, stderr, stdout].filter(Boolean).join('\n\n')), {
    shortMessage, command, stdout, stderr, failed: true, timedOut: false, ...fields,
  });
}

/** What execa's stripFinalNewline does: one trailing newline goes. */
export function stripFinalNewline(text: string): string {
  return text.replace(/\r?\n$/, '');
}

/** How a command that exited, its output still open, went: what execa would
 *  have said had its output ended with it. */
type Running = Promise<unknown> & Partial<Pick<ChildProcess, 'once' | 'stdout' | 'stderr' | 'killed' | 'kill' | 'pid'>>;

/**
 * What execa's `running` resolves (or rejects) with, or, when its command
 * has exited and something it started holds its output open, the same made
 * from its exit code and the output so far. `running` is returned as it is
 * when it isn't a process.
 *
 * With `killTree`, its time limit (`options.timeout`) is kept here rather
 * than by execa, which would kill only the command itself: what it started
 * goes too, and it is answered as timed out even when it can't be killed (a
 * read that a dead network drive holds ends only with the drive).
 */
export function settledAfterExit(
  running: Running, file: string, args: string[], options: HostedOptions = {}, killTree?: (pid: number) => Promise<unknown>,
): Promise<unknown> {
  const { stdout, stderr } = running;
  if (typeof running.once !== 'function' || !stdout || !stderr) return running;
  const startedAt = performance.now();
  const { maxBuffer, timeout } = options;
  const chunks = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] };
  let quiet: ReturnType<typeof onceQuiet> | undefined;
  for (const [name, stream] of [['stdout', stdout], ['stderr', stderr]] as const) {
    stream.on('data', (chunk: Uint8Array) => {
      chunks[name].push(chunk);
      quiet?.heard();
    });
  }
  return new Promise((resolve, reject) => {
    let limit: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    /** Answer with what there is. */
    const settle = (code: number | null, signal: NodeJS.Signals | null) => {
      throwAway(stdout);
      throwAway(stderr);
      const bytes = { stdout: Buffer.concat(chunks.stdout), stderr: Buffer.concat(chunks.stderr) };
      const text = { stdout: bytes.stdout.toString(), stderr: bytes.stderr.toString() };
      const measured = options.encoding === 'buffer' ? bytes : text;
      const command = [file, ...args].join(' ');
      const fail = (prefix: string, fields: Partial<ProcessResult>) => {
        const error = commandFailure(prefix, command, text, fields);
        if (options.reject === false) resolve({ ...error });
        else reject(error);
      };
      if (timedOut) fail(`Command timed out after ${timeout} milliseconds`, { timedOut: true });
      else if (maxBuffer && Math.max(measured.stdout.length, measured.stderr.length) > maxBuffer) fail(`Command's output was larger than ${maxBuffer}`, { isMaxBuffer: true });
      else if (code === null) fail(`Command was killed with ${signal ?? 'a signal'}`, signal ? { signal } : {});
      else if (code !== 0) fail(`Command failed with exit code ${code}`, { exitCode: code });
      else {
        const asAsked = options.stripFinalNewline === false ? text : { stdout: stripFinalNewline(text.stdout), stderr: stripFinalNewline(text.stderr) };
        resolve({ ...(options.encoding === 'buffer' ? bytes : asAsked), exitCode: 0, failed: false, timedOut: false, command });
      }
    };
    const { pid } = running;
    if (killTree && timeout && pid !== undefined) {
      limit = setTimeout(() => {
        timedOut = true;
        // Killed, it exits and is answered below. If not, this answers.
        void killTree(pid).catch(() => {}).then(() => {
          running.kill?.('SIGKILL');
          setTimeout(() => settle(null, null), LEFTOVER_QUIET_MS);
        });
      }, timeout);
    }
    running.finally(() => {
      clearTimeout(limit);
      quiet?.stop();
    }).then((result) => {
      // With `reject: false` a killed command resolves, and execa, which
      // didn't keep the limit, doesn't say why it ended. On Windows the kill
      // even leaves it an exit code of 1, which reads as git's answer.
      if (timedOut && (result as Partial<ProcessResult> | undefined)?.failed) settle(null, null);
      else resolve(result);
    }, (e: Error) => {
      if (timedOut) settle(null, null);
      else reject(e);
    });
    running.once!('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(limit);
      quiet = onceQuiet(() => {
        // Without killTree execa keeps the limit, and only it stops it.
        if (!killTree && running.killed && timeout && performance.now() - startedAt >= timeout) timedOut = true;
        settle(code, signal);
      });
    });
  });
}
