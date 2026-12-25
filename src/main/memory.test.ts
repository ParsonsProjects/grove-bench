import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import * as memory from './memory.js';

let tmpDir: string;
let REPO: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-memory-paths-'));
  REPO = path.join(tmpDir, 'test-repo');
  vi.mocked(app.getPath).mockReturnValue(tmpDir);
  memory.ensureRepoMemory(REPO);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function putFile(relativePath: string, content: string): string {
  const full = path.join(memory.getMemoryDir(REPO), relativePath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

describe('Grove\'s own files (names starting with _)', () => {
  it('refuses to write any of them', () => {
    for (const p of ['_index.json.md', '_pruned-sessions/1-sessions__a.md', '_compact-backup/x/repo/a.md', 'repo/_draft.md', 'sessions\\_x.md']) {
      expect(() => memory.writeMemoryFile(REPO, p, 'x'), p).toThrow(/starting with _/);
    }
    expect(fs.existsSync(path.join(memory.getMemoryDir(REPO), '_pruned-sessions'))).toBe(false);
  });

  it('refuses to delete any of them, so the archive\'s only copies stay', () => {
    const archived = putFile('_pruned-sessions/1764950400000-sessions__fix.md', '# old note');
    const backup = putFile('_compact-backup/2026-01-01/repo/a.md', 'backup');
    expect(() => memory.deleteMemoryFile(REPO, '_pruned-sessions/1764950400000-sessions__fix.md')).toThrow(/starting with _/);
    expect(() => memory.deleteMemoryFile(REPO, '_compact-backup/2026-01-01/repo/a.md')).toThrow(/starting with _/);
    expect(() => memory.deleteMemoryFile(REPO, '_index.json')).toThrow(/starting with _/);
    expect(fs.existsSync(archived)).toBe(true);
    expect(fs.existsSync(backup)).toBe(true);
  });

  it('reads archived thread notes, however the path is spelled', () => {
    putFile('_pruned-sessions/1764950400000-sessions__fix.md', '# old note');
    expect(memory.readMemoryFile(REPO, '_pruned-sessions/1764950400000-sessions__fix.md')).toBe('# old note');
    expect(memory.readMemoryFile(REPO, './_pruned-sessions/1764950400000-sessions__fix.md')).toBe('# old note');
  });

  it('sees _ names behind backslashes too, as Windows reads them', () => {
    expect(() => memory.readMemoryFile(REPO, 'x\\_compact-backup\\a.md')).toThrow(/starting with _/);
    expect(() => memory.deleteMemoryFile(REPO, '_pruned-sessions\\1-sessions__a.md')).toThrow(/starting with _/);
  });

  it('reads none of the others', () => {
    putFile('_compact-backup/2026-01-01/repo/a.md', 'backup');
    putFile('_pruned-sessions/nested/a.md', 'nested');
    expect(() => memory.readMemoryFile(REPO, '_index.json')).toThrow(/starting with _/);
    expect(() => memory.readMemoryFile(REPO, '_compact.json')).toThrow(/starting with _/);
    expect(() => memory.readMemoryFile(REPO, '_compact-backup/2026-01-01/repo/a.md')).toThrow(/starting with _/);
    expect(() => memory.readMemoryFile(REPO, '_pruned-sessions/nested/a.md')).toThrow(/starting with _/);
  });

  it('leaves ordinary files as they were', () => {
    memory.writeMemoryFile(REPO, 'repo/overview.md', 'hello');
    expect(memory.readMemoryFile(REPO, 'repo/overview.md')).toBe('hello');
    expect(memory.deleteMemoryFile(REPO, 'repo/overview.md')).toBe(true);
    expect(memory.readMemoryFile(REPO, 'repo/overview.md')).toBeNull();
  });

  it('still refuses paths outside the memory folder', () => {
    expect(() => memory.readMemoryFile(REPO, '../other/a.md')).toThrow(/Invalid memory path/);
    expect(() => memory.writeMemoryFile(REPO, '_pruned-sessions/../../x.md', 'x')).toThrow(/Invalid memory path/);
  });
});

describe('isArchivedNotePath', () => {
  it('is a file directly in the archive folder', () => {
    expect(memory.isArchivedNotePath('_pruned-sessions/1-sessions__a.md')).toBe(true);
    expect(memory.isArchivedNotePath('_pruned-sessions\\1-sessions__a.md-2')).toBe(true);
    expect(memory.isArchivedNotePath('_pruned-sessions')).toBe(false);
    expect(memory.isArchivedNotePath('_pruned-sessions/a/b.md')).toBe(false);
    expect(memory.isArchivedNotePath('sessions/a.md')).toBe(false);
  });
});

describe('deleteArchivedNote', () => {
  it('deletes a note in the archive', () => {
    const full = putFile('_pruned-sessions/1764950400000-sessions__fix.md', '# old');
    expect(memory.deleteArchivedNote(REPO, '_pruned-sessions/1764950400000-sessions__fix.md')).toBe(true);
    expect(fs.existsSync(full)).toBe(false);
    expect(memory.deleteArchivedNote(REPO, '_pruned-sessions/1764950400000-sessions__fix.md')).toBe(false);
  });

  it('says when it couldn\'t delete a note that is there', () => {
    // A folder can't be unlinked, even as root, so this fails the way a
    // locked or read-only file would on Windows
    const folder = path.join(memory.getMemoryDir(REPO), '_pruned-sessions', '1764950400000-sessions__dir.md');
    fs.mkdirSync(folder, { recursive: true });
    expect(() => memory.deleteArchivedNote(REPO, '_pruned-sessions/1764950400000-sessions__dir.md')).toThrow();
    expect(fs.existsSync(folder)).toBe(true);
  });

  it('deletes nothing outside it', () => {
    const live = putFile('sessions/fix.md', '# live');
    const backup = putFile('_compact-backup/x.md', 'b');
    for (const p of ['sessions/fix.md', '_compact-backup/x.md', '_pruned-sessions/../sessions/fix.md', '_pruned-sessions', '../_pruned-sessions/x.md']) {
      expect(() => memory.deleteArchivedNote(REPO, p), p).toThrow(/Not an archived thread note/);
    }
    expect(fs.existsSync(live)).toBe(true);
    expect(fs.existsSync(backup)).toBe(true);
  });
});

describe('writeMemoryFileIfUnchanged', () => {
  it('creates a file only when the name is free', () => {
    expect(memory.writeMemoryFileIfUnchanged(REPO, 'repo/new.md', 'first', null)).toBe(true);
    expect(memory.writeMemoryFileIfUnchanged(REPO, 'repo/new.md', 'second', null)).toBe(false);
    expect(memory.readMemoryFile(REPO, 'repo/new.md')).toBe('first');
  });

  it('writes over a file only while it holds what was read', () => {
    putFile('repo/a.md', 'read');
    expect(memory.writeMemoryFileIfUnchanged(REPO, 'repo/a.md', 'mine', 'read')).toBe(true);
    expect(memory.writeMemoryFileIfUnchanged(REPO, 'repo/a.md', 'late', 'read')).toBe(false);
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('mine');
  });

  it("doesn't bring back a file that was removed", () => {
    expect(memory.writeMemoryFileIfUnchanged(REPO, 'repo/gone.md', 'mine', 'read')).toBe(false);
    expect(memory.readMemoryFile(REPO, 'repo/gone.md')).toBeNull();
  });

  it('keeps the path rules', () => {
    expect(() => memory.writeMemoryFileIfUnchanged(REPO, '../x.md', 'x', null)).toThrow(/Invalid memory path/);
    expect(() => memory.writeMemoryFileIfUnchanged(REPO, '_index.json.md', 'x', null)).toThrow(/starting with _/);
  });
});
