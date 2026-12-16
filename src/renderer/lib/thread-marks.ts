/**
 * Bookmarked passages and comments, highlighted in the thread. They're
 * painted with the CSS Custom Highlight API (::highlight in globals.css), so
 * no element is added to the rendered text: Markdown, search, selection and
 * Copy see it as it was. Each thread pane registers its own ranges, and a
 * pane that isn't shown registers none.
 *
 * A mark is saved as text (TextQuote) on a message, and found in the row
 * drawn for that message (data-msg-id) whenever the thread changes: rows are
 * drawn anew often (a restart, a view change, a code block coloured), and a
 * range over nodes that were replaced collapses.
 */
import type { TextQuote } from '../../shared/types.js';
import { findQuote, rangeHolds } from './text-anchor.js';

export type MarkKind = 'bookmark' | 'comment' | 'comment-open';

/** The highlights' names, as globals.css styles them. A comment paints over
 *  a bookmark, the comment being edited over both. */
const HIGHLIGHTS: Record<MarkKind, { name: string; priority: number }> = {
  bookmark: { name: 'grove-bookmark', priority: 0 },
  comment: { name: 'grove-comment', priority: 1 },
  'comment-open': { name: 'grove-comment-open', priority: 2 },
};

const rangesByPane = new Map<string, Map<MarkKind, Range[]>>();

function highlightsSupported(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight === 'function';
}

/** Paint a pane's marks, in place of the ones it painted before. Null (the
 *  pane hidden or gone) takes them away. */
export function paintMarks(pane: string, marks: Map<MarkKind, Range[]> | null): void {
  if (marks) rangesByPane.set(pane, marks);
  else rangesByPane.delete(pane);
  if (!highlightsSupported()) return;
  for (const [kind, { name, priority }] of Object.entries(HIGHLIGHTS) as [MarkKind, { name: string; priority: number }][]) {
    const ranges = [...rangesByPane.values()].flatMap((m) => m.get(kind) ?? []);
    if (ranges.length === 0) {
      CSS.highlights.delete(name);
      continue;
    }
    const highlight = new Highlight(...ranges);
    highlight.priority = priority;
    CSS.highlights.set(name, highlight);
  }
}

/** A passage to mark: `key` names it (a bookmark's or comment's id), `rows`
 *  are the ids of the messages it may be in, most likely first. */
export interface MarkAnchor {
  key: string;
  kind: MarkKind;
  rows: readonly string[];
  quote: TextQuote;
}

const ROW = '[data-msg-id]';

function holdsRow(node: Node): boolean {
  return node instanceof Element && (node.matches(ROW) || node.querySelector(ROW) !== null);
}

/**
 * Keeps a pane's marks on the passages they name: looks for them again when
 * the anchors change or the thread's rows do (a frame later, once for all
 * the changes of a frame), and repaints. Changes outside the rows (the reply
 * being written, a turn's summary line) don't count. `onresolved` runs after
 * each look, for anything placed beside a passage (the comment box).
 */
export class ThreadMarks {
  private anchors: readonly MarkAnchor[] = [];
  private ranges = new Map<string, Range>();
  private frame = 0;
  private observer: MutationObserver | undefined;
  /** Rows changed since the last look, and whether rows came or went (or
   *  the anchors changed), when every passage not found is looked for again. */
  private changedRows = new Set<Element>();
  private everyRow = true;

  constructor(
    private readonly pane: string,
    private readonly container: HTMLElement,
    private readonly onresolved?: () => void,
  ) {
    if (typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver((records) => this.noteChanges(records));
      this.observer.observe(container, { childList: true, subtree: true, characterData: true });
    }
  }

  setAnchors(anchors: readonly MarkAnchor[]): void {
    this.anchors = anchors;
    this.everyRow = true;
    this.schedule();
  }

  /** The range of the passage `key` names, when it's drawn. */
  rangeOf(key: string): Range | undefined {
    return this.ranges.get(key);
  }

  /** The key of a mark of one of `kinds` under the point, if any. */
  markAt(x: number, y: number, kinds: readonly MarkKind[]): string | null {
    const doc = this.container.ownerDocument;
    let node: Node | null = null;
    let offset = 0;
    if (typeof doc.caretPositionFromPoint === 'function') {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos) ({ offsetNode: node, offset } = pos);
    } else if (typeof doc.caretRangeFromPoint === 'function') {
      const range = doc.caretRangeFromPoint(x, y);
      if (range) ({ startContainer: node, startOffset: offset } = range);
    }
    if (!node || !this.container.contains(node)) return null;
    for (const anchor of this.anchors) {
      if (!kinds.includes(anchor.kind)) continue;
      const range = this.ranges.get(anchor.key);
      if (range && range.isPointInRange(node, offset)) return anchor.key;
    }
    return null;
  }

  /** Look again now, rather than on the next frame. */
  resolve(): void {
    // Changes just made (a message drawn to show a comment) whose records
    // haven't come yet.
    const pending = this.observer?.takeRecords() ?? [];
    if (pending.length > 0) this.noteChanges(pending);
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    const next = new Map<string, Range>();
    const painted = new Map<MarkKind, Range[]>();
    for (const anchor of this.anchors) {
      const range = this.find(anchor);
      if (!range) continue;
      next.set(anchor.key, range);
      const list = painted.get(anchor.kind) ?? [];
      list.push(range);
      painted.set(anchor.kind, list);
    }
    this.ranges = next;
    this.changedRows.clear();
    this.everyRow = false;
    paintMarks(this.pane, painted);
    this.onresolved?.();
  }

  destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.observer?.disconnect();
    paintMarks(this.pane, null);
  }

  private noteChanges(records: MutationRecord[]): void {
    let relevant = false;
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const row = target?.closest(ROW);
      if (row && this.container.contains(row)) {
        this.changedRows.add(row);
        relevant = true;
      } else if ([...record.addedNodes, ...record.removedNodes].some(holdsRow)) {
        this.everyRow = true;
        relevant = true;
      }
    }
    if (relevant) this.schedule();
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.resolve();
    });
  }

  private find(anchor: MarkAnchor): Range | null {
    // Most rows don't change from one look to the next.
    const held = this.ranges.get(anchor.key);
    if (held && rangeHolds(held, anchor.quote)) return held;
    for (const id of anchor.rows) {
      const row = this.container.querySelector(`[data-msg-id="${id}"]`);
      // A row that didn't have the passage last time, and hasn't changed
      // since, still doesn't.
      if (!row || (!held && !this.everyRow && !this.changedRows.has(row))) continue;
      const range = findQuote(row, anchor.quote);
      if (range) return range;
    }
    return null;
  }
}
