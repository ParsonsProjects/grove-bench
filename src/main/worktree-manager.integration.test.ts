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
import { loadTrashedThreads, resetAppStateForTests } from './app-state.js';
import { matchCopyFiles, MAX_COPIED_FILES, unignoredFiles } from './copy-files.js';
import { getSettings, resetSettingsCache, saveSettings } from './settings.js';
import { TRASH_RETENTION_MS } from '../shared/types.js';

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
  resetSettingsCache();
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

describe('switching branch while an operation is unfinished, with real git', () => {
  const at = (cwd: string, message: string, text: string) => {
    fs.writeFileSync(path.join(cwd, 'a.txt'), text);
    git(cwd, 'add', 'a.txt');
    git(cwd, 'commit', '-qm', message);
  };
  const setUp = async () => {
    git(repo, 'branch', 'other');
    const manager = new WorktreeManager();
    const { path: cwd } = await manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' });
    at(cwd, 'mine', 'mine\n');
    at(repo, 'theirs', 'theirs\n');
    return { manager, cwd };
  };
  const inProgress = (kind: string) => ({ success: false, error: `A ${kind} is in progress in this checkout. Finish or abort it in the Changes tab first, then switch.` });

  it('refuses mid-merge, a new branch too, so the commit is still a merge', async () => {
    const { manager, cwd } = await setUp();
    // Resolved to its own side: nothing shows as changed.
    git(cwd, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
    expect(git(cwd, 'status', '--porcelain')).toBe('');

    expect(await manager.switchBranch('b1', 'other')).toEqual(inProgress('merge'));
    expect(await manager.switchBranch('b1', 'n2', { create: true })).toEqual(inProgress('merge'));

    git(cwd, 'commit', '-qm', 'merged');
    expect(git(cwd, 'log', '-1', '--format=%p').split(' ')).toHaveLength(2);
    expect(await manager.switchBranch('b1', 'other')).toMatchObject({ success: true, branch: 'other' });
  });

  it('refuses mid-rebase, so finishing it leaves the branch its own commits', async () => {
    const { manager, cwd } = await setUp();
    // Stopped between two steps, with a clean tree.
    git(cwd, '-c', 'sequence.editor=sed -i.bak s/^pick/edit/', 'rebase', '-q', '-i', 'HEAD~1');
    expect(git(cwd, 'status', '--porcelain')).toBe('');

    expect(await manager.switchBranch('b1', 'other')).toEqual(inProgress('rebase'));
    expect(await manager.switchBranch('b1', 'n2', { create: true })).toEqual(inProgress('rebase'));

    git(cwd, '-c', 'core.editor=true', 'rebase', '--continue');
    expect(git(cwd, 'log', '-1', '--format=%s', 'n1')).toBe('mine');
  });
});

describe("copying the project's config files into a new worktree, with real git", () => {
  const commit = (cwd: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), text);
    git(cwd, 'add', '-f', ...Object.keys(files));
    git(cwd, 'commit', '-qm', 'config');
  };
  const inWorktree = (name: string) => fs.readFileSync(path.join(wtPath, name), 'utf8');

  it("copies what git doesn't track, and leaves the branch's own files alone", async () => {
    // The branch moved on from the version the project folder has.
    commit(repo, { '.nvmrc': '18\n', '.npmrc': 'registry=https://old\n' });
    commit(wtPath, { '.nvmrc': '22\n', '.npmrc': 'registry=https://new\n' });
    fs.writeFileSync(path.join(repo, '.env'), 'SECRET=1\n');
    const m = new WorktreeManager();

    expect(await m.copyConfigFiles(repo, wtPath)).toBe(1);

    expect(inWorktree('.env')).toBe('SECRET=1\n');
    expect(inWorktree('.nvmrc')).toBe('22\n');
    expect(inWorktree('.npmrc')).toBe('registry=https://new\n');
    expect(git(wtPath, 'status', '--porcelain', '-uno')).toBe('');
  });

  it("doesn't bring in a file only the project folder's branch has", async () => {
    commit(repo, { '.nvmrc': '18\n' });
    expect(await new WorktreeManager().copyConfigFiles(repo, wtPath)).toBe(0);
    expect(fs.existsSync(path.join(wtPath, '.nvmrc'))).toBe(false);
  });

  it("doesn't write over a file the branch tracks and the project folder doesn't", async () => {
    commit(wtPath, { '.npmrc': 'registry=https://new\n' });
    fs.writeFileSync(path.join(repo, '.npmrc'), 'registry=https://mine\n');
    expect(await new WorktreeManager().copyConfigFiles(repo, wtPath)).toBe(0);
    expect(inWorktree('.npmrc')).toBe('registry=https://new\n');
  });

  const setCopyFiles = (copyFiles: string[]) => saveSettings({ ...getSettings(), projectSettings: { [repo]: { copyFiles } } });
  const put = (name: string, text = name) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  };

  it("copies the project's own list, wildcards too, and nothing for an empty one", async () => {
    for (const name of ['.env', 'apps/web/.env', 'apps/api/.env', 'node_modules/x/.env', 'certs/a/dev.pem', 'app/[id]/.env', '../outside.env']) put(name);
    const m = new WorktreeManager();
    setCopyFiles([]);
    expect(await m.copyConfigFiles(repo, wtPath)).toBe(0);

    setCopyFiles(['**/.env', 'certs/**', 'app/[id]/.env', '../outside.env', path.join(repo, '.env')]);
    // .env, web, api, [id], and the certificate.
    expect(await m.copyConfigFiles(repo, wtPath)).toBe(5);
    expect(inWorktree('apps/web/.env')).toBe('apps/web/.env');
    expect(inWorktree('app/[id]/.env')).toBe('app/[id]/.env');
    expect(inWorktree('certs/a/dev.pem')).toBe('certs/a/dev.pem');
    expect(fs.existsSync(path.join(wtPath, 'node_modules/x/.env'))).toBe(false);
    expect(fs.existsSync(path.join(wtPath, '../outside.env'))).toBe(false);
  });

  it('copies nothing through a folder of the worktree that leads outside it', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(wtPath, 'apps'), 'junction');
    fs.mkdirSync(path.join(wtPath, 'real'));
    fs.symlinkSync(path.join(wtPath, 'real'), path.join(wtPath, 'certs'), 'junction');
    for (const name of ['.env', 'apps/web/.env', 'certs/dev.pem']) put(name);
    setCopyFiles(['.env', 'apps/web/.env', 'certs/dev.pem']);

    expect(await new WorktreeManager().copyConfigFiles(repo, wtPath)).toBe(2);

    expect(fs.readdirSync(outside)).toEqual([]);
    expect(inWorktree('.env')).toBe('.env');
    expect(inWorktree('real/dev.pem')).toBe('certs/dev.pem');
  });

  it('says what a list would copy, and what git has', async () => {
    put('.env');
    put('.env.example');
    git(repo, 'add', '-f', '.env.example');
    expect(await matchCopyFiles(repo, ['.env*'])).toEqual({ files: ['.env'], tracked: 1, more: false });
  });

  it('counts only files git has no copy of towards the limit, and takes exact names first', async () => {
    fs.mkdirSync(path.join(repo, 'data'));
    for (let i = 0; i <= MAX_COPIED_FILES; i++) fs.writeFileSync(path.join(repo, 'data', `${i}.json`), '');
    git(repo, 'add', 'data');
    put('data/secrets.json');
    put('.env');
    expect(await matchCopyFiles(repo, ['**/*.json', '.env'])).toEqual({ files: ['.env', 'data/secrets.json'], tracked: MAX_COPIED_FILES + 1, more: false });
  });

  it('leaves out submodules, links and what Grove writes, and one odd pattern never stops the rest', async () => {
    const lib = path.join(tmp, 'lib');
    fs.mkdirSync(lib);
    git(lib, 'init', '-q');
    git(lib, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'lib');
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib');
    put('lib/.env');
    put('.env');
    put('.claude/settings.local.json');
    put('.claude/notes.md');
    put('../shared/.env');
    fs.symlinkSync(path.join(tmp, 'shared'), path.join(repo, 'link'), 'junction');
    const patterns = ['lib/.env', '**/.env', 'link/*', '{..,apps}/shared/*', '.claude/*', '.claude/settings.local.json'];
    expect((await matchCopyFiles(repo, patterns)).files.sort()).toEqual(['.claude/notes.md', '.env']);
  });

  it('says which files git would show as changes in a worktree', async () => {
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
    put('.env');
    put('secrets.json');
    const patterns = ['.env', '*.json'];
    expect(await unignoredFiles(repo, patterns, (await matchCopyFiles(repo, patterns)).files)).toEqual(['secrets.json']);
  });

  it('stops at a limit when a wildcard matches far more than was meant', async () => {
    fs.mkdirSync(path.join(repo, 'out'));
    for (let i = 0; i <= MAX_COPIED_FILES; i++) fs.writeFileSync(path.join(repo, 'out', `${i}.txt`), '');
    const found = await matchCopyFiles(repo, ['out/*']);
    expect(found.files).toHaveLength(MAX_COPIED_FILES);
    expect(found.more).toBe(true);
  });

  it('copies a file made after the first worktree, but keeps to a config.json somebody added to', async () => {
    const config = path.join(path.dirname(wtPath), 'config.json');
    // What earlier versions wrote for a project with no .env yet.
    fs.writeFileSync(config, JSON.stringify({ copyFiles: ['.npmrc'] }));
    put('.env');
    put('secrets.json');
    const m = new WorktreeManager();
    expect(await m.copyConfigFiles(repo, wtPath)).toBe(1);

    fs.rmSync(path.join(wtPath, '.env'));
    fs.writeFileSync(config, JSON.stringify({ copyFiles: ['secrets.json'] }));
    expect(await m.copyConfigFiles(repo, wtPath)).toBe(1);
    expect(fs.existsSync(path.join(wtPath, '.env'))).toBe(false);
    expect(inWorktree('secrets.json')).toBe('secrets.json');
  });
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

