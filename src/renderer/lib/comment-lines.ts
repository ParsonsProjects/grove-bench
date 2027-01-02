import type { CommentAnchor, CommentLines, CommentPlace, CommentSurroundings, DiffLine, Landmark } from './diff-types.js';

/**
 * A line comment is on some code, not on a line number: the agent goes on
 * editing while it's written and until it's sent. It keeps the text of its
 * lines, and is found again by that in the diff as it is now.
 */

/** Stands in a comment's text for lines of its range the diff didn't show. */
const gapMark = (n: number) => `[${n} line${n === 1 ? '' : 's'} not shown]`;
const GAP_MARK = /^\[(\d+) lines? not shown\]$/;

/** Without a CRLF file's carriage return: lines read from the file to show
 *  more of it come without. */
const read = (text: string) => (text.endsWith('\r') ? text.slice(0, -1) : text);

/** The lines the diff shows on one side, by number, and which of them a
 *  comment on that side can be drawn under: an unchanged line takes those of
 *  the new side only. `old` has the unchanged lines' old numbers, for the new
 *  side: edits don't move those. */
interface Shown { text: Map<number, string>; ends: Set<number>; old: Map<number, number> }
function shownOn(side: 'old' | 'new', lines: DiffLine[]): Shown {
  const shown: Shown = { text: new Map(), ends: new Set(), old: new Map() };
  for (const l of lines) {
    const changed = l.type === (side === 'old' ? 'del' : 'add');
    if (!changed && l.type !== 'context') continue;
    const n = side === 'old' ? l.oldLineNum : l.newLineNum;
    if (n === undefined) continue;
    shown.text.set(n, l.text);
    if (changed || side === 'new') shown.ends.add(n);
    if (!changed && side === 'new' && l.oldLineNum !== undefined) shown.old.set(n, l.oldLineNum);
  }
  return shown;
}

/** More than a bracket or a blank line, which are no sign of a place. */
const saysSomething = (text: string) => /[\p{L}\p{N}]/u.test(text);

/** The nearest line from `n` on that says where it is, with none hidden
 *  before it. */
function landmark({ text: shown, old }: Shown, n: number, step: 1 | -1): Landmark | undefined {
  for (let text = shown.get(n); text !== undefined; text = shown.get(n += step)) {
    if (saysSomething(text)) return { text: read(text), old: old.get(n) };
    if (old.has(n)) return { old: old.get(n) };
  }
  return undefined;
}

function surroundings(shown: Shown, startLine: number, endLine: number): CommentSurroundings {
  const unchanged = [...shown.old].find(([n]) => n >= startLine && n <= endLine);
  return {
    above: landmark(shown, startLine - 1, -1),
    below: landmark(shown, endLine + 1, 1),
    old: unchanged?.[1],
    // Git shows unchanged lines after an added one, unless the file ends.
    atEnd: shown.text.has(endLine) && !shown.old.has(endLine) && !shown.text.has(endLine + 1),
  };
}

/** Whether lines that say the same are the same lines. Code put in right
 *  above or below them changes one side, so one is enough. */
function isSamePlace(was: CommentSurroundings, is: CommentSurroundings): boolean {
  const same = <T>(a: T | undefined, b: T | undefined) => a !== undefined && a === b;
  const sameLandmark = (a?: Landmark, b?: Landmark) => same(a?.text, b?.text) || same(a?.old, b?.old);
  return same(was.old, is.old) || sameLandmark(was.above, is.above) || sameLandmark(was.below, is.below) || (!!was.atEnd && !!is.atEnd);
}

/** Whether anything around the lines tells them from others. */
const saysWhere = ({ above, below, old, atEnd }: CommentSurroundings) => !!above || !!below || old !== undefined || !!atEnd;

/** A commented line's text, and how far it is from the first. */
interface Wrote { at: number; text: string }

