import { describe, it, expect } from 'vitest';
import { atRef, attachedFilesFromSent, buildContentBlock, cutSentBlocks, cutWhole, displayTextFromSent, extractAtRefs, mergeSent, parseSentPrompt, stripFileContext, userEventParts, userEventText } from './prompt-text.js';

/** Half of a character that takes two. */
const HALF = /\p{Surrogate}/u;

describe('parseSentPrompt', () => {
  it('reads past a closing tag inside the file content, using its length', () => {
    const xml = '<root>\n</file>\n<secret>REST OF FILE</secret>\n</root>';
    const sent = `${buildContentBlock('file', 'docs/manifest.xml', xml)}\n${buildContentBlock('folder', 'src/', 'a.ts')}\n\nplease fix @docs/manifest.xml`;
    expect(parseSentPrompt(sent)).toEqual({ paths: ['docs/manifest.xml', 'src/'], typed: 'please fix @docs/manifest.xml' });
  });

  it('falls back to the first closing tag when the length does not line up', () => {
    const sent = '<file path="a.ts" length="999">\nx\n</file>\n\ntyped';
    expect(parseSentPrompt(sent)).toEqual({ paths: ['a.ts'], typed: 'typed' });
  });

  it('splits leading file and folder blocks from the typed text', () => {
    const sent = '<file path="a.ts">\nconst a = 1;\n\n</file>\n<folder path="src/">\n(could not read)\n</folder>\n\nfix the parser';
    expect(parseSentPrompt(sent)).toEqual({ paths: ['a.ts', 'src/'], typed: 'fix the parser' });
  });

  it('handles empty blocks and a message with no typed text', () => {
    expect(parseSentPrompt('<file path="a.ts">\n\n</file>\n\n')).toEqual({ paths: ['a.ts'], typed: '' });
  });

  it('leaves text without leading blocks untouched', () => {
    expect(parseSentPrompt('fix <file path="a.ts"> handling')).toEqual({ paths: [], typed: 'fix <file path="a.ts"> handling' });
    expect(parseSentPrompt('plain prompt')).toEqual({ paths: [], typed: 'plain prompt' });
  });
});

describe('atRef', () => {
  it('reads back as the path, in quotes only when it has to be', () => {
    for (const path of ['src/a.ts', 'src/', 'app/(site)/[id].tsx', 'node_modules/@types/node/', '@types/a.ts', '.github/x.yml', '.env']) {
      expect(atRef(path)).toBe(`@${path}`);
    }
    for (const path of ['My Docs/a.txt', 'My Docs/', 'docs/LICENSE(MIT)', 'notes!', "it's/a b.md", 'a @b/c d.ts']) {
      expect(atRef(path)).toBe(`@"${path}"`);
      expect(extractAtRefs(`see ${atRef(path)}, then ${atRef(path)}.`)).toEqual([path, path]);
    }
  });

  it('leaves the file it names out of what was attached', () => {
    const sent = `${buildContentBlock('file', 'My Docs/a.txt', 'x')}\n\nsee @"My Docs/a.txt"`;
    expect(attachedFilesFromSent(sent)).toEqual({ files: [], typed: 'see @"My Docs/a.txt"' });
  });
});

describe('cutWhole', () => {
  it('never leaves half a character', () => {
    expect(cutWhole('ab😀c', 3)).toBe('ab');
    expect(cutWhole('ab😀c', 4)).toBe('ab😀');
    expect(cutWhole('abc', 2)).toBe('ab');
    expect(cutWhole('abc', 9)).toBe('abc');
  });

  it('keeps what a cut file is', () => {
    const { blocks } = cutSentBlocks(`${buildContentBlock('file', 'PR #7: Fix it', 'x'.repeat(50), { attached: true, ref: 'pr:/r#7' })}\n\nsee @a`, 20, 'how');
    expect(blocks).toMatch(/^<file path="PR #7: Fix it" length="\d+" attached="true" ref="pr:\/r#7">\n/);
  });

  it('is how a file attached to a message is cut', () => {
    for (const max of [40, 41]) expect(cutSentBlocks(buildContentBlock('file', 'a.txt', '😀'.repeat(50)), max, 'how').blocks).not.toMatch(HALF);
  });
});

describe('stripFileContext', () => {
  it('returns only the typed text', () => {
    expect(stripFileContext('<file path="a.ts">\nx\n</file>\n<file path="b.ts">\ny\n</file>\n\nfix it')).toBe('fix it');
    expect(stripFileContext('plain prompt')).toBe('plain prompt');
  });
});

