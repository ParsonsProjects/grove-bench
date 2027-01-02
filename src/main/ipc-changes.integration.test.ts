/**
 * What the Changes tab reads (GIT_STATUS, FILE_DIFF, FILE_LINES), from the
 * IPC handlers down to real git. ipc.test.ts covers the handlers with
 * scripted git.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let repo: string;

vi.mock('./worktree-manager.js', () => ({
  worktreeManager: { getWorktree: () => ({ id: 's1', path: repo, branch: 'feat', repoPath: repo, createdAt: 0 }) },
  ThreadBranchMovedError: class extends Error {},
}));
vi.mock('./agent-session.js', () => ({ sessionManager: {} }));
vi.mock('./terminal.js', () => ({ terminalManager: {} }));
vi.mock('./preview.js', () => ({ previewManager: {} }));
vi.mock('./adapters/index.js', () => ({ adapterRegistry: { list: () => [] }, registerClaudeAccount: vi.fn() }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { ipcMain } from 'electron';
import { IPC, type FileDiffOptions, type FileDiffResult, type FileLinesResult, type GitStatusOptions, type GitStatusResult } from '../shared/types.js';
import { registerHandlers } from './ipc.js';

// Real git is slow to start on Windows, and each test runs a dozen commands.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (file: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};
const commit = (files: Record<string, string | Buffer>, message = 'c') => {
  for (const [file, content] of Object.entries(files)) write(file, content);
  run('add', '-A');
  run('commit', '-qm', message);
  return run('rev-parse', 'HEAD');
};
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`).join('');

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, 's1', ...args);
const status = (opts?: GitStatusOptions) => invoke(IPC.GIT_STATUS, opts) as Promise<GitStatusResult>;
const committed = (opts: GitStatusOptions = {}) => status({ scope: 'branch', base: 'main', ...opts });
const diff = (file: string, staged = false, opts?: FileDiffOptions) => invoke(IPC.FILE_DIFF, file, staged, opts) as Promise<FileDiffResult>;
/** The lines a diff adds and removes. */
const changes = async (...args: Parameters<typeof diff>) => {
  const result = await diff(...args);
  if (result.kind !== 'text') return result;
  return result.patch.split('\n').filter((l) => /^[-+](?!--|\+\+)/.test(l));
};
const hashes = async (opts?: GitStatusOptions) => {
  const { entries } = await status(opts);
  return Object.fromEntries(entries.map((e) => [`${e.staged ? 'staged ' : ''}${e.filePath}`, e.contentHash]));
};

beforeAll(() => {
  registerHandlers();
  for (const [channel, handler] of vi.mocked(ipcMain.handle).mock.calls) handlers.set(channel, handler as never);
});

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-changes-'));
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 't');
  run('config', 'user.email', 't@t');
  run('config', 'core.autocrlf', 'false');
  commit({ 'base.txt': lines(30), 'both.txt': 'both\n' });
  run('checkout', '-q', '-b', 'feat');
});

