import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

/** An in-memory disk, for both the sync calls (loads, flushes) and the async
 *  ones (background saves). Renames move a temp file into place, as on disk. */
const disk = vi.hoisted(() => {
  const files = new Map<string, string>();
  /** What each write that reached the state file put there, in order. */
  const landed: string[] = [];
  const error = (code: string, p: string) => Object.assign(new Error(`${code}: ${p}`), { code });
  const read = (p: string) => {
    const text = files.get(p);
    if (text === undefined) throw error('ENOENT', p);
    return text;
  };
  const move = (from: string, to: string) => {
    const text = read(from);
    files.delete(from);
    files.set(to, text);
    if (to.endsWith('app-state.json')) landed.push(text);
  };
  const remove = (p: string) => {
    if (!files.delete(p)) throw error('ENOENT', p);
  };
  const sync = {
    readFileSync: vi.fn((p: string) => read(p)),
    writeFileSync: vi.fn((p: string, data: string) => { files.set(p, data); }),
    renameSync: vi.fn((from: string, to: string) => move(from, to)),
    unlinkSync: vi.fn((p: string) => remove(p)),
    copyFileSync: vi.fn(),
    rmSync: vi.fn((p: string) => { files.delete(p); }),
  };
  const promises = {
    readFile: vi.fn(async (p: string) => read(p)),
    writeFile: vi.fn(async (p: string, data: string) => { files.set(p, data); }),
    rename: vi.fn(async (from: string, to: string) => move(from, to)),
    rm: vi.fn(async (p: string) => { files.delete(p); }),
    copyFile: vi.fn(async () => {}),
  };
  return { files, landed, error, sync, promises };
});

vi.mock('node:fs', () => ({ default: { ...disk.sync, promises: disk.promises } }));

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from './logger.js';
import { DEFAULT_ROWS, starterViews } from '../shared/sidebar-views.js';
import { DEFAULT_BOARD_VIEW_ID, starterBoardViews } from '../shared/board-views.js';
import {
  loadAppState, saveOpenTabs, saveUnreadSessionIds, loadUnreadSessionIds, saveSessionSort,
  loadOpenTabs, loadSessionSort, loadSidebarWidth, loadCollapsedPanels,
  saveCollapsedPanels, flushPendingSaves, validateAppState, upgradeAppState, APP_STATE_SCHEMA_VERSION,
  loadPrerequisiteCache, loadAgentSignIn, saveAgentSignIn, forgetAgentSignIn, loadModelCatalog, saveModelCatalog, loadUsageSnapshot, saveUsageSnapshot,
  loadSkillSuggestionCache, saveSkillSuggestionCache, forgetSkillSuggestions,
  mergeProjects, listProjects, lastAddedProject, rememberProject, forgetProject, removedProjects,
  loadConversationGroups, saveConversationGroups,
  loadTodoSessionIds, saveTodoSessionIds, loadPinnedSessionIds, savePinnedSessionIds, loadSnoozedSessions, saveSnoozedSessions,
  loadSkillSchedules, saveSkillSchedules, updateSkillSchedules,
  loadTrayIntroduced, saveTrayIntroduced,
  loadTrashedThreads, updateTrashedThreads, loadConversationsToDelete, setConversationToDelete, loadDailySpend, saveDailySpend,
  forgetProjectTrust, loadProjectTrust, saveProjectTrust,
  loadBoardViews, saveBoardViews,
  loadSidebarViews, saveSidebarViews, loadSidebarViewFolds, saveSidebarViewFolds, loadCollapsedFollowUpProjects,
  appStateSaved, resetAppStateForTests,
} from './app-state.js';

const FILE = path.join('/mock/userData', 'app-state.json');
const V = APP_STATE_SCHEMA_VERSION;
/** A suggestion cache, told apart by its one dismissed id. */
const cache = (id: string) => ({ suggestions: [], dismissedIds: [id], analyzedAt: 1 });
const { sync, promises } = disk;

/** Put `initial` in the state file (none for undefined). */
function useDisk(initial: unknown) {
  disk.files.clear();
  if (initial !== undefined) disk.files.set(FILE, JSON.stringify(initial));
  return { get: () => (disk.files.has(FILE) ? JSON.parse(disk.files.get(FILE)!) : null) };
}

const lockError = () => disk.error('EBUSY', FILE);

/** Make the file unreadable, sync and async, until the returned function. */
function lockReads(): () => void {
  sync.readFileSync.mockImplementation(() => { throw lockError(); });
  promises.readFile.mockImplementation(async () => { throw lockError(); });
  return () => {
    sync.readFileSync.mockReset();
    promises.readFile.mockReset();
  };
}

/** Hold the next call of `mock` until the returned function is called. */
function holdNext(mock: Mock): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const impl = mock.getMockImplementation()!;
  mock.mockImplementationOnce(async (...args: unknown[]) => {
    await gate;
    return impl(...args);
  });
  return release;
}

/** Let the background save run as far as it can without timers. */
async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** Files left beside the state file (temp files). */
const strays = () => [...disk.files.keys()].filter((p) => p !== FILE);

const syncWrites = () => sync.writeFileSync.mock.calls.length;
const asyncWrites = () => promises.writeFile.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [...Object.values(sync), ...Object.values(promises)]) fn.mockReset();
  disk.files.clear();
  disk.landed.length = 0;
  resetAppStateForTests();
  vi.useFakeTimers();
});

afterEach(async () => {
  await appStateSaved();
  vi.useRealTimers();
});

describe('loadAppState', () => {
  it('returns defaults when the file is missing', () => {
    useDisk(undefined);
    const s = loadAppState();
    expect(s.openTabIds).toEqual([]);
    expect(s.sessionSort).toEqual({ key: 'name', dir: 'asc' });
  });

  it('returns defaults on corrupt JSON', () => {
    disk.files.set(FILE, '{not json');
    expect(loadAppState().openTabIds).toEqual([]);
  });

  it('stamps an unversioned file on first load', async () => {
    const file = useDisk({ openTabIds: ['a', 'b'] });
    const s = loadAppState();
    expect(s.openTabIds).toEqual(['a', 'b']);
    await appStateSaved();
    expect(file.get().schemaVersion).toBe(V);
    expect(file.get().openTabIds).toEqual(['a', 'b']);
  });

  it('does not rewrite a current-version file', async () => {
    useDisk({ schemaVersion: V, openTabIds: ['a'] });
    loadAppState();
    await appStateSaved();
    expect(syncWrites() + asyncWrites()).toBe(0);
  });

  it('reads the file once, then keeps the state in memory', async () => {
    useDisk({ schemaVersion: V, openTabIds: ['a'] });
    loadAppState();
    saveSkillSuggestionCache('/r', cache('x'));
    await appStateSaved();
    expect(loadSkillSuggestionCache('/r')?.dismissedIds).toEqual(['x']);
    expect(loadAppState().openTabIds).toEqual(['a']);
    expect(sync.readFileSync).toHaveBeenCalledTimes(1);
    expect(promises.readFile).not.toHaveBeenCalled();
  });

  it('reads again while the file can\'t be read, rather than keep defaults', () => {
    useDisk({ schemaVersion: V, openTabIds: ['a'] });
    const unlock = lockReads();
    expect(loadAppState().openTabIds).toEqual([]);
    unlock();
    expect(loadAppState().openTabIds).toEqual(['a']);
  });

  it('hands out copies, so changing one changes nothing saved', async () => {
    useDisk({ schemaVersion: V, openTabIds: ['a'], skillSuggestions: { '/r': { suggestions: [], dismissedIds: ['d'], analyzedAt: 1 } } });
    loadAppState().openTabIds.push('b');
    loadSkillSuggestionCache('/r')!.dismissedIds.push('e');
    expect(loadAppState().openTabIds).toEqual(['a']);
    expect(loadSkillSuggestionCache('/r')!.dismissedIds).toEqual(['d']);
  });

  it('sees a change before it is saved', () => {
    useDisk({ schemaVersion: V });
    saveOpenTabs(['x']);
    expect(loadAppState().openTabIds).toEqual(['x']);
    expect(asyncWrites()).toBe(0);
  });

  it('checks a changed field as a read of the file would', () => {
    useDisk({ schemaVersion: V });
    saveSessionSort({ key: 'size', dir: 'asc' } as never);
    expect(loadAppState().sessionSort).toEqual({ key: 'name', dir: 'asc' });
  });
});

