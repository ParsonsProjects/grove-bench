import Fuse, { type Expression } from 'fuse.js';

/** What the thread finder searches for each thread. Live state (status,
 *  running) is read per row instead, so it can change without rebuilding
 *  the index. */
export interface FinderEntry {
  id: string;
  /** What the thread is called: its display name, else its branch. */
  name: string;
  /** The branch when the thread has a display name, else '' (the name is
   *  the branch, and counting it twice would rank branch matches first). */
  branch: string;
  repoName: string;
  repoPath: string;
  firstPrompt: string;
  /** '' when goals are turned off or this thread's goal bar is closed. */
  goal: string;
}

/** The fields searched, and how much a match in each counts. */
const KEYS = [
  { name: 'name', weight: 3 },
  { name: 'branch', weight: 2 },
  { name: 'goal', weight: 2 },
  { name: 'firstPrompt', weight: 2 },
  { name: 'repoName', weight: 1 },
] as const satisfies readonly { name: keyof FinderEntry; weight: number }[];

/** The query's words, lowercased, each once. */
export function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** Index entries for finderSearch. Entries earlier in the list win ties. */
export function createFinderIndex(entries: FinderEntry[]): Fuse<FinderEntry> {
  return new Fuse(entries, {
    keys: [...KEYS],
    // Match anywhere in the text: Fuse's default only scores matches near
    // the start, so words ~40 chars into a first prompt never matched. The
    // stricter threshold stops loose matches creeping in from long prompts.
    ignoreLocation: true,
    threshold: 0.3,
    // Fuse otherwise scores a word in a long field far below the same word
    // in a short one, so a first prompt or goal could never outrank a
    // branch. The weights above say what counts more instead.
    ignoreFieldNorm: true,
  });
}

/**
 * Threads matching every word of the query, in any order: each word must
 * match (fuzzily) one of the fields, not necessarily the same one, so
 * "api parser" finds the parser thread in the api project. Best match first.
 */
export function finderSearch(fuse: Fuse<FinderEntry>, query: string, limit = 20): FinderEntry[] {
  const words = queryWords(query);
  if (words.length === 0) return [];
  const expression: Expression = {
    $and: words.map((word) => ({ $or: KEYS.map((k) => ({ [k.name]: word })) })),
  };
  return fuse.search(expression, { limit }).map((r) => r.item);
}

/** How many of the words appear in text as typed (case ignored). */
function wordsIn(text: string, words: string[]): number {
  const lower = text.toLowerCase();
  return words.filter((w) => lower.includes(w)).length;
}

/** The line a row shows under its name. */
export interface DetailLine {
  /** Says which field it is; null for the first prompt, the usual line. */
  label: 'Goal' | null;
  text: string;
}

/**
 * The first prompt, unless the goal holds more of the query's words, so a
 * row shows why it matched. Null when there is nothing to show.
 */
export function detailLine(entry: FinderEntry, query: string): DetailLine | null {
  const words = queryWords(query);
  const prompt: DetailLine = { label: null, text: entry.firstPrompt };
  if (entry.goal && wordsIn(entry.goal, words) > wordsIn(entry.firstPrompt, words)) {
    return { label: 'Goal', text: entry.goal };
  }
  return entry.firstPrompt ? prompt : null;
}

/** Escape a string for literal use in a RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Characters a row shows before the first match without cutting. */
const VISIBLE_LEAD = 40;
/** Characters kept before the first match when cutting. */
const KEPT_LEAD = 16;

/**
 * Text cut at the start so its first query word shows in a one-line row,
 * which hides the end of long text. Starts at a word where it can, marked
 * with an ellipsis.
 */
export function focusOnMatch(text: string, query: string): string {
  const words = queryWords(query);
  if (words.length === 0) return text;
  // Found in the text itself, not a lowercased copy, whose length can differ.
  const first = new RegExp(words.map(escapeRegExp).join('|'), 'i').exec(text)?.index;
  if (first === undefined || first <= VISIBLE_LEAD) return text;
  let start = first - KEPT_LEAD;
  const space = text.indexOf(' ', start);
  if (space >= 0 && space < first) start = space + 1;
  // Not between the two halves of a character such as an emoji.
  else if (/[\uDC00-\uDFFF]/.test(text[start])) start++;
  return `…${text.slice(start)}`;
}
