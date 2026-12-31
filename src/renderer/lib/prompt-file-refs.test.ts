import { describe, it, expect, vi } from 'vitest';
import { extractAtRefs, buildRefTags, buildOutgoingMessage } from './prompt-file-refs.js';
import { attachedFilesFromSent, buildContentBlock } from '../../shared/prompt-text.js';

describe('extractAtRefs()', () => {
  it('extracts a single file reference', () => {
    expect(extractAtRefs('look at @src/main/ipc.ts please')).toEqual(['src/main/ipc.ts']);
  });

  it('extracts multiple references', () => {
    expect(extractAtRefs('@a.ts and @b/c.svelte')).toEqual(['a.ts', 'b/c.svelte']);
  });

  it('keeps the trailing slash that marks a folder', () => {
    expect(extractAtRefs('summarize @src/renderer/')).toEqual(['src/renderer/']);
  });

  it('returns empty for text without references', () => {
    expect(extractAtRefs('no refs here')).toEqual([]);
  });

  it('keeps characters real file names use', () => {
    expect(extractAtRefs('@src/routes/+page.svelte @pages/[id].tsx @app/(site)/page.tsx')).toEqual([
      'src/routes/+page.svelte', 'pages/[id].tsx', 'app/(site)/page.tsx',
    ]);
    expect(extractAtRefs('@café.ts and @node_modules/@types/node/')).toEqual(['café.ts', 'node_modules/@types/node/']);
  });

  it('drops sentence punctuation and closing brackets after a reference', () => {
    expect(extractAtRefs('Fix @src/a.ts, then @b.ts.')).toEqual(['src/a.ts', 'b.ts']);
    expect(extractAtRefs('(see @src/a.ts) or `@b.ts`')).toEqual(['src/a.ts', 'b.ts']);
    expect(extractAtRefs('an @ alone, or @.')).toEqual([]);
  });

  it('stops at whitespace (paths with spaces are not supported)', () => {
    expect(extractAtRefs('@my file.ts')).toEqual(['my']);
  });
});

describe('extractAtRefs() on pasted code', () => {
  it('ends a name at a character no Windows name has', () => {
    expect(extractAtRefs('@app.route("/api") <button @click="save">')).toEqual(['app.route(', 'click=']);
    expect(extractAtRefs('see @src/a.ts:12, or @src/b.ts|x')).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('keeps a drive, and leaves out an alias', () => {
    expect(extractAtRefs('@C:\\wt\\a.ts')).toEqual(['C:\\wt\\a.ts']);
    expect(extractAtRefs('import { cn } from "@/lib/utils"')).toEqual([]);
  });
});

describe('buildRefTags()', () => {
  it('leaves out a reference that names nothing in the project', async () => {
    const readFile = vi.fn(async (p: string) => (p === 'a.ts' ? 'x' : null));
    expect(await buildRefTags(['Override', 'a.ts'], readFile)).toEqual(['<file path="a.ts" length="1">\nx\n</file>']);
  });

  it('keeps an attached file of the same name apart from one that names nothing', async () => {
    const [tag] = await buildRefTags(['notes.md'], async () => null, ['notes.md']);
    const sent = buildOutgoingMessage([buildContentBlock('file', 'notes.md', 'steps'), tag], 'see @notes.md');
    expect(attachedFilesFromSent(sent).files).toEqual([{ path: 'notes.md', content: 'steps' }]);
  });

  it('wraps file content in a <file> tag with the path', async () => {
    const readFile = vi.fn().mockResolvedValue('const x = 1;');
    const tags = await buildRefTags(['src/a.ts'], readFile);
    expect(readFile).toHaveBeenCalledWith('src/a.ts');
    expect(tags).toEqual(['<file path="src/a.ts" length="12">\nconst x = 1;\n</file>']);
  });

  it('uses a <folder> tag for refs ending in a slash', async () => {
    const readFile = vi.fn().mockResolvedValue('a.ts\nb.ts');
    const tags = await buildRefTags(['src/'], readFile);
    expect(tags).toEqual(['<folder path="src/" length="9">\na.ts\nb.ts\n</folder>']);
  });

  it('marks unreadable refs instead of dropping them', async () => {
    const readFile = vi.fn().mockRejectedValue(new Error('ENOENT'));
    const tags = await buildRefTags(['missing.ts'], readFile);
    expect(tags).toEqual(['<file path="missing.ts" length="16">\n(could not read)\n</file>']);
  });

  it('preserves ref order across mixed successes and failures', async () => {
    const readFile = vi.fn(async (p: string) => {
      if (p === 'bad.ts') throw new Error('ENOENT');
      return `content of ${p}`;
    });
    const tags = await buildRefTags(['a.ts', 'bad.ts', 'c.ts'], readFile);
    expect(tags[0]).toContain('content of a.ts');
    expect(tags[1]).toContain('(could not read)');
    expect(tags[2]).toContain('content of c.ts');
  });
});

describe('buildOutgoingMessage()', () => {
  it('prefixes tags before the user text, separated by a blank line', () => {
    const out = buildOutgoingMessage(['<file path="a.ts">\nx\n</file>'], 'explain @a.ts');
    expect(out).toBe('<file path="a.ts">\nx\n</file>\n\nexplain @a.ts');
  });

  it('returns the text unchanged when there are no tags', () => {
    expect(buildOutgoingMessage([], 'hello')).toBe('hello');
  });

  it('is just the tags when nothing was typed', () => {
    expect(buildOutgoingMessage(['<file path="a.ts">\nx\n</file>'], '')).toBe('<file path="a.ts">\nx\n</file>');
  });
});

// End-to-end shape: what the LLM receives for a prompt with an @-reference.
describe('@ file inclusion pipeline', () => {
  it('produces an outgoing message containing the referenced file content', async () => {
    const text = 'what does @src/util.ts do?';
    const readFile = vi.fn().mockResolvedValue('export const answer = 42;');

    const tags = await buildRefTags(extractAtRefs(text), readFile);
    const outgoing = buildOutgoingMessage(tags, text);

    expect(outgoing).toBe(
      '<file path="src/util.ts" length="25">\nexport const answer = 42;\n</file>\n\nwhat does @src/util.ts do?',
    );
  });
});
