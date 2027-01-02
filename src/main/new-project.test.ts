import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDefaultBranch } from './git.js';
import { GIT_IDLE_MS } from './unattended-git.js';
import { createSpawnRunner, HostedProcess } from './process-host-spawn.js';

// Real git, started here rather than in the hosts.
const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
const inspect = vi.hoisted(() => ({ refusal: null as string | null }));
const remove = vi.hoisted(() => ({ failure: null as string | null }));
vi.mock('./project-path.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./project-path.js')>();
  return { ...real, inspectProjectFolder: (dir: string) => (inspect.refusal ? Promise.reject(new Error(inspect.refusal)) : real.inspectProjectFolder(dir)) };
});
vi.mock('./remove-tree.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./remove-tree.js')>();
  return { ...real, createRemoveTree: () => (dir: string) => (remove.failure ? Promise.reject(new Error(remove.failure)) : real.removeTree(dir)) };
});
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./process-host.js', async () => {
  const { execa } = await import('execa');
  return {
    spawnProcess: hosted.spawnProcess,
    runProcess: (file: string, args: string[], options: object) => execa(file, args, options),
    isSkipped: () => false,
  };
});

import { cloneProject, cloneRunning, createProject, stopClone } from './new-project.js';

// Real git: slow on Windows CI. One over the limit leaves its clone running,
// and that fails the tests after it too.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tmp: string;
let parent: string;
let config: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A repository to clone, with one commit. */
function source(files: Record<string, string> = { 'a.txt': 'hello\n' }): string {
  const dir = path.join(tmp, 'source');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  return pathToFileURL(dir).href;
}

/** A git that writes nothing and ends only when it is told to. */
function silentGit(): HostedProcess {
  const proc = new HostedProcess('git');
  proc.connect((command) => {
    if (command.type !== 'kill-tree') return;
    proc.receive({ type: 'exit', id: 1, code: null, signal: 'SIGTERM' });
    proc.receive({ type: 'close', id: 1 });
  });
  hosted.spawnProcess.mockReturnValue(proc);
  return proc;
}

/** Settings that only count for repositories in `parent`. */
function onlyInParent(settings: string) {
  fs.writeFileSync(path.join(tmp, 'work.cfg'), settings);
  fs.writeFileSync(config, `[includeIf "gitdir/i:${parent.replaceAll('\\', '/')}/"]\n\tpath = work.cfg\n`);
}

