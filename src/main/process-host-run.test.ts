import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HostedProcess, type ProcessCommand } from './process-host-spawn.js';

// The command starts in the agent host (spawnProcess), never here.
const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn(), spawnProcessInHost: vi.fn() }));
vi.mock('./process-host.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnProcess: hosted.spawnProcess,
  spawnProcessInHost: hosted.spawnProcessInHost,
}));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { execa } from 'execa';
import { HOST_STOPPED_MESSAGE } from './process-host.js';
import { recordCommandPids, runInAgentHost, START_WAIT_MS } from './process-host-run.js';
import { LEFTOVER_LIMIT_MS, LEFTOVER_QUIET_MS } from './process-host-leftover.js';
import { inBackground } from './background-work.js';
import { isNetworkError } from './gh.js';
import { logger } from './logger.js';

/** The next command spawnProcess starts, driven by the test as the host
 *  would drive it. */
function nextCommand() {
  const proc = new HostedProcess('claude');
  hosted.spawnProcess.mockReturnValueOnce(proc);
  const send = (event: Parameters<HostedProcess['receive']>[0]) => proc.receive(event);
  return {
    proc,
    started: (pid = 4321) => send({ type: 'spawned', id: 1, pid, launchMs: 5 }),
    stdout: (data: string) => send({ type: 'stdout', id: 1, data }),
    stderr: (data: string) => send({ type: 'stderr', id: 1, data }),
    exited: (code: number | null, signal: string | null = null) => send({ type: 'exit', id: 1, code, signal }),
    /** It exits with `code` (or is killed) and its output ends. */
    exit(code: number | null, signal: string | null = null) {
      this.exited(code, signal);
      send({ type: 'close', id: 1 });
    },
  };
}

/** What a process its host doesn't have yet will be sent: connects it. */
function sentOnConnect(proc: HostedProcess): ProcessCommand[] {
  const sent: ProcessCommand[] = [];
  proc.connect((command) => sent.push(command));
  return sent;
}

beforeEach(() => {
  vi.clearAllMocks();
  hosted.spawnProcess.mockReset();
  hosted.spawnProcessInHost.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  // Nothing started in this process.
  expect(execa).not.toHaveBeenCalled();
});

