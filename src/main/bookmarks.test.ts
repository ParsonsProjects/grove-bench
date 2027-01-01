import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.hoisted ensures these are available when the mock factory runs
const { mockReadFileSync, mockWriteFileSync, mockRenameSync } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockRenameSync: vi.fn(),
}));

vi.mock('node:fs', () => ({
  default: {
    readFileSync: mockReadFileSync,
    writeFileSync: mockWriteFileSync,
    renameSync: mockRenameSync,
    copyFileSync: vi.fn(),
    rmSync: vi.fn(),
  },
}));

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  loadBookmarks,
  getBookmarks,
  addBookmark,
  removeBookmark,
  updateBookmark,
  removeBookmarksForSession,
  resetBookmarksCache,
} from './bookmarks.js';

// Simulated disk so writeFileSync -> readFileSync round-trips work.
let disk: string | null;

function wireDisk() {
  disk = null;
  const temp = new Map<string, string>();
  mockReadFileSync.mockImplementation(() => {
    if (disk == null) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    return disk;
  });
  // Writes land in a temp file; the rename puts them in place.
  mockWriteFileSync.mockImplementation((p: string, data: string) => { temp.set(p, data); });
  mockRenameSync.mockImplementation((from: string) => { disk = temp.get(from) ?? null; temp.delete(from); });
}

const base = {
  sessionId: 's1',
  repoPath: '/repo',
  sessionLabel: 'main',
  messageUuid: 'u1',
  eventIndex: 3,
  selectedText: 'const x = 1;',
};

beforeEach(() => {
  vi.clearAllMocks();
  wireDisk();
  loadBookmarks(); // reset module cache to empty
});

describe('loadBookmarks', () => {
  it('returns an empty list when the file does not exist', () => {
    expect(loadBookmarks()).toEqual([]);
  });

  it('returns an empty list on corrupt JSON', () => {
    disk = 'not valid json {{{';
    expect(loadBookmarks()).toEqual([]);
  });

  it('coerces a non-array payload to an empty list', () => {
    disk = JSON.stringify({ nope: true });
    expect(loadBookmarks()).toEqual([]);
  });
});

describe('addBookmark', () => {
  it('assigns id + createdAt and returns the created bookmark', () => {
    const created = addBookmark(base);
    expect(created.id).toBeTruthy();
    expect(typeof created.createdAt).toBe('number');
    expect(created.sessionId).toBe('s1');
    expect(created.selectedText).toBe('const x = 1;');
  });

  it('prepends so the newest bookmark is first', () => {
    addBookmark({ ...base, selectedText: 'first' });
    addBookmark({ ...base, selectedText: 'second' });
    const list = getBookmarks();
    expect(list).toHaveLength(2);
    expect(list[0].selectedText).toBe('second');
    expect(list[1].selectedText).toBe('first');
  });

  it('caps selectedText length', () => {
    const created = addBookmark({ ...base, selectedText: 'x'.repeat(5000) });
    expect(created.selectedText.length).toBe(2000);
  });

  it('persists to disk', () => {
    addBookmark(base);
    expect(mockWriteFileSync).toHaveBeenCalled();
    expect(disk).toContain('const x = 1;');
  });

  it("keeps the selection's links, and saves them", () => {
    const links = [
      { kind: 'web' as const, href: 'https://example.com/docs', text: 'the docs' },
      { kind: 'file' as const, href: 'src/app.ts:42', text: 'app.ts' },
    ];
    expect(addBookmark({ ...base, links }).links).toEqual(links);
    expect(JSON.parse(disk!)[0].links).toEqual(links);
  });

  it('leaves links out when there are none', () => {
    expect(addBookmark(base)).not.toHaveProperty('links');
    expect(addBookmark({ ...base, links: [] })).not.toHaveProperty('links');
  });

  it('keeps the quote of the passage, cut to size, to highlight it in the thread', () => {
    const quote = { exact: 'x'.repeat(2500), prefix: 'p'.repeat(100), suffix: 's'.repeat(100) };
    const saved = addBookmark({ ...base, quote }).quote!;
    expect(saved.exact).toHaveLength(2000);
    // The context nearest the passage: the end of the prefix, the start of the suffix.
    expect(saved.prefix).toBe('p'.repeat(64));
    expect(saved.suffix).toBe('s'.repeat(64));
    expect(JSON.parse(disk!)[0].quote).toEqual(saved);
  });

  it("leaves out a quote that isn't one", () => {
    expect(addBookmark(base)).not.toHaveProperty('quote');
    for (const quote of [null, 'text', { exact: '', prefix: '', suffix: '' }, { exact: 'x', prefix: 1, suffix: '' }]) {
      expect(addBookmark({ ...base, quote: quote as never })).not.toHaveProperty('quote');
    }
  });

  it("drops links that aren't well formed, an address twice, and any past the cap", () => {
    const links = [
      { kind: 'web', href: 'javascript:alert(1)', text: 'x' },
      { kind: 'ftp', href: 'ftp://example.com', text: 'x' },
      { kind: 'web', href: 'https://example.com/' + 'a'.repeat(3000), text: 'too long' },
      { kind: 'web', href: 42, text: 'x' },
      null,
      { kind: 'web', href: 'https://example.com/one', text: '  ' },
      { kind: 'web', href: 'https://example.com/one', text: 'again' },
      ...Array.from({ length: 30 }, (_, i) => ({ kind: 'web', href: `https://example.com/${i}`, text: 't'.repeat(500) })),
    ];
    const kept = addBookmark({ ...base, links: links as never }).links!;
    expect(kept).toHaveLength(20);
    // A blank text reads as the address.
    expect(kept[0]).toEqual({ kind: 'web', href: 'https://example.com/one', text: 'https://example.com/one' });
    expect(kept[1].text).toHaveLength(200);
  });
});

