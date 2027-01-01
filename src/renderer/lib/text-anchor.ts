/**
 * Passages of a thread row, saved as text (TextQuote) and found again as a
 * Range: bookmarks and comments are highlighted with them (thread-marks.ts).
 * A row is drawn anew whenever the thread is (a restart, a view change, a
 * code block coloured), so a saved DOM position wouldn't last, while its
 * text does. Whitespace is left out on both sides: Selection.toString puts
 * line breaks between blocks that the rendered text nodes don't have.
 */
import { stripMarkdown } from '../../shared/plain-text.js';
import { searchPattern } from '../../shared/search-pattern.js';
import type { TextQuote } from '../../shared/types.js';

/** Characters of context kept either side of a passage. */
const CONTEXT = 32;
/** Longest passage kept, as a bookmark's text (bookmarks.ts: MAX_TEXT). */
export const MAX_QUOTE = 2000;

/** Text a passage never counts: controls (copy buttons, Focus) and anything
 *  marked data-anchor-skip. */
const SKIP = 'button, script, style, textarea, [data-anchor-skip]';

const SPACE = /\s/;

/** `text` with its whitespace left out. */
export function stripSpace(text: string): string {
  return text.replace(/\s+/g, '');
}

/** A row's text without whitespace, and where each of its characters is. */
interface TextIndex {
  text: string;
  nodes: Text[];
  offsets: number[];
}

function indexText(root: Element): TextIndex {
  const chars: string[] = [];
  const nodes: Text[] = [];
  const offsets: number[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      if (SPACE.test(data[i])) continue;
      chars.push(data[i]);
      nodes.push(node);
      offsets.push(i);
    }
  }
  return { text: chars.join(''), nodes, offsets };
}

/**
 * The part of `range` inside `root` as a quote, and where it starts in the
 * row's text (to order passages of one row). A range running on past the row
 * (a selection across messages) is cut at its end. Null when none of the
 * range's text is in the row.
 */
export function quoteOf(root: Element, range: Range): { quote: TextQuote; at: number } | null {
  const index = indexText(root);
  let start = -1;
  let end = -1;
  let node: Text | null = null;
  let inRange = false;
  let from = 0;
  let to = 0;
  for (let i = 0; i < index.text.length; i++) {
    if (index.nodes[i] !== node) {
      node = index.nodes[i];
      inRange = range.intersectsNode(node);
      from = node === range.startContainer ? range.startOffset : 0;
      to = node === range.endContainer ? range.endOffset : node.length;
    }
    const offset = index.offsets[i];
    if (inRange && offset >= from && offset < to) {
      if (start < 0) start = i;
      end = i + 1;
    }
  }
  if (start < 0) return null;
  end = Math.min(end, start + MAX_QUOTE);
  return {
    quote: {
      exact: index.text.slice(start, end),
      prefix: index.text.slice(Math.max(0, start - CONTEXT), start),
      suffix: index.text.slice(end, end + CONTEXT),
    },
    at: start,
  };
}

function sharedEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function sharedStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * The passage `quote` names in `root`, as a Range. Of several copies of it,
 * the one whose surrounding text matches the quote's context best. Null when
 * the row doesn't have it.
 */
export function findQuote(root: Element, quote: TextQuote): Range | null {
  const { exact, prefix, suffix } = quote;
  if (!exact) return null;
  const index = indexText(root);
  const full = prefix.length + suffix.length;
  let best = -1;
  let bestScore = -1;
  for (let i = index.text.indexOf(exact); i >= 0; i = index.text.indexOf(exact, i + 1)) {
    const before = index.text.slice(Math.max(0, i - prefix.length), i);
    const after = index.text.slice(i + exact.length, i + exact.length + suffix.length);
    const score = sharedEnd(before, prefix) + sharedStart(after, suffix);
    if (score > bestScore) {
      best = i;
      bestScore = score;
      if (score === full) break;
    }
  }
  return best < 0 ? null : rangeAt(index, best, exact.length);
}

/** The range of `length` characters of the row's text from `at`. */
function rangeAt(index: TextIndex, at: number, length: number): Range {
  const last = at + length - 1;
  const range = index.nodes[at].ownerDocument.createRange();
  range.setStart(index.nodes[at], index.offsets[at]);
  range.setEnd(index.nodes[last], index.offsets[last] + 1);
  return range;
}

/** Where `root` has `phrase`, in any case and with or without
 *  accents, as a search matches it. The first
 *  place spaced as the phrase is, or else the first ("the rapist" is in
 *  "therapist", but so may it be further on). A search finds Markdown as it
 *  is written too, which the row shows without its marks. */
export function findPhrase(root: Element, phrase: string): Range | null {
  const found = findShown(root, phrase);
  if (found) return found;
  const plain = stripMarkdown(phrase, Infinity, true);
  return plain === phrase ? null : findShown(root, plain);
}

function findShown(root: Element, phrase: string): Range | null {
  const spaced = phrase.replace(/\s+/g, ' ').trim();
  const needle = stripSpace(spaced);
  if (!needle) return null;
  const index = indexText(root);
  const pattern = new RegExp(searchPattern(needle), 'gi');
  const asSpaced = new RegExp(`^${searchPattern(spaced)}$`, 'i');
  let first: Range | null = null;
  for (let m = pattern.exec(index.text); m; m = pattern.exec(index.text)) {
    const range = rangeAt(index, m.index, m[0].length);
    if (asSpaced.test(range.toString().replace(/\s+/g, ' '))) return range;
    first ??= range;
    pattern.lastIndex = m.index + 1;
  }
  return first;
}

/** Characters at either end of a passage that tell it from another's. */
const ENDS = 20;

/** Whether a message, as the store has it, holds the passage `quote` was
 *  made on: its start or its end, as a passage may run over several of the
 *  message's texts (a command and its output). Markdown's marks aren't in a
 *  quote, so for a reply with some this can be false though it is there. */
export function sourceHolds(source: unknown, { exact }: TextQuote): boolean {
  const texts: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === 'string') texts.push(stripSpace(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(source);
  return [exact.slice(0, ENDS), exact.slice(-ENDS)].some((part) => part !== '' && texts.some((t) => t.includes(part)));
}

/** Whether `range` still covers the passage `quote` names: its nodes are
 *  still in the page and its text hasn't changed. A range whose nodes were
 *  drawn anew collapses, so it no longer does. */
export function rangeHolds(range: Range, quote: TextQuote): boolean {
  if (range.collapsed || !range.startContainer.isConnected || !range.endContainer.isConnected) return false;
  return stripSpace(range.toString()) === quote.exact;
}
