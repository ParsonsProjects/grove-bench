import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  createProcessHost, isReadOnly, isSkipped, type ProcessHostDeps, BACKGROUND_LIMIT_MS, BACKGROUND_WAIT_MS, BACKOFF_RESTART_DELAY_MS, DEADLINE_MARGIN_MS, HEALTHY_UPTIME_MS,
  HOST_START_TIMEOUT_MS, HOST_STOPPED_MESSAGE, HOST_WAIT_MS, MAX_BACKGROUND_IN_HOST, MAX_BACKGROUND_PER_REPO, MAX_FAILURES, MAX_UNANSWERED_PINGS, PING_EVERY_MS, RESTART_DELAY_MS, runProcess, SLOW_HOSTED_LAUNCH_MS,
  type HostedOptions, type HostProcess,
} from './process-host.js';
import { HOST_ALIVE, HOST_PING, HOST_READY, type HostReply, type HostRequest, type SpawnEvent, type SpawnRequest, type StdioRequest } from './process-host-protocol.js';
import { createSpawnRunner, type HostedProcess } from './process-host-spawn.js';

/** A stand-in for the utility process: keeps what it was sent. */
class FakeHost extends EventEmitter implements HostProcess {
  pid = 5150;
  sent: HostRequest[] = [];
  killed = false;
  failPost = false;
  postMessage(message: unknown): void {
    if (this.failPost) throw new Error('channel closed');
    this.sent.push(message as HostRequest);
  }
  kill(): boolean { this.killed = true; return true; }
  ready(): void { this.emit('message', HOST_READY); }
  started(id: number, pid: number): void { this.emit('message', { type: 'started', id, pid }); }
  reply(reply: HostReply): void { this.emit('message', reply); }
  exit(code = 1): void { this.emit('exit', code); }
}

/** A host on fake forks and hand-run timers. */
function setup(extra: Partial<ProcessHostDeps> = {}) {
  const hosts: FakeHost[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const notes: string[] = [];
  const killed: number[] = [];
  /** Those of them killed with their tree, and the program each was. */
  const trees: [number, string | undefined][] = [];
  let t = 0;
  const runHere = vi.fn(async (file: string, args: string[]) => ({ stdout: `here: ${file} ${args.join(' ')}` }));
  /** Spawns started in this process: what each was asked, and how to report back. */
  const local: { requests: (SpawnRequest | StdioRequest)[]; post: (event: SpawnEvent) => void }[] = [];
  const host = createProcessHost({
    fork: () => { const h = new FakeHost(); hosts.push(h); return h; },
    runHere,
    spawnHere: (post) => {
      const runner = { requests: [] as (SpawnRequest | StdioRequest)[], post };
      local.push(runner);
      return { handle: (request) => { runner.requests.push(request); } };
    },
    killPid: (pid) => killed.push(pid),
    killOrphanTree: async (pid, program) => { killed.push(pid); trees.push([pid, program]); return undefined; },
    now: () => t,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false, unref: () => {} }; timers.push(timer); return timer; },
    clearTimer: (timer) => { if (timer) (timer as { cleared: boolean }).cleared = true; },
    note: (line) => notes.push(line),
    ...extra,
  });
  /** Run the pending timers set for `ms`. */
  const fire = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.cleared)) { t.cleared = true; t.fn(); }
  };
  return { host, hosts, runHere, local, notes, killed, trees, fire, advance: (ms: number) => { t += ms; }, latest: () => hosts[hosts.length - 1] };
}

/** What a process reports, in order. */
function watch(proc: HostedProcess) {
  const seen: string[] = [];
  proc.stdout.on('data', (d: Buffer) => seen.push(`out ${d.toString()}`));
  proc.stdout.on('end', () => seen.push('out end'));
  proc.on('exit', (code, signal) => seen.push(`exit ${code} ${signal}`));
  proc.on('close', () => seen.push('close'));
  return seen;
}

/** Let stream events (they come on the next tick) run. */
const settle = () => new Promise((r) => setImmediate(r));

const ok = (id: number, stdout: string, launchMs = 5): HostReply =>
  ({ id, ok: true, launchMs, result: { stdout, stderr: '', exitCode: 0, failed: false, timedOut: false } });