/** Every line from which the diff reads as `wrote` does. */
function startsWhere({ text: shown }: Shown, wrote: Wrote[]): number[] {
  const first = wrote[0];
  const starts: number[] = [];
  for (const [n, text] of shown) {
    if (read(text) !== first.text) continue;
    const start = n - first.at;
    if (wrote.every((w) => read(shown.get(start + w.at) ?? '\n') === w.text)) starts.push(start);
  }
  return starts;
}

function wroteOf(c: CommentLines): Wrote[] {
  const wrote: Wrote[] = [];
  let at = 0;
  for (const line of c.snippet.split('\n')) {
    const gap = GAP_MARK.exec(line);
    if (gap) { at += Number(gap[1]); continue; }
    wrote.push({ at: at++, text: read(line) });
  }
  // A line of code that reads as the mark does.
  if (wrote.length === 0) return [{ at: 0, text: read(c.snippet) }];
  const length = c.endLine - c.startLine + 1;
  if (at === length || wrote.length < 2) return wrote;
  // Saved before the lines it left out were counted: its ends are known.
  return [wrote[0], { ...wrote[wrote.length - 1], at: length - 1 }];
}

/** These lines of the diff, with their text, to put a comment on. */
export function commentLines(lines: DiffLine[], { side, startLine, endLine }: CommentAnchor): CommentLines {
  const shown = shownOn(side, lines);
  const out: string[] = [];
  let missing = 0;
  for (let n = startLine; n <= endLine; n++) {
    const text = shown.text.get(n);
    if (text === undefined) { missing++; continue; }
    if (missing > 0) out.push(gapMark(missing));
    missing = 0;
    out.push(text);
  }
  const at: CommentLines = { side, startLine, endLine, snippet: out.join('\n') };
  return { ...at, repeated: startsWhere(shown, wroteOf(at)).length > 1, around: surroundings(shown, startLine, endLine) };
}

/** Finds comments' lines in this diff. `file`: all lines of its new side, if
 *  read, which tell lines that have gone from those the diff just doesn't
 *  show: an added line leaves it when it's committed or staged too. */
export function placer(lines: DiffLine[], file?: readonly string[] | null): (c: CommentLines) => CommentPlace {
  const sides: Partial<Record<'old' | 'new', Shown>> = {};
  let whole: Shown | undefined;
  return (c) => {
    const shown = (sides[c.side] ??= shownOn(c.side, lines));
    const wrote = wroteOf(c);
    const now = wrote.map((w) => shown.text.get(c.startLine + w.at));
    const same = now.every((text, i) => text === undefined || read(text) === wrote[i].text);
    // Drawn under its last line, which has to be there for that. Other code
    // that says the same can have come to the same number, which shows in
    // what is around it.
    if (same && shown.ends.has(c.endLine) && (!c.around || !saysWhere(c.around) || isSamePlace(c.around, surroundings(shown, c.startLine, c.endLine)))) {
      return { at: 'here', startLine: c.startLine, endLine: c.endLine };
    }
    // Elsewhere, if it can only be there and what was around it is too: many
    // lines (`return null;`) are in other code as well.
    if (!c.repeated && c.around && saysSomething(c.snippet)) {
      const starts = startsWhere(shown, wrote);
      const endLine = starts[0] + c.endLine - c.startLine;
      if (starts.length === 1 && shown.ends.has(endLine) && isSamePlace(c.around, surroundings(shown, starts[0], endLine))) {
        return { at: 'here', startLine: starts[0], endLine };
      }
    }
    const hidden = same && !shown.ends.has(c.endLine);
    if (!file || c.side !== 'new') return { at: hidden ? 'hidden' : 'changed' };
    const inFile = (whole ??= { text: new Map(file.map((text, i) => [i + 1, text])), ends: new Set(), old: new Map() });
    const starts = startsWhere(inFile, wrote);
    // The diff shows other code at their number: what is around them has to
    // say that these are the same lines.
    const there = hidden ? starts.length > 0
      : starts.some((n) => !!c.around && isSamePlace(c.around, surroundings(inFile, n, n + c.endLine - c.startLine)));
    return { at: there ? 'hidden' : 'changed' };
  };
}
