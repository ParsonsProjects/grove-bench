import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import * as memory from './memory.js';
import * as jsonFile from './json-file.js';
import { addFollowUp, listFollowUps, markFollowUpDone, resetFollowUpsForTest } from './follow-ups.js';
import { bringOver, leftBehind } from './moved-project.js';
import { getSettings, resetSettingsCache, saveSettings } from './settings.js';

let tmpDir: string;
/** A project folder that isn't there any more, and where it is now. */
let OLD: string;
let NEW: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-moved-'));
  OLD = path.join(tmpDir, 'before', 'api');
  NEW = path.join(tmpDir, 'after', 'API');
  fs.mkdirSync(NEW, { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'data'));
  vi.mocked(app.getPath).mockReturnValue(path.join(tmpDir, 'data'));
  resetFollowUpsForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetFollowUpsForTest();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const note = (repoPath: string, relativePath: string, content = 'x') => memory.writeMemoryFile(repoPath, relativePath, content);
const followUp = (repoPath: string, title: string, fromRepoPath?: string) => addFollowUp({ repoPath, title, details: '', fromRepoPath }).followUp;
const titles = (repoPath: string) => listFollowUps()!.filter((f) => f.repoPath === repoPath).map((f) => f.title);

describe('leftBehind', () => {
  it('finds what a project with the same folder name has, when its folder is gone', async () => {
    note(OLD, 'repo/overview.md');
    note(OLD, 'sessions/a.md');
    followUp(OLD, 'Fix login');
    expect(await leftBehind(NEW)).toEqual({ from: OLD, notes: 2, followUps: 1, settings: false });
  });

  it('finds one that has only follow-ups, or only memory', async () => {
    followUp(OLD, 'Fix login');
    expect(await leftBehind(NEW)).toEqual({ from: OLD, notes: 0, followUps: 1, settings: false });
    note(path.join(tmpDir, 'gone', 'web'), 'repo/overview.md');
    expect(await leftBehind(path.join(tmpDir, 'after', 'web'))).toEqual({ from: path.join(tmpDir, 'gone', 'web'), notes: 1, followUps: 0, settings: false });
  });

  it('finds nothing for a project that still exists where it was, has another name, or has nothing', async () => {
    expect(await leftBehind(NEW)).toBeNull();
    note(path.join(tmpDir, 'gone', 'web'), 'repo/overview.md');
    memory.ensureRepoMemory(path.join(tmpDir, 'gone', 'api'));
    expect(await leftBehind(NEW)).toBeNull();
    note(OLD, 'repo/overview.md');
    fs.mkdirSync(OLD, { recursive: true });
    expect(await leftBehind(NEW)).toBeNull();
  });

  it('finds nothing when the added project has memory or follow-ups of its own, or is the same path in other letters', async () => {
    note(OLD, 'repo/overview.md');
    const elsewhere = path.join(tmpDir, 'elsewhere', 'api');
    note(elsewhere, 'sessions/a.md');
    expect(await leftBehind(elsewhere)).toBeNull();
    followUp(NEW, 'Its own');
    expect(await leftBehind(NEW)).toBeNull();
    expect(await leftBehind(path.join(tmpDir, 'before', 'API'))).toEqual(expect.not.objectContaining({ from: OLD }));
  });

  it('offers the one changed last when several fit', async () => {
    const older = path.join(tmpDir, 'older', 'api');
    const age = (repoPath: string, date: string) =>
      fs.utimesSync(path.join(memory.getMemoryDir(repoPath), 'repo', 'overview.md'), new Date(date), new Date(date));
    note(older, 'repo/overview.md');
    note(OLD, 'repo/overview.md');
    age(older, '2020-01-01');
    age(OLD, '2024-01-01');
    expect(await leftBehind(NEW)).toMatchObject({ from: OLD });
    age(older, '2025-01-01');
    expect(await leftBehind(NEW)).toMatchObject({ from: older });
  });
});

