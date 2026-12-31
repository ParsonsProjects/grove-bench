/**
 * skillMissing against real git: what a thread's new worktree would hold,
 * from the local base branch, origin's, or files copied in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { app } from 'electron';

vi.mock('./adapters/index.js', () => ({
  adapterRegistry: { get: vi.fn(), getDefault: vi.fn(() => ({ generateSettings: undefined })) },
}));
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('./real-folders.js', async (original) => {
  const real = await original<typeof import('./real-folders.js')>();
  return { ...real, sameCase: vi.fn(real.sameCase) };
});

import { sameCase } from './real-folders.js';
import { skillMissing } from './skill-check.js';
import { CLAUDE_SKILL_DIRS, SHARED_SKILL_DIRS, skillLinkContent, skillLinkTarget } from './skills.js';
import { getSettings, resetSettingsCache, saveSettings } from './settings.js';
import { WorktreeManager } from './worktree-manager.js';

// Real git is slow to start on Windows.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let tmp: string;
let home: string;
let repo: string;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const manifest = (name: string) => `---\nname: ${name}\ndescription: d\n---\n\nDo it.\n`;
function write(root: string, file: string, content: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}
function commitAll(cwd: string, message = 'change') {
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message);
}
const check = (skill: string, opts: { start?: 'new' | 'folder'; fromFile?: boolean } = {}, dirs = CLAUDE_SKILL_DIRS) =>
  skillMissing(dirs, { repoPath: repo, skill, start: 'new', fromFile: true, ...opts });

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-skill-check-')));
  home = path.join(tmp, 'home');
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(tmp, 'userData'));
  fs.mkdirSync(repo);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  resetSettingsCache();
  vi.mocked(app.getPath).mockImplementation((name: string) => path.join(tmp, name));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  // Settings a user may have that change what git prints.
  git(repo, 'config', 'color.ui', 'always');
  git(repo, 'config', 'grep.lineNumber', 'true');
  write(repo, 'README.md', 'x\n');
  commitAll(repo);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(sameCase).mockReset();
  resetSettingsCache();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

describe('skillMissing', () => {
  it("says a skill that isn't committed is missing from a new branch, and there in the project folder", async () => {
    write(repo, '.claude/skills/committed/SKILL.md', manifest('committed'));
    commitAll(repo);
    write(repo, '.claude/skills/triage/SKILL.md', manifest('triage'));
    expect(await check('triage')).toEqual({ why: 'base', base: 'main' });
    expect(await check('triage', { start: 'folder' })).toBeNull();
    commitAll(repo);
    expect(await check('triage')).toBeNull();
  });

  it('goes by the base branch, not the one the project folder has checked out', async () => {
    git(repo, 'checkout', '-q', '-b', 'feat');
    write(repo, '.agents/skills/triage/SKILL.md', manifest('triage'));
    commitAll(repo);
    expect(await check('triage')).toEqual({ why: 'base', base: 'main' });
    // One the user set as the project's base has it.
    saveSettings({ ...getSettings(), projectSettings: { [repo]: { baseBranch: 'feat' } } });
    expect(await check('triage')).toBeNull();
    // And from main, one the base has counts though the folder hasn't.
    git(repo, 'checkout', '-q', 'main');
    expect(await check('triage')).toBeNull();
  });

  it('finds a skill by the name in its file, whatever its folder', async () => {
    write(repo, '.claude/skills/one/SKILL.md', manifest('"triage"'));
    write(repo, '.claude/skills/bare/SKILL.md', 'No frontmatter.\n');
    commitAll(repo);
    expect(await check('triage')).toBeNull();
    expect(await check('bare')).toBeNull();
    expect(await check('one')).toEqual({ why: 'gone' });
  });

  it("counts a link by the shared skill it stands for", async () => {
    write(repo, '.agents/skills/triage/SKILL.md', manifest('triage'));
    write(repo, '.claude/skills/triage/SKILL.md', skillLinkContent(manifest('triage'), 'triage', skillLinkTarget('project', 'triage')));
    git(repo, 'add', '.claude');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'only the link');
    expect(await check('triage')).toEqual({ why: 'base', base: 'main' });
    commitAll(repo);
    expect(await check('triage')).toBeNull();
    expect(await check('triage', {}, SHARED_SKILL_DIRS)).toBeNull();
  });

  it("finds a skill merged on origin since the last fetch, as a new thread fetches first", async () => {
    const other = path.join(tmp, 'other');
    const bare = path.join(tmp, 'bare.git');
    write(repo, '.claude/skills/committed/SKILL.md', manifest('committed'));
    commitAll(repo);
    git(tmp, 'clone', '-q', '--bare', repo, bare);
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'fetch', '-q', 'origin');
    git(tmp, 'clone', '-q', bare, other);
    write(repo, '.claude/skills/triage/SKILL.md', manifest('triage'));
    expect(await check('triage')).toEqual({ why: 'base', base: 'main' });
    write(other, '.claude/skills/triage/SKILL.md', manifest('triage'));
    commitAll(other);
    git(other, 'push', '-q', 'origin', 'HEAD:main');
    expect(await check('triage')).toBeNull();

    // A local main with commits of its own is what the thread starts from.
    write(repo, 'README.md', 'y\n');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'local');
    expect(await check('triage')).toEqual({ why: 'base', base: 'main' });
  });

  it("counts one Claude Code reads from the project folder, as the worktree has no skills folder of its own", async () => {
    write(repo, '.gitignore', '.claude/\n');
    commitAll(repo);
    write(repo, '.claude/skills/mine/SKILL.md', manifest('mine'));
    write(repo, '.agents/skills/shared/SKILL.md', manifest('shared'));
    expect(await check('mine')).toBeNull();
    // Its link would be read there too, but not the skill it stands for.
    write(repo, '.claude/skills/shared/SKILL.md', skillLinkContent(manifest('shared'), 'shared', skillLinkTarget('project', 'shared')));
    expect(await check('shared')).toEqual({ why: 'base', base: 'main' });
    // An agent that reads only the worktree's.
    write(repo, '.other/skills/theirs/SKILL.md', manifest('theirs'));
    expect(await check('theirs', {}, { project: [path.join('.other', 'skills')], user: [] })).toEqual({ why: 'base', base: 'main' });
    // Files copied there make the folder, and so does Grove's link to a
    // shared skill the base branch has.
    write(repo, '.claude/skills/copied/SKILL.md', manifest('copied'));
    saveSettings({ ...getSettings(), projectSettings: { [repo]: { copyFiles: ['.claude/skills/copied/SKILL.md'] } } });
    expect(await check('mine')).toEqual({ why: 'base', base: 'main' });
    saveSettings({ ...getSettings(), projectSettings: {} });
    expect(await check('mine')).toBeNull();
    commitAll(repo);
    expect(await check('mine')).toEqual({ why: 'base', base: 'main' });
  });

  it('takes a name only from the frontmatter, wherever it is written there', async () => {
    write(repo, '.claude/skills/ci/SKILL.md', '---\ndescription: d\n---\n\nWrite this:\n\nname: Build\n');
    write(repo, '.claude/skills/folder/SKILL.md', '---\nname:\n  triage\ndescription: d\n---\n\nDo it.\n');
    commitAll(repo);
    expect(await check('ci')).toBeNull();
    expect(await check('triage')).toBeNull();
  });

  it("finds a skill whatever the case its file and folders were committed in, on Windows", async () => {
    write(repo, '.claude/skills/triage/SKILL.md', manifest('triage'));
    const blob = git(repo, 'hash-object', '-w', '.claude/skills/triage/SKILL.md');
    const commitAs = (file: string) => {
      git(repo, 'rm', '-rq', '--cached', '--ignore-unmatch', '.Claude', '.claude');
      git(repo, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},${file}`);
      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', file);
    };
    vi.mocked(sameCase).mockImplementation((name) => name.toLowerCase());
    for (const file of ['.claude/skills/triage/skill.md', '.Claude/Skills/triage/SKILL.md']) {
      commitAs(file);
      expect(await check('triage')).toBeNull();
    }
  });

  it('counts one the user has copied into each new worktree', async () => {
    write(repo, '.claude/skills/mine/SKILL.md', manifest('mine'));
    saveSettings({ ...getSettings(), projectSettings: { [repo]: { copyFiles: ['.claude/skills/mine/SKILL.md'] } } });
    expect(await check('mine')).toBeNull();
  });

  it('agrees with the worktree a thread gets', async () => {
    write(repo, '.claude/skills/in/SKILL.md', manifest('in'));
    commitAll(repo);
    write(repo, '.claude/skills/out/SKILL.md', manifest('out'));
    const { path: worktree } = await new WorktreeManager().create({ repoPath: repo, branchName: 'n1', baseBranch: 'main', id: 'b1' });
    for (const skill of ['in', 'out']) {
      expect(await check(skill) === null).toBe(fs.existsSync(path.join(worktree, '.claude', 'skills', skill, 'SKILL.md')));
    }
  });

  it("says one is gone only when it was a file: a plugin's skill has none to find", async () => {
    for (const start of ['new', 'folder'] as const) {
      expect(await check('deleted', { start })).toEqual({ why: 'gone' });
      expect(await check('review', { start, fromFile: false })).toBeNull();
    }
  });

  it("finds the user's own skills in every start, shared ones too", async () => {
    write(home, '.claude/skills/own/SKILL.md', manifest('own'));
    write(home, '.agents/skills/shared/SKILL.md', manifest('shared'));
    for (const start of ['new', 'folder'] as const) {
      expect(await check('own', { start })).toBeNull();
      expect(await check('shared', { start })).toBeNull();
    }
  });

  it("lets a run go ahead when it can't tell", async () => {
    // A link in the base branch may lead to the skill (made as an index
    // entry: Windows needs rights to make one on disk).
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: '../elsewhere/skills', encoding: 'utf8' }).trim();
    git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},.claude/skills`);
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'link');
    write(repo, '.agents/skills/triage/SKILL.md', manifest('triage'));
    expect(await check('triage')).toBeNull();
    // Folders that can't be read are told by an error, which the window
    // takes for "can't tell".
    vi.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('locked'), { code: 'EBUSY' }));
    await expect(check('triage')).rejects.toThrow("can't be read just now");
  });
});