describe('displayTextFromSent', () => {
  it('drops blocks for @-references, which stay in the text', () => {
    expect(displayTextFromSent('<file path="src/a.ts">\nx\n</file>\n<folder path="lib/">\ny\n</folder>\n\nexplain @src/a.ts and @lib/'))
      .toBe('explain @src/a.ts and @lib/');
  });

  it('labels attached files the way the prompt editor did', () => {
    expect(displayTextFromSent('<file path="a.ts">\nx\n</file>\n<file path="b.ts">\ny\n</file>\n\nfix these'))
      .toBe('[a.ts, b.ts] fix these');
  });

  it('labels only the attachments when both kinds are present', () => {
    // Attachments come first, then @-references, as the editor builds them.
    expect(displayTextFromSent('<file path="notes.md">\nn\n</file>\n<file path="src/a.ts">\nx\n</file>\n\nfollow notes for @src/a.ts'))
      .toBe('[notes.md] follow notes for @src/a.ts');
  });

  it('does not treat a longer @-reference as a match for an attachment', () => {
    expect(displayTextFromSent('<file path="a.ts">\nx\n</file>\n\ncompare with @a.tsx'))
      .toBe('[a.ts] compare with @a.tsx');
  });

  it('returns plain messages unchanged', () => {
    expect(displayTextFromSent('fix the bug')).toBe('fix the bug');
  });
});

describe('attachedFilesFromSent', () => {
  it('returns attached files with their content, leaving @-references in the text', () => {
    const sent = `${buildContentBlock('file', 'notes.md', 'see </file> here')}\n${buildContentBlock('file', 'src/a.ts', 'const a = 1;')}\n\nfollow the notes for @src/a.ts`;
    expect(attachedFilesFromSent(sent)).toEqual({
      files: [{ path: 'notes.md', content: 'see </file> here' }],
      typed: 'follow the notes for @src/a.ts',
    });
  });

  it('reads the content of blocks sent before `length` was added', () => {
    expect(attachedFilesFromSent('<file path="a.ts">\nold\n</file>\n\ntyped')).toEqual({
      files: [{ path: 'a.ts', content: 'old' }],
      typed: 'typed',
    });
  });

  it('keeps an attached file that has the same name as an @-reference', () => {
    const sent = `${buildContentBlock('file', 'README.md', 'dropped copy')}\n${buildContentBlock('file', 'README.md', 'worktree copy')}\n\ncompare with @README.md`;
    expect(attachedFilesFromSent(sent).files).toEqual([{ path: 'README.md', content: 'dropped copy' }]);
  });

  it('takes one block off per @-reference, repeated references included', () => {
    const sent = `${buildContentBlock('file', 'a.ts', '1')}\n${buildContentBlock('file', 'a.ts', '1')}\n\n@a.ts and again @a.ts`;
    expect(attachedFilesFromSent(sent).files).toEqual([]);
  });

  it('still takes @-reference blocks off when one reference has no block', () => {
    // Messages from before unreadable references got a "(could not read)" block.
    const sent = `${buildContentBlock('file', 'notes.md', 'n')}\n${buildContentBlock('file', 'src/a.ts', 'a')}\n\n@src/a.ts and @missing.ts`;
    expect(attachedFilesFromSent(sent).files).toEqual([{ path: 'notes.md', content: 'n' }]);
  });

  it('reads a message older versions saved with a quote in a path', () => {
    const typed = 'Why does @app.route("/api") 404 in @src/a.ts:12?';
    const sent = `<file path="app.route("/api" length="16">\n(could not read)\n</file>\n<file path="src/a.ts:12" length="16">\n(could not read)\n</file>\n\n${typed}`;
    expect(attachedFilesFromSent(sent)).toEqual({ files: [], typed });
    expect(attachedFilesFromSent(`${buildContentBlock('file', 'notes.md', 'n')}\n${sent}`)).toEqual({ files: [{ path: 'notes.md', content: 'n' }], typed });
  });

  it('keeps an attached file the text names with an @ that has no block', () => {
    const attached = buildContentBlock('file', 'notes.txt', 'mine', { attached: true });
    const mine = [{ path: 'notes.txt', content: 'mine' }];
    // A new thread's first message, a merged queue, a comment on a passage.
    for (const typed of ['read @notes.txt', 'read this\n\nthen compare @notes.txt with b', 'why?\n\n> see @notes.txt\n\nThis one']) {
      expect(attachedFilesFromSent(`${attached}\n\n${typed}`)).toEqual({ files: mine, typed });
    }
    const ref = buildContentBlock('file', 'notes.txt', "the project's");
    expect(attachedFilesFromSent(`${attached}\n${ref}\n\nread @notes.txt`).files).toEqual(mine);
  });

  it('ends the blocks at one with no length, pasted under those that have one', () => {
    const typed = '<file path="src/a.ts">\ncode\n</file>\n\nwhat is wrong here?';
    expect(attachedFilesFromSent(`${buildContentBlock('file', 'notes.md', 'n', { attached: true })}\n\n${typed}`))
      .toEqual({ files: [{ path: 'notes.md', content: 'n' }], typed });
  });

  it('leaves typed text that only looks like a block', () => {
    const typed = '<file path="a" kind="b">\nx\n</file>';
    expect(attachedFilesFromSent(typed)).toEqual({ files: [], typed });
  });

  it('returns no files for a plain prompt', () => {
    expect(attachedFilesFromSent('plain prompt')).toEqual({ files: [], typed: 'plain prompt' });
  });
});

