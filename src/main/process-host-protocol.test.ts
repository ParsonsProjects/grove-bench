import { describe, it, expect, vi, afterEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { execa } from 'execa';
import {
  isHostReply, isHostRequest, isHostStarted, isSpawnEvent, isSpawnRequest, isStdioRequest, reviveError, runRequest,
  serializeError, serializeResult, type HostReply, type SerializedError,
} from './process-host-protocol.js';
import { LEFTOVER_LIMIT_MS, LEFTOVER_QUIET_MS } from './process-host-leftover.js';

/** A clock the fake exec moves by hand. */
function clock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe('runRequest', () => {
  it('replies with the result fields and how long the launch held the process', async () => {
    const { now, advance } = clock();
    const exec = (file: string, args: string[], options?: object) => {
      advance(40);
      return Promise.resolve({ stdout: 'main', stderr: '', exitCode: 0, failed: false, timedOut: false, file, args, options, all: undefined, pipedFrom: [] });
    };
    const reply = await runRequest({ id: 7, file: 'git', args: ['branch', '--show-current'], options: { cwd: '/repo' } }, exec, now);
    expect(reply).toEqual({ id: 7, ok: true, launchMs: 40, result: { stdout: 'main', stderr: '', exitCode: 0, failed: false, timedOut: false } });
  });

  it("sends how much of the launch was the PATH search, counting only this launch's", async () => {
    const { now, advance } = clock();
    let parsed: number | undefined = 999; // left over from a parse before this request
    const takeFindMs = () => { const ms = parsed; parsed = undefined; return ms; };
    const exec = () => {
      advance(15);
      parsed = 15; // execa's parse, timed by timeFinds()
      advance(25);
      return Promise.resolve({ stdout: '' });
    };
    const reply = await runRequest({ id: 1, file: 'git', args: ['status'] }, exec, now, undefined, takeFindMs);
    expect(reply).toMatchObject({ ok: true, launchMs: 40, findMs: 15 });
  });

  it('sends the PATH search time when the launch then fails, and none when nothing timed it', async () => {
    let parsed: number | undefined;
    const takeFindMs = () => { const ms = parsed; parsed = undefined; return ms; };
    const failed = await runRequest({ id: 1, file: 'git', args: [] }, () => { parsed = 7; throw new Error('spawn EPERM'); }, undefined, undefined, takeFindMs);
    expect(failed).toMatchObject({ ok: false, findMs: 7 });
    const untimed = await runRequest({ id: 2, file: 'git', args: [] }, () => Promise.resolve({ stdout: '' }));
    expect(untimed).not.toHaveProperty('findMs');
  });

  it('passes no options argument when the request has none', async () => {
    const calls: unknown[][] = [];
    await runRequest({ id: 1, file: 'git', args: ['--version'] }, (...a) => { calls.push(a); return Promise.resolve({}); });
    expect(calls).toEqual([['git', ['--version']]]);
  });

  it('replies with the error fields when the command fails', async () => {
    const error = Object.assign(new Error('Command failed with exit code 128: git rev-parse nope'), {
      name: 'ExecaError', shortMessage: 'Command failed with exit code 128', stderr: 'fatal: bad revision', stdout: '', exitCode: 128, failed: true, timedOut: false,
    });
    const reply = await runRequest({ id: 2, file: 'git', args: ['rev-parse', 'nope'] }, () => Promise.reject(error));
    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.error).toMatchObject({ name: 'ExecaError', message: error.message, stderr: 'fatal: bad revision', exitCode: 128, timedOut: false });
  });

  it('replies with an error when the call throws before starting anything', async () => {
    const reply = await runRequest({ id: 3, file: 'git', args: [] }, () => { throw new TypeError('bad option'); });
    expect(reply).toMatchObject({ id: 3, ok: false, error: { name: 'TypeError', message: 'bad option' } });
  });

  it('says when the process has started, with its id', async () => {
    const pids: number[] = [];
    const running = Object.assign(Promise.resolve({ stdout: '' }), { pid: 4242 });
    await runRequest({ id: 1, file: 'git', args: ['fetch'] }, () => running, undefined, (pid) => pids.push(pid));
    expect(pids).toEqual([4242]);
  });

  it('keeps a 0 ms launch when the command then fails', async () => {
    const { now, advance } = clock();
    const exec = () => new Promise((_, reject) => setTimeout(() => { advance(25_000); reject(new Error('timed out')); }, 0));
    const reply = await runRequest({ id: 1, file: 'git', args: ['fetch'] }, exec, now);
    expect(reply).toMatchObject({ ok: false, launchMs: 0 });
  });

  it('sends a command stopped at maxBuffer as that, without the output it read', async () => {
    const node = process.execPath;
    const reply = await runRequest({ id: 5, file: node, args: ['-e', 'process.stdout.write("x".repeat(100000))'], options: { maxBuffer: 1000 } }, (f, a, o) => execa(f, a, o));
    if (reply.ok) throw new Error('expected the command to fail');
    expect(reply.error).toMatchObject({ isMaxBuffer: true, message: expect.stringMatching(/^Command's stdout was larger than 1000 characters/) });
    expect(reply.error).not.toHaveProperty('stdout');
    expect(reply.error).not.toHaveProperty('stack');
    // execa's own error held the 1,000 characters three times.
    expect(JSON.stringify(reply.error).length).toBeLessThan(1000);
    expect(reviveError(reply.error)).toMatchObject({ isMaxBuffer: true });
  });

  it('carries real execa results and failures', async () => {
    const node = process.execPath;
    const ok = await runRequest({ id: 1, file: node, args: ['-e', 'process.stdout.write("hi")'] }, (f, a, o) => execa(f, a, o));
    expect(ok).toMatchObject({ ok: true, result: { stdout: 'hi', exitCode: 0, failed: false } });

    const failed = await runRequest({ id: 2, file: node, args: ['-e', 'process.stderr.write("nope"); process.exit(3)'] }, (f, a, o) => execa(f, a, o));
    expect(failed).toMatchObject({ ok: false, error: { stderr: 'nope', exitCode: 3, failed: true } });

    const bytes = await runRequest({ id: 3, file: node, args: ['-e', 'process.stdout.write("ab")'], options: { encoding: 'buffer' } }, (f, a, o) => execa(f, a, o));
    expect(bytes.ok && Array.from(bytes.result.stdout as Uint8Array)).toEqual([97, 98]);

    const missing = await runRequest({ id: 4, file: 'grove-no-such-program', args: [] }, (f, a, o) => execa(f, a, o));
    expect(missing).toMatchObject({ ok: false, error: { failed: true } });
    // On Windows cross-spawn runs a program it can't find through cmd.exe,
    // which exits 1 ("is not recognized"); elsewhere the launch fails ENOENT.
    if (process.platform === 'win32') expect(missing).toMatchObject({ error: { exitCode: 1, stderr: expect.stringContaining('not recognized') } });
    else expect(missing).toMatchObject({ error: { code: 'ENOENT' } });
  });
});

describe('a command that leaves a program running with its output open', () => {
  const execaRun = (file: string, args: string[], options?: object) => execa(file, args, options);
  /** A command that writes, starts a program that holds its output for 20 s,
   *  prints that program's pid and exits. */
  const leaves = (then: string) => `
    const left = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
    left.unref();
    process.stderr.write('hook ran\\n');
    process.stdout.write(left.pid + '\\n', () => { ${then} });`;
  const left: number[] = [];
  afterEach(() => { vi.useRealTimers(); for (const pid of left.splice(0)) { try { process.kill(pid); } catch { /* it has gone */ } } });

  it('is answered with its exit code and output soon after it exits, and the program runs on', async () => {
    const startedAt = Date.now();
    const reply = await runRequest({ id: 1, file: process.execPath, args: ['-e', leaves('process.exit(0)')], options: { timeout: 15_000 } }, execaRun);
    if (!reply.ok) throw new Error(reply.error.message);
    left.push(Number(reply.result.stdout));
    expect(reply.result).toMatchObject({ stdout: expect.stringMatching(/^\d+$/), stderr: 'hook ran', exitCode: 0, failed: false, timedOut: false });
    expect(Date.now() - startedAt).toBeLessThan(LEFTOVER_LIMIT_MS);
    expect(() => process.kill(left[0], 0)).not.toThrow();
  }, 20_000);

  it('fails as execa fails it, or resolves as failed when it is not to reject', async () => {
    const args = ['-e', leaves('process.exit(3)')];
    const [thrown, returned] = await Promise.all([
      runRequest({ id: 1, file: process.execPath, args }, execaRun),
      runRequest({ id: 2, file: process.execPath, args, options: { reject: false } }, execaRun),
    ]);
    if (thrown.ok || !returned.ok) throw new Error('expected the first to fail only');
    left.push(Number(thrown.error.stdout), Number(returned.result.stdout));
    expect(thrown.error).toMatchObject({ exitCode: 3, failed: true, timedOut: false, stderr: 'hook ran' });
    expect(thrown.error.message).toContain('hook ran');
    expect(returned.result).toMatchObject({ exitCode: 3, failed: true, stderr: 'hook ran' });
  }, 20_000);

  it('is timed out when that is why it ended', async () => {
    const reply = await runRequest({ id: 1, file: process.execPath, args: ['-e', leaves('setInterval(() => {}, 1000)')], options: { timeout: 2_000 } }, execaRun);
    if (reply.ok) throw new Error('expected it to time out');
    left.push(Number(reply.error.stdout));
    expect(reply.error).toMatchObject({ timedOut: true, stderr: 'hook ran' });
  }, 20_000);

  it('answers a command that outlives its time limit and cannot be killed', async () => {
    vi.useFakeTimers();
    const kill = vi.fn(() => false);
    const stuck = Object.assign(new Promise(() => {}), { pid: 4242, once: vi.fn(), kill, killed: false, stdout: new PassThrough(), stderr: new PassThrough() });
    const exec = vi.fn(() => stuck as never);
    const killTree = vi.fn(() => Promise.resolve('taskkill 4242 failed'));
    const reply = runRequest({ id: 1, file: 'git', args: ['status'], options: { cwd: '/r', timeout: 300_000 } }, exec, undefined, undefined, undefined, killTree);
    stuck.stderr.write('warning: slow\n');
    await vi.advanceTimersByTimeAsync(299_999);
    expect(killTree).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 + LEFTOVER_QUIET_MS);
    expect(await reply).toMatchObject({ ok: false, error: { timedOut: true, stderr: 'warning: slow', shortMessage: 'Command timed out after 300000 milliseconds: git status' } });
    expect(killTree).toHaveBeenCalledExactlyOnceWith(4242);
    expect(kill).toHaveBeenCalled();
    // The limit is kept here: execa's would kill git alone.
    expect(exec).toHaveBeenCalledWith('git', ['status'], { cwd: '/r' });
  });

  it('says that it timed out when it is not to reject, though the kill left it an exit code', async () => {
    vi.useFakeTimers();
    let end!: (result: object) => void;
    const running = Object.assign(new Promise((resolve) => { end = resolve; }), { pid: 4242, once: vi.fn(), kill: vi.fn(() => true), killed: false, stdout: new PassThrough(), stderr: new PassThrough() });
    // taskkill ends it with 1, and execa, without the limit, sees only that.
    const killTree = vi.fn(async () => { end({ stdout: 'half', stderr: '', exitCode: 1, failed: true, timedOut: false }); return undefined; });
    const reply = runRequest({ id: 1, file: 'git', args: ['cat-file', '-e', 'x'], options: { timeout: 300_000, reject: false } }, () => running, undefined, undefined, undefined, killTree);
    running.stdout.write('half');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await reply).toEqual({
      id: 1, ok: true, launchMs: expect.any(Number),
      result: { stdout: 'half', stderr: '', failed: true, timedOut: true, command: 'git cat-file -e x' },
    });
  });

  it('gives bytes as bytes', async () => {
    const reply = await runRequest({ id: 1, file: process.execPath, args: ['-e', leaves('process.exit(0)')], options: { encoding: 'buffer', stripFinalNewline: false } }, execaRun);
    if (!reply.ok) throw new Error(reply.error.message);
    left.push(Number(Buffer.from(reply.result.stdout as Uint8Array).toString()));
    expect(Array.from(reply.result.stderr as Uint8Array)).toEqual([...Buffer.from('hook ran\n')]);
  }, 20_000);
});

describe('serializing', () => {
  it('keeps only plain result fields', () => {
    const result = serializeResult({ stdout: 'x', stderr: '', exitCode: 0, failed: false, timedOut: false, stdio: [null], pipedFrom: [], ipcOutput: [] });
    expect(result).toEqual({ stdout: 'x', stderr: '', exitCode: 0, failed: false, timedOut: false });
  });

  it("keeps a failed spawn's syscall, path and errno", () => {
    const error = Object.assign(new Error('spawn claude.exe ENOENT'), { code: 'ENOENT', syscall: 'spawn claude.exe', path: 'claude.exe', errno: -4058 });
    expect(serializeError(error)).toMatchObject({ code: 'ENOENT', syscall: 'spawn claude.exe', path: 'claude.exe', errno: -4058 });
  });

  it('turns a thrown non-error into a message', () => {
    expect(serializeError('boom')).toEqual({ name: 'Error', message: 'boom' });
  });

  it('revives an error callers can read like execa\'s', () => {
    const data: SerializedError = { name: 'ExecaError', message: 'failed', stderr: 'fatal: x', exitCode: 1, timedOut: true, code: 'ETIMEDOUT' };
    const error = reviveError(data) as Error & SerializedError;
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'ExecaError', message: 'failed', stderr: 'fatal: x', exitCode: 1, timedOut: true, code: 'ETIMEDOUT' });
  });
});

