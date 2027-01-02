import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window so highlight.js spans survive it.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

import DiffView from './DiffView.svelte';
import { parseDiffLines } from '../lib/diff-parse.js';
import type { DiffLine, Placed, ReviewComment } from '../lib/diff-types.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const lines = parseDiffLines(['@@ -5,2 +5,2 @@', ' keep();', '-oldCall();', '+newCall();', ''].join('\n'));

function comment(side: 'old' | 'new', line: number, body: string): Placed<ReviewComment> {
  const at = { startLine: line, endLine: line };
  return { item: { id: body, filePath: 'f.ts', side, ...at, snippet: '', body, createdAt: 0 }, place: { at: 'here', ...at } };
}

/** A diff of one changed line. Each test gets its own text, since coloured
 *  lines are cached across the file. */
function codeDiff(oldText: string, newText: string) {
  return parseDiffLines(['@@ -1,1 +1,1 @@', `-${oldText}`, `+${newText}`, ''].join('\n'));
}

describe('DiffView side by side', () => {
  it('marks hunk rows so hunk navigation can find them', () => {
    const { container } = render(DiffView, { lines, sideBySide: true });
    expect(container.querySelectorAll('[data-hunk]')).toHaveLength(1);
  });

  it('shows a comment on a removed line that sits beside an added one', () => {
    const comments = [comment('old', 6, 'why remove this?'), comment('new', 6, 'nice')];
    const { container } = render(DiffView, { lines, sideBySide: true, comments });
    const bodies = [...container.querySelectorAll('[data-review-comment]')].map(el => el.textContent);
    expect(bodies.some(t => t?.includes('why remove this?'))).toBe(true);
    expect(bodies.some(t => t?.includes('nice'))).toBe(true);
  });
});

describe('DiffView highlighting', () => {
  it('colours lines as it renders by default', () => {
    const { container } = render(DiffView, { lines: codeDiff('const a = 1;', 'const a = 2;'), filePath: 'src/a.ts' });
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const');
  });

  it('with deferHighlight, draws plain lines first and colours them afterwards', async () => {
    const { container } = render(DiffView, { lines: codeDiff('let b = 1;', 'let b = 2;'), filePath: 'src/b.ts', deferHighlight: true });
    expect(container.querySelector('.hljs-keyword')).toBeNull();
    expect(container).toHaveTextContent('let b = 2;');

    await vi.waitFor(() => expect(container.querySelector('.hljs-keyword')).toHaveTextContent('let'));
    expect(container).toHaveTextContent('let b = 2;');
  });

  it('with deferHighlight, keeps its colours when given the same lines again', async () => {
    const { container, rerender } = render(DiffView, { lines: codeDiff('var c = 1;', 'var c = 2;'), filePath: 'src/c.ts', deferHighlight: true });
    await vi.waitFor(() => expect(container.querySelector('.hljs-keyword')).not.toBeNull());

    await rerender({ lines: codeDiff('var c = 1;', 'var c = 2;') });
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('var');
  });

  it('with deferHighlight, leaves a very long line plain and colours the rest', async () => {
    const long = `const minified = [${'1,'.repeat(1200)}];`;
    const { container } = render(DiffView, { lines: codeDiff('const h = 1;', long), filePath: 'src/h.ts', deferHighlight: true });
    await vi.waitFor(() => expect(container.querySelector('.diff-del .hljs-keyword')).not.toBeNull());
    expect(container.querySelector('.diff-add [class^="hljs-"]')).toBeNull();
    expect(container.querySelector('.diff-add')).toHaveTextContent(long);
  });

  it('with deferHighlight, shows lines coloured so far after each slice', async () => {
    // No idle time to spare: one line a slice.
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0);
      return 1;
    });
    const { container } = render(DiffView, { lines: codeDiff('const i = 1;', 'return i;'), filePath: 'src/i.ts', deferHighlight: true });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    await flush();
    expect(container.querySelector('.diff-del .hljs-keyword')).toHaveTextContent('const');
    expect(container.querySelector('.diff-add .hljs-keyword')).toBeNull();

    await flush();
    expect(container.querySelector('.diff-add .hljs-keyword')).toHaveTextContent('return');
  });

  it('leaves a file with no known language plain', async () => {
    const { container } = render(DiffView, { lines: codeDiff('const d = 1;', 'const d = 2;'), filePath: 'notes', deferHighlight: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector('[class^="hljs-"]')).toBeNull();
  });

  it('shows characters that hide or reorder text as codes, in both views, and marks what changed right', async () => {
    const hidden = codeDiff('allow("ann");', 'allow("ann\u202e");');
    const { container, rerender } = render(DiffView, { lines: hidden, filePath: 'src/h.ts' });
    expect(container).toHaveTextContent('allow("ann<U+202E>");');
    expect(container.textContent).not.toContain('\u202e');
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent).join('')).toBe('<U+202E>');
    await rerender({ sideBySide: true });
    expect(container).toHaveTextContent('allow("ann<U+202E>");');
    await rerender({ lines: codeDiff('ok("👩‍💻");', 'ok("می\u200cخواهم");') });
    expect(container.textContent).toContain('می\u200cخواهم');
  });

  it('keeps markup in a line as text', async () => {
    const text = 'const e = "<img src=x onerror=alert(1)>";';
    const { container } = render(DiffView, { lines: codeDiff('const e = 1;', text), filePath: 'src/e.ts', deferHighlight: true });
    await vi.waitFor(() => expect(container.querySelector('.hljs-keyword')).not.toBeNull());
    expect(container.querySelector('img')).toBeNull();
    expect(container).toHaveTextContent(text);
  });
});

