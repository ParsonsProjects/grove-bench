import fs from 'node:fs';
import path from 'node:path';
import * as memory from './memory.js';
import { perfLine } from './perf-log.js';
import { oneLine, stripMarkdown } from '../shared/plain-text.js';
import { FRONTMATTER } from '../shared/memory-file.js';
import type { ArchivedMemoryNote } from '../shared/types.js';

/**
 * Keyword search over a project's memory files and its archived thread notes
 * (memory_search, docs/memory-search-plan.md). BM25 over each file's title,
 * description, path and text, with the title and description counting for
 * more (the idea behind BM25F): https://en.wikipedia.org/wiki/Okapi_BM25
 *
 * Each project's files are kept split into words between searches, keyed by
 * path, modified time and size, so a search only reads files that changed.
 * Archived notes never change, so a large archive costs one read per note.
 */

// ─── Tuning ───

/** BM25's term-frequency saturation and length normalisation, inside the
 *  usual ranges (k1 1.2 to 2.0, b 0.75). */
const K1 = 1.2;
const B = 0.75;

/** How much a word counts in each part of a file. */
const FIELD_WEIGHT = { title: 3, description: 2, path: 2, body: 1 } as const;

/** A query word of this length or more also matches longer words that start
 *  with it ("compact" finds "compaction"), at PREFIX_FACTOR of an exact match. */
const PREFIX_MIN_LENGTH = 4;
const PREFIX_FACTOR = 0.8;
/** What another form of a word counts, when no file has the word (sameStem). */
const STEM_FACTOR = 0.5;
/** Longer words a query word may stand for, the commonest first. */
const MAX_PREFIX_MATCHES = 50;

/** Archived notes may be out of date: a current file wins a close call. */
const ARCHIVED_FACTOR = 0.7;

export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 20;
/** Words of a query past this many, as typed, are ignored. */
const MAX_QUERY_WORDS = 24;
/** So are words past this many once split (camelCase parts, Chinese pairs),
 *  so a pasted text can't make one search slow. */
const MAX_SPLIT_WORDS = 48;
/** Longest snippet, in characters. */
const SNIPPET_CHARS = 200;
/** How much of one file is indexed and looked at for a snippet: many times
 *  any normal note, and little enough not to stall the main process. */
const MAX_SCAN_CHARS = 256 * 1024;
/** How much of one line a snippet is made from: stripMarkdown gets slow on
 *  very long lines. */
const MAX_LINE_CHARS = 2000;
/** Files stat'ed or read at once, so a large archive doesn't open them all. */
const IO_BATCH = 64;
/** Projects whose index is kept between searches; the one searched longest
 *  ago is dropped past this. */
const MAX_INDEXES = 8;
/** The word table is rebuilt once this many words are in no file any more
 *  and they outnumber the live ones (files changed or deleted leave them). */
const DEAD_WORDS_REBUILD = 1000;

/** Words too common to tell files apart. */
const COMMON_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'does', 'for', 'from', 'has', 'have',
  'how', 'if', 'in', 'into', 'is', 'it', 'its', 'not', 'of', 'on', 'or', 'so', 'that', 'the', 'their', 'then',
  'there', 'these', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'you', 'your',
]);

// ─── Words ───

/** Runs of text in any script: letters, the marks that combine with them
 *  (accents, Devanagari vowel signs) and digits. */
const WORD_RUN = /[\p{L}\p{M}\p{N}]+/gu;

/** Scripts that don't put a space at every word: Chinese and Japanese put
 *  none, and Korean joins particles to the word. Script_Extensions (scx), as
 *  the long vowel mark in サーバー has no script of its own. */
const NO_SPACES = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
const NO_SPACES_RUN = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]{2,}/gu;

/** Accents on Latin, Greek and Cyrillic letters. Not the marks other scripts
 *  spell words with (Japanese が stays apart from か). */
const ACCENTS = /[\u0300-\u036f]/g;

/** Letters that are another one with something added but that Unicode doesn't
 *  take apart, and how people type them without it: Łódź as Lodz. */
const PLAIN_LETTERS: Record<string, string> = {
  ß: 'ss', ẞ: 'SS', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L',
  đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ħ: 'h', Ħ: 'H', ı: 'i',
};
const SPECIAL_LETTER = new RegExp(`[${Object.keys(PLAIN_LETTERS).join('')}]`, 'g');

