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

describe('Uncommitted', () => {
  it("compares a staged row by the index's content and the others by the file's", async () => {
    write('both.txt', 'staged\n');
    run('add', 'both.txt');
    const before = await hashes();
    expect(before).toEqual({ 'staged both.txt': run('rev-parse', ':both.txt') });

    // Edited after staging: the staged diff is still the same.
    write('both.txt', 'staged\nand edited\n');
    const edited = await hashes();
    expect(edited['staged both.txt']).toBe(before['staged both.txt']);
    expect(edited['both.txt']).toBeTruthy();

    // Staging another version changes both rows' diffs, whatever the file holds.
    const other = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'other\n', encoding: 'utf8' }).trim();
    run('update-index', '--cacheinfo', `100644,${other},both.txt`);
    const restaged = await hashes();
    expect(restaged['staged both.txt']).toBe(other);
    expect(restaged['both.txt']).not.toBe(edited['both.txt']);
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
});