describe('field loads', () => {
  it('copy only the field they return', () => {
    useDisk({
      schemaVersion: V, openTabIds: ['a'], collapsedRepos: { '/r': true }, sessionSort: { key: 'age', dir: 'desc' },
      sidebarWidth: 300, collapsedPanels: { sidebar: true },
      skillSuggestions: { '/r': { suggestions: [], dismissedIds: ['d'], analyzedAt: 1 } },
    });
    loadAppState(); // the read
    const cloned = vi.spyOn(globalThis, 'structuredClone');
    const tabs = loadOpenTabs()!;
    expect(tabs).toEqual(['a']);
    expect(loadSessionSort()).toEqual({ key: 'age', dir: 'desc' });
    expect(loadSidebarWidth()).toBe(300);
    expect(loadCollapsedPanels()).toEqual({ sidebar: true });
    expect(cloned.mock.calls.map(([value]) => value)).toEqual([['a'], { key: 'age', dir: 'desc' }, 300, { sidebar: true }]);
    cloned.mockRestore();

    tabs.push('b');
    expect(loadOpenTabs()).toEqual(['a']);
  });

  it('say so, or give the defaults, while the file can\'t be read', () => {
    useDisk({ schemaVersion: V, openTabIds: ['a'], collapsedRepos: { '/r': true }, sidebarWidth: 300, collapsedPanels: { sidebar: true } });
    const unlock = lockReads();
    // What the renderer saves back whole: the defaults would replace it.
    const whole = [loadOpenTabs, loadUnreadSessionIds, loadCollapsedPanels, loadSidebarViews, loadBoardViews, loadSidebarViewFolds, loadCollapsedFollowUpProjects, loadTrashedThreads];
    expect(whole.map((load) => load())).toEqual(whole.map(() => null));
    expect(loadSessionSort()).toEqual({ key: 'name', dir: 'asc' });
    expect(loadSidebarWidth()).toBeNull();
    unlock();
    expect(loadOpenTabs()).toEqual(['a']);
    expect(loadCollapsedPanels()).toEqual({ sidebar: true });
  });

  it('give the defaults when the file is damaged or not there yet', () => {
    useDisk(undefined);
    expect(loadOpenTabs()).toEqual([]);
    resetAppStateForTests();
    disk.files.set(FILE, '{ not json');
    expect(loadOpenTabs()).toEqual([]);
    expect(loadSidebarViews()!.activeId).toBe('open');
  });
});

