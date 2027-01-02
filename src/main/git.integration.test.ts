/**
 * git.ts helpers against real git, for behaviour that depends on history
 * shape. git.test.ts covers the same functions with scripted output.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import * as processHost from './process-host.js';
import { resolveMergeBase, squashSince, rebaseOnto, cherryPick, branchCommits, looseCommits, MissingBaseError, excludeFromGit, fileDiff, fileDiffArgs, gitPatch, isTracked, blobLines, mergeNoCommit, revertFile, stageFile, unstageFile, MAX_TEXT_FILE_BYTES, gitOperation, continueGitOperation, abortGitOperation, currentBranch, listBranches, logCommits, push, readStaged, commit as commitStaged, hashWorkingFiles, syncStatus, isPushRefused, fetchAfterStop, mendRename } from './git.js';
import { parseGitStatusPorcelain, parseNumstat } from './git-status-parser.js';

// The real one, unless a test makes a file one that can't be deleted.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const mocked = { ...actual, rm: vi.fn(actual.rm) };
  return { ...mocked, default: mocked };
});

// Real git is slow to start on Windows, and each test runs a dozen commands.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let repo: string;

const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const commit = (file: string, message: string) => {
  fs.writeFileSync(path.join(repo, file), `${message}\n`);
  run('add', file);
  run('commit', '-qm', message);
  return run('rev-parse', 'HEAD');
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-'));
  run('init', '-q', '-b', 'main');
  // In the repo's own config, so the app's git calls see them too: a CI
  // machine has no identity, and Git for Windows turns on autocrlf.
  run('config', 'user.name', 't');
  run('config', 'user.email', 't@t');
  run('config', 'core.autocrlf', 'false');
  commit('base.txt', 'base');
});

afterEach(() => {
  // Retried: on Windows a git process that just exited can still hold the folder.
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/**
 * origin/main is two commits ahead of local main (someone pushed; local was
 * never fast-forwarded), and the conversation's branch started from
 * origin/main, as a new worktree does when local main can't be moved.
 */
function staleLocalBase() {
  run('checkout', '-q', '-b', 'upstream');
  commit('up1.txt', 'upstream 1');
  const originMain = commit('up2.txt', 'upstream 2');
  run('update-ref', 'refs/remotes/origin/main', originMain);
  run('checkout', '-q', '-b', 'grove/feat', originMain);
  commit('m1.txt', 'mine 1');
  commit('m2.txt', 'mine 2');
  return originMain;
}

describe('mendRename', () => {
  it("puts the worktree on the new name when the branch can't have its old one back", async () => {
    const wt = path.join(repo, 'wt');
    run('worktree', 'add', '-q', '-b', 'temp', wt);
    const head = path.join(run('-C', wt, 'rev-parse', '--absolute-git-dir'), 'HEAD.lock');
    fs.writeFileSync(head, '');
    expect(() => execFileSync('git', ['branch', '-m', 'temp', 'fix-login'], { cwd: repo, stdio: 'pipe' })).toThrow();
    fs.rmSync(head);
    expect(run('for-each-ref', '--format=%(refname:short)')).toBe('fix-login\nmain');
    const ref = path.join(repo, '.git', 'refs', 'heads', 'temp.lock');
    fs.writeFileSync(ref, '');

    expect(await mendRename({ path: wt, repoPath: repo }, 'temp', 'fix-login')).toBe('fix-login');

    expect(run('-C', wt, 'branch', '--show-current')).toBe('fix-login');
    expect(run('-C', wt, 'log', '--format=%s')).toBe('base');
    expect(run('-C', wt, 'status', '--porcelain')).toBe('');
  });
});

describe('fileDiffArgs', () => {
  const changed = async (...args: Parameters<typeof fileDiffArgs>) =>
    (await gitPatch(fileDiffArgs(...args), repo))!.split('\n').filter((l) => /^(rename|[-+](?!--|\+\+))/.test(l));

  it('shows what changed in a renamed file', async () => {
    fs.writeFileSync(path.join(repo, 'old.ts'), Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''));
    run('add', '.');
    run('commit', '-qm', 'old');
    run('mv', 'old.ts', 'new.ts');
    fs.writeFileSync(path.join(repo, 'new.ts'), fs.readFileSync(path.join(repo, 'new.ts'), 'utf8').replace('line 5\n', 'five\n'));
    expect(await changed(['HEAD'], 'new.ts', 'old.ts')).toEqual(['rename from old.ts', 'rename to new.ts', '-line 5', '+five']);
  });

  it('takes brackets in a name as they are', async () => {
    commit('i.tsx', 'i');
    commit('[id].tsx', 'id');
    fs.writeFileSync(path.join(repo, 'i.tsx'), 'other file\n');
    fs.writeFileSync(path.join(repo, '[id].tsx'), 'this file\n');
    expect(await changed([], '[id].tsx')).toEqual(['-id', '+this file']);
  });

  it("isn't changed by the user's git config", async () => {
    run('config', 'color.ui', 'always');
    run('config', 'diff.external', 'true');
    fs.writeFileSync(path.join(repo, 'base.txt'), 'edited\n');
    expect(await changed([], 'base.txt')).toEqual(['-base', '+edited']);
  });
});

describe('a local base behind origin', () => {
  it('resolveMergeBase uses origin/<base>', async () => {
    const originMain = staleLocalBase();
    expect(await resolveMergeBase(repo, 'main')).toEqual({ ref: 'origin/main', mergeBase: originMain });
  });

  it('squash folds in only the branch\'s own commits', async () => {
    const originMain = staleLocalBase();

    expect(await squashSince(repo, 'main', 'Mine, squashed')).toEqual({ success: true });

    expect(run('rev-parse', 'HEAD~1')).toBe(originMain);
    expect(run('log', '--format=%s', `${originMain}..HEAD`)).toBe('Mine, squashed');
    expect(run('diff', '--name-only', 'HEAD~1', 'HEAD').split('\n')).toEqual(['m1.txt', 'm2.txt']);
  });

  it('lists the commits a squash folds in, and no others', async () => {
    staleLocalBase();
    expect((await logCommits(repo, 'HEAD', 'main')).map((c) => c.subject)).toEqual(['mine 2', 'mine 1']);
  });

  it('branchCommits lists only the branch\'s own commits', async () => {
    staleLocalBase();
    expect((await branchCommits(repo, 'main')).map((c) => c.subject)).toEqual(['mine 2', 'mine 1']);
  });
});

describe('rebaseOnto a base branch origin is ahead of', () => {
  /** A branch with one commit, on a local main origin has moved past. */
  function behindOrigin() {
    run('checkout', '-q', '-b', 'upstream');
    const theirs = commit('up.txt', 'upstream');
    run('checkout', '-q', '-b', 'feat', 'main');
    commit('mine.txt', 'mine');
    return theirs;
  }

  it('takes origin\'s copy of a local base that is behind it', async () => {
    const theirs = behindOrigin();
    run('update-ref', 'refs/remotes/origin/main', theirs);
    expect(await rebaseOnto(repo, 'main', { takeOrigins: true })).toEqual({ success: true });
    expect(run('rev-parse', 'HEAD~1')).toBe(theirs);
    expect(await rebaseOnto(repo, 'main', { takeOrigins: true })).toEqual({ success: true, upToDate: true });
  });

  it('says when it could not fetch, unless the local branch is what it used', async () => {
    run('update-ref', 'refs/remotes/origin/main', behindOrigin());
    expect(await rebaseOnto(repo, 'main', { takeOrigins: true, fetchFailed: true })).toEqual({ success: true, notFetched: true });
    run('checkout', '-q', '-B', 'main', 'origin/main');
    commit('local.txt', 'only here');
    run('checkout', '-q', 'feat');
    expect(await rebaseOnto(repo, 'main', { takeOrigins: true, fetchFailed: true })).toEqual({ success: true });
  });

  it("keeps to another thread's branch, without a commit it dropped after pushing", async () => {
    run('checkout', '-q', '-b', 'other');
    const kept = commit('kept.txt', 'kept');
    run('update-ref', 'refs/remotes/origin/other', commit('dropped.txt', 'dropped'));
    run('reset', '-q', '--hard', kept);
    run('checkout', '-q', '-b', 'feat', 'main');
    commit('mine.txt', 'mine');
    expect(await rebaseOnto(repo, 'other')).toEqual({ success: true });
    expect(run('rev-parse', 'HEAD~1')).toBe(kept);
  });

  it('takes a base branch only origin has, but a tag of that name before it', async () => {
    run('update-ref', 'refs/remotes/origin/develop', behindOrigin());
    expect(await rebaseOnto(repo, 'develop')).toEqual({ success: true });
    expect(run('rev-parse', 'HEAD~1')).toBe(run('rev-parse', 'refs/remotes/origin/develop'));

    run('reset', '-q', '--hard', 'main');
    const mine = commit('mine.txt', 'mine');
    run('tag', 'develop', 'main');
    expect(await rebaseOnto(repo, 'develop')).toEqual({ success: true, upToDate: true });
    expect(run('rev-parse', 'HEAD')).toBe(mine);
  });

  it('keeps to the local base when it has commits origin lacks', async () => {
    const theirs = behindOrigin();
    run('update-ref', 'refs/remotes/origin/main', theirs);
    run('checkout', '-q', 'main');
    const local = commit('local.txt', 'only here');
    run('checkout', '-q', 'feat');
    expect(await rebaseOnto(repo, 'main', { takeOrigins: true })).toEqual({ success: true });
    expect(run('rev-parse', 'HEAD~1')).toBe(local);
  });
});

describe('cherryPick of a change the branch has already', () => {
  it('says so, leaves nothing under way, and does not list it to pick', async () => {
    run('checkout', '-q', '-b', 'source');
    const picked = commit('a.txt', 'one');
    const other = commit('b.txt', 'two');
    run('checkout', '-q', '-b', 'feat', 'main');
    commit('mine.txt', 'mine');
    expect((await logCommits(repo, 'source', 'HEAD')).map((c) => c.sha)).toEqual([other, picked]);
    expect(await cherryPick(repo, picked)).toEqual({ success: true });

    const again = await cherryPick(repo, picked);
    expect(again.conflicts).toBeUndefined();
    expect(again.error).toContain('this branch already has');
    expect(await gitOperation(repo)).toBeNull();
    expect((await logCommits(repo, 'source', 'HEAD')).map((c) => c.sha)).toEqual([other]);
  });
});

