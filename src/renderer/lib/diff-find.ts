/**
 * Find (Ctrl+F) in the diff on screen. Matches are painted with the CSS
 * Custom Highlight API (::highlight in globals.css), like the thread's marks,
 * so the coloured code isn't redrawn. It looks again whenever the lines are:
 * the agent edits the file, hidden lines are shown, a line gets its colours.
 */

/** A line's code, without its number, sign or comments (DiffView). */
const CODE = '[data-code]';
/** Most matches counted and painted: a letter or two in a long diff. */
export const MAX_FOUND = 2000;
/** Lines are coloured in slices: look again once per few of them. */
const LOOK_AGAIN_MS = 60;

export interface Found {
  /** The match shown, from 1; 0 with none. */
  at: number;
  of: number;
  /** There are more than were counted. */
  more?: boolean;
}

/** Where `query` is in the code under `root`, in any case. */
export function findInCode(root: Element, query: string, max = MAX_FOUND): Range[] {
  if (!query) return [];
  const wanted = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'), 'gi');
  const ranges: Range[] = [];
  for (const line of root.querySelectorAll(CODE)) {
    const hits = [...(line.textContent ?? '').matchAll(wanted)];
    if (hits.length === 0) continue;
    // The hits come in order, so one walk over the line's text places them all.
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text;
    let start = 0;
    const place = (at: number): [Text, number] => {
      while (at > start + node.length) {
        start += node.length;
        node = walker.nextNode() as Text;
      }
      return [node, at - start];
    };
    for (const hit of hits) {
      const range = document.createRange();
      range.setStart(...place(hit.index));
      range.setEnd(...place(hit.index + hit[0].length));
      ranges.push(range);
      if (ranges.length === max) return ranges;
    }
  }
  return ranges;
}

function paint(name: string, priority: number, ranges: Range[]): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight !== 'function') return;
  if (ranges.length === 0) {
    CSS.highlights.delete(name);
    return;
  }
  const highlight = new Highlight(...ranges);
  highlight.priority = priority;
  CSS.highlights.set(name, highlight);
}

/** One search of a diff, from opening the find bar to closing it. Only one
 *  is on screen at a time, so they share the highlights. */
export class DiffFinder {
  private query = '';
  private ranges: Range[] = [];
  private at = -1;
  /** Go to a match once there is one: the diff may still be loading. */
  private jump = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly observer: MutationObserver;

  constructor(private readonly container: HTMLElement, private readonly onfound: (found: Found | null) => void) {
    this.observer = new MutationObserver(() => this.lookSoon());
    this.observer.observe(container, { childList: true, subtree: true, characterData: true });
  }

  /** Look for something else, from the match shown on, so typing on stays
   *  where it is. */
  search(query: string): void {
    this.query = query;
    this.jump = true;
    this.look();
  }

  /** Another file, or the same one laid out anew: from what's in view. */
  restart(): void {
    this.at = -1;
    this.jump = true;
    this.lookSoon();
  }

  step(by: 1 | -1): void {
    if (this.timer !== undefined) this.look();
    const { length } = this.ranges;
    if (length === 0) return;
    this.at = (this.at + by + length) % length;
    this.show();
    this.tell();
  }

  /** The line of the match shown. */
  get line(): Element | null {
    return this.ranges[this.at]?.startContainer.parentElement?.closest(CODE) ?? null;
  }

  destroy(): void {
    clearTimeout(this.timer);
    this.observer.disconnect();
    paint('grove-find', 0, []);
    paint('grove-find-current', 1, []);
  }

  private lookSoon(): void {
    this.timer ??= setTimeout(() => this.look(), LOOK_AGAIN_MS);
  }

  private look(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const before = this.ranges[this.at] as Range | undefined;
    this.ranges = findInCode(this.container, this.query);
    if (this.ranges.length === 0) {
      this.at = -1;
    } else if (this.jump) {
      this.at = this.nearest(before);
      this.jump = false;
      this.show();
    } else {
      this.at = Math.min(Math.max(this.at, 0), this.ranges.length - 1);
    }
    this.tell();
  }

  /** The first match at or after `before`, or else the top of the view. */
  private nearest(before: Range | undefined): number {
    const top = this.container.getBoundingClientRect().top;
    const next = this.ranges.findIndex(before?.startContainer.isConnected
      ? (r) => r.compareBoundaryPoints(Range.START_TO_START, before) >= 0
      : (r) => (r.startContainer.parentElement?.getBoundingClientRect().bottom ?? 0) >= top);
    return Math.max(next, 0);
  }

  private show(): void {
    const { line } = this;
    if (!line) return;
    const view = this.container.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) line.scrollIntoView?.({ block: 'center' });
  }

  private tell(): void {
    paint('grove-find', 0, this.ranges);
    paint('grove-find-current', 1, this.ranges.slice(this.at, this.at + 1));
    const of = this.ranges.length;
    this.onfound(this.query ? { at: this.at + 1, of, more: of === MAX_FOUND } : null);
  }
}