describe('validateAppState', () => {
  it('resets only the corrupt fields', () => {
    const s = validateAppState({
      openTabIds: ['x', 3],
      collapsedRepos: { '/r': true },
      sessionSort: { key: 'size', dir: 'asc' },
      sidebarWidth: 'wide',
      unreadSessionIds: ['u1'],
    });
    expect(s.openTabIds).toEqual([]);
    expect(s.collapsedRepos).toEqual({ '/r': true });
    expect(s.sessionSort).toEqual({ key: 'name', dir: 'asc' });
    expect(s.sidebarWidth).toBeNull();
    expect(s.unreadSessionIds).toEqual(['u1']);
  });

  it('keeps known collapsed-panel flags and drops the rest', () => {
    const s = validateAppState({ collapsedPanels: { sidebar: true, changesFiles: 'yes', projectsSection: true, later: true } });
    expect(s.collapsedPanels).toEqual({ sidebar: true, projectsSection: true });
    expect(validateAppState({ collapsedPanels: 'all' }).collapsedPanels).toBeUndefined();
  });

  it('drops activeTabId, which older versions saved', () => {
    expect(validateAppState({ activeTabId: 'a', openTabIds: ['a'] })).not.toHaveProperty('activeTabId');
  });

  it('keeps caches with the expected shape and drops malformed ones', () => {
    const s = validateAppState({
      knownSkills: { '/r': ['a'] },
      skillSuggestions: { '/r': { suggestions: [], dismissedIds: [], analyzedAt: 1 } },
      prerequisiteCache: { status: {}, checkedAt: 'never' },
    });
    // Older versions kept the skills each project reported; nothing reads them now.
    expect(s).not.toHaveProperty('knownSkills');
    expect(s.skillSuggestions?.['/r']?.analyzedAt).toBe(1);
    expect(s.prerequisiteCache).toBeNull();
  });

  it('warns but keeps known fields for a file newer than the app', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { state } = upgradeAppState({ schemaVersion: V + 1, openTabIds: ['z'], future: 1 });
    expect(state.openTabIds).toEqual(['z']);
    expect((state as any).future).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('saving', () => {
  it("leaves a newer version's file alone until something changes, and copies it first", async () => {
    const newer = { schemaVersion: V + 1, openTabIds: ['a'], brandNew: { kept: true } };
    const file = useDisk(newer);
    expect(loadOpenTabs()).toEqual(['a']);
    await appStateSaved();
    flushPendingSaves();
    expect(file.get()).toEqual(newer);

    // No copy, no save: it is tried again later.
    sync.copyFileSync.mockImplementationOnce(() => { throw disk.error('ENOSPC', FILE); });
    saveOpenTabs(['b']);
    flushPendingSaves();
    expect(file.get()).toEqual(newer);

    const copied: [string, string][] = [];
    sync.copyFileSync.mockImplementation((from: string, to: string) => { copied.push([to, disk.files.get(from)!]); });
    flushPendingSaves();
    saveOpenTabs(['c']);
    flushPendingSaves();
    sync.copyFileSync.mockReset();
    expect(copied).toEqual([[expect.stringMatching(/app-state-copy-[0-9a-f]{8}\.json$/), JSON.stringify(newer)]]);
    expect(file.get()).toMatchObject({ schemaVersion: V, openTabIds: ['c'] });
  });

  it('keeps what a later version with the same schema added, but not what nothing reads any more', () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['a'], brandNew: { kept: true }, activeTabId: 'a', knownSkills: {} });
    saveOpenTabs(['b']);
    flushPendingSaves();
    expect(file.get()).toMatchObject({ openTabIds: ['b'], brandNew: { kept: true } });
    expect(file.get()).not.toHaveProperty('activeTabId');
    expect(file.get()).not.toHaveProperty('knownSkills');
    expect(loadAppState()).not.toHaveProperty('brandNew');
  });

  it('coalesces rapid saves into one background write and keeps other fields', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    saveUnreadSessionIds(['a']);
    saveUnreadSessionIds(['b']);
    expect(asyncWrites()).toBe(0);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(asyncWrites()).toBe(1);
    expect(syncWrites()).toBe(0);
    expect(sync.renameSync).not.toHaveBeenCalled();
    expect(file.get()).toEqual({ schemaVersion: V, openTabIds: ['keep'], collapsedRepos: {}, sessionSort: { key: 'name', dir: 'asc' }, sidebarWidth: null, unreadSessionIds: ['b'] });
    expect(strays()).toEqual([]);
  });

  it('writes the rare fields before returning, merged into the file, with changes waiting to be saved', async () => {
    const file = useDisk({ schemaVersion: V, skillSuggestions: { '/a': cache('x') } });
    saveOpenTabs(['t']);
    saveSkillSuggestionCache('/b', cache('y'));
    expect(file.get()).toMatchObject({ openTabIds: ['t'], skillSuggestions: { '/a': cache('x'), '/b': cache('y') } });
    expect(syncWrites()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(asyncWrites()).toBe(0);
  });

  it('remembers that the tray was introduced', async () => {
    useDisk(undefined);
    expect(loadTrayIntroduced()).toBe(false);
    saveTrayIntroduced();
    vi.advanceTimersByTime(500);
    await appStateSaved();
    resetAppStateForTests(); // the next launch
    expect(loadTrayIntroduced()).toBe(true);
  });

  it('adds what is spent while the file can\'t be read to what it has for the day', async () => {
    const file = useDisk({ schemaVersion: V, dailySpend: { day: '2026-05-01', usd: 12, allowanceUsd: 20 } });
    const unlock = lockReads();
    expect(loadDailySpend()).toBeNull();
    saveDailySpend({ day: '2026-05-01', usd: 1 });
    saveDailySpend({ day: '2026-05-01', usd: 3 });
    expect(loadDailySpend()).toEqual({ day: '2026-05-01', usd: 3 });
    unlock();
    loadAppState(); // read by something else
    expect(loadDailySpend()).toEqual({ day: '2026-05-01', usd: 15, allowanceUsd: 20 });
    saveDailySpend({ day: '2026-05-01', usd: 16, allowanceUsd: 20 });
    await vi.advanceTimersByTimeAsync(60_000);
    await appStateSaved();
    expect(file.get()?.dailySpend).toEqual({ day: '2026-05-01', usd: 16, allowanceUsd: 20 });
  });

  it('takes the day\'s spend from the file once it can be read, and not another day\'s', () => {
    useDisk({ schemaVersion: V, dailySpend: { day: '2026-05-01', usd: 12 } });
    const unlock = lockReads();
    expect(loadDailySpend()).toBeNull();
    unlock();
    loadAppState();
    expect(loadDailySpend()).toEqual({ day: '2026-05-01', usd: 12 });

    resetAppStateForTests();
    const again = lockReads();
    saveDailySpend({ day: '2026-05-02', usd: 2 });
    again();
    loadAppState();
    expect(loadDailySpend()).toEqual({ day: '2026-05-02', usd: 2 });
  });

  it('waits for a locked file once, not on every ask, and sees at once when it is free', () => {
    useDisk({ openTabIds: ['a'], unreadSessionIds: ['a'], pinnedSessionIds: ['a'] });
    const unlock = lockReads();
    // Each wait holds up the main process.
    const wait = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    try {
      expect(loadOpenTabs()).toBeNull();
      const first = wait.mock.calls.length;
      expect(first).toBeGreaterThan(0);
      for (let i = 0; i < 5; i++) {
        for (const load of [loadOpenTabs, loadUnreadSessionIds, loadPinnedSessionIds, loadSidebarViews]) expect(load()).toBeNull();
      }
      rememberProject('/repo');
      expect(wait).toHaveBeenCalledTimes(first);
      // Quitting is the last chance to save, so that waits.
      flushPendingSaves();
      expect(wait).toHaveBeenCalledTimes(2 * first);

      unlock();
      expect(loadOpenTabs()).toEqual(['a']);
    } finally {
      wait.mockRestore();
    }
  });

  it('keeps what it knew of the trash, and of dismissed suggestions, when it changes while unreadable', () => {
    const old = { name: 'Fix login', repoPath: '/r', path: '/data/.trash/a', shownAt: 5 };
    const added = { name: 'Tidy up', repoPath: '/r', path: '/data/.trash/b' };
    const suggestion = (id: string) => ({ id, name: id, description: '', draftInstructions: '', rationale: '', evidence: [], sessionCount: 3 });
    useDisk({ schemaVersion: V, trashedThreads: [old], skillSuggestions: { '/r': { suggestions: [], dismissedIds: ['d'], dismissedEvidence: ['e'], analyzedAt: 1 } } });
    const unlock = lockReads();
    updateTrashedThreads((all) => [...all, added]);
    saveSkillSuggestionCache('/r', { suggestions: [suggestion('d'), suggestion('new')], dismissedIds: ['f'], dismissedEvidence: ['g'], analyzedAt: 2 });
    unlock();
    expect(loadTrashedThreads()).toEqual([old, added]);
    expect(loadSkillSuggestionCache('/r')).toMatchObject({ suggestions: [{ id: 'new' }], dismissedIds: ['d', 'f'], dismissedEvidence: ['e', 'g'], analyzedAt: 2 });
  });

  it("drops a removed project's skill suggestions, and no other's", () => {
    const file = useDisk({ schemaVersion: V, skillSuggestions: { '/a': cache('x'), '/b': cache('y') } });
    forgetSkillSuggestions('/a');
    flushPendingSaves();
    expect(loadSkillSuggestionCache('/a')).toBeNull();
    expect(file.get()).toMatchObject({ skillSuggestions: { '/b': cache('y') } });
    expect(JSON.stringify(file.get())).not.toContain('/a');
  });

  it('remembers the threads whose files are in the trash', async () => {
    useDisk(undefined);
    expect(loadTrashedThreads()).toEqual([]);
    const threads = [
      { name: 'Fix login', repoPath: '/work/shop', path: '/data/.trash/a', shownAt: 5 },
      { name: 'Tidy up', repoPath: '/work/shop', path: '/data/.trash/b', linked: true as const },
    ];
    updateTrashedThreads(() => threads);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    resetAppStateForTests(); // the next launch
    expect(loadTrashedThreads()).toEqual(threads);
  });

  it('remembers at once the deleted threads whose conversations are still to go', async () => {
    useDisk(undefined);
    setConversationToDelete('t1', { title: 'Fix login', agent: 'claude-code' });
    setConversationToDelete('t2', {});
    resetAppStateForTests(); // killed, and the next launch
    expect(loadConversationsToDelete()).toEqual({ t1: { title: 'Fix login', agent: 'claude-code' }, t2: {} });
    setConversationToDelete('t1', null);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    resetAppStateForTests();
    expect(loadConversationsToDelete()).toEqual({ t2: {} });

    // An id that isn't one could name another file to delete.
    resetAppStateForTests();
    useDisk({ schemaVersion: APP_STATE_SCHEMA_VERSION, conversationsToDelete: { '../settings': {} } });
    expect(loadConversationsToDelete()).toEqual({});
  });

  it("remembers the answers about each project's own settings, the last 500 for each", () => {
    useDisk(undefined);
    expect(loadProjectTrust('/a')).toEqual({});
    saveProjectTrust('/a', Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`e${i}`, 'without' as const])));
    saveProjectTrust('/a', { e0: 'use', e500: 'without' });
    saveProjectTrust('/b', { e1: 'without' });
    resetAppStateForTests(); // the next launch
    expect(Object.keys(loadProjectTrust('/a'))).toHaveLength(500);
    expect(loadProjectTrust('/a')).toMatchObject({ e0: 'use', e2: 'without', e500: 'without' });
    expect(loadProjectTrust('/a')).not.toHaveProperty('e1');
    expect(loadProjectTrust('/b')).toEqual({ e1: 'without' });
    forgetProjectTrust('/a', ['e0', 'e1']);
    expect(loadProjectTrust('/a')).not.toHaveProperty('e0');
    expect(loadProjectTrust('/a')).toMatchObject({ e2: 'without' });
    expect(loadProjectTrust('/b')).toEqual({ e1: 'without' });
  });

  it('round-trips unread session ids', async () => {
    useDisk(undefined);
    saveUnreadSessionIds(['s1', 's2']);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    resetAppStateForTests(); // the next launch
    expect(loadUnreadSessionIds()).toEqual(['s1', 's2']);
  });

  it('saves collapsed panels, cleaned, and ignores junk from the renderer', () => {
    useDisk(undefined);
    saveCollapsedPanels({ sidebar: true, bogus: true });
    flushPendingSaves();
    expect(loadAppState().collapsedPanels).toEqual({ sidebar: true });

    sync.writeFileSync.mockClear();
    saveCollapsedPanels('everything');
    flushPendingSaves();
    expect(sync.writeFileSync).not.toHaveBeenCalled();
  });

  it('skips a save rather than write defaults over a file it can\'t read, and saves once it can', async () => {
    const saved = { schemaVersion: V, openTabIds: ['keep'], skillSuggestions: { '/a': cache('x') } };
    const file = useDisk(saved);
    const unlock = lockReads();

    saveSkillSuggestionCache('/b', cache('y'));
    saveOpenTabs(['new']);
    flushPendingSaves();
    await vi.advanceTimersByTimeAsync(4_000); // the background read's lock retries
    expect(syncWrites() + asyncWrites()).toBe(0);
    expect(file.get()).toEqual(saved);

    unlock();
    await vi.advanceTimersByTimeAsync(5_000); // the next try
    await appStateSaved();
    expect(file.get()).toMatchObject({ openTabIds: ['new'], skillSuggestions: { '/a': cache('x'), '/b': cache('y') } });
  });
});

