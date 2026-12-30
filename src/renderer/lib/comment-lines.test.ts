import { describe, it, expect } from 'vitest';
import { commentLines, placer } from './comment-lines.js';
import { parseDiffLines } from './diff-parse.js';

/** A new file's diff: these lines, from line 1. */
const added = (...code: string[]) => parseDiffLines([`@@ -0,0 +1,${code.length} @@`, ...code.map((l) => `+${l}`), ''].join('\n'));
const on = (startLine: number, endLine = startLine) => ({ side: 'new' as const, startLine, endLine });

describe('placer', () => {
  const start = added('open();', 'removeUsers();', 'return x;', 'close();');

  it('finds lines that moved, a range too', () => {
    const now = placer(added('// new', '', 'open();', 'removeUsers();', 'return x;', 'close();'));
    expect(now(commentLines(start, on(2)))).toEqual({ at: 'here', startLine: 4, endLine: 4 });
    expect(now(commentLines(start, on(2, 3)))).toEqual({ at: 'here', startLine: 4, endLine: 5 });
  });

  it('says so when they changed, one of a range too', () => {
    const now = placer(added('open();', 'removeUsers(all);', 'return x;', 'close();'));
    expect(now(commentLines(start, on(2)))).toEqual({ at: 'changed' });
    expect(now(commentLines(start, on(2, 3)))).toEqual({ at: 'changed' });
    expect(now(commentLines(start, on(3)))).toEqual({ at: 'here', startLine: 3, endLine: 3 });
  });

  it("doesn't guess between two places", () => {
    const now = placer(added('// new', 'removeUsers();', 'open();', 'removeUsers();'));
    expect(now({ ...commentLines(start, on(2)), startLine: 1, endLine: 1 })).toEqual({ at: 'changed' });
  });

  it("doesn't take the other of two equal lines for the one that went", () => {
    const twice = added('a();', 'return x;', 'b();', 'return x;');
    expect(placer(added('a();', 'b();', 'return x;'))(commentLines(twice, on(2)))).toEqual({ at: 'changed' });
    // Still where it was, it's there.
    expect(placer(twice)(commentLines(twice, on(2)))).toEqual({ at: 'here', startLine: 2, endLine: 2 });
  });

  it("doesn't follow a lone bracket", () => {
    const comment = commentLines(added('if (a) {', 'b();', '}'), on(3));
    expect(placer(added('if (a) {', 'b();', 'c();', 'while (d) {', '}'))(comment)).toEqual({ at: 'changed' });
  });

  it('tells lines the diff no longer shows from lines that changed', () => {
    expect(placer(added('open();'))(commentLines(start, on(3)))).toEqual({ at: 'hidden' });
    expect(placer([])(commentLines(start, on(3)))).toEqual({ at: 'hidden' });
  });

  it('reads the side the comment is on', () => {
    const lines = parseDiffLines(['@@ -1,2 +1,2 @@', ' keep();', '-was();', '+is();', ''].join('\n'));
    const old = commentLines(lines, { side: 'old', startLine: 2, endLine: 2 });
    expect(old.snippet).toBe('was();');
    expect(placer(lines)(old)).toEqual({ at: 'here', startLine: 2, endLine: 2 });
    expect(placer(added('keep();', 'was();'))(old)).toEqual({ at: 'hidden' });
    // Put back: an unchanged line, with no place for a comment on the old side.
    expect(placer(parseDiffLines('@@ -1,2 +1,3 @@\n keep();\n was();\n+more();\n'))(old)).toEqual({ at: 'hidden' });
  });

  it('takes a line of code that reads as the mark for hidden lines as it is', () => {
    const lines = added('a();', '[3 lines not shown]');
    expect(placer(lines)(commentLines(lines, on(2)))).toEqual({ at: 'here', startLine: 2, endLine: 2 });
  });

  it('is not put off by a carriage return', () => {
    expect(placer(added('open();\r', 'removeUsers();\r'))(commentLines(start, on(2)))).toMatchObject({ at: 'here' });
  });
});

describe('a range with lines the diff hides', () => {
  const lines = parseDiffLines(['@@ -1,1 +1,2 @@', ' one', '+two', '@@ -5,1 +6,2 @@', ' six', '+seven', ''].join('\n'));

  it('says how many there are', () => {
    expect(commentLines(lines, on(1, 7)).snippet).toBe('one\ntwo\n[3 lines not shown]\nsix\nseven');
  });

  it('is found by the lines it has, shown or not since', () => {
    const comment = commentLines(lines, on(1, 7));
    expect(placer(lines)(comment)).toEqual({ at: 'here', startLine: 1, endLine: 7 });
    expect(placer(added('one', 'two', 'x', 'y', 'z', 'six', 'seven'))(comment)).toEqual({ at: 'here', startLine: 1, endLine: 7 });
    expect(placer(added('one', 'two', 'x', 'y', 'z', 'other', 'seven'))(comment)).toEqual({ at: 'changed' });
  });

  it('is found by its ends when it was saved without saying so', () => {
    expect(placer(lines)({ ...on(1, 7), snippet: 'one\ntwo\nsix\nseven' })).toMatchObject({ at: 'here' });
    expect(placer(lines)({ ...on(1, 7), snippet: 'one\ntwo\nsix\nother' })).toEqual({ at: 'changed' });
  });
});
