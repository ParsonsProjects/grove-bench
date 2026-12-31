import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { MemoryEntry } from '../shared/types.js';
import { FRONTMATTER, memoryPathProblem } from '../shared/memory-file.js';
import { withLockRetrySync, writeFileAtomicSync } from './json-file.js';
import { logger } from './logger.js';

// ─── Types ───

interface RepoIndex {
  repoPath: string;
  createdAt: string;
  /** Being moved to this project (moveMemory): once its folder has that
   *  project's name, it is that one's. */
  movingTo?: string;
}

// ─── Constants ───

const MEMORY_ROOT = () => path.join(app.getPath('userData'), 'memory');

const DEFAULT_FOLDERS = ['repo', 'conventions', 'architecture', 'sessions'];

/** Most that the notes themselves add to the system prompt (~4K tokens): the
 *  text of the conventions loaded in full plus the index lines. Headings and
 *  the memory instructions (about 3 KB) come on top. */
export const MAX_SYSTEM_PROMPT_BYTES = 16 * 1024;

/** conventions/ files load in full up to this many bytes; the rest are only
 *  listed in the index, like every other folder. */
export const FULL_CONVENTIONS_BYTES = 6 * 1024;

/** Thread notes (sessions/) older than this are archived, except the own
 *  notes of a thread that still exists (memory-compact.ts). */
export const SESSION_NOTE_MAX_AGE_DAYS = 30;

/** Thread notes kept at most besides those, and listed in the index at most,
 *  newest first. */
export const MAX_SESSION_NOTES = 20;

/** Longest description an index line shows. */
const MAX_INDEX_DESCRIPTION_CHARS = 120;

/** Index order for the folders that last: what the project is, how to work
 *  in it, then how it fits together. Other folders follow, thread notes last. */
const INDEX_FOLDER_ORDER = ['repo', 'conventions', 'architecture'];

// ─── Path helpers ───

export function sanitizeRepoPath(repoPath: string): string {
  return repoPath
    .toLowerCase()
    .replace(/[:\\/]/g, '-')
    .replace(/^-+/, '')
    .replace(/-+/g, '-');
}

/** A project's path however it's spelled: letter case and slashes. */
const repoKey = (repoPath: string) => repoPath.toLowerCase().replace(/[\\/]+/g, '/').replace(/\/$/, '');

export const samePath = (a: string, b: string): boolean => repoKey(a) === repoKey(b);

/** Each project's memory folder, once its _index.json has settled which. */
const memoryDirs = new Map<string, string>();

/**
 * A project's memory folder, named for its path. Two paths can give the same
 * name (C:\dev\my-app and C:\dev\my\app), so the project that isn't the one
 * in the folder's _index.json gets a folder with a hash of its path added.
 */
