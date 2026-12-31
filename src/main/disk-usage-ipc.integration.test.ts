/** Measuring a thread's worktree and freeing space in it, from the IPC
 *  handlers down to real git and a real folder. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const { live, settingUp, terminals, current } = vi.hoisted(() => {
  const current: { manager: unknown } = { manager: null };
  return { live: new Set<string>(), settingUp: new Set<string>(), terminals: new Set<string>(), current };
});

// A new manager for each test: one keeps the manifest it has read.
vi.mock('./worktree-manager.js', async (original) => ({
  ...await original<typeof import('./worktree-manager.js')>(),
  get worktreeManager() { return current.manager; },
}));
vi.mock('./agent-session.js', () => ({ sessionManager: { isLive: (id: string) => live.has(id), hasPendingSetup: (id: string) => settingUp.has(id) } }));
vi.mock('./remove-tree.js', async (original) => {
  const real = await original<typeof import('./remove-tree.js')>();
  return { ...real, removeTree: vi.fn(real.removeTree) };
});
vi.mock('./terminal.js', () => ({ terminalManager: { isAlive: (id: string) => terminals.has(id) } }));
vi.mock('./preview.js', () => ({ previewManager: {} }));
vi.mock('./adapters/index.js', () => ({ adapterRegistry: { list: () => [], get: vi.fn(), getDefault: vi.fn(() => ({})) }, registerClaudeAccount: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { app, ipcMain } from 'electron';
import { IPC, type FreeSpaceResult, type ThreadDiskUsage } from '../shared/types.js';
import { registerHandlers } from './ipc.js';
import { removeTree } from './remove-tree.js';
import { resetSettingsCache } from './settings.js';
import { WorktreeManager } from './worktree-manager.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const ID = 'a1b2c3d4';
const SHARER = 'e5f6a7b8';
let tmp: string;
let root: string;
let wtPath: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const handler = (channel: string) => {
  const call = vi.mocked(ipcMain.handle).mock.calls.findLast(([c]) => c === channel);
  return (id: string) => (call![1] as (event: unknown, id: string) => Promise<unknown>)({}, id);
};
const usage = (id = ID) => handler(IPC.THREAD_DISK_USAGE)(id) as Promise<ThreadDiskUsage | null>;
const free = (id = ID) => handler(IPC.THREAD_FREE_SPACE)(id) as Promise<FreeSpaceResult>;

beforeEach(() => {
  live.clear();
  settingUp.clear();
  terminals.clear();
  current.manager = new WorktreeManager();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-free-')));
  const repo = path.join(tmp, 'repo');
  const userData = path.join(tmp, 'userData');
  resetSettingsCache();
  vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : path.join(tmp, name)));
  root = path.join(userData, 'worktrees');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  wtPath = path.join(root, crypto.createHash('sha256').update(repo).digest('hex').slice(0, 8), ID);
  git(repo, 'worktree', 'add', '-q', '-b', 'feat-a', wtPath);
  for (const [file, size] of [['node_modules/pkg/f', 2000], ['.env', 10], ['draft.txt', 20]] as const) {
    fs.mkdirSync(path.dirname(path.join(wtPath, file)), { recursive: true });
    fs.writeFileSync(path.join(wtPath, file), 'x'.repeat(size));
  }
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
    [ID]: { repoPath: repo, branch: 'feat-a', createdAt: 1 },
    // Another thread working in the first one's worktree, and one in the project folder.
    [SHARER]: { repoPath: repo, branch: 'feat-a', createdAt: 1, path: wtPath },
    direct: { repoPath: repo, branch: 'main', createdAt: 1, direct: true },
  }));
  registerHandlers();
});

afterEach(() => {
  vi.mocked(app.getPath).mockImplementation((name: string) => `/mock/${name}`);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('disk space of a thread', () => {
  it('deletes its packages and nothing else', async () => {
    const before = await usage();
    expect(before!.refilled).toEqual([{ path: 'node_modules', bytes: 2000 }]);

    expect(await free()).toEqual({ inUse: [], pending: [] });

    expect(fs.readdirSync(wtPath).sort()).toEqual(['.env', '.git', '.gitignore', 'draft.txt']);
    expect(git(wtPath, 'status', '--porcelain')).toBe('?? draft.txt');
    expect(await usage()).toEqual({ bytes: before!.bytes - 2000, refilled: [], partial: false, sharers: [SHARER] });
    // Moved there to be deleted, and gone.
    expect(fs.existsSync(path.join(root, '.removing'))).toBe(false);
  });

  it('refuses while the thread is open or being opened, and deletes nothing', async () => {
    live.add(ID);
    await expect(free()).rejects.toThrow('Close it first');
    live.clear();
    settingUp.add(ID);
    await expect(free()).rejects.toThrow('Close it first');
    settingUp.clear();
    // Its terminal can run without its agent.
    terminals.add(ID);
    await expect(free()).rejects.toThrow('Close it first');
    expect(fs.existsSync(path.join(wtPath, 'node_modules', 'pkg', 'f'))).toBe(true);
  });

  it('counts a worktree once, for the thread it was made for, and refuses while another works in it', async () => {
    expect(await usage(SHARER)).toBeNull();
    expect(await usage('direct')).toBeNull();
    live.add(SHARER);
    await expect(free()).rejects.toThrow('Another thread is open');
  });

  it('says which folder something is using, and leaves it whole', async () => {
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('busy'), { code: 'EPERM' }));
    try {
      expect(await free()).toEqual({ inUse: [{ path: 'node_modules' }], pending: [] });
    } finally {
      rename.mockRestore();
    }
    expect(fs.existsSync(path.join(wtPath, 'node_modules', 'pkg', 'f'))).toBe(true);
  });

  it('waits out a hold on the folder that ends', async () => {
    const real = fs.promises.rename;
    const rename = vi.spyOn(fs.promises, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EPERM' }))
      .mockImplementation(real);
    try {
      expect(await free()).toEqual({ inUse: [], pending: [] });
    } finally {
      rename.mockRestore();
    }
    expect(fs.existsSync(path.join(wtPath, 'node_modules'))).toBe(false);
  });

  it('says which folder was moved out but is still on disk', async () => {
    vi.mocked(removeTree).mockRejectedValueOnce(new Error('locked'));
    expect(await free()).toEqual({ inUse: [], pending: [{ path: 'node_modules' }] });
    expect(fs.readdirSync(path.join(root, '.removing'))).toHaveLength(1);
  });

  it("goes on past a linked worktree git can't read", async () => {
    const linked = path.join(root, 'linkhash', ID);
    fs.mkdirSync(linked, { recursive: true });
    fs.writeFileSync(path.join(linked, '.git'), 'gitdir: /gone');
    fs.writeFileSync(path.join(linked, 'f'), 'x'.repeat(500));
    const alone = await usage();
    const file = path.join(root, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest[ID].linked = [{ repoPath: path.join(tmp, 'gone'), path: linked, branch: 'feat-a' }];
    fs.writeFileSync(file, JSON.stringify(manifest));
    current.manager = new WorktreeManager();

    const both = await usage();
    expect(both).toMatchObject({ partial: true, refilled: [{ path: 'node_modules', bytes: 2000 }] });
    expect(both!.bytes).toBe(alone!.bytes + 500 + 'gitdir: /gone'.length);
    expect(await free()).toEqual({ inUse: [], pending: [] });
    expect(fs.existsSync(path.join(wtPath, 'node_modules'))).toBe(false);
  });
});
