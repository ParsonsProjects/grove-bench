import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const manager = vi.hoisted(() => ({ getWorktreeOrManifest: vi.fn(), listRepos: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./worktree-manager.js', () => ({ worktreeManager: manager, ThreadBranchMovedError: class extends Error {} }));
vi.mock('./app-state.js', () => ({ listProjects: (repos: string[]) => repos }));
vi.mock('./settings.js', () => ({ getSettings: () => ({}) }));

const { otherGitProjects } = await import('./link-project.js');

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'link-project-'));
  for (const dir of ['app/.git', 'api/.git', 'notes']) await fs.mkdir(path.join(root, dir), { recursive: true });
  // A project can itself be a worktree or a submodule, whose .git is a file.
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', '.git'), 'gitdir: ../x');
  manager.listRepos.mockResolvedValue(['app', 'api', 'notes', 'sub', 'gone'].map((name) => path.join(root, name)));
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const thread = (extra = {}) => manager.getWorktreeOrManifest.mockResolvedValue({ id: 't', repoPath: path.join(root, 'app'), ...extra });

it("lists the user's other git projects a thread could work in", async () => {
  thread();
  expect(await otherGitProjects('t')).toEqual([path.join(root, 'api'), path.join(root, 'sub')]);
});

it('has none for a thread that can link no project', async () => {
  thread({ direct: true });
  expect(await otherGitProjects('t')).toBeNull();
  thread({ direct: true, noGit: true });
  expect(await otherGitProjects('t')).toBeNull();
  manager.getWorktreeOrManifest.mockResolvedValue(undefined);
  expect(await otherGitProjects('t')).toBeNull();
});
