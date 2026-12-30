import type { DiffLine } from './diff-types.js';
import { visibleCode } from './visible-text.js';

/** Something about a file's change that its lines, as drawn, don't show. */
export interface DiffNote { tone: 'neutral' | 'warning'; text: string }

const isCrlf = (text: string) => text.endsWith('\r');
const withoutCr = (text: string) => (isCrlf(text) ? text.slice(0, -1) : text);

/** Each run of removed lines with the added lines that take their place. */
function runs(lines: DiffLine[]): { del: string[]; add: string[] }[] {
  const out: { del: string[]; add: string[] }[] = [];
  let last: DiffLine['type'] | null = null;
  for (const { type, text } of lines) {
    if (type === 'del' || type === 'add') {
      if (last !== 'add' && last !== 'del') out.push({ del: [], add: [] });
      out[out.length - 1][type].push(text);
    }
    last = type;
  }
  return out;
}

/** How many lines changed only their ending, to CRLF and to LF. */
function endingChanges(changes: { del: string[]; add: string[] }[]): { toCrlf: number; toLf: number } {
  const count = { toCrlf: 0, toLf: 0 };
  for (const { del, add } of changes) {
    // Where each text was added, to look on from the last one found.
    const at = new Map<string, number[]>();
    add.forEach((text, i) => {
      const places = at.get(withoutCr(text));
      if (places) places.push(i);
      else at.set(withoutCr(text), [i]);
    });
    let from = 0;
    for (const text of del) {
      const places = at.get(withoutCr(text));
      while (places && places[0] < from) places.shift();
      const i = places?.[0];
      if (i === undefined) continue;
      from = i + 1;
      if (isCrlf(text) !== isCrlf(add[i])) count[isCrlf(add[i]) ? 'toCrlf' : 'toLf']++;
    }
  }
  return count;
}

export function diffNotes(patch: string, lines: DiffLine[]): DiffNote[] {
  const notes: string[] = [];
  const changes = runs(lines);

  // Before the first hunk: after it, it's the file's own text.
  const mode = /^old mode (\d+)\nnew mode (\d+)$/m.exec(patch.split('\n@@', 1)[0]);
  if (mode) {
    const what = changes.length === 0 ? "Only the file's mode changed" : "The file's mode changed too";
    const able = mode[2].endsWith('755') ? 'can now' : 'can no longer';
    notes.push(`${what}, from ${mode[1]} to ${mode[2]}: it ${able} be run as a program.`);
  }

  const { toCrlf, toLf } = endingChanges(changes);
  const n = toCrlf + toLf;
  /** The lines are the same, but for how they end. */
  const sameText = changes.every(({ del, add }) => del.length === add.length && del.every((text, i) => withoutCr(text) === withoutCr(add[i])));
  if (n > 0) {
    const which = toCrlf > 0 && toLf > 0 ? '' : toLf > 0 ? ', from CRLF to LF' : ', from LF to CRLF';
    notes.push(sameText ? `Only the line endings changed${which}.`
      : `${n === 1 ? '1 line changed only its' : `${n} lines changed only their`} line ending${which}.`);
  }

  const hunk = lines.find((l) => l.type === 'hunk')?.hunk;
  const wasThere = !!hunk && hunk.oldStart > 0 && hunk.newStart > 0;
  const lacked = lines.some((l) => l.noNewline && l.type !== 'add');
  const lacks = lines.some((l) => l.noNewline && l.type !== 'del');
  if (wasThere && lacked !== lacks) {
    const has = `${lacks ? 'no longer' : 'now'} has a newline after it.`;
    notes.push(sameText && n === 0 ? `Only the end of the file changed: its last line ${has}` : `The last line ${has}`);
  }

  const out = notes.map((text): DiffNote => ({ tone: 'neutral', text }));
  if (lines.some((l) => visibleCode(l.text) !== l.text)) {
    out.push({
      tone: 'warning',
      text: "This has characters that don't show, or that change the order text shows in. They are written here as codes, such as <U+202E>.",
    });
  }
  return out;
}