/** Text without accents, and with one form of each letter (NFKD: full-width
 *  ＮＥＴ is NET), so the same word typed two ways compares equal. */
function plainLetters(text: string): string {
  return text.normalize('NFKD').replace(ACCENTS, '').normalize('NFC').replace(SPECIAL_LETTER, (c) => PLAIN_LETTERS[c]);
}

/** An acronym's plural: APIs, URLs. */
const ACRONYM_PLURAL = /^\p{Lu}{2,}s$/u;

/** One character is a word only where words can be that short (猫). */
const keep = (w: string) => (w.length >= 2 || NO_SPACES.test(w)) && !COMMON_WORDS.has(w);

/**
 * The words search compares, repeats kept for counting, without one-letter
 * and common words. Text is split into runs of letters, marks and digits in
 * any script, without accents (plainLetters), so "cafe" and "café" are one
 * word. Each run is a word, lower case, and so is each part of a camelCase or
 * PascalCase run: `listMemoryFiles` gives listmemoryfiles, list, memory and files, and
 * `GitHub` gives github, git and hub, so "github" and "git" both find it.
 * `APIs` also gives api. Chinese, Japanese and Korean also give every pair of
 * characters, so a word inside a sentence can be found ("検索" in
 * "メモリ検索の仕組み").
 */
export function searchWords(text: string): string[] {
  const words: string[] = [];
  const normal = plainLetters(text);
  const anyNoSpaces = NO_SPACES.test(normal);
  for (const [run] of normal.matchAll(WORD_RUN)) {
    const lower = run.toLowerCase();
    if (keep(lower)) words.push(lower);
    if (run !== lower) {
      const parts = run
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
        // Not before a plural's last letter: APIs isn't AP and Is
        .replace(/(\p{Lu})(\p{Lu}(?!s(?!\p{Ll}))\p{Ll})/gu, '$1 $2')
        .split(' ');
      for (const part of parts) {
        const word = part.toLowerCase();
        if (parts.length > 1 && keep(word)) words.push(word);
        if (ACRONYM_PLURAL.test(part)) words.push(word.slice(0, -1));
      }
    }
    if (anyNoSpaces && NO_SPACES.test(run)) {
      for (const [cjk] of run.matchAll(NO_SPACES_RUN)) {
        const chars = [...cjk];
        if (chars.length === 2 && cjk === lower) continue; // the run itself, already in
        for (let i = 0; i + 1 < chars.length; i++) words.push(chars[i] + chars[i + 1]);
      }
    }
  }
  return words;
}

/** The words to search for, and the ones as typed that are past the limits. */
function queryWords(query: string): { words: string[]; ignored: string[] } {
  const words = new Set<string>();
  const ignored: string[] = [];
  let typed = 0;
  for (const [run] of query.normalize('NFC').matchAll(WORD_RUN)) {
    const split = searchWords(run).filter(w => !words.has(w));
    if (split.length === 0) continue;
    const room = typed < MAX_QUERY_WORDS ? MAX_SPLIT_WORDS - words.size : 0;
    for (const w of split.slice(0, room)) words.add(w);
    if (split.length > room) ignored.push(oneLine(run, 40));
    typed++;
  }
  return { words: [...words], ignored };
}

/** A word without its plural s ("worktrees" also finds "worktree"), or null.
 *  A wrong guess ("statu") is a word no file has. */
function singular(word: string): string | null {
  return word.length >= 4 && /[^s]s$/.test(word) ? word.slice(0, -1) : null;
}

/** Whether a file's word is one a query word stands for: the word itself, its
 *  singular or a longer word that starts with it. A single Chinese or
 *  Japanese character stands for every word it is in. */
function standsFor(word: string, found: string): boolean {
  return found === word || (found.length === word.length - 1 && found === singular(word))
    || (word.length >= PREFIX_MIN_LENGTH && found.startsWith(word))
    || (word.length === 1 && found.includes(word));
}

/** What English adds to a word, or swaps its last letter for. */
const ENGLISH_ENDING = /^(?:e|s|es|ed|er|ing|y|ies|ied)?$/;

/**
 * Whether two words look like forms of one ("queries" and "query",
 * "настройка" and "настройки"): they start alike and differ in a short
 * ending. A guess that needs no list of any language's rules, so it is only
 * made for a word that no file has as it is.
 */
