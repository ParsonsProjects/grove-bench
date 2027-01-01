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

  /** What is shown of a command that wrote this, on a PC with that console code page. */
  async function shown(codePage: string | null, ...written: ['stdout' | 'stderr', Buffer][]): Promise<string[]> {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    registry.read.mockReset();
    if (codePage === null) registry.read.mockRejectedValue(new Error('no reg.exe'));
    else registry.read.mockResolvedValue({ stdout: `\r\nHKEY_LOCAL_MACHINE\\X\r\n    OEMCP    REG_SZ    ${codePage}\r\n\r\n` });
    const { proc } = fake();
    const run = runSetupCommand('x', 'C:\\wt', never()).then(() => '', (e: unknown) => String(e));
    for (const [type, data] of written) {
      proc.receive({ type, id: 1, data: data.toString('latin1') });
      await new Promise((r) => setImmediate(r));
    }
    proc.receive({ type: 'exit', id: 1, code: 1, signal: null });
    proc.receive({ type: 'close', id: 1 });
    return (await run).split('\n').slice(1);
  }

  it("reads the lines that aren't UTF-8 in the PC's console code page", async () => {
    const said = (codePage: string | null, ...lines: Buffer[]) => shown(codePage, ['stderr', Buffer.concat(lines.flatMap((line) => [line, Buffer.from('\r\n')]))]);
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

  it('keeps what is UTF-8 in a line where a few bytes are not', async () => {
    const line = (...parts: (string | number[])[]) => Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : Buffer.from(part))));
    expect(await shown('850', ['stdout', line('compilé compilé ', [0x82])])).toEqual(['compilé compilé é']);
    expect(await shown('850', ['stdout', line([0x82], 'chec à la fin')])).toEqual(['échec à la fin']);
    // 83 5C is one character, though its second byte is a backslash in ASCII.
    expect(await shown('932', ['stdout', line('セットアップに失敗 ', [0x83, 0x5c])])).toEqual(['セットアップに失敗 ソ']);
  });

  it('reads text in the code page whole, though some of its bytes could be UTF-8', async () => {
    for (const [codePage, text, hex] of [
      ['932', 'ﾃｽﾄを実行できませんでした', 'c3bdc482f08ec08d7382c582ab82dc82b982f182c582b582bd'],
      ['932', 'ソース ファイルが見つかりません。', '835c815b835820837483408343838b82aa8ca982c282a982e882dc82b982f18142'],
      ['949', '한국어 창 설정에 실패했습니다', 'c7d1b1b9beee20c3a220bcb3c1a4bfa120bdc7c6d0c7dfbdc0b4cfb4d9'],
      ['936', '找不到文件，安装失败', 'd5d2b2bbb5bdcec4bcfea3acb0b2d7b0caa7b0dc'],
      ['950', '找不到檔案，安裝失敗', 'a7e4a4a3a8ecc0c9aed7a141a677b8cba5a2b1d1'],
      ['950', '檔案管理', 'c0c9aed7badeb27a'],
      ['850', 'Accès refusé à la clé', '4163638a73207265667573822085206c6120636c82'],
      ['850', '┌──┐ │é│ ╔══╗', 'dac4c4bf20b382b320c9cdcdbb'],
      ['866', 'Ошибка сборки проекта', '8ee8a8a1aaa020e1a1aee0aaa820afe0aea5aae2a0'],
    ]) {
      expect(await shown(codePage, ['stderr', Buffer.from(hex, 'hex')])).toEqual([text]);
    }
  });

  it('starts at a whole character when only the end of a long output is kept', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `${i} ${'日本語の長い行'.repeat(40)} 終わり`);
    // 日本 in Shift_JIS.
    const japan = Buffer.from('93fa967b'.repeat(200), 'hex');
    const old = Buffer.concat(Array.from({ length: 12 }, () => [japan, Buffer.from(' ok\n')]).flat());
    for (const more of ['', 'x', 'xx', 'xxx']) {
      const written = `${lines.join('\n')}${more}`;
      const said = await shown('850', ['stdout', Buffer.from(written)]);
      expect(said.length).toBeGreaterThan(5);
      expect(written.endsWith(said.join('\n'))).toBe(true);

      const [first, second] = await shown('932', ['stdout', Buffer.concat([old, Buffer.from(more)])]);
      expect(first.trim()).toBe('ok');
      expect(second).toBe(`${'日本'.repeat(200)} ok`);
    }
  });

  it("doesn't put one output inside a character of the other", async () => {
    const text = Buffer.from('créé à la fin\n');
    const cut = text.indexOf(0xc3) + 1;
    expect(await shown('850', ['stdout', text.subarray(0, cut)], ['stderr', Buffer.from('warn\n')], ['stdout', text.subarray(cut)])).toEqual(['crwarn', 'éé à la fin']);
    // What is held isn't lost when no more comes, nor is a character of a code page held.
    expect(await shown('850', ['stdout', Buffer.from('c3', 'hex')])).toEqual(['├']);
    expect(await shown('949', ['stdout', Buffer.from('c7d1', 'hex')], ['stderr', Buffer.from(' x')])).toEqual(['한 x']);
  });

  it('shows the last errors also when more than it shows of the other output came after them', async () => {
    const errors = Buffer.from(Array.from({ length: 7 }, (_, i) => `error ${i + 1}\n`).join(''));
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);
    const last = (count: number) => lines(count).slice(-20);
    const five = ['error 3', 'error 4', 'error 5', 'error 6', 'error 7'];
    for (const count of [30, 5000]) {
      expect(await shown('850', ['stderr', errors], ['stdout', Buffer.from(lines(count).join('\n'))])).toEqual([...five, ...last(count)]);
    }
    // Once, where they are among the last lines already.
    expect(await shown('850', ['stdout', Buffer.from(`${lines(30).join('\n')}\n`)], ['stderr', errors])).toEqual([...last(30).slice(7), 'error 1', 'error 2', ...five]);
    expect(await shown('850', ['stderr', errors], ['stdout', Buffer.from(lines(3).join('\n'))])).toEqual(['error 1', 'error 2', ...five, ...lines(3)]);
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