describe('process host', () => {
  it('runs commands in this process, at once, until it is started', async () => {
    const { host, hosts, runHere } = setup();
    const status = host.run('git', ['status']);
    // Before the call returns, as tests that mock execa expect.
    expect(runHere).toHaveBeenCalledWith('git', ['status'], undefined);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    expect(hosts).toEqual([]);
    expect(host.ready).toBe(false);
  });

  it('sends commands to the host once it says it is ready', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    expect(host.ready).toBe(true);

    const result = host.run('git', ['rev-parse', 'HEAD'], { cwd: '/r' });
    expect(latest().sent).toEqual([{ id: 1, file: 'git', args: ['rev-parse', 'HEAD'], options: { cwd: '/r' } }]);
    latest().reply(ok(1, 'abc123'));
    await expect(result).resolves.toMatchObject({ stdout: 'abc123', exitCode: 0 });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('leaves options out of a request that has none', () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    void host.run('git', ['--version']);
    expect(latest().sent[0]).toEqual({ id: 1, file: 'git', args: ['--version'] });
  });

  it('matches replies to requests, whatever order they come back in', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const first = host.run('git', ['status']);
    const second = host.run('gh', ['pr', 'list']);
    latest().reply(ok(2, 'prs'));
    latest().reply(ok(1, 'clean'));
    await expect(first).resolves.toMatchObject({ stdout: 'clean' });
    await expect(second).resolves.toMatchObject({ stdout: 'prs' });
  });

  it('rejects with an error that carries the command\'s output', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const result = host.run('git', ['rev-parse', 'nope']);
    latest().reply({ id: 1, ok: false, launchMs: 3, error: { name: 'ExecaError', message: 'Command failed', stderr: 'fatal: bad revision', exitCode: 128 } });
    await expect(result).rejects.toMatchObject({ message: 'Command failed', stderr: 'fatal: bad revision', exitCode: 128 });
    await expect(result).rejects.toBeInstanceOf(Error);
  });

  it('ignores messages that are not replies, and replies to nothing it sent', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const result = host.run('git', ['status']);
    latest().emit('message', { id: 1, junk: true });
    latest().reply(ok(99, 'stray'));
    latest().reply(ok(1, 'real'));
    await expect(result).resolves.toMatchObject({ stdout: 'real' });
  });

  it('notes a slow launch the host absorbed', async () => {
    const { host, notes, latest } = setup();
    host.start();
    latest().ready();
    const fast = host.run('git', ['status']);
    latest().reply(ok(1, '', SLOW_HOSTED_LAUNCH_MS - 1));
    await fast;
    expect(notes).toEqual([]);

    const slow = host.run('gh', ['pr', 'view']);
    latest().reply(ok(2, '', 20_009));
    await slow;
    expect(notes).toEqual(['gh pr took 20009 ms to start, in the process host (the window kept responding)']);

    const searched = host.run('git', ['merge-base']);
    latest().reply({ ...ok(3, '', 9_000), findMs: 8_200 });
    await searched;
    expect(notes[1]).toBe('git merge-base took 9000 ms to start (finding it 8200 ms, creating the process 800 ms), in the process host (the window kept responding)');
  });

  it('runs a command here when it cannot be sent', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    latest().failPost = true;
    await expect(host.run('git', ['status'])).resolves.toEqual({ stdout: 'here: git status' });
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('runs a host-only command in the host, and never here', async () => {
    const { host, runHere, latest } = setup();
    await expect(host.runInHost('typeperf', ['-sc', '1'])).rejects.toThrow("The process host isn't running, so typeperf didn't run");
    host.start();
    // Asked for while the host starts: it waits for it.
    const early = host.runInHost('typeperf', ['-sc', '1']);
    expect(latest().sent).toEqual([]);

    latest().ready();
    const listed = host.runInHost('typeperf', ['-sc', '1'], { timeout: 30_000 });
    expect(latest().sent).toEqual([
      { id: 1, file: 'typeperf', args: ['-sc', '1'] },
      { id: 2, file: 'typeperf', args: ['-sc', '1'], options: { timeout: 30_000 } },
    ]);
    latest().reply(ok(1, 'early'));
    latest().reply(ok(2, 'sample'));
    await expect(early).resolves.toMatchObject({ stdout: 'early' });
    await expect(listed).resolves.toMatchObject({ stdout: 'sample' });

    latest().failPost = true;
    await expect(host.runInHost('typeperf', ['-sc', '1'])).rejects.toThrow("isn't running");
    expect(runHere).not.toHaveBeenCalled();
  });

  it('fails a host-only command when the host dies, even one that only reads or is idempotent', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    const status = host.runInHost('git', ['status']);
    const list = host.runInHost('typeperf', ['-sc', '1'], { idempotent: true });
    latest().exit(1);
    await expect(status).rejects.toThrow(HOST_STOPPED_MESSAGE);
    await expect(list).rejects.toThrow(HOST_STOPPED_MESSAGE);
    expect(runHere).not.toHaveBeenCalled();
  });

  it("knows the host's process id only while it is up", () => {
    const { host, latest } = setup();
    expect(host.pid).toBeUndefined();
    host.start();
    expect(host.pid).toBeUndefined();
    latest().ready();
    expect(host.pid).toBe(5150);
    latest().exit(1);
    expect(host.pid).toBeUndefined();
  });

  it('fails the commands in flight when the host exits, then starts it again', async () => {
    const { host, hosts, notes, fire, latest } = setup();
    host.start();
    latest().ready();
    const inFlight = host.run('git', ['commit', '-m', 'x']);
    latest().exit(3);

    await expect(inFlight).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: git commit`);
    expect(host.ready).toBe(false);
    expect(notes).toEqual(['process host exited with code 3; starting it again']);

    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
    latest().ready();
    expect(host.ready).toBe(true);
  });

  it(`gives up after ${MAX_FAILURES} failures of a host that never came up, and runs everything here`, async () => {
    const { host, hosts, notes, runHere, fire, latest } = setup();
    host.start();
    for (let i = 0; i < MAX_FAILURES; i++) {
      latest().exit(1);
      fire(RESTART_DELAY_MS);
    }
    expect(hosts).toHaveLength(MAX_FAILURES);
    expect(notes.at(-1)).toBe('process host exited with code 1; git commands run in the main process from now on');
    await host.run('git', ['status']);
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('says when it has given up for good, and only then', () => {
    const { host, fire, latest } = setup();
    expect(host.gaveUp).toBe(false);
    host.start();
    for (let i = 0; i < MAX_FAILURES; i++) {
      expect(host.gaveUp).toBe(false);
      latest().exit(1);
      // Down, but starting again.
      if (i < MAX_FAILURES - 1) expect(host.gaveUp).toBe(false);
      fire(RESTART_DELAY_MS);
    }
    expect(host.gaveUp).toBe(true);
    expect(host.ready).toBe(false);
  });

  it('kills a host that never says it is ready, and counts it as a failure', () => {
    const { host, hosts, notes, fire, latest } = setup();
    host.start();
    const first = latest();
    fire(HOST_START_TIMEOUT_MS);
    expect(first.killed).toBe(true);
    expect(notes).toEqual([`process host didn't start within ${HOST_START_TIMEOUT_MS / 1000} s; starting it again`]);

    // Its exit and a late ready are about the old process: ignored.
    first.exit(1);
    first.ready();
    expect(host.ready).toBe(false);
    expect(notes).toHaveLength(1);

    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
  });

  it('counts a fork that throws as a failure', () => {
    const notes: string[] = [];
    const host = createProcessHost({
      fork: () => { throw new Error('no utility process'); },
      runHere: async () => ({}),
      setTimer: () => ({}),
      clearTimer: () => {},
      note: (line) => notes.push(line),
    });
    host.start();
    expect(notes).toEqual(["process host couldn't start: no utility process; starting it again"]);
  });

  it('stops for good: fails what is in flight, kills it, and runs later commands here', async () => {
    const { host, hosts, notes, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const inFlight = host.run('git', ['fetch']);
    host.stop();

    await expect(inFlight).rejects.toThrow(HOST_STOPPED_MESSAGE);
    expect(latest().killed).toBe(true);
    latest().exit(0);
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(1);
    expect(notes).toEqual([]);

    await host.run('git', ['status']);
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('starts only once', () => {
    const { host, hosts } = setup();
    host.start();
    host.start();
    expect(hosts).toHaveLength(1);
  });

  it('stops the processes the host started when it dies, and runs read-only ones again once it has restarted', async () => {
    const { host, runHere, killed, fire, latest } = setup();
    host.start();
    latest().ready();
    const status = host.run('git', ['status', '--porcelain'], { cwd: '/r' });
    const commit = host.run('git', ['commit', '-m', 'x'], { cwd: '/r' });
    latest().started(1, 4242);
    latest().started(2, 4343);
    latest().exit(1);

    expect(killed).toEqual([4242, 4343]);
    await expect(commit).rejects.toThrow(HOST_STOPPED_MESSAGE);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 3, file: 'git', args: ['status', '--porcelain'], options: { cwd: '/r' } }]);
    latest().reply(ok(3, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('stops and fails every command in flight at quit, read-only or not', async () => {
    const { host, runHere, killed, latest } = setup();
    host.start();
    latest().ready();
    const version = host.run('git', ['--version']);
    latest().started(1, 77);
    host.stop();
    await expect(version).rejects.toThrow(HOST_STOPPED_MESSAGE);
    expect(killed).toEqual([77]);
    expect(runHere).not.toHaveBeenCalled();
  });

  it('keeps the caller\'s stack on errors', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const result = (function askedFromHere() { return host.run('git', ['rev-parse', 'nope']); })();
    latest().reply({ id: 1, ok: false, launchMs: 1, error: { name: 'ExecaError', message: 'Command failed', stack: 'ExecaError: Command failed\n    at hostInternals (execa.js:1:1)' } });
    const error = await result.then(() => null, (e: Error) => e);
    expect(error?.stack).toMatch(/^ExecaError: Command failed\n/);
    expect(error?.stack).toContain('askedFromHere');
    expect(error?.stack).not.toContain('hostInternals');
  });

  it('fails a command the host never answers as timed out, and restarts the host', async () => {
    const { host, hosts, notes, fire, latest } = setup();
    host.start();
    latest().ready();
    const first = latest();
    const result = host.run('gh', ['pr', 'list'], { cwd: '/r', timeout: 30_000 });
    fire(30_000 + DEADLINE_MARGIN_MS);

    await expect(result).rejects.toMatchObject({ timedOut: true, message: expect.stringContaining('gh pr got no answer') });
    expect(first.killed).toBe(true);
    expect(notes).toEqual(['process host stopped answering (gh pr); restarting it']);
    first.exit(15);
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
  });

  it('takes no more commands once it has been killed for not answering, until it has restarted', async () => {
    const { host, hosts, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const first = latest();
    const result = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(result).rejects.toMatchObject({ timedOut: true });
    expect(first.killed).toBe(true);
    expect(host.ready).toBe(false);
    expect(host.pid).toBeUndefined();

    // Until its exit comes, the dying host is still `host`: a retry posted
    // there would only fail with it. It waits for the new host instead.
    const retry = host.run('git', ['commit', '-m', 'x'], { cwd: '/r' });
    expect(first.sent).toHaveLength(1);

    first.exit(15);
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
    latest().ready();
    void host.run('git', ['status']);
    expect(latest().sent).toEqual([
      { id: 2, file: 'git', args: ['commit', '-m', 'x'], options: { cwd: '/r' } },
      { id: 3, file: 'git', args: ['status'] },
    ]);
    latest().reply(ok(2, 'committed'));
    await expect(retry).resolves.toMatchObject({ stdout: 'committed' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('runs an idempotent command again here when the host stops answering under it, once', async () => {
    const { host, hosts, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const first = latest();
    const taskkill = 'C:\\Windows\\System32\\taskkill.exe';
    const killed = host.run(taskkill, ['/PID', '4242', '/T', '/F'], { timeout: 10_000, reject: false, idempotent: true });
    // A command already waiting on the hung host, and one asked for after.
    const other = host.run('git', ['status'], { cwd: '/r' });
    fire(10_000 + DEADLINE_MARGIN_MS);

    // The kill still happens, here, with the options execa takes.
    await expect(killed).resolves.toEqual({ stdout: `here: ${taskkill} /PID 4242 /T /F` });
    expect(runHere).toHaveBeenCalledWith(taskkill, ['/PID', '4242', '/T', '/F'], { timeout: 10_000, reject: false });
    expect(first.killed).toBe(true);
    // One asked for now waits for the host that replaces it.
    const next = host.run(taskkill, ['/PID', '7', '/T', '/F'], { timeout: 10_000, reject: false, idempotent: true });
    expect(first.sent).toHaveLength(2);

    // The host's exit sends what was waiting on it to wait for the restart,
    // ahead of the one asked for since; the kill doesn't run again.
    first.exit(15);
    expect(runHere.mock.calls.map(([, args]) => args[1])).toEqual(['4242']);
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
    latest().ready();
    expect(latest().sent).toEqual([
      { id: 3, file: 'git', args: ['status'], options: { cwd: '/r' } },
      { id: 4, file: taskkill, args: ['/PID', '7', '/T', '/F'], options: { timeout: 10_000, reject: false } },
    ]);
    latest().reply(ok(3, 'clean'));
    latest().reply(ok(4, ''));
    await expect(other).resolves.toMatchObject({ stdout: 'clean' });
    await expect(next).resolves.toMatchObject({ exitCode: 0 });
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('runs an idempotent command again once the host has restarted, and still fails one that is not', async () => {
    const { host, runHere, killed, fire, latest } = setup();
    host.start();
    latest().ready();
    const lookup = host.run('where.exe', ['claude'], { timeout: 10_000, idempotent: true });
    const editor = host.run('code', ['-g', '/r/a.ts:7']);
    latest().started(1, 4242);
    latest().exit(1);

    expect(killed).toEqual([4242]);
    await expect(editor).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: code`);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 3, file: 'where.exe', args: ['claude'], options: { timeout: 10_000 } }]);
    latest().reply(ok(3, 'C:\\bin\\claude.exe'));
    await expect(lookup).resolves.toMatchObject({ stdout: 'C:\\bin\\claude.exe' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('runs an idempotent command again here at quit, unlike a read-only one', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    const kill = host.run('taskkill.exe', ['/PID', '4242', '/T', '/F'], { reject: false, idempotent: true });
    const version = host.run('git', ['--version']);
    host.stop();
    await expect(kill).resolves.toEqual({ stdout: 'here: taskkill.exe /PID 4242 /T /F' });
    await expect(version).rejects.toThrow(HOST_STOPPED_MESSAGE);
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('never sends idempotent or urgent to the host, or to execa', async () => {
    const { host, runHere, fire, latest } = setup();
    await host.run('ps', ['-A'], { timeout: 10_000, idempotent: true, urgent: true });
    expect(runHere).toHaveBeenLastCalledWith('ps', ['-A'], { timeout: 10_000 });
    host.start();
    latest().ready();
    void host.run('ps', ['-A'], { timeout: 10_000, idempotent: true, urgent: true });
    expect(latest().sent).toEqual([{ id: 1, file: 'ps', args: ['-A'], options: { timeout: 10_000 } }]);
    // Nor when it runs again, here or in the next host.
    void host.run('git', ['status'], { idempotent: true });
    latest().exit(1);
    expect(runHere).toHaveBeenCalledTimes(2);
    expect(runHere).toHaveBeenLastCalledWith('ps', ['-A'], { timeout: 10_000 });
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 3, file: 'git', args: ['status'], options: {} }]);
  });

  it('fails an overdue command but keeps a host that has answered others since it was sent', async () => {
    const { host, hosts, notes, fire, latest } = setup();
    host.start();
    latest().ready();
    const fetch = host.run('git', ['fetch'], { timeout: 30_000 });
    const status = host.run('git', ['status']);
    latest().reply(ok(2, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });

    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(fetch).rejects.toMatchObject({ timedOut: true });
    // Slow, not hung: it keeps running what it has.
    expect(latest().killed).toBe(false);
    expect(host.ready).toBe(true);
    expect(hosts).toHaveLength(1);
    expect(notes).toEqual(['git fetch got no answer in time, but the process host answered others meanwhile; leaving it running']);
  });

  it('gives a command its time again when its deadline comes late, as after sleep', async () => {
    const { host, hosts, notes, fire, advance, latest } = setup();
    host.start();
    latest().ready();
    const first = latest();
    const result = host.run('gh', ['pr', 'list'], { cwd: '/r', timeout: 30_000 });

    // The computer slept 11 minutes; the timer runs the moment it wakes.
    advance(11 * 60_000);
    fire(30_000 + DEADLINE_MARGIN_MS);
    expect(first.killed).toBe(false);
    expect(notes).toEqual([]);

    // The host answers soon after: execa's own timeout ran on waking too.
    first.reply({ id: 1, ok: false, launchMs: 5, error: { name: 'ExecaError', message: 'Command timed out', timedOut: true } });
    await expect(result).rejects.toMatchObject({ timedOut: true, message: 'Command timed out' });
    expect(hosts).toHaveLength(1);
  });

  it('still restarts a host that stays silent through the second deadline', async () => {
    const { host, notes, fire, advance, latest } = setup();
    host.start();
    latest().ready();
    const result = host.run('gh', ['pr', 'list'], { cwd: '/r', timeout: 30_000 });
    advance(11 * 60_000);
    fire(30_000 + DEADLINE_MARGIN_MS);

    advance(30_000 + DEADLINE_MARGIN_MS);
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(result).rejects.toMatchObject({ timedOut: true });
    expect(latest().killed).toBe(true);
    expect(notes).toEqual(['process host stopped answering (gh pr); restarting it']);
  });

  it('clears the deadline once the command is answered', async () => {
    const { host, notes, fire, latest } = setup();
    host.start();
    latest().ready();
    const result = host.run('git', ['fetch'], { cwd: '/r', timeout: 30_000 });
    latest().reply(ok(1, ''));
    await result;
    fire(30_000 + DEADLINE_MARGIN_MS);
    expect(latest().killed).toBe(false);
    expect(notes).toEqual([]);
  });

  it('starts counting failures again after the host has run well for a while', () => {
    const { host, hosts, notes, fire, advance, latest } = setup();
    host.start();
    for (let i = 0; i < MAX_FAILURES + 2; i++) {
      latest().ready();
      advance(HEALTHY_UPTIME_MS);
      latest().exit(1);
      fire(RESTART_DELAY_MS);
    }
    expect(hosts).toHaveLength(MAX_FAILURES + 3);
    expect(notes.every((n) => n.endsWith('starting it again'))).toBe(true);
  });

  it('notes a fatal error, then handles the exit that follows', () => {
    const { host, notes, latest } = setup();
    host.start();
    latest().ready();
    latest().emit('error', 'FatalError', 'v8', 'report');
    latest().exit(134);
    expect(notes).toEqual(['process host hit a fatal error (FatalError)', 'process host exited with code 134; starting it again']);
    expect(host.ready).toBe(false);
  });
});

describe('process host: commands asked for while it starts', () => {
  it('wait for it, then run there in the order they were asked for, none here', async () => {
    const { host, runHere, notes, advance, latest } = setup();
    host.start();
    const head = host.run('git', ['rev-parse', 'HEAD'], { cwd: '/r' });
    const list = host.run('git', ['worktree', 'list', '--porcelain'], { cwd: '/r' });
    const prs = host.run('gh', ['pr', 'list'], { cwd: '/r', timeout: 30_000 });
    expect(latest().sent).toEqual([]);
    expect(runHere).not.toHaveBeenCalled();

    advance(420);
    latest().ready();
    // One asked for once it is up goes after them.
    void host.run('git', ['status']);
    expect(latest().sent).toEqual([
      { id: 1, file: 'git', args: ['rev-parse', 'HEAD'], options: { cwd: '/r' } },
      { id: 2, file: 'git', args: ['worktree', 'list', '--porcelain'], options: { cwd: '/r' } },
      { id: 3, file: 'gh', args: ['pr', 'list'], options: { cwd: '/r', timeout: 30_000 } },
      { id: 4, file: 'git', args: ['status'] },
    ]);
    latest().reply(ok(3, 'prs'));
    latest().reply(ok(1, 'abc123'));
    latest().reply(ok(2, 'worktrees'));
    await expect(head).resolves.toMatchObject({ stdout: 'abc123' });
    await expect(list).resolves.toMatchObject({ stdout: 'worktrees' });
    await expect(prs).resolves.toMatchObject({ stdout: 'prs' });
    expect(runHere).not.toHaveBeenCalled();
    expect(notes).toEqual(['process host up in 420 ms; 3 commands waited for it']);
  });

  it(`run here, in order, once they have waited ${HOST_WAIT_MS / 1000} s, as do the next until the host is up`, async () => {
    const { host, runHere, notes, fire, latest } = setup();
    host.start();
    const first = host.run('git', ['rev-parse', '--git-dir'], { cwd: '/a' });
    const second = host.run('git', ['status'], { cwd: '/b', timeout: 10_000 });
    fire(HOST_WAIT_MS);

    expect(runHere.mock.calls).toEqual([
      ['git', ['rev-parse', '--git-dir'], { cwd: '/a' }],
      ['git', ['status'], { cwd: '/b', timeout: 10_000 }],
    ]);
    await expect(first).resolves.toEqual({ stdout: 'here: git rev-parse --git-dir' });
    await expect(second).resolves.toEqual({ stdout: 'here: git status' });
    expect(notes).toEqual([`process host wasn't up after ${HOST_WAIT_MS / 1000} s; 2 commands that waited for it, and those after them until it is, run in the main process`]);

    // The start is slow: the next don't wait for it too.
    await expect(host.run('git', ['log'])).resolves.toEqual({ stdout: 'here: git log' });
    expect(runHere).toHaveBeenCalledTimes(3);

    // Once it is up, commands go there again.
    latest().ready();
    void host.run('git', ['diff']);
    expect(latest().sent).toEqual([{ id: 1, file: 'git', args: ['diff'] }]);
    expect(runHere).toHaveBeenCalledTimes(3);
  });

  it('run here when the start fails, and the next wait for the restart', async () => {
    const { host, hosts, runHere, fire, latest } = setup();
    host.start();
    const status = host.run('git', ['status']);
    latest().exit(1);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });

    // The restart is a new start: commands wait for it.
    const log = host.run('git', ['log']);
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
    const diff = host.run('git', ['diff']);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 1, file: 'git', args: ['log'] }, { id: 2, file: 'git', args: ['diff'] }]);
    latest().reply(ok(1, 'log'));
    latest().reply(ok(2, 'diff'));
    await expect(log).resolves.toMatchObject({ stdout: 'log' });
    await expect(diff).resolves.toMatchObject({ stdout: 'diff' });
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('run here when the host never says it is ready', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    const first = latest();
    const status = host.run('git', ['status']);
    fire(HOST_START_TIMEOUT_MS);
    expect(first.killed).toBe(true);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    expect(first.sent).toEqual([]);
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('wait through a restart after a crash, for the new host', async () => {
    const { host, hosts, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    latest().exit(1);

    const status = host.run('git', ['status'], { cwd: '/r' });
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(2);
    const log = host.run('git', ['log'], { cwd: '/r' });
    expect(latest().sent).toEqual([]);
    latest().ready();
    expect(latest().sent).toEqual([
      { id: 1, file: 'git', args: ['status'], options: { cwd: '/r' } },
      { id: 2, file: 'git', args: ['log'], options: { cwd: '/r' } },
    ]);
    latest().reply(ok(1, 'clean'));
    latest().reply(ok(2, 'history'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    await expect(log).resolves.toMatchObject({ stdout: 'history' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it(`run here when a restart takes longer than ${HOST_WAIT_MS / 1000} s`, async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    latest().exit(1);
    const status = host.run('git', ['status']);
    fire(HOST_WAIT_MS);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('wait for a killed host until its exit, and run here if the exit never comes', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const hung = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(hung).rejects.toMatchObject({ timedOut: true });
    expect(latest().killed).toBe(true);

    const status = host.run('git', ['status']);
    expect(runHere).not.toHaveBeenCalled();
    fire(HOST_WAIT_MS);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    await expect(host.run('git', ['log'])).resolves.toEqual({ stdout: 'here: git log' });
  });

  it('a host-only command waits too, and fails rather than run here when the host is not up in time', async () => {
    const slow = setup();
    slow.host.start();
    const listed = slow.host.runInHost('typeperf', ['-sc', '1']);
    slow.fire(HOST_WAIT_MS);
    await expect(listed).rejects.toThrow("The process host isn't running, so typeperf didn't run");

    const broken = setup();
    broken.host.start();
    const next = broken.host.runInHost('typeperf', ['-sc', '1']);
    broken.latest().exit(1);
    await expect(next).rejects.toThrow("isn't running");

    expect(slow.runHere).not.toHaveBeenCalled();
    expect(broken.runHere).not.toHaveBeenCalled();
  });

  it('keeps the caller\'s stack on a host-only command that waited in vain', async () => {
    const { host, fire } = setup();
    host.start();
    const result = (function askedFromHere() { return host.runInHost('typeperf', ['-sc', '1']); })();
    fire(HOST_WAIT_MS);
    const error = await result.then(() => null, (e: Error) => e);
    expect(error?.stack).toContain('askedFromHere');
  });

  it(`run here once the host gives up after ${MAX_FAILURES} failures`, async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    for (let i = 0; i < MAX_FAILURES - 1; i++) {
      latest().exit(1);
      fire(RESTART_DELAY_MS);
    }
    const status = host.run('git', ['status']);
    latest().exit(1);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    await host.run('git', ['log']);
    expect(runHere).toHaveBeenCalledTimes(2);
  });

  it('run here at quit, never having been sent, as later ones do (a host-only one fails)', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    latest().exit(1);
    const commit = host.run('git', ['commit', '-m', 'x']);
    const listed = host.runInHost('typeperf', ['-sc', '1']);
    host.stop();
    await expect(commit).resolves.toEqual({ stdout: 'here: git commit -m x' });
    await expect(listed).rejects.toThrow("isn't running");
    await host.run('git', ['status']);
    expect(runHere).toHaveBeenCalledTimes(2);
  });

  it('get their deadline when sent, not while they wait, and still time out', async () => {
    const { host, notes, fire, latest } = setup();
    host.start();
    const prs = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    // No deadline runs while it waits: nothing happens.
    fire(30_000 + DEADLINE_MARGIN_MS);
    expect(latest().killed).toBe(false);

    latest().ready();
    expect(latest().sent).toEqual([{ id: 1, file: 'gh', args: ['pr', 'list'], options: { timeout: 30_000 } }]);
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(prs).rejects.toMatchObject({ timedOut: true, message: expect.stringContaining('gh pr got no answer') });
    expect(latest().killed).toBe(true);
    expect(notes.at(-1)).toBe('process host stopped answering (gh pr); restarting it');
  });

  it('are in flight like any other once sent: a host that dies sends read-only ones back to wait, and fails the rest', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    const status = host.run('git', ['status']);
    const commit = host.run('git', ['commit', '-m', 'x']);
    latest().ready();
    latest().exit(1);
    await expect(commit).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: git commit`);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 3, file: 'git', args: ['status'] }]);
    latest().reply(ok(3, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('run here when the host is up but they cannot be sent', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    const status = host.run('git', ['status']);
    latest().failPost = true;
    latest().ready();
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    expect(runHere).toHaveBeenCalledTimes(1);
  });
});

describe('process host: commands safe to repeat, in flight when it dies', () => {
  it('wait for the restart, in the order asked for and ahead of those asked for since, none here', async () => {
    const { host, runHere, killed, notes, fire, latest } = setup();
    host.start();
    latest().ready();
    // At launch: the restore's commands in flight.
    const head = host.run('git', ['rev-parse', 'HEAD'], { cwd: '/a' });
    const lookup = host.run('where.exe', ['claude'], { timeout: 10_000, idempotent: true });
    const status = host.run('git', ['status'], { cwd: '/b', timeout: 10_000 });
    latest().started(1, 101);
    latest().started(3, 103);
    latest().exit(1);
    // Their processes are stopped, as before.
    expect(killed).toEqual([101, 103]);

    const log = host.run('git', ['log'], { cwd: '/a' });
    fire(RESTART_DELAY_MS);
    const diff = host.run('git', ['diff'], { cwd: '/a' });
    expect(latest().sent).toEqual([]);
    latest().ready();
    expect(latest().sent).toEqual([
      { id: 4, file: 'git', args: ['rev-parse', 'HEAD'], options: { cwd: '/a' } },
      { id: 5, file: 'where.exe', args: ['claude'], options: { timeout: 10_000 } },
      { id: 6, file: 'git', args: ['status'], options: { cwd: '/b', timeout: 10_000 } },
      { id: 7, file: 'git', args: ['log'], options: { cwd: '/a' } },
      { id: 8, file: 'git', args: ['diff'], options: { cwd: '/a' } },
    ]);
    expect(notes.at(-1)).toBe('process host up in 0 ms; 5 commands waited for it');
    latest().reply(ok(6, 'clean'));
    latest().reply(ok(4, 'abc123'));
    latest().reply(ok(5, 'C:\\bin\\claude.exe'));
    latest().reply(ok(7, 'history'));
    latest().reply(ok(8, 'changes'));
    await expect(head).resolves.toMatchObject({ stdout: 'abc123' });
    await expect(lookup).resolves.toMatchObject({ stdout: 'C:\\bin\\claude.exe' });
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    await expect(log).resolves.toMatchObject({ stdout: 'history' });
    await expect(diff).resolves.toMatchObject({ stdout: 'changes' });
    expect(runHere).not.toHaveBeenCalled();
    // Their old processes aren't stopped again.
    expect(killed).toEqual([101, 103]);
  });

  it('go ahead of those that waited for a host killed for not answering', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const hung = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    const status = host.run('git', ['status']);
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(hung).rejects.toMatchObject({ timedOut: true });
    // Asked for while the killed host is still going: it waits.
    const log = host.run('git', ['log']);
    latest().exit(15);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([
      { id: 3, file: 'git', args: ['status'] },
      { id: 4, file: 'git', args: ['log'] },
    ]);
    latest().reply(ok(3, 'clean'));
    latest().reply(ok(4, 'history'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    await expect(log).resolves.toMatchObject({ stdout: 'history' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it(`run here, in order, when the restart takes longer than ${HOST_WAIT_MS / 1000} s`, async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const status = host.run('git', ['status'], { cwd: '/r' });
    const lookup = host.run('where.exe', ['claude'], { idempotent: true });
    latest().exit(1);
    const log = host.run('git', ['log'], { cwd: '/r' });
    expect(runHere).not.toHaveBeenCalled();

    fire(HOST_WAIT_MS);
    expect(runHere.mock.calls).toEqual([
      ['git', ['status'], { cwd: '/r' }],
      ['where.exe', ['claude'], {}],
      ['git', ['log'], { cwd: '/r' }],
    ]);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    await expect(lookup).resolves.toEqual({ stdout: 'here: where.exe claude' });
    await expect(log).resolves.toEqual({ stdout: 'here: git log' });
  });

  it('run here when the restart fails', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const status = host.run('git', ['status']);
    latest().exit(1);
    fire(RESTART_DELAY_MS);
    expect(runHere).not.toHaveBeenCalled();
    // The new host dies before it is up.
    latest().exit(1);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    expect(latest().sent).toEqual([]);
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('run here if the next host dies running them too: they may be what kills it', async () => {
    const { host, hosts, runHere, killed, fire, latest } = setup();
    host.start();
    latest().ready();
    const diff = host.run('git', ['diff'], { cwd: '/r' });
    latest().started(1, 101);
    latest().exit(1);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 2, file: 'git', args: ['diff'], options: { cwd: '/r' } }]);

    latest().exit(1);
    await expect(diff).resolves.toEqual({ stdout: 'here: git diff' });
    expect(runHere).toHaveBeenCalledTimes(1);
    // The first host's process isn't stopped twice: its pid may be another's by now.
    expect(killed).toEqual([101]);
    // The host itself still restarts.
    fire(RESTART_DELAY_MS);
    expect(hosts).toHaveLength(3);
  });

  it(`run here, ahead of those waiting, once the host backs off after ${MAX_FAILURES} failures`, async () => {
    const { host, runHere, notes, fire, latest } = setup();
    host.start();
    for (let i = 0; i < MAX_FAILURES - 1; i++) {
      latest().ready();
      latest().exit(1);
      fire(RESTART_DELAY_MS);
    }
    latest().ready();
    const hung = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    const status = host.run('git', ['status']);
    const kill = host.run('taskkill.exe', ['/PID', '4242', '/T', '/F'], { reject: false, idempotent: true });
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(hung).rejects.toMatchObject({ timedOut: true });
    const log = host.run('git', ['log']);
    expect(runHere).not.toHaveBeenCalled();

    latest().exit(15);
    expect(notes.at(-1)).toBe(`process host exited with code 15; starting it again in ${BACKOFF_RESTART_DELAY_MS / 1000} s, git commands run in the main process meanwhile`);
    expect(runHere.mock.calls.map(([file, args]) => `${file} ${args[0]}`)).toEqual(['git status', 'taskkill.exe /PID', 'git log']);
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    await expect(kill).resolves.toEqual({ stdout: 'here: taskkill.exe /PID 4242 /T /F' });
    await expect(log).resolves.toEqual({ stdout: 'here: git log' });
  });

  it('run here at quit if idempotent, ahead of those waiting; read-only ones fail', async () => {
    const { host, runHere, killed, fire, latest } = setup();
    host.start();
    latest().ready();
    const kill = host.run('taskkill.exe', ['/PID', '4242', '/T', '/F'], { reject: false, idempotent: true });
    latest().started(1, 202);
    // Nothing from the host after this: it has stopped answering.
    const hung = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    const status = host.run('git', ['status']);
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(hung).rejects.toMatchObject({ timedOut: true });
    const commit = host.run('git', ['commit', '-m', 'x']);

    host.stop();
    expect(killed).toEqual([202]);
    expect(runHere.mock.calls.map(([file]) => file)).toEqual(['taskkill.exe', 'git']);
    await expect(kill).resolves.toEqual({ stdout: 'here: taskkill.exe /PID 4242 /T /F' });
    await expect(status).rejects.toThrow(HOST_STOPPED_MESSAGE);
    await expect(commit).resolves.toEqual({ stdout: 'here: git commit -m x' });
    // Nothing is left waiting.
    fire(HOST_WAIT_MS);
    expect(runHere).toHaveBeenCalledTimes(2);
  });
});

describe('process host: asked whether it is there while commands wait', () => {
  const pings = (h: FakeHost) => (h.sent as unknown[]).filter((m) => m === HOST_PING).length;

  it('is restarted once it says nothing for long, and only what is safe to repeat runs again', async () => {
    const { host, hosts, fire, notes, runHere, latest } = setup();
    host.start();
    latest().ready();
    const commit = host.run('git', ['commit', '-m', 'x']);
    const head = host.run('git', ['rev-parse', 'HEAD']);
    for (let i = 0; i < MAX_UNANSWERED_PINGS; i++) fire(PING_EVERY_MS);
    expect(pings(latest())).toBe(MAX_UNANSWERED_PINGS);
    expect(latest().killed).toBe(false);

    fire(PING_EVERY_MS);
    expect(latest().killed).toBe(true);
    expect(notes).toEqual(['process host has said nothing for 5 min, with 2 commands waiting; restarting it']);
    latest().exit(1);
    await expect(commit).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: git commit`);

    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(hosts).toHaveLength(2);
    expect(latest().sent.map((r) => r.args[0])).toEqual(['rev-parse']);
    latest().reply(ok(latest().sent[0].id, 'abc123'));
    await expect(head).resolves.toMatchObject({ stdout: 'abc123' });
    expect(runHere).not.toHaveBeenCalled();
  });

  it('keeps running, however long its command takes, while it answers or does anything else', () => {
    const { host, fire, latest } = setup();
    host.start();
    latest().ready();
    void host.run('git', ['commit', '-m', 'x']);
    for (let i = 0; i < 3 * MAX_UNANSWERED_PINGS; i++) {
      fire(PING_EVERY_MS);
      // A launch held it up for a while; then it caught up.
      if (i % 10 === 9) latest().emit('message', i % 20 === 9 ? HOST_ALIVE : { type: 'started', id: 1, pid: 7 });
    }
    expect(latest().killed).toBe(false);
  });

  it('is not taken for hung when a command goes overdue, since it answered', async () => {
    const { host, fire, latest } = setup();
    host.start();
    latest().ready();
    const late = host.run('git', ['add', '-A'], { timeout: 1000 });
    fire(PING_EVERY_MS);
    latest().emit('message', HOST_ALIVE);
    fire(1000 + DEADLINE_MARGIN_MS);
    await expect(late).rejects.toMatchObject({ timedOut: true });
    expect(latest().killed).toBe(false);
  });

  it('is left alone while nothing waits', () => {
    const { host, fire, latest } = setup();
    host.start();
    latest().ready();
    fire(PING_EVERY_MS);
    expect(pings(latest())).toBe(0);
    void host.run('git', ['status']);
    latest().reply(ok(1, 'clean'));
    for (let i = 0; i < 3; i++) fire(PING_EVERY_MS);
    expect(pings(latest())).toBe(0);
    // And asked again from the next command on.
    void host.run('git', ['status']);
    fire(PING_EVERY_MS);
    expect(pings(latest())).toBe(1);
  });
});

describe('process host: urgent commands', () => {
  const taskkill = 'C:\\Windows\\System32\\taskkill.exe';
  const kill = ['/PID', '4242', '/T', '/F'];

  it('run here at once while the host restarts, while one that is not urgent still waits', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    latest().exit(1);

    const status = host.run('git', ['status']);
    const killed = host.run(taskkill, kill, { timeout: 10_000, reject: false, idempotent: true, urgent: true });
    // Before the call returns, with only the options execa takes.
    expect(runHere.mock.calls).toEqual([[taskkill, kill, { timeout: 10_000, reject: false }]]);
    await expect(killed).resolves.toEqual({ stdout: `here: ${taskkill} ${kill.join(' ')}` });

    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 1, file: 'git', args: ['status'] }]);
    latest().reply(ok(1, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
    expect(runHere).toHaveBeenCalledTimes(1);
  });

  it('run here at once while the host starts, or is killed for not answering', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    void host.run(taskkill, kill, { idempotent: true, urgent: true });
    expect(runHere).toHaveBeenCalledTimes(1);

    latest().ready();
    const hung = host.run('gh', ['pr', 'list'], { timeout: 30_000 });
    fire(30_000 + DEADLINE_MARGIN_MS);
    await expect(hung).rejects.toMatchObject({ timedOut: true });
    void host.run(taskkill, kill, { idempotent: true, urgent: true });
    expect(runHere).toHaveBeenCalledTimes(2);
    expect(latest().sent).toEqual([{ id: 1, file: 'gh', args: ['pr', 'list'], options: { timeout: 30_000 } }]);
  });

  it('go to the host when it is up', () => {
    const { host, runHere, latest } = setup();
    host.start();
    latest().ready();
    void host.run(taskkill, kill, { reject: false, idempotent: true, urgent: true });
    expect(latest().sent).toEqual([{ id: 1, file: taskkill, args: kill, options: { reject: false } }]);
    expect(runHere).not.toHaveBeenCalled();
  });

  it('run again here at once when the host dies under them, rather than wait for the restart', async () => {
    const { host, runHere, killed, fire, latest } = setup();
    host.start();
    latest().ready();
    const status = host.run('git', ['status']);
    const killing = host.run(taskkill, kill, { reject: false, idempotent: true, urgent: true });
    latest().started(2, 900);
    latest().exit(1);

    expect(killed).toEqual([900]);
    expect(runHere.mock.calls).toEqual([[taskkill, kill, { reject: false }]]);
    await expect(killing).resolves.toEqual({ stdout: `here: ${taskkill} ${kill.join(' ')}` });
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 3, file: 'git', args: ['status'] }]);
    latest().reply(ok(3, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
  });

  it('host-only, are refused at once rather than wait', async () => {
    const { host, runHere, latest } = setup();
    host.start();
    await expect(host.runInHost('typeperf', ['-sc', '1'], { urgent: true })).rejects.toThrow("The process host isn't running, so typeperf didn't run");
    expect(latest().sent).toEqual([]);
    expect(runHere).not.toHaveBeenCalled();
  });
});

describe('process host: every way a command runs here settles it alike', () => {
  type Setup = ReturnType<typeof setup>;
  const up = (s: Setup) => { s.host.start(); s.latest().ready(); };
  const refused = "The process host isn't running, so typeperf didn't run";
  const paths: { name: string; options: HostedOptions; before: (s: Setup) => void; after: (s: Setup) => void; hostOnly: string }[] = [
    { name: 'before the host is started', options: {}, before: () => {}, after: () => {}, hostOnly: refused },
    { name: 'urgent, while the host restarts', options: { urgent: true }, before: (s) => { up(s); s.latest().exit(1); }, after: () => {}, hostOnly: refused },
    { name: `after waiting ${HOST_WAIT_MS / 1000} s for the host`, options: {}, before: (s) => s.host.start(), after: (s) => s.fire(HOST_WAIT_MS), hostOnly: refused },
    { name: 'when the start fails', options: {}, before: (s) => s.host.start(), after: (s) => s.latest().exit(1), hostOnly: refused },
    { name: 'when they cannot be sent', options: {}, before: (s) => { up(s); s.latest().failPost = true; }, after: () => {}, hostOnly: refused },
    { name: 'when the host dies under them', options: { idempotent: true, urgent: true }, before: up, after: (s) => s.latest().exit(1), hostOnly: HOST_STOPPED_MESSAGE },
    { name: 'when the host stops answering under them', options: { idempotent: true, timeout: 10_000 }, before: up, after: (s) => s.fire(10_000 + DEADLINE_MARGIN_MS), hostOnly: 'typeperf got no answer' },
    { name: 'at quit', options: { idempotent: true }, before: up, after: (s) => s.host.stop(), hostOnly: HOST_STOPPED_MESSAGE },
  ];

  for (const path of paths) {
    it(path.name, async () => {
      // A launch Node refuses before there is a promise (spawn EINVAL), and
      // a rejection that isn't an Error.
      const runHere = vi.fn((file: string, args: string[]) => {
        if (file === 'throws') throw new Error('spawn EINVAL');
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        if (file === 'rejects') return Promise.reject('not an Error');
        return Promise.resolve({ stdout: `here: ${file} ${args.join(' ')}` });
      });
      const s = setup({ runHere });
      path.before(s);
      const [thrown, notAnError, fine, hostOnly] = (function askedFromHere() {
        return [
          s.host.run('throws', [], path.options),
          s.host.run('rejects', [], path.options),
          s.host.run('fine', [], path.options),
          s.host.runInHost('typeperf', [], path.options),
        ];
      })();
      path.after(s);

      // The throw fails its command only: the next ones still run.
      await expect(thrown).rejects.toThrow('spawn EINVAL');
      expect(runHere.mock.calls.map(([file]) => file)).toEqual(['throws', 'rejects', 'fine']);
      await expect(fine).resolves.toEqual({ stdout: 'here: fine ' });
      const wrapped = await notAnError.then(() => null, (e: unknown) => e);
      expect(wrapped).toBeInstanceOf(Error);
      expect((wrapped as Error).message).toBe('not an Error');
      expect((wrapped as Error).stack).toContain('askedFromHere');
      const refusal = await hostOnly.then(() => null, (e: unknown) => e);
      expect(refusal).toBeInstanceOf(Error);
      expect((refusal as Error).message).toContain(path.hostOnly);
      expect((refusal as Error).stack).toContain('askedFromHere');
    });
  }
});

describe('process host: spawned processes', () => {
  const spawnOf = (h: FakeHost) => h.sent.filter((m) => (m as { type?: string }).type !== undefined) as unknown as (SpawnRequest | StdioRequest)[];

  it('starts a process in the host and passes on its output and exit', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();

    const proc = host.spawn('C:\\sdk\\claude.exe', ['--x'], { cwd: '/w', env: { A: '1' } });
    const seen = watch(proc);
    expect(spawnOf(latest())).toEqual([{ type: 'spawn', id: 1, file: 'C:\\sdk\\claude.exe', args: ['--x'], cwd: '/w', env: { A: '1' } }]);
    expect(proc.pid).toBeUndefined();
    expect(proc.exitCode).toBeNull();

    latest().emit('message', { type: 'spawned', id: 1, pid: 42, launchMs: 5 });
    latest().emit('message', { type: 'stdout', id: 1, data: '{"type":"system"}\n' });
    latest().emit('message', { type: 'exit', id: 1, code: 0, signal: null });
    latest().emit('message', { type: 'stdout-end', id: 1 });
    latest().emit('message', { type: 'stderr-end', id: 1 });
    latest().emit('message', { type: 'close', id: 1 });
    await settle();

    expect(proc.pid).toBe(42);
    expect(proc.exitCode).toBe(0);
    expect(seen).toEqual(['exit 0 null', 'close', 'out {"type":"system"}\n', 'out end']);
  });

  it('hands its output on through timeOutput, with its size, and nothing else', async () => {
    const timed: number[] = [];
    const timeOutput = vi.fn((chars: number, deliver: () => void) => { timed.push(chars); deliver(); });
    const { host, latest } = setup({ timeOutput });
    host.start();
    latest().ready();
    const proc = host.spawn('claude.exe', []);
    const seen = watch(proc);
    latest().emit('message', { type: 'spawned', id: 1, pid: 42, launchMs: 5 });
    latest().emit('message', { type: 'stdout', id: 1, data: '{"a":1}\n' });
    latest().emit('message', { type: 'stderr', id: 1, data: 'warn' });
    latest().emit('message', { type: 'exit', id: 1, code: 0, signal: null });
    await settle();
    expect(timed).toEqual([8, 4]);
    expect(seen).toEqual(['exit 0 null', 'out {"a":1}\n']);

    // A process started here, the host never having come up, the same way.
    const down = setup({ timeOutput });
    down.host.start();
    watch(down.host.spawn('claude.exe', []));
    down.fire(HOST_START_TIMEOUT_MS);
    down.local[0].post({ type: 'stdout', id: 0, data: 'xyz' });
    expect(timed).toEqual([8, 4, 3]);
  });

  it("hands on the output of a process that isn't an agent (agentOutput: false) without timeOutput, and keeps the option from the host", async () => {
    const timeOutput = vi.fn((_chars: number, deliver: () => void) => deliver());
    const { host, latest } = setup({ timeOutput });
    host.start();
    latest().ready();
    const gh = host.spawn('gh', ['pr', 'view'], { findCommand: true, agentOutput: false });
    const seen = watch(gh);
    const agent = host.spawn('claude.exe', [], { agentOutput: true });
    watch(agent);
    expect(spawnOf(latest())).toEqual([
      { type: 'spawn', id: 1, file: 'gh', args: ['pr', 'view'], findCommand: true },
      { type: 'spawn', id: 2, file: 'claude.exe', args: [] },
    ]);
    latest().emit('message', { type: 'stdout', id: 1, data: '{"number":7}' });
    latest().emit('message', { type: 'stderr', id: 1, data: 'warn' });
    latest().emit('message', { type: 'stdout', id: 2, data: '{"a":1}\n' });
    await settle();
    expect(seen).toEqual(['out {"number":7}']);
    expect(timeOutput.mock.calls.map(([chars]) => chars)).toEqual([8]);

    // Started here, the host never having come up, the same way.
    const down = setup({ timeOutput });
    down.host.start();
    const typeperf = down.host.spawn('typeperf.exe', [], { agentOutput: false });
    const here = watch(typeperf);
    down.fire(HOST_START_TIMEOUT_MS);
    expect(down.local[0].requests).toEqual([{ type: 'spawn', id: 0, file: 'typeperf.exe', args: [] }]);
    down.local[0].post({ type: 'stdout', id: 0, data: '"(PDH-CSV 4.0)"' });
    await settle();
    expect(here).toEqual(['out "(PDH-CSV 4.0)"']);
    expect(timeOutput).toHaveBeenCalledOnce();
  });

  it('passes output on as strings, as the host decoded it', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const proc = host.spawn('claude.exe', []);
    const chunks: unknown[] = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    latest().emit('message', { type: 'stdout', id: 1, data: '€ {"a":1}\n' });
    await settle();
    expect(chunks).toEqual(['€ {"a":1}\n']);
  });

  it('sends its input, and a request to stop it, to the host', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const proc = host.spawn('claude.exe', []);

    proc.stdin.write('{"type":"user"}\n');
    proc.stdin.end();
    await settle();
    expect(proc.kill('SIGTERM')).toBe(true);
    expect(proc.killed).toBe(true);

    expect(spawnOf(latest()).slice(1)).toEqual([
      { type: 'stdin', id: 1, data: '{"type":"user"}\n' },
      { type: 'stdin-end', id: 1 },
      { type: 'kill', id: 1, signal: 'SIGTERM' },
    ]);
  });

  it('waits for a starting host rather than starting the process here', async () => {
    const { host, local, latest } = setup();
    host.start();
    const proc = host.spawn('claude.exe', ['--x']);
    proc.stdin.write('early\n');
    await settle();
    expect(local).toEqual([]);
    expect(latest().sent).toEqual([]);

    latest().ready();
    expect(spawnOf(latest())).toEqual([
      { type: 'spawn', id: 1, file: 'claude.exe', args: ['--x'] },
      { type: 'stdin', id: 1, data: 'early\n' },
    ]);
  });

  it('waits through a restart after a failure', () => {
    const { host, hosts, local, fire, latest } = setup();
    host.start();
    latest().ready();
    latest().exit(1);

    host.spawn('claude.exe', []);
    expect(local).toEqual([]);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(hosts).toHaveLength(2);
    expect(spawnOf(latest())).toEqual([{ type: 'spawn', id: 1, file: 'claude.exe', args: [] }]);
  });

  it('starts the process here when the host never came up', async () => {
    const { host, local, fire, latest } = setup();
    host.start();
    const proc = host.spawn('claude.exe', ['--x'], { cwd: '/w' });
    proc.stdin.write('hi\n');
    fire(HOST_START_TIMEOUT_MS);
    await settle();

    expect(latest().sent).toEqual([]);
    expect(local).toHaveLength(1);
    expect(local[0].requests).toEqual([
      { type: 'spawn', id: 0, file: 'claude.exe', args: ['--x'], cwd: '/w' },
      { type: 'stdin', id: 0, data: 'hi\n' },
    ]);
    local[0].post({ type: 'spawned', id: 0, pid: 7, launchMs: 1 });
    expect(proc.pid).toBe(7);
  });

  it('starts the process here when the host was never started, has given up, or has stopped', () => {
    const neverStarted = setup();
    neverStarted.host.spawn('claude.exe', []);
    expect(neverStarted.local).toHaveLength(1);

    const stopped = setup();
    stopped.host.start();
    stopped.latest().ready();
    stopped.latest().exit(1);
    stopped.host.stop();
    stopped.host.spawn('claude.exe', []);
    expect(stopped.local).toHaveLength(1);
  });

  it('starts a host-only process in the host, and never here: it fails to start instead', async () => {
    const errorsOf = (proc: HostedProcess) => {
      const errors: string[] = [];
      proc.on('error', (e: Error) => errors.push(e.message));
      return errors;
    };
    const { host, local, fire, latest } = setup();
    // Never started.
    let proc = host.spawnInHost('typeperf', ['-sc', '1']);
    let errors = errorsOf(proc);
    let seen = watch(proc);
    await settle();
    expect(errors).toEqual(["The process host isn't running, so typeperf didn't start"]);
    expect(seen).toEqual(['close', 'out end']);

    // Starting: it waits for the host, and starts there.
    host.start();
    host.spawnInHost('typeperf', ['-sc', '1']);
    latest().ready();
    expect(latest().sent).toEqual([{ type: 'spawn', id: 1, file: 'typeperf', args: ['-sc', '1'] }]);

    // Up, but the message can't be sent.
    latest().failPost = true;
    errors = errorsOf(host.spawnInHost('typeperf', ['-sc', '1']));
    await settle();
    expect(errors).toEqual(["The process host isn't running, so typeperf didn't start"]);

    // Restarting, and its start fails.
    latest().failPost = false;
    latest().exit(1);
    proc = host.spawnInHost('typeperf', ['-sc', '1']);
    errors = errorsOf(proc);
    seen = watch(proc);
    fire(RESTART_DELAY_MS);
    fire(HOST_START_TIMEOUT_MS);
    await settle();
    expect(errors).toEqual(["The process host isn't running, so typeperf didn't start"]);
    expect(seen).toEqual(['close', 'out end']);
    expect(local).toEqual([]);
  });

  it('reports a start that Node throws here to listeners added once spawn has returned', async () => {
    // The host down, the process starts in this process, inside spawn(); on
    // Windows Node throws EINVAL, EPERM or ENAMETOOLONG rather than emit them.
    const einval = Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL', syscall: 'spawn' });
    const throwing = (() => { throw einval; }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const { host } = setup({ spawnHere: (post) => createSpawnRunner(post, () => Promise.resolve(undefined), throwing) });

    const proc = host.spawn('npm', ['install'], { findCommand: true });
    const errors: Error[] = [];
    proc.on('error', (e: Error) => errors.push(e));
    const seen = watch(proc);
    await settle();

    expect(errors).toEqual([expect.objectContaining({ code: 'EINVAL', message: 'spawn EINVAL' })]);
    expect(seen).toEqual(['close', 'out end']);
  });

  it("kills a process's tree in the host: asks it, and passes the answer on before the close", async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const proc = host.spawn('C:\\sdk\\claude.exe', []);
    const killed = proc.killTree();
    expect(spawnOf(latest())).toEqual([
      { type: 'spawn', id: 1, file: 'C:\\sdk\\claude.exe', args: [] },
      { type: 'kill-tree', id: 1 },
    ]);
    latest().emit('message', { type: 'spawned', id: 1, pid: 42, launchMs: 5 });
    latest().emit('message', { type: 'exit', id: 1, code: 1, signal: null });
    latest().emit('message', { type: 'tree-killed', id: 1, killed: true });
    latest().emit('message', { type: 'close', id: 1 });
    await expect(killed).resolves.toBe(true);
  });

  it('a tree kill asked for before the host came up never starts the process', async () => {
    const { host, local, latest } = setup();
    host.start();
    const proc = host.spawn('claude.exe', []);
    const killed = proc.killTree();
    latest().ready();
    expect(latest().sent).toEqual([]);
    expect(local).toEqual([]);
    await expect(killed).resolves.toBe(false);
  });

  it('a tree kill the host dies before answering fails', async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const proc = host.spawn('claude.exe', []);
    latest().emit('message', { type: 'spawned', id: 1, pid: 42, launchMs: 5 });
    const killed = proc.killTree();
    latest().exit(1);
    await expect(killed).rejects.toThrow("The process host stopped before claude.exe's process tree was killed");
  });

  describe('a process started here, the host down', () => {
    const realPlatform = process.platform;
    const started: HostedProcess[] = [];
    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
      // One a failed test left running.
      for (const proc of started.splice(0)) if (proc.pid && proc.exitCode === null && proc.signalCode === null) process.kill(proc.pid);
    });
    /** A real process that waits to be killed, started here: the host never started. */
    function startHere(extra: Partial<ProcessHostDeps>) {
      const down = setup({ spawnHere: undefined, ...extra });
      const proc = down.host.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      started.push(proc);
      const closed = new Promise((resolve) => proc.once('close', resolve));
      return { ...down, proc, closed };
    }

    it('has its tree killed with killTreeHere', async () => {
      const killTreeHere = vi.fn((pid: number) => { process.kill(pid); return Promise.resolve(undefined); });
      const { proc, closed } = startHere({ killTreeHere });
      expect(proc.pid).toBeGreaterThan(0);
      await expect(proc.killTree()).resolves.toBe(true);
      expect(killTreeHere).toHaveBeenCalledWith(proc.pid);
      await closed;
    });

    it('by default with the commands this process runs (runHere)', async () => {
      // ps, then a kill: the same on every platform the tests run on.
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      const { proc, closed, runHere } = startHere({});
      await expect(proc.killTree()).resolves.toBe(true);
      expect(runHere).toHaveBeenCalledWith('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 10_000, reject: false });
      await closed;
    });
  });

  it('a process stopped before the host came up never starts', () => {
    const { host, local, latest } = setup();
    host.start();
    const proc = host.spawn('claude.exe', []);
    const seen = watch(proc);
    proc.kill('SIGTERM');

    latest().ready();
    expect(latest().sent).toEqual([]);
    expect(local).toEqual([]);
    expect(seen).toEqual(['exit null SIGKILL', 'close']);
  });

  it('stops and ends its processes when the host dies', async () => {
    const { host, notes, trees, latest } = setup();
    host.start();
    latest().ready();
    const proc = host.spawn('C:\\sdk\\claude.exe', []);
    const seen = watch(proc);
    latest().emit('message', { type: 'spawned', id: 1, pid: 42, program: 'claude.exe', launchMs: 5 });
    // It exited, and something it started holds its output: its pid may be
    // another process's by now.
    const gone = host.spawn('C:\\sdk\\claude.exe', []);
    latest().emit('message', { type: 'spawned', id: 2, pid: 43, program: 'claude.exe', launchMs: 5 });
    latest().emit('message', { type: 'exit', id: 2, code: 0, signal: null });
    expect(gone.exitCode).toBe(0);

    latest().exit(1);
    await settle();

    expect(trees).toEqual([[42, 'claude.exe']]);
    expect(seen).toEqual(['exit null SIGKILL', 'close', 'out end']);
    expect(notes).toContain('claude.exe stopped with the process host');
    // Input for it goes nowhere now.
    proc.stdin.write('late\n');
  });

  it('says a process was lost to a host that died, not to one stopped at quit', () => {
    const crashed = setup();
    crashed.host.start();
    crashed.latest().ready();
    const proc = crashed.host.spawn('claude', ['mcp', 'list'], { shell: true });
    expect(spawnOf(crashed.latest())).toEqual([{ type: 'spawn', id: 1, file: 'claude', args: ['mcp', 'list'], shell: true }]);
    crashed.latest().exit(1);
    expect(proc.hostDied).toBe(true);

    const quit = setup();
    quit.host.start();
    quit.latest().ready();
    const atQuit = quit.host.spawn('claude', ['mcp', 'list'], { shell: true });
    quit.host.stop();
    expect(atQuit.exitCode).toBeNull();
    expect(atQuit.signalCode).toBe('SIGKILL');
    expect(atQuit.hostDied).toBe(false);
  });

  it('notes a slow start the host absorbed', () => {
    const { host, notes, latest } = setup();
    host.start();
    latest().ready();
    host.spawn('C:\\sdk\\claude.exe', []);
    latest().emit('message', { type: 'spawned', id: 1, pid: 42, launchMs: 21_446 });
    expect(notes).toEqual(['claude.exe took 21446 ms to start, in the process host (the window kept responding)']);

    host.spawn('C:\\sdk\\claude.exe', []);
    latest().emit('message', { type: 'spawned', id: 2, pid: 43, launchMs: 2_072.4, findMs: 0 });
    expect(notes[1]).toBe('claude.exe took 2072 ms to start (finding it 0 ms, creating the process 2072 ms), in the process host (the window kept responding)');
  });

  it('starts the process here when the request cannot be sent', () => {
    const { host, local, latest } = setup();
    host.start();
    latest().ready();
    latest().failPost = true;
    host.spawn('claude.exe', []);
    expect(local).toHaveLength(1);
  });

  it('names the host, and what it runs, in its notes', () => {
    const { host, notes, fire, latest } = setup({ name: 'agent host', runs: 'agents' });
    host.start();
    for (let i = 0; i < MAX_FAILURES; i++) {
      latest().exit(1);
      fire(RESTART_DELAY_MS);
    }
    expect(notes.at(-1)).toBe('agent host exited with code 1; agents run in the main process from now on');
  });
});

describe('process host: after repeated failures, a host that has come up before', () => {
  /** Start the host, and have it come up and die MAX_FAILURES times in a row. */
  function failRepeatedly(env: ReturnType<typeof setup>) {
    env.host.start();
    for (let i = 0; i < MAX_FAILURES; i++) {
      env.latest().ready();
      env.latest().exit(1);
      if (i < MAX_FAILURES - 1) env.fire(RESTART_DELAY_MS);
    }
  }

  it(`starts again after ${BACKOFF_RESTART_DELAY_MS / 1000} s rather than give up, and commands run here meanwhile`, async () => {
    const env = setup();
    failRepeatedly(env);
    expect(env.notes.at(-1)).toBe(`process host exited with code 1; starting it again in ${BACKOFF_RESTART_DELAY_MS / 1000} s, git commands run in the main process meanwhile`);
    expect(env.host.gaveUp).toBe(false);
    // They don't wait for it, as they would for a restart.
    await expect(env.host.run('git', ['commit', '-m', 'x'])).resolves.toEqual({ stdout: 'here: git commit -m x' });

    env.fire(RESTART_DELAY_MS);
    expect(env.hosts).toHaveLength(MAX_FAILURES);
    env.fire(BACKOFF_RESTART_DELAY_MS);
    expect(env.hosts).toHaveLength(MAX_FAILURES + 1);
    env.latest().ready();
    void env.host.run('git', ['log']);
    expect(env.latest().sent).toEqual([{ id: 1, file: 'git', args: ['log'] }]);
    expect(env.runHere).toHaveBeenCalledTimes(1);
  });

  it('backs off again if it fails again soon after', () => {
    const env = setup();
    failRepeatedly(env);
    env.fire(BACKOFF_RESTART_DELAY_MS);
    env.latest().ready();
    env.latest().exit(2);
    expect(env.notes.at(-1)).toBe(`process host exited with code 2; starting it again in ${BACKOFF_RESTART_DELAY_MS / 1000} s, git commands run in the main process meanwhile`);
  });

  it('starts a process here at once while it waits, rather than wait for it', () => {
    const env = setup();
    failRepeatedly(env);
    env.host.spawn('claude', ['-p']);
    expect(env.local).toHaveLength(1);
  });
});

describe('process host: background commands', () => {
  const background = { background: true } as const;

  it('go to the host when it is up, without the option', () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    void host.run('git', ['status'], { cwd: '/a', background: true });
    expect(latest().sent).toEqual([{ id: 1, file: 'git', args: ['status'], options: { cwd: '/a' } }]);
  });

  it('run here before the host is started, as every command does', async () => {
    const { host, runHere } = setup();
    await expect(host.run('git', ['status'], background)).resolves.toEqual({ stdout: 'here: git status' });
    expect(runHere).toHaveBeenCalledWith('git', ['status'], {});
  });

  it(`wait for a start slower than ${HOST_WAIT_MS / 1000} s, never here, while the others run here`, async () => {
    const { host, runHere, notes, fire, latest } = setup();
    host.start();
    const status = host.run('git', ['status'], background);
    const log = host.run('git', ['log']);
    fire(HOST_WAIT_MS);
    await expect(log).resolves.toEqual({ stdout: 'here: git log' });
    expect(notes).toEqual([`process host wasn't up after ${HOST_WAIT_MS / 1000} s; 1 command that waited for it, and those after them until it is, run in the main process; 1 command in the background wait on for it`]);
    // Asked for once the others run here: it waits too.
    void host.run('git', ['diff'], background);
    expect(runHere).toHaveBeenCalledTimes(1);

    latest().ready();
    expect(latest().sent.map((r) => r.args[0])).toEqual(['status', 'diff']);
    latest().reply(ok(1, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
  });

  it(`fail, rather than run here, when the host isn't up ${BACKGROUND_WAIT_MS / 1000} s after that`, async () => {
    const { host, runHere, fire } = setup();
    host.start();
    const status = host.run('git', ['status'], background);
    fire(HOST_WAIT_MS);
    fire(BACKGROUND_WAIT_MS);
    await expect(status).rejects.toThrow("The process host isn't up, so git status was skipped rather than run in the main process");
    expect(runHere).not.toHaveBeenCalled();
  });

  it('fail at once while the host waits to start again after repeated failures', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    const status = host.run('git', ['status'], background);
    fire(HOST_WAIT_MS);
    for (let i = 0; i < MAX_FAILURES; i++) {
      latest().ready();
      latest().exit(1);
      if (i < MAX_FAILURES - 1) fire(RESTART_DELAY_MS);
    }
    await expect(host.run('git', ['diff'], background)).rejects.toThrow(/was skipped rather than run in the main process/);
    // One already waiting (sent back by each host that died) stops waiting too.
    await expect(status).rejects.toThrow("The process host isn't up, so git status was skipped rather than run in the main process");
    expect(runHere).not.toHaveBeenCalled();
  });

  it('in flight when the host dies, wait for the restart, however long it takes, rather than run here', async () => {
    const { host, runHere, fire, latest } = setup();
    host.start();
    latest().ready();
    const status = host.run('git', ['status'], background);
    latest().exit(1);
    fire(HOST_WAIT_MS);
    expect(runHere).not.toHaveBeenCalled();

    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent).toEqual([{ id: 2, file: 'git', args: ['status'], options: {} }]);
    latest().reply(ok(2, 'clean'));
    await expect(status).resolves.toMatchObject({ stdout: 'clean' });
  });

  it('run here once a host that never came up gives up for good, those waiting included', async () => {
    const { host, fire, latest } = setup();
    host.start();
    const status = host.run('git', ['status'], background);
    for (let i = 0; i < MAX_FAILURES; i++) {
      latest().exit(1);
      if (i < MAX_FAILURES - 1) fire(RESTART_DELAY_MS);
    }
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
    await expect(host.run('git', ['log'], background)).resolves.toEqual({ stdout: 'here: git log' });
  });

  it('waiting at quit, run here as the others waiting do', async () => {
    const { host, fire } = setup();
    host.start();
    const status = host.run('git', ['status'], background);
    fire(HOST_WAIT_MS);
    host.stop();
    await expect(status).resolves.toEqual({ stdout: 'here: git status' });
  });

  it(`run ${MAX_BACKGROUND_IN_HOST} at a time in the host, the rest in turn, without holding up the others`, async () => {
    const { host, latest } = setup();
    host.start();
    latest().ready();
    const dirs = Array.from({ length: MAX_BACKGROUND_IN_HOST + 2 }, (_, i) => `/${i}`);
    const runs = dirs.map((cwd) => host.run('git', ['status'], { cwd, background: true }));
    void host.run('git', ['commit', '-m', 'x']);
    const sent = () => latest().sent.map((r) => r.options?.cwd ?? r.args[0]);
    expect(sent()).toEqual([...dirs.slice(0, MAX_BACKGROUND_IN_HOST), 'commit']);

    latest().reply(ok(2, 'clean'));
    await expect(runs[1]).resolves.toMatchObject({ stdout: 'clean' });
    expect(sent()).toEqual([...dirs.slice(0, MAX_BACKGROUND_IN_HOST), 'commit', dirs[MAX_BACKGROUND_IN_HOST]]);
  });

  it('waiting their turn when the host dies, wait for the restart and keep to the limit there', () => {
    const { host, fire, latest } = setup();
    host.start();
    latest().ready();
    for (let i = 0; i <= MAX_BACKGROUND_IN_HOST; i++) void host.run('git', ['status'], { cwd: `/${i}`, background: true });
    latest().exit(1);
    fire(RESTART_DELAY_MS);
    latest().ready();
    expect(latest().sent.map((r) => r.options?.cwd)).toEqual(Array.from({ length: MAX_BACKGROUND_IN_HOST }, (_, i) => `/${i}`));
    latest().reply(ok(latest().sent[0].id, 'clean'));
    expect(latest().sent.at(-1)?.options?.cwd).toBe(`/${MAX_BACKGROUND_IN_HOST}`);
  });
});