function sameStem(a: string, b: string): boolean {
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  if (same < 4) return false;
  const endings = [a.slice(same), b.slice(same)];
  if (same >= 6) return endings.every(e => e.length <= 3);
  // Shorter starts are shared by too many words ("commit", "common") to go
  // by length, but in scripts whose words change their endings all the time
  return /[^a-z]/.test(a) ? endings.every(e => e.length <= 2) : endings.every(e => ENGLISH_ENDING.test(e));
}

// ─── Archived notes ───

/** An archived note's file name is `<archive time in ms>-<old path, / as __>`,
 *  with `-2`, `-3`… added when two were archived in the same millisecond
 *  (archivePrunedNote in memory-compact.ts). A `__` that was in the note's own
 *  name reads as a / too: nothing in the name tells them apart. */
export function parseArchiveName(name: string): { originalPath: string; archivedAt: string } {
  const match = /^(\d{10,})-(.+?\.md)(?:-\d+)?$/.exec(name) ?? /^(\d{10,})-(.+)$/.exec(name);
  if (!match) return { originalPath: name, archivedAt: '' };
  const ms = Number(match[1]);
  const date = new Date(ms);
  return {
    originalPath: match[2].replace(/__/g, '/'),
    archivedAt: Number.isFinite(ms) && !Number.isNaN(date.getTime()) ? date.toISOString() : '',
  };
}

/** The path of the archived copy of a note, the newest when there are more,
 *  or null: for an agent that asks for a note by the name it had. */
export function archivedCopy(repoPath: string, relativePath: string): { path: string; archivedAt: string } | null {
  const key = memory.memoryPathKey(relativePath);
  let names: string[];
  try {
    names = fs.readdirSync(path.join(memory.getMemoryDir(repoPath), memory.ARCHIVE_DIR));
  } catch {
    return null; // no archive yet
  }
  const copies = names
    .map(name => ({ name, ...parseArchiveName(name) }))
    // A __ in a name reads as a / there (parseArchiveName)
    .filter(c => c.originalPath.toLowerCase() === key.replace(/__/g, '/'))
    .sort((a, b) => a.archivedAt.localeCompare(b.archivedAt));
  const newest = copies.at(-1);
  return newest ? { path: `${memory.ARCHIVE_DIR}/${newest.name}`, archivedAt: newest.archivedAt } : null;
}

// ─── The index ───

interface IndexedFile {
  /** The path memory_read takes. */
  relativePath: string;
  archived: { originalPath: string; archivedAt: string } | null;
  mtimeMs: number;
  size: number;
  title: string;
  description: string;
  updatedAt: string;
  /** Its words' ids, sorted, and each one's weighted count, in step. */
  ids: Uint32Array;
  counts: Float32Array;
  /** Weighted word count, for BM25's length normalisation. */
  length: number;
}

interface ProjectIndex {
  files: Map<string, IndexedFile>;
  /** Every word seen, by id, with how many indexed files have it. */
  wordIds: Map<string, number>;
  words: string[];
  fileCounts: number[];
  /** The running or last refresh; the next one waits for it. */
  refreshing: Promise<RefreshStats>;
}

interface RefreshStats {
  files: number;
  read: number;
}

/** Indexes by memory folder, the one searched longest ago first. */
const indexes = new Map<string, ProjectIndex>();

/** Test hook: forget every project's index. */
export function _resetSearchIndexes(): void {
  indexes.clear();
}

/** Test hook: how many projects are indexed, and one project's word table. */
export function _searchIndexStats(repoPath: string): { projects: number; words: number; liveWords: number; files: number } | null {
  const index = indexes.get(memory.getMemoryDir(repoPath));
  if (!index) return null;
  return {
    projects: indexes.size,
    words: index.words.length,
    liveWords: index.fileCounts.filter(n => n > 0).length,
    files: index.files.size,
  };
}

/**
 * A copy of a string that shares no memory with the text it came from. V8
 * keeps a substring of 13 or more characters as a pointer into its parent,
 * so a title or word taken from a file would keep the whole file's text
 * alive for as long as the index holds it.
 */
function own(text: string): string {
  return text.length < 13 ? text : text.split('').join('');
}

