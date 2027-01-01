/**
 * submoduleCommits against real git: what a worktree's submodules, and other
 * repositories inside it, have that would go with it. worktree-submodules.test.ts covers the setup.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { submoduleCommits } from './worktree-submodules.js';

// Real git is slow to start on Windows, and each test runs dozens of commands.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let tmp: string;
let lib: string;
let wt: string;

// Submodules from a local folder, which git refuses to clone unless told.
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const init = (dir: string) => {
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'first');
};
const commit = (cwd: string, message: string) => {
  git(cwd, 'commit', '-q', '--allow-empty', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
};
const update = (...args: string[]) => git(wt, '-c', 'submodule.active=.', 'submodule', '-q', 'update', ...args);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-sub-')));
  lib = path.join(tmp, 'lib');
  wt = path.join(tmp, 'wt');
  const repo = path.join(tmp, 'repo');
  init(lib);
  init(repo);
  git(repo, 'submodule', '-q', 'add', lib, 'vendor/lib');
  git(repo, 'commit', '-qm', 'submodule');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
});

afterEach(() => {
  // Retried: on Windows a git process that just exited can still hold the folder.
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('submoduleCommits', () => {
  it('counts commits made in a submodule until they are pushed, though the worktree is clean', async () => {
    expect(await submoduleCommits(wt)).toBe(0); // not checked out
    update();
    expect(await submoduleCommits(wt)).toBe(0);

    const sub = path.join(wt, 'vendor', 'lib');
    commit(sub, 'mine 1');
    commit(sub, 'mine 2');
    git(wt, 'commit', '-qam', 'bump');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(await submoduleCommits(wt)).toBe(2);

    git(sub, 'push', '-q', 'origin', 'HEAD:refs/heads/mine');
    expect(await submoduleCommits(wt)).toBe(0);
  });

  it('counts those on a branch that isn\'t checked out, and with its folder gone', async () => {
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    git(sub, 'checkout', '-q', '-b', 'mine');
    commit(sub, 'mine');
    git(sub, 'checkout', '-q', 'main');
    expect(await submoduleCommits(wt)).toBe(1);
    fs.rmSync(path.join(wt, 'vendor'), { recursive: true });
    expect(await submoduleCommits(wt)).toBe(1);
  });

  it('counts those in a submodule of a submodule', async () => {
    const inner = path.join(tmp, 'inner');
    init(inner);
    git(lib, 'submodule', '-q', 'add', inner, 'deep');
    git(lib, 'commit', '-qm', 'nested');
    update('--remote');
    update('--recursive', '--remote');
    git(path.join(wt, 'vendor', 'lib'), '-c', 'submodule.active=.', 'submodule', '-q', 'update');
    expect(await submoduleCommits(wt)).toBe(0);
    commit(path.join(wt, 'vendor', 'lib', 'deep'), 'mine');
    expect(await submoduleCommits(wt)).toBe(1);
  });

  it("doesn't count a commit that came from the remote though none of its branches has it", async () => {
    // As when the remote's branch was rewritten after the project recorded it.
    const recorded = commit(lib, 'recorded');
    git(lib, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    git(lib, 'update-ref', 'refs/hidden/keep', recorded);
    git(lib, 'reset', '-q', '--hard', 'HEAD~1');
    git(wt, 'update-index', '--cacheinfo', `160000,${recorded},vendor/lib`);
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    expect(git(sub, 'rev-parse', 'HEAD')).toBe(recorded);
    expect(git(sub, 'branch', '-r', '--contains', recorded)).toBe('');
    expect(await submoduleCommits(wt)).toBe(0);

    commit(sub, 'mine');
    expect(await submoduleCommits(wt)).toBe(1);
    // Back to a commit made here: still counted.
    git(sub, 'checkout', '-q', '-b', 'mine');
    git(sub, 'checkout', '-q', recorded);
    git(sub, 'checkout', '-q', 'mine');
    expect(await submoduleCommits(wt)).toBe(1);
  });

  it('still counts commits tagged there, as the tag goes with the clone', async () => {
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    commit(sub, 'mine');
    git(sub, 'tag', 'v2');
    expect(await submoduleCommits(wt)).toBe(1);
  });

  it("doesn't count a release only the remote's tag has, checked out or not", async () => {
    const release = commit(lib, 'release');
    git(lib, 'tag', 'v1');
    git(lib, 'reset', '-q', '--hard', 'HEAD~1');
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    expect(git(sub, 'tag')).toBe('v1');
    expect(await submoduleCommits(wt)).toBe(0);

    git(sub, 'checkout', '-q', 'v1');
    expect(git(sub, 'rev-parse', 'HEAD')).toBe(release);
    expect(await submoduleCommits(wt)).toBe(0);
  });

  it('counts stashes, and commits left behind when something else was checked out', async () => {
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    fs.writeFileSync(path.join(sub, 'new.txt'), 'x');
    git(sub, 'stash', '-q', '-u');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(await submoduleCommits(wt)).toBe(1);
    git(sub, 'stash', 'drop', '-q');
    expect(await submoduleCommits(wt)).toBe(0);

    // Made on no branch, tidied up, then left behind by an update.
    commit(sub, 'mine 1');
    commit(sub, 'mine 2');
    git(sub, 'commit', '-q', '--amend', '--allow-empty', '-m', 'mine 2, better');
    const mine = git(sub, 'rev-parse', 'HEAD');
    update('--force');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(await submoduleCommits(wt)).toBe(2);
    git(sub, 'push', '-q', 'origin', `${mine}:refs/heads/mine`);
    expect(await submoduleCommits(wt)).toBe(0);
  });

  it("doesn't count a commit git checked out later and left, though no branch of the remote has it", async () => {
    update();
    const sub = path.join(wt, 'vendor', 'lib');
    const release = commit(lib, 'release');
    git(lib, 'tag', 'v1');
    git(lib, 'reset', '-q', '--hard', 'HEAD~1');
    git(sub, 'checkout', '-q', '-b', 'mine');
    commit(sub, 'mine');
    git(sub, 'push', '-q', 'origin', 'mine');
    git(sub, 'fetch', '-q', '--tags');
    git(sub, 'checkout', '-q', release);
    git(sub, 'checkout', '-q', 'mine');
    expect(await submoduleCommits(wt)).toBe(0);
  });

  it('counts those of a repository cloned into the worktree, committed or in an ignored folder', async () => {
    const clone = (name: string) => {
      const at = path.join(wt, name);
      git(wt, 'clone', '-q', lib, at);
      return at;
    };
    const tool = clone('tool');
    git(wt, 'add', 'tool');
    git(wt, 'commit', '-qm', 'tool');
    expect(await submoduleCommits(wt)).toBe(0);
    commit(tool, 'mine');
    git(wt, 'commit', '-qam', 'bump');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(await submoduleCommits(wt)).toBe(1);

    fs.writeFileSync(path.join(wt, '.gitignore'), 'scratch/\n');
    commit(clone('scratch'), 'mine');
    expect(await submoduleCommits(wt)).toBe(2);
    // One that can't be read isn't none.
    fs.writeFileSync(path.join(tool, '.git', 'config'), 'broken [');
    await expect(submoduleCommits(wt)).rejects.toThrow();
  });

  it('is 0 for a project with no submodules, and throws when git fails', async () => {
    expect(await submoduleCommits(lib)).toBe(0);
    update();
    const clone = path.join(tmp, 'repo', '.git', 'worktrees', 'wt', 'modules', 'vendor', 'lib');
    fs.writeFileSync(path.join(clone, 'config'), 'broken [');
    await expect(submoduleCommits(wt)).rejects.toThrow();
  });
});