describe('runInAgentHost', () => {
  it('starts the command in the agent host as execa would, and resolves with its output', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['plugin', 'list', '--json'], { cwd: '/repo', shell: true });
    cmd.started();
    cmd.stdout('{"installed":[]');
    cmd.stdout(']}\r\n');
    cmd.stderr('warn\n');
    cmd.exit(0);
    await expect(done).resolves.toMatchObject({ stdout: '{"installed":[]]}', stderr: 'warn', exitCode: 0, failed: false, timedOut: false });
    expect(hosted.spawnProcess).toHaveBeenCalledWith('claude', ['plugin', 'list', '--json'], { cwd: '/repo', shell: true, agentOutput: false });
  });

  it('keeps only the end of a long stdout when asked (keepLastChars), and all of stderr', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['api', 'repos/o/r/actions/jobs/1/logs'], { keepLastChars: 10 });
    cmd.started();
    for (const chunk of ['0123456789', 'abcdefghij', 'KLMNOPQRST', 'uvwxyz']) cmd.stdout(chunk);
    cmd.stderr('a long warning that stays whole');
    cmd.exit(0);
    await expect(done).resolves.toMatchObject({ stdout: 'QRSTuvwxyz', stderr: 'a long warning that stays whole' });
  });

  it('gives it the environment execa would', async () => {
    // None: the host's own, as execa's extended environment would be.
    let cmd = nextCommand();
    let done = runInAgentHost('claude', ['mcp', 'list']);
    cmd.exit(0);
    await done;
    expect(hosted.spawnProcess).toHaveBeenLastCalledWith('claude', ['mcp', 'list'], { agentOutput: false });

    // extendEnv: false: that environment and nothing else.
    const accountEnv = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/home/me/.claude-work' };
    cmd = nextCommand();
    done = runInAgentHost('claude', ['auth', 'status'], { env: accountEnv, extendEnv: false });
    cmd.exit(0);
    await done;
    expect(hosted.spawnProcess).toHaveBeenLastCalledWith('claude', ['auth', 'status'], { env: accountEnv, agentOutput: false });

    // Otherwise added to this one.
    cmd = nextCommand();
    done = runInAgentHost('claude', ['auth', 'status'], { env: { EXTRA: '1' } });
    cmd.exit(0);
    await done;
    expect(hosted.spawnProcess).toHaveBeenLastCalledWith('claude', ['auth', 'status'], { env: { ...process.env, EXTRA: '1' }, agentOutput: false });
  });

  it('finds the command on PATH as execa does when asked (findCommand), for gh.exe with no shell', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['pr', 'view', 'b'], { cwd: '/repo', findCommand: true, timeout: 30_000 });
    cmd.exit(0);
    await done;
    expect(hosted.spawnProcess).toHaveBeenCalledWith('gh', ['pr', 'view', 'b'], { cwd: '/repo', findCommand: true, agentOutput: false });
  });

  it('sends `input` to its stdin and then ends it, as execa does', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['api', '-X', 'POST', 'repos/o/r/pulls/1/reviews', '--input', '-'], { input: '{"event":"APPROVE"}' });
    const sent: unknown[] = [];
    // Until the host has the process, its input waits.
    cmd.proc.connect((command) => sent.push(command));
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'stdin', data: '{"event":"APPROVE"}' }, { type: 'stdin-end' }]));
    cmd.started();
    cmd.stdout('{"html_url":"u"}\n');
    cmd.exit(0);
    await expect(done).resolves.toMatchObject({ stdout: '{"html_url":"u"}' });
  });

  it('leaves stdin alone without `input`', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['auth', 'status']);
    const sent: unknown[] = [];
    cmd.proc.connect((command) => sent.push(command));
    cmd.exit(0);
    await done;
    expect(sent).toEqual([]);
  });

  it('goes by how the process exits when it stops reading its input early (EPIPE), as execa does', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['api', '--input', '-'], { input: 'x'.repeat(10) });
    cmd.started();
    cmd.proc.receive({ type: 'stdin-error', id: 1, error: { name: 'Error', message: 'write EPIPE', code: 'EPIPE' } });
    cmd.stderr('gh: Bad request\n');
    cmd.exit(1);
    await expect(done).rejects.toMatchObject({ exitCode: 1, stderr: 'gh: Bad request' });
  });

  it('starts a host-only command with spawnProcessInHost, which never starts it here', async () => {
    const proc = new HostedProcess('typeperf.exe');
    hosted.spawnProcessInHost.mockReturnValueOnce(proc);
    const done = runInAgentHost('typeperf.exe', ['-sc', '1'], { timeout: 30_000, hostOnly: true });
    expect(hosted.spawnProcessInHost).toHaveBeenCalledWith('typeperf.exe', ['-sc', '1'], { agentOutput: false });
    expect(hosted.spawnProcess).not.toHaveBeenCalled();
    // The agent host isn't up: it didn't start.
    proc.receive({ type: 'error', id: 0, error: { name: 'Error', message: "The agent host isn't running, so typeperf.exe didn't start" } });
    proc.receive({ type: 'close', id: 0 });
    await expect(done).rejects.toThrow("The agent host isn't running, so typeperf.exe didn't start");
  });

  it('starts background work with spawnProcessInHost, so a PR refresh never starts gh here', async () => {
    const proc = new HostedProcess('gh');
    hosted.spawnProcessInHost.mockReturnValueOnce(proc);
    const done = inBackground(() => runInAgentHost('gh', ['pr', 'list'], { timeout: 30_000 }));
    expect(hosted.spawnProcessInHost).toHaveBeenCalledWith('gh', ['pr', 'list'], { agentOutput: false });
    expect(hosted.spawnProcess).not.toHaveBeenCalled();
    proc.receive({ type: 'error', id: 0, error: { name: 'Error', message: "The agent host isn't running, so gh pr list didn't start" } });
    proc.receive({ type: 'close', id: 0 });
    await expect(done).rejects.toThrow("The agent host isn't running, so gh pr list didn't start");
  });

  it('rejects as execa did when it exits non-zero', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['plugin', 'install', 'x'], { shell: true });
    cmd.started();
    cmd.stderr('Plugin not found\n');
    cmd.exit(1);
    await expect(done).rejects.toMatchObject({
      message: 'Command failed with exit code 1: claude plugin install x\n\nPlugin not found',
      exitCode: 1,
      stderr: 'Plugin not found',
      failed: true,
      timedOut: false,
    });
  });

  it('rejects with the error that kept it from starting', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { cwd: '/gone' });
    cmd.proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'spawn cmd.exe ENOENT', code: 'ENOENT' } });
    cmd.proc.receive({ type: 'close', id: 1 });
    await expect(done).rejects.toMatchObject({ message: 'spawn cmd.exe ENOENT', code: 'ENOENT' });
  });

  it('kills the whole tree when it runs out of time, not just the shell', async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { shell: true, timeout: 60_000 });
    const failed = done.catch((e: unknown) => e);
    cmd.started(4321);
    cmd.stdout('figma: checking');
    await vi.advanceTimersByTimeAsync(60_000);
    // Killed by the agent host, which has it.
    expect(sentOnConnect(cmd.proc)).toEqual([{ type: 'kill-tree' }]);
    expect(await failed).toMatchObject({ message: expect.stringMatching(/^Command timed out after 60000 milliseconds: claude mcp list/), timedOut: true, stdout: 'figma: checking' });
  });

  it('stops the whole tree at its signal, and fails with its reason once that is gone', async () => {
    const cmd = nextCommand();
    const sent = sentOnConnect(cmd.proc);
    const stop = new AbortController();
    const done = runInAgentHost('git', ['push'], { signal: stop.signal });
    done.catch(() => {});
    cmd.started();
    stop.abort(new Error('stopped'));
    expect(sent).toContainEqual({ type: 'kill-tree' });
    cmd.exit(null, 'SIGTERM');
    await expect(done).rejects.toThrow('stopped');

    // Asked before it started: it never does.
    hosted.spawnProcess.mockClear();
    await expect(runInAgentHost('git', ['push'], { signal: stop.signal })).rejects.toThrow('stopped');
    expect(hosted.spawnProcess).not.toHaveBeenCalled();
  });

  it('succeeds all the same when it had finished by the time its signal came', async () => {
    const cmd = nextCommand();
    const stop = new AbortController();
    const done = runInAgentHost('git', ['push'], { signal: stop.signal });
    cmd.started();
    cmd.exited(0);
    stop.abort(new Error('stopped'));
    cmd.exit(0);
    await expect(done).resolves.toMatchObject({ exitCode: 0 });
  });

  it("doesn't log a command's arguments when it can't be stopped", async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    vi.spyOn(cmd.proc, 'killTree').mockRejectedValue(new Error('taskkill timed out'));
    const failed = runInAgentHost('claude', ['mcp', 'add', '-e', 'API_KEY=sk-fake'], { shell: true, timeout: 30_000 }).catch((e: unknown) => e);
    cmd.started();
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(logger.warn).toHaveBeenCalledWith("[process-host] couldn't stop claude:", expect.any(Error));
  });

  it('counts its time limit from its start, not while it waits for the agent host to start or restart', async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    let settled = false;
    const failed = runInAgentHost('gh', ['pr', 'view', 'b'], { findCommand: true, timeout: 30_000 })
      .finally(() => { settled = true; }).catch((e: unknown) => e);
    // The host restarting: longer than spawnProcess itself waits for it.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(settled).toBe(false);
    cmd.started(4321);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    expect(cmd.proc.stopRequested).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await failed).toMatchObject({ timedOut: true, message: expect.stringMatching(/^Command timed out after 30000 milliseconds: gh pr view b/) });
    expect(sentOnConnect(cmd.proc)).toEqual([{ type: 'kill-tree' }]);
  });

  it('runs its time limit at once when it started in this process (the agent host down), as spawn reported before returning', async () => {
    vi.useFakeTimers();
    const proc = new HostedProcess('claude');
    proc.receive({ type: 'spawned', id: 0, pid: 55, launchMs: 1 });
    hosted.spawnProcess.mockReturnValueOnce(proc);
    const failed = runInAgentHost('claude', ['auth', 'status'], { timeout: 15_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await failed).toMatchObject({ timedOut: true });
    expect(sentOnConnect(proc)).toEqual([{ type: 'kill-tree' }]);
  });

  it(`stops a command that hasn't started within START_WAIT_MS, and fails it, not as timed out (gh's offline cooldown)`, async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    let settled = false;
    const failed = runInAgentHost('gh', ['pr', 'view', 'b'], { findCommand: true, timeout: 30_000, idempotent: true })
      .finally(() => { settled = true; }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(START_WAIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await failed;
    expect(error).toMatchObject({ message: `Command didn't start within ${START_WAIT_MS / 1000} s: gh pr view b`, timedOut: false, failed: true });
    expect(isNetworkError(error)).toBe(false);
    // Still waiting for the host: it never starts there (spawn drops a
    // process asked to stop). Or, if the host had it already, the host
    // kills it with its tree once it has started it.
    expect(cmd.proc.stopRequested).toBe(true);
    const sent = sentOnConnect(cmd.proc);
    expect(sent).toEqual([{ type: 'kill-tree' }]);
    // Its time limit never starts, and it isn't run again.
    cmd.started(88);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([{ type: 'kill-tree' }]);
    expect(hosted.spawnProcess).toHaveBeenCalledOnce();
  });

  it('rejects at once with the error that kept it from starting, its wait for the start ended', async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['pr', 'view', 'b'], { findCommand: true, timeout: 30_000 });
    cmd.proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'spawn gh ENOENT', code: 'ENOENT' } });
    cmd.proc.receive({ type: 'close', id: 1 });
    await expect(done).rejects.toMatchObject({ message: 'spawn gh ENOENT', code: 'ENOENT' });
    expect(vi.getTimerCount()).toBe(0);
    expect(cmd.proc.killed).toBe(false);
  });

  it("answers with a command's exit code once it has gone quiet, though something it started holds its output, and doesn't kill by its PID, which may be another process's by now", async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { shell: true, timeout: 60_000 });
    const answered = vi.fn();
    void done.then(answered);
    cmd.started(4321);
    cmd.stdout('figma: ok\n');
    cmd.exited(0);
    await vi.advanceTimersByTimeAsync(LEFTOVER_QUIET_MS - 200);
    // The last of its own output was still on its way.
    cmd.stdout('linear: ok\n');
    await vi.advanceTimersByTimeAsync(LEFTOVER_QUIET_MS - 200);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await expect(done).resolves.toMatchObject({ stdout: 'figma: ok\nlinear: ok', exitCode: 0, timedOut: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sentOnConnect(cmd.proc)).toEqual([]);
  });

  it('answers though what a command left running never stops writing, and fails by its exit code', async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    const done = runInAgentHost('git', ['push']).catch((e: unknown) => e);
    cmd.started();
    cmd.stderr('rejected\n');
    cmd.exited(1);
    const writing = setInterval(() => cmd.stdout('.'), 50);
    await vi.advanceTimersByTimeAsync(LEFTOVER_LIMIT_MS);
    clearInterval(writing);
    expect(await done).toMatchObject({ exitCode: 1, stderr: 'rejected', timedOut: false });
  });

  it('runs an idempotent command again once if the host dies under it', async () => {
    const first = nextCommand();
    const second = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { shell: true, idempotent: true });
    first.started();
    first.proc.lost(true);
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalledTimes(2));
    second.started();
    second.stdout('figma: ok\n');
    second.exit(0);
    await expect(done).resolves.toMatchObject({ stdout: 'figma: ok' });
    expect(hosted.spawnProcess.mock.calls[1]).toEqual(hosted.spawnProcess.mock.calls[0]);
  });

  it("doesn't run an idempotent command again when it times out: only when its host dies", async () => {
    vi.useFakeTimers();
    const cmd = nextCommand();
    const done = runInAgentHost('gh', ['pr', 'view', 'b'], { findCommand: true, timeout: 30_000, idempotent: true });
    const failed = done.catch((e: unknown) => e);
    cmd.started(4321);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await failed).toMatchObject({ timedOut: true, message: expect.stringMatching(/^Command timed out after 30000 milliseconds: gh pr view b/) });
    expect(sentOnConnect(cmd.proc)).toEqual([{ type: 'kill-tree' }]);
    // Killed, it closes: that is no host dying.
    cmd.exit(null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(hosted.spawnProcess).toHaveBeenCalledOnce();
  });

  it('fails an idempotent command the host dies under twice, rather than run it a third time', async () => {
    const first = nextCommand();
    const second = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { idempotent: true });
    first.proc.lost(true);
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalledTimes(2));
    second.proc.lost(true);
    await expect(done).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: claude mcp list`);
    expect(hosted.spawnProcess).toHaveBeenCalledTimes(2);
  });

  it("doesn't run an idempotent command again when the host is stopped at quit", async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['mcp', 'list'], { idempotent: true });
    cmd.started();
    cmd.proc.lost();
    await expect(done).rejects.toMatchObject({ signal: 'SIGKILL' });
    expect(hosted.spawnProcess).toHaveBeenCalledOnce();
  });

  it('fails a command that is not idempotent if the host dies under it', async () => {
    const cmd = nextCommand();
    const done = runInAgentHost('claude', ['plugin', 'install', 'x'], { shell: true });
    cmd.started();
    cmd.proc.lost(true);
    await expect(done).rejects.toThrow(`${HOST_STOPPED_MESSAGE}: claude plugin install x`);
    expect(hosted.spawnProcess).toHaveBeenCalledOnce();
  });
});

describe('recordCommandPids', () => {
  // Pids no other test's commands have: a command another test left running
  // is in every recording.
  it('records the pids of the commands it runs, from when they start, until stopped, closed or not', async () => {
    const before = nextCommand();
    const gh = runInAgentHost('gh', ['--version']);
    before.started(71_001);
    const stop = recordCommandPids();

    const during = nextCommand();
    const typeperf = runInAgentHost('typeperf.exe', ['-sc', '1']);
    during.started(71_002);
    during.exit(0);
    await typeperf;
    // One that never starts has no pid.
    const failed = nextCommand();
    const missing = runInAgentHost('nope', []);
    failed.proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'spawn nope ENOENT' } });
    failed.exit(null);
    await expect(missing).rejects.toThrow('ENOENT');
    const pids = stop();

    const after = nextCommand();
    const auth = runInAgentHost('gh', ['auth', 'status']);
    after.started(71_003);
    before.exit(0);
    after.exit(0);
    await Promise.all([gh, auth]);

    // Running when it started, and started and closed while it ran: typeperf.
    expect(pids).toContain(71_001);
    expect(pids).toContain(71_002);
    expect(pids).not.toContain(71_003);
    // Once closed, they are in no later recording.
    const later = recordCommandPids()();
    for (const pid of [71_001, 71_002, 71_003]) expect(later).not.toContain(pid);
  });

  it('keeps a pid that a later command has by the time an earlier one with it closes', async () => {
    const first = nextCommand();
    const gh = runInAgentHost('gh', ['pr', 'view']);
    first.started(72_001);
    // It exited, and its pid went to the next, while a process it started
    // held its output open.
    first.exited(0);
    const second = nextCommand();
    const next = runInAgentHost('gh', ['pr', 'checks']);
    second.started(72_001);
    first.exit(0);
    await gh;
    expect(recordCommandPids()()).toContain(72_001);
    second.exit(0);
    await next;
    expect(recordCommandPids()()).not.toContain(72_001);
  });
});