describe('overlapping saves', () => {
  it('runs one write at a time; changes made during one go out in the next, the latest winning', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    const release = holdNext(promises.writeFile);
    saveUnreadSessionIds(['1']);
    vi.advanceTimersByTime(500);
    await drain();
    expect(asyncWrites()).toBe(1);

    saveUnreadSessionIds(['2']);
    saveTodoSessionIds(['3']);
    saveOpenTabs(['t']);
    vi.advanceTimersByTime(500);
    await drain();
    expect(asyncWrites()).toBe(1); // no second write while the first is out

    release();
    await appStateSaved();
    expect(asyncWrites()).toBe(2);
    expect(disk.landed.map((text) => JSON.parse(text).unreadSessionIds)).toEqual([['1'], ['2']]);
    expect(file.get()).toMatchObject({ openTabIds: ['t'], unreadSessionIds: ['2'], todoSessionIds: ['3'] });
    expect(strays()).toEqual([]);
  });

  it('a rare save cancels a background write whose rename is on its way, so it can\'t land after', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    const release = holdNext(promises.rename);
    saveOpenTabs(['old']);
    vi.advanceTimersByTime(500);
    await drain();
    expect(promises.rename).toHaveBeenCalledTimes(1);

    saveOpenTabs(['new']);
    rememberProject('/p');
    expect(file.get()).toMatchObject({ openTabIds: ['new'], projects: ['/p'] });

    release();
    await appStateSaved();
    expect(disk.landed.map((text) => JSON.parse(text).openTabIds)).toEqual([['new']]);
    expect(file.get()).toMatchObject({ openTabIds: ['new'], projects: ['/p'] });
    expect(strays()).toEqual([]);
  });

  it('a flush cancels a background write whose rename is on its way, so it can\'t land after', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    const release = holdNext(promises.rename);
    saveOpenTabs(['old']);
    vi.advanceTimersByTime(500);
    await drain();
    expect(promises.rename).toHaveBeenCalledTimes(1);

    saveOpenTabs(['new']);
    flushPendingSaves();
    expect(file.get().openTabIds).toEqual(['new']);

    release();
    await appStateSaved();
    expect(file.get().openTabIds).toEqual(['new']);
    expect(disk.landed.map((text) => JSON.parse(text).openTabIds)).toEqual([['new']]);
    expect(strays()).toEqual([]);
  });

  it('a flush cancels a background write still writing its temp file', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    const release = holdNext(promises.writeFile);
    saveOpenTabs(['old']);
    vi.advanceTimersByTime(500);
    await drain();

    saveOpenTabs(['new']);
    flushPendingSaves();
    release();
    await appStateSaved();
    expect(file.get().openTabIds).toEqual(['new']);
    expect(promises.rename).not.toHaveBeenCalled();
    expect(strays()).toEqual([]);
  });

  it('writes again when a flush couldn\'t stop a background write that then landed', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    const release = holdNext(promises.rename);
    saveOpenTabs(['old']);
    vi.advanceTimersByTime(500);
    await drain();

    // The temp file stays locked, so the flush can't delete it.
    sync.unlinkSync.mockImplementation(() => { throw lockError(); });
    saveOpenTabs(['new']);
    flushPendingSaves();
    expect(file.get().openTabIds).toEqual(['new']);

    release();
    await appStateSaved();
    expect(disk.landed.map((text) => JSON.parse(text).openTabIds)).toEqual([['new'], ['old'], ['new']]);
    expect(file.get().openTabIds).toEqual(['new']);
  });

  it('a flush with nothing new does nothing', async () => {
    useDisk({ schemaVersion: V });
    saveOpenTabs(['a']);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    flushPendingSaves();
    expect(syncWrites()).toBe(0);
    expect(disk.landed).toHaveLength(1);
  });
});

describe('a write that fails', () => {
  it('leaves the file as it was and keeps the change for the next try', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    // Out of disk space halfway through the temp file.
    promises.writeFile.mockImplementationOnce(async (p: string, data: string) => {
      disk.files.set(p, data.slice(0, 10));
      throw disk.error('ENOSPC', p);
    });
    saveUnreadSessionIds(['x']);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toEqual({ schemaVersion: V, openTabIds: ['keep'] });
    expect(strays()).toEqual([]);
    expect(loadUnreadSessionIds()).toEqual(['x']);

    await vi.advanceTimersByTimeAsync(5_000);
    await appStateSaved();
    expect(file.get()).toMatchObject({ openTabIds: ['keep'], unreadSessionIds: ['x'] });
  });

  it('cleans up after a failed rename, and a flush then saves the change and ends the backoff', async () => {
    const file = useDisk({ schemaVersion: V });
    promises.rename.mockImplementationOnce(async () => { throw disk.error('EXDEV', FILE); });
    saveUnreadSessionIds(['x']);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get().unreadSessionIds).toBeUndefined();
    expect(strays()).toEqual([]);

    flushPendingSaves();
    expect(file.get().unreadSessionIds).toEqual(['x']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asyncWrites()).toBe(1); // no try left waiting
  });

  it('rides out a locked rename with timers, not by blocking', async () => {
    const file = useDisk({ schemaVersion: V });
    promises.rename.mockImplementationOnce(async () => { throw lockError(); });
    saveUnreadSessionIds(['x']);
    vi.advanceTimersByTime(500);
    await drain();
    expect(file.get().unreadSessionIds).toBeUndefined();
    await vi.advanceTimersByTimeAsync(50);
    await appStateSaved();
    expect(file.get().unreadSessionIds).toEqual(['x']);
    expect(sync.renameSync).not.toHaveBeenCalled();
  });
});

