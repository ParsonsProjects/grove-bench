import { describe, it, expect, afterEach } from 'vitest';
import { findPhrase, findQuote, MAX_QUOTE, quoteOf, rangeHolds, sourceHolds, stripSpace } from './text-anchor.js';

let root: HTMLDivElement;

function mount(html: string): HTMLDivElement {
  root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

afterEach(() => root?.remove());

/** A range over the `n`th copy of `text` in `el`'s text nodes (one node). */
function rangeOf(el: Element, text: string, n = 0): Range {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const data = node.data;
    for (let i = data.indexOf(text); i >= 0; i = data.indexOf(text, i + 1)) {
      if (seen++ < n) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + text.length);
      return range;
    }
  }
  throw new Error(`no copy ${n} of ${text}`);
}

describe('stripSpace', () => {
  it('leaves out every kind of whitespace', () => {
    expect(stripSpace(' a b\n\tc d ')).toBe('abcd');
  });
});

describe('quoteOf', () => {
  it('keeps the passage and the text either side of it, without whitespace', () => {
    const el = mount('<p>Should the cache live in memory?</p>\n<p>Or on disk?</p>');
    const { quote, at } = quoteOf(el, rangeOf(el, 'live in memory'))!;
    expect(quote).toEqual({ exact: 'liveinmemory', prefix: 'Shouldthecache', suffix: '?Orondisk?' });
    expect(at).toBe('Shouldthecache'.length);
  });

  it('spans several elements', () => {
    const el = mount('<p>First <strong>bold</strong> part.</p><ul><li>One</li><li>Two</li></ul>');
    const range = document.createRange();
    range.setStart(el.querySelector('strong')!.firstChild!, 0);
    range.setEnd(el.querySelectorAll('li')[1].firstChild!, 3);
    expect(quoteOf(el, range)?.quote.exact).toBe('boldpart.OneTwo');
  });

  it('takes a range bounded by elements (a triple-click) whole', () => {
    const el = mount('<p>Before</p><p id="p">Whole paragraph</p><p>After</p>');
    const range = document.createRange();
    range.selectNode(el.querySelector('#p')!);
    expect(quoteOf(el, range)?.quote.exact).toBe('Wholeparagraph');
  });

  it('cuts a range that runs on past the row at its end', () => {
    const el = mount('<div id="a"><p>Row one ends here</p></div><div id="b"><p>Row two</p></div>');
    const a = el.querySelector('#a')!;
    const range = document.createRange();
    range.setStart(rangeOf(el, 'ends').startContainer, 'Row one '.length);
    range.setEnd(el.querySelector('#b p')!.firstChild!, 3);
    expect(quoteOf(a, range)?.quote).toEqual({ exact: 'endshere', prefix: 'Rowone', suffix: '' });
  });

  it('leaves out buttons, which a selection never takes text from', () => {
    const el = mount('<p>Use <button>Copy</button>the second option</p>');
    expect(quoteOf(el, rangeOf(el, 'the second'))?.quote.prefix).toBe('Use');
  });

  it('is null for a range outside the row', () => {
    const el = mount('<div id="a">One</div><div id="b">Two</div>');
    expect(quoteOf(el.querySelector('#a')!, rangeOf(el, 'Two'))).toBeNull();
  });

  it(`keeps at most ${MAX_QUOTE} characters of the passage`, () => {
    const long = 'x'.repeat(MAX_QUOTE + 50);
    const el = mount(`<p>${long}</p>`);
    expect(quoteOf(el, rangeOf(el, long))?.quote.exact).toHaveLength(MAX_QUOTE);
  });
});