function wordId(index: ProjectIndex, word: string): number {
  let id = index.wordIds.get(word);
  if (id === undefined) {
    id = index.words.length;
    const copy = own(word);
    index.wordIds.set(copy, id);
    index.words.push(copy);
    index.fileCounts.push(0);
  }
  return id;
}

/** Drop words that are in no file any more, renumbering the rest. */
function rebuildWords(index: ProjectIndex): void {
  const newIds = new Int32Array(index.words.length).fill(-1);
  const words: string[] = [];
  const fileCounts: number[] = [];
  const wordIds = new Map<string, number>();
  index.words.forEach((word, id) => {
    if (index.fileCounts[id] === 0) return;
    newIds[id] = words.length;
    wordIds.set(word, words.length);
    words.push(word);
    fileCounts.push(index.fileCounts[id]);
  });
  for (const file of index.files.values()) {
    const entries = Array.from(file.ids, (id, i) => [newIds[id], file.counts[i]] as const).sort((a, b) => a[0] - b[0]);
    entries.forEach(([id, n], i) => {
      file.ids[i] = id;
      file.counts[i] = n;
    });
  }
  index.words = words;
  index.wordIds = wordIds;
  index.fileCounts = fileCounts;
}

/** Folders every project has. Their names say where a file is, not what it's
 *  about: indexed, "session" would match every note in sessions/. */
const STANDARD_FOLDER = /^(?:repo|conventions|architecture|sessions)\//;

/** What a file's frontmatter holds besides its keys and dates. */
function frontmatterText(content: string): string {
  const block = FRONTMATTER.exec(content)?.[3] ?? '';
  return block.replace(/^(?:updatedAt|createdAt):.*$/gm, '').replace(/^[\w-]+:/gm, '');
}

function indexFile(
  index: ProjectIndex,
  relativePath: string,
  archived: IndexedFile['archived'],
  content: string,
  stat: { mtimeMs: number; size: number },
): IndexedFile {
  const fm = memory.parseFrontmatter(content);
  const shownPath = (archived?.originalPath ?? relativePath).replace(/\\/g, '/').replace(/\.md$/, '');
  const title = own(fm.title || path.posix.basename(shownPath));
  const description = own(fm.description);
  const updatedAt = own(fm.updatedAt);

  const counts = new Map<string, number>();
  let length = 0;
  const add = (text: string, weight: number, except?: Set<string>) => {
    for (const w of searchWords(text)) {
      if (except?.has(w)) continue;
      counts.set(w, (counts.get(w) ?? 0) + weight);
      length += weight;
    }
  };
  add(title, FIELD_WEIGHT.title);
  add(description, FIELD_WEIGHT.description);
  // Other keys, and any of the title or description its parser couldn't read,
  // so no text in the file is out of reach
  add(frontmatterText(content).slice(0, MAX_SCAN_CHARS), FIELD_WEIGHT.body, new Set(counts.keys()));
  add(shownPath.replace(STANDARD_FOLDER, ''), FIELD_WEIGHT.path);
  add(memory.stripFrontmatter(content).slice(0, MAX_SCAN_CHARS), FIELD_WEIGHT.body);

  const entries = [...counts].map(([w, n]) => [wordId(index, w), n] as const).sort((a, b) => a[0] - b[0]);
  const ids = new Uint32Array(entries.length);
  const weights = new Float32Array(entries.length);
  entries.forEach(([id, n], i) => {
    ids[i] = id;
    weights[i] = n;
    index.fileCounts[id]++;
  });

  return { relativePath, archived, mtimeMs: stat.mtimeMs, size: stat.size, title, description, updatedAt, ids, counts: weights, length };
}

function dropFile(index: ProjectIndex, relativePath: string): void {
  const file = index.files.get(relativePath);
  if (!file) return;
  for (const id of file.ids) index.fileCounts[id]--;
  index.files.delete(relativePath);
}

