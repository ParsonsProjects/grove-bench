import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSpawnRunner, HostedProcess } from './process-host-spawn.js';

// Real git, started here rather than in the hosts.
const hosted = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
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

beforeEach(() => {
  vi.clearAllMocks();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-new-project-')));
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
    // A git that never ends by itself: it goes when it is killed.
    const proc = new HostedProcess('git');
    proc.connect((command) => {
      if (command.type !== 'kill-tree') return;
      proc.receive({ type: 'exit', id: 1, code: null, signal: 'SIGTERM' });
      proc.receive({ type: 'close', id: 1 });
    });
    hosted.spawnProcess.mockReturnValue(proc);
    const clone = cloneProject({ address: 'a/b', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled());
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

  it('says how to sign in when git would have asked', async () => {
    const proc = new HostedProcess('git');
    hosted.spawnProcess.mockReturnValue(proc);
    const clone = cloneProject({ address: 'a/private', parent, name: 'app' }, vi.fn());
    await vi.waitFor(() => expect(hosted.spawnProcess).toHaveBeenCalled());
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
    expect(git(path.join(parent, 'app'), 'branch', '--show-current')).toBe('trunk');
  });

  it('makes nothing when git has no name and email', async () => {
    fs.writeFileSync(config, '');
    await expect(createProject({ parent, name: 'app' })).rejects.toThrow(/name and email/);
    expect(fs.readdirSync(parent)).toEqual([]);
  });
});
