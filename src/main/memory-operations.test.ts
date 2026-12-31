import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import * as memory from './memory.js';
import { memoryOperationsFor } from './memory-operations.js';

let tmpDir: string;
let REPO: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-memory-ops-'));
  REPO = path.join(tmpDir, 'test-repo');
  vi.mocked(app.getPath).mockReturnValue(tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const thread = (seen = new Map<string, string>()) => memoryOperationsFor(REPO, seen);

describe('an agent writing and deleting memory', () => {
  it("doesn't write over what another thread wrote since it read the file, and can merge in one more call", () => {
    memory.writeMemoryFile(REPO, 'repo/a.md', 'first');
    const one = thread();
    const two = thread();
    one.read('repo/a.md');
    two.read('repo/a.md');
    two.write('repo/a.md', 'first, and two');

    expect(() => one.write('repo/a.md', 'first, and one')).toThrow(/changed since you last saw it[\s\S]*first, and two/);
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('first, and two');

    one.write('repo/a.md', 'first, two and one');
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('first, two and one');
  });

  it("doesn't write over a file it never read, and shows it", () => {
    memory.writeMemoryFile(REPO, 'repo/a.md', 'the user wrote this');
    const agent = thread();
    expect(() => agent.write('./repo/a.md', 'new')).toThrow(/you haven't read it[\s\S]*the user wrote this/);
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('the user wrote this');
  });

  it('writes new files, files it read and its own again, however the path is spelled', () => {
    const agent = thread();
    agent.write('repo/a.md', '1');
    agent.write('./repo/a.md', '2');
    agent.write('repo//a.md', '3');
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('3');

    memory.writeMemoryFile(REPO, 'repo/b.md', 'b');
    agent.read('./repo/b.md');
    agent.write('repo/b.md', 'b2');
    expect(memory.readMemoryFile(REPO, 'repo/b.md')).toBe('b2');
  });

  it("doesn't take a search hit as having read the file", async () => {
    memory.writeMemoryFile(REPO, 'repo/a.md', 'walrus one\n\nmore below');
    const agent = thread();
    expect((await agent.search('walrus', {})).hits).toHaveLength(1);
    expect(() => agent.write('repo/a.md', 'walrus two')).toThrow(/more below/);
  });

  it("doesn't delete a file that isn't as it last saw it", () => {
    memory.writeMemoryFile(REPO, 'repo/a.md', 'old');
    const agent = thread();
    agent.read('repo/a.md');
    memory.writeMemoryFile(REPO, 'repo/a.md', 'the user\'s own words');

    expect(() => agent.delete('repo/a.md')).toThrow(/Not deleted[\s\S]*the user's own words/);
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).not.toBeNull();
    expect(agent.delete('repo/a.md')).toBe(true);
    expect(agent.delete('repo/a.md')).toBe(false);
  });

  it('has it read a long file rather than show it in the refusal, which an agent may cut short', () => {
    const long = `${'x'.repeat(9000)} THE END`;
    memory.writeMemoryFile(REPO, 'repo/a.md', long);
    const agent = thread();
    for (const change of [() => agent.write('repo/a.md', 'short'), () => agent.delete('repo/a.md')]) {
      // However often it tries.
      for (let i = 0; i < 2; i++) expect(change).toThrow(/memory_read/);
      expect(change).not.toThrow(/xxx/);
    }
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe(long);
    expect(agent.read('repo/a.md')).toContain('THE END');
    agent.write('repo/a.md', 'short');
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('short');
  });

  it('asks once before it brings back a file that was deleted since', () => {
    const agent = thread();
    agent.write('repo/a.md', 'mine');
    memory.deleteMemoryFile(REPO, 'repo/a.md');

    expect(() => agent.write('repo/a.md', 'mine 2')).toThrow(/was deleted since you last saw it/);
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBeNull();
    agent.write('repo/a.md', 'mine 2');
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('mine 2');
  });

  it('writes a file it deleted itself without asking', () => {
    const agent = thread();
    agent.write('repo/a.md', 'mine');
    agent.delete('repo/a.md');
    agent.write('repo/a.md', 'mine again');
    expect(memory.readMemoryFile(REPO, 'repo/a.md')).toBe('mine again');
  });

  it("dates what an agent writes itself, whatever date the agent gave", () => {
    const agent = thread();
    agent.write('conventions/a.md', '---\ntitle: A\nupdatedAt: "2020-01-01"\n---\n\nrule');
    const [entry] = memory.listMemoryFiles(REPO);
    expect(Math.abs(Date.now() - Date.parse(entry.updatedAt))).toBeLessThan(60_000);
    // Its own write still counts as read
    agent.write('conventions/a.md', '---\ntitle: A\n---\n\nrule 2');
    expect(memory.readMemoryFile(REPO, 'conventions/a.md')).toMatch(/^---\ntitle: A\nupdatedAt: "20.*"\n---\n\nrule 2$/);
  });

  it('reads an archived note by its old name, saying where it is now', () => {
    const archive = path.join(memory.getMemoryDir(REPO), '_pruned-sessions');
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(path.join(archive, '1775001600000-sessions__fix.md'), 'older');
    fs.writeFileSync(path.join(archive, '1780000000000-sessions__fix.md-2'), 'step 3 is next');
    fs.writeFileSync(path.join(archive, '1790000000000-sessions__other-fix.md'), 'another');
    const agent = thread();

    const text = agent.read('sessions/fix.md');
    expect(text).toContain('step 3 is next');
    expect(text).toContain('archived on 2026-05-28');
    expect(text).toContain('_pruned-sessions/1780000000000-sessions__fix.md-2');
    expect(agent.read('sessions/none.md')).toBeNull();

    agent.write('sessions/fix.md', 'step 4 is next');
    expect(agent.read('sessions/fix.md')).toBe('step 4 is next');
  });

  it("still refuses paths that aren't an agent's to change", () => {
    fs.mkdirSync(path.join(memory.getMemoryDir(REPO), '_pruned-sessions'), { recursive: true });
    fs.writeFileSync(path.join(memory.getMemoryDir(REPO), '_pruned-sessions', '1-sessions__a.md'), 'old');
    const agent = thread();
    expect(() => agent.write('_pruned-sessions/1-sessions__a.md', 'x')).toThrow(/can't be written or deleted/);
    expect(() => agent.delete('_pruned-sessions/1-sessions__a.md')).toThrow(/can't be written or deleted/);
    expect(() => agent.write('../x.md', 'x')).toThrow(/Invalid memory path/);
    expect(() => agent.write('repo/a.txt', 'x')).toThrow(/\.md extension/);
  });
});
