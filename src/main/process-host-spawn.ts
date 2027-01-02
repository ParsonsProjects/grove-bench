/**
 * Long-running processes started from the process host (process-host.ts):
 * the agents' programs (claude, ACP agents). Starting a process holds
 * whichever process asks until the OS has created it. On the main process the freeze log measured
 * every claude.exe launch at 1 s or more, and up to 21 s on a PC running an
 * antivirus, with the window frozen throughout. From the host, only the host
 * waits.
 *
 * HostedProcess is what the main process holds. It looks like the
 * ChildProcess the agent SDK expects (stdin, stdout, exitCode, kill, 'exit')
 * and follows the SpawnEvents it is given. createSpawnRunner starts the real
 * process and reports those events; it runs in the host, or in the main
 * process when the host is down. It also kills a process's tree when asked
 * (HostedProcess.killTree): it holds the process until it exits, so its pid
 * can't be another process's yet. Only Node (and cross-spawn) here: the host
 * has no `app`.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { findOnPath, isLookedUp, launchEnv, notFoundError } from './process-host-launch.js';
import {
  programOf, reviveError, serializeError, type SpawnEvent, type SpawnRequest, type StdioRequest,
} from './process-host-protocol.js';

/** How long killTree waits for the answer from where the process runs,
 *  before it kills the tree from here (killTreeHere) or gives up. The agent
 *  host can be slow to answer: each launch holds it until the OS has
 *  created the process, up to 21 s with an antivirus (DESIGN.md), and a
 *  kill asked for meanwhile waits behind it. 10 s is as long as a close
 *  waited for an agent's pid before the host killed trees itself. */
export const TREE_KILL_ANSWER_MS = 10_000;

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** Input for, or a request to stop, a process: a StdioRequest before it is
 *  addressed to one. */
export type ProcessCommand = WithoutId<StdioRequest>;

export class HostedProcess extends EventEmitter {
  readonly stdin: Writable;
  /** Output arrives decoded (createSpawnRunner), and these streams hand it
   *  on as the same strings. Without an encoding, a Readable turns each
   *  string into a Buffer that the reader (the agent SDK's readline)
   *  decodes again: a quarter of the main process's time on a 200 KB tool
   *  result. */
  readonly stdout = new Readable({ read() {}, encoding: 'utf8' });
  readonly stderr = new Readable({ read() {}, encoding: 'utf8' });
  /** Set once the OS has created the process. */
  pid: number | undefined;
  /** The file name of the program it runs (programOf). */
  program: string | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  /** Ended because its host died (lost(true)) before it exited by itself, so
   *  it could run again. Not when the host was stopped at quit. */
  hostDied = false;
  private exited = false;
  private closed = false;
  private stdoutEnded = false;
  private stderrEnded = false;
  private send: ((command: ProcessCommand) => void) | null = null;
  private queued: ProcessCommand[] = [];
  /** Asked for by killTree; settled by its answer, or by the close. */
  private treeKill: { promise: Promise<boolean>; settle: (result: boolean | Error) => void } | null = null;

  /** `killTreeHere`: kills a tree from this process, for a kill its host
   *  doesn't answer in time (killTree). */
  constructor(readonly label: string, private readonly killTreeHere?: KillTree) {
    super();
    this.stdin = new Writable({
      decodeStrings: false,
      write: (chunk: string | Uint8Array, _encoding, callback) => {
        this.command({ type: 'stdin', data: chunk });
        callback();
      },
      final: (callback) => {
        this.command({ type: 'stdin-end' });
        callback();
      },
    });
  }

  /** Send input and stop requests to wherever the process runs. Until this
   *  is called (the host is still starting), they wait. */
  connect(send: (command: ProcessCommand) => void): void {
    this.send = send;
    const queued = this.queued;
    this.queued = [];
    for (const command of queued) send(command);
  }

