import { describe, it, expect, afterEach, vi } from 'vitest';
import { DiffFinder, MAX_FOUND, findInCode, type Found } from './diff-find.js';

function lines(...html: string[]): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html.map((h) => `<div><b>12</b><span data-code>${h}</span></div>`).join('');
  document.body.append(root);
  return root;
}
const texts = (ranges: Range[]) => ranges.map((r) => r.toString());

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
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

  it('stops at the most it counts', () => {
    expect(findInCode(lines('a'.repeat(MAX_FOUND + 5)), 'a')).toHaveLength(MAX_FOUND);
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
    await vi.waitFor(() => expect(at()).toBe('2/3'));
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
});
