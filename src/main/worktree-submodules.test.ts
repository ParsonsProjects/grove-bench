import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpawnRunner, HostedProcess, type ProcessCommand } from './process-host-spawn.js';

// The submodule setup starts in the agent host (spawnProcess), never here.
const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// git's config is read through the git host; here, by running git.
vi.mock('./process-host.js', async () => {
  const { execa } = await import('execa');
  return {
    spawnProcess: hosted.spawnProcess,
    runProcess: (file: string, args: string[], options: { cwd?: string }) => execa(file, args, { cwd: options.cwd }),
    isSkipped: () => false,
  };
});

import {
  commandLine, hasSubmodules, initSubmodules, readSubmoduleConfig, submoduleArgs, submoduleEnv,
} from './worktree-submodules.js';
import { GIT_IDLE_MS, GitOutput } from './unattended-git.js';

/** A running `git submodule update`, driven by the test as the host would
 *  drive it, and what it was sent once `connect`ed. */
function fakeGit() {
  const proc = new HostedProcess('git submodule update');
  hosted.spawnProcess.mockReturnValue(proc);
  const send = (event: Parameters<HostedProcess['receive']>[0]) => proc.receive(event);
  const sent: ProcessCommand[] = [];
  return {
    proc,
    sent,
    connect: () => proc.connect((command) => sent.push(command)),
    started: () => send({ type: 'spawned', id: 1, pid: 4321, launchMs: 5 }),
    stderr: (data: string) => send({ type: 'stderr', id: 1, data }),
    exit: (code: number | null, signal: string | null = null) => {
      send({ type: 'exit', id: 1, code, signal });
      send({ type: 'close', id: 1 });
    },
  };
}

/** spawnProcess as the agent host's fallback runs it: for real, here. */
function spawnForReal() {
  hosted.spawnProcess.mockImplementation((file: string, args: string[], options: object) => {
    const proc = new HostedProcess(file);
    const runner = createSpawnRunner((event) => proc.receive(event), () => Promise.resolve(undefined), spawn);
    runner.handle({ type: 'spawn', id: 1, file, args, ...options });
    proc.connect((command) => runner.handle({ ...command, id: 1 }));
    return proc;
  });
}

let tmp: string;
beforeEach(() => {
  vi.clearAllMocks();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-submodules-'));
});
/** Remove a folder of the test's; on Windows, retried while a git that
 *  just ended still holds a file in it. */
const remove = (dir: string) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
afterEach(() => {
  vi.useRealTimers();
  remove(tmp);
});

describe('hasSubmodules', () => {
  it('is true only when the worktree has a .gitmodules file', async () => {
    expect(await hasSubmodules(tmp)).toBe(false);
    fs.mkdirSync(path.join(tmp, '.gitmodules'));
    expect(await hasSubmodules(tmp)).toBe(false);
    fs.rmdirSync(path.join(tmp, '.gitmodules'));
    fs.writeFileSync(path.join(tmp, '.gitmodules'), '[submodule "lib"]\n');
    expect(await hasSubmodules(tmp)).toBe(true);
  });
});

const ARGS = submoduleArgs('all');
const ENV = { GIT_TERMINAL_PROMPT: '0' };

describe('submoduleArgs', () => {
  it('marks every submodule active for this command only, rather than writing --init into the config', () => {
    expect(submoduleArgs('all')).toEqual(['-c', 'submodule.active=.', 'submodule', 'update', '--progress', '--recursive']);
    expect(submoduleArgs('top')).toEqual(['-c', 'submodule.active=.', 'submodule', 'update', '--progress']);
  });

  it("keeps to the project's submodule.active pathspecs", () => {
    expect(submoduleArgs('top', ['libs/a', ':(exclude)libs/b'])).toEqual(['-c', 'submodule.active=.', 'submodule', 'update', '--progress', '--', 'libs/a', ':(exclude)libs/b']);
  });

  it('writes the command as it would be typed, quoting what a shell would split', () => {
    expect(commandLine(submoduleArgs('top', ['libs/my lib', ':(exclude)x']))).toBe('git -c submodule.active=. submodule update --progress -- "libs/my lib" ":(exclude)x"');
  });
});