describe('a push that fails or is stopped', () => {
  let remote: string;
  const hook = (script: string) => fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

  beforeEach(() => {
    remote = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-remote-'));
    execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
    run('remote', 'add', 'origin', remote);
    run('checkout', '-q', '-b', 'feat');
    commit('mine.txt', 'mine');
  });
  afterEach(() => fs.rmSync(remote, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('says what the pre-push hook said', async () => {
    hook('echo "1 test failed: login"; exit 1');
    await expect(push(repo, 'feat')).rejects.toThrow('1 test failed: login');
  });

  it('stops with the hook it runs, and reads where origin has the branch then', async () => {
    const started = path.join(repo, '.git', 'hook-started');
    // $$ is a number of Git's own shell on Windows, which also has Windows'.
    hook(`if [ -r /proc/$$/winpid ]; then cat /proc/$$/winpid; else echo $$; fi > "${started}"; sleep 600`);
    const stop = new AbortController();
    const pushed = push(repo, 'feat', stop.signal);
    pushed.catch(() => {});
    await vi.waitFor(() => expect(fs.readFileSync(started, 'utf8')).toMatch(/\d/), { timeout: 10_000 });
    stop.abort(new Error('stopped'));
    await expect(pushed).rejects.toThrow('stopped');
    const pid = Number(fs.readFileSync(started, 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5000 });
    expect(run('ls-remote', 'origin')).toBe('');

    // Had it landed, without the copy here having moved.
    execFileSync('git', ['fetch', '-q', repo, 'refs/heads/feat:refs/heads/feat'], { cwd: remote });
    expect(await syncStatus(repo)).toMatchObject({ upstream: null });
    await fetchAfterStop(repo, 'feat');
    expect(await syncStatus(repo)).toMatchObject({ upstream: 'origin/feat', ahead: 0, behind: 0 });
  });

  it('is told apart when origin has commits never fetched', async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    run('commit', '-q', '--amend', '-m', 'mine, again');
    const refused = await push(repo, 'feat').catch((e: unknown) => e);
    expect(isPushRefused(refused)).toBe(true);
    expect(run('rev-parse', 'refs/remotes/origin/feat')).toBe(head);
  });
});

describe('branchCommits after a squash merge', () => {
  it('leaves out what the merged PR held, and lists only what came after', async () => {
    run('checkout', '-q', '-b', 'grove/feat');
    commit('m1.txt', 'mine 1');
    const head = commit('m2.txt', 'mine 2');
    // main has the same work, as one commit of its own.
    run('checkout', '-q', 'main');
    run('merge', '-q', '--squash', 'grove/feat');
    run('commit', '-qm', 'Mine (#1)');
    run('checkout', '-q', 'grove/feat');
    const subjects = async (merged?: string[]) => (await branchCommits(repo, 'main', { merged })).map((c) => c.subject);

    expect(await subjects()).toEqual(['mine 2', 'mine 1']);
    expect(await subjects([head])).toEqual([]);

    commit('m3.txt', 'mine 3');
    expect(await subjects([head])).toEqual(['mine 3']);
    // A commit this copy never fetched, and something that isn't one, change nothing.
    expect(await subjects(['0'.repeat(39) + '1', '--all'])).toEqual(['mine 3', 'mine 2', 'mine 1']);
  });
});

describe('with HEAD detached', () => {
  it("branchCommits lists the branch's commits, not HEAD's", async () => {
    run('checkout', '-q', '-b', 'grove/feat');
    commit('m1.txt', 'mine 1');
    // The agent looks at main, or bisects.
    run('checkout', '-q', '--detach', 'main');
    const subjects = async (branch?: string) => (await branchCommits(repo, 'main', { branch })).map((c) => c.subject);

    expect(await subjects('grove/feat')).toEqual(['mine 1']);
    // Nothing names the branch, or it is gone: HEAD is all there is to read.
    expect(await subjects()).toEqual([]);
    expect(await subjects('grove/gone')).toEqual([]);
  });

  it("branchCommits lists HEAD's while a branch is checked out, whatever branch is recorded", async () => {
    run('checkout', '-q', '-b', 'grove/feat');
    run('checkout', '-q', '-b', 'other');
    commit('m1.txt', 'mine 1');
    expect((await branchCommits(repo, 'main', { branch: 'grove/feat' })).map((c) => c.subject)).toEqual(['mine 1']);
  });

  it('looseCommits counts only commits no branch, tag or remote has', async () => {
    run('checkout', '-q', '-b', 'grove/feat');
    commit('m1.txt', 'mine 1');
    expect(await looseCommits(repo)).toBe(0);
    run('checkout', '-q', '--detach');
    expect(await looseCommits(repo)).toBe(0);
    commit('l1.txt', 'loose 1');
    commit('l2.txt', 'loose 2');
    expect(await looseCommits(repo)).toBe(2);
    run('update-ref', 'refs/remotes/origin/pushed', 'HEAD~1');
    expect(await looseCommits(repo)).toBe(1);
    run('branch', 'kept');
    expect(await looseCommits(repo)).toBe(0);
  });

  it('looseCommits is 0 before the first commit, and throws when git fails', async () => {
    run('checkout', '-q', '--orphan', 'empty');
    expect(await looseCommits(repo)).toBe(0);
    await expect(looseCommits(path.join(repo, 'no-such-folder'))).rejects.toThrow();
  });
});

describe('branchCommits that can\'t list them', () => {
  it('says the base is missing when the repository has no such branch', async () => {
    await expect(branchCommits(repo, 'develop')).rejects.toBeInstanceOf(MissingBaseError);
  });

  it('says only that it failed when the folder is gone', async () => {
    const gone = path.join(repo, 'no-such-folder');
    const err = await branchCommits(gone, 'main').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(MissingBaseError);
  });
});

describe('squash', () => {
  it('puts the branch back when the commit is rejected', async () => {
    commit('m1.txt', 'mine 1');
    commit('m2.txt', 'mine 2');
    const before = run('rev-parse', 'HEAD');
    // A commit-msg hook that rejects every message, like a failing commitlint.
    const hook = path.join(repo, '.git', 'hooks', 'commit-msg');
    fs.writeFileSync(hook, '#!/bin/sh\necho "rejected by hook" >&2\nexit 1\n', { mode: 0o755 });

    const result = await squashSince(repo, 'HEAD~2', 'Squashed');

    expect(result.success).toBe(false);
    expect(run('rev-parse', 'HEAD')).toBe(before);
    expect(run('status', '--porcelain')).toBe('');
  });
});

describe('a merge conflict', () => {
  it('names a conflicted file outside ASCII as it is', async () => {
    commit('café.ts', 'one');
    run('checkout', '-q', '-b', 'other');
    commit('café.ts', 'two');
    run('checkout', '-q', 'main');
    commit('café.ts', 'three');

    const result = await mergeNoCommit(repo, 'other');

    expect(result).toEqual({ success: false, conflicts: ['café.ts'] });
  });
});

describe('a file in conflict', () => {
  it('is diffed against HEAD, markers and all, however it conflicts', async () => {
    commit('gone.txt', 'kept');
    run('checkout', '-q', '-b', 'other');
    commit('both.txt', 'theirs');
    commit('gone.txt', 'changed there');
    run('checkout', '-q', 'main');
    commit('both.txt', 'ours');
    run('rm', '-q', 'gone.txt');
    run('commit', '-qm', 'gone here');
    expect(() => run('merge', '-q', 'other')).toThrow();
    expect(parseGitStatusPorcelain(run('status', '--porcelain=v1', '-z')).entries).toEqual([
      { filePath: 'both.txt', status: 'conflicted', staged: false, conflict: 'AA' },
      { filePath: 'gone.txt', status: 'conflicted', staged: false, conflict: 'DU' },
    ]);

    // Plain `git diff` gives a combined diff for one, and no diff for the other.
    const both = await fileDiff(repo, 'both.txt');
    expect(both).toMatch(/^diff --git /);
    expect(both).toContain('\n+<<<<<<< HEAD\n ours\n+=======\n+theirs\n+>>>>>>> other');
    const gone = await fileDiff(repo, 'gone.txt');
    expect(gone).toContain('new file mode');
    expect(gone).toContain('\n+changed there');
  });
});

describe('marking a conflict resolved', () => {
  it('is refused while the file has conflict markers, of any size, and done once they are gone', async () => {
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.md conflict-marker-size=12\n');
    run('add', '.gitattributes');
    run('commit', '-qm', 'attributes');
    run('checkout', '-q', '-b', 'other');
    commit('both.txt', 'theirs');
    commit('doc.md', 'theirs');
    run('checkout', '-q', 'main');
    commit('both.txt', 'ours');
    commit('doc.md', 'ours');
    expect(() => run('merge', '-q', 'other')).toThrow();
    expect(fs.readFileSync(path.join(repo, 'doc.md'), 'utf8')).toMatch(/^<{12} HEAD$/m);

    await expect(stageFile(repo, 'both.txt')).rejects.toThrow('both.txt still has conflict markers');
    await expect(stageFile(repo, 'doc.md')).rejects.toThrow('doc.md still has conflict markers');
    // Trailing spaces make `git diff --check` fail too, but aren't markers.
    fs.writeFileSync(path.join(repo, 'both.txt'), 'merged   \n');
    await stageFile(repo, 'both.txt');

    expect(run('status', '--porcelain', '--', 'both.txt')).toBe('M  both.txt');
  });

  it('is refused too where .gitattributes gives the file no diff', async () => {
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.lock -diff\n*.snap -diff conflict-marker-size=12\n*.bin binary\n');
    run('add', '.gitattributes');
    run('commit', '-qm', 'attributes');
    const files = ['a.lock', 'b.snap', 'c.bin'];
    run('checkout', '-q', '-b', 'other');
    for (const file of files) commit(file, 'theirs');
    run('checkout', '-q', 'main');
    for (const file of files) commit(file, 'ours');
    expect(() => run('merge', '-q', 'other')).toThrow();

    await expect(stageFile(repo, 'a.lock')).rejects.toThrow('a.lock still has conflict markers');
    await expect(stageFile(repo, 'b.snap')).rejects.toThrow('b.snap still has conflict markers');
    fs.writeFileSync(path.join(repo, 'a.lock'), 'merged\n');
    await stageFile(repo, 'a.lock');
    // Git puts no markers in a binary file, and leaves ours there.
    await stageFile(repo, 'c.bin');

    expect(run('status', '--porcelain')).toBe('M  a.lock\nAA b.snap');
  });

  it('never refuses a file not in conflict, whatever its lines look like', async () => {
    // Tracked and edited: `git diff --check` would call these markers.
    commit('guide.md', 'guide');
    fs.writeFileSync(path.join(repo, 'guide.md'), '<<<<<<< HEAD\nexample\n>>>>>>> main\n');

    await stageFile(repo, 'guide.md');

    expect(run('status', '--porcelain')).toBe('M  guide.md');
  });
});

describe('line counts', () => {
  it('reads a rename and a name outside ASCII as git status names them', () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'café.ts'), 'x\n');
    run('add', '.');
    run('commit', '-qm', 'files');
    run('mv', 'a.txt', 'b.txt');
    fs.appendFileSync(path.join(repo, 'b.txt'), 'three\n');
    run('add', 'b.txt');
    fs.appendFileSync(path.join(repo, 'café.ts'), 'y\n');

    const status = parseGitStatusPorcelain(execFileSync('git', ['status', '--porcelain=v1', '-z'], { cwd: repo, encoding: 'utf8' }));
    const counts = parseNumstat(execFileSync('git', ['diff', 'HEAD', '--numstat', '-z', '--', 'b.txt', 'a.txt', 'café.ts'], { cwd: repo, encoding: 'utf8' }));

    expect(status.entries.map((e) => e.filePath).sort()).toEqual(['b.txt', 'café.ts']);
    expect(counts).toEqual([
      { path: 'b.txt', additions: 1, deletions: 0, binary: false },
      { path: 'café.ts', additions: 1, deletions: 0, binary: false },
    ]);
  });
});

