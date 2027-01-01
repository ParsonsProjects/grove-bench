// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  after: null as ((args: string[]) => void) | null,
}));
vi.mock('./process-host-run.js', () => ({
  runInAgentHost: async (file: string, args: string[], { cwd, env }: { cwd: string; env: Record<string, string | undefined> }) => {
    hosted.calls.push({ args, env });
    await hosted.hold?.(args);
    return new Promise((resolve, reject) => {
      execFile(file, args, { cwd, env: { ...process.env, ...env } }, (e, stdout, stderr) => {
        if (e) reject(Object.assign(new Error(e.message), { stdout, stderr, exitCode: e.code }));
        else { hosted.after?.(args); resolve({ stdout, stderr }); }
      });
    });
  },
}));
vi.mock('./settings.js', () => ({ getSettings: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  applyBaseUpdates, baseUpdates, CHECK_EVERY_MS, isMovingFolder, resetBaseUpdatesForTests, startBaseUpdates, stopBaseUpdates, updateBase,
} from './base-updates.js';
import { baseUpdateOver, withBaseToItself } from './base-lock.js';
import { listBranches } from './git.js';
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

/** The three repositories, made once and copied for each test: starting git
 *  is slow on Windows. */
let made: string;
const tempFolder = () => fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'grove-base-'));
const remove = (folder: string) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
function gitEnv() {
  for (const [key, value] of Object.entries({
    GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  })) vi.stubEnv(key, value);
}

beforeAll(() => {
  tmp = made = tempFolder();
  gitEnv();
  fs.writeFileSync(path.join(made, 'gitconfig'), '');
  git(made, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(made, 'init', '-q', '-b', 'main', 'other');
  commit(path.join(made, 'other'), 'first.txt');
  // Relative, so the copies go to their own origin.
  git(path.join(made, 'other'), 'remote', 'add', 'origin', '../origin.git');
  git(path.join(made, 'other'), 'push', '-q', 'origin', 'main');
  git(made, 'clone', '-q', 'origin.git', 'repo');
  git(path.join(made, 'repo'), 'config', 'remote.origin.url', '../origin.git');
  vi.unstubAllEnvs();
}, 30_000);

afterAll(() => remove(made));

beforeEach(() => {
  tmp = tempFolder();
  fs.cpSync(made, tmp, { recursive: true, preserveTimestamps: true });
  gitEnv();
  [origin, other, repo] = ['origin.git', 'other', 'repo'].map((name) => path.join(tmp, name));
  hosted.calls = [];
  hosted.hold = null;
  hosted.after = null;
  use({ keepBaseCurrent: true });
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  resetBaseUpdatesForTests();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  remove(tmp);
});

describe('updateBase', { timeout: 30_000 }, () => {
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

  it('runs no hooks, not even ones the update brings', async () => {
    const ranHook = path.join(tmp, 'hook-ran');
    git(repo, 'config', 'core.hooksPath', '.husky');
    fs.mkdirSync(path.join(other, '.husky'));
    fs.writeFileSync(path.join(other, '.husky', 'post-merge'), `#!/bin/sh\ntouch '${ranHook.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
    git(other, 'add', '--chmod=+x', '.husky/post-merge');
    git(other, 'commit', '-q', '-m', 'hook');
    git(other, 'push', '-q', 'origin', 'main');
    expect(await update()).toBeNull();
    expect(fs.existsSync(path.join(repo, '.husky', 'post-merge'))).toBe(true);
    expect(fs.existsSync(ranHook)).toBe(false);
  });

  it('leaves the folder when a checked-out submodule moved, and only then', async () => {
    const sub = path.join(tmp, 'sub');
    git(tmp, 'init', '-q', '-b', 'main', sub);
    // What `git submodule add` and `update` leave, without their many processes.
    const pin = (commitId: string) => {
      git(other, 'update-index', '--add', '--cacheinfo', `160000,${commitId},libs/sub`);
      git(other, 'commit', '-q', '-m', 'sub');
      git(other, 'push', '-q', 'origin', 'main');
    };
    pin(commit(sub, 'one.txt'));
    // Not checked out here: nothing to leave behind.
    expect(await update()).toBeNull();
    git(repo, 'clone', '-q', sub, 'libs/sub');

    const before = main();
    pin(commit(sub, 'two.txt'));
    expect(await update()).toContain('submodule libs/sub');
    expect(main()).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it("drops no commits the branch got meanwhile, and moves no branch switched to", async () => {
    git(repo, 'checkout', '-q', '-b', 'mine');
    const mine = commit(repo, 'mine.txt');
    pushed();
    // Right after the fetch, as its caller goes on to compare.
    hosted.after = (args) => { if (args.includes('fetch')) git(repo, 'branch', '-f', 'main', mine); };
    expect(await update()).toContain("has commits that origin's doesn't");
    expect(main()).toBe(mine);
  });

  it('goes on when its fetch fails but another one got there', async () => {
    const sha = pushed();
    hosted.hold = async (args) => {
      if (!args.includes('fetch')) return;
      git(repo, 'fetch', '-q', 'origin');
      throw new Error("cannot lock ref 'refs/remotes/origin/main'");
    };
    expect(await update()).toBeNull();
    expect(main()).toBe(sha);
  });

  it('changes nothing once it was turned off', async () => {
    const before = main();
    pushed();
    hosted.after = (args) => { if (args.includes('fetch')) use({ keepBaseCurrent: false }); };
    expect(await update()).toBeNull();
    git(repo, 'checkout', '-q', '-b', 'mine');
    expect(await update()).toBeNull();
    expect(main()).toBe(before);
  });

  it('takes no other branch for the base', async () => {
    git(other, 'push', '-q', 'origin', 'main:release/1.0');
    git(repo, 'fetch', '-q');
    use({ keepBaseCurrent: true, defaultBaseBranch: 'release' });
    expect(await update()).toBeNull();
    expect(ran()).toEqual([]);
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
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'false', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });

    // git's own way of asking for a sign-in, with what it was given.
    const fill = () => execFileSync('git', ['credential', 'fill'], { cwd: repo, input: 'protocol=https\nhost=example.com\n\n', env: { ...process.env, ...env }, stdio: 'pipe' });
    expect(fill).toThrow('terminal prompts disabled');
    expect(fs.existsSync(asked)).toBe(false);
  });
});

describe('the rounds', { timeout: 30_000 }, () => {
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

  it("keeps what was wrong with a project when git couldn't run, and never calls it up to date", async () => {
    hosted.hold = () => Promise.reject(new Error("The agent host isn't running, so git ls-remote didn't start"));
    start();
    await roundDone();
    expect(baseUpdates()!.behind).toEqual([{ repoPath: repo, why: "it couldn't be checked this time" }]);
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
    const opened = vi.fn();
    void baseUpdateOver(repo).then(opened); // a thread in the project folder
    const listed = listBranches(repo).then(opened); // a branch picker
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).not.toHaveBeenCalled();
    hosted.hold = null;
    go();
    expect(await fetched).toBe('fetched');
    await listed;
    expect(opened).toHaveBeenCalledTimes(2);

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