describe('process host: background commands of a project that does not answer', () => {
  /** A host that is up, and a run of `git status` in a worktree of `repo`. */
  function up() {
    const s = setup();
    s.host.start();
    s.latest().ready();
    const status = (repo: string, cwd: string, awaited = false) =>
      s.host.run('git', ['status'], { cwd, background: true, repo, awaited, timeout: BACKGROUND_LIMIT_MS });
    return { ...s, status, sent: () => s.latest().sent.map((r) => r.options?.cwd) };
  }

  it(`take ${MAX_BACKGROUND_PER_REPO} places at most, whatever worktrees they run in, so other projects get theirs`, () => {
    const { status, sent, latest } = up();
    for (let i = 0; i < 4; i++) void status('/stuck', `/stuck-${i}`);
    void status('/fine', '/fine-0');
    expect(sent()).toEqual(['/stuck-0', '/stuck-1', '/fine-0']);
    expect(latest().sent[0].options).toEqual({ cwd: '/stuck-0', timeout: BACKGROUND_LIMIT_MS });
    // One that ends makes room for the next of the same project.
    latest().reply(ok(1, 'clean'));
    expect(sent()).toEqual(['/stuck-0', '/stuck-1', '/fine-0', '/stuck-2']);
  });

  it("don't hold up one someone waits on, even with every place taken", () => {
    const { status, sent } = up();
    for (let i = 0; i < MAX_BACKGROUND_IN_HOST; i++) void status(`/stuck-${i}`, `/stuck-${i}`);
    void status('/fine', '/polled');
    void status('/fine', '/opened', true);
    void status('/stuck-0', '/opened-too', true);
    expect(sent().slice(MAX_BACKGROUND_IN_HOST)).toEqual(['/opened', '/opened-too']);
  });

  it('fail those waiting behind them once stopped at the limit, and no others', async () => {
    const { status, sent, latest } = up();
    const runs = ['/0', '/1', '/2', '/3'].map((cwd) => status('/stuck', cwd).then(() => 'read', (e: unknown) => [(e as { timedOut?: boolean }).timedOut, isSkipped(e)]));
    for (const cwd of ['/4', '/5']) void status('/fine', cwd);
    void status('/last', '/6');
    latest().reply({ id: 1, ok: false, launchMs: 1, error: { name: 'Error', message: 'Command timed out', timedOut: true } });
    expect(await Promise.all([runs[0], runs[2], runs[3]])).toEqual(Array(3).fill([true, true]));
    expect(sent()).toEqual(['/0', '/1', '/4', '/5', '/6']);
  });

  it('fail at the limit though they are not to reject, as how they exited is no answer', async () => {
    const { host, latest } = up();
    const run = (timeout: number) => host.run('git', ['cat-file', '-e', 'x'], { cwd: '/stuck', background: true, reject: false, timeout });
    const stopped = { stdout: '', stderr: '', failed: true, timedOut: true };
    const polled = run(BACKGROUND_LIMIT_MS);
    latest().reply({ id: 1, ok: true, launchMs: 1, result: stopped });
    const error = await polled.catch((e: unknown) => e);
    expect(error).toMatchObject({ message: 'Command timed out after 300000 milliseconds: git cat-file', timedOut: true });
    expect(isSkipped(error)).toBe(true);
    // A limit of its caller's own is for the caller to read.
    const timed = run(15_000);
    latest().reply({ id: 2, ok: true, launchMs: 1, result: stopped });
    await expect(timed).resolves.toEqual(stopped);
  });
});