afterEach(() => {
  // Retried: on Windows a git process that just exited can still hold the folder.
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('Committed', () => {
  it('lists the commits only, with counts and content from HEAD', async () => {
    commit({ 'done.ts': 'one\ntwo\n', 'both.txt': 'committed\n' });
    write('done.ts', 'one\ntwo\nnot committed\n');
    write('both.txt', 'edited since\n');
    write('new.ts', 'new\n');

    const { entries, scopeError } = await committed();
    expect(scopeError).toBeUndefined();
    expect(entries).toEqual([
      { filePath: 'both.txt', status: 'modified', staged: false, additions: 1, deletions: 1, contentHash: `100644 ${run('rev-parse', 'main:both.txt')}-100644 ${run('rev-parse', 'HEAD:both.txt')}` },
      { filePath: 'done.ts', status: 'added', staged: false, additions: 2, deletions: 0, contentHash: `000000 ${'0'.repeat(40)}-100644 ${run('rev-parse', 'HEAD:done.ts')}` },
    ]);
    expect(await changes('both.txt', false, { base: 'main' })).toEqual(['-both', '+committed']);
    expect(await changes('done.ts', false, { base: 'main' })).toEqual(['+one', '+two']);
    expect(await invoke(IPC.FILE_LINES, 'done.ts', false, { base: 'main' }) as FileLinesResult).toEqual({ lines: ['one', 'two'] });
  });

  it('shows only what changed in a renamed file', async () => {
    write('moved.txt', lines(30).replace('line 5\n', 'five\n'));
    fs.rmSync(path.join(repo, 'base.txt'));
    commit({});
    expect((await committed()).entries).toMatchObject([{ filePath: 'moved.txt', status: 'renamed', origPath: 'base.txt', additions: 1, deletions: 1 }]);
    expect(await changes('moved.txt', false, { base: 'main', renamedFrom: 'base.txt' })).toEqual(['-line 5', '+five']);
  });

  it('tells when the base side of a file changed, though its own content did not', async () => {
    commit({ 'both.txt': 'mine\n' });
    const hash = async () => (await committed()).entries.find((e) => e.filePath === 'both.txt')!.contentHash;
    const before = await hash();
    run('checkout', '-q', 'main');
    commit({ 'both.txt': 'theirs\n' });
    run('checkout', '-q', 'feat');
    run('merge', '-q', '-s', 'ours', '-m', 'keep mine', 'main');
    expect(await changes('both.txt', false, { base: 'main' })).toEqual(['-theirs', '+mine']);
    expect(await hash()).not.toBe(before);
  });

  it("lists every commit in an open pull request, also those the local base has", async () => {
    run('update-ref', 'refs/remotes/origin/main', 'main');
    commit({ 'one.ts': '1\n' });
    run('branch', '-f', 'main', 'feat');
    commit({ 'two.ts': '2\n' });

    const files = async (opts?: GitStatusOptions) => (await committed(opts)).entries.map((e) => e.filePath);
    expect(await files()).toEqual(['two.ts']);
    expect(await files({ asPr: true })).toEqual(['one.ts', 'two.ts']);
    expect(await changes('one.ts', false, { base: 'main', asPr: true })).toEqual(['+1']);
  });

  it('lists the commits, and what one of them changed by itself', async () => {
    const first = commit({ 'a.ts': 'one\n', 'both.txt': 'first\n' }, 'First, with a comma');
    fs.renameSync(path.join(repo, 'base.txt'), path.join(repo, 'moved.txt'));
    const second = commit({ 'both.txt': 'second\n', 'logo.png': Buffer.from([1, 2]) }, 'Second');
    run('checkout', '-q', 'main');
    commit({ 'theirs.ts': 'theirs\n' }, 'On main');
    run('checkout', '-q', 'feat');
    run('merge', '-q', '-m', 'Merge main', 'main');
    write('both.txt', 'not committed\n');

    const all = await committed();
    expect(all.commits?.map((c) => [c.sha, c.subject])).toEqual([[second, 'Second'], [first, 'First, with a comma']]);
    expect(all).not.toHaveProperty('commit');

    const one = await committed({ commit: second });
    expect(one.commit).toBe(second);
    expect(one.entries).toMatchObject([
      { filePath: 'both.txt', status: 'modified', additions: 1, deletions: 1 },
      { filePath: 'logo.png', status: 'added' },
      { filePath: 'moved.txt', status: 'renamed', origPath: 'base.txt' },
    ]);
    // The tab's count, and the files changed on the branch, are still of all of them.
    expect(one).toMatchObject({ committed: all.committed, changed: all.changed });

    expect(await changes('both.txt', false, { base: 'main', commit: second })).toEqual(['-first', '+second']);
    expect(await changes('both.txt', false, { base: 'main', commit: first })).toEqual(['-both', '+first']);
    expect(await diff('logo.png', false, { base: 'main', commit: second })).toEqual({ kind: 'image', before: null, after: 'data:image/png;base64,AQI=' });
    expect(await invoke(IPC.FILE_LINES, 'both.txt', false, { base: 'main', commit: first })).toEqual({ lines: ['first'] });
  });

  it('lists all of them once the one asked for is amended away, and takes only a commit id', async () => {
    const old = commit({ 'a.ts': 'one\n' });
    run('commit', '-q', '--amend', '-m', 'Reworded');
    const status = await committed({ commit: old });
    expect(status).not.toHaveProperty('commit');
    expect(status.entries.map((e) => e.filePath)).toEqual(['a.ts']);
    await expect(diff('a.ts', false, { base: 'main', commit: '--output=x' })).rejects.toThrow('Not a commit id');
  });

  it('lists a submodule moved to another commit, whatever git is set to ignore', async () => {
    const first = run('rev-parse', 'HEAD');
    write('.gitmodules', '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n');
    fs.mkdirSync(path.join(repo, 'lib'));
    run('add', '.gitmodules');
    run('update-index', '--add', '--cacheinfo', `160000,${first},lib`);
    run('commit', '-qm', 'lib');
    run('branch', '-f', 'main', 'feat');
    const second = commit({ 'x.ts': 'x\n' });
    run('update-index', '--cacheinfo', `160000,${second},lib`);
    run('commit', '-qm', 'move lib');

    expect((await committed()).entries.map((e) => e.filePath)).toEqual(['lib', 'x.ts']);
    expect(await changes('lib', false, { base: 'main' })).toEqual([`-Subproject commit ${first}`, `+Subproject commit ${second}`]);
  });

  it('says there is no merge base only when there is none', async () => {
    expect(await committed({ base: 'gone' })).toMatchObject({ entries: [], scopeError: 'No merge base with gone' });
    run('checkout', '-q', '--orphan', 'other');
    run('commit', '-qm', 'unrelated');
    expect(await committed()).toMatchObject({ entries: [], scopeError: 'No merge base with main' });

    // Git failing for any other reason says nothing about the base.
    run('checkout', '-q', 'feat');
    fs.writeFileSync(path.join(repo, '.git', 'config'), '[broken');
    const broken = await committed();
    expect(broken.scopeError).toBeUndefined();
    expect(broken.error).toBeTruthy();
  });
});

describe('Uncommitted', () => {
  it("compares a staged row by HEAD's and the index's content, and the others by the index's and the file's", async () => {
    write('both.txt', 'staged\n');
    run('add', 'both.txt');
    const before = await hashes();
    expect(before).toEqual({ 'staged both.txt': `100644 ${run('rev-parse', 'HEAD:both.txt')}-100644 ${run('rev-parse', ':both.txt')}` });

    // Edited after staging: the staged diff is still the same.
    write('both.txt', 'staged\nand edited\n');
    const edited = await hashes();
    expect(edited['staged both.txt']).toBe(before['staged both.txt']);
    expect(edited['both.txt']).toBeTruthy();

    // Staging another version changes both rows' diffs, whatever the file holds.
    const other = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'other\n', encoding: 'utf8' }).trim();
    run('update-index', '--cacheinfo', `100644,${other},both.txt`);
    const restaged = await hashes();
    expect(restaged['staged both.txt']).toContain(other);
    expect(restaged['staged both.txt']).not.toBe(before['staged both.txt']);
    expect(restaged['both.txt']).not.toBe(edited['both.txt']);
  });

  it("counts a partly staged file's lines for each row, as its diff shows them", async () => {
    write('both.txt', 'both\nstaged\n');
    write('new.ts', 'one\ntwo\n');
    run('mv', 'base.txt', 'moved.txt');
    write('moved.txt', `${lines(30)}staged\n`);
    run('add', '-A');
    write('both.txt', 'staged\nedited\nmore\n');
    fs.rmSync(path.join(repo, 'new.ts'));
    write('moved.txt', `${lines(29)}staged\n`);

    const { entries } = await status();
    expect(entries.map((e) => [e.filePath, e.staged, e.additions, e.deletions])).toEqual([
      ['both.txt', true, 1, 0],
      ['both.txt', false, 2, 1],
      ['moved.txt', true, 1, 0],
      ['moved.txt', false, 0, 1],
      ['new.ts', true, 2, 0],
      ['new.ts', false, 0, 2],
    ]);
  });

  it('shows where a link leads, never the file there', async ({ skip }) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-outside-'));
    try {
      const secret = path.join(outside, 'secret.txt');
      fs.writeFileSync(secret, 'secret\n');
      try {
        for (const link of ['new.txt', 'new.png']) fs.symlinkSync(secret, path.join(repo, link), 'file');
      } catch (e) {
        // Windows lets only some users make links to files.
        if ((e as NodeJS.ErrnoException).code === 'EPERM') skip();
        throw e;
      }
      for (const link of ['new.txt', 'new.png']) {
        expect(await changes(link)).toEqual([`+${fs.readlinkSync(path.join(repo, link))}`]);
        expect(await invoke(IPC.FILE_LINES, link, false)).toEqual({ lines: [fs.readlinkSync(path.join(repo, link))] });
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('tells when what a row is compared with changed, and only then', async () => {
    run('mv', 'base.txt', 'moved.txt');
    commit({ 'both.txt': 'one\n' }, 'one');
    commit({ 'both.txt': 'two\n' }, 'two');
    write('both.txt', 'three\n');
    const edited = await hashes();
    // Undoing the commit leaves the file as it is, with more changed in it.
    run('reset', '-q', 'HEAD~1');
    const undone = await hashes();
    expect(undone['both.txt']).not.toBe(edited['both.txt']);

    run('add', 'both.txt');
    const staged = await hashes();
    run('reset', '-q', '--soft', 'HEAD~1');
    const all = await hashes();
    expect(all['staged both.txt']).not.toBe(staged['staged both.txt']);
    expect(all['staged moved.txt']).toContain(run('rev-parse', 'HEAD:base.txt'));

    // The rest of a partly staged file is the same diff once that part is committed.
    write('both.txt', 'four\n');
    const partly = await hashes();
    run('commit', '-qm', 'part');
    expect(await hashes()).toEqual({ 'both.txt': partly['both.txt'] });
  });

  it('tells when a file changed with one beside it that has no content to hash, or with hundreds', async () => {
    for (let i = 0; i < 250; i++) write(`many/${i}.txt`, `${i}\n`);
    run('init', '-q', 'nested');
    run('-C', 'nested', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'n');
    write('both.txt', 'one\n');
    const before = await hashes();
    expect(before['many/7.txt']).toBeTruthy();
    write('both.txt', 'two\n');
    const after = await hashes();
    expect(after['many/7.txt']).toBe(before['many/7.txt']);
    expect(after['both.txt']).not.toBe(before['both.txt']);
  });

  it('shows only what changed in a renamed and edited file', async () => {
    run('mv', 'base.txt', 'moved.txt');
    write('moved.txt', lines(30).replace('line 5\n', 'five\n'));
    run('add', '.');
    expect((await status()).entries).toMatchObject([{ filePath: 'moved.txt', origPath: 'base.txt', staged: true, additions: 1, deletions: 1 }]);
    expect(await changes('moved.txt', true, { renamedFrom: 'base.txt' })).toEqual(['-line 5', '+five']);
  });

  it('gives a file taken out of git but kept no line counts of its own', async () => {
    run('rm', '-q', '--cached', 'both.txt');
    const { entries } = await status();
    expect(entries).toMatchObject([{ status: 'deleted', staged: true, deletions: 1 }, { status: 'untracked', staged: false }]);
    expect(entries[1].deletions).toBeUndefined();
  });
});

describe('reverting', () => {
  /** Revert a row as it was shown in `entries`. */
  const revert = (entries: GitStatusResult['entries'], file: string, staged = false) => {
    const rows = entries.filter((e) => e.filePath === file && (staged || !e.staged));
    return invoke(IPC.FILE_REVERT, file, staged, undefined, false, rows.map((e) => e.contentHash)) as Promise<void>;
  };
  const read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8');

  it('goes ahead on what was shown', async () => {
    write('both.txt', 'staged\n');
    run('add', '.');
    write('both.txt', 'edited\n');
    write('new.txt', 'new\n');
    await revert((await status()).entries, 'both.txt');
    expect(read('both.txt')).toBe('staged\n');
    write('both.txt', 'edited\n');
    await revert((await status()).entries, 'both.txt', true);
    expect(read('both.txt')).toBe('both\n');
    await revert((await status()).entries, 'new.txt');
    expect((await status()).entries).toEqual([]);
  });

  it('keeps what was written since', async () => {
    write('both.txt', 'staged\n');
    run('add', '.');
    write('base.txt', 'edited\n');
    write('new.txt', 'new\n');
    const { entries } = await status();
    for (const file of ['both.txt', 'base.txt', 'new.txt']) write(file, 'more work\n');
    for (const [file, staged] of [['both.txt', true], ['base.txt', false], ['new.txt', false]] as const) {
      await expect(revert(entries, file, staged)).rejects.toThrow(`${file} has changed since the list was read. Check it and try again.`);
      expect(read(file)).toBe('more work\n');
    }
    expect(run('show', ':both.txt')).toBe('staged');
  });

  it('does not put back another staged version than the one there was', async () => {
    write('both.txt', 'staged\n');
    run('add', '.');
    write('both.txt', 'edited\n');
    const { entries } = await status();
    run('reset', '-q');
    await expect(revert(entries, 'both.txt')).rejects.toThrow('has changed since');
    expect(read('both.txt')).toBe('edited\n');
  });

  it('knows a file by its size and time where there were too many to read', async () => {
    write('both.txt', 'edited\n');
    const { entries } = await status();
    const { size, mtimeMs } = fs.lstatSync(path.join(repo, 'both.txt'));
    const shown = entries.map((e) => ({ ...e, contentHash: `${e.contentHash!.split('-')[0]}-${size}-${mtimeMs}` }));
    await revert(shown, 'both.txt');
    expect(read('both.txt')).toBe('both\n');
  });

  it('compares the other row when one came without a hash', async () => {
    write('both.txt', 'staged\n');
    run('add', '.');
    write('both.txt', 'edited\n');
    const entries = (await status()).entries.map((e) => (e.staged ? e : { ...e, contentHash: undefined }));
    write('both.txt', 'staged again\n');
    run('add', '.');
    write('both.txt', 'edited again\n');
    await expect(revert(entries, 'both.txt', true)).rejects.toThrow('has changed since');
    expect(read('both.txt')).toBe('edited again\n');
    await revert((await status()).entries.map((e) => (e.staged ? e : { ...e, contentHash: undefined })), 'both.txt', true);
    expect(read('both.txt')).toBe('both\n');
  });
});

describe('the files changed on the branch', () => {
  it('counts each file once, and says which tab lists it', async () => {
    commit({ 'done.ts': 'done\n', 'edited.ts': 'one\n', 'old-name.ts': lines(20), 'dropped.ts': 'x\n' });
    write('edited.ts', 'two\n');
    run('add', 'edited.ts');
    write('edited.ts', 'three\n');
    run('mv', 'old-name.ts', 'new-name.ts');
    fs.rmSync(path.join(repo, 'dropped.ts'));
    run('rm', '-q', '--cached', 'both.txt');

    const files = [
      { filePath: 'both.txt', uncommitted: true },
      { filePath: 'done.ts', committed: true },
      { filePath: 'dropped.ts', committed: true, uncommitted: true, gone: true },
      { filePath: 'edited.ts', committed: true, uncommitted: true },
      { filePath: 'new-name.ts', origPath: 'old-name.ts', committed: true, uncommitted: true },
    ];
    for (const scope of ['working', 'branch'] as const) {
      const result = await status({ scope, base: 'main' });
      expect(result.changed!.sort((a, b) => a.filePath.localeCompare(b.filePath))).toEqual(files);
      expect(result).toMatchObject({ committed: 4, uncommitted: 4 });
      expect(result.conflicts).toBeUndefined();
    }
  });

  it('keep the file another is a copy of, with git set to find copies', async () => {
    commit({ 'source.ts': lines(20) });
    run('config', 'diff.renames', 'copies');
    write('source.ts', `${lines(20)}more\n`);
    write('zcopy.ts', lines(20));
    run('add', '.');
    const result = await status({ base: 'main' });
    expect(result.entries).toMatchObject([{ filePath: 'source.ts' }, { filePath: 'zcopy.ts', status: 'copied', origPath: 'source.ts' }]);
    expect(result.changed).toEqual([{ filePath: 'source.ts', committed: true, uncommitted: true }, { filePath: 'zcopy.ts', uncommitted: true }]);
    expect(result.uncommitted).toBe(2);
  });

  it('are the uncommitted ones without a base, and says a count it has no base for is unknown', async () => {
    write('both.txt', 'edited\n');
    const result = await status({ base: 'gone' });
    expect(result).toMatchObject({ entries: [{ filePath: 'both.txt' }], changed: [{ filePath: 'both.txt', uncommitted: true }], uncommitted: 1 });
    expect(result.committed).toBeUndefined();
    expect(result.scopeError).toBeUndefined();
  });

  it('counts the files in conflict, whichever tab is shown', async () => {
    commit({ 'both.txt': 'mine\n' });
    run('checkout', '-q', 'main');
    commit({ 'both.txt': 'theirs\n' });
    run('checkout', '-q', 'feat');
    expect(() => run('merge', 'main')).toThrow();
    expect(await status()).toMatchObject({ conflicts: 1, entries: [{ status: 'conflicted' }] });
    const result = await committed();
    expect(result.conflicts).toBe(1);
    expect(result.entries.map((e) => [e.filePath, e.status])).toEqual([['both.txt', 'modified']]);
  });
});

describe('an image', () => {
  const png = (text: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0]), Buffer.from(text)]);
  const url = (text: string) => `data:image/png;base64,${png(text).toString('base64')}`;
  const image = (before: string | null, after: string | null) => ({ kind: 'image', before: before && url(before), after: after && url(after) });

  it('is shown before and after what each row changes', async () => {
    run('checkout', '-q', 'main');
    commit({ 'a.png': png('base'), 'gone.png': png('gone') });
    run('checkout', '-q', '-B', 'feat');
    fs.rmSync(path.join(repo, 'gone.png'));
    commit({ 'a.png': png('committed') });
    write('a.png', png('staged'));
    run('add', 'a.png');
    write('a.png', png('on disk'));
    write('new.png', png('new'));

    expect(await diff('a.png', false, { base: 'main' })).toEqual(image('base', 'committed'));
    expect(await diff('gone.png', false, { base: 'main' })).toEqual(image('gone', null));
    expect(await diff('a.png', true)).toEqual(image('committed', 'staged'));
    expect(await diff('a.png')).toEqual(image('staged', 'on disk'));
    expect(await diff('new.png')).toEqual(image(null, 'new'));
    // Git lists it, but has none of its content.
    run('add', '-N', 'new.png');
    expect(await diff('new.png')).toEqual(image(null, 'new'));

    run('add', 'new.png');
    run('mv', 'a.png', 'b.png');
    expect(await diff('b.png', true, { renamedFrom: 'a.png' })).toEqual(image('committed', 'staged'));
  });

  it("shows this branch's side before one in conflict", async () => {
    run('checkout', '-q', 'main');
    commit({ 'a.png': png('base') });
    run('checkout', '-q', '-B', 'feat');
    commit({ 'a.png': png('mine') });
    run('checkout', '-q', 'main');
    commit({ 'a.png': png('theirs') });
    run('checkout', '-q', 'feat');
    expect(() => run('merge', 'main')).toThrow();
    expect(await diff('a.png')).toEqual(image('mine', 'mine'));
  });

  it('is not sent to the window when it is too large', async () => {
    write('big.png', Buffer.alloc(21 * 1024 * 1024));
    expect(await diff('big.png')).toEqual({ kind: 'tooLarge', bytes: 21 * 1024 * 1024 });
    commit({});
    expect(await diff('big.png', false, { base: 'main' })).toMatchObject({ kind: 'tooLarge' });
  });
});

it('a text file that mentions a binary patch is still text', async () => {
  write('both.txt', 'both\nGIT binary patch\n');
  expect(await changes('both.txt')).toEqual(['+GIT binary patch']);
});