describe('word marks', () => {
  /** A replacement of two lines, each changing one word. */
  const pairs = (unpaired?: true): DiffLine[] => [
    { type: 'hunk', text: '@@ -1,2 +1,2 @@' },
    { type: 'del', text: 'const v0 = f(0);', lineNum: 1, ...(unpaired ? { unpaired } : {}) },
    { type: 'del', text: 'const v1 = f(1);', lineNum: 2, ...(unpaired ? { unpaired } : {}) },
    { type: 'add', text: 'const v0 = g(0);', lineNum: 1, ...(unpaired ? { unpaired } : {}) },
    { type: 'add', text: 'const v1 = g(1);', lineNum: 2, ...(unpaired ? { unpaired } : {}) },
  ];

  const marks = (lines: DiffLine[], sideBySide: boolean) =>
    render(DiffView, { lines, sideBySide, filePath: 'f.ts' }).container.querySelectorAll('mark.diff-mark').length;

  it('marks the changed words between removed and added lines a diff lined up', () => {
    expect(marks(pairs(), false)).toBe(4);
    expect(marks(pairs(), true)).toBe(4);
  });

  it("doesn't pair lines shown as the old text, then the new: their places say nothing", () => {
    expect(marks(pairs(true), false)).toBe(0);
    expect(marks(pairs(true), true)).toBe(0);
  });
});

