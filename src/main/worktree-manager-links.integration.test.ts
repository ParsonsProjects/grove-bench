/**
 * Linked projects (docs/linked-projects-plan.md) against real git: a
 * thread's worktree of a second project on the same branch name, renamed
 * with the thread's branch, removed with the thread, and tidied by the
 * sweep when it or the thread is gone.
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

import { ThreadBranchMovedError, WorktreeManager } from './worktree-manager.js';
import { TRASH_RETENTION_MS } from '../shared/types.js';

// Real git is slow to start on Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const ID = 'a1b2c3d4';
let tmp: string;
let repoA: string;
let repoB: string;
let root: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const hash = (repo: string) => crypto.createHash('sha256').update(repo).digest('hex').slice(0, 8);
const readManifest = () => JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) as Record<string, Record<string, unknown>>;
const worktreesOf = (repo: string) => git(repo, 'worktree', 'list', '--porcelain');

function makeRepo(name: string): string {
  const repo = path.join(tmp, name);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

/** What this test's threads have in the trash, as the notice gets it. */
const inTrash = (manager: WorktreeManager) => manager.trashedThreads().filter((t) => t.path?.startsWith(tmp));

/** A thread in A on `branch`, linked to B. */
async function linkedThread(manager: WorktreeManager, branch = 'feat', link: { useExisting?: boolean } = {}) {
  const thread = await manager.create({ repoPath: repoA, branchName: branch, id: ID });
  const linked = await manager.createLink(ID, { repoPath: repoB, branchName: branch, useExisting: link.useExisting });
  return { thread, linked };
}

beforeEach(() => {
  // .native: on Windows it also expands short names (RUNNER~1) that the JS
  // realpathSync keeps. git prints worktree paths in long form, and list()
  // and the orphan sweeps match the manifest's paths against them.
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-links-')));
  const userData = path.join(tmp, 'userData');
  root = path.join(userData, 'worktrees');
  vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : path.join(tmp, name)));
  repoA = makeRepo('a');
  repoB = makeRepo('b');
});

afterEach(() => {
  vi.mocked(app.getPath).mockImplementation((name: string) => `/mock/${name}`);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('WorktreeManager.createLink, with real git', () => {
  it("tells threads' worktrees from the user's own folders", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager);
    expect(await manager.isInWorktreeFolder(thread.path)).toBe(true);
    expect(await manager.isInWorktreeFolder(linked.path)).toBe(true);
    expect(await manager.isInWorktreeFolder(repoB)).toBe(false);
  });

  it("makes a worktree of the other project on the thread's branch, named after the thread", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager);

    expect(linked).toEqual({ repoPath: repoB, path: path.join(root, hash(repoB), ID), branch: 'feat' });
    expect(git(linked.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat');
    expect(thread.linked).toEqual([linked]);
    expect(readManifest()[ID].linked).toEqual([expect.objectContaining({ ...linked, createdBranch: true })]);
    // A manager that reads it back (an app restart) lists it with the thread.
    expect((await new WorktreeManager().getWorktreeOrManifest(ID))?.linked).toEqual([linked]);
    expect((await new WorktreeManager().list(repoA))[0].linked).toEqual([linked]);
  });

  it('continues a branch the other project has, without counting it as made by Grove', async () => {
    git(repoB, 'branch', 'feat');
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager, 'feat', { useExisting: true });
    expect(git(linked.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat');
    expect(readManifest()[ID].linked).toEqual([expect.not.objectContaining({ createdBranch: true })]);
  });

  it("refuses the thread's own project, and the same project twice", async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    await expect(manager.createLink(ID, { repoPath: repoA, branchName: 'feat' })).rejects.toThrow("can't link its own project");
    await expect(manager.createLink(ID, { repoPath: repoB, branchName: 'feat' })).rejects.toThrow('already works in b');
  });

  it('names the threads that work in a project', async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    expect(await manager.threadsLinking(repoB)).toEqual(['feat']);
    expect(await manager.threadsLinking(repoA)).toEqual([]);
    // Out of sight with a removed project.
    expect(await manager.threadsLinking(repoB, [repoA])).toEqual([]);
  });
});