  /** Stop the process, like ChildProcess.kill. Sent on, so it takes effect
   *  once the process's host gets it. */
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.exited) return false;
    this.command({ type: 'kill', signal });
    this.killed = true;
    return true;
  }

  /**
   * Kill the process and everything it started, from where it runs: that
   * holds it until it exits, so its pid is still its own (Windows gives an
   * exited process's pid to the next process it starts, but not while a
   * handle to it is open). Needs no pid here, so it works just after
   * spawnProcess returns; asked for before the process has started, it
   * never starts.
   *
   * With no answer within TREE_KILL_ANSWER_MS (the host is busy with a slow
   * launch, or has stopped answering), the tree is killed from here
   * (killTreeHere) by the pid the host reported. The host, still running,
   * still holds the process unless it has said it exited, so the pid is
   * still its own.
   *
   * Resolves true once the tree is killed, false when there was nothing to
   * kill (it never started and won't, or exited first: what it left running
   * can't be traced back to it then). Rejects when the kill failed, its host
   * went first, or no answer came and it can't be killed from here (no pid
   * yet). Asked again, it gives the same answer.
   */
  killTree(): Promise<boolean> {
    if (this.treeKill) return this.treeKill.promise;
    if (this.exited || this.closed) return Promise.resolve(false);
    let settle!: (result: boolean | Error) => void;
    const promise = new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => this.noAnswer(settle), TREE_KILL_ANSWER_MS);
      timer.unref?.();
      settle = (result) => {
        clearTimeout(timer);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
    });
    this.treeKill = { promise, settle };
    this.command({ type: 'kill-tree' });
    return promise;
  }

  /** No answer to killTree in time: kill the tree from here, if it can. */
  private noAnswer(settle: (result: boolean | Error) => void): void {
    // Still waiting for its host, it won't start (stopRequested).
    if (!this.send) {
      settle(false);
      return;
    }
    const { pid, killTreeHere } = this;
    if (pid === undefined || this.exited || !killTreeHere) {
      settle(new Error(`No answer within ${TREE_KILL_ANSWER_MS / 1000} s to killing ${this.label}'s process tree`));
      return;
    }
    killTreeHere(pid).then(
      (failure) => settle(failure === undefined ? true : new Error(failure)),
      (e: unknown) => settle(e instanceof Error ? e : new Error(String(e))),
    );
  }

  /** Asked to stop (kill) or to kill its tree (killTree), so a launch still
   *  waiting for its host doesn't start it. `killed` stays false for a tree
   *  kill, as Node leaves it for a process killed by another: the agent SDK
   *  reads it, and still stops a process whose tree kill failed. */
  get stopRequested(): boolean {
    return this.killed || this.treeKill !== null;
  }

  /** Apply what the process did. */
  receive(event: SpawnEvent): void {
    switch (event.type) {
      case 'spawned':
        this.pid = event.pid;
        this.program = event.program;
        this.emit('spawn');
        break;
      case 'stdout':
        if (!this.stdoutEnded) this.stdout.push(event.data);
        break;
      case 'stderr':
        if (!this.stderrEnded) this.stderr.push(event.data);
        break;
      case 'stdout-end':
        this.endStdout();
        break;
      case 'stderr-end':
        this.endStderr();
        break;
      case 'stdin-error':
        this.stdin.destroy(reviveError(event.error));
        break;
      case 'error':
        // ChildProcess would throw with no listener; this runs in the host's
        // message handler, where a throw would take the main process down.
        if (this.listenerCount('error') > 0) this.emit('error', reviveError(event.error));
        break;
      case 'exit':
        this.exit(event.code, event.signal as NodeJS.Signals | null);
        break;
      case 'tree-killed':
        this.treeKill?.settle(event.failure !== undefined ? new Error(event.failure) : event.killed);
        break;
      case 'close':
        this.close();
        break;
    }
  }

  /** The process's host went away, so the process was stopped with it (or
   *  never started): end it here too. `hostDied`: the host died, rather than
   *  being stopped at quit. */
  lost(hostDied = false): void {
    if (hostDied && !this.exited) this.hostDied = true;
    // Sent to the host, it may have started there, pid reported or not: its
    // tree may not have been killed.
    if (this.send) this.treeKill?.settle(new Error(`The process host stopped before ${this.label}'s process tree was killed`));
    this.exit(null, 'SIGKILL');
    this.close();
  }

  private command(command: ProcessCommand): void {
    if (this.closed) return;
    if (this.send) this.send(command);
    else this.queued.push(command);
  }

  private exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }

  private close(): void {
    if (this.closed) return;
    this.endStdout();
    this.endStderr();
    this.closed = true;
    this.queued = [];
    // Its tree-killed came first, if it had one: closed without it, it never
    // started, or exited before the request reached it.
    this.treeKill?.settle(false);
    this.emit('close', this.exitCode, this.signalCode);
  }

  private endStdout(): void {
    if (this.stdoutEnded) return;
    this.stdoutEnded = true;
    this.stdout.push(null);
  }

  private endStderr(): void {
    if (this.stderrEnded) return;
    this.stderrEnded = true;
    this.stderr.push(null);
  }
}

export interface SpawnRunner {
  handle(request: SpawnRequest | StdioRequest): void;
}

/** Kill a process and everything under it; resolves with why it failed,
 *  if it did (killTreeWith, process-tree-kill.ts). */
export type KillTree = (pid: number) => Promise<string | undefined>;

/**
 * Start processes and run their input, stop and tree-kill requests, posting
 * what each one does. Output is decoded as UTF-8 here, so a character split
 * across two reads still arrives whole.
 */