describe('backing off', () => {
  const noSpace = (p: string) => disk.error('ENOSPC', p);

  /** Fail every background write until the returned function. */
  function failWrites(): () => void {
    const write = promises.writeFile.getMockImplementation()!;
    promises.writeFile.mockImplementation(async (p: string) => { throw noSpace(p); });
    return () => promises.writeFile.mockImplementation(write);
  }

  /** Save once and fail: the next try waits 5 s. */
  async function failOnce() {
    useDisk({ schemaVersion: V });
    loadAppState();
    const restore = failWrites();
    saveOpenTabs(['1']);
    await vi.advanceTimersByTimeAsync(500);
    await drain();
    expect(asyncWrites()).toBe(1);
    return restore;
  }

  it('tries a disk that keeps failing at the backoff\'s pace, saving changes made meanwhile with the next try', async () => {
    const restore = await failOnce(); // t = 500, next try at 5.5 s
    vi.mocked(logger.warn).mockClear();

    // Changes due within 500 ms wait for the next try, adding none.
    saveOpenTabs(['2']);
    saveUnreadSessionIds(['u']);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(asyncWrites()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await drain();
    expect(asyncWrites()).toBe(2); // failed again: next try 10 s later, at 15.5 s

    saveOpenTabs(['3']);
    await vi.advanceTimersByTimeAsync(5_000);
    saveOpenTabs(['4']);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(asyncWrites()).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    restore();
    await vi.advanceTimersByTimeAsync(1);
    await appStateSaved();
    expect(asyncWrites()).toBe(3);
    expect(disk.landed.map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({ openTabIds: ['4'], unreadSessionIds: ['u'] }),
    ]);

    // That worked, so changes are saved within 500 ms again.
    saveOpenTabs(['5']);
    await vi.advanceTimersByTimeAsync(500);
    await appStateSaved();
    expect(asyncWrites()).toBe(4);
    expect(JSON.parse(disk.landed.at(-1)!).openTabIds).toEqual(['5']);
  });

  it('a rare save while backing off still tries, and one that works saves every change and ends the backoff', async () => {
    const restore = await failOnce();
    saveOpenTabs(['2']);
    rememberProject('/p');
    expect(syncWrites()).toBe(1);
    expect(disk.landed.map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({ openTabIds: ['2'], projects: ['/p'] }),
    ]);

    // The try that was waiting is gone.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asyncWrites()).toBe(1);

    restore();
    saveOpenTabs(['3']);
    await vi.advanceTimersByTimeAsync(500);
    await appStateSaved();
    expect(asyncWrites()).toBe(2);
    expect(JSON.parse(disk.landed.at(-1)!).openTabIds).toEqual(['3']);
  });

  it('a rare save that fails while backing off adds no background try', async () => {
    const restore = await failOnce(); // next try at 5.5 s
    sync.writeFileSync.mockImplementation((p: string) => { throw noSpace(p); });
    rememberProject('/p');
    expect(syncWrites()).toBe(1);
    expect(disk.landed).toEqual([]);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(asyncWrites()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await drain();
    expect(asyncWrites()).toBe(2); // the try that was waiting, on time

    restore();
    await vi.advanceTimersByTimeAsync(60_000);
    await appStateSaved();
    expect(disk.landed.map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({ openTabIds: ['1'], projects: ['/p'] }),
    ]);
  });

  it('a rare save that fails stops the background write on its way, which then waits out the backoff too', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    const release = holdNext(promises.rename);
    saveOpenTabs(['1']);
    await vi.advanceTimersByTimeAsync(500);
    await drain();
    expect(promises.rename).toHaveBeenCalledTimes(1);

    sync.writeFileSync.mockImplementationOnce((p: string) => { throw noSpace(p); });
    rememberProject('/p'); // next try in 5 s
    release();
    await appStateSaved();
    expect(disk.landed).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(asyncWrites()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await appStateSaved();
    expect(asyncWrites()).toBe(2);
    expect(file.get()).toMatchObject({ openTabIds: ['1'], projects: ['/p'] });
    expect(strays()).toEqual([]);
  });

  it('a rare save that fails starts the backoff', async () => {
    const file = useDisk({ schemaVersion: V });
    loadAppState();
    sync.writeFileSync.mockImplementationOnce((p: string) => { throw noSpace(p); });
    rememberProject('/p');
    expect(file.get().projects).toBeUndefined();
    saveOpenTabs(['t']);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(asyncWrites()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await appStateSaved();
    expect(asyncWrites()).toBe(1);
    expect(file.get()).toMatchObject({ openTabIds: ['t'], projects: ['/p'] });
  });
});

describe('loadPrerequisiteCache', () => {
  it('returns a per-agent cache', () => {
    const status = { git: { available: true }, agents: { 'claude-code': { available: true, authenticated: true } } };
    useDisk({ schemaVersion: V, prerequisiteCache: { status, checkedAt: 1 } });
    expect(loadPrerequisiteCache()?.status).toEqual(status);
  });

  it('drops a cache written before per-agent status', () => {
    useDisk({
      schemaVersion: V,
      prerequisiteCache: { status: { git: { available: true }, agent: { available: true, authenticated: true } }, checkedAt: 1 },
    });
    expect(loadPrerequisiteCache()).toBeNull();
  });
});

describe('model catalogs', () => {
  it('saves and reads back each agent\'s model list', () => {
    useDisk({ schemaVersion: V });
    saveModelCatalog('claude-code', [{ id: 'claude-opus-5-5' }]);
    saveModelCatalog('codex', [{ id: 'codex-a' }]);
    expect(loadModelCatalog('claude-code')).toEqual([{ id: 'claude-opus-5-5' }]);
    expect(loadModelCatalog('codex')).toEqual([{ id: 'codex-a' }]);
    expect(loadModelCatalog('missing')).toBeNull();
  });
});

describe('agent sign-ins', () => {
  it('forgets what one agent last said about its sign-in', () => {
    useDisk({ schemaVersion: V });
    saveAgentSignIn('gemini-cli', { signedIn: true, checkedAt: 1 });
    saveAgentSignIn('copilot-cli', { signedIn: false, message: 'No', checkedAt: 2 });
    expect(forgetAgentSignIn('gemini-cli')).toBe(true);
    expect(loadAgentSignIn('gemini-cli')).toBeNull();
    expect(loadAgentSignIn('copilot-cli')).toMatchObject({ signedIn: false });
    expect(forgetAgentSignIn('gemini-cli')).toBe(false);
  });
});

