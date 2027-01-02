import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock git module before importing
vi.mock('./git.js', () => {
  const git = vi.fn();
  // Straight through to the mocked git; a test makes it give null (over its limit) itself.
  // No worktree index is found, so snapshots start from read-tree HEAD.
  return { git, gitEnv: vi.fn(), gitExit: vi.fn(), gitPatch: vi.fn((args: string[], cwd: string) => git(args, cwd)), dotGitDir: vi.fn(() => Promise.resolve(null)), gitOperation: vi.fn(async () => null), gitOperationStartedAt: vi.fn(async () => null), inTheWay: vi.fn(async () => null), withGitEnv: (_env: unknown, work: () => unknown) => work() };
});

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// Mock fs. No worktree index is found (dotGitDir gives null), so snapshots
// start from read-tree HEAD unless a test finds one.
vi.mock('node:fs', () => ({
  promises: {
    rm: vi.fn(async () => {}),
    rmdir: vi.fn(async () => {}),
    lstat: vi.fn(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
    writeFile: vi.fn(async () => {}),
    copyFile: vi.fn(async () => {}),
    utimes: vi.fn(async () => {}),
    readFile: vi.fn(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
    stat: vi.fn(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
  },
}));

import { git, gitEnv, gitExit, gitPatch, dotGitDir, inTheWay } from './git.js';
import { CheckpointManager } from './checkpoints.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

const mockGit = vi.mocked(git);
const mockGitEnv = vi.mocked(gitEnv);
const mockGitExit = vi.mocked(gitExit);

/** What diff-tree --raw gives for these paths, each one changed (M) or only
 *  in the tree it compares from (D). */
const rawDiff = (changes: Record<string, 'M' | 'D'>) => Object.entries(changes)
  .map(([file, status]) => `:100644 ${status === 'D' ? '000000' : '100644'} ${'a'.repeat(40)} ${(status === 'D' ? '0' : 'b').repeat(40)} ${status}\0${file}\0`).join('');

/** What diff --raw --numstat gives for these rows of counts. */
const rowsOf = (numstat: string) => {
  const rows = numstat.split('\n');
  return rawDiff(Object.fromEntries(rows.map((row) => [row.split('\t')[2], 'M']))) + rows.map((row) => `${row}\0`).join('');
};

/** The message the last commit-tree was given on its standard input. */
function lastCommitMsg(): string {
  const call = mockGitEnv.mock.calls.filter((c) => c[0][0] === 'commit-tree').at(-1);
  return call?.[3] ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps queued mockResolvedValueOnce answers: one a test
  // didn't use would be handed to the next test's git call.
  mockGit.mockReset();
  mockGitEnv.mockReset();
  mockGitExit.mockReset();
  mockGitExit.mockResolvedValue({ exitCode: 0, stderr: '' });
  vi.mocked(gitPatch).mockReset();
});

describe('CheckpointManager', () => {
  describe('capture()', () => {
    it('runs correct git plumbing sequence and records uuid→ref mapping', async () => {
      mockGitEnv.mockResolvedValue(''); // read-tree, add
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('abc123tree'); // write-tree
      mockGitEnv.mockResolvedValueOnce('def456commit'); // commit-tree
      mockGit.mockResolvedValueOnce(''); // update-ref

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      // Verify gitEnv was called with GIT_INDEX_FILE env
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['read-tree', 'HEAD'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['write-tree'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );

      // Verify commit-tree takes its message on stdin (no -m, for Windows
      // newline compat; no temp file), and carries its own identity so it
      // works where user.name/email are unset
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['commit-tree', 'abc123tree'], '/repo',
        expect.objectContaining({ GIT_AUTHOR_NAME: expect.any(String), GIT_AUTHOR_EMAIL: expect.any(String), GIT_COMMITTER_NAME: expect.any(String), GIT_COMMITTER_EMAIL: expect.any(String) }),
        'grove checkpoint turn=1 uuid=uuid-1',
      );
      expect(fs.promises.writeFile).not.toHaveBeenCalled();
      expect(mockGit).toHaveBeenCalledWith(
        ['update-ref', 'refs/grove/checkpoints/sess1/turn/1', 'def456commit'], '/repo'
      );

      // UUID should be recorded
      expect(mgr.has('sess1', 'uuid-1')).toBe(true);
    });

    it('increments turn counter for subsequent captures', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValue('tree1');
      mockGit.mockResolvedValue('commit1');

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      await mgr.capture('sess1', '/repo', 'uuid-2');

      // Second capture should use turn/2
      const updateRefCalls = mockGit.mock.calls.filter(c => c[0][0] === 'update-ref');
      expect(updateRefCalls[1][0][1]).toContain('turn/2');
    });

    it('captures nothing when it cannot read which turns the thread already has', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockRejectedValueOnce(new Error('git timed out')).mockResolvedValue('oid');
      const mgr = new CheckpointManager();

      expect(await mgr.capture('sess1', '/repo', 'uuid-1')).toBe(false);
      expect(mockGit).not.toHaveBeenCalledWith(expect.arrayContaining(['update-ref']), expect.anything());
      // Read again for the next one.
      expect(await mgr.capture('sess1', '/repo', 'uuid-2')).toBe(true);
    });

    it('swallows capture failures without throwing', async () => {
      mockGitEnv.mockRejectedValue(new Error('git failed'));

      const mgr = new CheckpointManager();
      // Should not throw
      await mgr.capture('sess1', '/repo', 'uuid-1');
      expect(mgr.has('sess1', 'uuid-1')).toBe(false);
    });

    it('serializes concurrent captures via queue', async () => {
      // Hold the first capture on its first git step, so a second capture
      // that didn't wait its turn would start in the meantime.
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      mockGitEnv.mockImplementation(async () => {
        if (mockGitEnv.mock.calls.length === 1) await gate;
        return '';
      });
      mockGit.mockResolvedValue('oid');

      const mgr = new CheckpointManager();
      // Fire two captures concurrently
      const p1 = mgr.capture('sess1', '/repo', 'uuid-1');
      const p2 = mgr.capture('sess1', '/repo', 'uuid-2');
      await new Promise((r) => setTimeout(r, 10));
      expect(mockGitEnv).toHaveBeenCalledTimes(1);

      release();
      expect(await Promise.all([p1, p2])).toEqual([true, true]);
      const refs = mockGit.mock.calls.filter(([args]) => args[0] === 'update-ref').map(([args]) => args[1]);
      expect(refs).toEqual(['refs/grove/checkpoints/sess1/turn/1', 'refs/grove/checkpoints/sess1/turn/2']);
    });

    it('resolves true when the ref was written and false when the capture failed', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      expect(await mgr.capture('sess1', '/repo', 'uuid-1')).toBe(true);

      mockGit.mockRejectedValueOnce(new Error('update-ref: lock held'));
      expect(await mgr.capture('sess1', '/repo', 'uuid-2')).toBe(false);
      expect(mgr.has('sess1', 'uuid-2')).toBe(false);

      // A failed capture must not wedge the queue for the next one
      expect(await mgr.capture('sess1', '/repo', 'uuid-3')).toBe(true);
    });

    describe('the thread\'s snapshot index', () => {
      // A linked worktree, whose index is in its own git dir (dotGitDir reads
      // it from .git: git.test.ts). resolve, as the gitdir is: on Windows it
      // adds the current drive.
      const gitDir = path.resolve('/main/.git/worktrees/wt');
      const realIndex = path.join(gitDir, 'index');
      const snapshotIndex = path.join(gitDir, 'grove-snapshot-sess1.index');
      const viewIndex = path.join(gitDir, 'grove-view-sess1.index');
      const exclude = path.resolve('/main/.git/info/exclude');
      /** Size and time of the files the index is kept against. */
      let stamps: Record<string, number>;
      let added: string;

      beforeEach(() => {
        vi.mocked(dotGitDir).mockResolvedValue(gitDir);
        vi.mocked(fs.promises.readFile).mockImplementation(async (file) => {
          if (file === path.join(gitDir, 'commondir')) return '../..\n';
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        });
        stamps = { [realIndex]: 1, [exclude]: 1 };
        vi.mocked(fs.promises.stat).mockImplementation((async (file: string) => {
          if (!(file in stamps)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          return { size: 100, mtimeMs: stamps[file] };
        }) as unknown as typeof fs.promises.stat);
        added = '';
        mockGitEnv.mockImplementation(async (args: string[]) =>
          args.includes('add') ? added : args[0] === 'write-tree' ? 'tree1' : args[0] === 'commit-tree' ? 'commit1' : '');
        mockGit.mockResolvedValue('');
      });

      afterEach(() => {
        vi.mocked(dotGitDir).mockReset().mockResolvedValue(null);
        vi.mocked(fs.promises.readFile).mockReset().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
        vi.mocked(fs.promises.stat).mockReset().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });

      const copies = () => vi.mocked(fs.promises.copyFile).mock.calls.map(([from, to]) => [String(from), String(to)]);
      const adds = () => mockGitEnv.mock.calls.filter(([args]) => args.includes('add'));

      it('starts as a copy of the worktree index beside it, and is kept for the next snapshot', async () => {
        const mgr = new CheckpointManager();
        expect(await mgr.capture('sess1', '/repo', 'uuid-1', 'hello')).toBe(true);
        expect(await mgr.capture('sess1', '/repo', 'uuid-2')).toBe(true);

        expect(copies()).toEqual([[realIndex, snapshotIndex]]);
        expect(adds()).toEqual([
          [['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: snapshotIndex, LC_ALL: 'C' })],
          [['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: snapshotIndex, LC_ALL: 'C' })],
        ]);
        expect(mockGitEnv).not.toHaveBeenCalledWith(['read-tree', 'HEAD'], expect.anything(), expect.anything());
        // No temp files: the only file removed is a lock a quit snapshot left.
        expect(fs.promises.writeFile).not.toHaveBeenCalled();
        expect(vi.mocked(fs.promises.rm).mock.calls.map(([file]) => String(file))).toEqual([`${snapshotIndex}.lock`]);
      });

      it('starts afresh when the worktree index or the exclude rules change', async () => {
        const mgr = new CheckpointManager();
        await mgr.capture('sess1', '/repo', 'uuid-1');
        stamps[realIndex] = 2; // a commit
        await mgr.capture('sess1', '/repo', 'uuid-2');
        stamps[exclude] = 2; // an exclude Grove added
        await mgr.capture('sess1', '/repo', 'uuid-3');

        expect(copies()).toHaveLength(3);
      });

      it('starts afresh and stages again when a .gitignore changed', async () => {
        const mgr = new CheckpointManager();
        await mgr.capture('sess1', '/repo', 'uuid-1');
        added = "add 'src/a.ts'\nadd 'build/.gitignore'\n";
        await mgr.capture('sess1', '/repo', 'uuid-2');
        added = "add 'notes.gitignore'\n";
        await mgr.capture('sess1', '/repo', 'uuid-3');

        expect(copies()).toHaveLength(2);
        expect(adds().map(([args]) => args)).toEqual([
          ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'],
          ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'], ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'],
          ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'],
        ]);
      });

      it('falls back to HEAD when it fails, and starts afresh after', async () => {
        const mgr = new CheckpointManager();
        await mgr.capture('sess1', '/repo', 'uuid-1');
        mockGitEnv.mockImplementationOnce(async () => { throw new Error('index file corrupt'); });
        expect(await mgr.capture('sess1', '/repo', 'uuid-2')).toBe(true);
        expect(mockGitEnv).toHaveBeenCalledWith(['read-tree', 'HEAD'], '/repo', expect.not.objectContaining({ GIT_INDEX_FILE: snapshotIndex }));
        await mgr.capture('sess1', '/repo', 'uuid-3');

        expect(copies()).toHaveLength(2);
      });

      it('is filled from HEAD when the worktree has no index yet', async () => {
        vi.mocked(fs.promises.copyFile).mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
        const mgr = new CheckpointManager();
        expect(await mgr.capture('sess1', '/repo', 'uuid-1')).toBe(true);

        expect(mockGitEnv).toHaveBeenCalledWith(['read-tree', 'HEAD'], '/repo', { GIT_INDEX_FILE: snapshotIndex });
        expect(adds()[0][2]).toMatchObject({ GIT_INDEX_FILE: snapshotIndex });
      });

      it('has one beside it for the diff views, used one snapshot at a time, and both are deleted with the thread', async () => {
        const mgr = new CheckpointManager();
        let running = 0;
        let most = 0;
        mockGitEnv.mockImplementation(async (args: string[]) => {
          if (!args.includes('add')) return args[0] === 'write-tree' ? 'tree1' : 'commit1';
          most = Math.max(most, ++running);
          await new Promise((r) => setTimeout(r, 5));
          running--;
          return '';
        });
        // One checkpoint, as resolveRef and listRefs read it.
        mockGit.mockImplementation(async (args: string[]) => {
          if (args[0] !== 'for-each-ref') return '';
          return args[1] === '--format=%(refname) %(subject)'
            ? 'refs/grove/checkpoints/sess1/turn/1 grove checkpoint turn=1 uuid=uuid-1'
            : ['refs/grove/checkpoints/sess1/turn/1', 'grove checkpoint turn=1 uuid=uuid-1', '', 'commit1'].join('@@GROVE_SEP@@');
        });

        // The capture's, the Rewind preview's and the history's snapshots.
        await Promise.all([mgr.capture('sess1', '/repo', 'uuid-1'), mgr.diff('sess1', '/repo', 'uuid-1'), mgr.history('sess1', '/repo')]);
        expect(adds()).toHaveLength(3);
        expect(most).toBe(1);

        await mgr.cleanup('sess1', '/repo');
        expect(vi.mocked(fs.promises.rm)).toHaveBeenCalledWith(snapshotIndex, { force: true });
        expect(vi.mocked(fs.promises.rm)).toHaveBeenCalledWith(viewIndex, { force: true });
      });
    });

    it('falls back to an empty index when HEAD cannot be read (branch with no commits)', async () => {
      mockGitEnv.mockImplementation(async (args: string[]) => {
        if (args[0] === 'read-tree' && args[1] === 'HEAD') throw new Error('fatal: Not a valid object name HEAD');
        if (args[0] === 'write-tree') return 'tree-unborn';
        if (args[0] === 'commit-tree') return 'commit-unborn';
        return '';
      });
      mockGit.mockResolvedValue('');

      const mgr = new CheckpointManager();
      expect(await mgr.capture('sess1', '/repo', 'uuid-1')).toBe(true);

      expect(mockGitEnv).toHaveBeenCalledWith(['read-tree', '--empty'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) }));
      expect(mockGit).toHaveBeenCalledWith(['update-ref', 'refs/grove/checkpoints/sess1/turn/1', 'commit-unborn'], '/repo');
    });
  });

  describe('files git cannot read', () => {
    it('names them first in the Rewind preview, if they may have changed since', async () => {
      const leftOut = ['edited.ts', 'deleted.ts', 'as-it-was.ts'].map((file) => ({ path: file, why: 'unreadable' }));
      const note = `left-out=${encodeURIComponent(JSON.stringify(leftOut))}`;
      mockGitEnv.mockResolvedValue('tree');
      mockGit.mockImplementation(async (args: string[]) => {
        if (args.includes('--format=%ct %s')) return `1000 grove checkpoint turn=1 uuid=uuid-1 ${note}`;
        if (args.includes('--format=%(refname) %(subject)')) return `refs/grove/checkpoints/sess1/turn/1 grove checkpoint turn=1 uuid=uuid-1 ${note}`;
        return '';
      });
      const at = (ms: number) => ({ isDirectory: () => false, mtimeMs: ms, ctimeMs: ms }) as fs.Stats;
      vi.mocked(fs.promises.lstat).mockImplementation(async (file) => {
        if (String(file).endsWith('edited.ts')) return at(1_000_500);
        if (String(file).endsWith('as-it-was.ts')) return at(999_000);
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
      const preview = await new CheckpointManager().diff('sess1', '/repo', 'uuid-1');
      vi.mocked(fs.promises.lstat).mockImplementation(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
      expect(preview).toBe("A rewind leaves these as they are, as checkpoints leave them out: edited.ts (couldn't be read), deleted.ts (couldn't be read).\n\n(no changes)");
    });

    const failed = (stderr: string) => Object.assign(new Error('Command failed with exit code 128'), { stderr, stdout: '' });
    const unreadable = (file: string) => `error: open("${file}"): Permission denied\nerror: unable to index file '${file}'\n`;
    /** What each `git add` in turn fails with, until one goes through. */
    const failAdds = (...errors: string[]) => {
      mockGit.mockResolvedValue('');
      mockGitEnv.mockImplementation(async (args: string[]) => {
        const error = args.includes('add') ? errors.shift() : undefined;
        if (error) throw failed(error);
        return args[0] === 'write-tree' ? 'tree1' : args[0] === 'commit-tree' ? 'commit1' : '';
      });
    };

    it('leaves them out, goes on, and notes which in the checkpoint', async () => {
      failAdds(`${unreadable('app.mdf')}fatal: adding files failed\n`, unreadable('app.mdf') + unreadable("data/it's.ldf"));
      const onLeftOut = vi.fn();
      expect(await new CheckpointManager().capture('sess1', '/repo', 'uuid-1', 'hello', onLeftOut)).toBe(true);
      expect(onLeftOut).toHaveBeenCalledWith([{ path: 'app.mdf', why: 'unreadable' }, { path: "data/it's.ldf", why: 'unreadable' }]);

      const adds = mockGitEnv.mock.calls.map(([args]) => args).filter((args) => args.includes('add'));
      expect(adds.at(-1)).toEqual(['-c', 'core.safecrlf=false', 'add', '-A', '--verbose', '--ignore-errors', '--', ':/', ':(top,exclude,literal)app.mdf', ":(top,exclude,literal)data/it's.ldf"]);
      const [subject, , body] = lastCommitMsg().split('\n');
      expect(subject).toMatch(/^grove checkpoint turn=1 uuid=uuid-1 left-out=\S+$/);
      expect(JSON.parse(decodeURIComponent(subject.split('left-out=')[1]))).toEqual([{ path: 'app.mdf', why: 'unreadable' }, { path: "data/it's.ldf", why: 'unreadable' }]);
      expect(body).toBe('text=hello');
    });

    it('gives git the paths on its input when they are too many for a command line', async () => {
      const files = Array.from({ length: 400 }, (_, i) => `${'folder/'.repeat(8)}${i}.mdf`);
      failAdds(unreadable(files[0]), files.map(unreadable).join(''));
      expect(await new CheckpointManager().capture('sess1', '/repo', 'uuid-1')).toBe(true);

      const last = mockGitEnv.mock.calls.filter(([args]) => args.includes('add')).at(-1)!;
      expect(last[0].slice(-2)).toEqual(['--pathspec-from-file=-', '--pathspec-file-nul']);
      expect(last[3]?.split('\0')).toEqual([':/', ...files.map((file) => `:(top,exclude,literal)${file}`)]);
    });

    it('takes no checkpoint when the files can be read but not stored', async () => {
      const full = "error: unable to write file .git/objects/ab/cd: No space left on device\nerror: a.ts: failed to insert into database\nerror: unable to index file 'a.ts'\nfatal: adding files failed\n";
      failAdds(full, full);
      expect(await new CheckpointManager().capture('sess1', '/repo', 'uuid-1')).toBe(false);
    });
  });

  describe('captureBaseline()', () => {
    it('captures the __baseline__ sentinel as turn 1 of a fresh session', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      expect(await mgr.captureBaseline('sess1', '/repo')).toBe(true);

      const msg = lastCommitMsg();
      expect(msg).toContain('uuid=__baseline__');
      expect(mockGit).toHaveBeenCalledWith(['update-ref', 'refs/grove/checkpoints/sess1/turn/1', expect.any(String)], '/repo');
    });

    it('is skipped once the session has turns, so the baseline stays the oldest ref', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      mockGit.mockClear();
      mockGitEnv.mockClear();

      expect(await mgr.captureBaseline('sess1', '/repo')).toBe(false);
      expect(mockGitEnv).not.toHaveBeenCalled();
      expect(mockGit).not.toHaveBeenCalledWith(expect.arrayContaining(['update-ref']), expect.anything());

      // The turn counter was not consumed by the skipped baseline
      await mgr.capture('sess1', '/repo', 'uuid-2');
      expect(mockGit).toHaveBeenCalledWith(['update-ref', 'refs/grove/checkpoints/sess1/turn/2', expect.any(String)], '/repo');
    });

    it('is skipped when git already holds refs for the session, even with no in-memory state', async () => {
      // Fresh manager (app restart) whose provider session id was dropped, so
      // the session starts as "new" but its checkpoint refs are still in git.
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/1 grove checkpoint turn=1 uuid=__baseline__\n' +
        'refs/grove/checkpoints/sess1/turn/2 grove checkpoint turn=2 uuid=uuid-1'
      );
      const mgr = new CheckpointManager();

      expect(await mgr.captureBaseline('sess1', '/repo')).toBe(false);
      expect(mockGit).toHaveBeenCalledWith(['for-each-ref', expect.any(String), 'refs/grove/checkpoints/sess1/'], '/repo');
      expect(mockGitEnv).not.toHaveBeenCalled();
      // The scan also rebuilt the uuid map and the turn counter
      expect(mgr.has('sess1', 'uuid-1')).toBe(true);
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('');
      await mgr.capture('sess1', '/repo', 'uuid-2');
      expect(mockGit).toHaveBeenCalledWith(['update-ref', 'refs/grove/checkpoints/sess1/turn/3', expect.any(String)], '/repo');
    });
  });

  describe('restore()', () => {
    it('unstages, deletes the new files the copy has, then writes those that differ', async () => {
      // Set up a captured checkpoint first
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      mockGit.mockReset();
      const order: string[] = [];
      mockGit.mockImplementation(async (args: string[]) => {
        order.push(args[0]);
        if (args.includes('--show-prefix')) return '';
        if (args[0] === 'rev-parse') return 'abc123';
        if (args.includes('--raw')) return rawDiff({ 'src/a.ts': 'M', 'src/new.ts': 'D', '.env.local': 'D' });
        if (args[0] === 'check-ignore') return '.env.local\0';
        return '';
      });
      mockGitEnv.mockImplementation(async (args: string[]) => (args[0] === 'commit-tree' ? 'kept1\n' : 'tree'));
      mockGitExit.mockImplementation(async (args: string[]) => {
        order.push(args[0]);
        return { exitCode: 0, stderr: '' };
      });
      vi.mocked(inTheWay).mockImplementation(async (_cwd, rel) => ({ path: rel, folder: rel === 'src' }));
      vi.mocked(fs.promises.rm).mockClear();

      await mgr.restore('sess1', '/repo', 'uuid-1');
      vi.mocked(inTheWay).mockImplementation(async () => null);

      expect(mockGit).toHaveBeenCalledWith(
        ['rev-parse', expect.stringContaining('refs/grove/checkpoints/sess1/')], '/repo'
      );
      expect(mockGitEnv).toHaveBeenCalledWith(['read-tree', 'abc123'], '/repo', expect.anything());
      expect(mockGitExit).toHaveBeenCalledWith(
        ['checkout-index', '-f', '-u', '-z', '--stdin'], '/repo', expect.objectContaining({ input: 'src/a.ts\0' })
      );
      expect(mockGit).toHaveBeenCalledWith(
        ['reset', '--quiet', '--', '.'], '/repo'
      );
      expect(order.indexOf('reset')).toBeLessThan(order.indexOf('check-ignore'));
      expect(order.indexOf('check-ignore')).toBeLessThan(order.indexOf('checkout-index'));
      const deleted = vi.mocked(fs.promises.rm).mock.calls.map(([file]) => file);
      expect(deleted).toContain(path.join('/repo', 'src/new.ts'));
      expect(deleted).not.toContain(path.join('/repo', '.env.local'));
      expect(order).not.toContain('clean');
    });

    it('leaves alone a file it could not read at the checkpoint', async () => {
      const mgr = new CheckpointManager();
      const note = ` left-out=${encodeURIComponent(JSON.stringify([{ path: 'app.mdf', why: 'unreadable' }]))}`;
      mockGitEnv.mockResolvedValue('tree');
      mockGit.mockImplementation(async (args: string[]) => {
        if (args.includes('--raw')) return rawDiff({ 'app.mdf': 'D', 'new.ts': 'D' });
        if (args.includes('--format=%s')) return `grove checkpoint turn=1 uuid=uuid-1${note}`;
        if (args.includes('--format=%(refname) %(subject)')) return `refs/grove/checkpoints/sess1/turn/1 grove checkpoint turn=1 uuid=uuid-1${note}`;
        return args[0] === 'rev-parse' && !args.includes('--show-prefix') ? 'abc123' : '';
      });
      vi.mocked(inTheWay).mockImplementation(async (_cwd, rel) => ({ path: rel, folder: false }));

      await mgr.restore('sess1', '/repo', 'uuid-1');
      vi.mocked(inTheWay).mockImplementation(async () => null);

      const deleted = vi.mocked(fs.promises.rm).mock.calls.map(([file]) => file);
      expect(deleted).toContain(path.join('/repo', 'new.ts'));
      expect(deleted).not.toContain(path.join('/repo', 'app.mdf'));
    });

    it('throws when uuid not found', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      await expect(mgr.restore('sess1', '/repo', 'missing')).rejects.toThrow('No checkpoint found');
    });

    // The copy is the only one of the files as they are now.
    it('restores nothing when it cannot keep a copy of the files first', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      mockGit.mockClear();
      mockGit.mockImplementation(async (args: string[]) => (args[0] === 'diff-tree' ? '' : 'abc123'));
      mockGitEnv.mockImplementation(async (args: string[]) => {
        if (args[0] === 'commit-tree') throw new Error('disk full');
        return 'tree';
      });

      await expect(mgr.restore('sess1', '/repo', 'uuid-1'))
        .rejects.toThrow("Couldn't keep a copy of the files as they are, so none were restored: disk full");
      const commands = mockGit.mock.calls.map(([args]) => args[0]);
      expect(mockGitExit).not.toHaveBeenCalled();
      expect(commands).not.toContain('reset');
    });

    // Some files may have changed: the copy made just before is the way back.
    it('gives the copy it kept when restoring fails partway', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      mockGit.mockReset();
      mockGit.mockImplementation(async (args: string[]) => {
        if (args.includes('--raw')) return rawDiff({ 'locked.ts': 'D' });
        if (['ls-files', 'diff-tree', 'check-ignore'].includes(args[0]) || args.includes('--show-prefix')) return '';
        return args[0] === 'for-each-ref' ? '' : 'abc123';
      });
      vi.mocked(inTheWay).mockImplementation(async (_cwd, rel) => ({ path: rel, folder: false }));
      vi.mocked(fs.promises.rm).mockImplementation(async (file) => {
        if (String(file).endsWith('locked.ts')) throw new Error('EBUSY: resource busy or locked');
      });
      mockGitEnv.mockImplementation(async (args: string[]) => (args[0] === 'commit-tree' ? 'kept1\n' : 'tree'));

      const err = await mgr.restore('sess1', '/repo', 'uuid-1').catch((e: unknown) => e);
      vi.mocked(fs.promises.rm).mockImplementation(async () => {});
      vi.mocked(inTheWay).mockImplementation(async () => null);
      expect(err).toMatchObject({ copy: 'kept1' });
      expect((err as Error).message).toBe("Couldn't restore locked.ts: another program may have it open. Everything else went back. Close that program, then try again.");
    });

    // A checkpoint taken mid-restore would record half-restored files.
    it('holds a capture asked for during a restore until the restore is done', async () => {
      mockGitEnv.mockResolvedValue('tree');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      mockGit.mockReset();
      let finishReset!: () => void;
      const order: string[] = [];
      mockGit.mockImplementation(async (args: string[]) => {
        order.push(args[0] === 'update-ref' ? `update-ref ${args[1]}` : args[0]);
        if (args[0] === 'reset') await new Promise<void>((r) => { finishReset = r; });
        return ['for-each-ref', 'diff-tree', 'ls-files'].includes(args[0]) ? '' : 'abc123';
      });

      const restoring = mgr.restore('sess1', '/repo', 'uuid-1');
      await vi.waitFor(() => expect(finishReset).toBeDefined());
      const capturing = mgr.capture('sess1', '/repo', 'uuid-2');
      await new Promise((r) => setTimeout(r, 20));
      expect(order.some((c) => c.includes('/turn/2'))).toBe(false);

      finishReset();
      await restoring;
      await capturing;
      expect(order.some((c) => c.includes('/turn/2'))).toBe(true);
    });

    // Each copy's parent is the one before, so none becomes unreachable.
    it('chains each copy to the one before', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      mockGit.mockReset();
      mockGit.mockImplementation(async (args: string[]) => (args[0] === 'for-each-ref' ? 'previous\n' : ['diff-tree', 'ls-files'].includes(args[0]) ? '' : 'abc123'));
      mockGitEnv.mockImplementation(async (args: string[]) => (args[0] === 'commit-tree' ? 'kept2\n' : 'tree'));

      expect(await mgr.restore('sess1', '/repo', 'uuid-1')).toBe('kept2');
      expect(mockGitEnv).toHaveBeenCalledWith(['commit-tree', 'tree', '-p', 'previous'], '/repo', expect.anything(), 'grove kept files');
    });
  });

  describe('diff()', () => {
    it('diffs the checkpoint against a tree of the current working tree (so new/untracked files show)', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      mockGit.mockClear();
      mockGitEnv.mockClear();
      // diff() builds the current working tree in a temp index, then tree-vs-tree diffs.
      mockGitEnv.mockResolvedValueOnce(''); // read-tree HEAD
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('currentTreeOid'); // write-tree
      mockGit.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce(''); // the checkpoint's subject, ls-files -v, diff-tree
      mockGit.mockResolvedValueOnce('diff --git a/new.ts b/new.ts\n+added line'); // git diff

      const result = await mgr.diff('sess1', '/repo', 'uuid-1');
      expect(result).toContain('+added line');

      // Stages the current working tree (incl. untracked) into a temp index.
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['read-tree', 'HEAD'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['-c', 'core.safecrlf=false', 'add', '-A', '--verbose'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );
      expect(mockGitEnv).toHaveBeenCalledWith(
        ['write-tree'], '/repo', expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) })
      );
      // Diffs the checkpoint ref against that current tree (not bare `git diff <ref>`,
      // which omits untracked files).
      expect(mockGit).toHaveBeenCalledWith(
        ['diff', '--no-color', expect.stringContaining('refs/grove/checkpoints/sess1/'), 'currentTreeOid', '--', '.'], '/repo'
      );
    });

    it('lists the files a rewind changes when its diff is too long to show', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('currentTreeOid'); // write-tree
      vi.mocked(gitPatch).mockResolvedValueOnce(null); // the diff, over the limit
      mockGit.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce(''); // the checkpoint's subject, ls-files -v, diff-tree
      mockGit.mockResolvedValueOnce(' big.txt | 20000 ++++----\n 1 file changed');
      expect(await mgr.diff('sess1', '/repo', 'uuid-1')).toBe('The full diff is too long to show here. The files it changes:\n\n big.txt | 20000 ++++----\n 1 file changed');
      expect(gitPatch).toHaveBeenCalledWith(['diff', '--no-color', expect.stringContaining('refs/grove/checkpoints/sess1/'), 'currentTreeOid', '--', '.'], '/repo', 250_000);
      expect(mockGit).toHaveBeenLastCalledWith(['diff', '--stat', '--stat-count=1000', '--no-color', expect.any(String), 'currentTreeOid', '--', '.'], '/repo');
    });

    it('throws when there is no checkpoint, rather than give that as the diff', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      await expect(mgr.diff('sess1', '/repo', 'missing')).rejects.toThrow('There is no checkpoint for this message');
    });

    it('returns "(no changes)" when diff is empty', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      mockGit.mockClear();
      mockGitEnv.mockClear();
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('currentTreeOid'); // write-tree
      mockGit.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce(''); // the checkpoint's subject, ls-files -v, diff-tree
      mockGit.mockResolvedValueOnce(''); // empty diff

      const result = await mgr.diff('sess1', '/repo', 'uuid-1');
      expect(result).toBe('(no changes)');
    });
  });

  describe('cleanup()', () => {
    it('deletes all session refs', async () => {
      mockGit.mockResolvedValueOnce('refs/grove/checkpoints/sess1/turn/1\nrefs/grove/checkpoints/sess1/turn/2');
      mockGit.mockResolvedValue(''); // update-ref -d calls

      const mgr = new CheckpointManager();
      await mgr.cleanup('sess1', '/repo');

      expect(mockGit).toHaveBeenCalledWith(
        ['for-each-ref', '--format=%(refname)', 'refs/grove/checkpoints/sess1/'], '/repo'
      );
      // In one git call, not one each.
      expect(mockGit).toHaveBeenCalledWith(['update-ref', '--stdin'], '/repo', {
        input: 'delete refs/grove/checkpoints/sess1/turn/1\ndelete refs/grove/checkpoints/sess1/turn/2\n',
      });
      expect(mockGit).toHaveBeenCalledTimes(2);
    });

    it('deletes them one at a time when the batch fails', async () => {
      mockGit.mockResolvedValueOnce('refs/grove/checkpoints/sess1/turn/1\nrefs/grove/checkpoints/sess1/turn/2');
      mockGit.mockRejectedValueOnce(new Error('cannot lock ref'));
      mockGit.mockResolvedValue('');

      await new CheckpointManager().cleanup('sess1', '/repo');

      expect(mockGit).toHaveBeenCalledWith(['update-ref', '-d', 'refs/grove/checkpoints/sess1/turn/1'], '/repo');
      expect(mockGit).toHaveBeenCalledWith(['update-ref', '-d', 'refs/grove/checkpoints/sess1/turn/2'], '/repo');
    });

    it('handles no refs gracefully', async () => {
      mockGit.mockRejectedValue(new Error('no refs'));
      const mgr = new CheckpointManager();
      // Should not throw
      await mgr.cleanup('sess1', '/repo');
    });
  });

  describe('has()', () => {
    it('returns true for captured uuid', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');
      expect(mgr.has('sess1', 'uuid-1')).toBe(true);
    });

    it('returns false for unknown uuid', () => {
      const mgr = new CheckpointManager();
      expect(mgr.has('sess1', 'unknown')).toBe(false);
    });

    it('returns false for unknown session', () => {
      const mgr = new CheckpointManager();
      expect(mgr.has('unknown', 'uuid-1')).toBe(false);
    });
  });

  describe('list()', () => {
    it('returns empty array for unknown session', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      const result = await mgr.list('unknown', '/repo');
      expect(result).toEqual([]);
    });

    it('returns empty array when no refs exist', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      expect(await mgr.list('sess1', '/repo', [{ uuid: 'u1', text: '', at: 1 }])).toEqual([]);
    });

    it('throws when git fails, rather than say there are none', async () => {
      mockGit.mockRejectedValueOnce(new Error('git error'));
      await expect(new CheckpointManager().list('sess1', '/repo')).rejects.toThrow('git error');
    });

    it('returns checkpoints sorted newest-first', async () => {
      const SEP = '@@GROVE_SEP@@';
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=uuid-a${SEP}text=hello\n` +
        `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=uuid-c${SEP}text=third\n` +
        `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-b${SEP}text=second`
      );

      const mgr = new CheckpointManager();
      const result = await mgr.list('sess1', '/repo');

      expect(result).toHaveLength(3);
      expect(result[0]).toEqual({ uuid: 'uuid-c', turn: 3, ref: 'refs/grove/checkpoints/sess1/turn/3', text: 'third' });
      expect(result[1]).toEqual({ uuid: 'uuid-b', turn: 2, ref: 'refs/grove/checkpoints/sess1/turn/2', text: 'second' });
      expect(result[2]).toEqual({ uuid: 'uuid-a', turn: 1, ref: 'refs/grove/checkpoints/sess1/turn/1', text: 'hello' });
    });

    it('returns checkpoints without text when body is empty', async () => {
      const SEP = '@@GROVE_SEP@@';
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=uuid-a${SEP}`
      );

      const mgr = new CheckpointManager();
      const result = await mgr.list('sess1', '/repo');

      expect(result).toHaveLength(1);
      expect(result[0].text).toBeUndefined();
    });

    it('skips lines without uuid', async () => {
      const SEP = '@@GROVE_SEP@@';
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=uuid-a${SEP}text=hello\n` +
        `refs/grove/checkpoints/sess1/turn/2${SEP}malformed line${SEP}`
      );

      const mgr = new CheckpointManager();
      const result = await mgr.list('sess1', '/repo');
      expect(result).toHaveLength(1);
      expect(result[0].uuid).toBe('uuid-a');
    });

    it('filters out __baseline__ checkpoint', async () => {
      const SEP = '@@GROVE_SEP@@';
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=__baseline__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-a${SEP}text=first\n` +
        `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=uuid-b${SEP}text=second`
      );

      const mgr = new CheckpointManager();
      const result = await mgr.list('sess1', '/repo');

      expect(result).toHaveLength(2);
      expect(result.every(c => c.uuid !== '__baseline__')).toBe(true);
      expect(result[0].uuid).toBe('uuid-b');
      expect(result[1].uuid).toBe('uuid-a');
    });

    it('flags turns before the latest __clear__ marker and hides the marker itself', async () => {
      const SEP = '@@GROVE_SEP@@';
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=__baseline__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-a${SEP}text=old\n` +
        `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=__clear__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/4${SEP}grove checkpoint turn=4 uuid=uuid-b${SEP}text=older-clear\n` +
        `refs/grove/checkpoints/sess1/turn/5${SEP}grove checkpoint turn=5 uuid=__clear__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/6${SEP}grove checkpoint turn=6 uuid=uuid-c${SEP}text=new`
      );

      const mgr = new CheckpointManager();
      const result = await mgr.list('sess1', '/repo');

      expect(result.map(c => [c.uuid, c.beforeClear ?? false])).toEqual([
        ['uuid-c', false],
        ['uuid-b', true],
        ['uuid-a', true],
      ]);
    });

    it('calls git for-each-ref with correct args', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      await mgr.list('sess1', '/repo');

      const SEP = '@@GROVE_SEP@@';
      expect(mockGit).toHaveBeenCalledWith(
        ['for-each-ref', `--format=%(refname)${SEP}%(subject)${SEP}%(body)${SEP}%(objectname)${SEP}%(committerdate:unix)`, 'refs/grove/checkpoints/sess1/'],
        '/repo'
      );
    });
  });

  describe('capture() with text', () => {
    it('includes text in commit message with double newline for body separation', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('tree1'); // write-tree
      mockGitEnv.mockResolvedValueOnce('commit1'); // commit-tree
      mockGit.mockResolvedValueOnce(''); // update-ref

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1', 'Fix the login bug');

      const msg = lastCommitMsg();
      // Subject line should have uuid
      expect(msg).toContain('uuid=uuid-1');
      // Body should be separated by blank line and contain text=
      expect(msg).toContain('\n\ntext=Fix the login bug');

      // commit-tree takes it on stdin, not -m
      const commitTreeCall = mockGitEnv.mock.calls.find(c => c[0][0] === 'commit-tree');
      expect(commitTreeCall![0]).toEqual(['commit-tree', 'tree1']);
    });

    it('strips \\r\\n from text for Windows compatibility', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce('tree1');
      mockGitEnv.mockResolvedValueOnce('commit1');
      mockGit.mockResolvedValueOnce('');

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1', 'line1\r\nline2\nline3');

      const msg = lastCommitMsg();
      expect(msg).toContain('text=line1 line2 line3');
    });

    it('truncates text to 200 characters', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce('tree1');
      mockGitEnv.mockResolvedValueOnce('commit1');
      mockGit.mockResolvedValueOnce('');

      const longText = 'a'.repeat(300);
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1', longText);

      const msg = lastCommitMsg();
      const textPart = msg.split('text=')[1];
      expect(textPart).toHaveLength(200);
    });

    it('omits text line when text is empty', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce('tree1');
      mockGitEnv.mockResolvedValueOnce('commit1');
      mockGit.mockResolvedValueOnce('');

      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      const msg = lastCommitMsg();
      expect(msg).not.toContain('text=');
      expect(msg).not.toContain('\n\n');
    });
  });

  describe('markCleared()', () => {
    it('captures a __clear__ sentinel through the normal capture path, continuing the turn count', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGitEnv.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('tree1').mockResolvedValueOnce('commit1');
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-1');

      mockGitEnv.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('tree2').mockResolvedValueOnce('commit2');
      mockGit.mockResolvedValueOnce('');
      await mgr.markCleared('sess1', '/repo');

      expect(mockGit).toHaveBeenCalledWith(
        ['update-ref', 'refs/grove/checkpoints/sess1/turn/2', 'commit2'], '/repo'
      );
      const msg = lastCommitMsg();
      expect(msg).toContain('uuid=__clear__');
      // Real refs are never deleted by a clear
      expect(mockGit).not.toHaveBeenCalledWith(expect.arrayContaining(['update-ref', '-d']), expect.anything());
      expect(mgr.has('sess1', 'uuid-1')).toBe(true);
    });
  });

  describe('waitForPending()', () => {
    it('resolves immediately when no session exists', async () => {
      const mgr = new CheckpointManager();
      await mgr.waitForPending('unknown'); // should not throw
    });

    it('waits for in-flight capture to complete', async () => {
      let resolveCapture!: () => void;
      const capturePromise = new Promise<void>(r => { resolveCapture = r; });
      let captureStarted = false;

      mockGitEnv.mockImplementation(async () => {
        captureStarted = true;
        await capturePromise;
        return '';
      });
      mockGit.mockResolvedValue('oid');

      const mgr = new CheckpointManager();
      const capP = mgr.capture('sess1', '/repo', 'uuid-1');

      // Start waiting — should not resolve until capture finishes
      let waitDone = false;
      const waitP = mgr.waitForPending('sess1').then(() => { waitDone = true; });

      // Give microtasks a chance to settle
      await new Promise(r => setTimeout(r, 10));
      expect(captureStarted).toBe(true);
      expect(waitDone).toBe(false);

      // Release the capture
      resolveCapture();
      await Promise.all([capP, waitP]);
      expect(waitDone).toBe(true);
    });
  });

  describe('pruneAfter()', () => {
    it('deletes refs with turns after the rewind point', async () => {
      // Set up captures for turns 1-3
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a');
      await mgr.capture('sess1', '/repo', 'uuid-b');
      await mgr.capture('sess1', '/repo', 'uuid-c');

      mockGit.mockClear();
      // for-each-ref returns all refs
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/1\n' +
        'refs/grove/checkpoints/sess1/turn/2\n' +
        'refs/grove/checkpoints/sess1/turn/3'
      );
      // update-ref -d calls
      mockGit.mockResolvedValue('');

      await mgr.pruneAfter('sess1', '/repo', 'uuid-a');

      // Should delete turns 2 and 3 but not turn 1, in one git call
      expect(mockGit).toHaveBeenCalledWith(['update-ref', '--stdin'], '/repo', {
        input: 'delete refs/grove/checkpoints/sess1/turn/2\ndelete refs/grove/checkpoints/sess1/turn/3\n',
      });
    });

    it('removes pruned uuids from in-memory map', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a');
      await mgr.capture('sess1', '/repo', 'uuid-b');

      expect(mgr.has('sess1', 'uuid-b')).toBe(true);

      mockGit.mockClear();
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/1\n' +
        'refs/grove/checkpoints/sess1/turn/2'
      );
      mockGit.mockResolvedValue('');

      await mgr.pruneAfter('sess1', '/repo', 'uuid-a');

      expect(mgr.has('sess1', 'uuid-a')).toBe(true);
      expect(mgr.has('sess1', 'uuid-b')).toBe(false);
    });

    it('resets turnCount so next capture continues from rewind point', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a'); // turn 1
      await mgr.capture('sess1', '/repo', 'uuid-b'); // turn 2
      await mgr.capture('sess1', '/repo', 'uuid-c'); // turn 3

      mockGit.mockClear();
      // for-each-ref for pruneAfter
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/1\n' +
        'refs/grove/checkpoints/sess1/turn/2\n' +
        'refs/grove/checkpoints/sess1/turn/3'
      );
      mockGit.mockResolvedValue('');

      await mgr.pruneAfter('sess1', '/repo', 'uuid-a'); // rewind to turn 1

      // Next capture should be turn 2
      mockGitEnv.mockResolvedValue('');
      mockGit.mockClear();
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce('newtree');
      mockGit.mockResolvedValueOnce('newcommit');
      mockGit.mockResolvedValueOnce('');

      await mgr.capture('sess1', '/repo', 'uuid-d');

      const updateRefCalls = mockGit.mock.calls.filter(c => c[0][0] === 'update-ref');
      expect(updateRefCalls[0][0][1]).toContain('turn/2');
    });

    it('does nothing when uuid is not found', async () => {
      // resolveRef will do a fallback scan via for-each-ref, returning no matches
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      // Should not throw
      await mgr.pruneAfter('sess1', '/repo', 'missing');
      // Only the resolveRef fallback call, no update-ref -d calls
      const deleteRefCalls = mockGit.mock.calls.filter(c => c[0][0] === 'update-ref');
      expect(deleteRefCalls).toHaveLength(0);
    });

    it('handles for-each-ref failure gracefully', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a');

      mockGit.mockClear();
      // for-each-ref fails
      mockGit.mockRejectedValueOnce(new Error('git error'));

      // Should not throw
      await mgr.pruneAfter('sess1', '/repo', 'uuid-a');
    });
  });

  describe('history()', () => {
    const SEP = '@@GROVE_SEP@@';
    const REFS_OUTPUT =
      `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=__baseline__${SEP}\n` +
      `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-a${SEP}text=first\n` +
      `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=uuid-b${SEP}text=second`;

    it('computes per-turn stats between consecutive checkpoints and cumulative total', async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(REFS_OUTPUT); // listRefs
      // writeWorkingTree
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('wtTree'); // write-tree
      // numstat turn/2 → turn/3 (binary file counts as changed, no lines)
      mockGit.mockResolvedValueOnce(rowsOf('10\t2\tsrc/a.ts\n-\t-\tassets/img.png'));
      // numstat turn/3 → working tree
      mockGit.mockResolvedValueOnce(rowsOf('1\t1\tsrc/b.ts'));
      // cumulative: oldest ref (baseline) → working tree
      mockGit.mockResolvedValueOnce(rowsOf('11\t3\tsrc/a.ts\n1\t1\tsrc/b.ts\n-\t-\tassets/img.png'));

      const result = await mgr.history('sess1', '/repo');

      // Baseline is excluded; entries are newest-first
      expect(result.entries).toEqual([
        { uuid: 'uuid-b', turn: 3, text: 'second', filesChanged: 1, additions: 1, deletions: 1 },
        { uuid: 'uuid-a', turn: 2, text: 'first', filesChanged: 2, additions: 10, deletions: 2 },
      ]);
      expect(result.total).toEqual({ filesChanged: 3, additions: 12, deletions: 4 });

      // Per-turn diff is checkpoint N vs checkpoint N+1
      expect(mockGit).toHaveBeenCalledWith(
        ['diff', '--raw', '--numstat', '-z', '--no-abbrev', 'refs/grove/checkpoints/sess1/turn/2', 'refs/grove/checkpoints/sess1/turn/3', '--', '.'],
        '/repo'
      );
      // The latest turn diffs against the working tree snapshot
      expect(mockGit).toHaveBeenCalledWith(
        ['diff', '--raw', '--numstat', '-z', '--no-abbrev', 'refs/grove/checkpoints/sess1/turn/3', 'wtTree', '--', '.'],
        '/repo'
      );
      // Cumulative total anchors at the oldest ref (baseline)
      expect(mockGit).toHaveBeenCalledWith(
        ['diff', '--raw', '--numstat', '-z', '--no-abbrev', 'refs/grove/checkpoints/sess1/turn/1', 'wtTree', '--', '.'],
        '/repo'
      );
    });

    it('skips the __clear__ sentinel as an entry but uses it as the end of the preceding turn', async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=__baseline__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-a${SEP}text=first\n` +
        `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=__clear__${SEP}\n` +
        `refs/grove/checkpoints/sess1/turn/4${SEP}grove checkpoint turn=4 uuid=uuid-b${SEP}text=after`
      );
      mockGitEnv.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce('wtTree');
      mockGit.mockResolvedValueOnce(rowsOf('1\t0\ta')); // turn/2 → turn/3 (clear marker)
      mockGit.mockResolvedValueOnce(rowsOf('2\t0\tb')); // turn/4 → working tree
      mockGit.mockResolvedValueOnce(rowsOf('3\t0\tc')); // total

      const result = await mgr.history('sess1', '/repo');

      expect(result.entries.map(e => e.uuid)).toEqual(['uuid-b', 'uuid-a']);
      expect(mockGit).toHaveBeenCalledWith(
        ['diff', '--raw', '--numstat', '-z', '--no-abbrev', 'refs/grove/checkpoints/sess1/turn/2', 'refs/grove/checkpoints/sess1/turn/3', '--', '.'],
        '/repo'
      );
    });

    it('returns empty result when no refs exist', async () => {
      mockGit.mockResolvedValueOnce('');
      const mgr = new CheckpointManager();
      const result = await mgr.history('sess1', '/repo');
      expect(result).toEqual({ entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 } });
    });

    it('throws when for-each-ref fails', async () => {
      mockGit.mockRejectedValueOnce(new Error('git error'));
      await expect(new CheckpointManager().history('sess1', '/repo')).rejects.toThrow('git error');
    });

    it("throws when a turn's changes can't be counted, rather than say it had none", async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(
        `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=uuid-a${SEP}text=only`
      );
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce('');
      mockGitEnv.mockResolvedValueOnce('wtTree');
      mockGit.mockRejectedValueOnce(new Error('bad diff')); // per-turn numstat

      await expect(mgr.history('sess1', '/repo')).rejects.toThrow('bad diff');
    });
  });

  describe('history() numstat cache', () => {
    const SEP = '@@GROVE_SEP@@';
    // for-each-ref output including the object id (fourth field)
    const REFS_WITH_OIDS =
      `refs/grove/checkpoints/sess1/turn/1${SEP}grove checkpoint turn=1 uuid=__baseline__${SEP}${SEP}aaa111\n` +
      `refs/grove/checkpoints/sess1/turn/2${SEP}grove checkpoint turn=2 uuid=uuid-a${SEP}text=first${SEP}bbb222\n` +
      `refs/grove/checkpoints/sess1/turn/3${SEP}grove checkpoint turn=3 uuid=uuid-b${SEP}text=second${SEP}ccc333`;

    function mockWorkingTree(oid: string) {
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce(oid); // write-tree
    }

    it('reuses cached numstat for checkpoint pairs and an unchanged working tree', async () => {
      const mgr = new CheckpointManager();

      // First call: all three numstats run
      mockGit.mockResolvedValueOnce(REFS_WITH_OIDS);
      mockWorkingTree('wtTree');
      mockGit.mockResolvedValueOnce(rowsOf('10\t2\tsrc/a.ts')); // turn/2 → turn/3
      mockGit.mockResolvedValueOnce(rowsOf('1\t1\tsrc/b.ts')); // turn/3 → wtTree
      mockGit.mockResolvedValueOnce(rowsOf('11\t3\tsrc/a.ts\n1\t1\tsrc/b.ts')); // baseline → wtTree
      const first = await mgr.history('sess1', '/repo');
      const numstatCallsAfterFirst = mockGit.mock.calls.filter((c) => c[0][0] === 'diff').length;
      expect(numstatCallsAfterFirst).toBe(3);

      // Second call with the same working tree: only for-each-ref runs
      mockGit.mockResolvedValueOnce(REFS_WITH_OIDS);
      mockWorkingTree('wtTree');
      const second = await mgr.history('sess1', '/repo');
      const numstatCallsAfterSecond = mockGit.mock.calls.filter((c) => c[0][0] === 'diff').length;
      expect(numstatCallsAfterSecond).toBe(3);
      expect(second).toEqual(first);
    });

    it('keeps the counts of a thread of many hundreds of turns', async () => {
      const mgr = new CheckpointManager();
      const refs = Array.from({ length: 700 }, (_, i) =>
        `refs/grove/checkpoints/sess1/turn/${i + 1}${SEP}grove checkpoint turn=${i + 1} uuid=u${i + 1}${SEP}${SEP}oid${i + 1}`).join('\n');
      const counted = async (tree: string) => {
        mockGit.mockClear();
        mockGit.mockImplementation(async (args: string[]) => (args[0] === 'for-each-ref' ? refs : ''));
        mockWorkingTree(tree);
        await mgr.history('sess1', '/repo');
        return mockGit.mock.calls.filter((c) => c[0][0] === 'diff').length;
      };
      expect(await counted('tree0')).toBe(701);
      // Each later message: the last turn and the total.
      for (let i = 1; i <= 5; i++) expect(await counted(`tree${i}`)).toBe(2);
    });

    it('recomputes only the working-tree pairs when the tree changes', async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(REFS_WITH_OIDS);
      mockWorkingTree('wtTree');
      mockGit.mockResolvedValueOnce(rowsOf('10\t2\tsrc/a.ts'));
      mockGit.mockResolvedValueOnce(rowsOf('1\t1\tsrc/b.ts'));
      mockGit.mockResolvedValueOnce(rowsOf('11\t3\tsrc/a.ts\n1\t1\tsrc/b.ts'));
      await mgr.history('sess1', '/repo');
      mockGit.mockClear();

      mockGit.mockResolvedValueOnce(REFS_WITH_OIDS);
      mockWorkingTree('wtTree2');
      mockGit.mockResolvedValueOnce(rowsOf('5\t5\tsrc/b.ts')); // turn/3 → wtTree2
      mockGit.mockResolvedValueOnce(rowsOf('15\t7\tsrc/a.ts\n5\t5\tsrc/b.ts')); // baseline → wtTree2
      const result = await mgr.history('sess1', '/repo');

      const diffCalls = mockGit.mock.calls.filter((c) => c[0][0] === 'diff');
      expect(diffCalls).toHaveLength(2);
      expect(diffCalls.every((c) => c[0][6] === 'wtTree2')).toBe(true);
      expect(result.entries.find((e) => e.uuid === 'uuid-a')).toMatchObject({ additions: 10, deletions: 2 });
      expect(result.entries.find((e) => e.uuid === 'uuid-b')).toMatchObject({ additions: 5, deletions: 5 });
      expect(result.total).toEqual({ filesChanged: 2, additions: 20, deletions: 12 });
    });
  });

  describe('range()', () => {
    const SEP = '@@GROVE_SEP@@';
    const refLine = (turn: number, uuid: string) => `refs/grove/checkpoints/sess1/turn/${turn}${SEP}grove checkpoint turn=${turn} uuid=${uuid}${SEP}`;

    it('spans a turn from its checkpoint to the next, without a working-tree snapshot', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a'); // turn 1
      await mgr.capture('sess1', '/repo', 'uuid-b'); // turn 2

      mockGit.mockClear();
      mockGitEnv.mockClear();
      mockGit.mockResolvedValueOnce(`${refLine(1, 'uuid-a')}\n${refLine(2, 'uuid-b')}`); // listRefs
      expect(await mgr.range('sess1', '/repo', 'uuid-a', 'turn')).toEqual({ from: 'refs/grove/checkpoints/sess1/turn/1', to: 'refs/grove/checkpoints/sess1/turn/2' });
      expect(mockGitEnv).not.toHaveBeenCalled();
    });

    it('spans the latest turn to the working tree', async () => {
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      const mgr = new CheckpointManager();
      await mgr.capture('sess1', '/repo', 'uuid-a'); // turn 1

      mockGit.mockClear();
      mockGitEnv.mockClear();
      mockGit.mockResolvedValueOnce(refLine(1, 'uuid-a')); // listRefs
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('wtTree'); // write-tree
      expect(await mgr.range('sess1', '/repo', 'uuid-a', 'turn')).toEqual({ from: 'refs/grove/checkpoints/sess1/turn/1', to: 'wtTree' });
    });

    it('spans the whole thread from the oldest checkpoint by turn, though git lists refs by name', async () => {
      const mgr = new CheckpointManager();
      // for-each-ref sorts by name, so turn 10 comes before turn 2.
      mockGit.mockResolvedValueOnce(`${refLine(10, 'uuid-b')}\n${refLine(2, 'uuid-a')}`);
      mockGitEnv.mockResolvedValueOnce(''); // read-tree
      mockGitEnv.mockResolvedValueOnce(''); // ls-files
      mockGitEnv.mockResolvedValueOnce(''); // add -A
      mockGitEnv.mockResolvedValueOnce('wtTree'); // write-tree
      expect(await mgr.range('sess1', '/repo', '', 'full')).toEqual({ from: 'refs/grove/checkpoints/sess1/turn/2', to: 'wtTree' });
    });

    it('is null without the checkpoint, or without any for the whole thread', async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(''); // resolveRef's scan
      expect(await mgr.range('sess1', '/repo', 'missing', 'turn')).toBeNull();
      mockGit.mockResolvedValueOnce(''); // listRefs
      expect(await mgr.range('sess1', '/repo', '', 'full')).toBeNull();
    });
  });

  describe('files()', () => {
    it('says why a comparison has no files when its checkpoints are missing', async () => {
      const mgr = new CheckpointManager();
      mockGit.mockResolvedValueOnce(''); // listRefs
      expect(await mgr.files('sess1', '/repo', '', 'full')).toEqual({ entries: [], scopeError: 'No checkpoints found for this thread' });
      mockGit.mockResolvedValueOnce(''); // resolveRef's scan
      expect(await mgr.files('sess1', '/repo', 'missing', 'turn')).toEqual({ entries: [], scopeError: 'No checkpoint found for this message' });
    });
  });

  describe('resume()', () => {
    it('rebuilds state from existing refs', async () => {
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/1 grove checkpoint turn=1 uuid=uuid-a\n' +
        'refs/grove/checkpoints/sess1/turn/2 grove checkpoint turn=2 uuid=uuid-b'
      );

      const mgr = new CheckpointManager();
      await mgr.resume('sess1', '/repo');

      expect(mgr.has('sess1', 'uuid-a')).toBe(true);
      expect(mgr.has('sess1', 'uuid-b')).toBe(true);
    });

    it('sets turnCount to max existing turn', async () => {
      mockGit.mockResolvedValueOnce(
        'refs/grove/checkpoints/sess1/turn/3 grove checkpoint turn=3 uuid=uuid-c'
      );

      const mgr = new CheckpointManager();
      await mgr.resume('sess1', '/repo');

      // Next capture should use turn/4
      mockGitEnv.mockResolvedValue('');
      mockGit.mockResolvedValue('oid');
      await mgr.capture('sess1', '/repo', 'uuid-d');

      const updateRefCalls = mockGit.mock.calls.filter(c => c[0][0] === 'update-ref');
      const lastRef = updateRefCalls[updateRefCalls.length - 1][0][1];
      expect(lastRef).toContain('turn/4');
    });

    it('handles no existing refs gracefully', async () => {
      mockGit.mockRejectedValue(new Error('no refs'));
      const mgr = new CheckpointManager();
      // Should not throw
      await mgr.resume('sess1', '/repo');
      expect(mgr.has('sess1', 'anything')).toBe(false);
    });
  });
});
