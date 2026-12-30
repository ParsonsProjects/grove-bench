import type { CommentAnchor, CommentLines, CommentPlace, DiffLine } from './diff-types.js';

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
 *  the new side only. */
interface Shown { text: Map<number, string>; ends: Set<number> }
function shownOn(side: 'old' | 'new', lines: DiffLine[]): Shown {
  const shown: Shown = { text: new Map(), ends: new Set() };
  for (const l of lines) {
    const changed = l.type === (side === 'old' ? 'del' : 'add');
    if (!changed && l.type !== 'context') continue;
    const n = side === 'old' ? l.oldLineNum : l.newLineNum;
    if (n === undefined) continue;
    shown.text.set(n, l.text);
    if (changed || side === 'new') shown.ends.add(n);
  }
  return shown;
}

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
  return { ...at, repeated: startsWhere(shown, wroteOf(at)).length > 1 };
}

/** Finds comments' lines in this diff. */
export function placer(lines: DiffLine[]): (c: CommentLines) => CommentPlace {
  const sides: Partial<Record<'old' | 'new', Shown>> = {};
  return (c) => {
    const shown = (sides[c.side] ??= shownOn(c.side, lines));
    const wrote = wroteOf(c);
    const now = wrote.map((w) => shown.text.get(c.startLine + w.at));
    const same = now.every((text, i) => text === undefined || read(text) === wrote[i].text);
    // Drawn under its last line, which has to be there for that.
    if (same && shown.ends.has(c.endLine)) return { at: 'here', startLine: c.startLine, endLine: c.endLine };
    // Elsewhere, if it can only be there. A lone bracket or a blank line is
    // no sign of it.
    if (!c.repeated && /[\p{L}\p{N}]/u.test(c.snippet)) {
      const starts = startsWhere(shown, wrote);
      const endLine = starts[0] + c.endLine - c.startLine;
      if (starts.length === 1 && shown.ends.has(endLine)) return { at: 'here', startLine: starts[0], endLine };
    }
    return { at: same ? 'hidden' : 'changed' };
  };
}