describe('usage snapshots', () => {
  it('keeps each agent\'s last plan usage, written once the burst settles', async () => {
    const file = useDisk({ schemaVersion: V, usageSnapshots: { other: { available: false, windows: [], fetchedAt: 1 } } });
    const usage = { available: true, plan: 'max', windows: [{ id: 'five_hour', label: '5-hour', utilization: 0.4 }], fetchedAt: 2 };

    saveUsageSnapshot('claude-code', usage);
    saveUsageSnapshot('claude-code', { ...usage, updatedAt: 3 });
    expect(loadUsageSnapshot('claude-code')?.updatedAt).toBe(3);
    expect(asyncWrites()).toBe(0);

    vi.advanceTimersByTime(600);
    await appStateSaved();
    expect(file.get().usageSnapshots['claude-code'].updatedAt).toBe(3);
    expect(file.get().usageSnapshots.other.fetchedAt).toBe(1);
    expect(loadUsageSnapshot('missing')).toBeNull();
  });

  it('drops a malformed usage map instead of failing the whole file', () => {
    expect(validateAppState({ usageSnapshots: { a: { windows: 'nope' } } }).usageSnapshots).toBeUndefined();
  });
});

describe('projects', () => {
  it('keeps a project with no conversations across a restart', async () => {
    const file = useDisk({ projects: [] });
    rememberProject('C:\\notes');
    // In the file before it returns, so a crash right after can't lose it.
    expect(file.get().projects).toEqual(['C:\\notes']);
    await appStateSaved();
    resetAppStateForTests();
    // At the next launch the manifest knows nothing about it.
    expect(listProjects([])).toEqual(['C:\\notes']);
    expect(file.get().projects).toEqual(['C:\\notes']);
  });

  it('adds projects the manifest knows once, after the remembered ones, in order', () => {
    expect(mergeProjects(['/b'], ['/a', '/b', '/c'])).toEqual(['/b', '/a', '/c']);
    expect(mergeProjects(undefined, ['/a', '/b'])).toEqual(['/a', '/b']);
  });

  it('starts the list from the manifest the first time, keeping its order', () => {
    const file = useDisk({});
    expect(listProjects(['/a', '/b'])).toEqual(['/a', '/b']);
    expect(file.get().projects).toEqual(['/a', '/b']);
    rememberProject('/c');
    rememberProject('/a');
    expect(file.get().projects).toEqual(['/a', '/b', '/c']);
    expect(asyncWrites()).toBe(0);
  });

  it('merges a list made while the file was locked with the file\'s, once it can be read', async () => {
    const file = useDisk({ schemaVersion: V, projects: ['/kept'] });
    const unlock = lockReads();
    expect(listProjects(['/m'])).toEqual(['/m']);
    await vi.advanceTimersByTimeAsync(4_000);
    unlock();
    await vi.advanceTimersByTimeAsync(5_000);
    await appStateSaved();
    expect(file.get().projects).toEqual(['/kept', '/m']);
  });

  it('names the project added last, for the folder picker', () => {
    useDisk({});
    expect(lastAddedProject()).toBeNull();
    rememberProject('/a');
    rememberProject('/b');
    expect(lastAddedProject()).toBe('/b');
    forgetProject('/b');
    expect(lastAddedProject()).toBe('/a');
  });

  it('forgets a removed project', () => {
    const file = useDisk({ projects: ['/a', '/b'] });
    forgetProject('/a');
    expect(file.get().projects).toEqual(['/b']);
    expect(listProjects([])).toEqual(['/b']);
  });

  it('keeps one project for a folder added again in other letters, under the path it had', () => {
    const file = useDisk({ projects: ['c:\\code\\app'] });
    expect(rememberProject('C:\\Code\\app')).toBe('c:\\code\\app');
    expect(rememberProject('C:\\Code\\api')).toBe('C:\\Code\\api');
    expect(file.get().projects).toEqual(['c:\\code\\app', 'C:\\Code\\api']);
  });

  it('keeps both of a folder that is listed twice already, as each has its own threads', () => {
    const file = useDisk({ projects: ['c:\\code\\app', 'C:\\code\\app'] });
    expect(listProjects(['c:\\code\\app', 'C:\\code\\app'])).toHaveLength(2);
    expect(rememberProject('C:\\code\\app')).toBe('C:\\code\\app');
    expect(forgetProject('C:\\code\\app')).toBe(true);
    expect(file.get().projects).toEqual(['c:\\code\\app']);
    expect(forgetProject('c:\\code\\app')).toBe(false);
  });

  it("doesn't bring back a removed project for the threads it still has, until it is added again", async () => {
    const file = useDisk({ projects: ['c:\\code\\gone', '/b'] });
    forgetProject('c:\\code\\gone', { threadsStay: true });
    await appStateSaved();
    resetAppStateForTests();
    expect(listProjects(['c:\\code\\gone', '/b'])).toEqual(['/b']);
    expect(removedProjects()).toEqual(['c:\\code\\gone']);
    expect(file.get().projects).toEqual(['/b']);

    // Under the path its threads are kept by.
    expect(rememberProject('C:\\code\\gone')).toBe('c:\\code\\gone');
    expect(removedProjects()).toEqual([]);
    expect(listProjects(['c:\\code\\gone', '/b'])).toEqual(['/b', 'c:\\code\\gone']);
  });

  it('drops a malformed project list', () => {
    expect(validateAppState({ projects: 'nope' }).projects).toBeUndefined();
  });
});


describe('conversation groups', () => {
  const billing = { id: 'g1', name: 'Billing', sessionIds: ['a', 'b'] };

  it('reads back the latest before it is saved, then saves it with the rest', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    saveConversationGroups([{ ...billing, name: 'old' }]);
    saveConversationGroups([billing]);
    expect(loadConversationGroups()).toEqual([billing]);
    expect(syncWrites() + asyncWrites()).toBe(0);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(asyncWrites()).toBe(1);
    expect(file.get()).toMatchObject({ groups: [billing], openTabIds: ['keep'] });
  });

  it('has none until the first is saved', () => {
    useDisk(undefined);
    expect(loadConversationGroups()).toEqual([]);
  });

  it('says it can\'t tell while the file can\'t be read, rather than "none"', () => {
    useDisk({ schemaVersion: V, groups: [billing] });
    lockReads();
    expect(loadConversationGroups()).toBeNull();
  });

  it('drops a malformed group and keeps the rest', () => {
    const state = validateAppState({ groups: [billing, { id: '', name: 'x', sessionIds: ['c'] }, { name: 'no id' }, 'junk'] });
    expect(state.groups).toEqual([billing]);
    expect(validateAppState({ groups: 'nope' }).groups).toBeUndefined();
  });

  it('lists a conversation once, in its first group, and drops a group left with none', () => {
    const state = validateAppState({ groups: [
      { id: 'g1', name: 'A', sessionIds: ['a', 'a', 'b'] },
      { id: 'g2', name: 'B', sessionIds: ['b', 'c'] },
      { id: 'g3', name: 'C', sessionIds: ['a'] },
      { id: 'g4', name: 'D', sessionIds: [] },
    ] });
    expect(state.groups).toEqual([
      { id: 'g1', name: 'A', sessionIds: ['a', 'b'] },
      { id: 'g2', name: 'B', sessionIds: ['c'] },
    ]);
  });

  it('ignores junk from the renderer instead of saving it', () => {
    useDisk({ schemaVersion: V, groups: [billing] });
    saveConversationGroups('everything');
    flushPendingSaves();
    expect(syncWrites() + asyncWrites()).toBe(0);
    expect(loadConversationGroups()).toEqual([billing]);
  });
});

