/**
 * Checkpoints against real git: capture, rewind and the index-copy snapshot,
 * in a linked worktree as the app uses them. The unit tests in
 * checkpoints.test.ts script git; these check what git actually does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from './logger.js';
import { CheckpointManager } from './checkpoints.js';
import { MAX_TEXT_FILE_BYTES } from './git.js';

// Real git is slow to start on Windows, and each test runs a dozen commands.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tmp: string;
let wt: string;

const run = (args: string[], cwd: string, env: Record<string, string> = {}) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', ...env },
  }).trim();
/** A new repo whose own config has an identity and no line-ending
 *  conversion: a CI machine has no identity, and Git for Windows turns on
 *  autocrlf, which would change what a rewind writes back. */
const initRepo = (dir: string) => {
  run(['init', '-q', '-b', 'main'], dir);
  run(['config', 'user.name', 't'], dir);
  run(['config', 'user.email', 't@t'], dir);
  run(['config', 'core.autocrlf', 'false'], dir);
};
const write = (rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
  fs.writeFileSync(path.join(wt, rel), content);
};
const read = (rel: string) => fs.readFileSync(path.join(wt, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(wt, rel));

beforeEach(() => {
  vi.clearAllMocks();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ckpt-'));
  // Where By turn writes what it shows, so that goes with the rest.
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, tmp);
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  initRepo(repo);
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\n');
  fs.writeFileSync(path.join(repo, 'a.ts'), 'one\n');
  run(['add', '.'], repo);
  run(['commit', '-qm', 'init'], repo);
  wt = path.join(tmp, 'wt');
  run(['worktree', 'add', '-q', '-b', 'feat', wt], repo);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // Retried: on Windows a git process that just exited can still hold the folder.
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('checkpoints with real git', () => {
  it('snapshots from the worktree index the same tree read-tree HEAD gives', async () => {
    write('a.ts', 'two\n');
    write('src/new.ts', 'new\n');
    write('debug.log', 'ignored\n');
    const mgr = new CheckpointManager();

    expect(await mgr.capture('s1', wt, 'u1')).toBe(true);

    const captured = run(['rev-parse', 'refs/grove/checkpoints/s1/turn/1^{tree}'], wt);
    const idx = path.join(tmp, 'ref-index');
    const env = { GIT_INDEX_FILE: idx };
    run(['read-tree', 'HEAD'], wt, env);
    run(['add', '-A'], wt, env);
    expect(captured).toBe(run(['write-tree'], wt, env));
    // It really took the fast path, not the fallback.
    expect(vi.mocked(logger.debug).mock.calls.some(([m]) => String(m).includes('reading HEAD instead'))).toBe(false);
    // And left the real index alone: nothing staged.
    expect(run(['diff', '--cached', '--name-only'], wt)).toBe('');
  });

  it('keeps one snapshot index for the thread between snapshots, and deletes it with the thread', async () => {
    const index = path.join(tmp, 'repo', '.git', 'worktrees', 'wt', 'grove-snapshot-s1.index');
    const mgr = new CheckpointManager();
    write('src/new.ts', 'new\n');
    await mgr.capture('s1', wt, 'u1');
    write('src/new.ts', 'newer\n');
    fs.rmSync(path.join(wt, 'a.ts'));
    await mgr.capture('s1', wt, 'u2');

    expect(fs.existsSync(index)).toBe(true);
    expect(run(['ls-tree', '-r', '--name-only', 'refs/grove/checkpoints/s1/turn/2'], wt).split('\n')).toEqual(['.gitignore', 'src/new.ts']);
    expect(run(['show', 'refs/grove/checkpoints/s1/turn/2:src/new.ts'], wt)).toBe('newer');

    await mgr.cleanup('s1', wt);
    expect(fs.existsSync(index)).toBe(false);
  });

  it('leaves out files ignored since the last snapshot, by a .gitignore or info/exclude', async () => {
    const mgr = new CheckpointManager();
    write('out/build.js', 'built\n');
    write('notes/todo.md', 'todo\n');
    await mgr.capture('s1', wt, 'u1');
    expect(run(['ls-tree', '-r', '--name-only', 'refs/grove/checkpoints/s1/turn/1'], wt)).toContain('out/build.js');

    write('.gitignore', '*.log\nout/\n');
    await mgr.capture('s1', wt, 'u2');
    fs.appendFileSync(path.join(tmp, 'repo', '.git', 'info', 'exclude'), 'notes/\n');
    await mgr.capture('s1', wt, 'u3');

    const files = (turn: number) => run(['ls-tree', '-r', '--name-only', `refs/grove/checkpoints/s1/turn/${turn}`], wt).split('\n');
    expect(files(2)).toEqual(['.gitignore', 'a.ts', 'notes/todo.md']);
    expect(files(3)).toEqual(['.gitignore', 'a.ts']);
  });

  // Git checks the content of a file changed in the same second as its index
  // was written. A copy of the index timed later would hide that.
  it('snapshots a file edited in the second it was committed, at the same size', async () => {
    // At the start of a second, so the commit and the edit share it (if a
    // slow machine misses it, the test passes without testing anything)...
    await new Promise((r) => setTimeout(r, 1050 - (Date.now() % 1000)));
    write('a.ts', 'uno\n');
    run(['commit', '-qam', 'uno'], wt);
    write('a.ts', 'dos\n');
    // ...and the snapshot in a later one.
    await new Promise((r) => setTimeout(r, 1100));

    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    expect(run(['show', 'refs/grove/checkpoints/s1/turn/1:a.ts'], wt)).toBe('dos');
  });

  it('gives a file\'s lines after a turn for expanding context, unless it\'s over the size limit', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('src/notes.ts', 'one\ntwo\n\n');
    write('dist/bundle.js', 'x'.repeat(5 * 1024 * 1024));

    expect(await mgr.fileLines('s1', wt, 'u1', 'since', 'src/notes.ts')).toEqual({ lines: ['one', 'two', ''] });
    expect(await mgr.fileLines('s1', wt, 'u1', 'since', 'dist/bundle.js')).toBeNull();
  });

  it('counts the lines of a renamed file and one named outside ASCII', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.renameSync(path.join(wt, 'a.ts'), path.join(wt, 'b.ts'));
    write('b.ts', 'one\ntwo\n');
    write('café.ts', 'x\n');

    const { entries } = await mgr.files('s1', wt, 'u1', 'since');

    expect(entries.map(({ filePath, additions, deletions }) => ({ filePath, additions, deletions }))).toEqual([
      { filePath: 'b.ts', additions: 1, deletions: 0 },
      { filePath: 'café.ts', additions: 1, deletions: 0 },
    ]);
  });

  it("shows a renamed file's diff against the file it was, and one with a bracketed name", async () => {
    write('old name.ts', 'one\ntwo\nthree\nfour\nfive\n');
    write('[id].ts', 'was\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.renameSync(path.join(wt, 'old name.ts'), path.join(wt, 'new name.ts'));
    write('new name.ts', 'one\ntwo\nthree\nfour\nsix\n');
    write('[id].ts', 'is\n');
    write('i.ts', 'another file the brackets match\n');

    const { entries } = await mgr.files('s1', wt, 'u1', 'turn');
    const renamed = entries.find((e) => e.filePath === 'new name.ts')!;
    expect(renamed).toMatchObject({ status: 'renamed', origPath: 'old name.ts' });
    const changed = async (file: string, renamedFrom?: string) => {
      const diff = await mgr.fileDiff('s1', wt, 'u1', 'turn', file, renamedFrom);
      return diff.kind === 'text' ? diff.patch.split('\n').filter((l) => /^(rename|[-+](?!--|\+\+))/.test(l)) : diff.kind;
    };
    expect(await changed('new name.ts', renamed.origPath)).toEqual(['rename from old name.ts', 'rename to new name.ts', '-five', '+six']);
    expect(await changed('[id].ts')).toEqual(['-was', '+is']);
  });

  it('lists the files as they are each time it is asked, however soon after the last', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    expect((await mgr.files('s1', wt, 'u1', 'since')).entries).toEqual([]);
    write('late.ts', 'late\n');
    expect((await mgr.files('s1', wt, 'u1', 'since')).entries.map((e) => e.filePath)).toEqual(['late.ts']);
  });

  it("says when git can't be read, rather than that there are no checkpoints", async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    const git = path.join(wt, '.git');
    // Moved, not written over: git hides it on Windows, which refuses that.
    fs.renameSync(git, `${git}-real`);
    fs.writeFileSync(git, 'gitdir: /nowhere\n');
    // Newer git: "gitfile does not point to a valid repository".
    const unreadable = /fatal: .*repository/;
    await expect(mgr.list('s1', wt)).rejects.toThrow(unreadable);
    await expect(mgr.history('s1', wt)).rejects.toThrow(unreadable);
    await expect(mgr.files('s1', wt, 'u1', 'turn')).rejects.toThrow(unreadable);
    await expect(new CheckpointManager().diff('s1', wt, 'u1')).rejects.toThrow(unreadable);
    fs.renameSync(`${git}-real`, git);
    expect((await mgr.list('s1', wt)).map((c) => c.uuid)).toEqual(['u1']);
  });

  it('lists the messages with no checkpoint where they were sent', async () => {
    const mgr = new CheckpointManager();
    await mgr.captureBaseline('s1', wt);
    await mgr.capture('s1', wt, 'u2', 'second');
    await mgr.capture('s1', wt, 'u4', 'fourth');
    const at = Date.now() + 1000;
    const sent = [
      // Before the thread had checkpoints: a copy of another thread, say.
      { uuid: 'u0', text: 'copied', at: at - 86_400_000 },
      ...['u1', 'u2', 'u3', 'u4', 'u5'].map((uuid) => ({ uuid, text: `text ${uuid}`, at })),
    ];
    const list = await mgr.list('s1', wt, sent);
    expect(list.map((c) => [c.uuid, c.missing ?? false])).toEqual([['u5', true], ['u4', false], ['u3', true], ['u2', false], ['u1', true]]);
    // When each was taken, for what was marked done since (the rewind asks).
    expect(list[1].at).toBeGreaterThan(Date.now() - 600_000);
    expect(list[0]).toEqual({ uuid: 'u5', turn: 3, ref: '', text: 'text u5', missing: true });
    // Those from before a /clear have left the thread, which keeps no list of them.
    await mgr.markCleared('s1', wt);
    await mgr.capture('s1', wt, 'u7');
    expect((await mgr.list('s1', wt, [{ uuid: 'u6', text: '', at }, { uuid: 'u7', text: '', at }])).map((c) => c.uuid)).toEqual(['u7', 'u6', 'u4', 'u2']);
  });

  it('leaves out a repository with no commits yet, says so, and goes on', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    for (const dir of ['demo [1]', 'sub/other']) {
      write(`${dir}/in.txt`, 'nested\n');
      run(['init', '-q'], path.join(wt, dir));
    }
    write('sub/b.ts', 'mine\n');

    // From a folder of the project too, which git names the same way.
    expect(await mgr.capture('s1', wt, 'u2')).toBe(true);
    expect(await new CheckpointManager().capture('s2', path.join(wt, 'sub'), 'u1')).toBe(true);
    expect((await mgr.files('s1', wt, 'u1', 'turn')).entries.map((e) => e.filePath)).toEqual(['sub/b.ts']);
    expect((await mgr.history('s1', wt)).leftOut).toEqual(['demo [1]', 'sub/other'].map((dir) => ({ path: dir, why: 'no-commits' })));

    await mgr.restore('s1', wt, 'u1');
    expect(exists('sub/b.ts')).toBe(false);
    expect(read('demo [1]/in.txt')).toBe('nested\n');

    fs.rmSync(path.join(wt, 'demo [1]'), { recursive: true });
    fs.rmSync(path.join(wt, 'sub/other'), { recursive: true });
    expect(await mgr.history('s1', wt)).not.toHaveProperty('leftOut');
  });

  it('says a file is ignored now, rather than deleted, and leaves it out of the counts', async () => {
    write('build/big.js', 'x\n'.repeat(50));
    write('gone.ts', 'x\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('.gitignore', '*.log\nbuild/\n');
    fs.rmSync(path.join(wt, 'gone.ts'));

    const shown = (await mgr.files('s1', wt, 'u1', 'turn')).entries.map(({ filePath, status, nowIgnored, deletions }) => ({ filePath, status, nowIgnored, deletions }));
    expect(shown).toEqual([
      { filePath: '.gitignore', status: 'modified', nowIgnored: undefined, deletions: 0 },
      { filePath: 'build/big.js', status: 'deleted', nowIgnored: true, deletions: undefined },
      { filePath: 'gone.ts', status: 'deleted', nowIgnored: undefined, deletions: 1 },
    ]);
    const counts = { filesChanged: 2, additions: 1, deletions: 1 };
    expect(await mgr.history('s1', wt)).toMatchObject({ entries: [counts], total: counts });

    // Deleted for good, it counts.
    fs.rmSync(path.join(wt, 'build'), { recursive: true });
    expect((await mgr.history('s1', wt)).total).toEqual({ filesChanged: 3, additions: 1, deletions: 51 });
  });

  describe('reading By turn', () => {
    /** Every file in the project's object store. */
    const objects = () => (fs.readdirSync(path.join(tmp, 'repo', '.git', 'objects'), { recursive: true }) as string[]).sort();
    const view = () => path.join(os.tmpdir(), `grove-view-s1-${createHash('sha256').update(wt).digest('hex').slice(0, 8)}`);
    const all = async (mgr: CheckpointManager, uuid: string) => {
      await mgr.history('s1', wt);
      for (const scope of ['turn', 'since', 'full'] as const) {
        const { entries } = await mgr.files('s1', wt, uuid, scope);
        expect(entries.map((e) => e.filePath)).toContain('a.ts');
        expect(await mgr.fileDiff('s1', wt, uuid, scope, 'a.ts')).toMatchObject({ kind: 'text', patch: expect.stringContaining('+two') });
        expect(await mgr.fileLines('s1', wt, uuid, scope, 'a.ts')).toEqual({ lines: ['two'] });
      }
      expect(await mgr.diff('s1', wt, uuid)).toContain('+two');
    };

    it("writes nothing in the project's .git, and checkpoints taken after still have all", async () => {
      // Brought in, for the tree that leaves it out.
      const repo = path.join(tmp, 'repo');
      fs.writeFileSync(path.join(repo, 'main.ts'), 'main\n');
      run(['add', '.'], repo);
      run(['commit', '-qm', 'main'], repo);
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      await new Promise((r) => setTimeout(r, 1100));
      run(['merge', '-q', '--no-edit', 'main'], wt);
      write('a.ts', 'two\n');
      write('src/new.ts', 'new\n');
      const before = objects();

      await all(mgr, 'u1');
      expect(objects()).toEqual(before);

      await mgr.capture('s1', wt, 'u2');
      write('b.ts', 'later\n');
      await mgr.capture('s1', wt, 'u3');
      const captured = objects();
      await all(mgr, 'u1');
      expect(objects()).toEqual(captured);

      // What the checkpoints have, without the folder By turn wrote in.
      fs.rmSync(view(), { recursive: true });
      expect(run(['show', 'refs/grove/checkpoints/s1/turn/2:src/new.ts'], wt)).toBe('new');
      expect(run(['fsck', '--connectivity-only', '--no-dangling', '--no-progress'], repo)).toBe('');
      await mgr.restore('s1', wt, 'u1');
      expect(read('a.ts')).toBe('one\n');
      await mgr.cleanup('s1', wt);
    });

    it('goes on when its folder is deleted', async () => {
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      write('a.ts', 'two\n');
      await all(mgr, 'u1');
      fs.rmSync(view(), { recursive: true });
      await all(mgr, 'u1');
      fs.rmSync(view(), { recursive: true });
      await Promise.all([all(mgr, 'u1'), mgr.diff('s1', wt, 'u1')]);
      await mgr.cleanup('s1', wt);
    });

    it('takes up again with a folder from before, and deletes it with the thread', async () => {
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      write('a.ts', 'two\n');
      await all(mgr, 'u1');
      const index = run(['rev-parse', '--path-format=absolute', '--git-path', 'grove-view-s1.index'], wt);
      expect([fs.existsSync(view()), fs.existsSync(index)]).toEqual([true, true]);

      const reopened = new CheckpointManager();
      await reopened.resume('s1', wt);
      await Promise.all([all(reopened, 'u1'), all(reopened, 'u1'), reopened.capture('s1', wt, 'u2')]);
      await reopened.cleanup('s1', wt);
      expect([fs.existsSync(view()), fs.existsSync(index)]).toEqual([false, false]);
    });
  });

  describe('a file too large to copy', () => {
    /** Takes no room where the disk can leave the rest of a file empty. */
    const writeLarge = (rel: string) => {
      write(rel, 'large\n');
      fs.truncateSync(path.join(wt, rel), 100 * 1024 * 1024 + 1);
    };
    const size = (rel: string) => fs.statSync(path.join(wt, rel)).size;
    const stored = () => run(['ls-tree', '-r', '--name-only', 'refs/grove/checkpoints/s1/kept'], wt).split('\n');

    it('is left out, named, and not touched by a rewind', async () => {
      write('data/grows.bin', 'small\n');
      writeLarge('before.bin');
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      writeLarge('data/grows.bin');
      writeLarge('data/new [1].bin');
      write('a.ts', 'two\n');

      const leftOut = ['before.bin', 'data/grows.bin', 'data/new [1].bin'].map((file) => ({ path: file, why: 'too-large' }));
      expect((await mgr.history('s1', wt)).leftOut).toHaveLength(3);
      expect((await mgr.history('s1', wt)).leftOut).toEqual(expect.arrayContaining(leftOut));
      for (const scope of ['turn', 'since'] as const) {
        expect((await mgr.files('s1', wt, 'u1', scope)).entries.map((e) => e.filePath)).toEqual(['a.ts']);
      }
      expect((await mgr.history('s1', wt)).total).toEqual({ filesChanged: 1, additions: 1, deletions: 1 });
      const [note, , ...patch] = (await mgr.diff('s1', wt, 'u1')).split('\n');
      expect(note).toMatch(/^A rewind leaves these as they are, as checkpoints leave them out: .*data\/grows\.bin \(over 100 MB\)/);
      expect(patch.join('\n')).not.toContain('.bin');

      const copy = await mgr.restore('s1', wt, 'u1');
      expect(read('a.ts')).toBe('one\n');
      expect(stored()).toEqual(['.gitignore', 'a.ts']);
      for (const { path: file } of leftOut) expect(size(file)).toBeGreaterThan(100 * 1024 * 1024);

      // By then small enough to be in the copy made of these files, which
      // still isn't the file the earlier one left out.
      write('before.bin', 'small by now\n');
      await mgr.restoreKept('s1', wt, copy);
      expect(read('a.ts')).toBe('two\n');
      expect(read('before.bin')).toBe('small by now\n');
    });

    it('stops a rewind that would delete it, and goes in when git tracks it', async () => {
      write('data', 'a file\n');
      writeLarge('tracked.bin');
      run(['add', 'tracked.bin'], wt);
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      expect(run(['ls-tree', '--name-only', 'refs/grove/checkpoints/s1/turn/1'], wt)).toContain('tracked.bin');
      fs.rmSync(path.join(wt, 'data'));
      writeLarge('data/new.bin');

      await expect(mgr.restore('s1', wt, 'u1')).rejects.toThrow('data/new.bin is in no copy, as checkpoints leave it out, and restoring data would delete it');
      expect(size('data/new.bin')).toBeGreaterThan(100 * 1024 * 1024);
    });

    it('is left out of a thread that runs in a folder of the repository', async () => {
      writeLarge('sub/in.bin');
      writeLarge('outside.bin');
      const mgr = new CheckpointManager();
      await mgr.capture('s1', path.join(wt, 'sub'), 'u1');
      write('sub/a.ts', 'new\n');

      expect((await mgr.history('s1', path.join(wt, 'sub'))).leftOut?.map((l) => l.path).sort()).toEqual(['outside.bin', 'sub/in.bin']);
      await mgr.restore('s1', path.join(wt, 'sub'), 'u1');
      expect(exists('sub/a.ts')).toBe(false);
      expect(size('sub/in.bin')).toBeGreaterThan(100 * 1024 * 1024);
    });
  });

  it('captures and rewinds where git refuses files whose line endings it would change', async () => {
    run(['config', 'core.autocrlf', 'true'], wt);
    run(['config', 'core.safecrlf', 'true'], wt);
    write('unix.txt', 'one\n');
    write('late.env', 'one\n');
    const mgr = new CheckpointManager();
    expect(await mgr.capture('s1', wt, 'u1')).toBe(true);
    write('a.ts', 'two\n');
    write('.gitignore', '*.log\n*.env\n');
    write('late.env', 'two\n');

    await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\r\n');
    expect(read('unix.txt')).toBe('one\n');
    expect(read('late.env')).toBe('one\r\n');
  });

  it('previews a rewind too long to show as the files it changes', async () => {
    // Colour on even outside a terminal: the preview must still be plain text.
    run(['config', 'color.ui', 'always'], wt);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    // About 300 KB of new lines, past the preview's 250,000 characters.
    write('data/big.txt', Array.from({ length: 10_000 }, (_, i) => `row ${i} of the generated data`).join('\n') + '\n');
    write('src/small.ts', 'small\n');

    const preview = await mgr.diff('s1', wt, 'u1');
    expect(preview).toMatch(/^The full diff is too long to show here\. The files it changes:\n\n/);
    expect(preview).toMatch(/data\/big\.txt \| 10000 \+/);
    expect(preview).toMatch(/src\/small\.ts \| +1 \+/);
    expect(preview).not.toContain('row 1 of');
    expect(preview).not.toContain('\x1b[');
  });

  it('shows an image as it was before and after the turn, not as it is now', async () => {
    const image = (text: string) => `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
    const mgr = new CheckpointManager();
    write('a.png', 'before');
    await mgr.capture('s1', wt, 'u1');
    write('a.png', 'after');
    write('new.png', 'new');
    await mgr.capture('s1', wt, 'u2');
    write('a.png', 'edited since');

    expect(await mgr.fileDiff('s1', wt, 'u1', 'turn', 'a.png')).toEqual({ kind: 'image', before: image('before'), after: image('after') });
    expect(await mgr.fileDiff('s1', wt, 'u1', 'turn', 'new.png')).toEqual({ kind: 'image', before: null, after: image('new') });
    // A renamed one's "before" is under its old name.
    write('moved.png', 'after');
    await mgr.capture('s1', wt, 'u3');
    expect(await mgr.fileDiff('s1', wt, 'u1', 'turn', 'moved.png', 'a.png')).toMatchObject({ before: image('before') });
  });

  it('does not send a turn\'s diff over the size limit to the window', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('dist/bundle.js', 'x'.repeat(5 * 1024 * 1024) + '\n');
    write('src/small.ts', 'small\n');

    // Git is stopped at the limit, rather than read to the end.
    expect(await mgr.fileDiff('s1', wt, 'u1', 'turn', 'dist/bundle.js')).toEqual({ kind: 'tooLarge', bytes: MAX_TEXT_FILE_BYTES, atLeast: true });
    expect(await mgr.fileDiff('s1', wt, 'u1', 'turn', 'src/small.ts')).toMatchObject({ kind: 'text', patch: expect.stringContaining('+small') });
  });

  it('rewinds edits, deletions and new files, leaving ignored files alone', async () => {
    write('a.ts', 'two\n');
    write('keep.ts', 'untracked at the checkpoint\n');
    write('debug.log', 'ignored\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');

    // What a turn might do afterwards.
    write('a.ts', 'three\n');
    fs.rmSync(path.join(wt, 'keep.ts'));
    write('src/added.ts', 'added later\n');
    write('debug.log', 'ignored, changed\n');
    await mgr.capture('s1', wt, 'u2');

    await mgr.restore('s1', wt, 'u1');

    expect(read('a.ts')).toBe('two\n');
    expect(read('keep.ts')).toBe('untracked at the checkpoint\n');
    expect(exists('src/added.ts')).toBe(false);
    expect(read('debug.log')).toBe('ignored, changed\n');
    // Nothing left staged.
    expect(run(['diff', '--cached', '--name-only'], wt)).toBe('');
  });

  // The checkpoint is taken before its turn, so the files as they are at a
  // rewind (the last turn's edits, the user's own) would otherwise be lost.
  it('keeps the files a rewind replaces, brings them back, and swaps back', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');
    await mgr.capture('s1', wt, 'u2');
    write('a.ts', 'three, from the last turn\n');
    write('src/added.ts', 'added by the last turn\n');
    write('notes.md', 'the user\'s own, never in a checkpoint\n');
    write('debug.log', 'ignored\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\n');
    expect(exists('src/added.ts')).toBe(false);
    expect(exists('notes.md')).toBe(false);

    const rewound = await mgr.restoreKept('s1', wt, copy);
    expect(read('a.ts')).toBe('three, from the last turn\n');
    expect(read('src/added.ts')).toBe('added by the last turn\n');
    expect(read('notes.md')).toBe('the user\'s own, never in a checkpoint\n');
    expect(read('debug.log')).toBe('ignored\n');
    expect(run(['diff', '--cached', '--name-only'], wt)).toBe('');

    // Bringing them back kept the rewound files in turn.
    await mgr.restoreKept('s1', wt, rewound);
    expect(read('a.ts')).toBe('one\n');
    expect(exists('notes.md')).toBe(false);
  });

  it('still brings them back after the thread is cleared and another turn', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');
    const copy = await mgr.restore('s1', wt, 'u1');
    await mgr.markCleared('s1', wt);
    await mgr.capture('s1', wt, 'u2');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('a.ts')).toBe('two\n');
  });

  // The rewind puts the older .gitignore back, under which these files no
  // longer count as ignored. The copy leaves them out, so nothing else has them.
  it('leaves files alone that only the .gitignore since the checkpoint ignores', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('.gitignore', '*.log\n.env.local\ndata/\n');
    write('.env.local', 'SECRET=1\n');
    write('data/db.sqlite', 'rows\n');
    write('src/added.ts', 'added by the turn\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('.gitignore')).toBe('*.log\n');
    expect(read('.env.local')).toBe('SECRET=1\n');
    expect(read('data/db.sqlite')).toBe('rows\n');
    expect(exists('src')).toBe(false);

    // Back under the newer rules, they are still there too.
    await mgr.restoreKept('s1', wt, copy);
    expect(read('.gitignore')).toBe('*.log\n.env.local\ndata/\n');
    expect(read('.env.local')).toBe('SECRET=1\n');
    expect(read('data/db.sqlite')).toBe('rows\n');
    expect(read('src/added.ts')).toBe('added by the turn\n');
  });

  it('leaves them alone when the newer .gitignore was committed', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('.gitignore', '*.log\n.env.local\n');
    run(['commit', '-qam', 'ignore .env.local'], wt);
    write('.env.local', 'SECRET=1\n');

    await mgr.restore('s1', wt, 'u1');

    expect(read('.gitignore')).toBe('*.log\n');
    expect(read('.env.local')).toBe('SECRET=1\n');
  });

  it('leaves a file alone that was ignored at the checkpoint and committed since', async () => {
    write('.gitignore', '*.log\n.env\n');
    run(['commit', '-qam', 'ignore .env'], wt);
    write('.env', 'SECRET=1\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('.gitignore', '*.log\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'config in git'], wt);

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('.gitignore')).toBe('*.log\n.env\n');
    expect(read('.env')).toBe('SECRET=1\n');
    await mgr.restoreKept('s1', wt, copy);
    expect(run(['status', '--porcelain'], wt)).toBe('');
  });

  // The checkpoint has the file, so the rewind writes over it.
  it('keeps the newer content of a file ignored since the checkpoint', async () => {
    write('.env', 'OLD\n');
    write('conf/local.json', 'old\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('.gitignore', '*.log\n.env\nconf/\n');
    write('.env', 'NEW\n');
    write('conf/local.json', 'new\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('.env')).toBe('OLD\n');
    expect(read('conf/local.json')).toBe('old\n');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('.env')).toBe('NEW\n');
    expect(read('conf/local.json')).toBe('new\n');
    expect(run(['diff', '--cached', '--name-only'], wt)).toBe('');
  });

  it('keeps an ignored file that is where the checkpoint has a folder', async () => {
    write('cache/a.txt', 'a\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'cache'), { recursive: true });
    write('.gitignore', '*.log\ncache\n');
    write('cache', 'now a file\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('cache/a.txt')).toBe('a\n');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('cache')).toBe('now a file\n');
  });

  it('restores nothing when a folder of ignored files is where the checkpoint has a file', async () => {
    write('data', 'a file\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'data'));
    write('.gitignore', '*.log\ndata/\n');
    write('data/db.sqlite', 'rows\n');
    write('a.ts', 'two\n');

    await expect(mgr.restore('s1', wt, 'u1')).rejects.toThrow(/none were restored: .*data/);
    expect(read('data/db.sqlite')).toBe('rows\n');
    expect(read('a.ts')).toBe('two\n');
  });

  it('replaces a folder of new files with the file the checkpoint has', async () => {
    write('thing', 'a file\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'thing'));
    write('thing/x.ts', 'x\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('thing')).toBe('a file\n');
    await mgr.restoreKept('s1', wt, copy);
    expect(read('thing/x.ts')).toBe('x\n');
  });

  it('deletes new files with unusual names, staged or not, and leaves a nested repository', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('new dir/café [1].ts', 'x\n');
    write('staged.ts', 'x\n');
    run(['add', 'staged.ts'], wt);
    fs.mkdirSync(path.join(wt, 'nested'));
    initRepo(path.join(wt, 'nested'));
    write('nested/n.ts', 'n\n');
    run(['add', '.'], path.join(wt, 'nested'));
    run(['commit', '-qm', 'n'], path.join(wt, 'nested'));

    await mgr.restore('s1', wt, 'u1');

    expect(exists('new dir')).toBe(false);
    expect(exists('staged.ts')).toBe(false);
    expect(read('nested/n.ts')).toBe('n\n');
  });

  it('shows and rewinds past a folder that was turned into a submodule', async () => {
    write('lib/a.js', 'a\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'lib'], wt);
    const sub = path.join(tmp, 'sub');
    fs.mkdirSync(sub);
    initRepo(sub);
    fs.writeFileSync(path.join(sub, 'a.js'), 'a\n');
    run(['add', '.'], sub);
    run(['commit', '-qm', 'sub'], sub);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    run(['rm', '-rq', 'lib'], wt);
    run(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'lib'], wt);
    write('lib/a.js', 'only here\n');
    write('a.ts', 'two\n');

    expect((await mgr.files('s1', wt, 'u1', 'since')).entries.map((e) => e.filePath)).toContain('lib/a.js');
    expect((await mgr.history('s1', wt)).entries).toHaveLength(1);
    await mgr.restore('s1', wt, 'u1');

    expect(read('a.ts')).toBe('one\n');
    expect(read('lib/a.js')).toBe('only here\n');
    expect(exists('lib/.git')).toBe(true);
  });

  it('takes in files on disk outside a sparse checkout, and writes no others there', async () => {
    write('in/x.ts', 'x\n');
    for (const file of ['one', 'two']) write(`out/${file}.ts`, `${file}\n`);
    run(['add', '.'], wt);
    run(['commit', '-qm', 'folders'], wt);
    run(['sparse-checkout', 'set', 'in'], wt);
    expect(exists('out')).toBe(false);
    const mgr = new CheckpointManager();
    write('out/new.ts', 'before\n');
    expect(await mgr.capture('s1', wt, 'u1')).toBe(true);
    write('in/x.ts', 'after\n');
    write('out/new.ts', 'after\n');
    write('out/later.ts', 'later\n');
    write('out/one.ts', 'put here by hand\n');
    const index = run(['ls-files', '-v', '-s'], wt);

    expect((await mgr.files('s1', wt, 'u1', 'since')).entries.map((e) => e.filePath)).toEqual(['in/x.ts', 'out/later.ts', 'out/new.ts', 'out/one.ts']);
    const copy = await mgr.restore('s1', wt, 'u1');
    expect([read('in/x.ts'), read('out/new.ts'), read('out/one.ts')]).toEqual(['x\n', 'before\n', 'one\n']);
    expect([exists('out/later.ts'), exists('out/two.ts')]).toEqual([false, false]);
    expect(run(['ls-files', '-v', '-s'], wt)).toBe(index);

    await mgr.restoreKept('s1', wt, copy);
    expect([read('in/x.ts'), read('out/new.ts'), read('out/later.ts'), read('out/one.ts')]).toEqual(['after\n', 'after\n', 'later\n', 'put here by hand\n']);
    expect(exists('out/two.ts')).toBe(false);
  });

  it('takes in the files of a folder that is no longer a repository of its own', async () => {
    write("it's/demo/x.ts", 'one\n');
    const demo = path.join(wt, "it's", 'demo');
    initRepo(demo);
    run(['add', '.'], demo);
    run(['commit', '-qm', 'x'], demo);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    await mgr.history('s1', wt);
    fs.rmSync(path.join(demo, '.git'), { recursive: true, maxRetries: 5, retryDelay: 200 });
    write("it's/demo/x.ts", 'two\n');

    expect((await mgr.files('s1', wt, 'u1', 'turn')).entries.map((e) => e.filePath)).toContain("it's/demo/x.ts");
    await mgr.capture('s1', wt, 'u2');
    write("it's/demo/x.ts", 'three\n');
    write("it's/demo/new.ts", 'new\n');
    expect((await mgr.files('s1', wt, 'u2', 'since')).entries.map((e) => e.filePath)).toEqual(["it's/demo/new.ts", "it's/demo/x.ts"]);
    await mgr.restore('s1', wt, 'u2');
    expect(read("it's/demo/x.ts")).toBe('two\n');
    expect(exists("it's/demo/new.ts")).toBe(false);
  });

  it('leaves the files of a folder that was a repository at the checkpoint', async () => {
    write('demo/x.ts', 'x\n');
    initRepo(path.join(wt, 'demo'));
    run(['add', '.'], path.join(wt, 'demo'));
    run(['commit', '-qm', 'x'], path.join(wt, 'demo'));
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'demo', '.git'), { recursive: true, maxRetries: 5, retryDelay: 200 });
    write('demo/y/new.ts', 'y\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'the project has it now'], wt);
    write('a.ts', 'two\n');

    const preview = await mgr.diff('s1', wt, 'u1');
    expect(preview).toContain('+two');
    expect(preview).not.toContain('demo');
    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\n');
    expect([read('demo/x.ts'), read('demo/y/new.ts')]).toEqual(['x\n', 'y\n']);

    await mgr.restoreKept('s1', wt, copy);
    expect([read('a.ts'), read('demo/x.ts')]).toEqual(['two\n', 'x\n']);
  });

  it('touches nothing in a repository made in a folder whose files it had', async () => {
    write('thing/old.ts', 'old\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');
    const thing = path.join(wt, 'thing');
    initRepo(thing);
    write('thing/work.ts', 'work\n');
    write('thing/old.ts', 'newer\n');
    run(['add', '.'], thing);
    run(['commit', '-qm', 'work'], thing);

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\n');
    expect(read('thing/work.ts')).toBe('work\n');
    expect(read('thing/old.ts')).toBe('newer\n');
    expect(run(['status', '--porcelain'], thing)).toBe('');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('a.ts')).toBe('two\n');
    expect(run(['status', '--porcelain'], thing)).toBe('');
  });

  it('keeps the skip-worktree mark of a file that was never committed', async () => {
    write('local.json', 'shared\n');
    run(['add', 'local.json'], wt);
    run(['update-index', '--skip-worktree', 'local.json'], wt);
    write('local.json', 'mine\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(run(['ls-files', '-v', 'local.json'], wt)).toBe('S local.json');
    await mgr.restoreKept('s1', wt, copy);

    expect(read('local.json')).toBe('mine\n');
    expect(read('a.ts')).toBe('two\n');
    expect(run(['ls-files', '-v', 'local.json'], wt)).toBe('S local.json');
  });

  it('brings files back where every file git tracks is marked skip-worktree', async () => {
    write('local.json', 'mine\n');
    run(['add', 'local.json'], wt);
    run(['update-index', '--skip-worktree', '.gitignore', 'a.ts', 'local.json'], wt);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('later.ts', 'later\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(exists('later.ts')).toBe(false);
    await mgr.restoreKept('s1', wt, copy);
    expect(read('later.ts')).toBe('later\n');
  });

  it.each([['thing', 'no commits'], ['thing/old.ts', 'no commits'], ['thing', 'a commit'], ['thing/old.ts', 'a commit']])('never touches a repository where %s would come back (%s)', async (file, has) => {
    write(file, 'old\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'thing'), { recursive: true });
    fs.mkdirSync(path.join(wt, 'thing'));
    initRepo(path.join(wt, 'thing'));
    write('thing/work.ts', 'nowhere else\n');
    if (has === 'a commit') {
      run(['add', '.'], path.join(wt, 'thing'));
      run(['commit', '-qm', 'work'], path.join(wt, 'thing'));
    }

    write('a.ts', 'two\n');

    // Git has a repository with a commit at its path, where the file goes:
    // only one of them can be there, so nothing is restored.
    const refused = file === 'thing' && has === 'a commit';
    const why = "thing is in no copy, as it's a git repository of its own";
    const check = mgr.checkRestore('s1', wt, 'u1');
    if (refused) await expect(check).rejects.toThrow(why);
    else await check;
    expect(read('a.ts')).toBe('two\n');
    expect(run(['for-each-ref', 'refs/grove/checkpoints/s1/kept'], wt)).toBe('');
    const restored = mgr.restore('s1', wt, 'u1');
    if (refused) await expect(restored).rejects.toThrow(why);
    else await restored;

    expect(read('a.ts')).toBe(refused ? 'two\n' : 'one\n');
    expect(fs.readdirSync(path.join(wt, 'thing')).sort()).toEqual(['.git', 'work.ts']);
    expect(read('thing/work.ts')).toBe('nowhere else\n');
    expect(exists('thing/.git')).toBe(true);
  });

  // A project can be a folder inside a repository: git names files from the
  // top of the repository unless asked not to.
  it('rewinds a thread that runs in a folder of the repository', async () => {
    write('sub/a.ts', 'one\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'sub'], wt);
    const sub = path.join(wt, 'sub');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', sub, 'u1');
    write('sub/a.ts', 'two\n');
    write('sub/added.ts', 'added\n');
    write('outside.ts', 'not in the folder\n');

    await mgr.restore('s1', sub, 'u1');

    expect(read('sub/a.ts')).toBe('one\n');
    expect(exists('sub/added.ts')).toBe(false);
    expect(read('outside.ts')).toBe('not in the folder\n');
  });

  // Each line in the thread names its own copy, so an older one still works.
  it('brings back an older copy after a later rewind', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'first try\n');
    const firstTry = await mgr.restore('s1', wt, 'u1');
    write('a.ts', 'second try\n');
    await mgr.restore('s1', wt, 'u1');

    await mgr.restoreKept('s1', wt, firstTry);
    expect(read('a.ts')).toBe('first try\n');
  });

  it('keeps the copies out of the checkpoint list, and deletes them with the thread', async () => {
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');
    await mgr.restore('s1', wt, 'u1');
    expect(run(['for-each-ref', '--format=%(refname)', 'refs/grove/'], wt).split('\n'))
      .toEqual(['refs/grove/checkpoints/s1/kept', 'refs/grove/checkpoints/s1/restoring', 'refs/grove/checkpoints/s1/turn/1']);

    expect((await mgr.list('s1', wt)).map((c) => c.uuid)).toEqual(['u1']);
    // A new manager, as after a restart, resumes the turns only.
    const resumed = new CheckpointManager();
    await resumed.resume('s1', wt);
    expect(await resumed.capture('s1', wt, 'u2')).toBe(true);
    expect(run(['for-each-ref', '--format=%(refname)', 'refs/grove/checkpoints/s1/turn/'], wt).split('\n'))
      .toEqual(['refs/grove/checkpoints/s1/turn/1', 'refs/grove/checkpoints/s1/turn/2']);

    await resumed.cleanup('s1', wt);
    expect(run(['for-each-ref', 'refs/grove/'], wt)).toBe('');
  });

  it('brings back only copies it kept for this thread', async () => {
    const mgr = new CheckpointManager();
    const head = run(['rev-parse', 'HEAD'], wt);
    await expect(mgr.restoreKept('s1', wt, head)).rejects.toThrow('There are no kept files to bring back.');

    await mgr.capture('s1', wt, 'u1');
    write('a.ts', 'two\n');
    await mgr.restore('s1', wt, 'u1');
    await expect(mgr.restoreKept('s1', wt, head)).rejects.toThrow('That copy of the files is no longer kept.');
    await expect(mgr.restoreKept('s1', wt, 'f'.repeat(40))).rejects.toThrow('That copy of the files is no longer kept.');
    await expect(mgr.restoreKept('s1', wt, '--all')).rejects.toThrow('That copy of the files is no longer kept.');
    expect(read('a.ts')).toBe('one\n');
  });

  // Claude Code reports in, which is when resume() runs, only after the
  // prompt: the first checkpoint of a reopened thread comes before it.
  it('numbers on from the checkpoints a reopened thread already has', async () => {
    const before = new CheckpointManager();
    await before.captureBaseline('s1', wt);
    for (const n of [1, 2]) {
      await before.capture('s1', wt, `u${n}`);
      write('a.ts', `after ${n}\n`);
    }
    const refs = () => run(['for-each-ref', '--format=%(refname:lstrip=5) %(objectname)', 'refs/grove/checkpoints/s1/turn'], wt).split('\n');
    const old = refs();

    const reopened = new CheckpointManager();
    expect(await reopened.capture('s1', wt, 'u3')).toBe(true);
    await reopened.resume('s1', wt);

    expect(refs().slice(0, 3)).toEqual(old);
    expect((await reopened.list('s1', wt)).map((c) => c.uuid)).toEqual(['u3', 'u2', 'u1']);
    // Rewinding to the newest leaves the earlier ones.
    await reopened.restore('s1', wt, 'u3');
    await reopened.pruneAfter('s1', wt, 'u3');
    expect((await reopened.list('s1', wt)).map((c) => c.uuid)).toEqual(['u3', 'u2', 'u1']);
  });

  describe('with a merge or rebase under way', () => {
    /** main and feat both change a.ts, and main adds a file. */
    const diverge = () => {
      const repo = path.join(tmp, 'repo');
      fs.writeFileSync(path.join(repo, 'a.ts'), 'main\n');
      fs.writeFileSync(path.join(repo, 'main-only.ts'), 'from main\n');
      run(['add', '.'], repo);
      run(['commit', '-qm', 'main work'], repo);
      write('a.ts', 'feat\n');
      run(['commit', '-qam', 'feat work'], wt);
    };
    /** Stops on the conflict, which git reports by failing. */
    const conflict = (...args: string[]) => expect(() => execFileSync('git', args, { cwd: wt, stdio: 'ignore' })).toThrow();

    it.each(['merge', 'rebase'])('refuses to restore to before a %s, and changes nothing', async (kind) => {
      diverge();
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      conflict(kind, 'main');
      const was = { status: run(['status', '--porcelain'], wt), a: read('a.ts') };

      await expect(mgr.checkRestore('s1', wt, 'u1')).rejects.toThrow(`A ${kind} started since then isn't finished`);
      await expect(mgr.restore('s1', wt, 'u1')).rejects.toThrow(`A ${kind} started since then isn't finished`);

      expect({ status: run(['status', '--porcelain'], wt), a: read('a.ts') }).toEqual(was);
      // Aborted, as the error says to, it restores.
      run([kind, '--abort'], wt);
      await mgr.restore('s1', wt, 'u1');
      expect(read('a.ts')).toBe('feat\n');
      expect(run(['branch', '--show-current'], wt)).toBe('feat');
    });

    it('refuses to bring back files kept before the merge', async () => {
      diverge();
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      write('a.ts', 'later\n');
      const copy = await mgr.restore('s1', wt, 'u1');
      conflict('merge', 'main');

      await expect(mgr.restoreKept('s1', wt, copy)).rejects.toThrow("A merge started since then isn't finished");
      expect(exists('main-only.ts')).toBe(true);
    });

    it('restores to a checkpoint taken during the merge, which can then be finished', async () => {
      diverge();
      conflict('merge', 'main');
      const mergeHead = run(['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'], wt);
      const earlier = new Date(Date.now() - 60_000);
      fs.utimesSync(mergeHead, earlier, earlier);
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      fs.rmSync(path.join(wt, 'main-only.ts'));

      await mgr.restore('s1', wt, 'u1');

      write('a.ts', 'both\n');
      run(['add', '-A'], wt);
      run(['commit', '-qm', 'merged'], wt);
      expect(run(['ls-tree', '--name-only', 'HEAD'], wt)).toContain('main-only.ts');
      expect(run(['rev-list', '--count', '--merges', 'HEAD'], wt)).toBe('1');
    });
  });

  it('captures on a branch with no commits yet', async () => {
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    initRepo(empty);
    fs.writeFileSync(path.join(empty, 'first.ts'), 'x\n');

    const mgr = new CheckpointManager();
    expect(await mgr.capture('s2', empty, 'u1')).toBe(true);
    expect(run(['ls-tree', '--name-only', 'refs/grove/checkpoints/s2/turn/1'], empty)).toBe('first.ts');
  });

  // Windows doesn't tell `Button.tsx` from `button.tsx`: git writes the first,
  // then removes the second, which is the same file. (Elsewhere they are two
  // files, and this passes either way.)
  it('rewinds a file and a folder renamed only in letter case, and brings them back', async () => {
    write('Button.tsx', 'button\n');
    write('Src/deep/x.ts', 'x\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'two'], wt);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    run(['mv', 'Button.tsx', 'button.tsx'], wt);
    // git mv can't rename a folder to its own name in one step on Windows.
    run(['mv', 'Src', 'moving'], wt);
    run(['mv', 'moving', 'src'], wt);
    run(['commit', '-qm', 'rename'], wt);

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('Button.tsx')).toBe('button\n');
    expect(read('Src/deep/x.ts')).toBe('x\n');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('button.tsx')).toBe('button\n');
    expect(read('src/deep/x.ts')).toBe('x\n');
    expect(run(['status', '--porcelain'], wt)).toBe('');
  });

  // Git would write every file it doesn't know as it is at the checkpoint,
  // with its own line endings, and stop at one that another program holds open.
  it('leaves files alone that are as they were at the checkpoint', async () => {
    run(['config', 'core.autocrlf', 'true'], wt);
    write('a.ts', 'edited before\n');
    write('notes.md', 'mine\n');
    write('b.ts', 'before\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    const earlier = new Date(Date.now() - 60_000);
    for (const rel of ['a.ts', 'notes.md']) fs.utimesSync(path.join(wt, rel), earlier, earlier);
    const times = () => ['a.ts', 'notes.md'].map((rel) => fs.statSync(path.join(wt, rel)).mtimeMs);
    const before = times();
    write('b.ts', 'after\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('b.ts')).toBe('before\r\n');
    expect(read('a.ts')).toBe('edited before\n');
    expect(read('notes.md')).toBe('mine\n');
    await mgr.restoreKept('s1', wt, copy);
    expect(read('b.ts')).toBe('after\r\n');
    expect(times()).toEqual(before);
  });

  it('restores more files than fit in one git command', async () => {
    const files = Array.from({ length: 300 }, (_, i) => `${'long name '.repeat(8)}[${i}].txt`);
    for (const file of files) write(file, 'before\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    for (const file of files) write(file, 'after\n');

    await mgr.restore('s1', wt, 'u1');
    expect(files.filter((file) => read(file) !== 'before\n')).toEqual([]);
  });

  describe('a file it can\'t change', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'z/d.ts'];

    it('is left, named, and all the others go back', async () => {
      const mgr = new CheckpointManager();
      for (const file of files) write(file, `${file} before\n`);
      await mgr.capture('s1', wt, 'u1');
      for (const file of files) write(file, 'after\n');
      write('data/app.db', 'in use\n');
      write('new.ts', 'new\n');
      // Where the checkpoint has a file, so this one stops that too.
      fs.rmSync(path.join(wt, 'c.ts'));
      write('c.ts/held.db', 'in use\n');
      const rm = fs.promises.rm.bind(fs.promises);
      const held = vi.spyOn(fs.promises, 'rm').mockImplementation(async (file, opts) => {
        if (String(file).endsWith('.db')) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${String(file)}'`), { code: 'EBUSY' });
        return rm(file, opts);
      });

      const err = await mgr.restore('s1', wt, 'u1').then(() => null, (e: unknown) => e as Error & { copy?: string });
      held.mockRestore();
      expect(err?.message).toMatch(/^Couldn't restore (c\.ts\/held\.db, data\/app\.db|data\/app\.db, c\.ts\/held\.db), c\.ts: another program may have them open\. /);
      for (const file of ['a.ts', 'b.ts', 'z/d.ts']) expect(read(file)).toBe(`${file} before\n`);
      expect(exists('new.ts')).toBe(false);
      expect([read('data/app.db'), read('c.ts/held.db')]).toEqual(['in use\n', 'in use\n']);

      // Once it can, the rest goes too, and the first copy still has it all.
      await mgr.restore('s1', wt, 'u1');
      expect(read('c.ts')).toBe('c.ts before\n');
      expect(exists('data')).toBe(false);
      await mgr.restoreKept('s1', wt, err?.copy ?? '');
      expect([read('a.ts'), read('new.ts'), read('c.ts/held.db')]).toEqual(['after\n', 'new\n', 'in use\n']);
    });

    it("deletes nothing when it is the .gitignore, which says what to keep", async () => {
      const mgr = new CheckpointManager();
      write('.gitignore', '.env\n');
      write('.env', 'KEY=1\n');
      write('a.ts', 'before\n');
      await mgr.capture('s1', wt, 'u1');
      write('.gitignore', '');
      write('a.ts', 'after\n');
      write('new.ts', 'new\n');
      const blob = run(['rev-parse', 'refs/grove/checkpoints/s1/turn/1:.gitignore'], wt);
      const object = path.join(tmp, 'repo', '.git', 'objects', blob.slice(0, 2), blob.slice(2));
      fs.chmodSync(object, 0o666);
      fs.rmSync(object);

      const err = await mgr.restore('s1', wt, 'u1').then(() => null, (e: unknown) => e as Error);
      expect(err?.message).toMatch(/^Couldn't restore \.gitignore, /);
      expect([read('.env'), read('new.ts'), read('a.ts')]).toEqual(['KEY=1\n', 'new\n', 'before\n']);
    });

    it('is named without the command git was given', async () => {
      const mgr = new CheckpointManager();
      for (const file of files) write(file, `${file} before\n`);
      await mgr.capture('s1', wt, 'u1');
      for (const file of files) write(file, 'after\n');
      // Git can't write what it no longer has.
      const blob = run(['rev-parse', 'refs/grove/checkpoints/s1/turn/1:b.ts'], wt);
      const object = path.join(tmp, 'repo', '.git', 'objects', blob.slice(0, 2), blob.slice(2));
      fs.chmodSync(object, 0o666);
      fs.rmSync(object);

      const err = await mgr.restore('s1', wt, 'u1').then(() => null, (e: unknown) => e as Error);
      expect(err?.message).toMatch(/^Couldn't restore b\.ts: .+ Everything else went back\. Try again\.$/);
      expect(err?.message).not.toMatch(/checkout-index|Command failed/);
      for (const file of ['a.ts', 'c.ts', 'z/d.ts']) expect(read(file)).toBe(`${file} before\n`);
    });
  });

  // The copy has only the repository's commit, so nothing else has its edits.
  it('restores nothing when a repository is where the checkpoint has a file', async () => {
    write('lib', 'a file\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    fs.rmSync(path.join(wt, 'lib'));
    write('lib/x.ts', 'x\n');
    initRepo(path.join(wt, 'lib'));
    run(['add', '.'], path.join(wt, 'lib'));
    run(['commit', '-qm', 'x'], path.join(wt, 'lib'));
    write('lib/x.ts', 'not committed anywhere\n');
    write('a.ts', 'two\n');

    await expect(mgr.restore('s1', wt, 'u1')).rejects.toThrow(/none were restored: lib is in no copy, as it's a git repository of its own/);
    expect(read('lib/x.ts')).toBe('not committed anywhere\n');
    expect(read('a.ts')).toBe('two\n');
  });

  it('keeps local edits to a file marked assume-unchanged, and the mark', async () => {
    write('config.json', 'default\n');
    write('left.json', 'default\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'config'], wt);
    run(['update-index', '--assume-unchanged', 'config.json', 'left.json'], wt);
    write('config.json', 'my own settings\n');
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('config.json', 'my own settings, changed since\n');
    write('a.ts', 'agent\n');
    expect(await mgr.diff('s1', wt, 'u1')).toContain('my own settings, changed since');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('config.json')).toBe('my own settings\n');
    expect(read('a.ts')).toBe('one\n');
    // Without the mark it would show as a change, and go in the next commit.
    expect(run(['ls-files', '-v', 'config.json', 'left.json'], wt)).toBe('h config.json\nh left.json');
    expect(run(['status', '--porcelain'], wt)).toBe('');

    await mgr.restoreKept('s1', wt, copy);
    expect(read('config.json')).toBe('my own settings, changed since\n');
  });

  // Snapshots never have its local edits, so a rewind would lose them for good.
  it('keeps local edits to a file marked skip-worktree, and the mark, when its committed version changed', async () => {
    write('config.json', 'default\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'config'], wt);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('config.json', 'new default\n');
    write('later.json', 'default\n');
    run(['add', '.'], wt);
    run(['commit', '-qm', 'config changed'], wt);
    run(['update-index', '--skip-worktree', 'config.json', 'later.json'], wt);
    write('config.json', 'my own settings\n');
    write('later.json', 'my own settings\n');
    write('a.ts', 'agent\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\n');
    const mine = () => [read('config.json'), read('later.json'), run(['ls-files', '-v', 'config.json', 'later.json'], wt)];
    expect(mine()).toEqual(['my own settings\n', 'my own settings\n', 'S config.json\nS later.json']);

    await mgr.restoreKept('s1', wt, copy);
    expect(read('a.ts')).toBe('agent\n');
    expect(mine()).toEqual(['my own settings\n', 'my own settings\n', 'S config.json\nS later.json']);
  });

  it('leaves uncommitted edits in a submodule alone, with submodule.recurse on', async () => {
    const sub = path.join(tmp, 'sub');
    fs.mkdirSync(sub);
    initRepo(sub);
    fs.writeFileSync(path.join(sub, 'f.txt'), 'v1\n');
    run(['add', '.'], sub);
    run(['commit', '-qm', 'sub'], sub);
    run(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor'], wt);
    run(['commit', '-qm', 'add vendor'], wt);
    run(['config', 'submodule.recurse', 'true'], wt);
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('vendor/f.txt', 'not committed anywhere\n');
    write('a.ts', 'agent\n');

    await mgr.restore('s1', wt, 'u1');
    expect(read('a.ts')).toBe('one\n');
    expect(read('vendor/f.txt')).toBe('not committed anywhere\n');
  });

  it('rewinds a project that had no files yet, committed since or not', async () => {
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    initRepo(empty);
    wt = empty;
    const mgr = new CheckpointManager();
    await mgr.capture('s1', wt, 'u1');
    write('src/first.ts', 'scaffold\n');

    const copy = await mgr.restore('s1', wt, 'u1');
    expect(exists('src')).toBe(false);
    await mgr.restoreKept('s1', wt, copy);
    expect(read('src/first.ts')).toBe('scaffold\n');

    run(['add', '.'], wt);
    run(['commit', '-qm', 'first'], wt);
    await mgr.restore('s1', wt, 'u1');
    expect(exists('src')).toBe(false);
  });

  describe('with changes staged', () => {
    /** a.ts staged as one version and edited since, staged.ts staged alone. */
    const stageSome = () => {
      write('a.ts', 'staged version\n');
      write('staged.ts', 'new\n');
      run(['add', 'a.ts', 'staged.ts'], wt);
      write('a.ts', 'edited since\n');
    };

    it('brings back what was staged, edits since and all', async () => {
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      stageSome();

      const copy = await mgr.restore('s1', wt, 'u1');
      expect(run(['status', '--porcelain'], wt)).toBe('');
      run(['reflog', 'expire', '--expire=now', '--all'], wt);
      run(['gc', '-q', '--prune=now'], wt);

      const rewound = await mgr.restoreKept('s1', wt, copy);
      expect(run(['show', ':a.ts'], wt)).toBe('staged version');
      expect(read('a.ts')).toBe('edited since\n');
      expect(run(['diff', '--cached', '--name-status'], wt)).toBe('M\ta.ts\nA\tstaged.ts');

      // Nothing was staged when these were kept.
      await mgr.restoreKept('s1', wt, rewound);
      expect(run(['status', '--porcelain'], wt)).toBe('');
    });

    // The old index against a new commit would stage undoing that commit.
    it('stages nothing once the branch has moved on', async () => {
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      stageSome();
      const copy = await mgr.restore('s1', wt, 'u1');
      write('later.ts', 'committed since\n');
      run(['add', '.'], wt);
      run(['commit', '-qm', 'later'], wt);

      await mgr.restoreKept('s1', wt, copy);
      expect(run(['diff', '--cached', '--name-only'], wt)).toBe('');
      expect(read('a.ts')).toBe('edited since\n');
    });
  });

  describe('a restore the app quit during', () => {
    it('leaves its copy to be offered, until it has been', async () => {
      const mgr = new CheckpointManager();
      await mgr.capture('s1', wt, 'u1');
      expect(await mgr.unfinishedRestore('s1', wt)).toBeNull();
      write('a.ts', 'two\n');
      const copy = await mgr.restore('s1', wt, 'u1');

      const reopened = new CheckpointManager();
      const left = await reopened.unfinishedRestore('s1', wt);
      expect(left?.copy).toBe(copy);
      expect(Math.abs(Date.now() - (left?.at ?? 0))).toBeLessThan(60_000);
      await reopened.restoreKept('s1', wt, copy);
      expect(read('a.ts')).toBe('two\n');

      // The first restore's offer says nothing about the second's.
      await reopened.restoreNoted('s1', wt, copy);
      const second = await reopened.unfinishedRestore('s1', wt);
      expect(second?.copy).not.toBe(copy);
      await reopened.restoreNoted('s1', wt, second!.copy);
      expect(await reopened.unfinishedRestore('s1', wt)).toBeNull();
    });
  });
});