describe('submoduleEnv', () => {
  const none = { active: [], sshCommand: false };

  it('has no terminal prompt, and ssh asks nothing either', () => {
    expect(submoduleEnv({ PATH: '/bin' }, none)).toEqual({ PATH: '/bin', GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });
  });

  it("leaves the user's own ssh alone", () => {
    expect(submoduleEnv({ GIT_SSH_COMMAND: 'ssh -i key' }, none).GIT_SSH_COMMAND).toBe('ssh -i key');
    expect(submoduleEnv({ GIT_SSH: 'plink.exe' }, none)).not.toHaveProperty('GIT_SSH_COMMAND');
    expect(submoduleEnv({}, { active: [], sshCommand: true })).not.toHaveProperty('GIT_SSH_COMMAND');
  });
});

describe('GitOutput', () => {
  it("keeps git's errors, not its progress or the clones that worked", () => {
    const out = new GitOutput();
    out.add("Cloning into '/wt/vendor/a'...\nremote: Enumerating objects: 12, done.\nremote: Counting objects:  50% (6/12)\rremote: Counting objects: 100% (12/12), done.\n");
    out.add('remote: Total 12 (delta 0), reused 0 (delta 0), pack-reused 0\nReceiving objects:  10% (1/12)\rReceiving objects: 100% (12/12), 4.00 KiB | 4.00 MiB/s, done.\n');
    out.add("Cloning into '/wt/vendor/b'...\ngit@example.com: Permission denied (publickey).\r\nfatal: Could not read from remote repo");
    out.add("sitory.\nfatal: clone of 'git@example.com:b.git' into submodule path '/wt/vendor/b' failed");
    expect(out.text()).toBe([
      'git@example.com: Permission denied (publickey).',
      'fatal: Could not read from remote repository.',
      "fatal: clone of 'git@example.com:b.git' into submodule path '/wt/vendor/b' failed",
    ].join('\n'));
  });

  it("takes the sign-in out of a remote's address, however the output is split", () => {
    const out = new GitOutput();
    out.add("fatal: clone of 'https://me:ghp_fa");
    out.add("ke@example.com/org/lib.git' into submodule path '/wt/lib' failed\nFailed to clone 'lib'. Retry scheduled");
    expect(out.text()).toBe("fatal: clone of 'https://example.com/org/lib.git' into submodule path '/wt/lib' failed\nFailed to clone 'lib'. Retry scheduled");
  });

  it('keeps the last lines only', () => {
    const out = new GitOutput();
    for (let i = 1; i <= 100; i++) out.add(`error: ${i}\n`);
    const lines = out.text().split('\n');
    expect(lines).toHaveLength(20);
    expect(lines.at(-1)).toBe('error: 100');
  });
});

