// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GroveBenchSettings } from '../shared/types.js';

/** The commands that go through the agent host, run here, with what git was
 *  given to run in. `hold` keeps one from starting. */
const hosted = vi.hoisted(() => ({
  calls: [] as { args: string[]; env: Record<string, string | undefined> }[],
  hold: null as ((args: string[]) => Promise<void> | undefined) | null,
}));
vi.mock('./process-host-run.js', () => ({
  runInAgentHost: async (file: string, args: string[], { cwd, env }: { cwd: string; env: Record<string, string | undefined> }) => {
    hosted.calls.push({ args, env });
    await hosted.hold?.(args);
    return new Promise((resolve, reject) => {
      execFile(file, args, { cwd, env: { ...process.env, ...env } }, (e, stdout, stderr) => {
        if (e) reject(Object.assign(new Error(e.message), { stdout, stderr, exitCode: e.code }));
        else resolve({ stdout, stderr });
      });
    });
  },
}));
vi.mock('./settings.js', () => ({ getSettings: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  applyBaseUpdates, baseUpdates, CHECK_EVERY_MS, isMovingFolder, resetBaseUpdatesForTests, startBaseUpdates, stopBaseUpdates, updateBase, withBaseToItself,
} from './base-updates.js';
import { getSettings } from './settings.js';
import { logger } from './logger.js';

let tmp: string;
/** The project folder, a clone of `origin`, and a clone someone else pushes from. */
let repo: string;
let origin: string;
let other: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
}
function commit(cwd: string, file: string, text = file): string {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', file);
  return git(cwd, 'rev-parse', 'HEAD');
}
/** A commit someone else pushed to main. */
function pushed(file = 'theirs.txt', text?: string): string {
  const sha = commit(other, file, text);
  git(other, 'push', '-q', 'origin', 'main');
  return sha;
}
const main = (cwd = repo) => git(cwd, 'rev-parse', 'refs/heads/main');
const ran = () => hosted.calls.map(({ args }) => args.find((a) => ['ls-remote', 'fetch', 'merge'].includes(a)));
const update = (inUse = false) => updateBase(repo, () => inUse);
const use = (s: Partial<GroveBenchSettings>) => vi.mocked(getSettings).mockReturnValue(s as GroveBenchSettings);

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'grove-base-'));
  for (const [key, value] of Object.entries({
    GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  })) vi.stubEnv(key, value);
  fs.writeFileSync(path.join(tmp, 'gitconfig'), '');
  [origin, other, repo] = ['origin.git', 'other', 'repo'].map((name) => path.join(tmp, name));
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'init', '-q', '-b', 'main', other);
  commit(other, 'first.txt');
  git(other, 'remote', 'add', 'origin', origin);
  git(other, 'push', '-q', 'origin', 'main');
  git(tmp, 'clone', '-q', origin, repo);
  hosted.calls = [];
  hosted.hold = null;
  use({ keepBaseCurrent: true });
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  resetBaseUpdatesForTests();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('updateBase', () => {
  it('only asks origin while nothing moved', async () => {
    expect(await update()).toBeNull();
    expect(ran()).toEqual(['ls-remote']);
  });

  it('moves a base that is not checked out, and keeps the upstream it has', async () => {
    git(repo, 'checkout', '-q', '-b', 'mine');
    git(repo, 'config', 'branch.main.remote', 'upstream');
    const sha = pushed();
    expect(await update()).toBeNull();
    expect(main()).toBe(sha);
    expect(git(repo, 'config', 'branch.main.remote')).toBe('upstream');
    expect(fs.existsSync(path.join(repo, 'theirs.txt'))).toBe(false);
  });

  it('brings the project folder up to date too, leaving untracked files and FETCH_HEAD', async () => {
    const sha = pushed();
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'mine');
    fs.writeFileSync(path.join(repo, '.git', 'FETCH_HEAD'), 'kept');
    expect(await update()).toBeNull();
    expect(main()).toBe(sha);
    expect(git(repo, 'status', '--porcelain')).toBe('?? notes.txt');
    expect(fs.readFileSync(path.join(repo, '.git', 'FETCH_HEAD'), 'utf8')).toBe('kept');
  });

  it('leaves a project folder that is in use, and says why', async () => {
    const before = main();
    pushed();
    expect(await update(true)).toContain('where a thread works');

    fs.writeFileSync(path.join(repo, 'first.txt'), 'changed');
    expect(await update()).toContain('uncommitted changes');
    expect(main()).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'first.txt'), 'utf8')).toBe('changed');
    // What is fetched is there for the next thread all the same.
    expect(git(repo, 'rev-parse', 'origin/main')).not.toBe(before);
  });

  it('leaves the folder when an untracked file is in the way', async () => {
    const before = main();
    pushed('same.txt');
    fs.writeFileSync(path.join(repo, 'same.txt'), 'mine');
    await expect(update()).rejects.toThrow('same.txt');
    expect(main()).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'same.txt'), 'utf8')).toBe('mine');
  });

  it('leaves a base checked out in another worktree', async () => {
    git(repo, 'checkout', '-q', '-b', 'mine');
    git(repo, 'worktree', 'add', '-q', path.join(tmp, 'wt'), 'main');
    const before = main();
    pushed();
    expect(await update()).toContain('another worktree');
    expect(main()).toBe(before);
  });

  it('never moves a base with commits of its own', async () => {
    const mine = commit(repo, 'mine.txt');
    expect(await update()).toBeNull(); // only ahead
    pushed();
    expect(await update()).toContain("has commits that origin's doesn't");
    expect(main()).toBe(mine);
  });

  it('goes by the base branch the user chose, and says when origin has it no more', async () => {
    git(other, 'push', '-q', 'origin', 'main:develop');
    git(repo, 'fetch', '-q');
    git(repo, 'branch', '--no-track', 'develop', 'main');
    use({ keepBaseCurrent: true, projectSettings: { [repo]: { baseBranch: 'develop' } } });
    const sha = commit(other, 'dev.txt');
    git(other, 'push', '-q', 'origin', 'main:develop');
    expect(await update()).toBeNull();
    expect(git(repo, 'rev-parse', 'develop')).toBe(sha);
    expect(main()).not.toBe(sha);

    git(other, 'push', '-q', 'origin', ':develop');
    expect(await update()).toBe('origin has no develop branch any more');
  });

  it('has nothing to do without git, without origin, or in a bare clone', async () => {
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    git(tmp, 'clone', '-q', '--bare', origin, 'bare.git');
    git(repo, 'remote', 'remove', 'origin');
    for (const folder of [plain, path.join(tmp, 'gone'), repo, path.join(tmp, 'bare.git')]) {
      expect(await updateBase(folder, () => false), folder).toBeNull();
    }
    expect(ran()).toEqual([]);
  });

  it('asks nothing: no terminal, no askpass and no sign-in window', async () => {
    const asked = path.join(tmp, 'asked');
    const askpass = path.join(tmp, 'askpass.sh');
    fs.writeFileSync(askpass, `#!/bin/sh\necho x >> '${asked.replaceAll('\\', '/')}'\necho x\n`, { mode: 0o755 });
    vi.stubEnv('SSH_ASKPASS', askpass);
    git(repo, 'config', 'core.askPass', askpass);
    await update();
    const [{ env }] = hosted.calls;
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'false', GIT_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });

    // git's own way of asking for a sign-in, with what it was given.
    const fill = () => execFileSync('git', ['credential', 'fill'], { cwd: repo, input: 'protocol=https\nhost=example.com\n\n', env: { ...process.env, ...env }, stdio: 'pipe' });
    expect(fill).toThrow('terminal prompts disabled');
    expect(fs.existsSync(asked)).toBe(false);
  });
});