/** The weighted count of a word in a file, or 0. */
function countIn(file: IndexedFile, id: number): number {
  let lo = 0;
  let hi = file.ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = file.ids[mid];
    if (at === id) return file.counts[mid];
    if (at < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return 0;
}

interface FoundFile {
  relativePath: string;
  fullPath: string;
  archived: boolean;
}

/** Memory files as listMemoryFiles finds them (`.md`, no `_` names), plus
 *  every file in the archive, read without blocking. */
async function findFiles(memoryDir: string): Promise<FoundFile[]> {
  const found: FoundFile[] = [];

  async function walk(dir: string, prefix: string): Promise<void> {
    let items: fs.Dirent[];
    try {
      items = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('_')) continue;
      const relativePath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(path.join(dir, item.name), relativePath);
      else if (item.isFile() && item.name.endsWith('.md')) found.push({ relativePath, fullPath: path.join(dir, item.name), archived: false });
    }
  }

  await walk(memoryDir, '');
  try {
    const archiveDir = path.join(memoryDir, memory.ARCHIVE_DIR);
    for (const item of await fs.promises.readdir(archiveDir, { withFileTypes: true })) {
      if (item.isFile()) {
        found.push({ relativePath: `${memory.ARCHIVE_DIR}/${item.name}`, fullPath: path.join(archiveDir, item.name), archived: true });
      }
    }
  } catch {
    // No archive yet
  }
  return found;
}

async function inBatches<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += IO_BATCH) {
    await Promise.all(items.slice(i, i + IO_BATCH).map(run));
  }
}

/** Bring a project's index up to date with its files on disk: read new and
 *  changed files, drop gone ones. */
async function refresh(index: ProjectIndex, memoryDir: string): Promise<RefreshStats> {
  const found = await findFiles(memoryDir);
  const seen = new Set(found.map(f => f.relativePath));
  for (const relativePath of [...index.files.keys()]) {
    if (!seen.has(relativePath)) dropFile(index, relativePath);
  }

  let read = 0;
  await inBatches(found, async (f) => {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(f.fullPath);
    } catch {
      dropFile(index, f.relativePath);
      return;
    }
    const known = index.files.get(f.relativePath);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return;
    let content: string;
    try {
      content = await fs.promises.readFile(f.fullPath, 'utf-8');
    } catch {
      dropFile(index, f.relativePath);
      return;
    }
    read++;
    dropFile(index, f.relativePath);
    const archived = f.archived ? parseArchiveName(path.basename(f.fullPath)) : null;
    index.files.set(f.relativePath, indexFile(index, f.relativePath, archived, content, stat));
  });

  const dead = index.fileCounts.reduce((n, count) => (count === 0 ? n + 1 : n), 0);
  if (dead > DEAD_WORDS_REBUILD && dead > index.words.length - dead) rebuildWords(index);
  return { files: index.files.size, read };
}

/** A project's index, brought up to date. Refreshes run one at a time per
 *  project, each after the last, so two searches never index a file twice. */
async function upToDate(repoPath: string): Promise<{ index: ProjectIndex; stats: RefreshStats }> {
  const memoryDir = memory.getMemoryDir(repoPath);
  let index = indexes.get(memoryDir);
  if (index) {
    indexes.delete(memoryDir); // to the end: searched most recently
  } else {
    index = { files: new Map(), wordIds: new Map(), words: [], fileCounts: [], refreshing: Promise.resolve({ files: 0, read: 0 }) };
  }
  indexes.set(memoryDir, index);
  for (const oldest of indexes.keys()) {
    if (indexes.size <= MAX_INDEXES) break;
    indexes.delete(oldest); // a search still using it finishes with it
  }
  const current = index;
  const next = current.refreshing.catch(() => undefined).then(() => refresh(current, memoryDir));
  current.refreshing = next;
  return { index: current, stats: await next };
}

// ─── Search ───

export type ArchivedScope = 'include' | 'exclude' | 'only';

export interface MemorySearchOptions {
  archived?: ArchivedScope;
  limit?: number;
}

export interface MemorySearchHit {
  /** The path memory_read takes. */
  relativePath: string;
  title: string;
  description: string;
  updatedAt: string;
  /** Set for an archived thread note: where it was, and when it was archived. */
  archived: { originalPath: string; archivedAt: string } | null;
  /** The line that matches best, as plain text, or '' when only the title,
   *  description or path matched. */
  snippet: string;
  score: number;
}

export interface MemorySearchResult {
  /** The query's words that were searched for. */
  words: string[];
  /** Words of the query, as typed, that weren't (or not wholly) searched for
   *  because it was too long. Left out when there are none. */
  ignored?: string[];
  hits: MemorySearchHit[];
  /** How many files matched, of which `hits` are the best. */
  total: number;
}

