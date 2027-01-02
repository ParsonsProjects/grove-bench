import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const manager = vi.hoisted(() => ({
  getWorktreeOrManifest: vi.fn(), listRepos: vi.fn(), createLink: vi.fn(), copyConfigFiles: vi.fn(async () => {}), getWorktree: vi.fn(),
  clearHalfMadeLinks: vi.fn(async () => 0), saveSettingUp: vi.fn(async (_id: string, _what: string[], _underway: boolean) => {}),
}));
const install = vi.hoisted(() => vi.fn());
vi.mock('./deps-install.js', () => ({ detectPackageManager: async () => 'npm', installDependencies: install }));
const setup = vi.hoisted(() => vi.fn());
vi.mock('./setup-command.js', async (original) => ({ ...await original<typeof import('./setup-command.js')>(), runSetupCommand: setup }));
/** Branches checked out in the other project. */
const held = vi.hoisted(() => new Map<string, string>());
vi.mock('./project-path.js', () => ({ projectKind: async () => 'git' }));
vi.mock('./git.js', () => ({ getDefaultBranch: async () => 'main', worktreeBranches: async () => held }));
const findBranch = vi.hoisted(() => vi.fn(async (_repo: string, branch: string): Promise<{ exists: boolean; notice?: string }> => ({ exists: held.has(branch) })));
const checkLinkedBranch = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./new-branch.js', () => ({ findBranch, checkLinkedBranch }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./worktree-manager.js', () => ({ worktreeManager: manager, ThreadBranchMovedError: class extends Error {} }));
vi.mock('./app-state.js', () => ({ listProjects: (repos: string[]) => repos }));
const own = vi.hoisted((): { projectSettings: Record<string, { setupCommand?: string }> } => ({ projectSettings: {} }));
vi.mock('./settings.js', () => ({ getSettings: () => ({ autoInstallDeps: true, ...own }) }));

const { closeLinking, isLinking, linkProject, linksUnderway, otherGitProjects, stopAllLinking, stopLinking } = await import('./link-project.js');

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

it("doesn't wait long for a project whose drive is away", async () => {
  thread();
  const access = vi.spyOn(fs, 'access').mockImplementation((p) => (String(p).includes('sub') ? new Promise(() => {}) : Promise.resolve()));
  try {
    const names = (list: string[] | null) => list?.map((p) => path.basename(p));
    expect(names(await otherGitProjects('t'))).not.toContain('sub');
    // Asked about an edit there: it counts.
    expect(names(await otherGitProjects('t', { unsure: true }))).toContain('sub');
    // One look for both, as each that hangs keeps a thread of the pool.
    expect(access.mock.calls.filter(([p]) => String(p).includes('sub'))).toHaveLength(1);
  } finally {
    access.mockRestore();
  }
});