describe('the rounds', () => {
  const start = (projects = [repo]) => startBaseUpdates({ projects: async () => projects, folderInUse: () => false });
  const roundDone = () => vi.waitFor(() => expect(baseUpdates()).not.toBeNull(), { timeout: 10_000 });

  it('checks every project, and one that fails keeps none of the others', async () => {
    const broken = path.join(tmp, 'broken');
    git(tmp, 'clone', '-q', origin, broken);
    git(broken, 'remote', 'set-url', 'origin', path.join(tmp, 'nowhere'));
    const sha = pushed();
    start([broken, repo]);
    await roundDone();
    expect(main()).toBe(sha);
    expect(baseUpdates()!.behind).toEqual([{ repoPath: broken, why: expect.stringContaining('nowhere') }]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('does nothing while it is off, starts when it is turned on and stops when it is turned off', async () => {
    use({ keepBaseCurrent: false });
    start();
    applyBaseUpdates();
    expect(hosted.calls).toEqual([]);

    use({ keepBaseCurrent: true });
    applyBaseUpdates();
    await roundDone();
    expect(ran()).toEqual(['ls-remote']);
    // Saving another setting starts no round.
    applyBaseUpdates();
    expect(ran()).toEqual(['ls-remote']);

    use({ keepBaseCurrent: false });
    applyBaseUpdates();
    expect(baseUpdates()).toBeNull();
  });

  it('checks again once the time is up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    start([]);
    await vi.advanceTimersByTimeAsync(0);
    const first = baseUpdates();
    expect(first).not.toBeNull();
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - 1);
    expect(baseUpdates()).toBe(first);
    await vi.advanceTimersByTimeAsync(1);
    expect(baseUpdates()).not.toBe(first);
  });

  it('goes on when it is turned off and on again during a round', async () => {
    let go!: () => void;
    hosted.hold = () => new Promise<void>((resolve) => { go = resolve; });
    start();
    await vi.waitFor(() => expect(ran()).toEqual(['ls-remote']));
    use({ keepBaseCurrent: false });
    applyBaseUpdates();
    use({ keepBaseCurrent: true });
    applyBaseUpdates();
    hosted.hold = null;
    go();
    await roundDone();
    expect(ran()).toEqual(['ls-remote']);
  });

  it("lets a new thread's fetch wait for an update, and starts none during it", async () => {
    let go!: () => void;
    hosted.hold = () => new Promise<void>((resolve) => { go = resolve; });
    start();
    await vi.waitFor(() => expect(ran()).toEqual(['ls-remote']));
    const work = vi.fn(async () => 'fetched');
    const fetched = withBaseToItself(repo, work);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(work).not.toHaveBeenCalled();
    hosted.hold = null;
    go();
    expect(await fetched).toBe('fetched');

    resetBaseUpdatesForTests();
    hosted.calls = [];
    await withBaseToItself(repo, async () => { start(); await roundDone(); });
    expect(hosted.calls).toEqual([]);
  });

  it('has quitting wait for a folder being changed, and changes none after', async () => {
    let go!: () => void;
    hosted.hold = (args) => (args.includes('merge') ? new Promise<void>((resolve) => { go = resolve; }) : undefined);
    const sha = pushed();
    start();
    await vi.waitFor(() => expect(isMovingFolder()).toBe(true), { timeout: 10_000 });
    const quit = vi.fn();
    const stopping = stopBaseUpdates().then(quit);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).not.toHaveBeenCalled();
    go();
    await stopping;
    expect(main()).toBe(sha);

    pushed('later.txt');
    await update();
    expect(main()).toBe(sha);
  });
});
