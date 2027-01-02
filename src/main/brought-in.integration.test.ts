/**
 * By turn without what git brought in, against real git: each test makes the
 * history a command leaves and reads the turn's files as the app does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from './logger.js';
import { CheckpointManager } from './checkpoints.js';

// Real git is slow to start on Windows, and each test runs a few dozen commands.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let tmp: string;
/** main's checkout, and the thread's worktree on `feat`. */
let repo: string;
let wt: string;
let mgr: CheckpointManager;
let mainIsNow: boolean;
let clock = 1_700_000_000;

const run = (cwd: string, ...args: string[]) => {
  // Each command a minute after the last. main's commits are from the day
  // before, unless a test says otherwise: one made during the turn that no
  // remote has could be a subagent's.
  clock += 60;
  vi.stubEnv('GIT_COMMITTER_DATE', `@${clock} +0000`);
  const date = cwd === repo && !mainIsNow ? { GIT_COMMITTER_DATE: `@${clock - 86_400} +0000` } : {};
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_EDITOR: 'true', ...date } }).trim();
};
const attempt = (cwd: string, ...args: string[]) => { try { run(cwd, ...args); } catch { /* it stops on conflicts */ } };
const write = (dir: string, rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
};
const commit = (dir: string, files: Record<string, string>) => {
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', Object.keys(files).join(' '));
};
const turn = async (uuid = 'u1', scope: 'turn' | 'since' | 'full' = 'turn') => {
  const { entries, broughtIn, scopeError } = await mgr.files('s1', wt, uuid, scope);
  expect(scopeError).toBeUndefined();
  return { files: entries.map((e) => e.filePath).sort(), broughtIn };
};
const patch = async (file: string, uuid = 'u1') => {
  const diff = await mgr.fileDiff('s1', wt, uuid, 'turn', file);
  return diff.kind === 'text' ? diff.patch.split('\n').filter((l) => /^[+-](?![+-])/.test(l)) : diff.kind;
};
/** A message sent, a minute after the last command. */
const capture = async (dir: string, uuid: string) => {
  clock += 60;
  vi.stubEnv('GIT_COMMITTER_DATE', `@${clock} +0000`);
  expect(await mgr.capture('s1', dir, uuid)).toBe(true);
};
const LINES = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
const edited = (n: number, text: string, lines = LINES) => `${lines.with(n - 1, text).join('\n')}\n`;

