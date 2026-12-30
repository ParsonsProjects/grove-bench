import { describe, it, expect } from 'vitest';
import { diffNotes } from './diff-notes.js';
import { parseDiffLines } from './diff-parse.js';

const notes = (...body: string[]) => {
  const patch = ['diff --git a/f b/f', ...body, ''].join('\n');
  return diffNotes(patch, parseDiffLines(patch)).map((n) => n.text);
};
const NO_NEWLINE = '\\ No newline at end of file';

describe('diffNotes', () => {
  it('has nothing to say about an ordinary change', () => {
    expect(notes('--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' a', '-b', '+c')).toEqual([]);
    expect(notes('--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' a\r', '-b\r', '+c\r')).toEqual([]);
    expect(notes('--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', '-b', '+c', ' last', NO_NEWLINE)).toEqual([]);
    expect(notes('--- /dev/null', '+++ b/f', '@@ -0,0 +1 @@', '+all of it', NO_NEWLINE)).toEqual([]);
    expect(notes('--- a/f', '+++ /dev/null', '@@ -1 +0,0 @@', '-all of it', NO_NEWLINE)).toEqual([]);
  });

  it('says when only line endings changed, and which way', () => {
    expect(notes('@@ -1,2 +1,2 @@', '-a\r', '-b\r', '+a', '+b')).toEqual(['Only the line endings changed, from CRLF to LF.']);
    expect(notes('@@ -1,3 +1,3 @@', '-a', '+a\r', ' b', '-c', '+c\r')).toEqual(['Only the line endings changed, from LF to CRLF.']);
  });

  it('counts the lines with only a new ending among other changes', () => {
    expect(notes('@@ -1,3 +1,4 @@', '-a\r', '-b\r', '-c\r', '+a', '+new', '+B', '+c')).toEqual(['2 lines changed only their line ending, from CRLF to LF.']);
    // Swapped as well, so not only that.
    expect(notes('@@ -1,2 +1,2 @@', '-a\r', '-b\r', '+b', '+a')).toEqual(['1 line changed only its line ending, from CRLF to LF.']);
  });

  it('says when the newline at the end of the file came or went', () => {
    expect(notes('@@ -1 +1 @@', '-a', NO_NEWLINE, '+a')).toEqual(['Only the end of the file changed: its last line now has a newline after it.']);
    expect(notes('@@ -1 +1 @@', '-a', '+a', NO_NEWLINE)).toEqual(['Only the end of the file changed: its last line no longer has a newline after it.']);
    expect(notes('@@ -1 +1 @@', '-a', '+b', NO_NEWLINE)).toEqual(['The last line no longer has a newline after it.']);
    expect(notes('@@ -1,2 +1,2 @@', '-a\r', '-b', NO_NEWLINE, '+a', '+b')).toEqual([
      'Only the line endings changed, from CRLF to LF.', 'The last line now has a newline after it.',
    ]);
  });

  it("says when a file's mode changed, alone or with its text", () => {
    expect(notes('old mode 100644', 'new mode 100755')).toEqual(["Only the file's mode changed, from 100644 to 100755: it can now be run as a program."]);
    expect(notes('old mode 100755', 'new mode 100644', '--- a/f', '+++ b/f', '@@ -1 +1 @@', '-a', '+b'))
      .toEqual(["The file's mode changed too, from 100755 to 100644: it can no longer be run as a program."]);
    // The file's own text, not git's.
    expect(notes('--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', ' old mode 100644', '-new mode 100755', '+new mode 100644')).toEqual([]);
  });

  it('warns of characters that hide or reorder text', () => {
    const patch = '@@ -1 +1 @@\n-a\n+if (admin\u200b) \u202e{\n';
    expect(diffNotes(patch, parseDiffLines(patch))).toEqual([{ tone: 'warning', text: expect.stringContaining('<U+202E>') as string }]);
  });
});