describe('conflict markers', () => {
  // `git diff HEAD` for a file a rebase of feat onto main stopped on.
  const conflicted = parseDiffLines(['@@ -1,3 +1,7 @@', ' a', '+<<<<<<< HEAD', ' MAIN', '+=======', '+FEAT', '+>>>>>>> 5150b6c (feat change)', ' c', ''].join('\n'));
  const rebase = { kind: 'rebase' as const, branch: 'feat', incoming: 'main', step: 1, total: 1 };
  /** Each marker line: its role, the line as git wrote it (without the
   *  unified view's line number and +), and its label. */
  const shown = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-conflict-marker]')].map((el) => {
      const label = el.querySelector('[data-conflict-side]')?.textContent ?? null;
      const text = el.textContent!.replace(label ?? '', '').replace(/^\s*\d*\s*\+?\s*/, '').replace(/\s+$/, '');
      return [el.getAttribute('data-conflict-marker'), text, label];
    });

  for (const sideBySide of [false, true]) {
    it(`shows git's markers in amber with each side named (${sideBySide ? 'side by side' : 'unified'})`, () => {
      const { container } = render(DiffView, { lines: conflicted, sideBySide, filePath: 'f.txt', conflict: { operation: rebase } });
      expect(shown(container)).toEqual([
        ['ours', '<<<<<<< HEAD', "↓ main, the branch you're rebasing onto"],
        ['separator', '=======', null],
        ['theirs', '>>>>>>> 5150b6c (feat change)', '↑ your commit'],
      ]);
      for (const el of container.querySelectorAll('[data-conflict-marker]')) expect(el).toHaveClass('text-amber-300');
      // The lines between them are the file's own: still green.
      expect([...container.querySelectorAll('.diff-add')].some((el) => el.textContent?.includes('FEAT'))).toBe(true);
    });

    it(`shows them as ordinary added lines in a file that isn't in conflict (${sideBySide ? 'side by side' : 'unified'})`, () => {
      const { container } = render(DiffView, { lines: conflicted, sideBySide, filePath: 'f.txt' });
      expect(container.querySelector('[data-conflict-marker]')).toBeNull();
      expect(container.textContent).not.toContain('rebasing onto');
    });
  }

  it("keeps git's own words when nothing is under way", () => {
    const { container } = render(DiffView, { lines: conflicted, filePath: 'f.txt', conflict: {} });
    expect(shown(container)[0]).toEqual(['ours', '<<<<<<< HEAD', null]);
  });
});