describe("a project's own settings", () => {
  const own = { baseBranch: 'develop', copyFiles: ['.env'] };
  afterEach(() => resetSettingsCache());
  beforeEach(() => resetSettingsCache());

  it('are offered and brought over, also on their own', async () => {
    saveSettings({ ...getSettings(), projectSettings: { [OLD]: own } });
    expect(await leftBehind(NEW)).toEqual({ from: OLD, notes: 0, followUps: 0, settings: true });
    await bringOver(OLD, NEW);
    expect(getSettings().projectSettings).toEqual({ [NEW]: own });
  });

  it("are brought over when they were saved under the old path in other letters, and not over the new one's", async () => {
    const mine = { [OLD]: own, [NEW.toUpperCase()]: { baseBranch: 'main' } };
    saveSettings({ ...getSettings(), projectSettings: mine });
    await bringOver(OLD, NEW);
    expect(getSettings().projectSettings).toEqual(mine);

    note(OLD, 'repo/overview.md');
    saveSettings({ ...getSettings(), projectSettings: { [OLD.toUpperCase()]: own } });
    expect(await leftBehind(NEW)).toMatchObject({ settings: true });
    await bringOver(OLD, NEW);
    expect(getSettings().projectSettings).toEqual({ [NEW]: own });
  });

  it("don't replace some made since", async () => {
    note(OLD, 'repo/overview.md');
    const mine = { baseBranch: 'main' };
    saveSettings({ ...getSettings(), projectSettings: { [OLD]: own, [NEW]: mine } });
    expect(await leftBehind(NEW)).toMatchObject({ settings: false });
    await bringOver(OLD, NEW);
    expect(getSettings().projectSettings[NEW]).toEqual(mine);
  });
});

