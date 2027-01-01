import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execa } from 'execa';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpawnRunner, HostedProcess } from './process-host-spawn.js';
import { killTreeWith } from './process-tree-kill.js';

const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
vi.mock('./process-host.js', () => ({ spawnProcess: hosted.spawnProcess }));
const registry = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('./process-host-run.js', () => ({ runInAgentHost: registry.read }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const own = vi.hoisted((): { projectSettings: Record<string, { setupCommand?: string }> } => ({ projectSettings: {} }));
vi.mock('./settings.js', () => ({ getSettings: () => own }));

import { CLOSE_WAIT_MS, leftRunningNote, runSetupCommand, SETUP_LIMIT_MS, setupCommand, setupCommandFailed } from './setup-command.js';

const never = () => new AbortController().signal;
const realPlatform = process.platform;

describe('runSetupCommand, for real', { timeout: 30_000 }, () => {
  const node = `"${process.execPath}"`;
  let dir: string;
  /** The process host's own way of starting it, in this process. */
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup command-'));
    hosted.spawnProcess.mockReset().mockImplementation((file: string, args: string[], { agentOutput: _, ...options }: { agentOutput?: boolean }) => {
      const proc = new HostedProcess(file);
      const runner = createSpawnRunner((event) => proc.receive(event), (pid) => killTreeWith(pid, (f, a, o) => execa(f, a, o)));
      runner.handle({ type: 'spawn', id: 1, file, args, ...options });
      proc.connect((command) => runner.handle({ ...command, id: 1 }));
      return proc;
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  it('runs the whole line in the worktree: quotes, && and what only a shell knows', async () => {
    await runSetupCommand(`${node} -e "require('fs').writeFileSync('a b.txt', 'made')" && cd . && echo done> second.txt`, dir, never());
    expect(fs.readFileSync(path.join(dir, 'a b.txt'), 'utf-8')).toBe('made');
    expect(fs.readFileSync(path.join(dir, 'second.txt'), 'utf-8').trim()).toBe('done');
  });

  it('says how it failed, with the end of what it wrote to either output', async () => {
    fs.writeFileSync(path.join(dir, 'fail.js'), `
      for (let i = 1; i <= 30; i++) console.log('line ' + i);
      process.stdout.write('10%\\r90%\\n', () => process.stderr.write('\\x1b[31mno database\\x1b[0m\\n', () => process.exit(3)));
    `);
    const error = await runSetupCommand(`${node} fail.js`, dir, never()).catch((e: unknown) => e);
    const message = setupCommandFailed(error);
    expect(message).toMatch(/^The setup command failed with exit code 3, so the worktree may not be fully set up:\n/);
    expect(message).toContain('no database');
    expect(message).not.toContain('\x1b');
    expect(message).toContain('line 30');
    expect(message).not.toMatch(/line 1\n|10%/);
    expect(setupCommandFailed(error, 'api')).toMatch(/^api's setup command failed/);
  });

  it('gives a command that asks something no answer, rather than wait for one', async () => {
    fs.writeFileSync(path.join(dir, 'ask.js'), "process.stdin.resume(); process.stdin.on('end', () => process.exit(4));");
    await expect(runSetupCommand(`${node} ask.js`, dir, never())).rejects.toThrow('exit code 4');
  });

  it('stops it, and what it started, when the thread is deleted', async () => {
    fs.writeFileSync(path.join(dir, 'tick.js'), "const fs = require('fs'); let n = 0; setInterval(() => fs.writeFileSync('tick.txt', String(++n)), 20);");
    const abort = new AbortController();
    const run = runSetupCommand(`${node} tick.js && echo over`, dir, abort.signal);
    const ticks = () => { try { return fs.readFileSync(path.join(dir, 'tick.txt'), 'utf-8'); } catch { return ''; } };
    await vi.waitFor(() => expect(ticks()).not.toBe(''), { timeout: 15_000 });
    abort.abort(new Error('deleted'));
    await expect(run).rejects.toThrow('deleted');
    const last = ticks();
    await new Promise((r) => setTimeout(r, 200));
    expect(ticks()).toBe(last);
  });
});

describe('runSetupCommand', () => {
  /** A process the test drives. */
  function fake() {
    const proc = new HostedProcess('setup');
    const sent: string[] = [];
    hosted.spawnProcess.mockReset().mockReturnValue(proc);
    proc.connect((command) => sent.push(command.type));
    return { proc, sent };
  }
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
  });

  it('gives Command Prompt the line as it is on Windows', async () => {
    const { proc } = fake();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    vi.stubEnv('COMSPEC', 'C:\\Windows\\System32\\cmd.exe');
    const run = runSetupCommand('"C:\\my tools\\x.exe" && npm ci', 'C:\\wt', never());
    proc.receive({ type: 'exit', id: 1, code: 0, signal: null });
    proc.receive({ type: 'close', id: 1 });
    await run;
    expect(hosted.spawnProcess).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', '""C:\\my tools\\x.exe" && npm ci"'], { cwd: 'C:\\wt', verbatimArgs: true, encoding: 'latin1', agentOutput: false },
    );
  });

  it("reads the lines that aren't UTF-8 in the PC's console code page", async () => {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    const said = async (codePage: string | null, ...lines: Buffer[]) => {
      registry.read.mockReset();
      if (codePage === null) registry.read.mockRejectedValue(new Error('no reg.exe'));
      else registry.read.mockResolvedValue({ stdout: `\r\nHKEY_LOCAL_MACHINE\\X\r\n    OEMCP    REG_SZ    ${codePage}\r\n\r\n` });
      const { proc } = fake();
      const run = runSetupCommand('x', 'C:\\wt', never()).then(() => '', (e: unknown) => String(e));
      proc.receive({ type: 'stderr', id: 1, data: Buffer.concat(lines.flatMap((line) => [line, Buffer.from('\r\n')])).toString('latin1') });
      await new Promise((r) => setImmediate(r));
      proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
      proc.receive({ type: 'close', id: 1 });
      return (await run).split('\n').slice(1);
    };
    const utf8 = Buffer.from('é ł 語');
    const french = Buffer.from('528273656175', 'hex');
    expect(await said('850', utf8, french)).toEqual(['é ł 語', 'Réseau']);
    expect(await said('866', utf8, Buffer.from('e1a5e2ec', 'hex'))).toEqual(['é ł 語', 'сеть']);
    expect(await said('932', Buffer.from('93fa967b', 'hex'))).toEqual(['日本']);
    for (const unknown of ['65001', null]) expect(await said(unknown, french)).toEqual(['R\uFFFDseau']);
    // Nothing to look up for what every program of today writes.
    await said('850', utf8);
    expect(registry.read).not.toHaveBeenCalled();
  });

  it('stops one that never ends, and says why', async () => {
    const { proc, sent } = fake();
    const run = expect(runSetupCommand('npm run dev', '/wt', never())).rejects.toThrow("hadn't finished after 20 minutes and was stopped, so the worktree may not be fully set up:\nlistening");
    proc.receive({ type: 'stdout', id: 1, data: 'listening\n' });
    await vi.advanceTimersByTimeAsync(SETUP_LIMIT_MS - 1);
    expect(sent).not.toContain('kill-tree');
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toContain('kill-tree');
    proc.receive({ type: 'tree-killed', id: 1, killed: true });
    proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
    proc.receive({ type: 'close', id: 1 });
    await run;
  });

  it("goes on when it has ended and a program it left running keeps its output open, and says so", async () => {
    const { proc } = fake();
    let done: { leftRunning: boolean } | undefined;
    const run = runSetupCommand('start /b server', '/wt', never()).then((how) => { done = how; });
    proc.receive({ type: 'exit', id: 1, code: 0, signal: null });
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(done).toEqual({ leftRunning: true });
    expect(leftRunningNote('api')).toMatch(/^api's setup command left a program running/);
  });

  it("doesn't say it was stopped when it couldn't be", async () => {
    const { proc } = fake();
    const run = expect(runSetupCommand('x', '/wt', never())).rejects.toThrow("hadn't finished after 20 minutes and couldn't be stopped, so it may still be running and the worktree");
    await vi.advanceTimersByTimeAsync(SETUP_LIMIT_MS);
    proc.receive({ type: 'tree-killed', id: 1, killed: false, failure: 'access denied' });
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS);
    await run;
  });

  it('stops for a thread that is closed, and runs nothing for one already closed', async () => {
    const { proc, sent } = fake();
    const closed = new AbortController();
    const run = expect(runSetupCommand('npm run dev', '/wt', never(), closed.signal)).rejects.toThrow('was stopped when the thread was closed, so the worktree may not');
    closed.abort();
    expect(sent).toContain('kill-tree');
    proc.receive({ type: 'tree-killed', id: 1, killed: true });
    proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
    proc.receive({ type: 'close', id: 1 });
    await run;
    hosted.spawnProcess.mockClear();
    await expect(runSetupCommand('x', '/wt', never(), closed.signal)).rejects.toThrow("wasn't run, as the thread was closed");
    expect(hosted.spawnProcess).not.toHaveBeenCalled();
  });

  it("says when it couldn't start", async () => {
    const { proc } = fake();
    const run = expect(runSetupCommand('x', '/wt', never())).rejects.toThrow("couldn't start: spawn EPERM");
    proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'spawn EPERM' } });
    proc.receive({ type: 'close', id: 1 });
    await run;
  });
});

it("is the project's own, without spaces around it, or nothing", () => {
  own.projectSettings = { '/a': { setupCommand: '  npm ci ' }, '/b': { setupCommand: ' ' } };
  expect(['/a', '/b', '/c'].map(setupCommand)).toEqual(['npm ci', '', '']);
});