describe('skill schedules', () => {
  const schedule = {
    id: 's1', repoPath: '/repo', agentId: 'gemini-cli', skill: 'work-linear-issue', note: 'Go', start: 'new', permissionMode: 'plan',
    timing: { kind: 'daily', time: '09:00', weekdaysOnly: true },
    maxOpen: 2, paused: false, scheduledFrom: 1, checkedThrough: 2, sessionIds: ['a'],
    lastOutcome: { at: 3, sessionId: 'a' },
  } as const;

  it('saves a change by hand straight away', () => {
    const file = useDisk({ schemaVersion: V });
    saveSkillSchedules([structuredClone(schedule) as never], true);
    expect(syncWrites()).toBe(1);
    expect(file.get()).toMatchObject({ skillSchedules: [schedule] });
    expect(loadSkillSchedules()).toEqual([schedule]);
  });

  it("says it can't tell while the file can't be read, rather than \"none\"", () => {
    useDisk({ schemaVersion: V, skillSchedules: [schedule] });
    lockReads();
    expect(loadSkillSchedules()).toBeNull();
  });

  it('applies a change made while the file is locked once it can be read', async () => {
    const file = useDisk({ schemaVersion: V, skillSchedules: [schedule] });
    const unlock = lockReads();
    updateSkillSchedules((list) => list.map((s) => ({ ...s, sessionIds: [...s.sessionIds, 'b'] })));
    expect(loadSkillSchedules()).toBeNull();
    unlock();
    expect(loadSkillSchedules()?.[0].sessionIds).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(500);
    await appStateSaved();
    expect(file.get().skillSchedules[0].sessionIds).toEqual(['a', 'b']);
  });

  it('drops a malformed schedule and keeps the rest', () => {
    const state = validateAppState({ skillSchedules: [
      schedule,
      { ...schedule, id: 's2', timing: { kind: 'daily', time: 'soon', weekdaysOnly: false } },
      { ...schedule, id: 's3', maxOpen: 0 },
      { ...schedule, id: 's4', skill: '' },
      { ...schedule, id: 's5', timing: { kind: 'manual' } },
      'junk',
    ] });
    expect(state.skillSchedules).toEqual([schedule]);
    expect(validateAppState({ skillSchedules: 'nope' }).skillSchedules).toBeUndefined();
  });
});

describe('Board views', () => {
  const mine = { ...starterBoardViews()[0], id: 'mine', name: 'Mine', lanes: 'agent', filters: [{ field: 'agent', op: 'is', values: ['gemini'] }] };

  it('starts from the starter views, on the All view', () => {
    useDisk({ schemaVersion: V });
    const state = loadBoardViews()!;
    expect(state.views.map((v) => v.id)).toEqual(['board-all', 'board-projects', 'board-groups']);
    expect(state.activeId).toBe(DEFAULT_BOARD_VIEW_ID);
    expect(state.views.every((v) => v.sort === 'unread-first')).toBe(true);
  });

  it('carries an old layout over: its lanes pick the view, its sort goes on every starter', () => {
    useDisk({ schemaVersion: V, boardLayout: { lanes: 'group', sort: 'last-active' } });
    const state = loadBoardViews()!;
    expect(state.activeId).toBe('board-groups');
    expect(state.views.map((v) => v.sort)).toEqual(['last-active', 'last-active', 'last-active']);
    expect(state.views.find((v) => v.id === 'board-groups')?.lanes).toBe('group');
  });

  it('saves views with the rest, and the old layout no longer matters', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'], boardLayout: { lanes: 'project', sort: 'last-active' } });
    saveBoardViews({ views: [mine], activeId: 'mine' });
    expect(loadBoardViews()).toEqual({ views: [mine], activeId: 'mine' });
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toMatchObject({ boardViews: { views: [mine], activeId: 'mine' }, openTabIds: ['keep'] });
  });

  it('ignores junk from the renderer, keeping the saved views', () => {
    useDisk({ schemaVersion: V, boardViews: { views: [mine], activeId: 'mine' } });
    for (const junk of ['junk', null, [], {}, { views: [], activeId: 'x' }, { views: ['junk'] }]) {
      saveBoardViews(junk);
    }
    expect(loadBoardViews()).toEqual({ views: [mine], activeId: 'mine' });
  });

  it('fixes bad settings one by one, refuses Status lanes, and keeps the view', () => {
    useDisk({ schemaVersion: V, boardViews: { activeId: 'gone', views: [
      { id: 'a', name: '', icon: 'nope', filters: [{ field: 'branch', op: 'is', values: ['x'] }, 'junk'], match: 'some', lanes: 'status', sort: 'newest' },
      { id: 'a', name: 'Duplicate' },
    ] } });
    expect(loadBoardViews()).toEqual({ activeId: 'a', views: [
      { id: 'a', name: 'Untitled view', icon: 'star', filters: [], match: 'all', lanes: null, sort: 'unread-first' },
    ] });
    expect(validateAppState({ boardViews: 'nope' }).boardViews).toBeUndefined();
  });

  it('resets only the half of an old layout that is bad', () => {
    useDisk({ schemaVersion: V, boardLayout: { lanes: 'project', sort: 'sideways' } });
    const state = loadBoardViews()!;
    expect(state.activeId).toBe('board-projects');
    expect(state.views[0].sort).toBe('unread-first');
  });
});