export function getMemoryDir(repoPath: string): string {
  const name = typeof repoPath === 'string' ? sanitizeRepoPath(repoPath) : '';
  // These would be the folder that holds every project's memory, or one above
  if (!name || name === '.' || name === '..') throw new Error('Memory needs a project folder');

  const dir = path.join(MEMORY_ROOT(), name);
  const key = repoKey(repoPath);
  const cacheKey = `${dir}\0${key}`;
  const known = memoryDirs.get(cacheKey);
  if (known) return known;

  const own = `${dir}-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
  let result = dir;
  if (fs.existsSync(own)) {
    result = own;
  } else {
    const index = readIndex(dir);
    // Not remembered: another project may still take the folder.
    if (index === null) return dir;
    if (repoKey(index.repoPath) !== key && repoKey(index.movingTo ?? '') !== key) {
      logger.warn(`[memory] ${dir} holds the memory of ${index.repoPath}, so ${repoPath} uses ${own}`);
      result = own;
    }
  }
  memoryDirs.set(cacheKey, result);
  return result;
}

/** What a memory folder says of the project it was made for, or null when it
 *  doesn't say. */
function readIndex(dir: string): RepoIndex | null {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(dir, '_index.json'), 'utf-8')) as Partial<RepoIndex> | null;
    if (typeof index?.repoPath !== 'string' || !index.repoPath) return null;
    return { ...index, repoPath: index.repoPath, createdAt: String(index.createdAt), movingTo: typeof index.movingTo === 'string' ? index.movingTo : undefined };
  } catch {
    return null;
  }
}

const writeIndex = (dir: string, index: RepoIndex) => writeFileAtomicSync(path.join(dir, '_index.json'), JSON.stringify(index, null, 2));

/** Hidden folder where expired and pruned thread notes are archived instead
 *  of destroyed (memory-compact.ts). They are the only copy: compaction
 *  backups don't hold them. */
export const ARCHIVE_DIR = '_pruned-sessions';

/** A memory path's folder and file names, however it's spelled. */
function pathSegments(relativePath: string): string[] {
  return relativePath.split(/[\\/]+/).filter(s => s !== '' && s !== '.');
}

/** Whether a path names an archived thread note: a file directly in ARCHIVE_DIR. */
export function isArchivedNotePath(relativePath: string): boolean {
  const segments = pathSegments(relativePath);
  return segments.length === 2 && segments[0] === ARCHIVE_DIR;
}

/**
 * Names starting with `_` are Grove's own (_index.json, the archive, compaction
 * backups and state), which listMemoryFiles hides. Reading may reach archived
 * thread notes, which memory search finds; nothing may write or delete any of
 * them through the memory functions. The panel deletes archived notes with
 * deleteArchivedNote.
 */
function checkGroveOwnPath(relativePath: string, access: 'read' | 'change'): void {
  if (!pathSegments(relativePath).some(s => s.startsWith('_'))) return;
  if (access === 'read' && isArchivedNotePath(relativePath)) return;
  throw new Error(access === 'read'
    ? `Memory paths starting with _ are Grove's own files and can't be read, except archived thread notes in ${ARCHIVE_DIR}/: ${relativePath}`
    : `Memory paths starting with _ are Grove's own files and can't be written or deleted: ${relativePath}`);
}

function validateAndResolvePath(repoPath: string, relativePath: string, access: 'read' | 'change'): string {
  const normalized = path.normalize(relativePath);
  // A drive letter too, though not absolute on its own: on Windows
  // `C:_index.json` is `_index.json` in the memory folder when that is on C:,
  // and the check for Grove's own files below wouldn't know it.
  if (path.isAbsolute(normalized) || normalized.startsWith('..') || /^[a-z]:/i.test(normalized)) {
    throw new Error(`Invalid memory path: ${relativePath}`);
  }
  checkGroveOwnPath(normalized, access);
  // Post-join containment check to prevent any path traversal
  const memDir = getMemoryDir(repoPath);
  const resolved = path.resolve(memDir, normalized);
  if (!resolved.startsWith(memDir + path.sep) && resolved !== memDir) {
    throw new Error(`Invalid memory path: ${relativePath}`);
  }
  return resolved;
}

// ─── Frontmatter parsing ───

/** One frontmatter field: its value on one line, and the lines it takes up
 *  (`end` is the line after). Null when there is none. */
function readField(lines: string[], name: string): { value: string; start: number; end: number } | null {
  const start = lines.findIndex(l => l.startsWith(`${name}:`));
  if (start === -1) return null;
  // Indented lines carry the value on, with blank ones between them
  let end = start + 1;
  for (let i = end; i < lines.length && /^(\s|$)/.test(lines[i]); i++) {
    if (lines[i].trim()) end = i + 1;
  }
  const first = lines[start].slice(name.length + 1).trim();
  const more = lines.slice(start + 1, end).map(l => l.trim()).filter(Boolean);
  const value = /^[|>][-+\d]*$/.test(first) ? more.join(' ') : unquote([first, ...more].join(' ').trim());
  return { value: value.trim(), start, end };
}

/** A YAML value without its quotes. Agents often leave quotes inside a quoted
 *  value unescaped, so only the outer pair counts. Of the escapes only \" and
 *  \\ are read: a path like "src\new" is more likely than a line break. */
function unquote(text: string): string {
  const quoted = text.match(/^(["'])(.*)\1(?:\s+#.*)?$/);
  if (!quoted) return text;
  const [, quote, inner] = quoted;
  return quote === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner.replace(/''/g, "'");
}

export function parseFrontmatter(content: string): { title: string; description: string; updatedAt: string } {
  const lines = content.match(FRONTMATTER)?.[3].split(/\r?\n/) ?? [];
  const field = (name: string) => readField(lines, name)?.value ?? '';
  return { title: field('title'), description: field('description'), updatedAt: field('updatedAt') };
}

/**
 * The file with `description` set in its frontmatter, right after the title
 * (or in place of an empty one), leaving everything else as it was. A file
 * that already has a description is returned unchanged; a file without
 * frontmatter gets one.
 */
export function withDescription(content: string, description: string, fallbackTitle: string): string {
  const quote = (text: string) =>
    `"${oneLine(text, MAX_INDEX_DESCRIPTION_CHARS).replace(/"/g, "'").replace(/\\/g, '\\\\')}"`;
  const match = content.match(FRONTMATTER);
  if (!match) {
    return `---\ntitle: ${quote(fallbackTitle)}\ndescription: ${quote(description)}\n---\n\n${content.trimStart()}`;
  }
  const [frontmatter, open, newline, block, close] = match;
  const lines = block.split(/\r?\n/);
  const line = `description: ${quote(description)}`;
  const existing = readField(lines, 'description');
  if (existing?.value) return content;
  if (existing) lines.splice(existing.start, existing.end - existing.start, line);
  else lines.splice(readField(lines, 'title')?.end ?? 0, 0, line);
  return open + lines.join(newline) + close + content.slice(frontmatter.length);
}