describe('runProcess in the main process', () => {
  it("isn't held up by a program the command left running with its output open", async () => {
    const script = `
      const left = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
      left.unref();
      process.stdout.write(left.pid + '\\n', () => process.exit(0));`;
    const { stdout, exitCode } = await runProcess(process.execPath, ['-e', script]);
    process.kill(Number(stdout));
    expect(exitCode).toBe(0);
  }, 15_000);
});

describe('isReadOnly', () => {
  it('knows the git commands that only read', () => {
    for (const args of [
      ['--version'], ['rev-parse', '--abbrev-ref', 'HEAD'], ['status', '--porcelain=v1', '-z'], ['diff', '--numstat'],
      ['show', 'HEAD:a.ts'], ['log', '-10'], ['merge-base', 'a', 'b'], ['ls-files', '--error-unmatch', '--', 'x'],
      ['check-ignore', '-q', '--', 'x'], ['check-ref-format', '--branch', 'feat'], ['show-ref', '--verify', '--quiet', 'refs/heads/x'],
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], ['reflog', 'show', 'HEAD'],
      ['branch', '-r', '--format=%(refname:short)'], ['remote'], ['config', 'user.name'], ['worktree', 'list', '--porcelain'],
    ]) expect(isReadOnly('git', args), args.join(' ')).toBe(true);
  });

  it('leaves out every git command that writes, or might', () => {
    for (const args of [
      ['commit', '-m', 'x'], ['add', '-A'], ['fetch', '--prune'], ['push'], ['checkout', '-b', 'x'], ['worktree', 'add', 'p', 'b'],
      ['symbolic-ref', 'HEAD', 'refs/heads/x'], ['symbolic-ref', '--delete', 'HEAD'], ['reflog', 'expire'],
      ['branch', '-D', 'x'], ['branch', 'new'], ['branch', '--set-upstream-to=origin/x'], ['remote', 'add', 'o', 'u'],
      ['config', 'user.name', 'Jo'], ['config', '--unset', 'user.name'], ['hash-object', '-w', 'x'], ['-C', 'dir', 'status'], [],
    ]) expect(isReadOnly('git', args), args.join(' ')).toBe(false);
  });

  it('knows the gh commands that only read', () => {
    expect(isReadOnly('gh', ['pr', 'view', 'b', '--json', 'number'])).toBe(true);
    expect(isReadOnly('gh', ['pr', 'list', '--head', 'b'])).toBe(true);
    expect(isReadOnly('gh', ['auth', 'status'])).toBe(true);
    expect(isReadOnly('gh', ['api', 'repos/{owner}/{repo}/pulls/1/comments?per_page=100'])).toBe(true);
    expect(isReadOnly('C:\\Program Files\\GitHub CLI\\gh.exe', ['--version'])).toBe(true);

    expect(isReadOnly('gh', ['pr', 'create', '--title', 't'])).toBe(false);
    expect(isReadOnly('gh', ['pr', 'merge', '1'])).toBe(false);
    expect(isReadOnly('gh', ['api', '-X', 'POST', 'repos/o/r/issues'])).toBe(false);
    expect(isReadOnly('gh', ['api', 'repos/o/r/issues', '-f', 'title=x'])).toBe(false);
    expect(isReadOnly('gh', ['api', '--method=PATCH', 'x'])).toBe(false);
  });

  it('leaves out other programs', () => {
    expect(isReadOnly('npm', ['ls'])).toBe(false);
  });
});
