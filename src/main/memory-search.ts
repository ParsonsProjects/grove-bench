import fs from 'node:fs';
import path from 'node:path';
import * as memory from './memory.js';
import { perfLine } from './perf-log.js';
import { oneLine, stripMarkdown } from '../shared/plain-text.js';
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
/** Longer words a query word may stand for, the commonest first. */
const MAX_PREFIX_MATCHES = 50;

/** Archived notes may be out of date: a current file wins a close call. */
const ARCHIVED_FACTOR = 0.7;

export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 20;
/** Query words past this many are ignored. */
const MAX_QUERY_WORDS = 12;
/** Longest snippet, in characters. */
const SNIPPET_CHARS = 200;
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

/** Scripts written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const NO_SPACES_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu;

const keep = (w: string) => w.length >= 2 && !COMMON_WORDS.has(w);

/**
 * The words search compares, repeats kept for counting, without one-letter
 * and common words. Text is split into runs of letters, marks and digits in
 * any script, after Unicode normalisation (NFC), so an accent stored as its
 * own character stays in its word. Each run is a word, lower case, and so is
 * each part of a camelCase or PascalCase run: `listMemoryFiles` gives
 * listmemoryfiles, list, memory and files, and `GitHub` gives github, git and
 * hub, so "github" and "git" both find it. Chinese and Japanese, which don't
 * put spaces between words, also give every pair of characters, so a word
 * inside a sentence can be found ("検索" in "メモリ検索の仕組み").
 */
export function searchWords(text: string): string[] {
  const words: string[] = [];
  const normal = text.normalize('NFC');
  const anyNoSpaces = NO_SPACES.test(normal);
  for (const [run] of normal.matchAll(WORD_RUN)) {
    const lower = run.toLowerCase();
    if (keep(lower)) words.push(lower);
    if (run !== lower) {
      const parts = run
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
        .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
        .toLowerCase()
        .split(' ');
      if (parts.length > 1) {
        for (const part of parts) if (keep(part)) words.push(part);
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

// ─── Archived notes ───

/** An archived note's file name is `<archive time in ms>-<old path, / as __>`,
 *  with `-2`, `-3`… added when two were archived in the same millisecond
 *  (archivePrunedNote in memory-compact.ts). */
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

function indexFile(
  index: ProjectIndex,
  relativePath: string,
  archived: IndexedFile['archived'],
  content: string,
  stat: { mtimeMs: number; size: number },
): IndexedFile {
  const fm = memory.parseFrontmatter(content);
  const shownPath = archived?.originalPath ?? relativePath;
  const title = own(fm.title || path.posix.basename(shownPath.replace(/\\/g, '/')).replace(/\.md$/, ''));
  const description = own(fm.description);
  const updatedAt = own(fm.updatedAt);

  const counts = new Map<string, number>();
  let length = 0;
  const add = (text: string, weight: number) => {
    for (const w of searchWords(text)) {
      counts.set(w, (counts.get(w) ?? 0) + weight);
      length += weight;
    }
  };
  add(title, FIELD_WEIGHT.title);
  add(description, FIELD_WEIGHT.description);
  add(shownPath, FIELD_WEIGHT.path);
  add(memory.stripFrontmatter(content), FIELD_WEIGHT.body);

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
  hits: MemorySearchHit[];
  /** How many files matched, of which `hits` are the best. */
  total: number;
}

/** The words a query word matches: itself, and longer words that start with
 *  it, the ones in the most files first. */
function variantsOf(index: ProjectIndex, word: string): Array<{ id: number; factor: number }> {
  const variants: Array<{ id: number; factor: number }> = [];
  const exact = index.wordIds.get(word);
  if (exact !== undefined && index.fileCounts[exact] > 0) variants.push({ id: exact, factor: 1 });
  if (word.length < PREFIX_MIN_LENGTH) return variants;
  const longer: number[] = [];
  index.words.forEach((w, id) => {
    if (w.length > word.length && index.fileCounts[id] > 0 && w.startsWith(word)) longer.push(id);
  });
  longer.sort((a, b) => index.fileCounts[b] - index.fileCounts[a]);
  for (const id of longer.slice(0, MAX_PREFIX_MATCHES)) variants.push({ id, factor: PREFIX_FACTOR });
  return variants;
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
 * was asked for ("compact" in many).
 */
function rank(index: ProjectIndex, words: string[], scope: ArchivedScope): Array<{ file: IndexedFile; score: number }> {
  const files = [...index.files.values()].filter(f => inScope(f, scope));
  if (files.length === 0) return [];
  const avgLength = files.reduce((sum, f) => sum + f.length, 0) / files.length || 1;
  const total = new Map<IndexedFile, number>();

  for (const word of words) {
    const counts = new Map<IndexedFile, number>();
    for (const { id, factor } of variantsOf(index, word)) {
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

  return [...total]
    .map(([file, score]) => ({ file, score: file.archived ? score * ARCHIVED_FACTOR : score }))
    .sort((a, b) => b.score - a.score
      || lastChanged(b.file) - lastChanged(a.file)
      || a.file.relativePath.localeCompare(b.file.relativePath));
}

/** Whether a word in the text is one of the query's, or starts with one long enough. */
function matchesQuery(word: string, query: Set<string>): boolean {
  if (query.has(word)) return true;
  for (const q of query) {
    if (q.length >= PREFIX_MIN_LENGTH && word.startsWith(q)) return true;
  }
  return false;
}

/**
 * The body line with the most of the query's words, as plain text, cut to
 * about SNIPPET_CHARS around its first match. '' when no line matches (the
 * file matched on its title, description or path).
 */
export function bestSnippet(content: string, words: string[]): string {
  const query = new Set(words);
  let best = '';
  let bestMatches = 0;
  let inFence = false;
  for (const raw of memory.stripFrontmatter(content).split('\n')) {
    if (/^[ \t]*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    const line = (inFence ? raw : stripMarkdown(raw)).normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const matched = new Set(searchWords(line).filter(w => matchesQuery(w, query)));
    if (matched.size > bestMatches) {
      best = line;
      bestMatches = matched.size;
    }
  }
  if (!best) return '';
  if (best.length <= SNIPPET_CHARS) return best;

  // Start a little before the first matching word, at a word boundary. Found
  // word by word, as the match was: a raw text search would find "auth"
  // inside "OAuth" when only "authentication" further on matched.
  let first = 0;
  for (const run of best.matchAll(WORD_RUN)) {
    if (searchWords(run[0]).some(w => matchesQuery(w, query))) {
      first = run.index;
      break;
    }
  }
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
  const words = [...new Set(searchWords(query))].slice(0, MAX_QUERY_WORDS);
  if (words.length === 0) return { words, hits: [], total: 0 };
  const scope = options.archived ?? 'include';
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(options.limit ?? DEFAULT_SEARCH_LIMIT)));

  const { index, stats } = await upToDate(repoPath);
  const matched = rank(index, words, scope);
  const ranked = matched.slice(0, limit);
  const memoryDir = memory.getMemoryDir(repoPath);
  const hits = await Promise.all(ranked.map(async ({ file, score }): Promise<MemorySearchHit> => {
    let snippet = '';
    try {
      snippet = bestSnippet(await fs.promises.readFile(path.join(memoryDir, file.relativePath), 'utf-8'), words);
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
  return { words, hits, total: matched.length };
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