/** The words a query word matches: itself, and the others it stands for, the
 *  ones in the most files first. When there are none, words that look like
 *  another form of it. `fileCounts` is how many of the files searched have
 *  each word. */
function variantsOf(index: ProjectIndex, word: string, fileCounts: ArrayLike<number>): Array<{ id: number; factor: number }> {
  const others = (matches: (found: string) => boolean, factor: number) => {
    const ids: number[] = [];
    index.words.forEach((found, id) => {
      if (found !== word && fileCounts[id] > 0 && matches(found)) ids.push(id);
    });
    ids.sort((a, b) => fileCounts[b] - fileCounts[a]);
    return ids.slice(0, MAX_PREFIX_MATCHES).map(id => ({ id, factor }));
  };
  const variants = others(found => standsFor(word, found), PREFIX_FACTOR);
  const exact = index.wordIds.get(word);
  if (exact !== undefined && fileCounts[exact] > 0) variants.unshift({ id: exact, factor: 1 });
  return variants.length > 0 ? variants : others(found => sameStem(word, found), STEM_FACTOR);
}

function inScope(file: IndexedFile, scope: ArchivedScope): boolean {
  if (scope === 'only') return file.archived !== null;
  if (scope === 'exclude') return file.archived === null;
  return true;
}

/** When a file was last changed, for breaking ties: its frontmatter date, else its mtime. */
function lastChanged(file: IndexedFile): number {
  const parsed = Date.parse(file.updatedAt);
  return Number.isNaN(parsed) ? file.mtimeMs : parsed;
}

/**
 * The ranked files: BM25 per query word, summed, archived notes scaled down.
 * A query word and its longer matches count as one word, as a stemmer would
 * make them: their counts add up (longer ones at PREFIX_FACTOR), and how rare
 * the word is is measured over the files that have any of them. Scored apart,
 * a rare longer word ("compaction" in one file) would outrank the word that
 * was asked for ("compact" in many). `stems` are the words found in place of
 * ones no file has.
 */
function rank(index: ProjectIndex, words: string[], scope: ArchivedScope): { ranked: Array<{ file: IndexedFile; score: number }>; stems: string[] } {
  const files = [...index.files.values()].filter(f => inScope(f, scope));
  const stems: string[] = [];
  if (files.length === 0) return { ranked: [], stems };
  const avgLength = files.reduce((sum, f) => sum + f.length, 0) / files.length || 1;
  const total = new Map<IndexedFile, number>();
  let fileCounts: ArrayLike<number> = index.fileCounts;
  if (files.length < index.files.size) {
    const inFiles = new Uint32Array(index.words.length);
    for (const file of files) for (const id of file.ids) inFiles[id]++;
    fileCounts = inFiles;
  }

  for (const word of words) {
    const counts = new Map<IndexedFile, number>();
    for (const { id, factor } of variantsOf(index, word, fileCounts)) {
      if (factor === STEM_FACTOR) stems.push(index.words[id]);
      for (const file of files) {
        const count = countIn(file, id);
        if (count > 0) counts.set(file, (counts.get(file) ?? 0) + factor * count);
      }
    }
    if (counts.size === 0) continue;
    const idf = Math.log((files.length - counts.size + 0.5) / (counts.size + 0.5) + 1);
    for (const [file, count] of counts) {
      const norm = K1 * (1 - B + B * file.length / avgLength);
      total.set(file, (total.get(file) ?? 0) + idf * (count * (K1 + 1)) / (count + norm));
    }
  }

  const ranked = [...total]
    .map(([file, score]) => ({ file, score: file.archived ? score * ARCHIVED_FACTOR : score }))
    .sort((a, b) => b.score - a.score
      || lastChanged(b.file) - lastChanged(a.file)
      || a.file.relativePath.localeCompare(b.file.relativePath));
  return { ranked, stems };
}

/** How many of the query's words a text has: each once, however many words match it. */
function countMatches(text: string, query: string[]): number {
  const words = [...new Set(searchWords(text))];
  return query.filter(q => words.some(w => standsFor(q, w))).length;
}

/** Where the first matching word starts. Found word by word, as the match
 *  was: a raw text search would find "auth" inside "OAuth" when only
 *  "authentication" further on matched. */
