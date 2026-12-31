/**
 * Find (Ctrl+F) in the diff on screen. Matches are painted with the CSS
 * Custom Highlight API (::highlight in globals.css), like the thread's marks,
 * so the coloured code isn't redrawn. It looks again whenever the lines are:
 * the agent edits the file, hidden lines are shown, a line gets its colours.
 */

/** A line's code, without its number, sign or comments (DiffView). The edits
 *  listed under a diff repeat its lines, so they are left out (data-no-find). */
const CODE = '[data-code]:not([data-no-find] [data-code])';
/** Most matches painted, around the one shown: a letter or two in a long diff. */
export const MAX_PAINTED = 2000;
/** Lines are coloured in slices: look again once per few of them. */
const LOOK_AGAIN_MS = 60;

export interface Found {
  /** The match shown, from 1; 0 with none. */
  at: number;
  of: number;
}

/** A match: characters `start` to `end` of the `nth` line of code. */
interface Match {
  line: Element;
  nth: number;
  start: number;
  end: number;
}

/** Where `query` is in the code under `root`, in any case. */
export function findInCode(root: Element, query: string): Match[] {
  if (!query) return [];
  const wanted = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'), 'gi');
  return [...root.querySelectorAll(CODE)].flatMap((line, nth) =>
    Array.from((line.textContent ?? '').matchAll(wanted), (hit) => ({ line, nth, start: hit.index, end: hit.index + hit[0].length })));
}

/** The matches as ranges of the page. They come in order, so one walk over
 *  each line's text places all of its matches. */
export function rangesOf(matches: Match[]): Range[] {
  let line: Element | null = null;
  let walker: TreeWalker;
  let node: Text;
  let start = 0;
  const place = (at: number): [Text, number] => {
    while (at > start + node.length) {
      start += node.length;
      node = walker.nextNode() as Text;
    }
    return [node, at - start];
  };
  return matches.map((match) => {
    if (match.line !== line) {
      ({ line } = match);
      walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      node = walker.nextNode() as Text;
      start = 0;
    }
    const range = document.createRange();
    range.setStart(...place(match.start));
    range.setEnd(...place(match.end));
    return range;
  });
}

function paint(name: string, priority: number, matches: Match[]): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight !== 'function') return;
  if (matches.length === 0) {
    CSS.highlights.delete(name);
    return;
  }
  const highlight = new Highlight(...rangesOf(matches));
  highlight.priority = priority;
  CSS.highlights.set(name, highlight);
}

/** Whose matches are painted. One diff is on screen at a time, so they share
 *  the highlights, but the next one can start before the last one ends. */
let painter: DiffFinder | null = null;

/** One search of a diff, from opening the find bar to closing it. */
export class DiffFinder {
  private query = '';
  private matches: Match[] = [];
  private at = -1;
  /** The match shown, by what its line says: a redrawn diff puts other lines
   *  in the same elements. */
  private spot: { row: string; code: string; start: number } | null = null;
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
    if (this.timer !== undefined) this.look();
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
    const { length } = this.matches;
    if (length === 0) return;
    this.at = (this.at + by + length) % length;
    this.show();
    this.tell();
  }

  /** The line of the match shown. */
  get line(): Element | null {
    return this.shown?.line ?? null;
  }

  destroy(): void {
    clearTimeout(this.timer);
    this.observer.disconnect();
    if (painter !== this) return;
    painter = null;
    paint('grove-find', 0, []);
    paint('grove-find-current', 1, []);
  }

  private get shown(): Match | undefined {
    return this.matches[this.at];
  }

  private lookSoon(): void {
    this.timer ??= setTimeout(() => this.look(), LOOK_AGAIN_MS);
  }

  private look(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const before = this.shown;
    this.matches = findInCode(this.container, this.query);
    if (this.matches.length === 0) {
      this.at = -1;
    } else if (this.jump) {
      this.at = before ? this.first((m) => m.nth > before.nth || (m.nth === before.nth && m.start >= before.start)) : this.first((m) => this.isInOrBelowView(m));
      this.jump = false;
      this.show();
    } else {
      this.at = this.sameAsBefore();
    }
    this.tell();
  }

  /** The first match `test` is true for, as it is for all after it; or else
   *  the first one. */
  private first(test: (match: Match) => boolean): number {
    let low = 0;
    let high = this.matches.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (test(this.matches[mid])) high = mid;
      else low = mid + 1;
    }
    return low % this.matches.length;
  }

  /** The match shown before the lines were drawn anew: on the same numbered
   *  line, or else (lines were added over it) on the nearest that says the same. */
  private sameAsBefore(): number {
    const { spot } = this;
    const last = Math.min(Math.max(this.at, 0), this.matches.length - 1);
    if (!spot) return last;
    let nearest = -1;
    for (const [i, { line, start }] of this.matches.entries()) {
      if (start !== spot.start || line.textContent !== spot.code) continue;
      if (rowText(line) === spot.row) return i;
      if (nearest < 0 || Math.abs(i - last) < Math.abs(nearest - last)) nearest = i;
    }
    return nearest < 0 ? last : nearest;
  }

  private isInOrBelowView(match: Match): boolean {
    return boxOf(match).bottom > this.container.getBoundingClientRect().top;
  }

  /** By the match, not its line: a long line wraps to more than fits. */
  private show(): void {
    if (!this.shown) return;
    const view = this.container.getBoundingClientRect();
    const box = boxOf(this.shown);
    if (box.top >= view.top && box.bottom <= view.bottom) return;
    this.container.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  }

  private tell(): void {
    const { shown } = this;
    this.spot = shown ? { row: rowText(shown.line), code: shown.line.textContent ?? '', start: shown.start } : null;
    painter = this; // eslint-disable-line @typescript-eslint/no-this-alias
    const from = Math.max(0, Math.min(this.at - MAX_PAINTED / 2, this.matches.length - MAX_PAINTED));
    paint('grove-find', 0, this.matches.slice(from, from + MAX_PAINTED));
    paint('grove-find-current', 1, shown ? [shown] : []);
    this.onfound(this.query ? { at: this.at + 1, of: this.matches.length } : null);
  }
}

/** The line with its number and sign. */
function rowText(line: Element): string {
  return line.parentElement?.textContent ?? '';
}

function boxOf(match: Match): DOMRect {
  return rangesOf([match])[0].getBoundingClientRect();
}
