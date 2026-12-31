import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { addFollowUp, followUpsCopies, listFollowUps, resetFollowUpsForTest } from './follow-ups.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-follow-ups-'));
  file = path.join(dir, 'follow-ups.json');
  vi.spyOn(app, 'getPath').mockReturnValue(dir);
  resetFollowUpsForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetFollowUpsForTest();
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (id: string) => ({ id, repoPath: '/repo', title: `Work ${id}`, details: '', createdAt: 1 });
const titles = () => listFollowUps()?.map((f) => f.title);
const add = () => addFollowUp({ repoPath: '/repo', title: 'New', details: '' });

describe('follow-ups.json that can\'t be read in full', () => {
  it('reads one an editor saved with a byte order mark', () => {
    fs.writeFileSync(file, `\uFEFF${JSON.stringify([entry('aaaaaa')])}`);
    expect(titles()).toEqual(['Work aaaaaa']);
    add();
    resetFollowUpsForTest();
    expect(titles()).toEqual(['Work aaaaaa', 'New']);
    expect(followUpsCopies()).toEqual([]);
  });

  it.each([
    ['a damaged one', '[{"id": "aaaaaa",', []],
    ['one another version saved in its own way', JSON.stringify({ version: 2, items: [entry('aaaaaa')] }), []],
    ['one with an entry it does not know', JSON.stringify([entry('aaaaaa'), { id: 'bbbbbb', kind: 'other' }]), ['Work aaaaaa']],
  ])('keeps a copy of %s before a save replaces it, once', (_what, text, kept) => {
    fs.writeFileSync(file, text);
    expect(titles()).toEqual(kept);
    resetFollowUpsForTest();
    expect(titles()).toEqual(kept);
    expect(followUpsCopies()).toHaveLength(1);

    add();
    expect(titles()).toEqual([...kept, 'New']);
    expect(fs.readFileSync(followUpsCopies()[0], 'utf8')).toBe(text);
  });

  it("saves nothing over it while it can't be copied", () => {
    fs.writeFileSync(file, '{"version": 2}');
    const copying = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw new Error('ENOSPC'); });
    expect(listFollowUps()).toBeNull();
    expect(add).toThrow(/nothing was changed/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"version": 2}');

    copying.mockRestore();
    add();
    expect(titles()).toEqual(['New']);
    expect(fs.readFileSync(followUpsCopies()[0], 'utf8')).toBe('{"version": 2}');
  });
});