describe('DiffView from the keyboard', () => {
  const two = parseDiffLines(['@@ -5,3 +5,3 @@', ' keep();', '-oldCall();', '+newCall();', ' last();', '@@ -50,1 +50,1 @@', ' other();', ''].join('\n'));
  const at = (el: Element | null) => [el?.getAttribute('data-side'), el?.getAttribute('data-line')].join(' ');
  const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });

  for (const sideBySide of [false, true]) {
    it(`is one Tab stop, and the arrow keys walk its lines (${sideBySide ? 'side by side' : 'unified'})`, async () => {
      const { container } = render(DiffView, { lines: two, sideBySide, filePath: 'f.ts', onAddComment: vi.fn() });
      const stops = () => [...container.querySelectorAll<HTMLElement>('.diff-add-comment')].filter((b) => b.tabIndex === 0);
      expect(stops().map(at)).toEqual(['new 5']);

      stops()[0].focus();
      const walked = [];
      for (let i = 0; i < (sideBySide ? 3 : 4); i++) {
        await press('ArrowDown');
        walked.push(at(document.activeElement));
      }
      expect(walked).toEqual(sideBySide ? ['new 6', 'new 7', 'new 50'] : ['old 6', 'new 6', 'new 7', 'new 50']);
      expect(stops()).toEqual([document.activeElement]);
      await press('Home');
      expect(at(document.activeElement)).toBe('new 5');
      await press('End');
      expect(at(document.activeElement)).toBe('new 50');
    });
  }

  it('names each line by its side and its code, and says how to pick several once', () => {
    const names = (container: HTMLElement) => [...container.querySelectorAll('.diff-add-comment')].map((b) => b.getAttribute('aria-label'));
    const { container } = render(DiffView, { lines: two, onAddComment: vi.fn() });
    expect(names(container)).toEqual([
      'Comment on line 5: keep();', 'Comment on removed line 6: oldCall();', 'Comment on added line 6: newCall();',
      'Comment on line 7: last();', 'Comment on line 50: other();',
    ]);
    expect(screen.getByRole('group', { name: 'Lines of the diff' })).toHaveAttribute('aria-description', expect.stringContaining('hold Shift'));
    // A title on the button itself would be read out after every line's name.
    expect(container.querySelector('.diff-add-comment[title]')).toBeNull();
    expect(container.querySelector('.diff-add-comment')!.closest('[title]')).toHaveAttribute('title', expect.stringContaining('hold Shift'));
    cleanup();

    // Side by side a replaced line has one button, for both of them.
    expect(names(render(DiffView, { lines: two, sideBySide: true, onAddComment: vi.fn() }).container)[1])
      .toBe('Comment on added line 6: newCall();, was: oldCall();');
    cleanup();

    const long = parseDiffLines(['@@ -1,0 +1,2 @@', `+\t${'x'.repeat(200)}`, '+', ''].join('\n'));
    expect(names(render(DiffView, { lines: long, onAddComment: vi.fn() }).container))
      .toEqual([`Comment on added line 1: ${'x'.repeat(80)}…`, 'Comment on added line 2: blank']);
  });

  it('has no such group where lines take no comments', () => {
    render(DiffView, { lines: two });
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('leaves Page Down to scroll the diff', () => {
    const { container } = render(DiffView, { lines: two, onAddComment: vi.fn() });
    container.querySelector<HTMLElement>('.diff-add-comment')!.focus();
    // False when a handler took the key.
    return expect(press('PageDown')).resolves.toBe(true);
  });

  it('comments on the lines picked with Shift and the arrow keys', async () => {
    const onAddComment = vi.fn();
    const { container } = render(DiffView, { lines: two, onAddComment });
    container.querySelector<HTMLElement>('.diff-add-comment')!.focus();
    await press('ArrowDown', { shiftKey: true });
    await press('ArrowDown', { shiftKey: true });
    // Past the removed line, which is on the other side.
    expect(at(document.activeElement)).toBe('new 7');
    await press('ArrowUp', { shiftKey: true });
    await fireEvent.click(document.activeElement!);
    expect(onAddComment).toHaveBeenLastCalledWith(expect.objectContaining({ range: expect.objectContaining({ side: 'new', startLine: 5, endLine: 6 }) as unknown }));

    // Moving on without Shift lets them go.
    await press('ArrowDown', { shiftKey: true });
    await press('ArrowUp');
    await fireEvent.click(document.activeElement!);
    expect(onAddComment).toHaveBeenLastCalledWith(expect.objectContaining({ range: undefined }));
  });

  it('lets the picked lines go when an edit puts other code there', async () => {
    const onAddComment = vi.fn();
    const { container, rerender } = render(DiffView, { lines: two, filePath: 'f.ts', onAddComment });
    container.querySelector<HTMLElement>('.diff-add-comment')!.focus();
    await press('ArrowDown', { shiftKey: true });
    // The same diff, read again, keeps them.
    await rerender({ lines: two.map((l) => ({ ...l })) });
    await fireEvent.click(document.activeElement!);
    expect(onAddComment).toHaveBeenLastCalledWith(expect.objectContaining({ range: expect.anything() as unknown }));

    await press('ArrowDown', { shiftKey: true });
    await rerender({ lines: two.map((l) => ({ ...l, text: `${l.text} // moved` })) });
    await fireEvent.click(document.activeElement!);
    expect(onAddComment).toHaveBeenLastCalledWith(expect.objectContaining({ range: undefined }));
  });

  it('keeps the keyboard on its line when the view changes', async () => {
    const { container, rerender } = render(DiffView, { lines: two, filePath: 'f.ts', onAddComment: vi.fn() });
    container.querySelector<HTMLElement>('.diff-add-comment[data-line="7"]')!.focus();
    await rerender({ sideBySide: true });
    await vi.waitFor(() => expect(at(document.activeElement)).toBe('new 7'));
  });

  it('starts at the top of another file', async () => {
    const { container, rerender } = render(DiffView, { lines: two, filePath: 'f.ts', onAddComment: vi.fn() });
    const last = container.querySelector<HTMLElement>('.diff-add-comment[data-line="50"]')!;
    last.focus();
    last.blur();
    await rerender({ filePath: 'g.ts', lines: [...two] });
    expect(at(container.querySelector('.diff-add-comment[tabindex="0"]'))).toBe('new 5');
  });
});