function firstMatch(text: string, query: string[]): number {
  for (const run of text.matchAll(WORD_RUN)) {
    if (countMatches(run[0], query) > 0) return run.index;
  }
  return 0;
}

/**
 * The body line with the most of the query's words, as plain text, cut to
 * about SNIPPET_CHARS around its first match. '' when no line matches (the
 * file matched on its title, description, path or other frontmatter).
 */
export function bestSnippet(content: string, words: string[]): string {
  let best = '';
  let bestMatches = 0;
  let inFence = false;
  for (const raw of memory.stripFrontmatter(content).slice(0, MAX_SCAN_CHARS).split('\n')) {
    if (/^[ \t]*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    // Most lines stop here, before the slower markdown pass
    if (countMatches(raw, words) <= bestMatches) continue;
    let near = raw;
    if (raw.length > MAX_LINE_CHARS) {
      const from = Math.max(0, firstMatch(raw, words) - SNIPPET_CHARS);
      near = raw.slice(from, from + MAX_LINE_CHARS);
    }
    const line = (inFence ? near : stripMarkdown(near)).normalize('NFC').replace(/\s+/g, ' ').trim();
    const matches = countMatches(line, words);
    if (matches > bestMatches) {
      best = line;
      bestMatches = matches;
    }
  }
  if (best.length <= SNIPPET_CHARS) return best;

  // Start a little before the first matching word, at a word boundary
  const first = firstMatch(best, words);
  let start = Math.max(0, first - Math.floor(SNIPPET_CHARS / 4));
  if (start > 0) {
    const space = best.indexOf(' ', start);
    start = space !== -1 && space < first ? space + 1 : start;
  }
  const cut = oneLine(best.slice(start), SNIPPET_CHARS);
  return start > 0 ? `…${cut}` : cut;
}

/**
 * Search a project's memory files and archived thread notes for the query's
 * words. Hits come best first, at most `limit` (DEFAULT_SEARCH_LIMIT, up to
 * MAX_SEARCH_LIMIT), each with a snippet of its best matching line.
 */
export async function searchMemory(repoPath: string, query: string, options: MemorySearchOptions = {}): Promise<MemorySearchResult> {
  const started = performance.now();
  const { words, ignored } = queryWords(query);
  if (words.length === 0) return { words, hits: [], total: 0 };
  const scope = options.archived ?? 'include';
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(options.limit ?? DEFAULT_SEARCH_LIMIT)));

  const { index, stats } = await upToDate(repoPath);
  const { ranked: matched, stems } = rank(index, words, scope);
  const ranked = matched.slice(0, limit);
  const memoryDir = memory.getMemoryDir(repoPath);
  const hits = await Promise.all(ranked.map(async ({ file, score }): Promise<MemorySearchHit> => {
    let snippet = '';
    try {
      snippet = bestSnippet(await fs.promises.readFile(path.join(memoryDir, file.relativePath), 'utf-8'), [...words, ...stems]);
    } catch {
      // Gone since it was indexed: still a hit, without a snippet
    }
    return {
      relativePath: file.relativePath,
      title: file.title,
      description: file.description,
      updatedAt: file.updatedAt,
      archived: file.archived,
      snippet,
      score,
    };
  }));

  perfLine('steps', `memory search ${path.basename(repoPath)}: ${Math.round(performance.now() - started)} ms, `
    + `${stats.files} files (${stats.read} read), ${words.length} words, ${matched.length} hits`);
  return { words, ...(ignored.length > 0 ? { ignored } : {}), hits, total: matched.length };
}

/** A project's archived thread notes, most recently archived first: the
 *  Memory panel's Archived folder. */
export async function listArchivedNotes(repoPath: string): Promise<ArchivedMemoryNote[]> {
  const { index } = await upToDate(repoPath);
  const notes: ArchivedMemoryNote[] = [];
  for (const file of index.files.values()) {
    if (!file.archived) continue;
    notes.push({
      relativePath: file.relativePath,
      originalPath: file.archived.originalPath,
      title: file.title,
      description: file.description,
      updatedAt: file.updatedAt,
      archivedAt: file.archived.archivedAt,
    });
  }
  return notes.sort((a, b) => (Date.parse(b.archivedAt) || 0) - (Date.parse(a.archivedAt) || 0)
    || a.relativePath.localeCompare(b.relativePath));
}