describe('WorktreeManager.renameBranch with a linked project', () => {
  it('renames the branch in both projects', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager, 'grove/a1b2c3d4');

    await manager.renameBranch(ID, 'fix-login');

    expect(git(repoA, 'branch', '--list', 'fix-login')).toContain('fix-login');
    expect(git(linked.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix-login');
    expect(manager.getWorktree(ID)?.linked?.[0].branch).toBe('fix-login');
    expect((readManifest()[ID].linked as Array<{ branch: string }>)[0].branch).toBe('fix-login');
  });

  it('renames neither when the name is taken in the linked project', async () => {
    git(repoB, 'branch', 'fix-login');
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, 'grove/a1b2c3d4');

    await expect(manager.renameBranch(ID, 'fix-login')).rejects.toThrow('already exists in b');

    expect(git(thread.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('grove/a1b2c3d4');
    expect(git(linked.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('grove/a1b2c3d4');
  });
});

describe("branches an agent names itself in a thread's projects", () => {
  const TEMP = `grove/${ID}`;
  const on = (cwd: string) => git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  const savedLink = () => (readManifest()[ID].linked as Array<Record<string, unknown>>)[0];

  it("leaves a linked project's own name alone when the thread's branch is renamed", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    git(linked.path, 'branch', '-m', 'better');

    await manager.renameBranch(ID, 'fix-login');

    expect(on(thread.path)).toBe('fix-login');
    expect(on(linked.path)).toBe('better');
    expect(manager.getWorktree(ID)?.linked?.[0].branch).toBe('better');
    expect(savedLink().branch).toBe('better');
  });

  it("renames a linked project still on the placeholder with the thread's branch, whatever that was called", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    git(thread.path, 'branch', '-m', 'fix-login');
    await manager.syncBranch(ID);

    await manager.renameBranch(ID, 'fix-sign-in');

    expect(on(thread.path)).toBe('fix-sign-in');
    expect(on(linked.path)).toBe('fix-sign-in');
  });

  it.each([['renamed', ['branch', '-m', 'fix-login']], ['made', ['switch', '-q', '-c', 'fix-login']]])("gives a linked project the name the agent %s for the thread's own", async (_how, args) => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    expect(await manager.nameLinks(ID)).toEqual({ named: [], left: [] });
    expect(on(linked.path)).toBe(TEMP);
    git(thread.path, ...args);
    await manager.syncBranch(ID);

    expect(await manager.nameLinks(ID)).toEqual({ named: [expect.objectContaining({ repoPath: repoB, branch: 'fix-login' })], left: [] });

    expect(on(linked.path)).toBe('fix-login');
    expect(savedLink()).toMatchObject({ branch: 'fix-login', createdBranch: true });
  });

  it("doesn't give it one the thread only switched to, nor one the other project has", async () => {
    git(repoA, 'branch', 'release');
    git(repoB, 'branch', 'fix-login');
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    // Not in the same second as the thread, for git's log of it.
    git(repoA, 'reflog', 'delete', '--rewrite', 'release@{0}');
    git(thread.path, 'switch', '-q', 'release');
    await manager.syncBranch(ID);
    expect(await manager.nameLinks(ID)).toEqual({ named: [], left: [] });
    expect(on(linked.path)).toBe(TEMP);

    git(thread.path, 'switch', '-q', '-c', 'fix-login');
    await manager.syncBranch(ID);
    expect(await manager.nameLinks(ID)).toEqual({
      named: [], left: [{ link: expect.objectContaining({ repoPath: repoB, branch: TEMP }), why: 'there is a branch or tag of that name already' }],
    });
    expect(on(linked.path)).toBe(TEMP);
  });

  it("doesn't give it one made elsewhere since the thread began, which the thread only switched to", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    // By the user, a while after the thread began.
    execFileSync('git', ['branch', 'colleague-work'], { cwd: repoA, env: { ...process.env, GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) + 60} +0000` } });
    git(thread.path, 'switch', '-q', 'colleague-work');
    await manager.syncBranch(ID);
    expect(await manager.nameLinks(ID)).toEqual({ named: [], left: [] });
    expect(on(linked.path)).toBe(TEMP);
  });

  it('says why a linked project keeps the placeholder', async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager, TEMP);
    git(thread.path, 'branch', '-m', 'fix-login');
    await manager.syncBranch(ID);
    const why = async () => (await manager.nameLinks(ID)).left.map((l) => l.why);
    git(repoB, 'update-ref', 'refs/remotes/origin/fix-login', 'main');
    expect(await why()).toEqual(['its remote has a branch of that name already']);
    git(repoB, 'update-ref', '-d', 'refs/remotes/origin/fix-login');
    git(repoB, 'update-ref', `refs/remotes/origin/${TEMP}`, 'main');
    expect(await why()).toEqual(['the branch was pushed already']);
    git(repoB, 'update-ref', '-d', `refs/remotes/origin/${TEMP}`);
    // Not one that is being pushed from, which takes it afterwards.
    expect(await manager.nameLinks(ID, [linked.path])).toEqual({ named: [], left: [] });
    expect(on(linked.path)).toBe(TEMP);
    expect(await why()).toEqual([]);
    expect(on(linked.path)).toBe('fix-login');
  });

  describe("when another git has a linked project's worktree locked", () => {
    const headLock = (cwd: string) => path.join(git(cwd, 'rev-parse', '--absolute-git-dir'), 'HEAD.lock');
    const branches = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split(/\r?\n/);

    it.each(["the thread's rename", "the agent's own name"])("keeps its commits on the branch it is on, and takes the name once it isn't: %s", async (by) => {
      const manager = new WorktreeManager();
      const { thread, linked } = await linkedThread(manager, TEMP);
      git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
      const own = by === "the agent's own name";
      if (own) {
        git(thread.path, 'branch', '-m', 'fix-login');
        await manager.syncBranch(ID);
      }
      const lock = headLock(linked.path);
      fs.writeFileSync(lock, '');

      if (own) expect(await manager.nameLinks(ID)).toEqual({ named: [], left: [{ link: expect.objectContaining({ branch: TEMP }), why: expect.stringContaining('HEAD.lock') }] });
      else await expect(manager.renameBranch(ID, 'fix-login')).rejects.toThrow("couldn't rename the branch in b, so it keeps its name in every project");
      expect(git(linked.path, 'log', '-1', '--format=%s')).toBe('work in b');
      expect(git(linked.path, 'symbolic-ref', '--short', 'HEAD')).toBe(TEMP);
      expect(branches(repoB)).toEqual([TEMP, 'main']);
      if (!own) expect(on(thread.path)).toBe(TEMP);

      fs.rmSync(lock);
      if (own) await manager.nameLinks(ID);
      else await manager.renameBranch(ID, 'fix-login');
      expect(on(linked.path)).toBe('fix-login');
      expect(on(thread.path)).toBe('fix-login');
      expect(git(linked.path, 'log', '-1', '--format=%s')).toBe('work in b');
      expect(savedLink().branch).toBe('fix-login');
    });

    it("renames nothing while the thread's own is locked", async () => {
      const manager = new WorktreeManager();
      const { thread, linked } = await linkedThread(manager, TEMP);
      const lock = headLock(thread.path);
      fs.writeFileSync(lock, '');
      await expect(manager.renameBranch(ID, 'fix-login')).rejects.toThrow('HEAD.lock');
      expect([on(thread.path), on(linked.path)]).toEqual([TEMP, TEMP]);
      fs.rmSync(lock);
      await manager.renameBranch(ID, 'fix-login');
      expect([on(thread.path), on(linked.path)]).toEqual(['fix-login', 'fix-login']);
    });

    /** A rename that stopped half way, and can't be put right while `locks`
     *  are there: the commits are on fix-login, the worktree on the old name. */
    async function halfRenamed(manager: WorktreeManager) {
      const made = await linkedThread(manager, TEMP);
      git(made.linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
      const locks = [headLock(made.linked.path), path.join(repoB, '.git', 'refs', 'heads', 'grove', `${ID}.lock`)];
      fs.writeFileSync(locks[0], '');
      expect(() => execFileSync('git', ['branch', '-m', TEMP, 'fix-login'], { cwd: repoB, stdio: 'ignore' })).toThrow();
      expect(branches(repoB)).toEqual(['fix-login', 'main']);
      fs.mkdirSync(path.dirname(locks[1]), { recursive: true });
      fs.writeFileSync(locks[1], '');
      return { ...made, locks };
    }

    it('says where the commits are while it is half renamed, and puts it right once it can', async () => {
      const manager = new WorktreeManager();
      const { thread, linked, locks } = await halfRenamed(manager);
      expect(await manager.nameLinks(ID)).toEqual({ named: [], left: [{ link: expect.objectContaining({ repoPath: repoB }), commitsOn: 'fix-login' }] });
      await expect(manager.renameBranch(ID, 'fix-sign-in')).rejects.toThrow('Git renamed the branch to fix-login');
      expect(on(thread.path)).toBe(TEMP);
      expect(git(repoB, 'log', '-1', '--format=%s', 'fix-login')).toBe('work in b');

      for (const lock of locks) fs.rmSync(lock);
      expect((await manager.nameLinks(ID)).named).toHaveLength(1);
      expect(git(linked.path, 'log', '-1', '--format=%s')).toBe('work in b');
      await manager.renameBranch(ID, 'fix-sign-in');
      expect(on(linked.path)).toBe('fix-sign-in');
      expect(branches(repoB)).toEqual(['fix-sign-in', 'main']);
    });

    it('keeps the branch that has the commits when the thread is deleted, and says so', async () => {
      const manager = new WorktreeManager();
      const { locks } = await halfRenamed(manager);
      for (const lock of locks) fs.rmSync(lock);
      expect(await manager.remove(ID, true)).toEqual([expect.objectContaining({ branch: 'fix-login', repoPath: repoB, reason: 'unmerged' })]);
      expect(git(repoB, 'log', '-1', '--format=%s', 'fix-login')).toBe('work in b');
    });
  });

  it('records a branch the agent checks out there, and deletes only the one Grove made without it being merged', async () => {
    git(repoB, 'branch', 'theirs');
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'switch', '-q', 'theirs');
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work on theirs');
    await manager.syncBranch(ID);
    expect(savedLink()).toMatchObject({ branch: 'theirs', madeBranch: 'feat' });
    expect(savedLink()).not.toHaveProperty('createdBranch');
    expect((await new WorktreeManager().getWorktreeOrManifest(ID))?.linked?.[0].branch).toBe('theirs');

    await manager.remove(ID, true);
    expect(git(repoB, 'log', '-1', '--format=%s', 'theirs')).toBe('work on theirs');
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
  });

  it('knows the branch Grove made again once the agent is back on it', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'switch', '-q', '-c', 'aside');
    await manager.syncBranch(ID);
    git(linked.path, 'switch', '-q', 'feat');
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    await manager.syncBranch(ID);
    expect(savedLink()).toMatchObject({ branch: 'feat', createdBranch: true });

    await manager.remove(ID, true);
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
  });
});

describe('WorktreeManager.remove with a linked project', () => {
  it("removes the linked worktree too, and the branch Grove made there when asked", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');

    await manager.remove(ID, true);

    expect(fs.existsSync(linked.path)).toBe(false);
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
    await vi.waitFor(() => expect(readManifest()[ID]).toBeUndefined(), { timeout: 20_000 });
  });

  it('keeps the linked branch when not asked to delete it', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');

    await manager.remove(ID, false);

    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
  });

  it("keeps unmerged work on a linked branch Grove didn't make", async () => {
    git(repoB, 'branch', 'feat');
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager, 'feat', { useExisting: true });
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');

    await manager.remove(ID, true);

    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
  });
});

describe('WorktreeManager.unlinkProject', () => {
  it('removes the linked worktree and its branch when asked, and keeps the thread', async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager);

    expect(await manager.unlinkProject(ID, repoB, true)).toEqual(linked);

    expect(fs.existsSync(linked.path)).toBe(false);
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
    expect(readManifest()[ID]).not.toHaveProperty('linked');
    expect(manager.getWorktree(ID)?.linked).toBeUndefined();
    // The thread's own worktree stays.
    expect(fs.existsSync(thread.path)).toBe(true);
  });

  it("keeps the branch unless asked, and refuses a project the thread doesn't link", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');

    await manager.unlinkProject(ID, repoB, false);
    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
    await expect(manager.unlinkProject(ID, repoB, false)).rejects.toThrow("doesn't work in b");
  });

  it("says it kept a branch it was asked to delete", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    fs.rmSync(linked.path, { recursive: true });
    await manager.unlinkProject(ID, repoB, true);
    expect(manager.takeKeptBranches()).toEqual([{ branch: 'feat', repoPath: repoB, reason: 'unmerged' }]);
  });

  it("keeps the project's other worktrees whose folders are away, as the sweep does", async () => {
    const mine = path.join(tmp, 'usb', 'mine');
    git(repoB, 'worktree', 'add', '-q', '-b', 'mine', mine);
    fs.renameSync(path.join(tmp, 'usb'), path.join(tmp, 'unplugged'));
    const manager = new WorktreeManager();
    await linkedThread(manager);

    await manager.unlinkProject(ID, repoB, true);
    expect(worktreesOf(repoB)).not.toContain(ID);

    const again = await manager.createLink(ID, { repoPath: repoB, branchName: 'feat' });
    fs.rmSync(again.path, { recursive: true, force: true });
    expect(await manager.cleanupOrphanLinks()).toBe(1);
    expect(worktreesOf(repoB)).not.toContain(ID);

    fs.renameSync(path.join(tmp, 'unplugged'), path.join(tmp, 'usb'));
    expect(git(mine, 'symbolic-ref', '--short', 'HEAD')).toBe('mine');
  });

  it("puts the worktree in the trash when the project's own folder is gone, as nothing could check it", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    fs.writeFileSync(path.join(linked.path, 'mine.txt'), 'mine');
    fs.renameSync(repoB, `${repoB}-moved`);

    expect(await manager.unlinkProject(ID, repoB, true)).toEqual(linked);

    expect(manager.getWorktree(ID)?.linked).toBeUndefined();
    expect(readManifest()[ID]).not.toHaveProperty('linked');
    // Not as a thread that is gone: this one isn't.
    const [{ path: files, ...told }, ...more] = inTrash(manager);
    expect([told, more]).toEqual([{ name: 'feat', repoPath: repoB, linked: true }, []]);
    expect(fs.readFileSync(path.join(files!, 'mine.txt'), 'utf8')).toBe('mine');
  });

  it('removes the worktree of a bare repository, which has no .git folder, and its branch', async () => {
    const bare = path.join(tmp, 'bare.git');
    git(tmp, 'clone', '-q', '--bare', repoB, bare);
    const manager = new WorktreeManager();
    await manager.create({ repoPath: repoA, branchName: 'feat', id: ID });
    const { path: linked } = await manager.createLink(ID, { repoPath: bare, branchName: 'feat' });

    await manager.unlinkProject(ID, bare, true);

    expect(fs.existsSync(linked)).toBe(false);
    expect(worktreesOf(bare)).not.toContain(ID);
    expect(git(bare, 'branch', '--list', 'feat')).toBe('');
    expect(inTrash(manager)).toEqual([]);
  });

  it("puts the worktree in the trash when only the project's .git is gone, inside another repository or not", async () => {
    // Git in the folder above answers for it, knowing nothing of the worktree.
    git(tmp, 'init', '-q');
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    fs.writeFileSync(path.join(linked.path, 'mine.txt'), 'mine');
    fs.renameSync(path.join(repoB, '.git'), path.join(tmp, 'git-off'));

    await manager.unlinkProject(ID, repoB, true);

    expect(fs.readFileSync(path.join(inTrash(manager)[0].path!, 'mine.txt'), 'utf8')).toBe('mine');
  });

  it("moves nothing when git can't read the project", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    fs.writeFileSync(path.join(linked.path, 'mine.txt'), 'mine');
    fs.renameSync(path.join(repoB, '.git', 'HEAD'), path.join(tmp, 'HEAD'));

    await expect(manager.unlinkProject(ID, repoB, true)).rejects.toThrow("Git can't read");
    expect(fs.readFileSync(path.join(linked.path, 'mine.txt'), 'utf8')).toBe('mine');
    expect(manager.getWorktree(ID)?.linked).toEqual([linked]);

    fs.renameSync(path.join(tmp, 'HEAD'), path.join(repoB, '.git', 'HEAD'));
    await manager.unlinkProject(ID, repoB, true);
    expect(fs.existsSync(linked.path)).toBe(false);
  });

  // Git on Windows is reported to delete what a junction points to.
  it('deletes no files a junction in the worktrees leads to, when they are deleted in place', async () => {
    const shared = path.join(tmp, 'shared');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'keep.txt'), 'keep');
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager);
    // A junction on Windows, a symlink elsewhere.
    for (const cwd of [thread.path, linked.path]) fs.symlinkSync(shared, path.join(cwd, 'node_modules'), 'junction');
    // Nothing can be moved aside, as with a file held open on Windows.
    fs.writeFileSync(path.join(root, '.removing'), '');

    await manager.remove(ID, true);

    expect(fs.existsSync(thread.path)).toBe(false);
    expect(fs.existsSync(linked.path)).toBe(false);
    expect(fs.readFileSync(path.join(shared, 'keep.txt'), 'utf8')).toBe('keep');
    expect(worktreesOf(repoA)).not.toContain(ID);
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(readManifest()).not.toHaveProperty(ID);
  });

  // Unlocked, a prune while its drive is away would make git forget it.
  it('leaves a worktree outside the data folder locked when it cannot be removed', async () => {
    const drive = path.join(tmp, 'dev-drive');
    fs.mkdirSync(drive);
    const manager = new WorktreeManager(() => drive);
    const { linked } = await linkedThread(manager);
    expect(worktreesOf(repoB)).toMatch(/^locked/m);
    // Nothing can be moved aside, as with a file held open on Windows.
    fs.writeFileSync(path.join(drive, '.removing'), '');

    await expect(manager.unlinkProject(ID, repoB, false)).rejects.toThrow('still in use');
    expect(fs.existsSync(linked.path)).toBe(true);
    expect(worktreesOf(repoB)).toMatch(/^locked/m);
  });

  it('can link the same project again afterwards', async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    await manager.unlinkProject(ID, repoB, false);
    const again = await manager.createLink(ID, { repoPath: repoB, branchName: 'feat', useExisting: true });
    expect(git(again.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat');
  });
});

describe('a linked worktree that cannot be removed at once', () => {
  it('keeps the thread hidden until the sweep finishes it, branch and all', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    // B's git can't be read while the thread is deleted.
    fs.renameSync(path.join(repoB, '.git'), path.join(repoB, '.git-off'));

    await manager.remove(ID, true);

    await vi.waitFor(() => expect(readManifest()[ID]).toMatchObject({
      pendingRemoval: true,
      linked: [expect.objectContaining({ path: linked.path, pendingRemoval: true, pendingBranchDelete: true })],
    }), { timeout: 20_000 });
    expect(await new WorktreeManager().getWorktreeOrManifest(ID)).toBeUndefined();
    // The thread's own folder is deleted in the background meanwhile.
    await vi.waitFor(() => expect(readManifest()[ID].removingPath).toBeUndefined(), { timeout: 20_000 });

    fs.renameSync(path.join(repoB, '.git-off'), path.join(repoB, '.git'));
    expect(await manager.processPendingRemovals()).toBe(1);

    expect(readManifest()[ID]).toBeUndefined();
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
  });

  it("keeps its unmerged branch when its drive was away as the thread was deleted, as nobody could check it", async () => {
    const drive = path.join(tmp, 'drive');
    fs.mkdirSync(drive);
    const manager = new WorktreeManager(() => path.join(drive, 'wt'));
    fs.mkdirSync(path.join(drive, 'wt'));
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    fs.renameSync(drive, `${drive}-away`);
    await manager.remove(ID, true);

    fs.renameSync(`${drive}-away`, drive);
    expect(await manager.processPendingRemovals()).toBe(1);

    expect(fs.existsSync(linked.path)).toBe(false);
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
    expect(manager.takeKeptBranches()).toContainEqual({ branch: 'feat', repoPath: repoB, reason: 'unmerged' });
  });

  it('keeps the unmerged branch of one whose folder was deleted, and says so', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    fs.rmSync(linked.path, { recursive: true });

    expect(await manager.remove(ID, true)).toEqual([{ branch: 'feat', repoPath: repoB, reason: 'unmerged' }]);
    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
  });

  it('deletes the branch it was on when the thread was deleted, however late git lets go of the worktree', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    vi.spyOn(manager as unknown as { forgetWorktree(): Promise<boolean> }, 'forgetWorktree').mockRejectedValueOnce(new Error('locked'));
    await manager.remove(ID, true);
    await manager.backgroundRemovalsDone();
    expect(fs.existsSync(linked.path)).toBe(false);

    await manager.processPendingRemovals();

    expect(readManifest()[ID]).toBeUndefined();
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
  });
});

describe('the sweep with linked projects', () => {
  it('drops a linked worktree whose folder is gone, and frees its branch', async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    fs.rmSync(linked.path, { recursive: true, force: true });

    expect(await manager.cleanupOrphanLinks()).toBe(1);

    expect(readManifest()[ID].linked).toBeUndefined();
    expect(manager.getWorktree(ID)?.linked).toBeUndefined();
    expect(worktreesOf(repoB)).not.toContain(ID);
    // The branch can be checked out again.
    git(repoB, 'switch', '-q', 'feat');
  });

  it('keeps a linked worktree that is there', async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    expect(await manager.cleanupOrphanLinks()).toBe(0);
    expect(readManifest()[ID].linked).toHaveLength(1);
  });

  it('keeps a linked worktree when the data folder is reached through a junction', async () => {
    const link = path.join(tmp, 'link');
    fs.mkdirSync(path.join(tmp, 'userData'));
    fs.symlinkSync(path.join(tmp, 'userData'), link, 'junction');
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? link : path.join(tmp, name)));
    const { linked } = await linkedThread(new WorktreeManager());
    fs.writeFileSync(path.join(linked.path, 'work.txt'), 'uncommitted');

    const restarted = new WorktreeManager();
    expect(await restarted.cleanupOrphanLinks()).toBe(0);
    expect(await restarted.sweepStaleWorktrees()).toBe(0);

    expect(fs.existsSync(path.join(linked.path, 'work.txt'))).toBe(true);
    expect((await restarted.list(repoA))[0].linked?.map((l) => l.path)).toEqual([linked.path]);
  });

  it("puts an orphaned thread's linked worktree in the trash with it", async () => {
    const manager = new WorktreeManager();
    const { thread, linked } = await linkedThread(manager);
    fs.rmSync(thread.path, { recursive: true, force: true });

    expect(await manager.cleanupOrphans(repoA)).toBe(1);

    expect(readManifest()[ID]).toBeUndefined();
    expect(fs.existsSync(linked.path)).toBe(false);
    expect(fs.readdirSync(path.join(root, '.trash')).some((name) => name.endsWith(`${hash(repoB)}-${ID}`))).toBe(true);
    // The thread is gone, so it is told as that.
    expect(inTrash(manager)).toEqual([expect.not.objectContaining({ linked: true })]);
    expect(worktreesOf(repoB)).not.toContain(ID);
  });

  it("keeps the linked worktree's folder through the unknown-folder scan", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager);
    await manager.sweepStaleWorktrees();
    expect(fs.existsSync(linked.path)).toBe(true);
    expect(readManifest()[ID].linked).toHaveLength(1);
  });
});

describe('a linked worktree Grove Bench stopped while making', () => {
  /** A thread whose link to B was cut off: its folder has only some files,
   *  and git hadn't written the index yet. */
  async function cutOffLink(files: Record<string, string> = {}) {
    for (const name of ['one.txt', 'two.txt']) fs.writeFileSync(path.join(repoB, name), name);
    git(repoB, 'add', '.');
    git(repoB, 'commit', '-q', '-m', 'files');
    const { linked } = await linkedThread(new WorktreeManager());
    const manifest = readManifest();
    (manifest[ID].linked as Record<string, unknown>[])[0].making = true;
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    fs.rmSync(path.join(path.resolve(linked.path, git(linked.path, 'rev-parse', '--git-dir')), 'index'));
    fs.rmSync(path.join(linked.path, 'two.txt'));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(linked.path, name), text);
    return { linked, manager: new WorktreeManager() };
  }

  it('is written down before git makes it', async () => {
    const seen = path.join(tmp, 'seen.json');
    const slashed = (p: string) => p.split(path.sep).join('/');
    fs.writeFileSync(path.join(repoB, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ncp '${slashed(path.join(root, 'manifest.json'))}' '${slashed(seen)}'\n`, { mode: 0o755 });
    const { linked } = await linkedThread(new WorktreeManager());
    const during = (JSON.parse(fs.readFileSync(seen, 'utf8')) as Record<string, { linked?: unknown[] }>)[ID].linked;
    expect(during).toEqual([expect.objectContaining({ ...linked, making: true })]);
    expect(readManifest()[ID].linked).toEqual([expect.not.objectContaining({ making: true })]);
  });

  it("isn't one of the thread's, and the sweep clears it away with its branch", async () => {
    const { linked, manager } = await cutOffLink();
    expect((await manager.getWorktreeOrManifest(ID))?.linked).toBeUndefined();
    await expect(manager.unlinkProject(ID, repoB, false)).rejects.toThrow("doesn't work in b");

    expect(await manager.sweepStaleWorktrees()).toBe(1);
    expect(fs.existsSync(linked.path)).toBe(false);
    expect(worktreesOf(repoB)).not.toContain(ID);
    expect(git(repoB, 'branch', '--list', 'feat')).toBe('');
    expect(readManifest()[ID].linked).toBeUndefined();
  });

  it('is cleared away when the project is added again, and made afresh', async () => {
    const { linked, manager } = await cutOffLink();
    manager.register((await manager.list(repoA))[0]);
    expect(await manager.clearHalfMadeLinks(ID)).toBe(1);
    expect(await manager.createLink(ID, { repoPath: repoB, branchName: 'feat' })).toEqual(linked);
    expect(fs.readdirSync(linked.path).sort()).toEqual(['.git', 'one.txt', 'two.txt']);
  });

  it("goes to the trash when it holds something git didn't check out, and its commits stay", async () => {
    const { linked, manager } = await cutOffLink({ 'one.txt': 'mine' });
    git(linked.path, 'commit', '-q', '--allow-empty', '-m', 'work in b');
    await manager.sweepStaleWorktrees();
    expect(fs.existsSync(linked.path)).toBe(false);
    const trash = path.join(root, '.trash');
    const [moved] = fs.readdirSync(trash);
    expect(fs.readFileSync(path.join(trash, moved, 'one.txt'), 'utf8')).toBe('mine');
    expect(inTrash(manager)).toEqual([expect.objectContaining({ repoPath: repoB, linked: true })]);
    expect(git(repoB, 'log', '-1', '--format=%s', 'feat')).toBe('work in b');
  });

  it('waits while its project is away', async () => {
    const { linked, manager } = await cutOffLink();
    fs.renameSync(repoB, `${repoB}-moved`);
    await manager.sweepStaleWorktrees();
    expect(fs.existsSync(path.join(linked.path, 'one.txt'))).toBe(true);
    expect(readManifest()[ID].linked).toHaveLength(1);
  });

  it("leaves no record when git refuses, nor touches a branch or folder that isn't Grove's", async () => {
    git(repoB, 'branch', 'feat');
    const manager = new WorktreeManager();
    await expect(linkedThread(manager)).rejects.toThrow('already exists');
    expect(git(repoB, 'branch', '--list', 'feat')).toContain('feat');
    const there = path.join(root, hash(repoB), ID);
    fs.mkdirSync(there, { recursive: true });
    fs.writeFileSync(path.join(there, 'mine.txt'), 'mine');
    await expect(manager.createLink(ID, { repoPath: repoB, branchName: 'feat', useExisting: true })).rejects.toThrow('already exists');
    expect(fs.readFileSync(path.join(there, 'mine.txt'), 'utf8')).toBe('mine');
    expect(readManifest()[ID].linked).toBeUndefined();
  });
});