describe('sidebar views', () => {
  const mine = { ...starterViews()[0], id: 'mine', name: 'Mine', filters: [{ field: 'agent', op: 'is', values: ['gemini'] }] };

  it('starts from the starter views, in the old sections\' Name / Age order', () => {
    useDisk({ schemaVersion: V, sessionSort: { key: 'name', dir: 'asc' } });
    const state = loadSidebarViews()!;
    expect(state.activeId).toBe('open');
    expect(state.views.map((v) => v.id)).toEqual(['open', 'projects', 'groups', 'needs-me', 'pull-requests']);
    expect(state.views.map((v) => `${v.order} ${v.dir}`)).toEqual([
      'name asc', 'name asc', 'name asc', 'lastActive desc', 'lastActive desc',
    ]);
    resetAppStateForTests();
    useDisk({ schemaVersion: V, sessionSort: { key: 'age', dir: 'asc' } });
    expect(loadSidebarViews()!.views[0]).toMatchObject({ order: 'lastActive', dir: 'asc' });
  });

  it('saves views only when asked, with the rest of the state', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    loadSidebarViews();
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()?.sidebarViews).toBeUndefined();
    saveSidebarViews({ views: [mine], activeId: 'mine' });
    expect(loadSidebarViews()).toEqual({ views: [mine], activeId: 'mine' });
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toMatchObject({ sidebarViews: { views: [mine], activeId: 'mine' }, openTabIds: ['keep'] });
  });

  it('adds Error to a saved Needs me view still as it shipped, and leaves one you changed', () => {
    const [, , , needsMe] = starterViews();
    const asShipped = { ...needsMe, filters: [{ field: 'status', op: 'is', values: ['unread', 'needs-you'] }] };
    useDisk({ schemaVersion: V, sidebarViews: { views: [asShipped, mine], activeId: 'needs-me' } });
    expect(loadSidebarViews()!.views).toEqual([
      { ...asShipped, filters: [{ field: 'status', op: 'is', values: ['unread', 'needs-you', 'error'] }] },
      mine,
    ]);
    for (const filters of [
      [{ field: 'status', op: 'is', values: ['needs-you'] }],
      [{ field: 'status', op: 'not', values: ['needs-you', 'unread'] }],
      [{ field: 'status', op: 'is', values: ['needs-you', 'unread'] }, { field: 'agent', op: 'is', values: ['gemini'] }],
    ]) {
      resetAppStateForTests();
      useDisk({ schemaVersion: V, sidebarViews: { views: [{ ...needsMe, filters }], activeId: 'needs-me' } });
      expect(loadSidebarViews()!.views[0].filters).toEqual(filters);
    }
  });

  it('gives an untouched Open view its status headings once, when upgrading, and leaves one you changed', () => {
    const [open, projects] = starterViews({ order: 'name', dir: 'asc' });
    const flat = { ...open, groupBy: null };
    const groupByAfter = (schemaVersion: number, view: unknown) => {
      resetAppStateForTests();
      useDisk({ schemaVersion, sidebarViews: { views: [view, projects], activeId: 'open' } });
      return loadSidebarViews()!.views[0];
    };
    expect(groupByAfter(1, flat)).toEqual({ ...flat, groupBy: 'status' });
    // Taken off again since: it stays off.
    expect(groupByAfter(V, flat).groupBy).toBeNull();
    for (const mineNow of [
      { ...flat, name: 'Mine' }, { ...flat, filters: [] }, { ...flat, rows: { ...flat.rows, agent: true } }, { ...flat, id: 'copy' },
    ]) {
      expect(groupByAfter(1, mineNow)).toEqual(mineNow);
    }
    expect(upgradeAppState({ schemaVersion: 1, sidebarViews: 'junk' }).state.sidebarViews).toBeUndefined();
  });

  it('ignores junk from the renderer, and a list with no usable view, keeping the saved one', () => {
    useDisk({ schemaVersion: V, sidebarViews: { views: [mine], activeId: 'mine' } });
    for (const junk of ['junk', null, [], {}, { views: [] }, { views: [{ name: 'no id' }], activeId: 'x' }]) {
      saveSidebarViews(junk);
    }
    expect(loadSidebarViews()).toEqual({ views: [mine], activeId: 'mine' });
  });

  it('keeps a view whose settings are bad, falling each back on its own', () => {
    useDisk({ schemaVersion: V, sidebarViews: { activeId: 'gone', views: [
      { id: 'v', name: '  ', icon: 'unicorn', filters: [
        { field: 'status', op: 'is', values: ['idle', 'idle'] },
        { field: 'branch', op: 'is', values: ['main'] },
        { field: 'agent', op: 'maybe', values: [] },
        'junk',
      ], match: 'some', groupBy: 'colour', thenBy: 'status', order: 'size', dir: 'up', showEmptyGroups: 'yes', rows: { agent: true, pr: 'no', extra: true } },
      { id: 'v', name: 'Duplicate id' },
      { name: 'No id' },
    ] } });
    const { views, activeId } = loadSidebarViews()!;
    expect(activeId).toBe('v');
    expect(views).toEqual([{
      id: 'v', name: 'Untitled view', icon: 'star',
      filters: [{ field: 'status', op: 'is', values: ['idle'] }],
      match: 'all', groupBy: null, thenBy: 'status', order: 'lastActive', dir: 'desc', showEmptyGroups: false,
      rows: { ...DEFAULT_ROWS, agent: true },
    }]);
  });

  it('falls back to the starter views when no saved view is usable', () => {
    useDisk({ schemaVersion: V, sidebarViews: { views: ['junk'], activeId: 'x' } });
    expect(loadSidebarViews()!.views.map((v) => v.id)[0]).toBe('open');
    expect(validateAppState({ sidebarViews: 'nope' }).sidebarViews).toBeUndefined();
  });

  it('gives the Projects view the old Projects section\'s folds until folds are saved', async () => {
    const file = useDisk({ schemaVersion: V, collapsedRepos: { 'C:/a': false, 'C:/b': true } });
    expect(loadSidebarViewFolds()).toEqual({ projects: { 'C:/a': false, 'C:/b': true } });
    saveSidebarViewFolds({ open: { idle: true }, projects: { 'C:/a': true, bad: 'yes' }, junk: 'x' });
    expect(loadSidebarViewFolds()).toEqual({ open: { idle: true }, projects: { 'C:/a': true } });
    saveSidebarViewFolds('junk');
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toMatchObject({ sidebarViewFolds: { open: { idle: true }, projects: { 'C:/a': true } }, collapsedRepos: { 'C:/b': true } });
  });
});

describe('To do flags', () => {
  it('reads back the latest before it is saved, then saves it with the rest', async () => {
    const file = useDisk({ schemaVersion: V, openTabIds: ['keep'] });
    saveTodoSessionIds(['a']);
    saveTodoSessionIds(['a', 'b']);
    expect(loadTodoSessionIds()).toEqual(['a', 'b']);
    expect(syncWrites() + asyncWrites()).toBe(0);
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toMatchObject({ todoSessionIds: ['a', 'b'], openTabIds: ['keep'] });
  });

  it('has none until the first is saved', () => {
    useDisk(undefined);
    expect(loadTodoSessionIds()).toEqual([]);
  });

  it('says it can\'t tell while the file can\'t be read, rather than "none"', () => {
    useDisk({ schemaVersion: V, todoSessionIds: ['a'] });
    lockReads();
    expect(loadTodoSessionIds()).toBeNull();
  });

  it('ignores junk from the renderer and in the file', () => {
    useDisk({ schemaVersion: V, todoSessionIds: ['a'] });
    saveTodoSessionIds([1, 2]);
    saveTodoSessionIds('a');
    flushPendingSaves();
    expect(syncWrites() + asyncWrites()).toBe(0);
    expect(loadTodoSessionIds()).toEqual(['a']);
    expect(validateAppState({ todoSessionIds: 'nope' }).todoSessionIds).toBeUndefined();
  });
});

describe('pinned and snoozed threads', () => {
  it('are saved with the rest and read back', async () => {
    const file = useDisk({ schemaVersion: V, todoSessionIds: ['keep'] });
    expect(loadPinnedSessionIds()).toEqual([]);
    expect(loadSnoozedSessions()).toEqual({});
    savePinnedSessionIds(['a']);
    saveSnoozedSessions({ b: 5 });
    expect(loadPinnedSessionIds()).toEqual(['a']);
    expect(loadSnoozedSessions()).toEqual({ b: 5 });
    vi.advanceTimersByTime(500);
    await appStateSaved();
    expect(file.get()).toMatchObject({ pinnedSessionIds: ['a'], snoozedSessions: { b: 5 }, todoSessionIds: ['keep'] });
  });

  it('are null while the file can\'t be read', () => {
    useDisk({ schemaVersion: V, pinnedSessionIds: ['a'], snoozedSessions: { b: 5 } });
    lockReads();
    expect(loadPinnedSessionIds()).toBeNull();
    expect(loadSnoozedSessions()).toBeNull();
  });

  it('ignore junk from the renderer and in the file', () => {
    useDisk({ schemaVersion: V, pinnedSessionIds: ['a'], snoozedSessions: { b: 5 } });
    savePinnedSessionIds([1]);
    saveSnoozedSessions({ b: 'soon' });
    saveSnoozedSessions(['b']);
    expect(loadPinnedSessionIds()).toEqual(['a']);
    expect(loadSnoozedSessions()).toEqual({ b: 5 });
    expect(validateAppState({ pinnedSessionIds: 1, snoozedSessions: { b: null } })).toMatchObject({ pinnedSessionIds: undefined, snoozedSessions: undefined });
  });
});