describe('findQuote', () => {
  it('finds the passage again in a row drawn anew, however its lines break', () => {
    const el = mount('<p>Should the cache live in memory?</p><p>Or on disk?</p>');
    const { quote } = quoteOf(el, rangeOf(el, 'memory?'))!;
    // The same text drawn again, with other breaks and elements.
    const again = mount('<p>Should the cache live\nin <em>memory</em>?</p>\n\n<p>Or on disk?</p>');
    const range = findQuote(again, quote);
    expect(range?.toString()).toBe('memory?');
  });

  it('picks the copy whose context matches', () => {
    const el = mount('<p>Option A: yes. Option B: yes. Option C: yes.</p>');
    const { quote } = quoteOf(el, rangeOf(el, 'yes', 1))!;
    const range = findQuote(el, quote)!;
    expect(range.startOffset).toBe(el.textContent!.indexOf('B: yes') + 3);
  });

  it('finds a passage across elements', () => {
    const el = mount('<p>Use <code>npm ci</code> then <a href="#">build</a>.</p>');
    const range = findQuote(el, { exact: 'npmcithenbuild', prefix: 'Use', suffix: '.' });
    expect(range?.toString()).toBe('npm ci then build');
  });

  it('finds a quote with no context (a bookmark saved before quotes were)', () => {
    const el = mount('<p>The answer is forty two.</p>');
    expect(findQuote(el, { exact: stripSpace('forty two'), prefix: '', suffix: '' })?.toString()).toBe('forty two');
  });

  it('is null when the row no longer has the passage', () => {
    const el = mount('<p>Something else</p>');
    expect(findQuote(el, { exact: 'missing', prefix: '', suffix: '' })).toBeNull();
    expect(findQuote(el, { exact: '', prefix: '', suffix: '' })).toBeNull();
  });
});

describe('findPhrase', () => {
  it('finds a phrase in any case, across elements and line breaks', () => {
    const el = mount('<p>Run <b>NPM</b>\n  Test twice</p>');
    expect(findPhrase(el, 'npm test')?.toString()).toBe('NPM\n  Test');
  });

  it('takes the place spaced as the phrase is over one that only has its letters', () => {
    const el = mount('<p>The therapist met the rapist.</p>');
    expect(findPhrase(el, 'the rapist')?.startOffset).toBe('The therapist met '.length);
    expect(findPhrase(el, 'met the')?.toString()).toBe('met the');
  });

  it('finds a phrase typed as its Markdown, where that only shows without it', () => {
    const el = mount('<p>Run <code>npm test</code> <strong>first</strong>, not `this`</p>');
    expect(findPhrase(el, 'run `npm test` **first**')?.toString()).toBe('Run npm test first');
    expect(findPhrase(el, '`this`')?.toString()).toBe('`this`');
  });

  it('finds what a search does: other accents, quote marks and underscores', () => {
    const el = mount('<p>It\u2019s the cafe\u0301 on <em>very</em> snake_case</p>');
    expect(findPhrase(el, "it's the CAFÉ")?.toString()).toBe('It\u2019s the cafe\u0301');
    expect(findPhrase(el, 'cafe on')?.toString()).toBe('cafe\u0301 on');
    expect(findPhrase(el, '_very_ snake\\_case')?.toString()).toBe('very snake_case');
    expect(findPhrase(mount('<p>Go to <b>İstanbul</b></p>'), 'to istanbul')?.toString()).toBe('to İstanbul');
  });

  it('is null when the row has none, or nothing was searched', () => {
    const el = mount('<p>Something</p><button>hidden words</button>');
    expect(findPhrase(el, 'hidden')).toBeNull();
    expect(findPhrase(el, '  ')).toBeNull();
  });
});

describe('sourceHolds', () => {
  const quote = (exact: string) => ({ exact: stripSpace(exact), prefix: '', suffix: '' });

  it("looks in every text of the message, for the passage's start or end", () => {
    const call = { kind: 'tool_call', toolInput: { command: 'npm run build -- --mode production' }, result: 'one\ntwo' };
    expect(sourceHolds(call, quote('two'))).toBe(true);
    // From the command on into its output.
    expect(sourceHolds(call, quote('npm run build -- --mode production one'))).toBe(true);
    expect(sourceHolds(call, quote('three'))).toBe(false);
    expect(sourceHolds(call, quote(''))).toBe(false);
  });
});

describe('rangeHolds', () => {
  it('holds while the passage is drawn, and not once it is drawn anew', () => {
    const el = mount('<p>Keep this passage</p>');
    const { quote } = quoteOf(el, rangeOf(el, 'this passage'))!;
    const range = findQuote(el, quote)!;
    expect(rangeHolds(range, quote)).toBe(true);
    el.innerHTML = '<p>Keep this passage</p>';
    expect(rangeHolds(range, quote)).toBe(false);
  });
});
