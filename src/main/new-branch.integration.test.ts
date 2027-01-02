/** What a new thread's branch is made from and checked against, with real
 *  git and an origin on disk. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { app } from 'electron';

vi.mock('./adapters/index.js', () => ({
  adapterRegistry: { get: vi.fn(), getDefault: vi.fn(() => ({ generateSettings: undefined })) },
}));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { checkLinkedBranch, checkNewBranch, findBranch } from './new-branch.js';
import { worktreeManager } from './worktree-manager.js';
import { currentBranch } from './git.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tmp: string;
let repo: string;
let other: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const identify = (cwd: string) => {
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', 'false']]) git(cwd, 'config', key, value);
};
/** A commit someone else pushes to `branch` on origin. */
function pushed(branch: string, file: string): string {
  git(other, 'fetch', '-q');
  const known = git(other, 'branch', '-r', '--list', `origin/${branch}`) !== '';
  git(other, 'checkout', '-q', '-B', branch, known ? `origin/${branch}` : 'origin/main');
  fs.writeFileSync(path.join(other, file), file);
  git(other, 'add', '.');
  git(other, 'commit', '-qm', file);
  git(other, 'push', '-q', 'origin', branch);
  return git(other, 'rev-parse', 'HEAD');
}
const head = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-start-')));
  vi.mocked(app.getPath).mockImplementation((name: string) => path.join(tmp, name));
  const origin = path.join(tmp, 'origin.git');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  other = path.join(tmp, 'other');
  git(tmp, 'clone', '-q', origin, other);
  identify(other);
  git(other, 'checkout', '-q', '-B', 'main');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(other, 'push', '-q', 'origin', 'main');
  repo = path.join(tmp, 'repo');
  git(tmp, 'clone', '-q', origin, repo);
  identify(repo);
});

afterEach(() => {
  vi.mocked(app.getPath).mockImplementation((name: string) => `/mock/${name}`);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('starting a new branch', () => {
  it("starts from origin's latest and leaves the project folder as it was", async () => {
    const before = head(repo);
    const latest = pushed('main', 'a.txt');
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'feat', baseBranch: 'main', id: 'aaaaaaa1' });
    expect(head(made.path)).toBe(latest);
    expect(made.notice).toBeUndefined();
    expect(head(repo)).toBe(before);
    expect(fs.existsSync(path.join(repo, 'a.txt'))).toBe(false);
  });

  it('gives two threads started together the same latest commit', async () => {
    const latest = pushed('main', 'a.txt');
    const made = await Promise.all(['aaaaaaa1', 'aaaaaaa2', 'aaaaaaa3'].map((id) =>
      worktreeManager.create({ repoPath: repo, branchName: `feat-${id}`, baseBranch: 'main', id })));
    expect(made.map((m) => head(m.path))).toEqual([latest, latest, latest]);
    expect(made.map((m) => m.notice)).toEqual([undefined, undefined, undefined]);
  });

  it("goes by origin's last fetched commit when it can't fetch, and says so", async () => {
    const latest = pushed('main', 'a.txt');
    git(repo, 'fetch', '-q');
    git(repo, 'remote', 'set-url', 'origin', path.join(tmp, 'gone.git'));
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'feat', baseBranch: 'main', id: 'aaaaaaa1' });
    expect(head(made.path)).toBe(latest);
    expect(made.notice).toMatch(/^Couldn't fetch main from origin/);
  });
});

describe('opening a branch that exists', () => {
  it('brings your copy up to date with origin first', async () => {
    pushed('pr', 'a.txt');
    git(repo, 'fetch', '-q');
    git(repo, 'branch', '-q', 'pr', 'origin/pr');
    const latest = pushed('pr', 'b.txt');
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'pr', useExisting: true, id: 'aaaaaaa1' });
    expect(head(made.path)).toBe(latest);
    expect(made.notice).toBeUndefined();
  });

  it('leaves it following the branch it did', async () => {
    pushed('pr', 'a.txt');
    git(repo, 'fetch', '-q');
    git(repo, 'branch', '-q', 'pr', 'origin/pr');
    git(repo, 'config', 'branch.pr.merge', 'refs/heads/main');
    const latest = pushed('pr', 'b.txt');
    await worktreeManager.create({ repoPath: repo, branchName: 'pr', useExisting: true, id: 'aaaaaaa1' });
    expect(git(repo, 'rev-parse', 'pr')).toBe(latest);
    expect(git(repo, 'config', 'branch.pr.merge')).toBe('refs/heads/main');
  });

  it('keeps your copy when both have moved on, and says so', async () => {
    pushed('pr', 'a.txt');
    git(repo, 'fetch', '-q');
    git(repo, 'checkout', '-q', '-b', 'pr', 'origin/pr');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'mine');
    const mine = head(repo);
    git(repo, 'checkout', '-q', 'main');
    pushed('pr', 'b.txt');
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'pr', useExisting: true, id: 'aaaaaaa1' });
    expect(head(made.path)).toBe(mine);
    expect(made.notice).toMatch(/have different commits/);
  });

  it('says nothing of a branch deleted on origin', async () => {
    pushed('pr', 'a.txt');
    git(repo, 'fetch', '-q');
    git(other, 'push', '-q', 'origin', '--delete', 'pr');
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'pr', useExisting: true, id: 'aaaaaaa1' });
    expect(made.notice).toBeUndefined();
  });
});