describe('initSubmodules', () => {
  it('runs git in the agent host, in the worktree, as not an agent', async () => {
    const git = fakeGit();
    const done = initSubmodules('/wt', ARGS, ENV, new AbortController().signal);
    git.started();
    git.exit(0);
    await done;
    expect(hosted.spawnProcess).toHaveBeenCalledWith('git', ARGS, { cwd: '/wt', env: ENV, stdout: 'ignore', agentOutput: false });
  });

  it("rejects with git's error output when it fails", async () => {
    const git = fakeGit();
    const done = initSubmodules('/wt', ARGS, ENV, new AbortController().signal);
    git.started();
    git.stderr("Cloning into '/wt/lib'...\nfatal: repository 'https://example.com/lib.git/' not found\n");
    // Stream data comes on the next tick, as from the host.
    await new Promise((r) => setImmediate(r));
    git.exit(128);
    await expect(done).rejects.toMatchObject({ name: 'UnattendedGitError', exitCode: 128, message: "fatal: repository 'https://example.com/lib.git/' not found" });
  });

  it('kills the whole tree on abort, and rejects at once', async () => {
    const git = fakeGit();
    git.connect();
    const abort = new AbortController();
    const done = initSubmodules('/wt', ARGS, ENV, abort.signal);
    git.started();

    abort.abort();
    expect(git.sent).toEqual([{ type: 'kill-tree' }]);
    // No answer to the kill, and no exit: it doesn't wait for one.
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('is stopped once git writes nothing for a while, counted from its start and its last output', async () => {
    vi.useFakeTimers();
    const git = fakeGit();
    git.connect();
    const done = initSubmodules('/wt', ARGS, ENV, new AbortController().signal);
    const failed = expect(done).rejects.toThrow(/wrote nothing for 5 minutes, so it was stopped\.\nfatal: early hang up/);

    // Waiting for the host doesn't count.
    await vi.advanceTimersByTimeAsync(GIT_IDLE_MS);
    git.started();
    await vi.advanceTimersByTimeAsync(GIT_IDLE_MS - 1000);
    git.stderr('fatal: early hang up\nReceiving objects:  10% (1/12)\r');
    await vi.advanceTimersByTimeAsync(GIT_IDLE_MS - 1000);
    expect(git.sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(git.sent).toEqual([{ type: 'kill-tree' }]);
    // It rejects without waiting for git to end.
    await failed;
  });
});

// Each git command can take a few hundred ms to start on Windows (CI), so
// the project is made once, and each test only adds a worktree of it.
describe('with real git', { timeout: 30_000 }, () => {
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
    stdio: 'pipe',
  }).toString();

  let root: string;
  let app: string;
  let worktrees = 0;

  /** A repo with one commit holding `file`. */
  function repo(dir: string, file: string): string {
    fs.mkdirSync(dir);
    run(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, file), `${file}\n`);
    run(dir, 'add', '.');
    run(dir, 'commit', '-qm', file);
    return dir;
  }

  // A project with a submodule at vendor/lib, by a relative URL, which has
  // one of its own at deep; cloned without --recurse-submodules, so its
  // .git/config names no submodule.
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-submodules-project-'));
    // A submodule at a local path needs the file protocol allowed (git
    // refuses it by default since 2.38.1); a real project's are URLs.
    const g = (cwd: string, ...args: string[]) => run(cwd, '-c', 'protocol.file.allow=always', ...args);
    const lib = repo(path.join(root, 'lib'), 'index.ts');
    g(lib, 'submodule', '--quiet', 'add', repo(path.join(root, 'inner'), 'deep.ts'), 'deep');
    run(lib, 'commit', '-qm', 'deep');
    run(root, 'clone', '-q', '--bare', lib, 'lib.git');
    run(root, 'clone', '-q', '--bare', repo(path.join(root, 'origin'), 'README'), 'app.git');
    run(root, 'clone', '-q', 'app.git', 'app');
    app = path.join(root, 'app');
    g(app, 'submodule', '--quiet', 'add', '../lib.git', 'vendor/lib');
    run(app, 'commit', '-qm', 'submodule');
    run(app, 'config', '--remove-section', 'submodule.vendor/lib');
  }, 60_000);
  afterAll(() => remove(root));

  /** A new worktree of the project, in the test's folder. */
  function worktree(): { wt: string; name: string } {
    const name = `wt${++worktrees}`;
    const wt = path.join(tmp, name);
    run(app, 'worktree', 'add', '-q', '-b', name, wt);
    return { wt, name };
  }

  async function setUp(wt: string, mode: 'all' | 'top') {
    spawnForReal();
    const config = await readSubmoduleConfig(wt);
    const env = { ...submoduleEnv(process.env, config), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' };
    await initSubmodules(wt, submoduleArgs(mode, config.active), env, new AbortController().signal);
  }

  const submoduleConfig = () => run(app, 'config', '--local', '--list').split('\n').filter((l) => l.startsWith('submodule.'));

  it("fills the empty folders git worktree add leaves, every level, without changing the project's config", async () => {
    const { wt, name } = worktree();
    expect(fs.readdirSync(path.join(wt, 'vendor/lib'))).toEqual([]);
    expect(submoduleConfig()).toEqual([]);

    await setUp(wt, 'all');

    expect(fs.readdirSync(path.join(wt, 'vendor/lib'))).toContain('index.ts');
    expect(fs.readdirSync(path.join(wt, 'vendor/lib/deep'))).toContain('deep.ts');
    expect(submoduleConfig()).toEqual([]);
    // Its clone is the worktree's own.
    expect(fs.existsSync(path.join(app, '.git/worktrees', name, 'modules/vendor/lib'))).toBe(true);
  });

  it('checks out the top level only, when asked', async () => {
    const { wt } = worktree();
    await setUp(wt, 'top');
    expect(fs.readdirSync(path.join(wt, 'vendor/lib'))).toContain('index.ts');
    expect(fs.readdirSync(path.join(wt, 'vendor/lib/deep'))).toEqual([]);
  });

  it("leaves out what the project's submodule.active leaves out", async () => {
    const { wt } = worktree();
    run(app, 'config', 'submodule.active', ':(exclude)vendor/lib');
    run(app, 'config', 'core.sshCommand', 'ssh -i key');
    try {
      expect(await readSubmoduleConfig(wt)).toEqual({ active: [':(exclude)vendor/lib'], sshCommand: true });
      await setUp(wt, 'all');
      expect(fs.readdirSync(path.join(wt, 'vendor/lib'))).toEqual([]);
    } finally {
      run(app, 'config', '--unset', 'submodule.active');
      run(app, 'config', '--unset', 'core.sshCommand');
    }
  });
});