describe('reverting a rename or a deleted file', () => {
  beforeEach(() => commit('a.txt', 'original'));
  const onDisk = () => fs.readdirSync(repo).filter((f) => f !== '.git').sort();

  it('puts a staged rename back as committed, with its edits gone', async () => {
    run('mv', 'a.txt', 'b.txt');
    fs.appendFileSync(path.join(repo, 'b.txt'), 'staged\n');
    run('add', 'b.txt');
    fs.appendFileSync(path.join(repo, 'b.txt'), 'unstaged\n');

    await revertFile(repo, 'b.txt', true, 'a.txt');

    expect(onDisk()).toEqual(['a.txt', 'base.txt']);
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('original\n');
    expect(run('status', '--porcelain')).toBe('');
  });

  it('overwrites nothing at the old path: a new file there', async () => {
    run('mv', 'a.txt', 'b.txt');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a new file\n');

    await expect(revertFile(repo, 'b.txt', true, 'a.txt')).rejects.toThrow('something is at a.txt');

    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a new file\n');
    expect(run('status', '--porcelain')).toBe('R  a.txt -> b.txt\n?? a.txt');
  });

  // revertFile's rule for a rename's old path, for a deleted file's own.
  describe('a deleted file', () => {
    const at = (rel: string) => path.join(repo, rel);

    it.each([false, true])('comes back (staged: %s)', async (staged) => {
      fs.rmSync(at('a.txt'));
      if (staged) run('add', '-A');
      await revertFile(repo, 'a.txt', staged, undefined, true);
      expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('original\n');
      expect(run('status', '--porcelain')).toBe('');
    });

    it.each([false, true])('stays deleted while a new folder is at its path (staged: %s)', async (staged) => {
      fs.rmSync(at('a.txt'));
      if (staged) run('add', '-A');
      fs.mkdirSync(at('a.txt'));
      fs.writeFileSync(at('a.txt/new.ts'), 'new work\n');

      await expect(revertFile(repo, 'a.txt', staged, undefined, true)).rejects.toThrow("Can't bring a.txt back while something is at a.txt");

      expect(fs.readFileSync(at('a.txt/new.ts'), 'utf8')).toBe('new work\n');
    });

    it('stays deleted while a new file is where its folder was', async () => {
      fs.mkdirSync(at('config'));
      fs.writeFileSync(at('config/x.ts'), 'old\n');
      run('add', '-A');
      run('commit', '-qm', 'config');
      fs.rmSync(at('config'), { recursive: true });
      fs.writeFileSync(at('config'), 'new work\n');

      await expect(revertFile(repo, 'config/x.ts', false, undefined, true)).rejects.toThrow('while something is at config.');

      expect(fs.readFileSync(at('config'), 'utf8')).toBe('new work\n');
    });

    it('keeps the local copy of one only taken out of git', async () => {
      run('rm', '-q', '--cached', 'a.txt');
      fs.writeFileSync(at('.gitignore'), 'a.txt\n');
      fs.writeFileSync(at('a.txt'), 'local\n');

      await expect(revertFile(repo, 'a.txt', true, undefined, true)).rejects.toThrow("or unstage the deletion to keep what's there");

      expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('local\n');
    });

    it("isn't reset once it has been written again since the list was read", async () => {
      fs.writeFileSync(at('a.txt'), 'written again\n');

      await expect(revertFile(repo, 'a.txt', false, undefined, true)).rejects.toThrow('has changed since the list was read');

      expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('written again\n');
    });
  });

  it('overwrites nothing at the old path: a file where its folder was', async () => {
    fs.mkdirSync(path.join(repo, 'dir'));
    run('mv', 'a.txt', 'dir/a.txt');
    run('commit', '-qm', 'into dir');
    run('mv', 'dir/a.txt', 'b.txt');
    fs.rmSync(path.join(repo, 'dir'), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, 'dir'), 'new work\n');

    await expect(revertFile(repo, 'b.txt', true, 'dir/a.txt')).rejects.toThrow('while something is at dir.');

    expect(fs.readFileSync(path.join(repo, 'dir'), 'utf8')).toBe('new work\n');
  });

  it('overwrites nothing at the old path: a folder the file was moved into', async () => {
    fs.mkdirSync(path.join(repo, 'a.tmp'));
    run('mv', 'a.txt', 'a.tmp/index.txt');
    fs.renameSync(path.join(repo, 'a.tmp'), path.join(repo, 'a.txt'));
    run('add', '-A');
    fs.writeFileSync(path.join(repo, 'a.txt', 'helper.txt'), 'untracked\n');

    await expect(revertFile(repo, 'a.txt/index.txt', true, 'a.txt')).rejects.toThrow('something is at a.txt');

    expect(fs.readdirSync(path.join(repo, 'a.txt')).sort()).toEqual(['helper.txt', 'index.txt']);
  });

  it('undoes a rename of letter case only where names are case sensitive, and refuses where they are not', async () => {
    run('mv', 'a.txt', 'A.txt');
    const insensitive = fs.existsSync(path.join(repo, 'a.txt'));

    const reverting = revertFile(repo, 'A.txt', true, 'a.txt');

    if (insensitive) {
      // Windows and macOS: the old name opens the renamed file itself.
      await expect(reverting).rejects.toThrow('only changes letter case');
      expect(onDisk()).toEqual(['A.txt', 'base.txt']);
    } else {
      await reverting;
      expect(onDisk()).toEqual(['a.txt', 'base.txt']);
      expect(run('status', '--porcelain')).toBe('');
    }
  });

  it('does nothing when the rename was unstaged after the list was read', async () => {
    run('mv', 'a.txt', 'b.txt');
    run('reset', '-q');

    await expect(revertFile(repo, 'b.txt', true, 'a.txt')).rejects.toThrow('has changed since the list was read');

    expect(onDisk()).toEqual(['b.txt', 'base.txt']);
  });

  it('puts back a file moved and added with git add -N', async () => {
    fs.renameSync(path.join(repo, 'a.txt'), path.join(repo, 'b.txt'));
    run('add', '-N', 'b.txt');

    await revertFile(repo, 'b.txt', false, 'a.txt');

    expect(onDisk()).toEqual(['a.txt', 'base.txt']);
    expect(run('status', '--porcelain')).toBe('');
  });
});