/** The same memory path however it's spelled: ./ prefix, backslashes, or
 *  letter case (Windows paths ignore case). For comparing, not for writing. */
export function memoryPathKey(relativePath: string): string {
  return path.posix.normalize(relativePath.replace(/\\/g, '/')).toLowerCase();
}

/** Whether an entry is in conventions/ or a folder under it. */
export const isConventions = (e: MemoryEntry) => e.folder.split('/')[0] === 'conventions';

export function stripFrontmatter(content: string): string {
  return content.replace(FRONTMATTER, '').trim();
}

// ─── Core operations ───

const changeListeners = new Set<(repoPath: string) => void>();

/** Call `listener` with the project after each change to its memory files,
 *  whoever made it: an agent, the panel, auto-save, compaction. Returns a
 *  way to stop. */
export function onMemoryChanged(listener: (repoPath: string) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/** Tell the listeners. For a change made without the functions below. */
export function memoryChanged(repoPath: string): void {
  for (const listener of changeListeners) {
    try {
      listener(repoPath);
    } catch (err) {
      logger.warn('[memory] a change listener failed:', err);
    }
  }
}

export function ensureRepoMemory(repoPath: string): void {
  const dir = getMemoryDir(repoPath);
  if (fs.existsSync(dir)) return;

  fs.mkdirSync(dir, { recursive: true });
  for (const folder of DEFAULT_FOLDERS) {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
  }

  writeIndex(dir, { repoPath, createdAt: new Date().toISOString() });
}

// ─── A project whose folder moved (moved-project.ts) ───

/** Every project that has a memory folder, by the path in its index. */
export function memoryProjects(): string[] {
  const root = MEMORY_ROOT();
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((name) => readIndex(path.join(root, name))?.repoPath ?? []);
}

/** Whether a project's memory folder holds anything, archived notes and
 *  backups too. */
export function hasMemory(repoPath: string): boolean {
  const holdsFile = (dir: string): boolean => fs.readdirSync(dir, { withFileTypes: true })
    .some((item) => (item.isDirectory() ? holdsFile(path.join(dir, item.name)) : item.name !== '_index.json'));
  const dir = getMemoryDir(repoPath);
  return fs.existsSync(dir) && holdsFile(dir);
}

/**
 * Give `to` the memory folder of `from`. Only when `to` has none (hasMemory).
 * The folder's index names both until settleMemoryMove, so if Grove Bench
 * stops anywhere in between, it is `from`'s before the rename and `to`'s
 * after, and memoryMovingFrom says the move isn't finished.
 */
export function moveMemory(from: string, to: string): void {
  const source = getMemoryDir(from);
  const target = getMemoryDir(to);
  try {
    writeIndex(source, { createdAt: new Date().toISOString(), ...readIndex(source), repoPath: from, movingTo: to });
    // Without files (hasMemory): only the folders and index it starts with
    fs.rmSync(target, { recursive: true, force: true });
    withLockRetrySync(() => fs.renameSync(source, target));
  } catch (err) {
    logger.warn(`[memory] could not move ${source} to ${target}:`, err);
    throw new Error("Grove Bench couldn't move the memory folder. Close anything that has a file in it open and try again.", { cause: err });
  }
  memoryDirs.clear();
  memoryChanged(from);
  memoryChanged(to);
}

/** Where a project's memory came from, while that move isn't finished. */
export function memoryMovingFrom(repoPath: string): string | null {
  const index = readIndex(getMemoryDir(repoPath));
  return index?.movingTo && samePath(index.movingTo, repoPath) && !samePath(index.repoPath, repoPath) ? index.repoPath : null;
}

/** The move is done: the folder is the project's, as if made for it. */
export function settleMemoryMove(repoPath: string): void {
  if (memoryMovingFrom(repoPath) === null) return;
  const dir = getMemoryDir(repoPath);
  writeIndex(dir, { ...readIndex(dir)!, repoPath, movingTo: undefined });
}

/** Every memory file, or only those under `folder` (e.g. 'sessions'), which
 *  reads just that folder. One that can't be read is left out, and
 *  `onUnreadable` called. */
export function listMemoryFiles(repoPath: string, folder?: string, onUnreadable?: () => void): MemoryEntry[] {
  const dir = getMemoryDir(repoPath);
  const root = folder ? path.join(dir, folder) : dir;
  if (!fs.existsSync(root)) return [];

  const entries: MemoryEntry[] = [];

  function walk(currentDir: string, prefix: string) {
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      if (!isMissing(err)) onUnreadable?.();
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('_')) continue;
      const fullPath = path.join(currentDir, item.name);
      const relPath = prefix ? `${prefix}/${item.name}` : item.name;

      if (item.isDirectory()) {
        walk(fullPath, relPath);
      } else if (item.name.endsWith('.md')) {
        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          entries.push(memoryEntry(relPath, prefix, content, fs.statSync(fullPath).mtimeMs));
        } catch (err) {
          if (!isMissing(err)) onUnreadable?.();
        }
      }
    }
  }

  walk(root, folder ?? '');
  return entries;
}

