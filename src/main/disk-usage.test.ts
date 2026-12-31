/** Which folders of a worktree can go, with real git, and what they take. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { measureTree, refilledFolders } from './disk-usage.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tmp: string;
let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const write = (file: string, content = 'x') => {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-disk-')));
  root = path.join(tmp, 'wt');
  fs.mkdirSync(root);
  git('init', '-q');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('refilledFolders', () => {
  it('lists packages and caches that git ignores, wherever they are', async () => {
    write('.gitignore', 'node_modules\n.next/\n');
    write('apps/web/index.ts');
    for (const dir of ['node_modules/a/node_modules/b', 'apps/web/node_modules/c', 'apps/web/.next', 'new/node_modules/d']) write(`${dir}/f`);
    expect((await refilledFolders(root)).sort()).toEqual(['apps/web/.next', 'apps/web/node_modules', 'new/node_modules', 'node_modules']);
  });

  it('leaves out ones git would show or tracks, and every other ignored file', async () => {
    write('.gitignore', 'dist/\n.env\nsub/\n');
    for (const file of ['node_modules/a/f', 'dist/result.csv', '.env', 'sub/notes.md']) write(file);
    expect(await refilledFolders(root)).toEqual([]);

    write('.gitignore', 'node_modules\n');
    write('vendor/node_modules/kept/f');
    git('add', '-f', 'vendor/node_modules/kept/f');
    write('vendor/node_modules/other/f');
    expect(await refilledFolders(root)).toEqual(['node_modules']);
  });

  it('takes target and venv only from the tools that make them', async () => {
    write('.gitignore', 'target/\nvenv/\n');
    for (const file of ['target/f', 'venv/f', 'rust/target/f', 'rust/Cargo.toml', 'py/venv/pyvenv.cfg']) write(file);
    expect((await refilledFolders(root)).sort()).toEqual(['py/venv', 'rust/target']);
  });

  it('leaves out a folder that is a link, or behind one', async () => {
    fs.mkdirSync(path.join(tmp, 'outside', 'node_modules', 'a'), { recursive: true });
    write('.gitignore', 'node_modules\nlink\n');
    fs.symlinkSync(path.join(tmp, 'outside', 'node_modules'), path.join(root, 'node_modules'), 'junction');
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(root, 'link'), 'junction');
    expect(await refilledFolders(root)).toEqual([]);
  });
});

describe('measureTree', () => {
  it('adds up everything, and the folders asked for apart', async () => {
    write('a.txt', 'x'.repeat(100));
    write('node_modules/p/f', 'x'.repeat(1000));
    write('apps/node_modules/f', 'x'.repeat(10));
    const { bytes, folders } = await measureTree({ root, folders: ['node_modules', 'apps/node_modules'] });
    expect(folders).toEqual([1000, 10]);
    const rest = (await measureTree({ root: path.join(root, '.git'), folders: [] })).bytes;
    expect(bytes).toBe(1110 + rest);
  });

  it('counts neither files with other hard links nor what links lead to', async () => {
    fs.writeFileSync(path.join(tmp, 'store'), 'x'.repeat(500));
    fs.mkdirSync(path.join(tmp, 'outside'));
    fs.writeFileSync(path.join(tmp, 'outside', 'f'), 'x'.repeat(500));
    write('dir/own', 'x'.repeat(5));
    fs.linkSync(path.join(tmp, 'store'), path.join(root, 'dir', 'linked'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(root, 'dir', 'junction'), 'junction');
    expect((await measureTree({ root: path.join(root, 'dir'), folders: [] })).bytes).toBe(5);
  });
});