describe('removeBookmark', () => {
  it('removes a bookmark by id', () => {
    const a = addBookmark({ ...base, selectedText: 'a' });
    addBookmark({ ...base, selectedText: 'b' });
    removeBookmark(a.id);
    const list = getBookmarks();
    expect(list).toHaveLength(1);
    expect(list[0].selectedText).toBe('b');
  });

  it('is a no-op for an unknown id', () => {
    addBookmark(base);
    removeBookmark('missing');
    expect(getBookmarks()).toHaveLength(1);
  });
});

describe('updateBookmark', () => {
  it('patches the note', () => {
    const a = addBookmark(base);
    updateBookmark(a.id, { note: 'remember this' });
    expect(getBookmarks()[0].note).toBe('remember this');
  });

  it('patches the cached eventIndex', () => {
    const a = addBookmark({ ...base, eventIndex: null });
    updateBookmark(a.id, { eventIndex: 42 });
    expect(getBookmarks()[0].eventIndex).toBe(42);
  });

  it('leaves other bookmarks untouched', () => {
    const a = addBookmark({ ...base, selectedText: 'a' });
    const b = addBookmark({ ...base, selectedText: 'b' });
    updateBookmark(a.id, { note: 'x' });
    const list = getBookmarks();
    expect(list.find((m) => m.id === b.id)?.note).toBeUndefined();
  });
});

describe('removeBookmarksForSession', () => {
  it('removes every bookmark for the given session', () => {
    addBookmark({ ...base, sessionId: 's1' });
    addBookmark({ ...base, sessionId: 's1' });
    addBookmark({ ...base, sessionId: 's2' });
    removeBookmarksForSession('s1');
    const list = getBookmarks();
    expect(list).toHaveLength(1);
    expect(list[0].sessionId).toBe('s2');
  });
});

describe('persistence round-trip', () => {
  it('reloads what was written from disk', () => {
    const created = addBookmark(base);
    // Drop the in-memory cache and re-read from the simulated disk.
    const reloaded = loadBookmarks();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].id).toBe(created.id);
    expect(reloaded[0].selectedText).toBe('const x = 1;');
  });
});

describe("when the file can't be written", () => {
  it('says so and leaves the list as it was, but forgets a deleted thread at the next save', () => {
    const b = addBookmark(base);
    const saved = disk;
    mockWriteFileSync.mockImplementation(() => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); });
    expect(() => addBookmark({ ...base, messageUuid: 'u2' })).toThrow(/Couldn't save your bookmarks/);
    expect(() => updateBookmark(b.id, { note: 'n' })).toThrow(/Couldn't save your bookmarks/);
    expect(() => removeBookmark(b.id)).toThrow(/Couldn't save your bookmarks/);
    expect(getBookmarks()).toEqual([b]);
    expect(() => removeBookmarksForSession('s1')).toThrow(/Couldn't save your bookmarks/);
    expect(disk).toBe(saved);

    wireDisk();
    const other = addBookmark({ ...base, sessionId: 's2' });
    expect(loadBookmarks()).toEqual([other]);
  });
});

describe('when the file exists but can\'t be read', () => {
  const lock = () => mockReadFileSync.mockImplementation(() => {
    throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  });

  it('refuses changes at start-up rather than save over the saved list', () => {
    addBookmark(base);
    const saved = disk;
    resetBookmarksCache();
    lock();

    expect(getBookmarks()).toEqual([]);
    expect(() => addBookmark({ ...base, messageUuid: 'u2' })).toThrow(/nothing was changed/);
    expect(() => removeBookmarksForSession('s1')).toThrow(/nothing was changed/);
    expect(disk).toBe(saved);
  });

  it('keeps the list it already has', () => {
    const b = addBookmark(base);
    lock();
    expect(loadBookmarks()).toEqual([b]);
    expect(addBookmark({ ...base, messageUuid: 'u2' }).messageUuid).toBe('u2');
    expect(JSON.parse(disk!)).toHaveLength(2);
  });
});