describe('discarding a new file in a new folder', () => {
  it('deletes that file alone, however deep', async () => {
    fs.mkdirSync(path.join(repo, 'new', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'new', 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(repo, 'new', 'deep', 'b.txt'), 'b\n');

    await revertFile(repo, path.join('new', 'deep', 'b.txt'), false);
    expect(run('status', '--porcelain', '--untracked-files=all')).toBe('?? new/a.txt');

    await revertFile(repo, path.join('new', 'a.txt'), false);
    expect(run('status', '--porcelain')).toBe('');
  });
});

describe('a repository inside the project that git tracks nothing of', () => {
  /** What is in it, its commits and a file in none of them. */
  const inside = (dir: string) => [fs.existsSync(path.join(repo, dir, '.git')), fs.readFileSync(path.join(repo, dir, 'work.txt'), 'utf8')];
  const nested = (dir: string, how: 'clone' | 'worktree') => {
    if (how === 'clone') run('clone', '-q', '.', dir);
    else run('worktree', 'add', '-q', '-b', 'side', dir);
    fs.writeFileSync(path.join(repo, dir, 'work.txt'), 'nowhere else\n');
  };

  it.each(['clone', 'worktree'] as const)('is never deleted or staged: a %s', async (how) => {
    nested('vendor/x', how);
    expect(parseGitStatusPorcelain(run('status', '--porcelain=v1', '-z', '--untracked-files=all')).entries)
      .toEqual([{ filePath: 'vendor/x/', status: 'untracked', staged: false }]);

    for (const name of ['vendor/x/', 'vendor/x', path.join('vendor', 'x')]) {
      await expect(revertFile(repo, name, false)).rejects.toThrow('vendor/x is a git repository of its own');
      await expect(stageFile(repo, name)).rejects.toThrow('vendor/x is a git repository of its own');
    }

    expect(inside('vendor/x')).toEqual([true, 'nowhere else\n']);
    expect(run('diff', '--cached', '--name-only')).toBe('');
  });

  it('is left alone where a file git tracks was', async () => {
    fs.rmSync(path.join(repo, 'base.txt'));
    nested('base.txt', 'clone');

    // Git lists it as the file, with its type changed.
    await expect(stageFile(repo, 'base.txt')).rejects.toThrow('a git repository of its own');
    await expect(revertFile(repo, 'base.txt', false)).rejects.toThrow('a git repository of its own');

    expect(inside('base.txt')).toEqual([true, 'nowhere else\n']);
    expect(run('diff', '--cached', '--name-only')).toBe('');
  });
});

describe('a submodule', () => {
  const inSub = (...args: string[]) => execFileSync('git', args, { cwd: path.join(repo, 'lib'), encoding: 'utf8' }).trim();
  let source: string;
  beforeEach(() => {
    source = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-sub-'));
    run('clone', '-q', '.', source);
    run('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'lib');
    run('commit', '-qm', 'lib');
  });
  afterEach(() => {
    fs.rmSync(source, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('is staged once it is at another commit, and says why not while only files in it changed', async () => {
    fs.writeFileSync(path.join(repo, 'lib', 'base.txt'), 'edited\n');
    await expect(stageFile(repo, 'lib')).rejects.toThrow('lib is a submodule, and only files in it changed');
    expect(run('diff', '--cached', '--name-only')).toBe('');

    inSub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'edit');
    await stageFile(repo, 'lib');
    expect(run('status', '--porcelain')).toBe('M  lib');
    expect(run('rev-parse', ':lib')).toBe(inSub('rev-parse', 'HEAD'));
  });

  it('is not reverted, and says so, whatever changed', async () => {
    fs.writeFileSync(path.join(repo, 'lib', 'base.txt'), 'edited\n');
    await expect(revertFile(repo, 'lib', false)).rejects.toThrow('lib is a submodule');

    inSub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'edit');
    const at = inSub('rev-parse', 'HEAD');
    await expect(revertFile(repo, 'lib', false)).rejects.toThrow('lib is a submodule');
    await stageFile(repo, 'lib');
    await expect(revertFile(repo, 'lib', true)).rejects.toThrow('lib is a submodule');

    expect(inSub('rev-parse', 'HEAD')).toBe(at);
    expect(run('rev-parse', ':lib')).toBe(at);
  });

  it('that someone staged from a clone can be unstaged, not reverted', async () => {
    run('clone', '-q', '.', 'vendor');
    run('add', 'vendor');
    await expect(revertFile(repo, 'vendor', true)).rejects.toThrow('vendor is a submodule');
    await unstageFile(repo, 'vendor');
    expect(run('status', '--porcelain')).toBe('?? vendor/');
    expect(fs.existsSync(path.join(repo, 'vendor', '.git'))).toBe(true);
  });
});

describe('unstaging a rename', () => {
  const lines = (from: number) => Array.from({ length: 30 }, (_, i) => `line ${from + i}\n`).join('');
  const status = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean);
  beforeEach(() => {
    // Names with pattern characters, and a neighbour they would match.
    fs.writeFileSync(path.join(repo, '[a].txt'), lines(0));
    fs.writeFileSync(path.join(repo, 'a.txt'), lines(100));
    run('add', '.');
    run('commit', '-qm', 'files');
    fs.mkdirSync(path.join(repo, 'sub'));
  });

  it('unstages both its names, so the next commit deletes nothing', async () => {
    run('mv', '[a].txt', 'sub/[b].txt');
    fs.appendFileSync(path.join(repo, 'sub', '[b].txt'), 'edited\n');
    run('rm', '-q', 'a.txt');
    expect(status()).toEqual(['D  a.txt', 'RM [a].txt -> sub/[b].txt']);

    await unstageFile(repo, path.join('sub', '[b].txt'));

    // Another file's staged deletion stays, and the edits are still on disk.
    expect(status()).toEqual([' D [a].txt', 'D  a.txt', '?? sub/[b].txt']);
    expect(fs.readFileSync(path.join(repo, 'sub', '[b].txt'), 'utf8')).toBe(`${lines(0)}edited\n`);
  });

  it('leaves a new file at the old name as it is', async () => {
    run('mv', '[a].txt', 'sub/[b].txt');
    fs.writeFileSync(path.join(repo, '[a].txt'), 'new\n');

    await unstageFile(repo, path.join('sub', '[b].txt'));

    expect(status()).toEqual([' M [a].txt', '?? sub/[b].txt']);
    expect(fs.readFileSync(path.join(repo, '[a].txt'), 'utf8')).toBe('new\n');
  });

  it('leaves nothing staged once every file listed is unstaged, a copy of the same file too', async () => {
    run('mv', '[a].txt', 'sub/b.txt');
    fs.copyFileSync(path.join(repo, 'sub', 'b.txt'), path.join(repo, 'c.txt'));
    run('mv', 'a.txt', 'sub/d.txt');
    run('add', 'c.txt');

    // As Unstage all does: one after the other, by the list it was shown.
    const { entries } = parseGitStatusPorcelain(execFileSync('git', ['status', '--porcelain=v1', '-z'], { cwd: repo, encoding: 'utf8' }));
    expect(entries.map((e) => e.staged)).toEqual([true, true, true]);
    for (const e of entries) await unstageFile(repo, e.filePath);

    expect(run('diff', '--cached', '--name-only')).toBe('');
  });
});

describe('reverting a file added with git add -N', () => {
  it('deletes it, rather than emptying it', async () => {
    fs.writeFileSync(path.join(repo, 'new.txt'), 'new work\n');
    run('add', '-N', 'new.txt');

    await revertFile(repo, 'new.txt', false);

    expect(fs.existsSync(path.join(repo, 'new.txt'))).toBe(false);
    expect(run('status', '--porcelain')).toBe('');
  });

  // With status.renames=copies, one like another file shows as its copy.
  it('deletes one that shows as a copy too', async () => {
    run('config', 'status.renames', 'copies');
    const body = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    commit('long.txt', body);
    fs.appendFileSync(path.join(repo, 'long.txt'), 'edited\n');
    fs.writeFileSync(path.join(repo, 'copy.txt'), `${body}\nnew work\n`);
    run('add', '-N', 'copy.txt');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })).toContain(' C long.txt -> copy.txt');

    await revertFile(repo, 'copy.txt', false);

    expect(fs.existsSync(path.join(repo, 'copy.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(repo, 'long.txt'), 'utf8')).toContain('edited');
  });

  it('deletes one put back with git add -N after git rm --cached, leaving the delete staged', async () => {
    commit('f.txt', 'committed');
    run('rm', '-q', '--cached', 'f.txt');
    fs.appendFileSync(path.join(repo, 'f.txt'), 'edited\n');
    run('add', '-N', 'f.txt');

    await revertFile(repo, 'f.txt', false);

    expect(fs.existsSync(path.join(repo, 'f.txt'))).toBe(false);
    expect(run('status', '--porcelain')).toBe('D  f.txt');
  });
});

describe('reverting a file with a merge conflict', () => {
  it('refuses, on either side, and changes nothing', async () => {
    run('checkout', '-q', '-b', 'other');
    commit('both.txt', 'theirs');
    run('checkout', '-q', 'main');
    commit('both.txt', 'ours');
    expect(() => run('merge', '-q', 'other')).toThrow();
    const before = fs.readFileSync(path.join(repo, 'both.txt'), 'utf8');

    for (const staged of [true, false]) {
      await expect(revertFile(repo, 'both.txt', staged)).rejects.toThrow('has a merge conflict');
    }

    expect(fs.readFileSync(path.join(repo, 'both.txt'), 'utf8')).toBe(before);
    expect(run('status', '--porcelain')).toBe('AA both.txt');
  });
});

describe('a name with pattern characters', () => {
  it('is taken as it is, never as a pattern that names other files', async () => {
    fs.mkdirSync(path.join(repo, 'pages'));
    commit('pages/i.tsx', 'i');
    fs.appendFileSync(path.join(repo, 'pages', 'i.tsx'), 'edited\n');

    // A list read before [id].tsx went: as a pattern it would match i.tsx.
    await expect(revertFile(repo, 'pages/[id].tsx', false)).rejects.toThrow();
    await stageFile(repo, 'pages/[id].tsx').catch(() => {});

    expect(fs.readFileSync(path.join(repo, 'pages', 'i.tsx'), 'utf8')).toBe('i\nedited\n');
    expect(run('status', '--porcelain')).toBe('M pages/i.tsx');
  });
});

describe('staging while another git has the index locked', () => {
  const lock = () => path.join(repo, '.git', 'index.lock');

  it('waits for it to finish', async () => {
    fs.writeFileSync(path.join(repo, 'base.txt'), 'edited\n');
    for (const [act, then] of [[stageFile, 'M  base.txt'], [unstageFile, 'M base.txt']] as const) {
      fs.writeFileSync(lock(), '');
      setTimeout(() => fs.rmSync(lock(), { force: true }), 250);
      await act(repo, 'base.txt');
      expect(run('status', '--porcelain')).toBe(then);
    }
  });

  it('says so once that takes too long', async () => {
    fs.writeFileSync(path.join(repo, 'base.txt'), 'edited\n');
    fs.writeFileSync(lock(), '');
    await expect(stageFile(repo, 'base.txt')).rejects.toThrow(/^Another git command is using this folder\. Try again once it's done\./);
  });
});

describe('a folder where a file was, and the other way round', () => {
  const at = (rel: string) => path.join(repo, rel);
  const status = () => execFileSync('git', ['status', '--porcelain', '--no-renames', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean);
  const files = (patch: string | null) => patch!.split('\n').filter((l) => l.startsWith('diff --git '));

  beforeEach(() => {
    commit('config', 'one file');
    commit('[id].tsx', 'a page');
  });

  it.each(['config', '[id].tsx'])("are each staged, diffed and unstaged alone: %s became a folder", async (name) => {
    fs.rmSync(at(name));
    fs.mkdirSync(at(name));
    fs.writeFileSync(at(`${name}/a.ts`), 'not to be staged\n');
    expect(files(await fileDiff(repo, name))).toEqual([`diff --git a/${name} b/${name}`]);

    await stageFile(repo, name);
    expect(status()).toEqual([`D  ${name}`, `?? ${name}/a.ts`]);

    await stageFile(repo, `${name}/a.ts`);
    expect(files(await fileDiff(repo, name, { staged: true }))).toEqual([`diff --git a/${name} b/${name}`]);

    // Git can't have both, and what is staged of a.ts may be nowhere else.
    await expect(unstageFile(repo, name)).rejects.toThrow(`Unstage ${name}/a.ts first`);
    expect(status()).toEqual([`D  ${name}`, `A  ${name}/a.ts`]);

    await unstageFile(repo, `${name}/a.ts`);
    await unstageFile(repo, name);
    expect(status()).toEqual([` D ${name}`, `?? ${name}/a.ts`]);
  });

  it('are each diffed and unstaged alone: a folder became a file', async () => {
    fs.mkdirSync(at('lib'));
    commit('lib/a.ts', 'a');
    commit('lib/b.ts', 'b');
    fs.rmSync(at('lib'), { recursive: true });
    fs.writeFileSync(at('lib'), 'new\n');
    expect(await fileDiff(repo, 'lib')).toBe('');
    expect(await isTracked(repo, 'lib')).toBe(false);

    await stageFile(repo, 'lib');
    expect(status()).toEqual(['A  lib', 'D  lib/a.ts', 'D  lib/b.ts']);
    expect(files(await fileDiff(repo, 'lib', { staged: true }))).toEqual(['diff --git a/lib b/lib']);

    await unstageFile(repo, 'lib');
    expect(run('diff', '--cached', '--name-status', '--no-renames').split('\n')).toEqual(['D\tlib/a.ts', 'D\tlib/b.ts']);
  });

  it('show only the rename of a file moved into a folder of its name', async () => {
    commit('tool', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'));
    fs.renameSync(at('tool'), at('moved'));
    fs.mkdirSync(at('tool'));
    fs.renameSync(at('moved'), at('tool/main'));
    fs.writeFileSync(at('tool/other'), 'other\n');
    run('add', '-A');

    expect(files(await fileDiff(repo, 'tool/main', { staged: true, renamedFrom: 'tool' }))).toEqual(['diff --git a/tool b/tool/main']);
    await expect(unstageFile(repo, 'tool/main')).rejects.toThrow('Unstage tool/other first');
    await unstageFile(repo, 'tool/other');
    await unstageFile(repo, 'tool/main');
    expect(status()).toEqual([' D tool', '?? tool/main', '?? tool/other']);
  });

  it('keep what is staged in the folder when the file is asked back', async () => {
    fs.rmSync(at('config'));
    fs.mkdirSync(at('config'));
    fs.writeFileSync(at('config/a.ts'), 'only staged\n');
    run('add', '-A');
    fs.rmSync(at('config'), { recursive: true });

    await expect(revertFile(repo, 'config', true, undefined, true)).rejects.toThrow('Unstage config/a.ts first');
    expect(run('show', ':config/a.ts')).toBe('only staged');
  });

  it('keep what came in the place of a file with staged changes when those are reverted', async () => {
    fs.writeFileSync(at('.gitignore'), '.env\n');
    fs.writeFileSync(at('config'), 'staged\n');
    run('add', '-A');
    fs.rmSync(at('config'));
    fs.mkdirSync(at('config'));
    fs.writeFileSync(at('config/.env'), 'ignored\n');

    await expect(revertFile(repo, 'config', true)).rejects.toThrow("Can't revert config while a folder is at config. Move it, then try again, or unstage config to keep what's there.");
    expect(fs.readFileSync(at('config/.env'), 'utf8')).toBe('ignored\n');
    expect(run('show', ':config')).toBe('staged');
  });

  it("keep a file where a staged one's folder was", async () => {
    fs.mkdirSync(at('lib'));
    commit('lib/a.ts', 'a');
    fs.writeFileSync(at('lib/a.ts'), 'staged\n');
    run('add', '-A');
    fs.rmSync(at('lib'), { recursive: true });
    fs.writeFileSync(at('lib'), 'new\n');

    await expect(revertFile(repo, 'lib/a.ts', true)).rejects.toThrow("Can't revert lib/a.ts while a file or link is at lib.");
    expect(fs.readFileSync(at('lib'), 'utf8')).toBe('new\n');
  });

  it('keep a rename whole when a folder is at its new name', async () => {
    run('mv', 'config', 'settings');
    fs.rmSync(at('settings'));
    fs.mkdirSync(at('settings'));
    fs.writeFileSync(at('settings/a.ts'), 'new\n');

    await expect(revertFile(repo, 'settings', true, 'config')).rejects.toThrow("Can't revert settings while a folder is at settings.");
    expect(fs.existsSync(at('config'))).toBe(false);
    expect(run('diff', '--cached', '--name-status', '--no-renames').split('\n')).toEqual(['D\tconfig', 'A\tsettings']);
    expect(fs.readFileSync(at('settings/a.ts'), 'utf8')).toBe('new\n');
  });

  it('keep what is staged of the one when the other is staged', async () => {
    fs.writeFileSync(at('config'), 'only staged\n');
    run('add', 'config');
    fs.rmSync(at('config'));
    fs.mkdirSync(at('config'));
    fs.writeFileSync(at('config/a.ts'), 'a\n');
    await expect(stageFile(repo, 'config/a.ts')).rejects.toThrow("Git can't have both config/a.ts and config staged. Unstage config first, then try again.");
    expect(run('show', ':config')).toBe('only staged');

    await unstageFile(repo, 'config');
    await stageFile(repo, 'config/a.ts');
    expect(status()).toEqual(['D  config', 'A  config/a.ts']);

    fs.rmSync(at('config'), { recursive: true });
    fs.writeFileSync(at('config'), 'a file again\n');
    await expect(stageFile(repo, 'config')).rejects.toThrow('Unstage config/a.ts first');
    expect(run('show', ':config/a.ts')).toBe('a');
  });

  // 'junction' is for Windows, where it needs no rights. Elsewhere it's a link.
  it('are each staged alone: a folder became a link', async () => {
    fs.mkdirSync(at('skills/a'), { recursive: true });
    commit('skills/a/SKILL.md', 'a');
    fs.rmSync(at('skills/a'), { recursive: true });
    fs.mkdirSync(at('shared'));
    fs.symlinkSync(at('shared'), at('skills/a'), 'junction');
    expect(status()).toContain(' D skills/a/SKILL.md');

    await stageFile(repo, 'skills/a/SKILL.md');
    expect(run('diff', '--cached', '--name-status')).toBe('D\tskills/a/SKILL.md');
  });

  it("are each staged alone: a folder became a link to one that has the file", async ({ skip }) => {
    fs.mkdirSync(at('skills/a'), { recursive: true });
    commit('skills/a/SKILL.md', 'a');
    fs.renameSync(at('skills/a'), at('shared'));
    try {
      fs.symlinkSync(at('shared'), at('skills/a'), 'dir');
    } catch {
      skip('no right to make links here');
    }
    await stageFile(repo, 'skills/a/SKILL.md');
    expect(run('diff', '--cached', '--name-status')).toBe('D\tskills/a/SKILL.md');
    expect(fs.existsSync(at('shared/SKILL.md'))).toBe(true);
  });
});

describe('a file taken out of git but kept', () => {
  it('is discarded from disk alone, and stays taken out', async () => {
    commit('.env', 'secret');
    run('rm', '-q', '--cached', '.env');
    await revertFile(repo, '.env', false);
    expect(fs.existsSync(path.join(repo, '.env'))).toBe(false);
    expect(run('status', '--porcelain')).toBe('D  .env');
  });
});

describe('a file diff', () => {
  it("keeps the last line's carriage return", async () => {
    fs.writeFileSync(path.join(repo, 'crlf.txt'), 'one\r\n');
    run('add', '.');
    run('commit', '-qm', 'crlf');
    fs.writeFileSync(path.join(repo, 'crlf.txt'), 'one\r\ntwo\r\n');
    expect((await fileDiff(repo, 'crlf.txt'))!.split('\n').slice(-2)).toEqual([' one\r', '+two\r']);
  });

  it('stops git once the patch is over the size limit, rather than reading it all', async () => {
    // A 3.9 MB file with every line changed: a patch of about 8 MB.
    const lines = (word: string) => Array.from({ length: 150_000 }, (_, i) => `${word} ${i} padding padding`).join('\n');
    fs.writeFileSync(path.join(repo, 'big.txt'), lines('old'));
    run('add', 'big.txt');
    run('commit', '-qm', 'big');
    fs.writeFileSync(path.join(repo, 'big.txt'), lines('new'));

    expect(await fileDiff(repo, 'big.txt')).toBeNull();
    fs.writeFileSync(path.join(repo, 'base.txt'), 'changed\n');
    expect(await fileDiff(repo, 'base.txt')).toContain('+changed');
  });
});

describe('a blob\'s lines', () => {
  it('reads the index\'s copy and a tree\'s, as the working-tree copy is read', async () => {
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'one\ntwo\n\n');
    fs.writeFileSync(path.join(repo, 'blank.txt'), '\n');
    run('add', 'notes.txt', 'blank.txt');
    // Changed since it was staged: the index's copy is what's read.
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'changed\n');
    expect(await blobLines(repo, '', 'notes.txt')).toEqual(['one', 'two', '']);
    expect(await blobLines(repo, run('write-tree'), 'notes.txt')).toEqual(['one', 'two', '']);
    expect(await blobLines(repo, '', 'blank.txt')).toEqual(['']);
  });

  it('gives null over the size limit, to the byte, or for a binary file', async () => {
    fs.writeFileSync(path.join(repo, 'at.txt'), 'x'.repeat(MAX_TEXT_FILE_BYTES));
    fs.writeFileSync(path.join(repo, 'over.txt'), 'x'.repeat(MAX_TEXT_FILE_BYTES + 1));
    fs.writeFileSync(path.join(repo, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    run('add', 'at.txt', 'over.txt', 'logo.png');
    expect(await blobLines(repo, '', 'at.txt')).toHaveLength(1);
    expect(await blobLines(repo, '', 'over.txt')).toBeNull();
    expect(await blobLines(repo, '', 'logo.png')).toBeNull();
  });

  it("refuses a folder, which isn't a file's lines", async () => {
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'a\n');
    run('add', 'src/a.ts');
    await expect(blobLines(repo, run('write-tree'), 'src')).rejects.toThrow();
  });
});

describe('a local base ahead of origin', () => {
  it('keeps the local base', async () => {
    const originMain = run('rev-parse', 'HEAD');
    run('update-ref', 'refs/remotes/origin/main', originMain);
    const localMain = commit('local.txt', 'local only');
    run('checkout', '-q', '-b', 'grove/feat');
    commit('m1.txt', 'mine 1');

    expect(await resolveMergeBase(repo, 'main')).toEqual({ ref: 'refs/heads/main', mergeBase: localMain });
  });

  it('still takes a tag or a commit as the base', async () => {
    const base = run('rev-parse', 'HEAD');
    run('tag', 'v1');
    run('checkout', '-q', '-b', 'grove/feat');
    commit('m1.txt', 'mine 1');

    expect(await resolveMergeBase(repo, 'v1')).toEqual({ ref: 'v1', mergeBase: base });
    expect((await resolveMergeBase(repo, base))?.mergeBase).toBe(base);
  });
});

describe('hashWorkingFiles', () => {
  it('hashes the rest when git stops at a file it cannot read', async () => {
    commit('a.txt', 'a');
    commit('z.txt', 'z');
    expect(await hashWorkingFiles(repo, ['a.txt', 'gone.txt', 'line\nbreak.txt', 'base.txt', 'gone too.txt', 'z.txt'])).toEqual(
      new Map(['a.txt', 'base.txt', 'z.txt'].map((file) => [file, run('rev-parse', `HEAD:${file}`)])),
    );
  });
});

// Git reads a plain name as the tag's, or refuses it as ambiguous.
describe('a tag with the same name as a branch', () => {
  let remote: string;
  let latest: string;

  beforeEach(() => {
    // Both main and feat share their name with a tag on an older commit.
    run('tag', 'main');
    run('tag', 'feat');
    latest = commit('later.txt', 'later on main');
    run('checkout', '-q', '-b', 'feat');
    commit('m1.txt', 'mine 1');
    remote = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-remote-'));
    execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
    run('remote', 'add', 'origin', remote);
  });

  afterEach(() => {
    fs.rmSync(remote, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("gives the branch its own name, not git's heads/feat", async () => {
    expect(run('rev-parse', '--abbrev-ref', 'HEAD')).toBe('heads/feat');
    expect(await currentBranch(repo)).toBe('feat');
    expect(await listBranches(repo, { fetch: false })).toEqual(['feat', 'main']);
    run('checkout', '-q', '--detach');
    expect(await currentBranch(repo)).toBeNull();
    expect(await listBranches(repo, { fetch: false })).toEqual(['feat', 'main']);
  });

  it('pushes the branch, setting its upstream', async () => {
    await push(repo, 'feat');
    expect(run('ls-remote', 'origin')).toBe(`${run('rev-parse', 'HEAD')}\trefs/heads/feat`);
    expect(run('for-each-ref', '--format=%(upstream)', 'refs/heads/feat')).toBe('refs/remotes/origin/feat');
  });

  it('goes to the branch of the same name, whatever it tracks and push.default says', async () => {
    run('push', '-q', 'origin', 'refs/heads/main:refs/heads/main');
    const main = run('rev-parse', 'refs/heads/main');
    // As a branch started from origin/main is, made by git's own defaults.
    run('checkout', '-q', '-b', 'fix', '--track', 'refs/remotes/origin/main');
    run('config', 'push.default', 'upstream');
    const fix = commit('fix.txt', 'fix');

    await push(repo, 'fix');

    expect(run('ls-remote', '--heads', 'origin').split('\n').sort()).toEqual([`${fix}\trefs/heads/fix`, `${main}\trefs/heads/main`].sort());
    expect(run('for-each-ref', '--format=%(upstream)', 'refs/heads/fix')).toBe('refs/remotes/origin/fix');
  });

  it("compares with the base branch, not the tag's commit", async () => {
    expect((await resolveMergeBase(repo, 'main'))?.mergeBase).toBe(latest);
    expect((await branchCommits(repo, 'main')).map((c) => c.subject)).toEqual(['mine 1']);
    expect((await logCommits(repo, 'feat', 'main')).map((c) => c.subject)).toEqual(['mine 1']);
  });

  it('rebases onto the branch', async () => {
    run('checkout', '-q', 'main', '--');
    const moved = commit('more.txt', 'more on main');
    run('checkout', '-q', 'feat', '--');
    expect(await rebaseOnto(repo, 'main')).toEqual({ success: true });
    expect(run('rev-parse', 'HEAD~1')).toBe(moved);
  });
});

describe('syncStatus: where the branch stands against GitHub', () => {
  let remote: string;
  /** Another clone, for what reaches GitHub from elsewhere. */
  let other: string;
  const inOther = (...args: string[]) => execFileSync('git', args, { cwd: other, encoding: 'utf8' }).trim();
  const pushFromOther = (file: string) => {
    if (!fs.existsSync(path.join(other, '.git'))) {
      inOther('clone', '-q', remote, '.');
      inOther('config', 'user.name', 'o');
      inOther('config', 'user.email', 'o@o');
      inOther('checkout', '-q', 'feat');
    }
    fs.writeFileSync(path.join(other, file), file);
    inOther('add', '-A');
    inOther('commit', '-qm', file);
    inOther('push', '-q', 'origin', 'feat');
    return inOther('rev-parse', 'HEAD');
  };
  const pr = (headSha: string, over = {}) => ({ pr: { headSha, headRefName: 'feat', ...over } });

  beforeEach(() => {
    remote = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-remote-'));
    other = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-other-'));
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    run('remote', 'add', 'origin', remote);
    run('push', '-q', '-u', 'origin', 'main');
    run('checkout', '-q', '-b', 'feat');
    commit('a.txt', 'a');
  });
  afterEach(() => {
    for (const dir of [remote, other]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("counts against origin's copy when the branch was pushed without following it", async () => {
    run('push', '-q', 'origin', 'feat');
    expect(await syncStatus(repo)).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 0 });
    commit('b.txt', 'b');
    expect(await syncStatus(repo)).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0 });
    // Following the branch it was made from says nothing about its own copy.
    run('branch', '-q', '--set-upstream-to', 'origin/main');
    expect(await syncStatus(repo)).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0 });
  });

  it('still counts what is not pushed once its copy was pruned, by the head of its PR', async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    commit('b.txt', 'b');
    run('update-ref', '-d', 'refs/remotes/origin/feat');
    expect(await syncStatus(repo)).toEqual({ upstream: null, ahead: 0, behind: 0 });
    expect(await syncStatus(repo, pr(head))).toEqual({ upstream: null, ahead: 1, behind: 0 });
  });

  it("says GitHub has commits that weren't fetched, and counts them once they are", async () => {
    await push(repo, 'feat');
    const head = pushFromOther('theirs.txt');
    commit('b.txt', 'b');
    expect(await syncStatus(repo, pr(head))).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0, unfetched: true });
    run('fetch', '-q', 'origin');
    expect(await syncStatus(repo, pr(head))).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 1 });
    // With no copy to count against, only that much is known.
    run('update-ref', '-d', 'refs/remotes/origin/feat');
    expect(await syncStatus(repo, pr('a'.repeat(40)))).toEqual({ upstream: null, ahead: 0, behind: 0, unfetched: true });
  });

  it('has nothing to pull for a PR that is over, whether or not its last commits were fetched', async () => {
    await push(repo, 'feat');
    // As Update branch on GitHub does, just before the merge.
    const head = pushFromOther('theirs.txt');
    const over = pr(head, { over: true, mergedInto: 'main' });
    expect(await syncStatus(repo, over)).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 0 });
    commit('b.txt', 'b');
    expect(await syncStatus(repo, over)).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0 });
    expect(await syncStatus(repo, pr(head, { over: true }))).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0 });
    run('update-ref', '-d', 'refs/remotes/origin/feat');
    expect(await syncStatus(repo, over)).toEqual({ upstream: null, ahead: 0, behind: 0, uncounted: true });
  });

  it('counts what was pushed since the merge, but not the base brought in', async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'main');
    commit('squashed.txt', 'feat, squashed');
    run('push', '-q', 'origin', 'main');
    run('checkout', '-q', 'feat');
    const over = pr(head, { over: true, mergedInto: 'main' });
    const level = { upstream: 'origin/feat', ahead: 0, behind: 0 };
    expect(await syncStatus(repo, over)).toEqual(level);
    run('merge', '-q', '--no-edit', 'main');
    run('push', '-q', 'origin', 'feat');
    expect(await syncStatus(repo, over)).toEqual(level);
    commit('more.txt', 'more');
    expect(await syncStatus(repo, over)).toEqual({ ...level, ahead: 1 });
    run('push', '-q', 'origin', 'feat');
    expect(await syncStatus(repo, over)).toEqual({ ...level, sinceMerge: 1 });
    // One closed instead says so by itself (a new PR is offered anyway).
    expect(await syncStatus(repo, pr(head, { over: true }))).toEqual(level);
  });

  it('counts by when it was made what came after a PR whose last commit was never fetched', async () => {
    await push(repo, 'feat');
    const missing = 'a'.repeat(40);
    const ended = (at: string, over = {}) => pr(missing, { over: true, mergedInto: 'main', endedAt: at, ...over });
    const [before, after] = ['2001-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'];
    const level = { upstream: 'origin/feat', ahead: 0, behind: 0 };
    expect(await syncStatus(repo, ended(after))).toEqual(level);
    expect(await syncStatus(repo, ended(before))).toEqual({ ...level, sinceMerge: 1 });
    run('update-ref', '-d', 'refs/remotes/origin/feat');
    for (const over of [{}, { mergedInto: undefined }]) {
      expect(await syncStatus(repo, ended(after, over))).toEqual({ upstream: null, ahead: 0, behind: 0, uncounted: true });
      expect(await syncStatus(repo, ended(before, over))).toEqual({ upstream: null, ahead: 1, behind: 0 });
    }
    // Nothing of its own: that much is certain.
    run('reset', '-q', '--hard', 'origin/main');
    expect(await syncStatus(repo, ended(after))).toEqual({ upstream: null, ahead: 0, behind: 0 });
  });

  it('counts new work started from the base after a merge, with the old commits left behind', async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    run('reset', '-q', '--hard', 'origin/main');
    commit('new.txt', 'new');
    const over = pr(head, { over: true, mergedInto: 'main' });
    expect(await syncStatus(repo, over)).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 0 });
    // Pushed to since the merge: that is there to pull.
    pushFromOther('later.txt');
    run('fetch', '-q', 'origin');
    expect(await syncStatus(repo, over)).toEqual({ upstream: 'origin/feat', ahead: 1, behind: 1, sinceMerge: 1 });
    run('update-ref', '-d', 'refs/remotes/origin/feat');
    expect(await syncStatus(repo, over)).toEqual({ upstream: null, ahead: 1, behind: 0 });
    expect(await syncStatus(repo, pr(head, { over: true }))).toEqual({ upstream: null, ahead: 1, behind: 0 });
  });

  it("counts the PR's branch, not HEAD, while a rebase is stopped or an older commit is checked out", async () => {
    commit('b.txt', 'b');
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    const level = { upstream: 'origin/feat', ahead: 0, behind: 0 };
    run('checkout', '-q', '--detach', 'HEAD~1');
    expect(await syncStatus(repo, pr(head))).toEqual(level);
    expect(await syncStatus(repo)).toEqual({ upstream: null, ahead: 0, behind: 0 });

    run('checkout', '-q', 'main');
    commit('b.txt', 'in the way');
    run('checkout', '-q', 'feat');
    expect(() => execFileSync('git', ['rebase', 'main'], { cwd: repo, stdio: 'ignore' })).toThrow();
    expect(await currentBranch(repo)).toBeNull();
    expect(await syncStatus(repo, pr(head))).toEqual(level);
    // One not pushed when it began still isn't.
    run('rebase', '--abort');
    commit('c.txt', 'c');
    run('checkout', '-q', '--detach', 'HEAD~2');
    expect(await syncStatus(repo, pr(head))).toEqual({ ...level, ahead: 1 });
  });

  it('takes nothing from the PR of another branch than the one checked out', async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    run('checkout', '-q', '-b', 'other', 'main');
    commit('o.txt', 'o');
    expect(await syncStatus(repo, pr(head))).toEqual({ upstream: null, ahead: 0, behind: 0 });
  });

  it("throws when git can't read the repository, rather than say there is nothing to push or pull", async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    fs.renameSync(path.join(repo, '.git', 'objects'), path.join(repo, '.git', 'gone'));
    await expect(syncStatus(repo, pr(head))).rejects.toThrow();
  });

  it('counts against the PR when it has been fetched past the copy kept here', async () => {
    await push(repo, 'feat');
    const head = pushFromOther('theirs.txt');
    run('fetch', '-q', '--refmap=', 'origin', 'feat');
    expect(await syncStatus(repo)).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 0 });
    expect(await syncStatus(repo, pr(head))).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 1 });
  });

  it('trusts a push just made over a PR GitHub has not moved yet, a forced one too', async () => {
    await push(repo, 'feat');
    const old = run('rev-parse', 'HEAD');
    commit('b.txt', 'b');
    await push(repo, 'feat');
    expect(await syncStatus(repo, pr(old))).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 0 });
    run('commit', '-q', '--amend', '-m', 'rewritten');
    run('push', '-q', '--force', 'origin', 'feat');
    expect(await syncStatus(repo, pr(old))).toEqual({ upstream: 'origin/feat', ahead: 0, behind: 0 });
  });

  it("counts only new work after a merge, not the base's commits brought in since", async () => {
    await push(repo, 'feat');
    const head = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'main');
    commit('squashed.txt', 'feat, squashed');
    run('push', '-q', 'origin', 'main');
    run('checkout', '-q', 'feat');
    run('merge', '-q', '--no-edit', 'main');
    const merged = pr(head, { mergedInto: 'main' });
    for (const prune of [() => {}, () => run('update-ref', '-d', 'refs/remotes/origin/feat')]) {
      prune();
      expect((await syncStatus(repo, merged)).ahead).toBe(0);
    }
    commit('more.txt', 'more');
    expect((await syncStatus(repo, merged)).ahead).toBe(1);
  });

  it("counts a fork's PR by its own head, not by a branch of that name on origin", async () => {
    run('push', '-q', 'origin', 'feat');
    commit('b.txt', 'b');
    const head = run('rev-parse', 'HEAD');
    expect(await syncStatus(repo, pr(head, { fork: true }))).toEqual({ upstream: null, ahead: 0, behind: 0 });
    commit('c.txt', 'c');
    expect(await syncStatus(repo, pr(head, { fork: true }))).toEqual({ upstream: null, ahead: 1, behind: 0 });
  });
});