describe('linkProject', () => {
  const open = () => ({ id: 't', path: '/wt/t', branch: 'feat', repoPath: path.join(root, 'app'), createdAt: 0 });
  let api: string;
  beforeEach(async () => {
    api = path.join(root, 'api');
    await fs.writeFile(path.join(api, 'package.json'), '{}');
    // Its worktree: any folder will do.
    manager.createLink.mockReset().mockResolvedValue({ repoPath: api, path: api, branch: 'feat' });
    manager.getWorktree.mockReturnValue({ linked: [{ repoPath: api, path: api, branch: 'feat' }] });
    install.mockReset().mockResolvedValue(undefined);
    setup.mockReset().mockResolvedValue({ leftRunning: false });
    own.projectSettings = {};
  });

  it("runs the project's setup command after its install, also one that failed, and says all that didn't work", async () => {
    await linkProject(open(), api);
    expect(setup).not.toHaveBeenCalled();

    own.projectSettings = { [api]: { setupCommand: 'make' } };
    install.mockRejectedValue(new Error('no network'));
    setup.mockRejectedValue(new Error('failed with exit code 2.'));
    const { warning } = await linkProject(open(), api);
    expect(setup).toHaveBeenCalledWith('make', api, expect.any(AbortSignal), expect.any(AbortSignal));
    // Noted while it lasts, so a crash meanwhile can be said.
    expect(manager.saveSettingUp.mock.calls.slice(-2)).toEqual([['t', ['api'], true], ['t', ['api'], false]]);
    expect(manager.saveSettingUp.mock.invocationCallOrder.at(-2)).toBeLessThan(install.mock.invocationCallOrder.at(-1)!);
    expect(warning).toMatch(/npm install failed in api.*no network\n\napi's setup command failed with exit code 2\.$/s);
  });

  it("says when origin may have commits on the branch that its worktree lacks", async () => {
    findBranch.mockResolvedValueOnce({ exists: false, notice: "Couldn't ask origin" });
    expect((await linkProject(open(), api)).warning).toBe("Couldn't ask origin");
  });

  it("makes nothing in a project that can't have the branch, and says why", async () => {
    checkLinkedBranch.mockRejectedValueOnce(new Error('api has a tag "feat"'));
    await expect(linkProject(open(), api)).rejects.toThrow('api has a tag "feat"');
    expect(checkLinkedBranch).toHaveBeenLastCalledWith(api, 'api', 'feat', { exists: false, base: 'main' });
    expect(manager.createLink).not.toHaveBeenCalled();
  });

  it('makes one link for two that ask at once', async () => {
    const [one, two] = [linkProject(open(), api), linkProject(open(), api)];
    expect(isLinking('t', api)).toBe(true);
    expect(await one).toBe(await two);
    expect(manager.createLink).toHaveBeenCalledTimes(1);
    expect(isLinking('t', api)).toBe(false);
  });

  it('first clears away one that was cut off, whose worktree holds the branch', async () => {
    held.set('feat', '/wt/half-made');
    manager.clearHalfMadeLinks.mockImplementationOnce(async () => { held.clear(); return 1; });
    try {
      expect((await linkProject(open(), api)).link.repoPath).toBe(api);
    } finally {
      held.clear();
    }
  });

  it("takes a repository that isn't one of the projects only when told to", async () => {
    manager.listRepos.mockResolvedValue([path.join(root, 'app')]);
    await expect(linkProject(open(), api)).rejects.toThrow("isn't one of your projects");
    expect((await linkProject(open(), api, { anyRepo: true })).link.repoPath).toBe(api);
  });

  it('stops every link being made as Grove Bench quits, and waits for their setup commands', async () => {
    own.projectSettings = { [api]: { setupCommand: 'make' } };
    let ended = false;
    setup.mockImplementation((_command: string, _dir: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => setTimeout(() => { ended = true; reject(signal.reason as Error); }, 5));
    }));
    const made = expect(linkProject(open(), api)).rejects.toThrow('Grove Bench closed');
    await vi.waitFor(() => expect(setup).toHaveBeenCalled());
    expect(linksUnderway()).toEqual([{ threadId: 't', project: 'api' }]);
    // What its worktree lacks is for the thread's next agent to hear.
    expect(await stopAllLinking()).toEqual([{ threadId: 't', link: expect.objectContaining({ repoPath: api }) }]);
    expect(ended).toBe(true);
    await made;
    expect(linksUnderway()).toEqual([]);
  });

  it('gives a quit no project whose worktree was not made', async () => {
    manager.createLink.mockRejectedValueOnce(new Error('disk full'));
    const made = expect(linkProject(open(), api)).rejects.toThrow('disk full');
    expect(await stopAllLinking()).toEqual([]);
    await made;
  });

  it('stops the setup when the thread is deleted, and waits for it', async () => {
    let ended = false;
    install.mockImplementation((_dir: string, _manager: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => setTimeout(() => { ended = true; reject(signal.reason as Error); }, 5));
    }));
    const made = expect(linkProject(open(), api)).rejects.toThrow('The thread was deleted');
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
    await stopLinking('t');
    expect(ended).toBe(true);
    await made;
    await stopLinking('t');
  });

  it('cuts the setup short when the thread is closed, waits for it, and keeps the project with what it lacks', async () => {
    own.projectSettings = { [api]: { setupCommand: 'make' } };
    let ended = false;
    install.mockImplementation((_dir: string, _manager: string, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => setTimeout(() => { ended = true; reject(signal.reason as Error); }, 5));
    }));
    setup.mockImplementation(async (_command: string, _dir: string, _signal: AbortSignal, closed?: AbortSignal) => {
      if (closed?.aborted) throw new Error("wasn't run, as the thread was closed.");
      return { leftRunning: false };
    });
    const made = linkProject(open(), api);
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
    await closeLinking('t');
    expect(ended).toBe(true);
    const { link, warning } = await made;
    expect(link.repoPath).toBe(api);
    expect(warning).toMatch(/npm install failed in api.*stopped when the thread was closed\.\n\napi's setup command wasn't run/s);
  });
});
