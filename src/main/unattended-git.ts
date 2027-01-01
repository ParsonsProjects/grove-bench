/**
 * git commands that go to the network and can take minutes, with nobody at a
 * terminal to answer them: cloning a project (new-project.ts) and a new
 * worktree's submodules (worktree-submodules.ts).
 *
 * git starts in the agent host (spawnProcess), so the launch can't hold up
 * the window. There is no terminal prompt (GIT_TERMINAL_PROMPT=0) and,
 * unless the user picked their own ssh, ssh asks nothing either (BatchMode):
 * a question nobody can answer would hang it. A credential manager's own
 * sign-in window still shows. With --progress git keeps writing while it
 * downloads, so it is stopped once it has written nothing for GIT_IDLE_MS,
 * however long a big download takes, unless its caller lets the user see and
 * stop it (mayGoQuiet).
 */
import { spawnProcess } from './process-host.js';
import { onceQuiet, throwAway } from './process-host-leftover.js';
import { logger } from './logger.js';
import { withoutUrlSignIns } from '../shared/url-sign-in.js';

/** How long git may write nothing before it is stopped. */
export const GIT_IDLE_MS = 5 * 60_000;

/** The most lines of git's output a failure shows. */
const MAX_ERROR_LINES = 20;

/** What a git that failed rejects with. Its message, git's output without
 *  its progress, is what the user is shown. */
export class UnattendedGitError extends Error {
  constructor(message: string, readonly exitCode?: number) {
    super(message);
    this.name = 'UnattendedGitError';
  }
}

/** The environment for a git that can ask nothing. ssh's own questions (host
 *  key, key passphrase) are turned off too, unless the user runs their own
 *  ssh (GIT_SSH_COMMAND, GIT_SSH or, `sshCommand`, core.sshCommand), which
 *  is left alone. */
export function unattendedEnv(env: NodeJS.ProcessEnv, sshCommand: boolean): Record<string, string | undefined> {
  const ownSsh = Boolean(env.GIT_SSH_COMMAND || env.GIT_SSH || sshCommand);
  return { ...env, GIT_TERMINAL_PROMPT: '0', ...(ownSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }) };
}

/** Progress git rewrites in place ("Receiving objects:  45% (450/1000)"),
 *  the server's counts ("remote: Total 12 (delta 0)…") and the lines a
 *  clone that worked writes. In git's own words, so other languages keep
 *  theirs, which does no harm. */
const NOISE = [
  /^(remote: )?[^:]+: +\d+% \(\d+\/\d+\)/,
  /^remote: [^:]+: +\d+(, done\.)?$/,
  /^remote: Total \d+/,
  /^Cloning into '.*'\.\.\.$/,
  /^done\.$/,
];

/** Keeps the lines of git's error output worth showing: not its progress,
 *  and not those for clones that worked. Fed as it arrives. */
export class GitOutput {
  private lines: string[] = [];
  private partial = '';

  add(chunk: string): void {
    const parts = (this.partial + chunk).split('\n');
    this.partial = parts.pop() ?? '';
    for (const part of parts) this.keep(part);
  }

  /** What was kept, its last MAX_ERROR_LINES lines. */
  text(): string {
    if (this.partial) this.keep(this.partial);
    this.partial = '';
    return this.lines.slice(-MAX_ERROR_LINES).join('\n');
  }

  private keep(line: string): void {
    // A line rewritten with \r shows its last version.
    const shown = line.split('\r').filter((s) => s.trim()).pop()?.trim();
    if (!shown || NOISE.some((re) => re.test(shown))) return;
    // A failed clone names its address with the sign-in the remote has.
    this.lines.push(withoutUrlSignIns(shown));
    // Only the last ones are shown.
    if (this.lines.length > MAX_ERROR_LINES * 2) this.lines = this.lines.slice(-MAX_ERROR_LINES);
  }
}

export interface UnattendedGitOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  signal: AbortSignal;
  /** What git writes, as it arrives: its progress, among the rest. */
  onOutput?: (chunk: string) => void;
  /** Never stop it for writing nothing. */
  mayGoQuiet?: boolean;
}

/**
 * Run git with `args`. `finished` rejects with an UnattendedGitError, holding
 * git's output without its progress, when git fails or writes nothing for
 * GIT_IDLE_MS (unless `mayGoQuiet`), and with the signal's reason when aborted. Both of those
 * reject at once; `closed` settles once git has ended, for a caller that has
 * to clean up after it. Neither is held up by what git left running, such as
 * a server one of its hooks started (process-host-leftover.ts). An abort once
 * git is done changes nothing.
 */
export function runUnattendedGit(args: string[], { cwd, env, signal, onOutput, mayGoQuiet = false }: UnattendedGitOptions): { finished: Promise<void>; closed: Promise<void> } {
  signal.throwIfAborted();
  // stdout 'ignore': git writes its progress and errors to stderr.
  // agentOutput false: git isn't an agent, so the health line leaves it out.
  const proc = spawnProcess('git', args, { cwd, env, stdout: 'ignore', agentOutput: false });
  let end!: () => void;
  const closed = new Promise<void>((resolve) => { end = resolve; });
  const output = new GitOutput();
  /** The tree kill, which can go on after git itself has exited. */
  let killed: Promise<unknown> = Promise.resolve();
  const kill = () => {
    killed = proc.killTree().catch((e: unknown) => logger.warn(`Failed to stop git in ${cwd}:`, e));
  };
  const finished = new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      proc.off('spawn', idle);
      if (error) reject(error);
      else resolve();
    };
    // The idle time counts from git's start, not while the agent host
    // starts (spawnProcess bounds that wait), and from its last output.
    const idle = () => {
      if (settled || mayGoQuiet) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        kill();
        const minutes = GIT_IDLE_MS / 60_000;
        const text = output.text();
        settle(new UnattendedGitError(`git wrote nothing for ${minutes} minutes, so it was stopped.${text ? `\n${text}` : ''}`));
      }, GIT_IDLE_MS);
    };
    const onAbort = () => {
      // Done, and only waited for its output to end.
      if (proc.exitCode === 0) {
        settle();
        return;
      }
      kill();
      settle(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (proc.pid !== undefined) idle();
    else proc.once('spawn', idle);
    /** Waits for the last of its output, once it has exited. */
    let quiet: ReturnType<typeof onceQuiet> | undefined;
    proc.stderr.on('data', (chunk: string) => {
      quiet?.heard();
      output.add(chunk);
      if (!settled) onOutput?.(chunk);
      if (timer !== undefined) idle();
    });
    let startError: Error | undefined;
    proc.on('error', (e: Error) => { startError ??= e; });
    const ended = (code: number | null, closeSignal: NodeJS.Signals | null) => {
      quiet?.stop();
      if (startError) settle(startError);
      else if (code === 0) settle();
      else {
        const text = output.text();
        const how = code === null ? `git was stopped${closeSignal ? ` (${closeSignal})` : ''}.` : `git exited with code ${code}.`;
        settle(new UnattendedGitError(text || how, code ?? undefined));
      }
    };
    proc.once('close', (code: number | null, closeSignal: NodeJS.Signals | null) => {
      ended(code, closeSignal);
      end();
    });
    proc.once('exit', (code: number | null, closeSignal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      timer = undefined;
      quiet = onceQuiet(() => {
        throwAway(proc.stderr);
        ended(code, closeSignal);
        void killed.then(end);
      });
    });
  });
  return { finished, closed };
}