describe('displayTextFromSent with images', () => {
  it('lists attached files, then images, before the typed text', () => {
    const sent = `${buildContentBlock('file', 'a.ts', 'x')}\n\nfix it`;
    expect(displayTextFromSent(sent, [{ name: 'shot.png' }, {}])).toBe('[a.ts, shot.png] fix it');
  });
});

describe('userEventText', () => {
  it('lists text files, then images, then other files before the typed text', () => {
    const sent = `${buildContentBlock('file', 'a.ts', 'x')}\n\nfix it`;
    expect(userEventText({
      text: sent,
      images: [{ name: 'shot.png' }],
      files: [{ name: 'spec.pdf' }],
    })).toBe('[a.ts, shot.png, spec.pdf] fix it');
  });

  it('is just the label for an image sent with nothing typed', () => {
    expect(userEventText({ text: '', images: [{ name: 'shot.png' }] })).toBe('[shot.png]');
  });
});

describe('userEventParts', () => {
  it('splits a message into what was typed and the names of what was attached', () => {
    const sent = `${buildContentBlock('file', 'a.ts', 'x')}\n\n  fix it`;
    expect(userEventParts({ text: sent, images: [{ name: 'shot.png' }, {}], files: [{ name: 'spec.pdf' }] }))
      .toEqual({ typed: '  fix it', names: ['a.ts', 'shot.png', 'spec.pdf'] });
  });
});

describe('mergeSent', () => {
  const notes = buildContentBlock('file', 'notes.txt', 'mine', { attached: true });

  it('keeps a file attached to one that another names with an @', () => {
    const merged = mergeSent([`${notes}\n\nread this`, 'then compare @notes.txt with b']);
    expect(attachedFilesFromSent(merged).files).toEqual([{ path: 'notes.txt', content: 'mine' }]);
  });

  it('marks the attached files of messages from before the mark', () => {
    const old = `${buildContentBlock('file', 'notes.txt', 'mine')}\n${buildContentBlock('file', 'src/a.ts', 'x')}\n\nsee @src/a.ts`;
    expect(mergeSent([old, 'and @notes.txt'])).toBe(`${notes}\n${buildContentBlock('file', 'src/a.ts', 'x')}\n\nsee @src/a.ts\n\nand @notes.txt`);
  });

  it('leaves what was typed where it was, though it looks like a block', () => {
    const pasted = '<file path="src/a.ts">\n\ncode\n</file>\n\n\nwhat is wrong here?';
    expect(mergeSent(['first', pasted])).toBe(`first\n\n${pasted}`);
    const sized = `${buildContentBlock('file', 'src/a.ts', 'x')}\nis this right?`;
    expect(mergeSent(['first', `${notes}\n\n${sized}`], ['first', sized])).toBe(`${notes}\n\nfirst\n\n${sized}`);
  });

  it('keeps what an attached pull request is known by', () => {
    const pr = buildContentBlock('file', 'PR #7: Fix it', 'the note', { attached: true, ref: 'pr:C:/app#7' });
    expect(attachedFilesFromSent(mergeSent(['first', `${pr}\n\nsecond`]))).toEqual({
      files: [{ path: 'PR #7: Fix it', content: 'the note', ref: 'pr:C:/app#7' }],
      typed: 'first\n\nsecond',
    });
  });
});
