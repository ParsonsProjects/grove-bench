/**
 * WorktreeManager.remove against real git and a real folder: the folder is
 * moved aside, git forgets the worktree and frees its branch, and the files
 * are deleted in the background. worktree-manager.test.ts covers the same
 * paths with git and fs scripted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { app } from 'electron';

vi.mock('./adapters/index.js', () => ({
  adapterRegistry: { get: vi.fn(), getDefault: vi.fn(() => ({ generateSettings: undefined })) },
}));
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { WorktreeManager } from './worktree-manager.js';

// Real git is slow to start on Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const ID = 'a1b2c3d4';
let tmp: string;
let repo: string;
let root: string;
let wtPath: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const manifestPath = () => path.join(root, 'manifest.json');
const readManifest = () => JSON.parse(fs.readFileSync(manifestPath(), 'utf8')) as Record<string, Record<string, unknown>>;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-wt-')));
  repo = path.join(tmp, 'repo');
  const userData = path.join(tmp, 'userData');
  root = path.join(userData, 'worktrees');
  vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : path.join(tmp, name)));

  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');

  // A thread's worktree where Grove makes them, with work on its branch
  // that main doesn't have and an install's worth of files.
  const hash = crypto.createHash('sha256').update(repo).digest('hex').slice(0, 8);
  wtPath = path.join(root, hash, ID);
  git(repo, 'worktree', 'add', '-q', '-b', 'feat-a', wtPath);
  git(wtPath, 'commit', '-q', '--allow-empty', '-m', 'work not on main');
  fs.mkdirSync(path.join(wtPath, 'node_modules', 'pkg', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(wtPath, 'node_modules', 'pkg', 'lib', 'index.js'), 'x');
  fs.writeFileSync(manifestPath(), JSON.stringify({
    [ID]: { repoPath: repo, branch: 'feat-a', createdAt: 1, createdBranches: ['feat-a'] },
  }));
});

afterEach(() => {
  vi.mocked(app.getPath).mockImplementation((name: string) => `/mock/${name}`);
  // Retried: on Windows a git process that just exited can still hold the folder.
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// Git records a worktree under its real path, and Grove by the way it got
// there: a moved AppData, say, with a junction where it was.
describe('an app data folder reached through a junction, with real git', () => {
  let link: string;
  const trash = () => path.join(root, '.trash');

  beforeEach(() => {
    link = path.join(tmp, 'link');
    fs.symlinkSync(path.join(tmp, 'userData'), link, 'junction');
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? link : path.join(tmp, name)));
    fs.writeFileSync(path.join(wtPath, 'work.txt'), 'uncommitted');
  });

  it('keeps a live worktree in the sweep, and lists its thread', async () => {
    const manager = new WorktreeManager();

    expect(await manager.sweepStaleWorktrees()).toBe(0);

    expect(fs.readFileSync(path.join(wtPath, 'work.txt'), 'utf8')).toBe('uncommitted');
    expect(readManifest()).toHaveProperty(ID);
    expect(fs.existsSync(trash())).toBe(false);
    expect((await manager.list(repo)).map((w) => [w.id, w.branch])).toEqual([[ID, 'feat-a']]);
  });

  it('keeps one it made itself', async () => {
    const info = await new WorktreeManager().create({ repoPath: repo, branchName: 'feat-b', id: 'b1b2c3d4' });
    fs.writeFileSync(path.join(info.path, 'work.txt'), 'uncommitted');

    const restarted = new WorktreeManager();
    expect(await restarted.sweepStaleWorktrees()).toBe(0);

    expect(fs.existsSync(path.join(info.path, 'work.txt'))).toBe(true);
    expect((await restarted.list(repo)).map((w) => w.id).sort()).toEqual([ID, 'b1b2c3d4'].sort());
  });

  it('keeps one whose real folder has moved since, with a junction left there too', async () => {
    fs.renameSync(path.join(tmp, 'userData'), path.join(tmp, 'moved'));
    fs.symlinkSync(path.join(tmp, 'moved'), path.join(tmp, 'userData'), 'junction');

    expect(await new WorktreeManager().sweepStaleWorktrees()).toBe(0);

    expect(fs.readFileSync(path.join(wtPath, 'work.txt'), 'utf8')).toBe('uncommitted');
  });

  it("still puts a folder git doesn't list in the trash", async () => {
    fs.rmSync(path.join(repo, '.git', 'worktrees', ID), { recursive: true });

    expect(await new WorktreeManager().sweepStaleWorktrees()).toBe(1);

    expect(fs.existsSync(wtPath)).toBe(false);
    const [name] = fs.readdirSync(trash());
    expect(fs.readFileSync(path.join(trash(), name, 'work.txt'), 'utf8')).toBe('uncommitted');
    expect(readManifest()).not.toHaveProperty(ID);
  });

  // The sweep's scan of the data folder would take its folders for leftovers.
  it('refuses a worktree folder inside the real data folder', async () => {
    const manager = new WorktreeManager(() => path.join(root, 'mine'));

    await expect(manager.create({ repoPath: repo, branchName: 'feat-b', id: 'b1b2c3d4' }))
      .rejects.toThrow("it is inside the app's data folder");
  });
});

describe('WorktreeManager.remove, with real git', () => {
  it('moves the folder aside, frees the branch, then deletes the files and the entry', async () => {
    const manager = new WorktreeManager();

    await manager.remove(ID, true);

    // Gone from where it was, and from git's list, at once.
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(ID);
    // The branch Grove made went, unmerged work and all (as asked).
    expect(git(repo, 'branch', '--list', 'feat-a')).toBe('');
    expect(readManifest()[ID]).toMatchObject({ pendingRemoval: true, removingPath: expect.stringContaining(`${ID}~`) });

    await manager.backgroundRemovalsDone();

    expect(readManifest()).toEqual({});
    // Nothing left behind: not the moved folder, .removing, or the project's folder.
    expect(fs.readdirSync(root).sort()).toEqual(['manifest.json']);
  });

  it('keeps the branch when not asked to delete it, with its commits', async () => {
    const manager = new WorktreeManager();

    await manager.remove(ID, false);
    await manager.backgroundRemovalsDone();

    expect(git(repo, 'branch', '--list', 'feat-a')).toContain('feat-a');
    expect(git(repo, 'log', '-1', '--format=%s', 'feat-a')).toBe('work not on main');
    // git no longer counts it checked out anywhere, so it can be checked out again.
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(ID);
    expect(readManifest()).toEqual({});
  });

  it('the sweep finishes a delete a quit cut short', async () => {
    const manager = new WorktreeManager();
    await manager.remove(ID, false);
    await manager.backgroundRemovalsDone();

    // As if the app had quit after the move, before the files were deleted:
    // the folder is back in .removing, and the entry still names it.
    const moved = path.join(root, '.removing', `${ID}~${Date.now().toString(36)}`);
    fs.mkdirSync(path.join(moved, 'node_modules'), { recursive: true });
    fs.writeFileSync(manifestPath(), JSON.stringify({
      [ID]: { repoPath: repo, branch: 'feat-a', createdAt: 1, pendingRemoval: true, removingPath: moved },
    }));

    const next = new WorktreeManager();
    expect(await next.processPendingRemovals()).toBe(1);
    expect(fs.existsSync(moved)).toBe(false);
    expect(readManifest()).toEqual({});
  });
});

describe('a base branch that shares its name with a tag, with real git', () => {
  beforeEach(() => {
    git(repo, 'tag', 'dev');
    git(repo, 'checkout', '-q', '-b', 'dev');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'on dev');
  });

  it("starts from the branch, not the tag's older commit", async () => {
    const info = await new WorktreeManager().create({ repoPath: repo, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'log', '-1', '--format=%s')).toBe('on dev');
    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
  });

  it("pulls the remote's branch first", async () => {
    const clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', repo, clone);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'pushed since the clone');
    const latest = git(repo, 'rev-parse', 'HEAD');

    const info = await new WorktreeManager().create({ repoPath: clone, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(latest);
    expect(git(clone, 'rev-parse', 'refs/heads/dev')).toBe(latest);
  });

  it("corrects a thread recorded as heads/<name> once it's checked", async () => {
    git(repo, 'tag', 'feat-a');
    const manager = new WorktreeManager();
    manager.register({ id: ID, path: wtPath, branch: 'heads/feat-a', repoPath: repo, createdAt: 1 });

    expect(await manager.syncBranch(ID)).toEqual({ branch: 'feat-a', sessionIds: [ID] });
    expect(readManifest()[ID].branch).toBe('feat-a');
  });
});

// `git worktree add -b n1 <path> dev`, with dev only on a remote, ignores -b:
// it makes a local dev and checks that out.
describe('a base branch that only a remote has, with real git', () => {
  let clone: string;
  let devSha: string;

  beforeEach(() => {
    git(repo, 'checkout', '-q', '-b', 'dev');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'on dev');
    devSha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', 'main');
    clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', repo, clone);
  });

  it("puts the thread on its own new branch, from the remote's latest commit", async () => {
    git(repo, 'checkout', '-q', 'dev');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'pushed since the clone');
    const latest = git(repo, 'rev-parse', 'HEAD');

    const info = await new WorktreeManager().create({ repoPath: clone, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(latest);
    expect(git(clone, 'branch', '--list', 'dev')).toBe('');
    // Nothing for a push to take as n1's branch on the remote.
    expect(git(clone, 'for-each-ref', '--format=%(upstream)', 'refs/heads/n1')).toBe('');
  });

  it('starts from the last fetched commit when the remote cannot be reached', async () => {
    git(clone, 'remote', 'set-url', 'origin', path.join(tmp, 'gone'));

    const info = await new WorktreeManager().create({ repoPath: clone, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(devSha);
  });

  it('works for a remote not called origin', async () => {
    git(clone, 'remote', 'rename', 'origin', 'upstream');

    const info = await new WorktreeManager().create({ repoPath: clone, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(devSha);
  });

  it("puts a linked project's worktree on the thread's branch too", async () => {
    const manager = new WorktreeManager();
    await manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' });

    const link = await manager.createLink('b1', { repoPath: clone, branchName: 'n1', baseBranch: 'dev' });

    expect(git(link.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
    expect(git(link.path, 'rev-parse', 'HEAD')).toBe(devSha);
  });
});
