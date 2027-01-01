import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import type { Bookmark, BookmarkLink, TextQuote } from '../shared/types.js';
import { readJsonFile, writeFileAtomicSync } from './json-file.js';
import { logger } from './logger.js';

/** Max stored snippet length — keeps bookmarks.json small. */
const MAX_TEXT = 2000;
/** Most links one bookmark keeps, the longest address kept (a cut one
 *  wouldn't work) and the longest link text (cut, it still reads). */
const MAX_LINKS = 20;
const MAX_HREF = 2048;
const MAX_LINK_TEXT = 200;
/** Most context kept either side of a quoted passage (text-anchor.ts keeps 32). */
const MAX_QUOTE_CONTEXT = 64;

let cached: Bookmark[] | null = null;

function getBookmarksPath(): string {
  return path.join(app.getPath('userData'), 'bookmarks.json');
}

/** Save `next` as the list. Throws, with the list as it was, when it can't:
 *  a bookmark that only looks saved is gone at the next start. */
function save(next: Bookmark[]): void {
  try {
    writeFileAtomicSync(getBookmarksPath(), JSON.stringify(next, null, 2));
  } catch (err) {
    logger.warn('[bookmarks] could not save bookmarks:', err);
    throw new Error("Couldn't save your bookmarks, so nothing was changed. Check that there is free disk space, then try again.", { cause: err });
  }
  cached = next;
}

/** The saved list (empty when missing or damaged), or null when the file
 *  exists but can't be read right now. */
function readBookmarks(): Bookmark[] | null {
  const read = readJsonFile(getBookmarksPath());
  if (read.kind === 'unreadable') return null;
  return read.kind === 'ok' && Array.isArray(read.value) ? (read.value as Bookmark[]) : [];
}

export function loadBookmarks(): Bookmark[] {
  const list = readBookmarks();
  // Unreadable: keep what was read before. With nothing yet, show none but
  // don't cache that, so the next call reads the file again.
  if (!list) return cached ?? [];
  cached = list;
  return cached;
}

export function getBookmarks(): Bookmark[] {
  if (!cached) return loadBookmarks();
  return cached;
}

/** The list to change. Throws when the file can't be read, rather than save
 *  a list that is missing everything in it. */
function bookmarksForUpdate(): Bookmark[] {
  if (cached) return cached;
  const list = readBookmarks();
  if (!list) throw new Error("Couldn't read your saved bookmarks, so nothing was changed. Try again in a moment.");
  cached = list;
  return cached;
}

/** The links worth saving from the renderer's list: an http(s) address or
 *  a file path, each once, few and short enough to keep the file small. */
function keptLinks(links: unknown): BookmarkLink[] {
  if (!Array.isArray(links)) return [];
  const kept: BookmarkLink[] = [];
  const seen = new Set<string>();
  for (const link of links as unknown[]) {
    if (kept.length >= MAX_LINKS) break;
    if (!link || typeof link !== 'object') continue;
    const { kind, href, text } = link as Record<string, unknown>;
    if (kind !== 'web' && kind !== 'file') continue;
    if (typeof href !== 'string' || !href.trim() || href.length > MAX_HREF) continue;
    if (kind === 'web' && !/^https?:\/\//i.test(href)) continue;
    const key = `${kind} ${href}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = typeof text === 'string' && text.trim() ? text.trim() : href;
    kept.push({ kind, href, text: label.slice(0, MAX_LINK_TEXT) });
  }
  return kept;
}

/** The renderer's quote of the passage, if it is one, cut to size. */
function keptQuote(quote: unknown): TextQuote | null {
  if (!quote || typeof quote !== 'object') return null;
  const { exact, prefix, suffix } = quote as Record<string, unknown>;
  if (typeof exact !== 'string' || !exact || typeof prefix !== 'string' || typeof suffix !== 'string') return null;
  return {
    exact: exact.slice(0, MAX_TEXT),
    prefix: prefix.slice(-MAX_QUOTE_CONTEXT),
    suffix: suffix.slice(0, MAX_QUOTE_CONTEXT),
  };
}

export function addBookmark(input: Omit<Bookmark, 'id' | 'createdAt'>): Bookmark {
  const list = bookmarksForUpdate();
  const { links, quote: givenQuote, ...rest } = input;
  const kept = keptLinks(links);
  const quote = keptQuote(givenQuote);
  const bookmark: Bookmark = {
    ...rest,
    selectedText: (input.selectedText ?? '').slice(0, MAX_TEXT),
    // Left out when there are none, as on bookmarks saved before links were.
    ...(kept.length > 0 ? { links: kept } : {}),
    ...(quote ? { quote } : {}),
    id: randomUUID(),
    createdAt: Date.now(),
  };
  save([bookmark, ...list]);
  return bookmark;
}

export function removeBookmark(id: string): void {
  const list = bookmarksForUpdate();
  save(list.filter((b) => b.id !== id));
}

export function updateBookmark(
  id: string,
  patch: Partial<Pick<Bookmark, 'note' | 'eventIndex'>>,
): void {
  const list = bookmarksForUpdate();
  save(list.map((b) => (b.id === id ? { ...b, ...patch } : b)));
}

export function removeBookmarksForSession(sessionId: string): void {
  const list = bookmarksForUpdate();
  const rest = list.filter((b) => b.sessionId !== sessionId);
  // Their thread is gone either way: one that can't be saved now goes out
  // with the next change.
  cached = rest;
  save(rest);
}

/** Test hook: forget the cached list, as at app start. */
export function resetBookmarksCache(): void {
  cached = null;
}
