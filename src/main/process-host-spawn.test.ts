import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

// cross-spawn's parse, as it would wrap an npm shim on Windows, recorded.
const parseCalls: Array<{ command: string; args: readonly string[] }> = [];
vi.mock('cross-spawn', () => ({
  default: {
    _parse: (command: string, args: readonly string[], options: Record<string, unknown>) => {
      parseCalls.push({ command, args });
      return {
        command: 'cmd.exe',
        args: ['/d', '/s', '/c', `"${[command, ...args].join(' ')}"`],
        options: { ...options, windowsVerbatimArguments: true },
      };
    },
  },
}));

import fs from 'node:fs';
import type { SpawnOptions } from 'node:child_process';
import crossSpawnModule from 'cross-spawn';
import { NO_CWD_LOOKUP, notFoundError } from './process-host-launch.js';
import { createSpawnRunner, HostedProcess, TREE_KILL_ANSWER_MS, type KillTree, type ProcessCommand } from './process-host-spawn.js';
import type { SpawnEvent } from './process-host-protocol.js';
import { killTreeWith } from './process-tree-kill.js';
import { isRunning, TREE_SCRIPT } from './__mocks__/process-trees.js';
import { execa } from 'execa';

/** A runner's tree kill that does nothing, for tests that don't ask for one. */
const noKill: KillTree = () => Promise.resolve(undefined);

/** Let stream events (they come on the next tick) run. */
const settle = () => new Promise((r) => setImmediate(r));

const realPlatform = process.platform;
function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

/** Real processes a test started, to stop if a failed test left them running. */
const startedPids: number[] = [];

afterEach(() => {
  vi.useRealTimers();
  setPlatform(realPlatform);
  vi.restoreAllMocks();
  parseCalls.length = 0;
  for (const pid of startedPids.splice(0)) if (isRunning(pid)) process.kill(pid);
});