// `git worktree prune` forgets every worktree whose folder isn't there, and
// one on a drive that is unplugged looks just like one that was deleted.
describe("the user's own worktrees whose folders are away, with real git", () => {
  const mine = () => path.join(tmp, 'usb', 'mine');
  const listed = () => git(repo, 'worktree', 'list', '--porcelain');
  const unplug = () => fs.renameSync(path.join(tmp, 'usb'), path.join(tmp, 'unplugged'));
  const plugIn = () => fs.renameSync(path.join(tmp, 'unplugged'), path.join(tmp, 'usb'));

  beforeEach(() => {
    git(repo, 'worktree', 'add', '-q', '-b', 'mine', mine());
    unplug();
  });

  afterEach(() => {
    plugIn();
    // Still a worktree git knows, on its branch.
    expect(git(mine(), 'symbolic-ref', '--short', 'HEAD')).toBe('mine');
    expect(git(mine(), 'status', '--porcelain')).toBe('');
  });

  it('stay when a thread is removed', async () => {
    const manager = new WorktreeManager();
    await manager.remove(ID, true);
    await manager.backgroundRemovalsDone();

    expect(listed()).not.toContain(ID);
    expect(git(repo, 'branch', '--list', 'feat-a')).toBe('');
  });

  it('stay when the sweep drops a thread whose folder was deleted', async () => {
    fs.rmSync(wtPath, { recursive: true });

    expect(await new WorktreeManager().sweepStaleWorktrees()).toBe(1);

    expect(readManifest()).toEqual({});
    expect(listed()).not.toContain(ID);
  });

  it('stay when the sweep finishes a removal, whose project folder is gone too', async () => {
    fs.rmSync(path.dirname(wtPath), { recursive: true });
    const manifest = readManifest();
    fs.writeFileSync(manifestPath(), JSON.stringify({ [ID]: { ...manifest[ID], pendingRemoval: true, pendingBranchDelete: true } }));

    expect(await new WorktreeManager().processPendingRemovals()).toBe(1);

    expect(listed()).not.toContain(ID);
    expect(git(repo, 'branch', '--list', 'feat-a')).toBe('');
  });

  it("stay when a thread's own worktree is reached through a junction and its folder is gone", async () => {
    const link = path.join(tmp, 'link');
    fs.symlinkSync(path.join(tmp, 'userData'), link, 'junction');
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? link : path.join(tmp, name)));
    fs.rmSync(path.dirname(wtPath), { recursive: true });

    expect(await new WorktreeManager().sweepStaleWorktrees()).toBe(1);

    expect(listed()).not.toContain(ID);
  });

  // As a crash can leave them: no thread to remove, and the branch still
  // counts as checked out there.
  it("stay when Grove's other records with no folder are cleared", async () => {
    const lost = path.join(path.dirname(wtPath), 'deadbeef');
    git(repo, 'worktree', 'add', '-q', '-b', 'lost', lost);
    fs.rmSync(lost, { recursive: true });

    const manager = new WorktreeManager();
    await manager.remove(ID, false);

    expect(listed()).not.toContain('deadbeef');
    git(repo, 'checkout', '-q', 'lost');
    // Still deleting, it would save its manifest over the next test's.
    await manager.backgroundRemovalsDone();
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

  const branches = () => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  const removed = async (manager: WorktreeManager, deleteBranch: boolean) => {
    const kept = await manager.remove(ID, deleteBranch);
    await manager.backgroundRemovalsDone();
    return kept;
  };

  it('keeps the unmerged branch it made when the worktree has left it, and says so', async () => {
    git(wtPath, 'checkout', '-q', '-b', 'hotfix', 'main');

    expect(await removed(new WorktreeManager(), true)).toEqual([{ branch: 'feat-a', repoPath: repo, reason: 'unmerged' }]);

    // The branch it was on had nothing of its own.
    expect(branches()).toEqual(['feat-a', 'main']);
  });

  it("says it kept a branch the agent made, one checked out elsewhere and the project's own", async () => {
    git(wtPath, 'checkout', '-q', '-b', 'feat/agent');
    git(wtPath, 'commit', '-q', '--allow-empty', '-m', "the agent's");
    git(repo, 'checkout', '-q', 'feat-a');
    expect(await removed(new WorktreeManager(), true)).toEqual([
      { branch: 'feat/agent', repoPath: repo, reason: 'unmerged' },
      { branch: 'feat-a', repoPath: repo, reason: 'inUse' },
    ]);
    expect(branches()).toEqual(['feat-a', 'feat/agent', 'main']);
  });

  it('says it kept the base branch, and nothing of a branch already gone', async () => {
    git(repo, 'checkout', '-q', '--detach');
    git(wtPath, 'checkout', '-q', 'main');
    git(repo, 'branch', '-D', 'feat-a');
    expect(await removed(new WorktreeManager(), true)).toEqual([{ branch: 'main', repoPath: repo, reason: 'base' }]);
  });

  it("deletes the branch it made with a commit of it checked out, as the dialog counted that branch", async () => {
    git(wtPath, 'checkout', '-q', '--detach', 'main');
    expect(await removed(new WorktreeManager(), true)).toEqual([]);
    expect(branches()).toEqual(['main']);
  });

  it("doesn't force-delete a branch of a worktree git can't read, as it couldn't be checked", async () => {
    fs.rmSync(wtPath, { recursive: true });
    expect(await removed(new WorktreeManager(), true)).toEqual([{ branch: 'feat-a', repoPath: repo, reason: 'unmerged' }]);
    expect(branches()).toEqual(['feat-a', 'main']);
  });

  describe('a branch Grove did not make, squash merged', () => {
    let head: string;
    beforeEach(() => {
      git(wtPath, 'checkout', '-q', '-b', 'agent');
      git(wtPath, 'commit', '-q', '--allow-empty', '-m', 'work');
      head = git(wtPath, 'rev-parse', 'HEAD');
    });
    const remove = async (...heads: string[]) => {
      const manager = new WorktreeManager();
      const kept = await manager.remove(ID, true, heads);
      await manager.backgroundRemovalsDone();
      return kept.filter((k) => k.branch === 'agent');
    };

    it('goes when all it has is in the merged pull request, as the dialog said', async () => {
      expect(await remove(head)).toEqual([]);
      expect(branches()).not.toContain('agent');
    });

    it.each([
      ['has a commit since', () => { git(wtPath, 'commit', '-q', '--allow-empty', '-m', 'more'); return head; }],
      ["git doesn't know the commit", () => 'a'.repeat(40)],
    ])('is kept when it %s', async (_name, given) => {
      expect(await remove(given())).toEqual([{ branch: 'agent', repoPath: repo, reason: 'unmerged' }]);
      expect(branches()).toContain('agent');
    });

    it('goes with the sweep too, when git could not let go of the worktree at once', async () => {
      const manager = new WorktreeManager();
      vi.spyOn(manager as unknown as { forgetWorktree(): Promise<boolean> }, 'forgetWorktree').mockRejectedValueOnce(new Error('locked'));
      await manager.remove(ID, true, [head]);
      await manager.backgroundRemovalsDone();
      expect(branches()).toContain('agent');
      await manager.processPendingRemovals();
      expect(branches()).not.toContain('agent');
    });
  });

  it.each([[true, ['main']], [false, ['feat-a', 'main']]])("waits for a project folder that isn't there, then does the rest (branch too: %s)", async (deleteBranch, left) => {
    fs.renameSync(repo, `${repo}-away`);
    expect(await removed(new WorktreeManager(), deleteBranch)).toEqual([]);
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(await new WorktreeManager().processPendingRemovals()).toBe(0);
    expect(readManifest()[ID]).toMatchObject({ pendingRemoval: true });

    fs.renameSync(`${repo}-away`, repo);
    // Nobody could check the branch meanwhile, so it only goes once merged.
    if (deleteBranch) git(repo, 'merge', '-q', 'feat-a');
    expect(await new WorktreeManager().processPendingRemovals()).toBe(1);

    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(ID);
    expect(branches()).toEqual(left);
    expect(readManifest()).toEqual({});
  });

  it('says which branches a delete finished by the sweep kept, once', async () => {
    fs.renameSync(repo, `${repo}-away`);
    await removed(new WorktreeManager(), true);
    fs.renameSync(`${repo}-away`, repo);
    const manager = new WorktreeManager();
    const told = vi.fn();
    manager.onBranchesKept = told;

    await manager.processPendingRemovals();

    expect(told).toHaveBeenCalledTimes(1);
    expect(manager.takeKeptBranches()).toEqual([{ branch: 'feat-a', repoPath: repo, reason: 'unmerged' }]);
    expect(manager.takeKeptBranches()).toEqual([]);
  });

  it("doesn't wait for a project folder that is there and no longer a repository", async () => {
    fs.rmSync(path.join(repo, '.git'), { recursive: true });
    await removed(new WorktreeManager(), true);
    expect(await new WorktreeManager().processPendingRemovals()).toBe(1);
    expect(readManifest()).toEqual({});
  });

  it("leaves a branch of the same name in another clone made where the project was", async () => {
    fs.renameSync(repo, `${repo}-away`);
    const entry = readManifest()[ID];
    fs.writeFileSync(manifestPath(), JSON.stringify({ [ID]: { ...entry, pendingRemoval: true, pendingBranchDelete: true } }));
    git(tmp, 'clone', '-q', '-b', 'feat-a', `${repo}-away`, 'repo');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'branch', '-q', '--unset-upstream', 'feat-a');

    expect(await new WorktreeManager().processPendingRemovals()).toBe(1);

    expect(branches()).toEqual(['feat-a', 'main']);
  });

  it("waits for a drive that isn't connected, the files and git's record of them untouched", async () => {
    const drive = path.join(tmp, 'drive');
    const manager = new WorktreeManager(() => path.join(drive, 'wt'));
    const { path: there } = await manager.create({ repoPath: repo, branchName: 'feat-b', id: 'b1b2c3d4' });
    git(there, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
    fs.writeFileSync(path.join(there, 'work.txt'), 'x');
    fs.renameSync(drive, `${drive}-away`);

    await manager.remove('b1b2c3d4', false);

    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain('locked');
    expect(await manager.processPendingRemovals()).toBe(0);
    fs.renameSync(`${drive}-away`, drive);
    expect(await manager.processPendingRemovals()).toBe(1);

    expect(fs.existsSync(there)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('b1b2c3d4');
    expect(branches()).toEqual(['feat-a', 'feat-b', 'main']);
    expect(readManifest()).not.toHaveProperty('b1b2c3d4');
  });
});

// Git runs the hook once the checkout is done, and exits with its status.
describe("a project whose post-checkout hook fails, with real git", () => {
  const addHook = (dir: string, script: string) => {
    fs.mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };

  it.each([
    ['on a new branch', false],
    ['on an existing branch', true],
  ])('keeps the worktree it made %s, and says what the hook printed', async (_name, useExisting) => {
    if (useExisting) git(repo, 'branch', 'n1');
    addHook(repo, 'echo "git-lfs was not found" >&2; exit 2');
    const manager = new WorktreeManager();

    const info = await manager.create({ repoPath: repo, branchName: 'n1', id: 'b1', useExisting });

    expect(info.hookError).toBe('git-lfs was not found');
    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n1');
    expect(readManifest().b1).toMatchObject({ branch: 'n1' });
    // Only told once, not saved with the thread.
    expect(readManifest().b1).not.toHaveProperty('hookError');
    // The sweep knows it, and deleting the thread takes all of it.
    expect(await manager.cleanupOrphans(repo)).toBe(0);
    // By its path: a commit id in the list can hold "b1" too.
    const listed = () => /\/b1$/m.test(git(repo, 'worktree', 'list', '--porcelain'));
    expect(listed()).toBe(true);
    await manager.remove('b1', true);
    await manager.backgroundRemovalsDone();
    expect(listed()).toBe(false);
    expect(git(repo, 'branch', '--list', 'n1')).toBe('');
  });

  it('keeps one made in the worktree folder from Settings, still locked', async () => {
    addHook(repo, 'exit 1');
    const folder = path.join(tmp, 'dev-drive');
    fs.mkdirSync(folder);

    const info = await new WorktreeManager(() => folder).create({ repoPath: repo, branchName: 'n1', id: 'b1' });

    expect(info.hookError).toBe('It printed nothing.');
    expect(git(repo, 'worktree', 'list', '--porcelain')).toMatch(/b1\n.*\n.*refs\/heads\/n1\nlocked/);
  });

  it("keeps a linked project's worktree, listed with the thread", async () => {
    const other = path.join(tmp, 'other');
    git(tmp, 'clone', '-q', repo, other);
    addHook(repo, 'exit 1');
    addHook(other, 'echo no >&2; exit 1');
    const manager = new WorktreeManager();
    const info = await manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' });

    const { hookError, ...link } = await manager.createLink('b1', { repoPath: other, branchName: 'n1' });

    expect(hookError).toBe('no');
    expect(info.linked).toEqual([link]);
    expect(readManifest().b1.linked).toEqual([expect.objectContaining(link)]);
  });

  it("switches the thread's branch, and says what the hook printed", async () => {
    const manager = new WorktreeManager();
    const info = await manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' });
    addHook(repo, 'echo no >&2; exit 1');

    expect(await manager.switchBranch('b1', 'n2', { create: true })).toEqual({ success: true, branch: 'n2', sessionIds: ['b1'], hookError: 'no' });
    expect(git(info.path, 'symbolic-ref', '--short', 'HEAD')).toBe('n2');
    expect(readManifest().b1).toMatchObject({ branch: 'n2' });
  });

  it('still fails when git itself does: a checkout that breaks off, or a branch in use', async () => {
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=broken\n');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'filtered');
    git(repo, 'config', 'filter.broken.smudge', 'false');
    git(repo, 'config', 'filter.broken.required', 'true');
    const manager = new WorktreeManager();

    await expect(manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' })).rejects.toThrow('smudge filter broken failed');
    // The branch git made for it goes too, so the name can be used again.
    expect(git(repo, 'branch', '--list', 'n1')).toBe('');
    git(repo, 'config', 'filter.broken.smudge', 'cat');
    await expect(manager.create({ repoPath: repo, branchName: 'n1', id: 'b1' })).resolves.toMatchObject({ branch: 'n1' });
    await manager.remove('b1', true);
    await manager.backgroundRemovalsDone();
    git(repo, 'config', 'filter.broken.smudge', 'false');

    // One that was there before stays: picked, or in the way of a new one.
    git(repo, 'branch', 'mine');
    await expect(manager.create({ repoPath: repo, branchName: 'mine', id: 'b3', useExisting: true })).rejects.toThrow('smudge filter broken failed');
    await expect(manager.create({ repoPath: repo, branchName: 'mine', id: 'b3' })).rejects.toThrow('already exists');
    expect(git(repo, 'branch', '--list', 'mine')).toBe('mine');
    await expect(manager.create({ repoPath: repo, branchName: 'feat-a', id: 'b2', useExisting: true })).rejects.toThrow();
    // The folder is another thread's, on the very branch asked for.
    await expect(manager.create({ repoPath: repo, branchName: 'feat-a', id: ID, useExisting: true })).rejects.toThrow();
    expect(Object.keys(readManifest())).toEqual([ID]);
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

  it("starts from the remote's latest, leaving the branch checked out in the project folder", async () => {
    const clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', repo, clone);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'pushed since the clone');
    const latest = git(repo, 'rev-parse', 'HEAD');

    const info = await new WorktreeManager().create({ repoPath: clone, branchName: 'n1', baseBranch: 'dev', id: 'b1' });

    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(latest);
    expect(git(clone, 'rev-parse', 'refs/heads/dev')).toBe(git(repo, 'rev-parse', 'HEAD^'));
  });

  it("corrects a thread recorded as heads/<name> once it's checked", async () => {
    git(repo, 'tag', 'feat-a');
    const manager = new WorktreeManager();
    manager.register({ id: ID, path: wtPath, branch: 'heads/feat-a', repoPath: repo, createdAt: 1 });

    expect(await manager.syncBranch(ID)).toEqual({ branch: 'feat-a', sessionIds: [ID] });
    expect(readManifest()[ID].branch).toBe('feat-a');
  });
});

describe('an existing branch that only a remote has, with real git', () => {
  let clone: string;
  let sha: string;

  beforeEach(() => {
    git(repo, 'tag', 'v2');
    git(repo, 'checkout', '-q', '-b', 'v2');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'on v2');
    git(repo, 'branch', 'plain', 'HEAD');
    sha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', 'main');
    clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', repo, clone);
  });

  it.each([
    ['that shares its name with a tag', 'v2'],
    ['with no tag of its name', 'plain'],
  ])('checks out one %s, tracking the remote', async (_name, branch) => {
    const info = await new WorktreeManager().create({ repoPath: clone, branchName: branch, id: 'b1', useExisting: true });

    expect(git(info.path, 'symbolic-ref', '--quiet', 'HEAD')).toBe(`refs/heads/${branch}`);
    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(clone, 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`)).toBe(`refs/remotes/origin/${branch}`);
    // It isn't one the app made up, so removal won't force-delete it.
    expect(readManifest().b1).not.toHaveProperty('createdBranches');
  });

  it('checks it out for a linked project too', async () => {
    const manager = new WorktreeManager();
    await manager.create({ repoPath: repo, branchName: 'v2', id: 'b1', useExisting: true });

    const link = await manager.createLink('b1', { repoPath: clone, branchName: 'v2', useExisting: true });

    expect(git(link.path, 'symbolic-ref', '--quiet', 'HEAD')).toBe('refs/heads/v2');
    expect(git(link.path, 'rev-parse', 'HEAD')).toBe(sha);
  });

  it("refuses a name that is only a tag's, rather than work on no branch", async () => {
    git(clone, 'tag', 'v1');
    await expect(new WorktreeManager().create({ repoPath: clone, branchName: 'v1', id: 'b1', useExisting: true }))
      .rejects.toThrow('Branch "v1" does not exist');
    expect(git(clone, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
});

describe('a project deleted and cloned again', () => {
  beforeEach(() => {
    resetAppStateForTests();
    const manifest = readManifest();
    manifest[ID].displayName = 'Add polling';
    fs.writeFileSync(manifestPath(), JSON.stringify(manifest));
    fs.writeFileSync(path.join(wtPath, 'work.txt'), 'not committed\n');
    // The new clone knows nothing of the thread's worktree.
    const clone = path.join(tmp, 'clone');
    git(tmp, 'clone', '-q', repo, clone);
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.renameSync(clone, repo);
  });
  afterEach(() => resetAppStateForTests());

  it('says which threads went and where their files are, until closed', async () => {
    const manager = new WorktreeManager();
    const told = vi.fn();
    manager.onThreadsTrashed = told;
    expect(await manager.cleanupOrphans(repo)).toBe(1);

    expect(readManifest()).not.toHaveProperty(ID);
    expect(told).toHaveBeenCalledTimes(1);
    const [thread, ...more] = manager.trashedThreads();
    expect(more).toEqual([]);
    expect(thread).toEqual({ name: 'Add polling', repoPath: repo, path: expect.stringContaining(path.join(root, '.trash')) });
    expect(fs.readFileSync(path.join(thread.path!, 'work.txt'), 'utf8')).toBe('not committed\n');

    // After a restart too.
    expect(new WorktreeManager().trashedThreads()).toHaveLength(1);
    manager.dismissTrashedThreads();
    expect(manager.trashedThreads()).toEqual([]);
  });

  it('deletes the files a week after the notice was shown, not a week after they moved', async () => {
    const manager = new WorktreeManager();
    await manager.cleanupOrphans(repo);
    const files = manager.trashedThreads()[0].path!;
    // Shut for a month: nobody has been told yet.
    const back = Date.now() + 30 * 86_400_000;
    expect(await manager.purgeTrash(back)).toBe(0);

    expect(manager.trashedThreadsShown(back)).toEqual([expect.objectContaining({ shownAt: back })]);
    // Shown again later, it still counts from the first time.
    expect(manager.trashedThreadsShown(back + 1000)).toEqual([expect.objectContaining({ shownAt: back })]);
    expect(await manager.purgeTrash(back + TRASH_RETENTION_MS - 1)).toBe(0);
    expect(fs.existsSync(files)).toBe(true);

    expect(await manager.purgeTrash(back + TRASH_RETENTION_MS)).toBe(1);
    expect(fs.existsSync(files)).toBe(false);
    expect(manager.trashedThreads()).toEqual([]);
  });
});

describe('a worktree folder deleted outside the app', () => {
  beforeEach(() => resetAppStateForTests());
  afterEach(() => resetAppStateForTests());

  it('says which thread went and where its commits are, until closed', async () => {
    // Switched in its own shell: the branch git has it on counts.
    git(wtPath, 'checkout', '-q', '-b', 'feat/agent');
    fs.rmSync(wtPath, { recursive: true });
    const manager = new WorktreeManager();
    const told = vi.fn();
    manager.onThreadsTrashed = told;

    expect(await manager.cleanupOrphans(repo)).toBe(1);

    expect(told).toHaveBeenCalledTimes(1);
    const lost = { name: 'feat-a', repoPath: repo, branch: 'feat/agent' };
    expect(manager.trashedThreads()).toEqual([lost]);
    // No folder to wait for: it stays until closed, and then nothing is kept.
    await manager.purgeTrash(Date.now() + 2 * TRASH_RETENTION_MS);
    expect(new WorktreeManager().trashedThreads()).toEqual([lost]);
    manager.dismissTrashedThreads();
    expect(loadTrashedThreads()).toEqual([]);
  });

  it('says nothing of a thread being deleted just then', async () => {
    const manager = new WorktreeManager();
    await Promise.all([manager.remove(ID, false), manager.cleanupOrphans(repo), manager.cleanupOrphans(repo)]);
    await manager.backgroundRemovalsDone();
    expect(manager.trashedThreads()).toEqual([]);
    expect(readManifest()).toEqual({});
  });
});