describe('linked projects: what the review found', () => {
  it("renames the linked branch when the linked worktree's folder is gone", async () => {
    const manager = new WorktreeManager();
    const { linked } = await linkedThread(manager, 'grove/a1b2c3d4');
    fs.rmSync(linked.path, { recursive: true, force: true });

    await manager.renameBranch(ID, 'fix-login');

    expect(git(repoB, 'branch', '--list', 'fix-login')).toContain('fix-login');
    expect(manager.getWorktree(ID)?.linked?.[0].branch).toBe('fix-login');
  });

  it("refuses to link on a branch name the thread no longer has, and links after a rename on the new one", async () => {
    const manager = new WorktreeManager();
    await manager.create({ repoPath: repoA, branchName: 'grove/a1b2c3d4', id: ID });
    await manager.renameBranch(ID, 'fix-login');

    await expect(manager.createLink(ID, { repoPath: repoB, branchName: 'grove/a1b2c3d4' })).rejects.toBeInstanceOf(ThreadBranchMovedError);
    expect(worktreesOf(repoB)).not.toContain(ID);
    const linked = await manager.createLink(ID, { repoPath: repoB, branchName: 'fix-login' });
    expect(git(linked.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix-login');
  });

  it('leaves a linked worktree alone while the drive its folder is on is away, in the sweep and on unlink', async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    // As if it were in Settings > Git's folder on a drive not connected now.
    const away = path.join(tmp, 'away-drive', hash(repoB), ID);
    const manifest = readManifest();
    (manifest[ID].linked as Array<{ path: string }>)[0].path = away;
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    const fresh = new WorktreeManager();

    expect(await fresh.cleanupOrphanLinks()).toBe(0);
    expect(readManifest()[ID].linked).toEqual([expect.objectContaining({ path: away })]);
    await fresh.getWorktreeOrManifest(ID);
    await expect(fresh.unlinkProject(ID, repoB, false)).rejects.toThrow("which isn't there. Connect its drive and try again.");
    expect(readManifest()[ID].linked).toHaveLength(1);
  });

  it("purges the trash of a folder only a linked worktree is in", async () => {
    const manager = new WorktreeManager();
    await linkedThread(manager);
    // The link's worktree is in another folder (a setting since changed).
    const elsewhere = path.join(tmp, 'elsewhere');
    const manifest = readManifest();
    (manifest[ID].linked as Array<{ path: string }>)[0].path = path.join(elsewhere, hash(repoB), ID);
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    const old = Date.now() - TRASH_RETENTION_MS - 1000;
    const trashed = path.join(elsewhere, '.trash', `${old}-${hash(repoB)}-${ID}`);
    fs.mkdirSync(trashed, { recursive: true });

    expect(await new WorktreeManager().purgeTrash()).toBe(1);
    expect(fs.existsSync(trashed)).toBe(false);
  });
});