describe("Grove's own files in a worktree", () => {
  const SETTINGS = '.claude/settings.local.json';
  let wt: string;

  beforeEach(() => {
    wt = `${repo}-wt`;
    run('worktree', 'add', '-q', '-b', 'feat', wt);
    fs.mkdirSync(path.join(wt, '.claude'));
    fs.writeFileSync(path.join(wt, SETTINGS), '{}\n');
  });

  afterEach(() => {
    fs.rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const wtStatus = () => execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' }).trim();

  it('are kept out of status and git add -A, through the shared exclude file', async () => {
    expect(wtStatus()).toContain('.claude/');
    expect(await excludeFromGit(wt, [SETTINGS])).toEqual([SETTINGS]);
    expect(wtStatus()).toBe('');
    execFileSync('git', ['add', '-A'], { cwd: wt });
    expect(wtStatus()).toBe('');
    expect(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8')).toContain('/.claude/settings.local.json');
  });

  it('are added once, however many worktrees ask', async () => {
    await excludeFromGit(wt, [SETTINGS]);
    expect(await excludeFromGit(wt, [SETTINGS])).toEqual([]);
    const lines = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n');
    expect(lines.filter((l) => l === '/.claude/settings.local.json')).toHaveLength(1);
  });

  it('are left alone when the project already ignores them', async () => {
    fs.writeFileSync(path.join(wt, '.gitignore'), '.claude/settings.local.json\n');
    expect(await excludeFromGit(wt, [SETTINGS])).toEqual([]);
  });

  it('are left alone when the project tracks them', async () => {
    execFileSync('git', ['add', SETTINGS], { cwd: wt });
    execFileSync('git', ['commit', '-qm', 'track settings'], { cwd: wt });
    expect(await excludeFromGit(wt, [SETTINGS])).toEqual([]);
  });
});

// Started by the agent or in a terminal: the Changes tab says so and can
// finish or back out of it.
describe('a merge, rebase, cherry-pick or revert stopped part way', () => {
  const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text);
  const tryRun = (...args: string[]) => { try { run(...args); } catch { /* stops on conflicts */ } };
  /** main and feat both change base.txt; feat has `extra` more commits after. */
  const diverge = (extra = 0) => {
    run('checkout', '-q', '-b', 'feat');
    commit('base.txt', 'feat');
    for (let i = 1; i <= extra; i++) { write('base.txt', `feat ${i}\n`); run('commit', '-qam', `feat ${i}`); }
    run('checkout', '-q', 'main');
    commit('base.txt', 'main');
    run('checkout', '-q', 'feat');
  };

  it('reports nothing when none is under way', async () => {
    expect(await gitOperation(repo)).toBeNull();
  });

  it('reports a merge, with what comes in and git\'s message', async () => {
    diverge();
    tryRun('merge', 'main');
    expect(await gitOperation(repo)).toEqual({ kind: 'merge', incoming: 'main', branch: 'feat', message: "Merge branch 'main' into feat" });
  });

  it("reads a merged branch's name that holds a quote", async () => {
    diverge();
    run('branch', "it's-done", 'main');
    tryRun('merge', "it's-done");
    expect(await gitOperation(repo)).toMatchObject({ incoming: "it's-done", message: "Merge branch 'it's-done' into feat" });
  });

  it('reads what git pull merges, from a path with a space, and names a merged commit by its id', async () => {
    const upstream = `${repo} up`;
    execFileSync('git', ['clone', '-q', repo, upstream]);
    try {
      fs.writeFileSync(path.join(upstream, 'base.txt'), 'theirs\n');
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'theirs'], { cwd: upstream });
      commit('base.txt', 'ours');
      tryRun('pull', '-q', '--no-rebase', upstream, 'main');
      // "Merge branch 'main' of /tmp/gb-git-x up"
      expect(await gitOperation(repo)).toMatchObject({ kind: 'merge', incoming: 'main' });
    } finally {
      fs.rmSync(upstream, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    run('merge', '--abort');
    diverge();
    const oid = run('rev-parse', 'main');
    tryRun('merge', oid);
    // "Merge commit '<oid>'"
    expect(await gitOperation(repo)).toMatchObject({ kind: 'merge', incoming: oid.slice(0, 7) });
  });

  it('reports a rebase, with its step', async () => {
    diverge(1);
    tryRun('rebase', 'main');
    expect(await gitOperation(repo)).toEqual({ kind: 'rebase', branch: 'feat', incoming: 'main', step: 1, total: 2 });
  });

  it('reports one in a linked worktree, whose state is in its own git dir', async () => {
    diverge();
    run('checkout', '-q', 'main');
    const wt = path.join(repo, '..', `${path.basename(repo)}-wt`);
    run('worktree', 'add', '-q', wt, 'feat');
    try {
      try { execFileSync('git', ['merge', 'main'], { cwd: wt, stdio: 'ignore' }); } catch { /* conflicts */ }
      expect(await gitOperation(wt)).toMatchObject({ kind: 'merge', incoming: 'main', branch: 'feat' });
      expect(await gitOperation(repo)).toBeNull();
    } finally {
      fs.rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  // Between steps the tree is clean, so that alone doesn't show it. The new
  // rebase failed, and the clean-up after it aborted the one under way.
  it('refuses the branch operations between the steps of a rebase, and leaves it as it is', async () => {
    diverge(2);
    tryRun('rebase', 'main');
    write('base.txt', 'resolved by hand\n');
    run('add', 'base.txt');
    // Stopped on the next commit, then taken as it is: resolved, and clean.
    run('-c', 'core.editor=true', 'commit', '-q', '-m', 'feat, resolved');
    expect(run('status', '--porcelain')).toBe('');
    const head = run('rev-parse', 'HEAD');
    const before = await gitOperation(repo);
    expect(before).toMatchObject({ kind: 'rebase', branch: 'feat' });

    const refused = { success: false, error: 'A rebase is already in progress. Finish or abort it in the Changes tab first.' };
    expect(await rebaseOnto(repo, 'main')).toEqual(refused);
    expect(await cherryPick(repo, run('rev-parse', 'main'))).toEqual(refused);
    expect(await squashSince(repo, 'main~1', 'squashed')).toEqual(refused);

    expect(await gitOperation(repo)).toEqual(before);
    expect(run('rev-parse', 'HEAD')).toBe(head);
    expect(fs.readFileSync(path.join(repo, 'base.txt'), 'utf8')).toBe('resolved by hand\n');
  });

  it('refuses them with conflicts still to resolve, naming the operation', async () => {
    diverge();
    tryRun('merge', 'main');
    write('base.txt', 'half resolved\n');

    expect(await rebaseOnto(repo, 'main')).toEqual({ success: false, error: 'A merge is already in progress. Finish or abort it in the Changes tab first.' });

    expect(await gitOperation(repo)).toMatchObject({ kind: 'merge' });
    expect(fs.readFileSync(path.join(repo, 'base.txt'), 'utf8')).toBe('half resolved\n');
  });

  it('still aborts a rebase of its own that hits conflicts', async () => {
    diverge();
    const head = run('rev-parse', 'HEAD');

    expect(await rebaseOnto(repo, 'main')).toEqual({ success: false, conflicts: ['base.txt'] });

    expect(await gitOperation(repo)).toBeNull();
    expect(run('rev-parse', 'feat')).toBe(head);
    expect(run('status', '--porcelain')).toBe('');
  });

  it('leaves alone a rebase or pick an agent starts just before its own', async () => {
    diverge();
    const other = run('rev-parse', 'main');
    const real = processHost.runProcess;
    /** Runs as git is about to start the first `op`. */
    const justBefore = (op: string, act: () => void) => {
      let done = false;
      vi.spyOn(processHost, 'runProcess').mockImplementation(((file: string, args: string[], options: object) => {
        if (args[0] === op && !done) { done = true; act(); }
        return real(file, args, options);
      }) as never);
    };
    const resolves = (...args: string[]) => () => { tryRun(...args); write('base.txt', 'resolved by the agent\n'); run('add', 'base.txt'); };
    const underWay = async (kind: string) => {
      expect(await gitOperation(repo)).toMatchObject({ kind });
      expect(fs.readFileSync(path.join(repo, 'base.txt'), 'utf8')).toBe('resolved by the agent\n');
    };
    try {
      justBefore('rebase', resolves('rebase', 'main'));
      expect(await rebaseOnto(repo, 'main')).toEqual({ success: false, error: 'A rebase is already in progress. Finish or abort it in the Changes tab first.' });
      await underWay('rebase');
      run('rebase', '--abort');

      justBefore('cherry-pick', resolves('cherry-pick', other));
      expect(await cherryPick(repo, run('rev-parse', 'HEAD~1'))).toEqual({ success: false, error: 'A cherry-pick is already in progress. Finish or abort it in the Changes tab first.' });
      await underWay('cherry-pick');
    } finally {
      vi.mocked(processHost.runProcess).mockRestore();
    }
  });

  it('still unwinds a pick of its own that a hook refuses', async () => {
    diverge();
    run('branch', '-q', 'extra', 'HEAD~1');
    run('checkout', '-q', 'extra');
    const picked = commit('extra.txt', 'extra');
    run('checkout', '-q', 'feat');
    fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'prepare-commit-msg'), '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 });
    expect(await cherryPick(repo, picked)).toMatchObject({ success: false, error: expect.stringContaining('no') });
    expect(await gitOperation(repo)).toBeNull();
    expect(run('status', '--porcelain')).toBe('');
  });

  // git am isn't one gitOperation reports; git itself refuses these.
  it('leaves a git am that is under way as it is', async () => {
    diverge();
    const patch = path.join(repo, '..', `${path.basename(repo)}.patch`);
    fs.writeFileSync(patch, `${run('format-patch', '-1', '--stdout', 'main')}\n`);
    try {
      tryRun('am', patch);
      const applying = path.join(repo, '.git', 'rebase-apply', 'applying');
      expect(fs.existsSync(applying)).toBe(true);
      expect(run('status', '--porcelain')).toBe('');

      expect((await rebaseOnto(repo, 'main')).success).toBe(false);

      expect(fs.existsSync(applying)).toBe(true);
    } finally {
      fs.rmSync(patch, { force: true });
    }
  });

  it('continues a rebase step by step, keeping each message, and only once resolved', async () => {
    diverge(1);
    tryRun('rebase', 'main');
    await expect(continueGitOperation(repo, 'rebase')).rejects.toThrow('Mark each conflict resolved first.');

    write('base.txt', 'resolved\n');
    run('add', 'base.txt');
    // The next commit conflicts too: it stops there, which is no failure.
    await continueGitOperation(repo, 'rebase');
    expect(await gitOperation(repo)).toMatchObject({ kind: 'rebase', step: 2, total: 2 });

    write('base.txt', 'resolved again\n');
    run('add', 'base.txt');
    await continueGitOperation(repo, 'rebase');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('log', '--format=%s', '-3').split('\n')).toEqual(['feat 1', 'feat', 'main']);
  });

  it('reports and continues a cherry-pick', async () => {
    diverge();
    const fromMain = run('rev-parse', 'main');
    tryRun('cherry-pick', fromMain);
    expect(await gitOperation(repo)).toEqual({ kind: 'cherry-pick', commit: fromMain.slice(0, 7) });
    write('base.txt', 'both\n');
    run('add', 'base.txt');
    await continueGitOperation(repo, 'cherry-pick');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('log', '-1', '--format=%s')).toBe('main');
  });

  it('drops a cherry-pick resolved to no change, as a rebase does, keeping changes not staged', async () => {
    commit('notes.txt', 'notes');
    diverge();
    const before = run('rev-parse', 'HEAD');
    tryRun('cherry-pick', run('rev-parse', 'main'));
    run('checkout', '--ours', 'base.txt');
    run('add', 'base.txt');
    write('notes.txt', 'my edit\n');

    await continueGitOperation(repo, 'cherry-pick');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('my edit\n');
  });

  it("won't continue a rebase with changes not staged, and leaves them be", async () => {
    // git would refuse too, saying to "edit all merge conflicts". Its --skip
    // (once tried here when nothing was staged) resets them away.
    commit('notes.txt', 'notes');
    diverge();
    tryRun('rebase', 'main');
    run('checkout', '--ours', 'base.txt');
    run('add', 'base.txt');
    write('notes.txt', 'my edit\n');

    await expect(continueGitOperation(repo, 'rebase')).rejects.toThrow("Stage or undo the changes that aren't staged first: git won't continue a rebase with them.");
    expect(await gitOperation(repo)).toMatchObject({ kind: 'rebase', step: 1 });
    expect(fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('my edit\n');
  });

  it('drops a rebase step resolved to no change, as git does itself', async () => {
    diverge();
    commit('extra.txt', 'extra');
    tryRun('rebase', 'main');
    run('checkout', '--ours', 'base.txt');
    run('add', 'base.txt');

    await continueGitOperation(repo, 'rebase');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('log', '--format=%s', '-3').split('\n')).toEqual(['extra', 'main', 'base']);
  });

  it("leaves skipping one to git with the apply backend, which can't tell it from a step it never applied", async () => {
    diverge();
    tryRun('rebase', '--apply', 'main');
    run('checkout', '--ours', 'base.txt');
    run('add', 'base.txt');

    // git says why, and to run --skip: on stdout, or its hints on stderr in
    // newer versions (2.56 on CI).
    await expect(continueGitOperation(repo, 'rebase')).rejects.toThrow(/No changes[\s\S]*git rebase --skip/);
    expect(await gitOperation(repo)).toMatchObject({ kind: 'rebase' });
  });

  it('reports a commit git never started between picks, which continuing skips', async () => {
    run('checkout', '-q', '-b', 'side');
    commit('a.txt', 'A');
    const b = commit('b.txt', 'B');
    run('checkout', '-q', 'main');
    write('b.txt', 'in the way\n');
    tryRun('cherry-pick', 'side~1', 'side');
    // git's short id for it, from its list of picks.
    const short = (await gitOperation(repo))?.passesOver ?? '';
    expect(short.length).toBeGreaterThanOrEqual(7);
    expect(await gitOperation(repo)).toEqual({ kind: 'cherry-pick', passesOver: b.slice(0, short.length) });
    fs.rmSync(path.join(repo, 'b.txt'));

    // As the strip says ("Skip <commit>"): git's --continue passes over it.
    await continueGitOperation(repo, 'cherry-pick');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('log', '--format=%s', '-2').split('\n')).toEqual(['A', 'base']);
  });

  it('reports picking several commits between two of them, and continues with the rest', async () => {
    diverge();
    run('checkout', '-q', 'main');
    commit('extra.txt', 'extra');
    run('checkout', '-q', 'feat');
    tryRun('cherry-pick', 'main~1', 'main');
    write('base.txt', 'both\n');
    run('add', 'base.txt');
    // Committed by hand: git keeps only the list of picks still to come.
    run('commit', '-q', '--no-edit');
    expect(await gitOperation(repo)).toEqual({ kind: 'cherry-pick', byHand: true });
    // git's abort wouldn't take the branch back now, only stop.
    await expect(abortGitOperation(repo, 'cherry-pick')).rejects.toThrow("A commit was made by hand part way, so git won't take the branch back. Run git cherry-pick --quit in the terminal to stop here.");
    expect(await gitOperation(repo)).toEqual({ kind: 'cherry-pick', byHand: true });

    await continueGitOperation(repo, 'cherry-pick');
    expect(await gitOperation(repo)).toBeNull();
    expect(run('log', '--format=%s', '-3').split('\n')).toEqual(['extra', 'main', 'feat']);
  });

  it('aborts each kind back to where it started', async () => {
    diverge(1);
    const before = run('rev-parse', 'HEAD');
    tryRun('rebase', 'main');
    await abortGitOperation(repo, 'rebase');
    tryRun('merge', 'main');
    await abortGitOperation(repo, 'merge');
    tryRun('revert', '--no-edit', 'HEAD~1');
    expect(await gitOperation(repo)).toMatchObject({ kind: 'revert' });
    await abortGitOperation(repo, 'revert');

    expect(await gitOperation(repo)).toBeNull();
    expect(run('rev-parse', 'HEAD')).toBe(before);
    expect(run('status', '--porcelain')).toBe('');
  });

  it('says so when there is nothing of that kind to continue or abort', async () => {
    await expect(continueGitOperation(repo, 'rebase')).rejects.toThrow('There is no rebase to continue: it may have finished already.');
    await expect(abortGitOperation(repo, 'merge')).rejects.toThrow('There is no merge to abort: it may have finished already.');
  });
});

describe('commit', () => {
  // Where the commit is made: the main checkout, or a linked worktree in it,
  // where git hands hooks other variables.
  let cwd: string;
  beforeEach(() => { cwd = repo; });
  const useWorktree = () => {
    cwd = path.join(repo, 'wt');
    run('worktree', 'add', '-q', '-b', 'feat', cwd);
  };
  const inCwd = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const gitDir = () => path.resolve(cwd, inCwd('rev-parse', '--git-dir'));
  const write = (file: string, content: string) => fs.writeFileSync(path.join(cwd, file), content);
  const commitFile = (file: string, message: string) => {
    write(file, `${message}\n`);
    inCwd('add', file);
    inCwd('commit', '-qm', message);
  };
  const committed = () => inCwd('show', '--name-status', '--format=', '-M', 'HEAD');
  const hook = (body: string, name = 'pre-commit') => {
    fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  const leftOvers = () => fs.readdirSync(gitDir()).filter((f) => f.startsWith('index.'));

  describe.each(['the main checkout', 'a linked worktree'])('in %s', (kind) => {
    beforeEach(() => { if (kind === 'a linked worktree') useWorktree(); });

    it('commits what was shown as staged, and keeps edits since', async () => {
      write('base.txt', 'staged\n');
      inCwd('add', '.');
      const shown = await readStaged(cwd);
      write('base.txt', 'staged\nand more\n');
      await commitStaged(cwd, 'Part of it', shown);
      expect(inCwd('show', 'HEAD:base.txt')).toBe('staged');
      expect(inCwd('status', '--porcelain')).toBe('M base.txt');
      expect(leftOvers()).toEqual([]);
    });

    it('commits nothing when something else is staged by now, and says what', async () => {
      commitFile('kept.txt', 'kept');
      write('base.txt', 'mine\n');
      write('kept.txt', 'mine\n');
      inCwd('add', '.');
      const shown = await readStaged(cwd);
      const head = inCwd('rev-parse', 'HEAD');
      write('secret.env', 'KEY=1\n');
      write('kept.txt', 'other\n');
      inCwd('add', 'secret.env', 'kept.txt');
      inCwd('restore', '--staged', 'base.txt');
      const before = inCwd('status', '--porcelain');

      await expect(commitStaged(cwd, 'Mine', shown)).rejects.toThrow('What is staged has changed since the list was read, so nothing was committed. Now staged too: secret.env. No longer staged: base.txt. Staged with other changes: kept.txt. Check the list, then commit again.');
      expect(inCwd('rev-parse', 'HEAD')).toBe(head);
      expect(inCwd('status', '--porcelain')).toBe(before);
      expect(leftOvers()).toEqual([]);
    });

    it('commits what a pre-commit hook stages, and leaves nothing staged after', async () => {
      write('base.txt', 'unformatted\n');
      inCwd('add', '.');
      hook('echo formatted > base.txt && echo made > made.txt && git add base.txt made.txt');
      await commitStaged(cwd, 'Formatted', await readStaged(cwd));
      expect(inCwd('show', 'HEAD:base.txt')).toBe('formatted');
      expect(inCwd('status', '--porcelain')).toBe('');
    });

    it('commits nothing when a pre-commit hook refuses, with the same still staged', async () => {
      write('base.txt', 'mine\n');
      inCwd('add', '.');
      const shown = await readStaged(cwd);
      hook('echo not today >&2; exit 1');
      await expect(commitStaged(cwd, 'Mine', shown)).rejects.toThrow(/not today/);
      expect(await readStaged(cwd)).toBe(shown);
      expect(leftOvers()).toEqual([]);
    });

    it('commits a rename whole', async () => {
      inCwd('mv', 'base.txt', 'moved.txt');
      await commitStaged(cwd, 'Move', await readStaged(cwd));
      expect(committed()).toBe('R100\tbase.txt\tmoved.txt');
      expect(inCwd('status', '--porcelain')).toBe('');
    });

    it('finishes a merge, with nothing staged too', async () => {
      inCwd('checkout', '-q', '-b', 'side');
      commitFile('base.txt', 'side');
      inCwd('checkout', '-q', '-');
      commitFile('base.txt', 'main');
      try { inCwd('merge', 'side'); } catch { /* conflict */ }
      await expect(commitStaged(cwd, 'Merge', await readStaged(cwd))).rejects.toThrow(/unmerged|conflict/i);
      inCwd('checkout', '--ours', 'base.txt');
      inCwd('add', 'base.txt');
      expect(await readStaged(cwd)).toBe('');
      await commitStaged(cwd, 'Merge side', '');
      expect(inCwd('rev-list', '--parents', '-1', 'HEAD').split(' ')).toHaveLength(3);
      expect(await gitOperation(cwd)).toBeNull();
    });

    it('keeps what a pre-commit hook fixed and staged when it stops the commit, for the next try', async () => {
      write('base.txt', 'unformatted\n');
      inCwd('add', '.');
      hook('grep -q unformatted base.txt || exit 0\necho formatted > base.txt; git add base.txt; echo fixed >&2; exit 1');
      await expect(commitStaged(cwd, 'Mine', await readStaged(cwd))).rejects.toThrow(/fixed/);
      expect(inCwd('status', '--porcelain')).toBe('M  base.txt');
      await commitStaged(cwd, 'Mine', await readStaged(cwd));
      expect(inCwd('show', 'HEAD:base.txt')).toBe('formatted');
      expect(inCwd('status', '--porcelain')).toBe('');
    });

    it.each(['commit-msg', 'post-commit'])('leaves staged what a %s hook stages, as git does', async (name) => {
      write('base.txt', 'unformatted\n');
      inCwd('add', '.');
      hook('echo log > log.txt; git add log.txt', name);
      await commitStaged(cwd, 'Mine', await readStaged(cwd));
      expect(committed()).toBe('M\tbase.txt');
      expect(inCwd('status', '--porcelain')).toBe('A  log.txt');
    });

    it('lets a hook commit in another repository, which keeps its files', async () => {
      write('base.txt', 'unformatted\n');
      inCwd('add', '.');
      const other = `${repo} other`;
      fs.mkdirSync(other);
      try {
        const inOther = (...args: string[]) => execFileSync('git', args, { cwd: other, encoding: 'utf8' }).trim();
        inOther('init', '-q');
        inOther('config', 'user.name', 'o');
        inOther('config', 'user.email', 'o@o');
        for (const file of ['one', 'two']) fs.writeFileSync(path.join(other, file), `${file}\n`);
        inOther('add', '.');
        inOther('commit', '-qm', 'theirs');
        // In a worktree git tells hooks which repository they are in, and
        // that would name this one in the other's folder too.
        const clear = kind === 'a linked worktree' ? 'unset $(git rev-parse --local-env-vars) && ' : '';
        hook(`${clear}cd "${other.replaceAll('\\', '/')}" && echo new > three && git add three && git commit -qm hook`);
        await commitStaged(cwd, 'Mine', await readStaged(cwd));
        expect(inOther('ls-tree', '--name-only', 'HEAD').split('\n')).toEqual(['one', 'three', 'two']);
        expect(inOther('status', '--porcelain')).toBe('');
        expect(committed()).toBe('M\tbase.txt');
        expect(inCwd('status', '--porcelain')).toBe('');
      } finally {
        fs.rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    });

    it('makes the first commit', async () => {
      inCwd('checkout', '-q', '--orphan', 'fresh');
      await commitStaged(cwd, 'First', await readStaged(cwd));
      expect(inCwd('rev-list', '--count', 'HEAD')).toBe('1');
    });
  });

  describe('from a copy of the index, in a linked worktree', () => {
    beforeEach(() => useWorktree());

    it('leaves out what another program stages while a pre-commit hook runs', async () => {
      write('base.txt', 'mine\n');
      inCwd('add', '.');
      const shown = await readStaged(cwd);
      write('late.txt', 'late\n');
      hook('env -u GIT_INDEX_FILE git add late.txt');
      await commitStaged(cwd, 'Mine', shown);
      expect(committed()).toBe('M\tbase.txt');
      expect(inCwd('status', '--porcelain')).toBe('A  late.txt');
    });

    it('keeps what a hook unstaged too, but nothing of a file staged again while it ran', async () => {
      commitFile('both.txt', 'both');
      for (const file of ['base.txt', 'both.txt', 'extra.txt']) write(file, 'mine\n');
      inCwd('add', '.');
      hook([
        'echo hook > both.txt; git add both.txt; git reset -q -- base.txt extra.txt',
        'echo later > both.txt; env -u GIT_INDEX_FILE git add both.txt; exit 1',
      ].join('\n'));
      await expect(commitStaged(cwd, 'Mine', await readStaged(cwd))).rejects.toThrow();
      expect(inCwd('show', ':both.txt')).toBe('later');
      expect(inCwd('diff', '--cached', '--name-only')).toBe('both.txt');
    });

    it('says the commit was made when its copy of the index is held open', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      vi.mocked(fsPromises.rm).mockImplementation((file, options) => (String(file).includes('grove-commit')
        ? Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })) : actual.rm(file, options)));
      try {
        write('base.txt', 'mine\n');
        inCwd('add', '.');
        await commitStaged(cwd, 'Mine', await readStaged(cwd));
        expect(inCwd('log', '-1', '--format=%s')).toBe('Mine');

        // One that fails says why, not that a file couldn't be deleted.
        write('base.txt', 'more\n');
        inCwd('add', '.');
        hook('echo not today >&2; exit 1');
        await expect(commitStaged(cwd, 'More', await readStaged(cwd))).rejects.toThrow(/not today/);
      } finally {
        vi.mocked(fsPromises.rm).mockImplementation(actual.rm);
      }
    });

    describe('while another git has the index locked', () => {
      const lock = () => path.join(gitDir(), 'index.lock');
      beforeEach(() => {
        write('base.txt', 'unformatted\n');
        inCwd('add', '.');
        hook('echo formatted > base.txt; git add base.txt; : > "$GIT_DIR/index.lock"');
      });

      it('waits for it', async () => {
        const shown = await readStaged(cwd);
        const real = processHost.runProcess;
        const spy = vi.spyOn(processHost, 'runProcess').mockImplementation(((file: string, args: string[], options: object) => {
          const result = real(file, args, options);
          return args[0] === 'update-index' ? result.catch((e: unknown) => { fs.rmSync(lock()); throw e; }) : result;
        }) as never);
        try {
          expect(await commitStaged(cwd, 'Mine', shown)).toBeUndefined();
        } finally {
          spy.mockRestore();
        }
        expect(inCwd('status', '--porcelain')).toBe('');
      });

      it('says what is still staged when it stays locked, and that the commit was made', async () => {
        const left = "git couldn't update what is staged: base.txt is still staged as before the commit hook changed it. Stage it again before the next commit.";
        expect(await commitStaged(cwd, 'Mine', await readStaged(cwd))).toBe(`The commit was made, but ${left}`);
        expect(inCwd('show', 'HEAD:base.txt')).toBe('formatted');

        hook('echo again > base.txt; git add base.txt; echo not today >&2; exit 1');
        await expect(commitStaged(cwd, 'Mine', await readStaged(cwd))).rejects.toThrow(new RegExp(`not today[^]*Also, ${left}`));
      });
    });
  });
});