describe('bringOver', () => {
  beforeEach(() => resetSettingsCache());
  afterEach(() => resetSettingsCache());

  it('moves memory with its archive, and the follow-ups, and leaves other projects alone', async () => {
    note(OLD, 'repo/overview.md', 'What it is');
    const archived = path.join(memory.getMemoryDir(OLD), '_pruned-sessions', '1-sessions__a.md');
    fs.mkdirSync(path.dirname(archived));
    fs.writeFileSync(archived, 'old note');
    // Its agents looked at the new project's memory, which made it an empty folder
    memory.ensureRepoMemory(NEW);
    const done = followUp(OLD, 'Fix login');
    markFollowUpDone(done.id);
    followUp(OLD, 'Add tests');
    followUp('/web', 'Found from here', OLD);
    followUp('/web', 'Its own');
    const changed: string[] = [];
    const stop = memory.onMemoryChanged((repoPath) => changed.push(repoPath));

    await bringOver(OLD, NEW);
    stop();

    expect(memory.readMemoryFile(NEW, 'repo/overview.md')).toBe('What it is');
    expect(memory.readMemoryFile(NEW, '_pruned-sessions/1-sessions__a.md')).toBe('old note');
    expect(memory.listMemoryFiles(OLD)).toEqual([]);
    expect(titles(NEW)).toEqual(['Fix login', 'Add tests']);
    expect(titles(OLD)).toEqual([]);
    expect(listFollowUps()!.find((f) => f.title === 'Found from here')).toMatchObject({ repoPath: '/web', fromRepoPath: NEW });
    expect(titles('/web')).toHaveLength(2);
    expect(changed).toEqual(expect.arrayContaining([OLD, NEW]));
    expect(await leftBehind(NEW)).toBeNull();
    // The project's from now on, as any other's
    const index = JSON.parse(fs.readFileSync(path.join(memory.getMemoryDir(NEW), '_index.json'), 'utf-8')) as Record<string, unknown>;
    expect(index).toEqual({ repoPath: NEW, createdAt: expect.any(String) });
  });

  it('moves nothing when either has changed since the question', async () => {
    note(OLD, 'repo/overview.md', 'old');
    followUp(OLD, 'Fix login');
    note(NEW, 'repo/overview.md', 'new');
    await expect(bringOver(OLD, NEW)).rejects.toThrow(/has memory or follow-ups of its own/);
    expect(memory.readMemoryFile(OLD, 'repo/overview.md')).toBe('old');
    expect(memory.readMemoryFile(NEW, 'repo/overview.md')).toBe('new');
    expect(titles(OLD)).toEqual(['Fix login']);

    memory.deleteMemoryFile(NEW, 'repo/overview.md');
    fs.mkdirSync(OLD, { recursive: true });
    await expect(bringOver(OLD, NEW)).rejects.toThrow(/is there again/);
    expect(memory.readMemoryFile(OLD, 'repo/overview.md')).toBe('old');
  });

  it('leaves everything where it was when the memory folder can\'t be moved, and can be tried again', async () => {
    note(OLD, 'repo/overview.md', 'old');
    followUp(OLD, 'Fix login');
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (fs.statSync(from).isDirectory()) throw Object.assign(new Error('in use'), { code: 'EXDEV' });
      rename(from, to);
    });
    saveSettings({ ...getSettings(), projectSettings: { [OLD]: { baseBranch: 'develop' } } });
    await expect(bringOver(OLD, NEW)).rejects.toThrow(/couldn't move/);
    expect(getSettings().projectSettings).toEqual({ [OLD]: { baseBranch: 'develop' } });
    expect(memory.readMemoryFile(OLD, 'repo/overview.md')).toBe('old');
    expect(titles(OLD)).toEqual(['Fix login']);
    spy.mockRestore();
    await bringOver(OLD, NEW);
    expect(memory.readMemoryFile(NEW, 'repo/overview.md')).toBe('old');
    expect(titles(NEW)).toEqual(['Fix login']);
    expect(getSettings().projectSettings).toEqual({ [NEW]: { baseBranch: 'develop' } });
  });

  it('finishes when it stopped between the two, also after the project is added again', async () => {
    note(OLD, 'repo/overview.md', 'old');
    followUp(OLD, 'Fix login');
    const write = jsonFile.writeFileAtomicSync;
    const spy = vi.spyOn(jsonFile, 'writeFileAtomicSync').mockImplementation((file, ...rest) => {
      if (file.endsWith('follow-ups.json')) throw new Error('disk full');
      write(file, ...rest);
    });
    await expect(bringOver(OLD, NEW)).rejects.toThrow(/couldn't save its follow-ups/);
    spy.mockRestore();
    // The memory is the new project's already, read from the disk again
    vi.resetModules();
    const { app: again } = await import('electron');
    vi.mocked(again.getPath).mockReturnValue(path.join(tmpDir, 'data'));
    const fresh = { ...await import('./memory.js'), ...await import('./moved-project.js'), ...await import('./follow-ups.js') };
    expect(fresh.readMemoryFile(NEW, 'repo/overview.md')).toBe('old');
    expect(await fresh.leftBehind(NEW)).toEqual({ from: OLD, notes: 0, followUps: 1, settings: false });
    await fresh.bringOver(OLD, NEW);
    expect(fresh.listFollowUps()!.map((f) => f.repoPath)).toEqual([NEW]);
    expect(await fresh.leftBehind(NEW)).toBeNull();
  });
});

describe("a folder that can't be told to be gone", () => {
  /** The drive it was on isn't connected: Windows says ENOENT for that too. */
  const unplugged = () => {
    const { root } = path.parse(OLD);
    const stat = fs.promises.stat;
    return vi.spyOn(fs.promises, 'stat').mockImplementation(((p: fs.PathLike) => (p === root
      ? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })) : stat(p))));
  };

  it("isn't offered while its drive isn't there, and is once it is", async () => {
    note(OLD, 'repo/overview.md');
    const spy = unplugged();
    expect(await leftBehind(NEW)).toBeNull();
    await expect(bringOver(OLD, NEW)).rejects.toThrow(/can't be checked just now/);
    expect(memory.hasMemory(OLD)).toBe(true);
    spy.mockRestore();
    expect(await leftBehind(NEW)).toEqual({ from: OLD, notes: 1, followUps: 0, settings: false });
  });

  it("isn't waited for long: a share that is offline takes a while to say so", async () => {
    note(OLD, 'repo/overview.md');
    vi.useFakeTimers();
    try {
      vi.spyOn(fs.promises, 'stat').mockReturnValue(new Promise(() => {}));
      let found: unknown = 'still waiting';
      void leftBehind(NEW).then((result) => { found = result; });
      await vi.advanceTimersByTimeAsync(3000);
      expect(found).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