describe('HostedProcess', () => {
  it('holds input and stop requests until it is connected, then sends them in order', async () => {
    const proc = new HostedProcess('claude.exe');
    proc.stdin.write('one\n');
    proc.kill('SIGTERM');
    await settle();

    const sent: ProcessCommand[] = [];
    proc.connect((c) => sent.push(c));
    proc.stdin.write('two\n');
    await settle();

    expect(sent).toEqual([
      { type: 'stdin', data: 'one\n' },
      { type: 'kill', signal: 'SIGTERM' },
      { type: 'stdin', data: 'two\n' },
    ]);
  });

  it('looks like a running ChildProcess until it exits', () => {
    const proc = new HostedProcess('claude.exe');
    proc.connect(() => {});
    expect(proc.exitCode).toBeNull();
    expect(proc.signalCode).toBeNull();
    expect(proc.killed).toBe(false);

    proc.receive({ type: 'exit', id: 1, code: 3, signal: null });
    expect(proc.exitCode).toBe(3);
    // Nothing left to stop.
    expect(proc.kill('SIGTERM')).toBe(false);
    expect(proc.killed).toBe(false);
  });

  it('ignores output after its stream ended, and a second exit or close', async () => {
    const proc = new HostedProcess('claude.exe');
    const seen: string[] = [];
    proc.stdout.on('data', (d: Buffer) => seen.push(d.toString()));
    proc.on('exit', () => seen.push('exit'));
    proc.on('close', () => seen.push('close'));

    proc.receive({ type: 'stdout', id: 1, data: 'a' });
    proc.receive({ type: 'stdout-end', id: 1 });
    proc.receive({ type: 'stdout', id: 1, data: 'late' });
    proc.receive({ type: 'exit', id: 1, code: 0, signal: null });
    proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
    proc.receive({ type: 'close', id: 1 });
    proc.lost();
    await settle();

    expect(seen).toEqual(['exit', 'close', 'a']);
    expect(proc.exitCode).toBe(0);
  });

  it('passes a failed start on as an error, with the fields the SDK reads', () => {
    const proc = new HostedProcess('claude.exe');
    const errors: Error[] = [];
    proc.on('error', (e: Error) => errors.push(e));
    proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'spawn claude.exe ENOENT', code: 'ENOENT', syscall: 'spawn claude.exe', path: 'claude.exe' } });
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]).toMatchObject({ code: 'ENOENT', syscall: 'spawn claude.exe' });
  });

  it("doesn't throw for an error nobody listens for", () => {
    const proc = new HostedProcess('claude.exe');
    expect(() => proc.receive({ type: 'error', id: 1, error: { name: 'Error', message: 'boom' } })).not.toThrow();
  });

  it('fails its input stream when writing to the process failed', async () => {
    const proc = new HostedProcess('claude.exe');
    const errors: unknown[] = [];
    proc.stdin.on('error', (e) => errors.push(e));
    proc.receive({ type: 'stdin-error', id: 1, error: { name: 'Error', message: 'write EPIPE', code: 'EPIPE' } });
    await settle();
    expect(errors).toHaveLength(1);
    expect(proc.stdin.destroyed).toBe(true);
  });

  it('when lost, exits as stopped and ends its output', async () => {
    const proc = new HostedProcess('claude.exe');
    const seen: string[] = [];
    proc.stdout.on('end', () => seen.push('end'));
    proc.stdout.resume();
    proc.on('exit', (code, signal) => seen.push(`exit ${code} ${signal}`));
    proc.lost();
    await settle();
    expect(seen).toEqual(['exit null SIGKILL', 'end']);
    expect(proc.signalCode).toBe('SIGKILL');
  });

  describe('killTree()', () => {
    it('asks where it runs once connected, and resolves true once that has killed the tree', async () => {
      const proc = new HostedProcess('claude.exe');
      const killed = proc.killTree();
      // So a launch still waiting for its host doesn't start it.
      expect(proc.stopRequested).toBe(true);
      // Unlike kill(): the agent SDK stops a process itself unless it was
      // killed, which this one may not have been yet.
      expect(proc.killed).toBe(false);
      const sent: ProcessCommand[] = [];
      proc.connect((c) => sent.push(c));
      expect(sent).toEqual([{ type: 'kill-tree' }]);

      proc.receive({ type: 'tree-killed', id: 1, killed: true });
      await expect(killed).resolves.toBe(true);
    });

    it('resolves false when there was nothing to kill', async () => {
      const proc = new HostedProcess('claude.exe');
      proc.connect(() => {});
      const killed = proc.killTree();
      proc.receive({ type: 'tree-killed', id: 1, killed: false });
      await expect(killed).resolves.toBe(false);
    });

    it('rejects with what went wrong when the kill failed', async () => {
      const proc = new HostedProcess('claude.exe');
      proc.connect(() => {});
      const killed = proc.killTree();
      proc.receive({ type: 'tree-killed', id: 1, killed: false, failure: 'taskkill 4242 failed: ERROR: Access is denied.' });
      await expect(killed).rejects.toThrow('taskkill 4242 failed: ERROR: Access is denied.');
    });

    it('asked again, gives the same answer, asking once', async () => {
      const proc = new HostedProcess('claude.exe');
      const sent: ProcessCommand[] = [];
      proc.connect((c) => sent.push(c));
      const first = proc.killTree();
      const second = proc.killTree();
      expect(second).toBe(first);
      expect(sent).toEqual([{ type: 'kill-tree' }]);
      proc.receive({ type: 'tree-killed', id: 1, killed: true });
      await expect(second).resolves.toBe(true);
    });

    it('resolves false at once for a process that has exited or closed, asking nothing', async () => {
      const exited = new HostedProcess('claude.exe');
      const sent: ProcessCommand[] = [];
      exited.connect((c) => sent.push(c));
      exited.receive({ type: 'exit', id: 1, code: 0, signal: null });
      const closed = new HostedProcess('claude.exe');
      closed.lost();

      await expect(exited.killTree()).resolves.toBe(false);
      await expect(closed.killTree()).resolves.toBe(false);
      expect(sent).toEqual([]);
      expect(exited.stopRequested).toBe(false);
    });

    it('resolves false when it closes without an answer: it never started, or exited before the request reached it', async () => {
      const neverStarted = new HostedProcess('claude.exe');
      const killed = neverStarted.killTree();
      // What process-host.ts does with a process killed before its launch.
      neverStarted.lost();
      await expect(killed).resolves.toBe(false);
    });

    it('rejects when its host goes before answering, once the process had started', async () => {
      const proc = new HostedProcess('claude.exe');
      proc.connect(() => {});
      proc.receive({ type: 'spawned', id: 1, pid: 4242, launchMs: 5 });
      const killed = proc.killTree();
      proc.lost(true);
      await expect(killed).rejects.toThrow("The process host stopped before claude.exe's process tree was killed");
    });

    it('rejects too when its host goes before it has reported the pid: the process may have started there', async () => {
      const proc = new HostedProcess('claude.exe');
      proc.connect(() => {});
      const killed = proc.killTree();
      proc.lost(true);
      await expect(killed).rejects.toThrow("The process host stopped before claude.exe's process tree was killed");
    });

    describe(`with no answer within ${TREE_KILL_ANSWER_MS / 1000} s`, () => {
      /** A process its host has reported started, killed with `killTreeHere`. */
      function running(killTreeHere?: KillTree) {
        vi.useFakeTimers();
        const proc = new HostedProcess('claude.exe', killTreeHere);
        proc.connect(() => {});
        proc.receive({ type: 'spawned', id: 1, pid: 4242, launchMs: 5 });
        let outcome: string | boolean = 'waiting';
        proc.killTree().then((killed) => { outcome = killed; }, (e: Error) => { outcome = e.message; });
        return { proc, outcome: () => outcome };
      }

      it('kills the tree from here, by the pid its host reported', async () => {
        const killTreeHere = vi.fn<KillTree>(() => Promise.resolve(undefined));
        const { outcome } = running(killTreeHere);
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS - 1);
        expect(killTreeHere).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(killTreeHere).toHaveBeenCalledWith(4242);
        expect(outcome()).toBe(true);
      });

      it('rejects with why, when that kill fails too', async () => {
        const { outcome } = running(() => Promise.resolve('taskkill 4242 failed: ERROR: Access is denied.'));
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS);
        expect(outcome()).toBe('taskkill 4242 failed: ERROR: Access is denied.');
      });

      it('takes the answer that comes first', async () => {
        const killTreeHere = vi.fn<KillTree>(() => Promise.resolve(undefined));
        const { proc, outcome } = running(killTreeHere);
        proc.receive({ type: 'tree-killed', id: 1, killed: true });
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS);
        expect(killTreeHere).not.toHaveBeenCalled();
        expect(outcome()).toBe(true);
      });

      it("doesn't kill from here by the pid of a process that has said it exited", async () => {
        const killTreeHere = vi.fn<KillTree>(() => Promise.resolve(undefined));
        const { proc, outcome } = running(killTreeHere);
        proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS);
        expect(killTreeHere).not.toHaveBeenCalled();
        expect(outcome()).toBe(`No answer within ${TREE_KILL_ANSWER_MS / 1000} s to killing claude.exe's process tree`);
      });

      it('rejects when its host has the process but no pid has come, so it can only wait', async () => {
        vi.useFakeTimers();
        const killTreeHere = vi.fn<KillTree>(() => Promise.resolve(undefined));
        const proc = new HostedProcess('claude.exe', killTreeHere);
        proc.connect(() => {});
        let outcome = 'waiting';
        proc.killTree().then(() => { outcome = 'resolved'; }, (e: Error) => { outcome = e.message; });
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS);
        expect(killTreeHere).not.toHaveBeenCalled();
        expect(outcome).toBe(`No answer within ${TREE_KILL_ANSWER_MS / 1000} s to killing claude.exe's process tree`);
      });

      it('resolves false for a process still waiting for its host: it never starts', async () => {
        vi.useFakeTimers();
        const proc = new HostedProcess('claude.exe', () => Promise.resolve(undefined));
        let outcome: string | boolean = 'waiting';
        proc.killTree().then((killed) => { outcome = killed; }, (e: Error) => { outcome = e.message; });
        await vi.advanceTimersByTimeAsync(TREE_KILL_ANSWER_MS);
        expect(outcome).toBe(false);
        expect(proc.stopRequested).toBe(true);
      });
    });
  });
});