beforeEach(() => {
  vi.clearAllMocks();
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-new-project-')));
  parent = path.join(tmp, 'code');
  fs.mkdirSync(parent);
  // The user's own git settings, not this machine's.
  config = path.join(tmp, 'gitconfig');
  fs.writeFileSync(config, '[user]\n\tname = Sam\n\temail = sam@example.com\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  hosted.spawnProcess.mockImplementation((file: string, args: string[], options: object) => {
    const proc = new HostedProcess(file);
    const runner = createSpawnRunner((event) => proc.receive(event), () => Promise.resolve(undefined), spawn);
    runner.handle({ type: 'spawn', id: 1, file, args, ...options });
    proc.connect((command) => runner.handle({ ...command, id: 1 }));
    return proc;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  inspect.refusal = null;
  remove.failure = null;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('cloneProject', () => {
  it('clones into a new folder, and says how far it is', async () => {
    const onProgress = vi.fn();
    const cloned = await cloneProject({ address: source(), parent, name: 'app' }, onProgress);
    expect(cloned).toEqual({ kind: 'git', path: path.join(parent, 'app') });
    expect(fs.readFileSync(path.join(parent, 'app', 'a.txt'), 'utf8').trim()).toBe('hello');
    expect(onProgress).toHaveBeenCalledWith({ text: expect.stringMatching(/^Receiving objects: 100%/), percent: 100 });
    expect(cloneRunning()).toBe(false);
  });

  it("says git's own error, and leaves no folder behind", async () => {
    const missing = pathToFileURL(path.join(tmp, 'nowhere')).href;
    await expect(cloneProject({ address: missing, parent, name: 'app' }, vi.fn())).rejects.toThrow(/nowhere/);
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(cloneRunning()).toBe(false);
  });

  it('never touches a folder that exists', async () => {
    fs.mkdirSync(path.join(parent, 'app'));
    await expect(cloneProject({ address: source(), parent, name: 'app' }, vi.fn())).rejects.toThrow(/already exists/);
    expect(fs.readdirSync(parent)).toEqual(['app']);
    expect(hosted.spawnProcess).not.toHaveBeenCalled();
  });

  it('refuses what git should never be given, before making a folder', async () => {
    await expect(cloneProject({ address: 'ext::sh -c x', parent, name: 'app' }, vi.fn())).rejects.toThrow(/isn't an address/);
    await expect(cloneProject({ address: 'a/b', parent, name: '../app' }, vi.fn())).rejects.toThrow(/folder name/);
    await expect(cloneProject({ address: 'a/b', parent: 'code', name: 'app' }, vi.fn())).rejects.toThrow(/Pick the folder/);
    await expect(cloneProject({ address: 'a/b', parent: path.join(tmp, 'gone'), name: 'app' }, vi.fn())).rejects.toThrow(/wasn't found/);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  it('stops, one clone at a time, and deletes what it had', async () => {
    silentGit();
    const clone = cloneProject({ address: 'a/b', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    fs.writeFileSync(path.join(parent, 'app', 'half'), '');
    await expect(cloneProject({ address: 'a/c', parent, name: 'other' }, vi.fn())).rejects.toThrow(/Another project/);
    await stopClone();
    // Gone once stopClone settles: a quit waits for no more than that.
    expect(fs.readdirSync(parent)).toEqual([]);
    await expect(clone).resolves.toBeNull();
  });

  it('keeps a clone whose files git could not all write', async () => {
    const address = source({ 'a.txt': 'hello\n', '.gitattributes': 'a.txt filter=broken\n' });
    fs.appendFileSync(config, '[filter "broken"]\n\tsmudge = exit 1\n\trequired = true\n');
    const cloned = await cloneProject({ address, parent, name: 'app' }, vi.fn());
    expect(cloned).toMatchObject({ kind: 'git', path: path.join(parent, 'app'), warning: expect.stringContaining("couldn't write all of its files") });
    expect(git(path.join(parent, 'app'), 'log', '--format=%s')).toBe('first');
  });

  it('says where the folder is when it could not be deleted', async () => {
    remove.failure = 'EBUSY';
    const missing = pathToFileURL(path.join(tmp, 'nowhere')).href;
    await expect(cloneProject({ address: missing, parent, name: 'app' }, vi.fn())).rejects.toThrow(`delete it yourself: ${path.join(parent, 'app')}`);
    silentGit();
    const clone = cloneProject({ address: 'a/b', parent, name: 'other' }, vi.fn());
    const stopped = expect(clone).rejects.toThrow(`The clone was stopped. Its folder couldn't be deleted, so delete it yourself: ${path.join(parent, 'other')}`);
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalledTimes(2), { timeout: 20_000 });
    await stopClone();
    await stopped;
  });

  it('keeps the download when git will not open it, and says so', async () => {
    inspect.refusal = "Git won't open this repository. Detected dubious ownership";
    await expect(cloneProject({ address: source(), parent, name: 'app' }, vi.fn())).rejects.toThrow(/^Cloned to .*app, but it couldn't be added\. Git won't open .*\nThe folder was kept/);
    expect(fs.existsSync(path.join(parent, 'app', 'a.txt'))).toBe(true);
  });

  it("keeps the download on a drive with no owners, with git's own way to allow it", async () => {
    const address = source();
    const from = path.join(tmp, 'source', '.git').replaceAll('\\', '/');
    fs.appendFileSync(config, `[safe]\n\tdirectory = ${from}\n`);
    // git's own switch for testing its ownership check.
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
    await expect(cloneProject({ address, parent, name: 'app' }, vi.fn())).rejects.toThrow(/^Cloned to .*dubious ownership.*safe\.directory.*The folder was kept/s);
    expect(fs.existsSync(path.join(parent, 'app', 'a.txt'))).toBe(true);
  });

  it('lets git be quiet for as long as it takes, as Git LFS is', async () => {
    const proc = silentGit();
    const clone = cloneProject({ address: 'a/b', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    vi.useFakeTimers();
    try {
      proc.receive({ type: 'stderr', id: 1, data: 'Receiving objects: 100% (3/3), done.\n' });
      await vi.advanceTimersByTimeAsync(GIT_IDLE_MS * 3);
    } finally {
      vi.useRealTimers();
    }
    expect(cloneRunning()).toBe(true);
    await stopClone();
    await expect(clone).resolves.toBeNull();
  });

  describe('with a program left running by a hook, which holds its output open', () => {
    const app = () => path.join(parent, 'app');
    /** A clone git has just ended with `code`, with what it wrote. */
    async function ended(code: number) {
      const proc = silentGit();
      const onProgress = vi.fn();
      const clone = cloneProject({ address: 'a/b', parent, name: 'app' }, onProgress);
      await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
      git(app(), 'init', '-q', '-b', 'main');
      git(app(), 'commit', '-q', '--allow-empty', '-m', 'first');
      proc.receive({ type: 'exit', id: 1, code, signal: null });
      // What it wrote can come in after its exit.
      proc.receive({ type: 'stderr', id: 1, data: 'Receiving objects: 100% (3/3), done.\nerror: hook failed\n' });
      return { clone, onProgress };
    }

    it('ends soon after git does', async () => {
      const { clone, onProgress } = await ended(0);
      await expect(clone).resolves.toEqual({ kind: 'git', path: app() });
      expect(onProgress).toHaveBeenCalledWith({ text: expect.stringMatching(/^Receiving objects: 100%/), percent: 100 });
    });

    it("gives git's error when it failed", async () => {
      const startedAt = Date.now();
      const { clone } = await ended(1);
      await expect(clone).resolves.toMatchObject({ path: app(), warning: expect.stringMatching(/\nerror: hook failed$/) });
      // Nor does looking at the folder wait for that program (GIT_END_WAIT_MS).
      expect(Date.now() - startedAt).toBeLessThan(8_000);
    }, 15_000);

    it('is kept when Stop comes after git was done', async () => {
      const { clone } = await ended(0);
      await stopClone();
      await expect(clone).resolves.toEqual({ kind: 'git', path: app() });
      expect(git(app(), 'log', '--format=%s')).toBe('first');
    });
  });

  it('does not keep one whose git was killed', async () => {
    const proc = silentGit();
    const clone = cloneProject({ address: 'a/b', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    // It had its commits, and was writing its files.
    const app = path.join(parent, 'app');
    git(app, 'init', '-q');
    git(app, 'commit', '-q', '--allow-empty', '-m', 'first');
    proc.receive({ type: 'exit', id: 1, code: null, signal: 'SIGKILL' });
    proc.receive({ type: 'close', id: 1 });
    await expect(clone).rejects.toThrow(/git was stopped/);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  it('makes the first commit of an empty repository, and says so', async () => {
    const empty = path.join(tmp, 'empty.git');
    git(tmp, 'init', '-q', '--bare', empty);
    const address = pathToFileURL(empty).href;
    const cloned = await cloneProject({ address, parent, name: 'app' }, vi.fn());
    expect(cloned?.warning).toMatch(/was empty.*first commit/);
    const dir = path.join(parent, 'app');
    git(dir, 'worktree', 'add', '-q', '-b', 'thread', path.join(tmp, 'wt'), await getDefaultBranch(dir));

    fs.writeFileSync(config, '');
    const nameless = await cloneProject({ address, parent, name: 'other' }, vi.fn());
    expect(nameless?.warning).toMatch(/is empty.*name and email/);
  });

  it('says when submodules were left empty, and how to get them', async () => {
    const address = source();
    const app = path.join(tmp, 'with-lib');
    git(tmp, 'init', '-q', app);
    git(app, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', address, 'lib');
    git(app, 'commit', '-q', '-m', 'lib');
    const cloned = await cloneProject({ address: pathToFileURL(app).href, parent, name: 'app' }, vi.fn());
    expect(cloned?.warning).toContain(`run this in ${path.join(parent, 'app')}:\ngit submodule update --init --recursive`);

    // A .gitmodules that no submodule is left of.
    git(app, 'rm', '-q', '--cached', 'lib');
    git(app, 'commit', '-q', '-m', 'no lib');
    const without = await cloneProject({ address: pathToFileURL(app).href, parent, name: 'app2' }, vi.fn());
    expect(without).toEqual({ kind: 'git', path: path.join(parent, 'app2') });
  });

  it('adds one whose default branch is unknown, with no commit of its own', async () => {
    const address = source();
    git(path.join(tmp, 'source'), 'symbolic-ref', 'HEAD', 'refs/heads/gone');
    const cloned = await cloneProject({ address, parent, name: 'app' }, vi.fn());
    expect(cloned?.warning).toMatch(/didn't say which branch is the default/);
  });

  it("leaves the user's own ssh alone when it is set for that folder only", async () => {
    onlyInParent('[core]\n\tsshCommand = ssh -i work\n');
    silentGit();
    const clone = cloneProject({ address: 'git@host.example:a/b', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    expect((hosted.spawnProcess.mock.lastCall?.[2] as { env: object }).env).not.toHaveProperty('GIT_SSH_COMMAND');
    // git clones into an empty folder only.
    expect(fs.readdirSync(path.join(parent, 'app'))).toEqual([]);
    await stopClone();
    await clone;
  });

  it('says what to do when ssh could not ask for the passphrase of a key', async () => {
    const proc = new HostedProcess('git');
    hosted.spawnProcess.mockReturnValue(proc);
    const clone = cloneProject({ address: 'git@github.com:a/private.git', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    proc.receive({ type: 'stderr', id: 1, data: 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n' });
    proc.receive({ type: 'exit', id: 1, code: 128, signal: null });
    proc.receive({ type: 'close', id: 1 });
    await expect(clone).rejects.toThrow(/Permission denied[^]*has a passphrase.*ssh-agent/);
  });

  it('says how to sign in when git would have asked', async () => {
    const proc = new HostedProcess('git');
    hosted.spawnProcess.mockReturnValue(proc);
    const clone = cloneProject({ address: 'a/private', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled(), { timeout: 20_000 });
    expect(hosted.spawnProcess).toHaveBeenLastCalledWith('git', expect.anything(), expect.objectContaining({ env: expect.objectContaining({ GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }) as object }));
    proc.receive({ type: 'stderr', id: 1, data: "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n" });
    proc.receive({ type: 'exit', id: 1, code: 128, signal: null });
    proc.receive({ type: 'close', id: 1 });
    await expect(clone).rejects.toThrow(/terminal prompts disabled\nGit isn't signed in there\..*gh auth login/);
  });
});

describe('createProject', () => {
  it('makes a repository a thread can branch from', async () => {
    expect(await createProject({ parent, name: 'app' })).toEqual({ kind: 'git', path: path.join(parent, 'app') });
    const dir = path.join(parent, 'app');
    expect(git(dir, 'log', '--format=%an %s')).toBe('Sam Initial commit');
    expect(git(dir, 'branch', '--show-current')).toBe('main');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    git(dir, 'worktree', 'add', '-q', '-b', 'thread', path.join(tmp, 'wt'), 'main');
  });

  it("uses the branch name in the user's git settings, and never asks to sign", async () => {
    fs.appendFileSync(config, '[init]\n\tdefaultBranch = trunk\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = no-such-program\n');
    await createProject({ parent, name: 'app' });
    const dir = path.join(parent, 'app');
    expect(git(dir, 'branch', '--show-current')).toBe('trunk');
    // What a thread starts from, also with another branch checked out.
    git(dir, 'switch', '-q', '-c', 'feature');
    expect(await getDefaultBranch(dir)).toBe('trunk');
  });

  it("takes a name and email set for that folder only, and runs none of the user's hooks", async () => {
    const hooks = path.join(tmp, 'hooks');
    fs.mkdirSync(hooks);
    for (const hook of ['pre-commit', 'prepare-commit-msg', 'post-commit']) {
      fs.writeFileSync(path.join(hooks, hook), `#!/bin/sh\ntouch '${hooks.replaceAll('\\', '/')}/ran'\nexit 1\n`, { mode: 0o755 });
    }
    onlyInParent(`[user]\n\tname = Work\n\temail = work@example.com\n[core]\n\thooksPath = ${hooks.replaceAll('\\', '/')}\n`);
    await createProject({ parent, name: 'app' });
    expect(git(path.join(parent, 'app'), 'log', '--format=%an')).toBe('Work');
    expect(fs.existsSync(path.join(hooks, 'ran'))).toBe(false);
  });

  it('makes nothing when git has no name and email', async () => {
    fs.writeFileSync(config, '');
    await expect(createProject({ parent, name: 'app' })).rejects.toThrow(/name and email/);
    expect(fs.readdirSync(parent)).toEqual([]);
  });
});
