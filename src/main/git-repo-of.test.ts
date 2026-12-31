import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./link-project.js', () => ({ folderKey: (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)) }));

const { gitRepoOf, hasCommits, inTempFolder } = await import('./git-repo-of.js');

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const git = (dir: string, ...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', '-c', 'commit.gpgsign=false', ...args,
], { cwd: at(dir), stdio: 'pipe' });

function repo(dir: string) {
  fs.mkdirSync(at(dir), { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
}

beforeAll(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-repo-of-')));
  for (const dir of ['app', 'api', 'api/vendor/own', 'sdk']) repo(dir);
  git('api', 'worktree', 'add', '-q', at('api-fix'));
  git('api', 'submodule', '--quiet', 'add', at('sdk'), 'libs/sdk');
  fs.mkdirSync(at('new'));
  git('new', 'init', '-q');
  git('.', 'clone', '-q', '--bare', at('sdk'), 'bare.git');
  git('bare.git', 'worktree', 'add', '-q', at('bare-one'), '-b', 'one');
  git('bare.git', 'worktree', 'add', '-q', at('bare-two'), '-b', 'two');
  fs.mkdirSync(at('notes', '.git'), { recursive: true });
  fs.mkdirSync(at('gone'));
  fs.writeFileSync(at('gone', '.git'), 'gitdir: ../nowhere');
}, 30_000);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('gitRepoOf', () => {
  const found = (repoPath: string, folder = repoPath) => ({ repoPath: at(repoPath), folder: at(folder) });

  it('finds a repository nobody added, from a file that may not exist yet', async () => {
    expect(await gitRepoOf(at('api', 'src', 'new', 'a.ts'), [at('app')])).toEqual(found('api'));
    expect(await gitRepoOf(at('api'), [])).toEqual(found('api'));
  });

  it('takes the nearest, added or not', async () => {
    expect(await gitRepoOf(at('api', 'vendor', 'own', 'a.ts'), [at('api')])).toEqual(found('api/vendor/own'));
    expect(await gitRepoOf(at('api', 'src', 'a.ts'), [at('api'), at('api', 'src')])).toEqual(found('api/src'));
  });

  it('gives the repository of a worktree, and the worktree', async () => {
    expect(await gitRepoOf(at('api-fix', 'a.ts'), [])).toEqual(found('api', 'api-fix'));
  });

  it("knows one of a bare repository's worktrees by another", async () => {
    expect(await gitRepoOf(at('bare-two', 'a.ts'), [at('bare-one')])).toEqual(found('bare-one', 'bare-two'));
    expect(await gitRepoOf(at('bare-two', 'a.ts'), [])).toEqual(found('bare-two'));
  });

  it('takes a submodule for its project, unless it was added itself', async () => {
    const file = at('api', 'libs', 'sdk', 'a.ts');
    expect(await gitRepoOf(file, [])).toEqual(found('api'));
    expect(await gitRepoOf(file, [at('api', 'libs', 'sdk')])).toEqual(found('api/libs/sdk'));
  });

  it('finds none where git has none', async () => {
    expect(await gitRepoOf(at('notes', 'a.md'), [])).toBeNull();
    expect(await gitRepoOf(at('gone', 'a.md'), [])).toBeNull();
    expect(await gitRepoOf(at('a.md'), [])).toBeNull();
  });
});

it('tells a repository with no commit', async () => {
  expect(await hasCommits(at('api'))).toBe(true);
  expect(await hasCommits(at('new'))).toBe(false);
});

it('knows the temporary folder by its real name too', async () => {
  fs.symlinkSync(at('notes'), at('temp-link'), 'junction');
  expect(await inTempFolder(at('notes', 'x'), at('temp-link'))).toBe(true);
  expect(await inTempFolder(at('temp-link', 'x'), at('temp-link'))).toBe(true);
  expect(await inTempFolder(at('api'), at('temp-link'))).toBe(false);
});