describe('createSpawnRunner', () => {
  /** Run a request through a runner with real processes; resolve on close. */
  function run(script: string, onSpawned?: (runner: ReturnType<typeof createSpawnRunner>) => void, killTree: KillTree = noKill) {
    const events: SpawnEvent[] = [];
    return new Promise<SpawnEvent[]>((resolve) => {
      const runner = createSpawnRunner((event) => {
        events.push(event);
        if (event.type === 'spawned') onSpawned?.(runner);
        if (event.type === 'close') resolve(events);
      }, killTree);
      runner.handle({ type: 'spawn', id: 5, file: process.execPath, args: ['-e', script], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    });
  }
  const text = (events: SpawnEvent[], stream: 'stdout' | 'stderr') =>
    events.filter((e): e is Extract<SpawnEvent, { type: 'stdout' | 'stderr' }> => e.type === stream).map((e) => e.data).join('');

  it('starts a process, feeds it input and reports its output and exit', async () => {
    const events = await run(
      "process.stdin.on('data', (d) => process.stdout.write(String(d).toUpperCase())); process.stderr.write('note');",
      (runner) => {
        runner.handle({ type: 'stdin', id: 5, data: 'hello\n' });
        runner.handle({ type: 'stdin-end', id: 5 });
      },
    );
    expect(events[0]).toMatchObject({ type: 'spawned', id: 5, pid: expect.any(Number), launchMs: expect.any(Number) });
    expect(text(events, 'stdout')).toBe('HELLO\n');
    expect(text(events, 'stderr')).toBe('note');
    expect(events).toContainEqual({ type: 'exit', id: 5, code: 0, signal: null });
    expect(events.at(-1)).toEqual({ type: 'close', id: 5 });
  });

  it('keeps a character whole when the process writes it in two parts', async () => {
    const events = await run('process.stdout.write(Buffer.from([0xe2, 0x82])); setTimeout(() => process.stdout.write(Buffer.from([0xac])), 50);');
    expect(text(events, 'stdout')).toBe('€');
  });

  it('stops a process on request', async () => {
    const events = await run('setInterval(() => {}, 1000);', (runner) => runner.handle({ type: 'kill', id: 5, signal: 'SIGTERM' }));
    expect(events.find((e) => e.type === 'exit')).toMatchObject({ type: 'exit', id: 5 });
  });

  it('reports a file that is not there as a failed start, then closes', async () => {
    const events: SpawnEvent[] = [];
    await new Promise<void>((resolve) => {
      const runner = createSpawnRunner((event) => {
        events.push(event);
        if (event.type === 'close') resolve();
      }, noKill);
      runner.handle({ type: 'spawn', id: 9, file: '/no/such/claude', args: [] });
    });
    expect(events.find((e) => e.type === 'spawned')).toBeUndefined();
    expect(events.find((e) => e.type === 'error')).toMatchObject({ error: { code: 'ENOENT', syscall: 'spawn /no/such/claude' } });
  });

  it('finds a command as a shell would when asked, with the parse execa runs, and only then', () => {
    const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = [];
    const fakeSpawn = ((file: string, args: readonly string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner(() => {}, noKill, fakeSpawn);
    runner.handle({ type: 'spawn', id: 1, file: 'gemini', args: ['--acp'], cwd: '/w', findCommand: true });
    runner.handle({ type: 'spawn', id: 2, file: '/abs/claude', args: ['--x'], cwd: '/w' });
    expect(parseCalls).toEqual([{ command: 'gemini', args: ['--acp'] }]);
    expect(calls[0]).toMatchObject({ file: 'cmd.exe', args: ['/d', '/s', '/c', '"gemini --acp"'], options: { windowsVerbatimArguments: true, cwd: '/w' } });
    expect(calls[1]).toMatchObject({ file: '/abs/claude', args: ['--x'], options: { cwd: '/w', stdio: 'pipe', windowsHide: true } });
  });

  it('says how much of a launch was finding the command, and none when it had its full path', () => {
    let t = 0;
    const events: SpawnEvent[] = [];
    const child = () => Object.assign(new EventEmitter(), { pid: 77, stdin: new PassThrough(), stdout: null, stderr: null, kill: () => true });
    // Spawning takes 300 ms on this clock; the parse, when there is one, 40.
    const fakeSpawn = (() => { t += 300; return child(); }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const parse = vi.spyOn(crossSpawnModule, '_parse');
    parse.mockImplementation((command, args, options) => { t += 40; return { command, args: [...args], options }; });
    try {
      const runner = createSpawnRunner((event) => events.push(event), noKill, fakeSpawn, () => t);
      runner.handle({ type: 'spawn', id: 1, file: 'gh', args: ['pr'], findCommand: true });
      runner.handle({ type: 'spawn', id: 2, file: '/abs/claude', args: [] });
    } finally {
      parse.mockRestore();
    }
    expect(events.filter((e) => e.type === 'spawned')).toEqual([
      { type: 'spawned', id: 1, pid: 77, launchMs: 340, findMs: 40 },
      { type: 'spawned', id: 2, pid: 77, launchMs: 300, findMs: 0 },
    ]);
  });

  it('reports a start Node throws (EINVAL) on the next tick, as Node reports the others', async () => {
    const events: SpawnEvent[] = [];
    const einval = Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL', errno: -4071, syscall: 'spawn' });
    const throwing = (() => { throw einval; }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner((event) => events.push(event), noKill, throwing);
    runner.handle({ type: 'spawn', id: 3, file: 'C:\\tools\\agent.bat', args: [] });
    // Nothing yet: run in the main process, it would reach the
    // HostedProcess before spawnProcess had returned it.
    expect(events).toEqual([]);
    await settle();
    expect(events).toEqual([
      { type: 'error', id: 3, error: expect.objectContaining({ code: 'EINVAL', syscall: 'spawn', message: 'spawn EINVAL' }) },
      { type: 'close', id: 3 },
    ]);
  });

  it('runs a command line in a shell as execa does: joined with spaces, as given', () => {
    const calls: Array<{ file: string; args: readonly string[]; options: Record<string, unknown> }> = [];
    const fakeSpawn = ((file: string, args: readonly string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner(() => {}, noKill, fakeSpawn);
    setPlatform('linux');
    runner.handle({ type: 'spawn', id: 1, file: 'claude', args: ['mcp', 'remove', '"my server"'], cwd: '/w', shell: true, findCommand: true });
    expect(parseCalls).toEqual([]);
    expect(calls).toEqual([{ file: 'claude mcp remove "my server"', args: [], options: { cwd: '/w', env: undefined, stdio: 'pipe', windowsHide: true, shell: true } }]);
  });

  it('on Windows, gives the shell the full path of a command on PATH, and has it leave its folder out of its own search', () => {
    setPlatform('win32');
    const claude = 'C:\\Users\\me\\npm bin\\claude.cmd';
    vi.spyOn(fs, 'statSync').mockImplementation(((file: string) => {
      if (file.toLowerCase() === claude.toLowerCase()) return { isFile: () => true };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }) as unknown as typeof fs.statSync);
    const calls: Array<{ file: string; options: SpawnOptions }> = [];
    const events: SpawnEvent[] = [];
    const fakeSpawn = ((file: string, _args: readonly string[], options: SpawnOptions) => {
      calls.push({ file, options });
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner((event) => events.push(event), noKill, fakeSpawn);
    const env = { Path: 'C:\\Users\\me\\npm bin', PATHEXT: '.exe;.cmd' };
    runner.handle({ type: 'spawn', id: 1, file: 'claude', args: ['mcp', 'list'], cwd: 'C:\\wt', env, shell: true });
    // One already given by its path is left as it is.
    runner.handle({ type: 'spawn', id: 2, file: '"C:\\bin\\claude.exe"', args: ['auth', 'status'], env, shell: true });
    // Left to cmd.exe, this would run a `missing.cmd` in the worktree.
    runner.handle({ type: 'spawn', id: 3, file: 'missing', args: [], cwd: 'C:\\wt', env, shell: true });
    expect(calls.map((c) => c.file)).toEqual([`"${claude}" mcp list`, '"C:\\bin\\claude.exe" auth status']);
    expect(calls[0].options).toMatchObject({ cwd: 'C:\\wt', shell: true, env: { ...env, [NO_CWD_LOOKUP]: '1' } });
    expect(calls[1].options.env).toEqual({ ...env, [NO_CWD_LOOKUP]: '1' });
  });

  it('on Windows, looks for any command given by name as cross-spawn does, asked to or not', () => {
    setPlatform('win32');
    const calls: string[] = [];
    const fakeSpawn = ((file: string) => {
      calls.push(file);
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner(() => {}, noKill, fakeSpawn);
    runner.handle({ type: 'spawn', id: 1, file: 'git', args: ['submodule', 'update'], cwd: 'C:\\wt' });
    runner.handle({ type: 'spawn', id: 2, file: 'C:\\app\\claude.exe', args: [], cwd: 'C:\\wt' });
    expect(parseCalls).toEqual([{ command: 'git', args: ['submodule', 'update'] }]);
    expect(calls).toEqual(['cmd.exe', 'C:\\app\\claude.exe']);
  });

  it('passes arguments on as they are when asked', () => {
    const calls: SpawnOptions[] = [];
    const fakeSpawn = ((_file: string, _args: readonly string[], options: SpawnOptions) => {
      calls.push(options);
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner(() => {}, noKill, fakeSpawn);
    runner.handle({ type: 'spawn', id: 1, file: '/bin/x', args: ['"a b"'], verbatimArgs: true });
    runner.handle({ type: 'spawn', id: 2, file: '/bin/x', args: ['a b'] });
    expect(calls.map((o) => o.windowsVerbatimArguments)).toEqual([true, undefined]);
  });

  it("sends each byte of a process's output as it is when asked", async () => {
    const proc = new HostedProcess(process.execPath);
    const runner = createSpawnRunner((event) => proc.receive(event), noKill);
    let output = '';
    proc.stdout.on('data', (chunk: string) => { output += chunk; });
    const closed = new Promise((resolve) => proc.once('close', resolve));
    runner.handle({
      type: 'spawn', id: 1, file: process.execPath, args: ['-e', "process.stdout.write(Buffer.from('5282c3a9ff', 'hex'))"], encoding: 'latin1',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    await closed;
    expect(Buffer.from(output, 'latin1').toString('hex')).toBe('5282c3a9ff');
  });

  it('runs a real command line in a shell', async () => {
    const events: SpawnEvent[] = [];
    await new Promise<void>((resolve) => {
      const runner = createSpawnRunner((event) => {
        events.push(event);
        if (event.type === 'close') resolve();
      }, noKill);
      runner.handle({
        type: 'spawn', id: 3, file: `"${process.execPath}"`, args: ['-p', '"1 + 1"'], shell: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
    });
    expect(text(events, 'stdout').trim()).toBe('2');
    expect(events).toContainEqual({ type: 'exit', id: 3, code: 0, signal: null });
  });

  it("throws a process's output away where it runs when asked, and keeps its stderr", async () => {
    const events: SpawnEvent[] = [];
    await new Promise<void>((resolve) => {
      const runner = createSpawnRunner((event) => {
        events.push(event);
        if (event.type === 'close') resolve();
      }, noKill);
      runner.handle({
        type: 'spawn', id: 6, file: process.execPath, stdout: 'ignore',
        args: ['-e', "process.stdout.write('added 1 package'); process.stderr.write('npm warn')"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
    });
    expect(events.filter((e) => e.type === 'stdout')).toEqual([]);
    expect(events).toContainEqual({ type: 'stdout-end', id: 6 });
    expect(text(events, 'stderr')).toBe('npm warn');
    expect(events).toContainEqual({ type: 'exit', id: 6, code: 0, signal: null });
  });

  it('pipes stdout unless told to ignore it', () => {
    const calls: Array<{ options: Record<string, unknown> }> = [];
    const fakeSpawn = ((_file: string, _args: readonly string[], options: Record<string, unknown>) => {
      calls.push({ options });
      throw new Error('not starting it');
    }) as unknown as Parameters<typeof createSpawnRunner>[2];
    const runner = createSpawnRunner(() => {}, noKill, fakeSpawn);
    runner.handle({ type: 'spawn', id: 1, file: 'npm', args: [], stdout: 'ignore', findCommand: true });
    runner.handle({ type: 'spawn', id: 2, file: 'claude', args: [] });
    expect(calls[0].options).toMatchObject({ stdio: ['pipe', 'ignore', 'pipe'], windowsVerbatimArguments: true });
    expect(calls[1].options).toMatchObject({ stdio: 'pipe' });
  });

  it("reports a command that isn't on PATH as ENOENT, on the next tick, with nothing started", async () => {
    const parse = vi.spyOn(crossSpawnModule, '_parse').mockImplementation((command) => { throw notFoundError(command); });
    const events: SpawnEvent[] = [];
    const spawn = vi.fn();
    try {
      const runner = createSpawnRunner((event) => events.push(event), noKill, spawn);
      runner.handle({ type: 'spawn', id: 4, file: 'npm', args: ['install'], findCommand: true });
      expect(events).toEqual([]);
      await settle();
    } finally {
      parse.mockRestore();
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(events).toEqual([
      { type: 'error', id: 4, error: expect.objectContaining({ code: 'ENOENT', syscall: 'spawn npm', path: 'npm', message: 'spawn npm ENOENT' }) },
      { type: 'close', id: 4 },
    ]);
  });

  it('ignores input for a process it does not have', () => {
    const runner = createSpawnRunner(() => {}, noKill);
    expect(() => runner.handle({ type: 'stdin', id: 404, data: 'x' })).not.toThrow();
    expect(() => runner.handle({ type: 'kill', id: 404, signal: 'SIGTERM' })).not.toThrow();
    expect(() => runner.handle({ type: 'kill-tree', id: 404 })).not.toThrow();
  });

  describe('kill-tree', () => {
    /** A stand-in process the runner starts, and the events it posts. */
    function standIn(killTree: KillTree) {
      const events: SpawnEvent[] = [];
      const child = Object.assign(new EventEmitter(), {
        pid: 77, exitCode: null as number | null, signalCode: null as string | null,
        stdin: new PassThrough(), stdout: null, stderr: null, kill: vi.fn((_signal?: string) => true),
      });
      const runner = createSpawnRunner((event) => events.push(event), killTree, (() => child) as unknown as Parameters<typeof createSpawnRunner>[2]);
      runner.handle({ type: 'spawn', id: 4, file: 'claude', args: [] });
      const exit = (code: number) => {
        child.exitCode = code;
        child.emit('exit', code, null);
        child.emit('close', code, null);
      };
      const posted = () => events.filter((e) => e.type !== 'spawned' && e.type !== 'stdout-end' && e.type !== 'stderr-end');
      return { runner, child, exit, posted };
    }

    it('kills the tree of a running process by its pid, and closes it only after saying so', async () => {
      let finish = (_failure?: string) => {};
      const killTree = vi.fn<KillTree>(() => new Promise((resolve) => { finish = resolve; }));
      const { runner, exit, posted } = standIn(killTree);

      runner.handle({ type: 'kill-tree', id: 4 });
      await settle();
      expect(killTree).toHaveBeenCalledWith(77);
      // taskkill ends the process before it has finished with the tree.
      exit(1);
      expect(posted()).toEqual([{ type: 'exit', id: 4, code: 1, signal: null }]);

      finish();
      await settle();
      expect(posted()).toEqual([
        { type: 'exit', id: 4, code: 1, signal: null },
        { type: 'tree-killed', id: 4, killed: true },
        { type: 'close', id: 4 },
      ]);
    });

    it('closes as usual when the process outlives the kill', async () => {
      const { runner, exit, posted } = standIn(() => Promise.resolve(undefined));
      runner.handle({ type: 'kill-tree', id: 4 });
      await settle();
      exit(0);
      expect(posted()).toEqual([
        { type: 'tree-killed', id: 4, killed: true },
        { type: 'exit', id: 4, code: 0, signal: null },
        { type: 'close', id: 4 },
      ]);
    });

    it('kills nothing for a process that has exited: its pid may be another process\'s', () => {
      const killTree = vi.fn<KillTree>(() => Promise.resolve(undefined));
      const { runner, child, posted } = standIn(killTree);
      child.exitCode = 0;
      runner.handle({ type: 'kill-tree', id: 4 });
      expect(killTree).not.toHaveBeenCalled();
      expect(posted()).toEqual([{ type: 'tree-killed', id: 4, killed: false }]);
    });

    it('says why a kill failed, whether it resolved with the reason or threw, and stops the process alone', async () => {
      const said = standIn(() => Promise.resolve('taskkill 77 failed: ERROR: Access is denied.'));
      said.runner.handle({ type: 'kill-tree', id: 4 });
      const threw = standIn(() => Promise.reject(new Error('spawn taskkill.exe ENOENT')));
      threw.runner.handle({ type: 'kill-tree', id: 4 });
      await settle();
      expect(said.posted()).toEqual([{ type: 'tree-killed', id: 4, killed: false, failure: 'taskkill 77 failed: ERROR: Access is denied. (stopped 77 alone instead)' }]);
      expect(threw.posted()).toEqual([{ type: 'tree-killed', id: 4, killed: false, failure: 'spawn taskkill.exe ENOENT (stopped 77 alone instead)' }]);
      expect(said.child.kill).toHaveBeenCalledWith('SIGKILL');
      expect(threw.child.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it("doesn't stop a process alone that exited while its tree kill failed", async () => {
      let finish = (_failure?: string) => {};
      const { runner, child, exit, posted } = standIn(() => new Promise((resolve) => { finish = resolve; }));
      runner.handle({ type: 'kill-tree', id: 4 });
      await settle();
      exit(1);
      finish('taskkill 77 failed: ERROR: Access is denied.');
      await settle();
      expect(child.kill).not.toHaveBeenCalled();
      expect(posted()).toContainEqual({ type: 'tree-killed', id: 4, killed: false, failure: 'taskkill 77 failed: ERROR: Access is denied.' });
    });

    it('answers and closes even when the tree kill throws rather than rejecting', async () => {
      const { runner, exit, posted } = standIn(() => { throw new Error('no taskkill'); });
      runner.handle({ type: 'kill-tree', id: 4 });
      exit(1);
      await settle();
      expect(posted()).toEqual([
        { type: 'exit', id: 4, code: 1, signal: null },
        { type: 'tree-killed', id: 4, killed: false, failure: 'no taskkill' },
        { type: 'close', id: 4 },
      ]);
    });

    it('kills once when asked again while it is killing', async () => {
      const killTree = vi.fn<KillTree>(() => Promise.resolve(undefined));
      const { runner, posted } = standIn(killTree);
      runner.handle({ type: 'kill-tree', id: 4 });
      runner.handle({ type: 'kill-tree', id: 4 });
      await settle();
      expect(killTree).toHaveBeenCalledOnce();
      expect(posted()).toEqual([{ type: 'tree-killed', id: 4, killed: true }]);
    });

    it('kills a real process and the process it started', async () => {
      let grandchild = 0;
      let printed = '';
      const events = await new Promise<SpawnEvent[]>((resolve) => {
        const seen: SpawnEvent[] = [];
        const runner = createSpawnRunner((event) => {
          seen.push(event);
          if (event.type === 'spawned') startedPids.push(event.pid);
          // Its child's pid, once the whole line has come.
          if (event.type === 'stdout' && !grandchild) printed += event.data;
          if (!grandchild && printed.includes('\n')) {
            grandchild = Number(printed.trim());
            startedPids.push(grandchild);
            runner.handle({ type: 'kill-tree', id: 8 });
          }
          if (event.type === 'close') resolve(seen);
        }, (pid) => killTreeWith(pid, (file, args, options) => execa(file, args, options)));
        runner.handle({ type: 'spawn', id: 8, file: process.execPath, args: ['-e', TREE_SCRIPT], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      });
      expect(grandchild).toBeGreaterThan(0);
      expect(events).toContainEqual({ type: 'tree-killed', id: 8, killed: true });
      expect(events.at(-1)).toEqual({ type: 'close', id: 8 });
      await expect.poll(() => isRunning(grandchild), { timeout: 5_000 }).toBe(false);
    }, 20_000);
  });
});