/** Clocks and time zones differ a little; past this, a date is a mistake. */
const MAX_DATE_AHEAD_MS = 24 * 60 * 60 * 1000;

/** A file's index entry, from its frontmatter and modification time. A date
 *  still to come counts as none: the file would never expire, and would stay
 *  first in its folder. */
function memoryEntry(relativePath: string, folder: string, content: string, mtimeMs: number): MemoryEntry {
  const { title, description, updatedAt: date } = parseFrontmatter(content);
  const updatedAt = timestamp(date) > Date.now() + MAX_DATE_AHEAD_MS ? '' : date;
  const touched = Math.max(timestamp(updatedAt), mtimeMs);
  return {
    relativePath,
    title: title || path.basename(relativePath).replace(/\.md$/, ''),
    description,
    updatedAt,
    touchedAt: touched > 0 ? new Date(touched).toISOString() : '',
    folder: folder || '.',
  };
}

/** Every memory file with its content, as listMemoryFiles lists them, read
 *  once each without blocking the main process (memory compaction). */
export async function readMemoryFilesAsync(repoPath: string): Promise<Array<{ entry: MemoryEntry; content: string }>> {
  const files: Array<{ entry: MemoryEntry; content: string }> = [];

  async function walk(currentDir: string, prefix: string) {
    let items: fs.Dirent[];
    try {
      items = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('_')) continue;
      const fullPath = path.join(currentDir, item.name);
      const relPath = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (item.name.endsWith('.md')) {
        try {
          const content = await fs.promises.readFile(fullPath, 'utf-8');
          const { mtimeMs } = await fs.promises.stat(fullPath);
          files.push({ entry: memoryEntry(relPath, prefix, content, mtimeMs), content });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(getMemoryDir(repoPath), '');
  return files;
}

/** Whether a read or delete failed because there is no such file. Anything
 *  else (in use, no access) must reach the caller: taken for a missing file,
 *  a locked one could be written over. */
function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** A file's text, or null when there is no such file. Throws when it can't be read. */
export function readMemoryFile(repoPath: string, relativePath: string): string | null {
  const filePath = validateAndResolvePath(repoPath, relativePath, 'read');
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** Throws when a path isn't one the memory functions may write or delete. */
export function checkMemoryPath(repoPath: string, relativePath: string): void {
  validateAndResolvePath(repoPath, relativePath, 'change');
}

export function writeMemoryFile(repoPath: string, relativePath: string, content: string): void {
  if (!relativePath.endsWith('.md')) {
    throw new Error('Memory files must have a .md extension');
  }

  const filePath = validateAndResolvePath(repoPath, relativePath, 'change');
  // Only for writing: a file that already has such a name can still be read
  // and deleted.
  const problem = memoryPathProblem(relativePath);
  if (problem) throw new Error(`Can't write ${relativePath}: ${problem}`);
  ensureRepoMemory(repoPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileAtomicSync(filePath, content);
  memoryChanged(repoPath);
}

/** Write a file from the Memory panel, unless it isn't as the panel last saw
 *  it: `before` is the content it read, or null for a file that must be new.
 *  False, with nothing written, when it changed, was removed or is already
 *  there. */
export function writeMemoryFileIfUnchanged(repoPath: string, relativePath: string, content: string, before: string | null): boolean {
  if (before !== null) {
    if (readMemoryFile(repoPath, relativePath) !== before) return false;
  } else if (fs.existsSync(validateAndResolvePath(repoPath, relativePath, 'change'))) {
    return false;
  }
  writeMemoryFile(repoPath, relativePath, content);
  return true;
}

/** False when there is no such file. Throws when it couldn't be deleted. */
export function deleteMemoryFile(repoPath: string, relativePath: string): boolean {
  const filePath = validateAndResolvePath(repoPath, relativePath, 'change');
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
  memoryChanged(repoPath);
  return true;
}

/** Delete an archived thread note: the Memory panel's Archived folder. The
 *  agents' memory tools can't, since the archive holds the only copy. */
export function deleteArchivedNote(repoPath: string, relativePath: string): boolean {
  const normalized = path.normalize(relativePath);
  if (path.isAbsolute(normalized) || !isArchivedNotePath(normalized)) {
    throw new Error(`Not an archived thread note: ${relativePath}`);
  }
  const name = pathSegments(normalized)[1];
  try {
    fs.unlinkSync(path.join(getMemoryDir(repoPath), ARCHIVE_DIR, name));
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
  memoryChanged(repoPath);
  return true;
}

// ─── What reaches the agent ───

/**
 * What memory puts in the system prompt: conventions/ in full up to
 * FULL_CONVENTIONS_BYTES, then an index with one line per file, which the
 * agent reads on demand with memory_read. The prompt builder and the panel's
 * meter both use this, so the meter shows exactly what the agent gets.
 */
export interface MemoryPromptPlan {
  /** conventions/ files loaded in full, newest first. */
  full: Array<{ entry: MemoryEntry; body: string }>;
  /** Files listed in the index: conventions that aren't in `full` first,
   *  thread notes last. */
  indexed: Array<{ entry: MemoryEntry; line: string }>;
  /** conventions/ files whose text isn't in the prompt: past
   *  FULL_CONVENTIONS_BYTES, or not readable just then. */
  unloaded: string[];
  /** Files past the budget: the agent finds them only with memory_list. */
  unlisted: string[];
  /** How many thread notes were left out as older than the MAX_SESSION_NOTES
   *  newest, so many threads don't fill the prompt with their notes. */
  olderNotes: number;
  /** Bytes the full files and index lines take in the prompt. */
  bytes: number;
}

const isSessionNote = (e: MemoryEntry) => e.folder.startsWith('sessions');

function folderRank(e: MemoryEntry): number {
  if (isSessionNote(e)) return INDEX_FOLDER_ORDER.length + 1;
  const top = e.folder.split('/')[0];
  const i = INDEX_FOLDER_ORDER.indexOf(top);
  return i === -1 ? INDEX_FOLDER_ORDER.length : i;
}

function timestamp(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

/** When an entry was updated, for ordering: its own date, or without one when
 *  the file was written, so a new note with no date doesn't count as oldest. */
const updatedTime = (e: MemoryEntry) => timestamp(e.updatedAt) || timestamp(e.touchedAt);

/** Folder order, then newest first, then path, so the order is stable. */
export function byIndexOrder(a: MemoryEntry, b: MemoryEntry): number {
  return folderRank(a) - folderRank(b)
    || updatedTime(b) - updatedTime(a)
    || a.relativePath.localeCompare(b.relativePath);
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  // Never half an emoji: some APIs refuse a prompt with one
  return `${flat.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

/** One line of the memory index: path, title, description and, for a thread
 *  note, when it was updated. */
export function indexLine(entry: MemoryEntry): string {
  const title = oneLine(entry.title, MAX_INDEX_DESCRIPTION_CHARS);
  let line = `- ${entry.relativePath}: ${title}`;
  if (entry.description) {
    line += `${/[.!?:]$/.test(title) ? '' : '.'} ${oneLine(entry.description, MAX_INDEX_DESCRIPTION_CHARS)}`;
  }
  if (isSessionNote(entry) && entry.updatedAt) line += ` (updated ${entry.updatedAt.slice(0, 10)})`;
  return line;
}

const bytesOf = (text: string) => Buffer.byteLength(text, 'utf-8');

export function planMemoryPrompt(repoPath: string, files: MemoryEntry[] = listMemoryFiles(repoPath)): MemoryPromptPlan {
  const entries = [...files].sort(byIndexOrder);
  const plan: MemoryPromptPlan = { full: [], indexed: [], unloaded: [], unlisted: [], olderNotes: 0, bytes: 0 };

  // Rules the agent must know to read, so ahead of the rest: the end of the
  // index is what the budget cuts.
  const unloaded: MemoryEntry[] = [];
  const toIndex: MemoryEntry[] = [];
  let fullBytes = 0;
  let notes = 0;
  for (const entry of entries) {
    if (isSessionNote(entry) && ++notes > MAX_SESSION_NOTES) {
      plan.olderNotes++;
      continue;
    }
    if (!isConventions(entry)) {
      toIndex.push(entry);
      continue;
    }
    let body: string | null = null;
    try {
      body = stripFrontmatter(readMemoryFile(repoPath, entry.relativePath) ?? '');
    } catch {
      // Locked since it was listed: the index still names it
    }
    const size = bytesOf(body ?? '');
    if (body === '') {
      // One with no text may still have a description, which the index shows
      toIndex.push(entry);
    } else if (body !== null && fullBytes + size <= FULL_CONVENTIONS_BYTES) {
      plan.full.push({ entry, body });
      fullBytes += size;
    } else {
      unloaded.push(entry);
    }
  }
  plan.unloaded = unloaded.map(e => e.relativePath);

  // Stop at the first line that doesn't fit, so what's left out is always
  // the end of the list (oldest thread notes first), never a file in between.
  let indexBytes = 0;
  for (const entry of [...unloaded, ...toIndex]) {
    const line = indexLine(entry);
    const size = bytesOf(line) + 1;
    if (plan.unlisted.length === 0 && fullBytes + indexBytes + size <= MAX_SYSTEM_PROMPT_BYTES) {
      plan.indexed.push({ entry, line });
      indexBytes += size;
    } else {
      plan.unlisted.push(entry.relativePath);
    }
  }

  plan.bytes = fullBytes + indexBytes;
  return plan;
}

// ─── Stats ───

export interface MemoryStats {
  /** Bytes memory adds to the system prompt: conventions in full plus the index. */
  promptBytes: number;
  budgetBytes: number;
  /** Files outside sessions/. */
  fileCount: number;
  sessionNoteCount: number;
  /** conventions/ files loaded in full. */
  fullFiles: string[];
  /** conventions/ files that aren't: agents only see their index line. */
  unloadedConventions: string[];
  /** Files not listed in the index; the agent finds them only with memory_list. */
  unlistedFiles: string[];
}

/** The panel's meter, from the same plan the prompt builder uses. */
export function getMemoryStats(repoPath: string): MemoryStats {
  const entries = listMemoryFiles(repoPath);
  const plan = planMemoryPrompt(repoPath, entries);
  const sessionNoteCount = entries.filter(isSessionNote).length;
  return {
    promptBytes: plan.bytes,
    budgetBytes: MAX_SYSTEM_PROMPT_BYTES,
    fileCount: entries.length - sessionNoteCount,
    sessionNoteCount,
    fullFiles: plan.full.map(f => f.entry.relativePath),
    unloadedConventions: plan.unloaded,
    unlistedFiles: plan.unlisted,
  };
}

// ─── System prompt builder ───

const UNLOADED_CONVENTIONS = 'Conventions NOT loaded above, as they didn\'t fit. They are rules to follow too, so read the ones that touch your task before you start on it:';

const fullConventions = (plan: MemoryPromptPlan) =>
  plan.full.map(({ entry, body }) => `### ${entry.title}\n${body}\n(File: ${entry.relativePath})`);

/** What notes hold, marked as such. A note that holds the closing tag would
 *  end the block early, and the rest of it would read as Grove's own
 *  instructions. */
function memoryBlock(notes: string): string {
  return `<project_memory>\n${notes.replace(/<(?=\s*\/?\s*project_memory)/gi, '&lt;')}\n</project_memory>\n\n`;
}

/** The conventions as the prompt has them. Null when one can't be read just
 *  now (locked by a virus scanner or a sync program): it isn't gone. */
function planConventions(repoPath: string): MemoryPromptPlan | null {
  let unreadable = false;
  const files = listMemoryFiles(repoPath, 'conventions', () => { unreadable = true; });
  return unreadable ? null : planMemoryPrompt(repoPath, files);
}

/** Stands for what the prompt says of a project's conventions, to tell
 *  whether that changed since an agent was given it. In the order of their
 *  text, so a file only saved again, which moves it up, is no change. Null
 *  while they can't be read. */
export function conventionsDigest(repoPath: string): string | null {
  const plan = planConventions(repoPath);
  if (!plan) return null;
  const parts = [...fullConventions(plan), ...plan.indexed.map(i => i.line)].sort();
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}

/** What an agent whose instructions hold older conventions is told, ahead of
 *  its next message: all of them as they are now. Null while they can't be
 *  read. */
export function conventionsNote(repoPath: string): string | null {
  const plan = planConventions(repoPath);
  if (!plan) return null;
  const parts = fullConventions(plan);
  if (plan.indexed.length > 0) parts.push(`${UNLOADED_CONVENTIONS}\n${plan.indexed.map(i => i.line).join('\n')}`);
  if (parts.length === 0) return 'Note from Grove Bench: this project has no conventions/ notes now. Any in your instructions, or in an earlier note like this one, no longer hold.\n';
  return 'Note from Grove Bench: these are the project\'s conventions/ notes as they are now. They replace the ones in your instructions and in any earlier note like this one:\n'
    + memoryBlock(parts.join('\n\n'));
}

/** `threadId` names the file the thread keeps its plan in. All of a project's
 *  threads share its memory, so one name for all would have them write over
 *  each other's plans. A project with no notes gets the instructions too, or
 *  its agents would never start any. */
export function getMemoryForSystemPrompt(repoPath: string, threadId = 'this-thread'): string {
  const entries = listMemoryFiles(repoPath);

  const plan = planMemoryPrompt(repoPath, entries);
  const sections: string[] = [];

  if (plan.full.length > 0) sections.push('## Conventions (loaded in full)\n\n' + fullConventions(plan).join('\n\n'));

  const unloaded = plan.indexed.filter(i => plan.unloaded.includes(i.entry.relativePath));
  const lasting = plan.indexed.filter(i => !isSessionNote(i.entry) && !unloaded.includes(i));
  const notes = plan.indexed.filter(i => isSessionNote(i.entry));
  if (plan.indexed.length > 0 || plan.unlisted.length > 0) {
    let index = '## Index\n\n'
      + 'Read a file with memory_read when its topic touches your task, before you start on it. '
      + 'This list was taken when the thread started; memory_list shows the current files.';
    if (unloaded.length > 0) index += `\n\n${UNLOADED_CONVENTIONS}\n${unloaded.map(i => i.line).join('\n')}`;
    if (lasting.length > 0) index += (unloaded.length > 0 ? '\n\nOther files:\n' : '\n\n') + lasting.map(i => i.line).join('\n');
    if (notes.length > 0) {
      index += `\n\nThread notes (sessions/, archived after ${SESSION_NOTE_MAX_AGE_DAYS} days once their thread is gone):\n`
        + notes.map(i => i.line).join('\n');
      if (plan.olderNotes > 0) index += `\n(${plan.olderNotes} older ${plan.olderNotes === 1 ? 'one' : 'ones'} not listed; memory_search finds them)`;
    }
    if (plan.unlisted.length > 0) {
      index += `\n\n${plan.unlisted.length} more ${plan.unlisted.length === 1 ? 'file is' : 'files are'} not listed here; memory_search finds them by topic and memory_list shows every file.`;
    }
    sections.push(index);
  }

  let prompt = sections.length > 0 ? memoryBlock(sections.join('\n\n')) : '';

  prompt += `You have access to Grove memory tools (memory_list, memory_read, memory_search, memory_write, memory_delete)
via the grove-memory MCP server to manage persistent notes about this project.
These tools are your PRIMARY memory system — prefer them over any built-in memory.

${entries.length === 0 ? 'This project has no memory files yet.' : `READING: conventions/ is the only folder loaded in full above${plan.unloaded.length > 0 ? ', except the conventions the index lists first' : ''}. Every other file is listed in the index by path, title and description: use memory_read on the ones that matter for your task.
memory_search finds files by the words in them: use it when the index doesn't show which file covers something, or for a fact you expect memory to hold. It also searches archived thread notes (sessions/ notes archived after ${SESSION_NOTE_MAX_AGE_DAYS} days), which may be out of date, so check them against the code.`}

SAVING: save to memory without being asked.
${entries.every(isSessionNote) ? `- Nothing here says what this project is yet. Once your work for the user has shown you its basics (tech stack, how to build and test it, structure), save them to repo/overview.md. Don't explore the project only for this.
` : ''}- When the user corrects you or clarifies how something works, save that correction (usually to conventions/) so it is never forgotten.
- When you learn something that will help future threads in this project (a convention, a pattern, an important decision, a gotcha), save or update the relevant memory file.
- At the end of a substantial conversation, save a summary of what was accomplished and any important context to a thread note in sessions/.
- Always use memory_read before memory_write to check existing content and avoid duplicates or contradictions. Update existing files rather than creating new ones when the topic already has a file.

WHERE THINGS GO:
- repo/: overview, tech stack, project structure.
- conventions/: rules to always follow (naming, patterns, user corrections). Up to ${FULL_CONVENTIONS_BYTES / 1024} KB of them load in full into every thread, so keep them short.
- architecture/: data flow, modules and decisions that last and span features.
- sessions/: notes about one feature, task, bug or investigation, and plans. They are archived after ${SESSION_NOTE_MAX_AGE_DAYS} days once their thread is gone (at most ${MAX_SESSION_NOTES} of those are kept), so anything specific to one piece of work goes here, not in architecture/.
- Memory files use markdown with YAML frontmatter: title and description (one line, under 100 characters, shown in the index so future threads know when to read the file). Grove sets updatedAt itself.

PLANS & TODO LISTS — When working on multi-step tasks or plans:
- ALWAYS save your current plan and todo list to memory, in "sessions/plan-${threadId}.md", before starting work. That name is this thread's own: other threads in the project share this memory, so don't write to their plan files. This is critical because context compaction will erase your working memory.
- The todo file should include: the goal, each step with a status (pending/in-progress/done), and any important decisions or blockers.
- Update the todo file in memory each time you complete a step or the plan changes.
- After context compaction, immediately use memory_read on your plan/todo file to restore your understanding of where you are.
- When the plan is fully complete, update the file to mark it done with a summary of what was accomplished.`;

  return prompt;
}