describe('findBranch', () => {
  it('finds one pushed since the last fetch, whose commits a worktree then has', async () => {
    const latest = pushed('feature/x', 'a.txt');
    expect(await findBranch(repo, 'feature/x')).toEqual({ exists: true });
    const made = await worktreeManager.create({ repoPath: repo, branchName: 'feature/x', useExisting: true, id: 'aaaaaaa1' });
    expect(head(made.path)).toBe(latest);
  });

  it("doesn't go on with one origin has deleted, but does with yours", async () => {
    pushed('old', 'a.txt');
    git(repo, 'fetch', '-q');
    git(other, 'push', '-q', 'origin', '--delete', 'old');
    expect(await findBranch(repo, 'old')).toEqual({ exists: false });
    git(repo, 'branch', '-q', 'old', 'origin/old');
    const yours = git(repo, 'rev-parse', 'old');
    expect(await findBranch(repo, 'old')).toEqual({ exists: true });
    expect(git(repo, 'rev-parse', 'old')).toBe(yours);
  });

  it("goes by what was last fetched when origin doesn't answer, and says so of one it may have", async () => {
    pushed('known', 'a.txt');
    git(repo, 'fetch', '-q');
    git(repo, 'remote', 'set-url', 'origin', path.join(tmp, 'gone.git'));
    expect(await findBranch(repo, 'known')).toEqual({ exists: true });
    expect(await findBranch(repo, 'feat')).toEqual({ exists: false, notice: expect.stringMatching(/^Couldn't ask origin whether it has a branch feat, so this starts a new one\. Git said: /) });
    // Nobody else can have made this thread's placeholder.
    expect(await findBranch(repo, 'grove/a1b2c3d4')).toEqual({ exists: false });
  });

  it('asks nothing of a project with no origin', async () => {
    git(repo, 'remote', 'rename', 'origin', 'upstream');
    expect(await findBranch(repo, 'feat')).toEqual({ exists: false });
  });

  it("says when origin's couldn't be fetched", async () => {
    pushed('feat', 'a.txt');
    // As a clone of one branch: others are fetched, but not kept.
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    expect(await findBranch(repo, 'feat')).toEqual({ exists: false, notice: expect.stringContaining("origin has a branch feat, but it couldn't be fetched") });
  });
});

describe('checkNewBranch', () => {
  it('takes a free name from a branch, tag, commit, or a branch pushed since the last fetch', async () => {
    git(repo, 'tag', 'v1');
    for (const base of ['main', 'v1', head(repo), '', undefined]) await expect(checkNewBranch(repo, 'feat', base)).resolves.toBeUndefined();
    pushed('next', 'a.txt');
    await expect(checkNewBranch(repo, 'feat', 'next')).resolves.toBeUndefined();
  });

  it("refuses a base that isn't there", async () => {
    await expect(checkNewBranch(repo, 'feat', 'mian')).rejects.toThrow('There is no branch, tag or commit "mian"');
    await expect(checkNewBranch(repo, 'feat', '--all')).rejects.toThrow('There is no branch');
  });

  it('refuses a name git has no room for beside another', async () => {
    git(repo, 'branch', 'feat/login');
    git(repo, 'branch', 'fix');
    await expect(checkNewBranch(repo, 'feat', 'main')).rejects.toThrow('"feat" beside "feat/login"');
    await expect(checkNewBranch(repo, 'fix/a/b', 'main')).rejects.toThrow('"fix/a/b" beside "fix"');
    await expect(checkNewBranch(repo, 'feat/other', 'main')).resolves.toBeUndefined();
  });

  it('refuses a name origin has, but not one it has deleted', async () => {
    pushed('taken', 'a.txt');
    git(repo, 'fetch', '-q');
    await expect(checkNewBranch(repo, 'taken', 'main')).rejects.toThrow('origin already has a branch "taken"');
    git(other, 'push', '-q', 'origin', '--delete', 'taken');
    await expect(checkNewBranch(repo, 'taken', 'main')).resolves.toBeUndefined();
  });

  it('says a project has no commits, whose folder still has a branch to work on', async () => {
    const empty = path.join(tmp, 'empty');
    git(tmp, 'init', '-q', '-b', 'trunk', empty);
    await expect(checkNewBranch(empty, 'feat', 'trunk')).rejects.toThrow('has no commits yet');
    expect(await currentBranch(empty)).toBe('trunk');
  });
});

describe('checkLinkedBranch', () => {
  const check = (branch: string, more: { exists?: boolean; base?: string } = {}) => checkLinkedBranch(repo, 'api', branch, { exists: false, base: 'main', ...more });

  it('takes a free name, and a branch the project or its origin has', async () => {
    await expect(check('feat')).resolves.toBeUndefined();
    await expect(check('feat', { base: undefined })).resolves.toBeUndefined();
    await expect(check('main', { exists: true })).resolves.toBeUndefined();
    // Origin's can be checked out beside a tag of its name.
    git(repo, 'tag', 'v1');
    await expect(check('v1', { exists: true })).resolves.toBeUndefined();
  });

  it("says in which project git can't have the name", async () => {
    git(repo, 'branch', '-q', 'feat');
    git(repo, 'tag', 'v1');
    await expect(check('feat/login')).rejects.toThrow('Git can\'t have a branch "feat/login" beside "feat", which api has.');
    await expect(check('feat/login', { exists: true })).rejects.toThrow('beside "feat", which api has.');
    await expect(check('v1')).rejects.toThrow('api has a tag "v1"');
  });

  it('says when there is nothing to start from', async () => {
    await expect(check('feat', { base: 'nope' })).rejects.toThrow('There is no branch, tag or commit "nope" in api to start from.');
    const empty = path.join(tmp, 'empty');
    git(tmp, 'init', '-q', '-b', 'main', empty);
    await expect(checkLinkedBranch(empty, 'api', 'feat', { exists: false, base: 'main' })).rejects.toThrow('api has no commits yet');
  });
});