export function createSpawnRunner(
  post: (event: SpawnEvent) => void,
  killTree: KillTree,
  spawn: typeof nodeSpawn = nodeSpawn,
  now: () => number = () => performance.now(),
): SpawnRunner {
  const children = new Map<number, ChildProcess>();
  /** Tree kills running, by id. `closed`: the process has closed meanwhile,
   *  and its close is posted after the answer. */
  const killing = new Map<number, { closed: boolean }>();

  function killTreeOf(id: number, child: ChildProcess): void {
    if (killing.has(id)) return;
    // Exited: Node has let go of it, and Windows may give its pid to another
    // process. Whatever it left running can't be traced back to it now.
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      post({ type: 'tree-killed', id, killed: false });
      return;
    }
    const { pid } = child;
    const kill = { closed: false };
    killing.set(id, kill);
    // In a then, so even a killTree that throws gets an answer and a close.
    void Promise.resolve()
      .then(() => killTree(pid))
      .catch((e: unknown) => (e instanceof Error ? e.message : String(e)))
      .then((failure) => {
        killing.delete(id);
        if (failure === undefined) {
          post({ type: 'tree-killed', id, killed: true });
        } else {
          // At least the process itself stops, as kill() would stop it.
          const stopped = child.exitCode === null && child.signalCode === null && stopAlone(child);
          post({ type: 'tree-killed', id, killed: false, failure: stopped ? `${failure} (stopped ${pid} alone instead)` : failure });
        }
        if (kill.closed) post({ type: 'close', id });
      });
  }

  function start({ id, file, args, cwd, env, findCommand, stdout, shell, verbatimArgs, encoding }: SpawnRequest): void {
    const startedAt = now();
    let child: ChildProcess;
    // The part of the launch that was finding the command (process-host-launch.ts):
    // none when it wasn't searched for.
    let findMs = 0;
    try {
      // stdout 'ignore': the process's output goes nowhere, so none is posted.
      const stdio: SpawnOptions['stdio'] = stdout === 'ignore' ? ['pipe', 'ignore', 'pipe'] : 'pipe';
      const options: SpawnOptions = { cwd, env: launchEnv(env), stdio, windowsHide: true, ...(shell ? { shell: true } : {}), ...(verbatimArgs ? { windowsVerbatimArguments: true } : {}) };
      // A shell gets one command line, joined here as execa joins it (Node
      // would join it too, warning that it does from Node 24). Otherwise
      // cross-spawn's parse finds the command and wraps a .cmd shim in
      // cmd.exe, as execa does before it spawns. It reads the disk, which is
      // why it runs here and not on the main process. On Windows a command
      // given by name is always looked for here: it is found on PATH only
      // (findOnPathOnly), where a shell, or Windows, would look in `cwd`
      // first. One that isn't there throws ENOENT.
      const findStart = now();
      const lookUp = isLookedUp(file);
      let launch: Pick<ReturnType<typeof crossSpawn._parse>, 'command' | 'args' | 'options'> = { command: file, args, options };
      if (shell) launch = { command: [lookUp ? quotedOnPath(file, env) : file, ...args].join(' '), args: [], options };
      else if (findCommand || lookUp) launch = crossSpawn._parse(file, args, options);
      if (findCommand || lookUp) findMs = now() - findStart;
      child = spawn(launch.command, launch.args, launch.options);
    } catch (e) {
      // Node throws some failed starts (EINVAL, EPERM, ENAMETOOLONG, a bad
      // argument) rather than emitting them, as does looking for a command
      // that isn't there. Report them on the next tick,
      // as Node reports the rest: run in the main process (the agent host
      // down), they would otherwise reach the HostedProcess before
      // spawnProcess has returned it, with nobody listening yet.
      const error = serializeError(e);
      process.nextTick(() => {
        post({ type: 'error', id, error });
        post({ type: 'close', id });
      });
      return;
    }
    const launchMs = now() - startedAt;
    children.set(id, child);
    if (typeof child.pid === 'number') post({ type: 'spawned', id, pid: child.pid, program: programOf(child), launchMs, findMs });
    for (const name of ['stdout', 'stderr'] as const) {
      const stream = child[name];
      if (!stream) {
        post({ type: `${name}-end`, id });
        continue;
      }
      stream.setEncoding(encoding ?? 'utf8');
      stream.on('data', (data: string) => post({ type: name, id, data }));
      stream.on('end', () => post({ type: `${name}-end`, id }));
    }
    // Writing to a process that has exited fails here, not in the caller.
    child.stdin?.on('error', (e) => post({ type: 'stdin-error', id, error: serializeError(e) }));
    child.on('error', (e) => post({ type: 'error', id, error: serializeError(e) }));
    child.on('exit', (code, signal) => post({ type: 'exit', id, code, signal }));
    child.on('close', () => {
      children.delete(id);
      // Close comes last: after the answer to a tree kill still running.
      const kill = killing.get(id);
      if (kill) kill.closed = true;
      else post({ type: 'close', id });
    });
  }

  return {
    handle(request) {
      if (request.type === 'spawn') {
        start(request);
        return;
      }
      const child = children.get(request.id);
      if (!child) return;
      try {
        switch (request.type) {
          case 'stdin': child.stdin?.write(request.data); break;
          case 'stdin-end': child.stdin?.end(); break;
          case 'kill': child.kill(request.signal as NodeJS.Signals); break;
          case 'kill-tree': killTreeOf(request.id, child); break;
        }
      } catch { /* it has already gone */ }
    },
  };
}

/** Kill just `child`, whose tree couldn't be killed. Whether it was sent. */
function stopAlone(child: ChildProcess): boolean {
  try {
    return child.kill('SIGKILL');
  } catch {
    return false;
  }
}

/** A command found on PATH, quoted for a command line. */
function quotedOnPath(file: string, env: SpawnRequest['env']): string {
  const found = findOnPath(file, env);
  if (!found) throw notFoundError(file);
  return `"${found}"`;
}
