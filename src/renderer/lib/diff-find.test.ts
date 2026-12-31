import { describe, it, expect, afterEach, vi } from 'vitest';
import { DiffFinder, MAX_PAINTED, findInCode, rangesOf, type Found } from './diff-find.js';

function lines(...html: string[]): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html.map((h) => `<div><b>12</b><span data-code>${h}</span></div>`).join('');
  document.body.append(root);
  return root;
}
const texts = (matches: Parameters<typeof rangesOf>[0]) => rangesOf(matches).map((r) => r.toString());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('findInCode', () => {
  it('finds text in any case, also across the coloured parts of a line, but not in line numbers', () => {
    const root = lines('<i>const</i> user<i>Name</i> = 12', 'USERNAME', 'nothing');
    expect(texts(findInCode(root, 'username'))).toEqual(['userName', 'USERNAME']);
    expect(texts(findInCode(root, '12'))).toEqual(['12']);
    expect(findInCode(root, '')).toEqual([]);
  });

  it('finds each one in a line, and takes the text as it is, not as a pattern', () => {
    const root = lines('a<i>.b</i>(a.b) axb', '[x-y] /* \\d */');
    expect(texts(findInCode(root, 'a.b'))).toEqual(['a.b', 'a.b']);
    for (const q of ['[x-y]', '\\d', '/*', '(a']) expect(findInCode(root, q)).toHaveLength(1);
  });

  it("leaves out the edits listed under a diff", () => {
    const root = lines('one');
    root.insertAdjacentHTML('beforeend', '<div data-no-find><p><span data-code>one</span></p></div>');
    expect(findInCode(root, 'one')).toHaveLength(1);
  });
});

describe('DiffFinder', () => {
  function setUp(...html: string[]) {
    const root = lines(...html);
    let found: Found | null = null;
    const finder = new DiffFinder(root, (now) => { found = now; });
    return { root, finder, at: () => (found ? `${found.at}/${found.of}` : null) };
  }

  it('goes round the matches both ways, and stays put as you type on', () => {
    const { finder, at } = setUp('alp', 'alpha', 'alphabet');
    finder.search('al');
    expect(at()).toBe('1/3');
    finder.step(-1);
    expect(at()).toBe('3/3');
    finder.step(1);
    finder.step(1);
    expect(at()).toBe('2/3');
    finder.search('alpha');
    expect(at()).toBe('1/2');
    expect(finder.line?.textContent).toBe('alpha');
    finder.search('');
    expect(at()).toBeNull();
    finder.destroy();
  });

  it('looks again when the lines are drawn anew', async () => {
    const { root, finder, at } = setUp('one', 'two one');
    finder.search('one');
    finder.step(1);
    root.querySelector('[data-code]')!.innerHTML = '<i>one</i> one';
    await vi.waitFor(() => expect(at()).toBe('3/3'));
    root.innerHTML = '';
    await vi.waitFor(() => expect(at()).toBe('0/0'));
    finder.step(1);
    expect(finder.line).toBeNull();
    finder.destroy();
  });

  it('starts again for another file, once its lines are in', async () => {
    const { root, finder, at } = setUp('one', 'one');
    finder.search('one');
    finder.step(1);
    root.innerHTML = '';
    finder.restart();
    await vi.waitFor(() => expect(at()).toBe('0/0'));
    root.innerHTML = '<span data-code>one one one</span>';
    await vi.waitFor(() => expect(at()).toBe('1/3'));
    finder.destroy();
  });

  it('stays on the same match as lines are added over it', async () => {
    const { root, finder, at } = setUp('one', 'a one', 'b one', 'c');
    finder.search('one');
    finder.step(1);
    // Svelte puts the new lines' text in the elements that are there.
    const codes = [...root.querySelectorAll('[data-code]')];
    ['one', 'one', 'one', 'a one'].forEach((text, i) => { codes[i].textContent = text; });
    root.insertAdjacentHTML('beforeend', '<div><b>12</b><span data-code>b one</span></div>');
    await vi.waitFor(() => expect(at()).toBe('4/5'));
    expect(finder.line?.textContent).toBe('a one');
    finder.destroy();
  });

  it('tells lines that say the same apart by their numbers', async () => {
    const { root, finder, at } = setUp('one', 'one', 'one');
    root.querySelectorAll('b').forEach((b, i) => { b.textContent = String(i + 5); });
    finder.search('one');
    finder.step(1);
    root.insertAdjacentHTML('afterbegin', '<div><b>4</b><span data-code>one</span></div>');
    await vi.waitFor(() => expect(at()).toBe('3/4'));
    finder.destroy();
  });

  it('starts from what is in view, past any number of matches, and scrolls to the match itself', () => {
    const { root, finder, at } = setUp('a'.repeat(MAX_PAINTED * 2), 'ab', 'b');
    // 10px a line of 100 characters.
    const top = (r: Range) => ([...root.querySelectorAll('[data-code]')].findIndex((l) => l.contains(r.startContainer)) + Math.floor(r.startOffset / 100)) * 10 - root.scrollTop;
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function box(this: Range) { return new DOMRect(0, top(this), 10, 10); });
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 50));
    root.scrollTop = 250;
    finder.search('a');
    expect(at()).toBe('2501/4001');
    expect(root.scrollTop).toBe(250);
    for (let i = 0; i < 1499; i++) finder.step(1);
    expect(at()).toBe('4000/4001');
    // It went down with the matches within the one long line.
    expect(root.scrollTop).toBeGreaterThan(300);
    finder.destroy();
  });

  it("keeps the next diff's matches painted when the last one closes after it", () => {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('Highlight', class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
    const last = setUp('one');
    last.finder.search('one');
    const next = setUp('one one');
    next.finder.search('one');
    last.finder.destroy();
    expect(highlights.get('grove-find')?.size).toBe(2);
    next.finder.destroy();
    expect(highlights.size).toBe(0);
  });

  it('paints the matches around the one shown when there are very many', () => {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('Highlight', class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
    const { finder } = setUp('a'.repeat(MAX_PAINTED + 5));
    finder.search('a');
    finder.step(-1);
    const painted = [...highlights.get('grove-find')!];
    expect(painted).toHaveLength(MAX_PAINTED);
    expect(painted.at(-1)?.startOffset).toBe(MAX_PAINTED + 4);
    finder.destroy();
  });
});