beforeEach(async () => {
  vi.clearAllMocks();
  mainIsNow = false;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-in-'));
  // Where By turn writes what it shows, so that goes with the rest.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, tmp);
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  run(repo, 'init', '-q', '-b', 'main');
  run(repo, 'config', 'user.name', 't');
  run(repo, 'config', 'user.email', 't@t');
  run(repo, 'config', 'core.autocrlf', 'false');
  run(repo, 'config', 'commit.gpgsign', 'false');
  commit(repo, { 'a.ts': 'one\n', 'gone.ts': 'old\n', 'both.ts': `${LINES.join('\n')}\n` });
  wt = path.join(tmp, 'wt');
  run(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  mgr = new CheckpointManager();
});

afterEach(() => {
  vi.unstubAllEnvs();
  expect(vi.mocked(logger.debug).mock.calls.filter(([m]) => String(m).includes("couldn't tell"))).toEqual([]);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('a turn that brings in main', () => {
  /** main goes on: a file changed, one added in a folder, one deleted. */
  const mainMoves = () => {
    fs.rmSync(path.join(repo, 'gone.ts'));
    commit(repo, { 'a.ts': 'main\n', 'lib/new.ts': 'new\n' });
  };

  it('leaves out what a merge brought in, and says how many files', async () => {
    commit(wt, { 'x.ts': 'x\n' });
    mainMoves();
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', 'main', '-m', 'merge main');
    write(wt, 'mine.ts', 'mine\n');

    expect(await turn()).toEqual({ files: ['mine.ts'], broughtIn: 3 });
    // What a rewind would undo is all of it.
    expect(await turn('u1', 'since')).toEqual({ files: ['a.ts', 'gone.ts', 'lib/new.ts', 'mine.ts'], broughtIn: undefined });
    const { entries, total } = await mgr.history('s1', wt);
    expect(entries[0]).toMatchObject({ filesChanged: 1, additions: 1, deletions: 0 });
    expect(total).toEqual({ filesChanged: 1, additions: 1, deletions: 0 });
  });

  it('leaves out a fast-forward, a pull, and a branch reset onto it', async () => {
    mainMoves();
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', '--ff-only', 'main');
    await capture(wt, 'u2');
    commit(repo, { 'a.ts': 'main again\n' });
    run(wt, 'pull', '-q', '--ff-only', repo, 'main');
    await capture(wt, 'u3');
    commit(repo, { 'a.ts': 'and again\n' });
    run(wt, 'reset', '-q', '--hard', 'main');

    expect(await turn('u1')).toEqual({ files: [], broughtIn: 3 });
    expect(await turn('u2')).toEqual({ files: [], broughtIn: 1 });
    expect(await turn('u3')).toEqual({ files: [], broughtIn: 1 });
    expect(await turn('u1', 'full')).toEqual({ files: [], broughtIn: 3 });
  });

  it('leaves out a branch made again from main', async () => {
    mainMoves();
    await capture(wt, 'u1');
    run(wt, 'checkout', '-q', '-B', 'feat', 'main');
    write(wt, 'mine.ts', 'mine\n');
    expect(await turn()).toEqual({ files: ['mine.ts'], broughtIn: 3 });
  });

  it('leaves out what a rebase brought in, in files both changed too', async () => {
    commit(wt, { 'both.ts': edited(1, 'mine'), 'x.ts': 'x\n' });
    mainMoves();
    commit(repo, { 'both.ts': edited(12, 'theirs') });
    await capture(wt, 'u1');
    run(wt, 'rebase', '-q', 'main');
    write(wt, 'mine.ts', 'mine\n');

    expect(await turn()).toEqual({ files: ['mine.ts'], broughtIn: 4 });
  });

  it('shows what was changed in a file after it came in, and only that', async () => {
    commit(repo, { 'both.ts': edited(12, 'theirs') });
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', 'main');
    commit(wt, { 'both.ts': edited(1, 'mine', LINES.with(11, 'theirs')) });

    expect(await turn()).toEqual({ files: ['both.ts'], broughtIn: undefined });
    expect(await patch('both.ts')).toEqual(['-line 1', '+mine']);
  });

  it('shows a file changed in the turn before the merge, whole', async () => {
    mainMoves();
    commit(repo, { 'both.ts': edited(12, 'theirs') });
    await capture(wt, 'u1');
    commit(wt, { 'both.ts': edited(1, 'mine') });
    run(wt, 'merge', '-q', 'main', '-m', 'merge main');

    expect(await turn()).toEqual({ files: ['both.ts'], broughtIn: 3 });
    expect(await patch('both.ts')).toEqual(['-line 1', '+mine', '-line 12', '+theirs']);
  });

  it('shows the files a merge or rebase stopped on, and how they were resolved', async () => {
    commit(wt, { 'a.ts': 'mine\n' });
    mainMoves();
    await capture(wt, 'u1');
    attempt(wt, 'merge', 'main');
    commit(wt, { 'a.ts': 'resolved\n' });
    expect(await turn()).toEqual({ files: ['a.ts'], broughtIn: 2 });

    run(wt, 'reset', '-q', '--hard', 'HEAD~1');
    await capture(wt, 'u2');
    attempt(wt, 'rebase', 'main');
    write(wt, 'a.ts', 'resolved again\n');
    run(wt, 'add', '-A');
    run(wt, 'rebase', '--continue');
    expect(await turn('u2')).toEqual({ files: ['a.ts'], broughtIn: 2 });
  });

  describe('undone in the same turn', () => {
    const undo: Record<string, () => void> = {
      'a merge, reset': () => { run(wt, 'merge', '-q', 'main', '-m', 'merge main'); run(wt, 'reset', '-q', '--hard', 'HEAD~1'); },
      'a merge, reverted': () => { run(wt, 'merge', '-q', 'main', '-m', 'merge main'); run(wt, 'revert', '--no-edit', '-m', '1', 'HEAD'); },
      'a fast-forward after main went on, reset to the first': () => {
        run(wt, 'merge', '-q', 'main', '-m', 'merge main');
        commit(repo, { 'gone.ts': 'back\n' });
        run(wt, 'merge', '-q', 'main', '-m', 'merge main again');
        run(wt, 'reset', '-q', '--hard', 'HEAD~2');
      },
      'a look at main': () => { run(wt, 'checkout', '-q', '--detach', 'main'); run(wt, 'checkout', '-q', 'feat'); },
      'a rebase, given up': () => {
        attempt(wt, 'rebase', 'main');
        run(wt, 'rebase', '--abort');
      },
    };
    it.each(Object.keys(undo))('%s: only what the thread did shows', async (what) => {
      // So that a rebase stops.
      commit(wt, { 'both.ts': edited(1, 'mine') });
      mainMoves();
      commit(repo, { 'both.ts': edited(1, 'theirs') });
      if (!what.includes('rebase')) run(wt, 'reset', '-q', '--hard', 'HEAD~1');
      commit(wt, { 'x.ts': 'x\n' });
      await capture(wt, 'u1');
      undo[what]();
      write(wt, 'a.ts', 'one\nmine\n');

      expect(await turn()).toEqual({ files: ['a.ts'], broughtIn: undefined });
      expect(await patch('a.ts')).toEqual(['+mine']);
    });
  });

  it.each<[string, () => void]>([
    ['a skipped commit', () => { attempt(wt, 'rebase', 'main'); run(wt, 'rebase', '--skip'); }],
    ['a rebase that takes one side', () => run(wt, 'rebase', '-q', '-X', 'ours', 'main')],
    ['a merge that takes one side', () => run(wt, 'merge', '-q', '-X', 'theirs', '-m', 'merge main', 'main')],
    ['a conflict given to main', () => {
      attempt(wt, 'merge', 'main');
      run(wt, 'checkout', '--theirs', 'a.ts');
      run(wt, 'add', 'a.ts');
      run(wt, 'commit', '-qm', 'merge main');
    }],
  ])("shows the thread's earlier change lost to main: %s", async (_name, lose) => {
    commit(wt, { 'a.ts': 'mine\n' });
    mainMoves();
    await capture(wt, 'u1');
    lose();
    expect(await turn()).toEqual({ files: ['a.ts'], broughtIn: 2 });
    expect(await patch('a.ts')).toEqual(['-mine', '+main']);
  });

  it('works it out again once what it compared with is gone', async () => {
    mainMoves();
    // In no commit, so neither is the tree with this and what came in.
    write(wt, 'before.ts', 'mine\n');
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', 'main', '-m', 'merge main');
    write(wt, 'mine.ts', 'mine\n');
    expect(await turn('u1', 'full')).toEqual({ files: ['mine.ts'], broughtIn: 3 });
    // The folder that tree is in starts afresh after a checkpoint.
    await capture(wt, 'u2');
    expect(await turn('u1', 'full')).toEqual({ files: ['mine.ts'], broughtIn: 3 });
    expect((await mgr.history('s1', wt)).entries.at(-1)).toMatchObject({ filesChanged: 1 });
  });

  it('tries again after git failed', async () => {
    mainMoves();
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', 'main');
    // Nowhere to write the index the tree is made with.
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, path.join(wt, 'a.ts'));
    expect((await turn()).files).toEqual(['a.ts', 'gone.ts', 'lib/new.ts']);
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, tmp);
    vi.mocked(logger.debug).mockClear();
    expect(await turn()).toEqual({ files: [], broughtIn: 3 });
  });

  it("shows the thread's own work when it comes back through main", async () => {
    await capture(wt, 'u1');
    commit(wt, { 'mine.ts': 'mine\n' });
    // As a squash merge on GitHub leaves it.
    commit(repo, { 'mine.ts': 'mine\n', 'a.ts': 'main\n' });
    run(wt, 'reset', '-q', '--hard', 'main');

    expect(await turn()).toEqual({ files: ['mine.ts'], broughtIn: 1 });
  });

  it("shows what a subagent's branch, merged back, changed", async () => {
    await capture(wt, 'u1');
    const helper = path.join(tmp, 'helper');
    run(wt, 'worktree', 'add', '-q', '-b', 'helper', helper);
    commit(helper, { 'helper.ts': 'made\n' });
    run(wt, 'merge', '-q', '--no-ff', 'helper', '-m', 'merge helper');

    expect(await turn()).toEqual({ files: ['helper.ts'], broughtIn: undefined });
  });

  it('leaves out commits of now that are on a remote', async () => {
    run(wt, 'remote', 'add', 'origin', repo);
    await capture(wt, 'u1');
    mainIsNow = true;
    mainMoves();
    run(wt, 'pull', '-q', '--no-rebase', 'origin', 'main');

    expect(await turn()).toEqual({ files: [], broughtIn: 3 });
  });

  it('shows nothing for a turn whose merge was rewound', async () => {
    mainMoves();
    await capture(wt, 'u1');
    run(wt, 'merge', '-q', 'main');
    await mgr.restore('s1', wt, 'u1');

    expect(await turn()).toEqual({ files: [], broughtIn: undefined });
  });

  it("keeps the thread's changes from before the merge in All turns", async () => {
    await capture(wt, 'u1');
    write(wt, 'x.ts', 'not committed\n');
    commit(wt, { 'both.ts': edited(1, 'mine') });
    await capture(wt, 'u2');
    mainMoves();
    commit(repo, { 'both.ts': edited(12, 'theirs') });
    run(wt, 'merge', '-q', 'main', '-m', 'merge main');

    expect(await turn('u2')).toMatchObject({ files: [] });
    expect((await turn('u1', 'full')).files).toEqual(['both.ts', 'x.ts']);
  });

  it('goes by the project when it is a folder in the repository', async () => {
    commit(repo, { 'app/in.ts': '1\n', 'lib/out.ts': '1\n' });
    run(wt, 'merge', '-q', 'main');
    commit(repo, { 'app/in.ts': '2\n', 'lib/out.ts': '2\n' });
    const app = path.join(wt, 'app');
    await capture(app, 'u1');
    run(wt, 'merge', '-q', 'main');
    write(wt, 'app/mine.ts', 'mine\n');

    expect(await mgr.files('s1', app, 'u1', 'turn')).toMatchObject({ entries: [{ filePath: 'app/mine.ts' }], broughtIn: 1 });
  });
});