describe('message checks', () => {
  it('accepts a request and rejects anything else', () => {
    expect(isHostRequest({ id: 1, file: 'git', args: ['status'] })).toBe(true);
    expect(isHostRequest({ id: 1, file: 'git', args: ['status'], options: { cwd: '/r' } })).toBe(true);
    expect(isHostRequest({ id: 1, file: 'git', args: [1] })).toBe(false);
    expect(isHostRequest({ id: '1', file: 'git', args: [] })).toBe(false);
    expect(isHostRequest({ id: 1, file: 'git', args: [], options: null })).toBe(false);
    expect(isHostRequest(null)).toBe(false);
    // A spawn request has the same fields, and a type.
    expect(isHostRequest({ type: 'spawn', id: 1, file: 'claude.exe', args: [] })).toBe(false);
  });

  it('accepts a spawn request and rejects anything else', () => {
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude.exe', args: ['--x'] })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude.exe', args: [], cwd: '/w', env: { A: '1', B: undefined } })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'gemini', args: ['--acp'], findCommand: true })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'gemini', args: [], findCommand: 'yes' })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'npm', args: ['install'], stdout: 'ignore' })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'npm', args: ['install'], stdout: 'pipe' })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'npm', args: ['install'], stdout: 'inherit' })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude', args: ['mcp', 'list'], shell: true })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude', args: [], shell: 'cmd.exe' })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'cmd.exe', args: ['/c', 'x'], verbatimArgs: true })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'cmd.exe', args: [], verbatimArgs: 'yes' })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'cmd.exe', args: [], encoding: 'latin1' })).toBe(true);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'cmd.exe', args: [], encoding: 'hex' })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude.exe', args: [], cwd: 3 })).toBe(false);
    expect(isSpawnRequest({ type: 'spawn', id: 1, file: 'claude.exe', args: [], env: null })).toBe(false);
    expect(isSpawnRequest({ id: 1, file: 'claude.exe', args: [] })).toBe(false);
  });

  it('accepts input and stop requests, and what a process did', () => {
    expect(isStdioRequest({ type: 'stdin', id: 1, data: 'x' })).toBe(true);
    expect(isStdioRequest({ type: 'stdin-end', id: 1 })).toBe(true);
    expect(isStdioRequest({ type: 'kill', id: 1, signal: 'SIGTERM' })).toBe(true);
    expect(isStdioRequest({ type: 'spawn', id: 1 })).toBe(false);
    expect(isStdioRequest({ type: 'stdin', id: '1' })).toBe(false);

    expect(isSpawnEvent({ type: 'stdout', id: 1, data: 'x' })).toBe(true);
    expect(isSpawnEvent({ type: 'close', id: 1 })).toBe(true);
    expect(isSpawnEvent({ type: 'started', id: 1, pid: 2 })).toBe(false);
    expect(isSpawnEvent({ id: 1, ok: true, launchMs: 1 })).toBe(false);
    expect(isSpawnEvent('grove-process-host-ready')).toBe(false);
  });

  it('accepts a started notice and rejects anything else', () => {
    expect(isHostStarted({ type: 'started', id: 1, pid: 99 })).toBe(true);
    expect(isHostStarted({ type: 'started', id: 1 })).toBe(false);
    expect(isHostStarted({ id: 1, pid: 99 })).toBe(false);
  });

  it('accepts a reply and rejects anything else', () => {
    const ok: HostReply = { id: 1, ok: true, result: { stdout: '', stderr: '', failed: false, timedOut: false }, launchMs: 1 };
    const failed: HostReply = { id: 1, ok: false, error: { name: 'Error', message: 'x' }, launchMs: 1 };
    expect(isHostReply(ok)).toBe(true);
    expect(isHostReply(failed)).toBe(true);
    expect(isHostReply({ id: 1, ok: true, launchMs: 1 })).toBe(false);
    expect(isHostReply({ id: 1, ok: false, error: { name: 'Error', message: 'x' } })).toBe(false);
    expect(isHostReply('grove-process-host-ready')).toBe(false);
    expect(isHostReply({ ...ok, findMs: 12 })).toBe(true);
    expect(isHostReply({ ...ok, findMs: '12' })).toBe(false);
  });
});
