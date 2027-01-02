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
    expect(placer([])(commentLines(start, on(3)))).toEqual({ at: 'hidden' });
    // An unchanged line, out of the diff with the change beside it.
    const unchanged = commentLines(parseDiffLines('@@ -1,2 +1,3 @@\n keep();\n+more();\n last();\n'), on(3));
    const now = placer(parseDiffLines('@@ -40,1 +40,2 @@\n far();\n+other();\n'));
    expect(now(unchanged)).toEqual({ at: 'hidden' });
    // An added one leaves the diff when it's committed or staged too.
    expect(now(commentLines(start, on(3)))).toEqual({ at: 'hidden' });
  });

  it('asks the file, once it is read, whether lines the diff no longer shows are still there', () => {
    const comment = commentLines(start, on(3));
    const diff = parseDiffLines('@@ -40,1 +40,2 @@\n far();\n+other();\n');
    expect(placer(diff, ['open();', 'removeUsers();', 'return x;\r', 'close();'])(comment)).toEqual({ at: 'hidden' });
    expect(placer(diff, ['open();', 'removeUsers();', 'close();'])(comment)).toEqual({ at: 'changed' });
  });

  it('knows lines by what is around them in the file, when the diff has others at their number', () => {
    const comment = commentLines(start, on(3));
    const diff = parseDiffLines('@@ -1,1 +1,4 @@\n+a();\n+b();\n+c();\n open();\n');
    expect(placer(diff)(comment)).toEqual({ at: 'changed' });
    expect(placer(diff, ['a();', 'b();', 'c();', 'open();', 'removeUsers();', 'return x;', 'close();'])(comment)).toEqual({ at: 'hidden' });
    // Rewritten, with the same in other code.
    expect(placer(diff, ['a();', 'b();', 'c();', 'open();', 'removeUsers();', 'return y;', 'close();', 'more();', 'return x;'])(comment)).toEqual({ at: 'changed' });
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

describe('a comment whose lines are found elsewhere', () => {
  const diff = (...lines: string[]) => parseDiffLines([...lines, ''].join('\n'));
  const before = diff('@@ -10,4 +10,5 @@', ' function load() {', '   const u = get();', '-  if (!u) throw e;', '+  if (!u)', '+    return null;', ' }');

  it('is not on other code that says the same', () => {
    const now = placer(diff(
      '@@ -10,4 +10,4 @@', ' function load() {', '   const u = get();', '-  if (!u) throw e;', '+  if (!u) throw new NotFound();', ' }',
      '@@ -40,2 +40,4 @@', ' function parse() {', '+  if (bad)', '+    return null;', ' }',
    ));
    expect(now(commentLines(before, on(13)))).toEqual({ at: 'changed' });
  });

  it('is not on other code that says the same, now on the same line', () => {
    const now = placer(diff('@@ -10,4 +10,5 @@', ' function load() {', '   const u = get();', '-  if (!u) throw e;', '+  if (u.old)', '+    return null;', '+  use(u);', ' }'));
    const was = diff('@@ -10,2 +10,5 @@', '+function parse() {', '+  const p = read();', '+  if (!p)', '+    return null;', '+  more();', ' }');
    expect(now(commentLines(was, on(13)))).toEqual({ at: 'changed' });
    // One of its neighbours is enough to know it by.
    expect(placer(diff('@@ -10,2 +10,5 @@', '+function parse() {', '+  const p = read();', '+  if (p === null)', '+    return null;', '+  more();', ' }'))(commentLines(was, on(13))))
      .toEqual({ at: 'here', startLine: 13, endLine: 13 });
  });

  it('is where it was when nothing around it says where that is', () => {
    const lines = diff('@@ -1,3 +1,2 @@', ' {', '-was();', ' }');
    expect(placer(lines)(commentLines(lines, { side: 'old', startLine: 2, endLine: 2 }))).toEqual({ at: 'here', startLine: 2, endLine: 2 });
  });

  it('is when code came in or went above it, right above it too', () => {
    const comment = commentLines(before, on(13));
    const further = diff('@@ -10,4 +10,6 @@', ' function load() {', '+  log();', '   const u = get();', '-  if (!u) throw e;', '+  if (!u)', '+    return null;', ' }');
    expect(placer(further)(comment)).toEqual({ at: 'here', startLine: 14, endLine: 14 });
    const rightAbove = diff('@@ -10,4 +10,6 @@', ' function load() {', '   const u = get();', '-  if (!u) throw e;', '+  if (!u)', '+    // none', '+    return null;', ' }');
    expect(placer(rightAbove)(comment)).toEqual({ at: 'here', startLine: 14, endLine: 14 });
    const fewer = diff('@@ -10,4 +10,4 @@', ' function load() {', '-  const u = get();', '-  if (!u) throw e;', '+  if (!u)', '+    return null;', ' }');
    expect(placer(fewer)(comment)).toEqual({ at: 'here', startLine: 12, endLine: 12 });
  });

  it('is at the start and the end of a file', () => {
    const file = added('first();', '', 'last();');
    const above = placer(added('// new', 'first();', '', 'last();'));
    expect(above(commentLines(file, on(1)))).toEqual({ at: 'here', startLine: 2, endLine: 2 });
    expect(above(commentLines(file, on(1, 3)))).toEqual({ at: 'here', startLine: 2, endLine: 4 });
    expect(above(commentLines(file, on(3)))).toEqual({ at: 'here', startLine: 4, endLine: 4 });
    const between = placer(added('first();', '', '// new', 'last();'));
    expect(between(commentLines(file, on(3)))).toEqual({ at: 'here', startLine: 4, endLine: 4 });
    expect(placer(added('// new', 'only();'))(commentLines(added('only();'), on(1)))).toEqual({ at: 'here', startLine: 2, endLine: 2 });
  });

  it('is at the edge of a hunk, where the lines beyond are hidden', () => {
    const file = diff('@@ -20,3 +20,4 @@', ' one();', '+two();', ' three();', ' four();');
    const now = placer(diff('@@ -20,3 +20,6 @@', '+zero();', ' one();', '+two();', ' three();', '+half();', ' four();'));
    expect(now(commentLines(file, on(20)))).toEqual({ at: 'here', startLine: 21, endLine: 21 });
    expect(now(commentLines(file, on(23)))).toEqual({ at: 'here', startLine: 25, endLine: 25 });
  });

  it('stays where it is, but is not looked for, when it was saved without what was around it', () => {
    const { around: _none, ...saved } = commentLines(before, on(13));
    expect(placer(before)(saved)).toEqual({ at: 'here', startLine: 13, endLine: 13 });
    expect(placer(added('return null;', ...Array.from({ length: 20 }, (_, i) => `x${i}`)))(saved)).toEqual({ at: 'changed' });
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
