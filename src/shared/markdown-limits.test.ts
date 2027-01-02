import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import { markdownLimits } from './markdown-limits.js';
import { topics } from '../renderer/help/index.js';

const options = { gfm: true, breaks: true };
const plain = new Marked(options);
const limited = new Marked(options, markdownLimits());
const html = (text: string) => limited.parse(text, { async: false });

describe('markdownLimits', () => {
  it('draws ordinary text just as marked does', () => {
    const texts = [
      ...topics.map((t) => t.content),
      '**_both_** and _**both**_, __init__, a_b_c, *.ts and *.js, 2 * 3 * 4, ***all***, ~~gone~~ ~x~, `` a ` b ``',
      'See https://x.example/a_(b)., www.x.example/?a=1&b=2. and me@x.example, [a][r] [r] [none] ![i](a.png "t")\n\n[r]: https://x.example "T"',
      'Title\n=====\n\nSmaller\n---\n\n| a | b |\n|:--|--:|\n| 1 | `x \\| y` |\n\n- a\n  - b\n\n    c\n- [x] d\n\n> q\n> - r\nlazy\n\n1. x\n2. y\n\n***\n\n<div>\n\n**in**\n</div>\n\n    code',
      'a <!-- note --> b <?php ?> c <!-- open\n\n<![CDATA[ x ]]> \\* \\[no\\]',
      `| a | b |\n|---|---|\n${'| - | - |\n'.repeat(500)}`,
    ];
    for (const text of texts) expect(html(text)).toBe(plain.parse(text, { async: false }));
  });

  it('reads the words of a link just as marked does', () => {
    const pieces = ['`', '``', '[', ']', '](b "t")', '![', '][r]', '\\', ' a'];
    let texts = [''];
    for (let length = 1; length <= 4; length++) {
      texts = texts.flatMap((text) => pieces.map((piece) => text + piece));
      for (const text of texts) {
        const body = `[${text}](c)\n\n[r]: d\n[ a]: e`;
        if (html(body) !== plain.parse(body, { async: false })) expect(html(body)).toBe(plain.parse(body, { async: false }));
      }
    }
    const names = `[${'``name``, '.repeat(12)}](c) and [${'`name` '.repeat(200)}]`;
    expect(html(names)).toBe(plain.parse(names, { async: false }));
  });

  // One of each kind that took marked time by the square of its length, or
  // more calls than the stack holds: 64 KB took from seconds to forever.
  it.each([
    '*a_ ', '_**', '~~a~', 'a*', '**a ', '`a ``b ', '![``a` <', '[a', '[a](b ', '\\*<?', '<!-- ', 'a <!--',
    '> ', '- ', '1. ', '- - a\n  a  \n>', '|a|a|\n|-|\n', 'a\n=\n# b\n', 'http://a.b(', 'www.', '&amp;', '<b>', '<div>\n',
    '``a`` ', '```', '[``a``](b) ` ', '\t', '\t\n', '\u00a0', '~',
  ])('takes no time over a text of %j', (piece) => {
    const text = piece.repeat(64_000 / piece.length);
    for (const body of [text, `${text}x\n${'y\n'.repeat(5000)}`, `http://${text}`, `a${' '.repeat(30_000)}${text}`, `${text}\n\n[a]: b`, `[${text}]`, `[${text}\n\n[a]: b`, `[a](${text}`, `[a](b${text}`, `a\n${text}`]) {
      const from = performance.now();
      html(body);
      expect(performance.now() - from).toBeLessThan(10_000);
    }
  }, 60_000);

  it('shows what is past a limit as written, and goes on after it', () => {
    const deep = html(`${'> '.repeat(500)}a **b**\n\nThe **next**`);
    expect(deep).toContain('&gt; &gt; a **b**');
    expect(deep).toContain('<p>The <strong>next</strong></p>');
    const tables = html(`${'| a | b |\n|---|\n'.repeat(1000)}\nThe **next**`);
    expect(tables).toContain('| a | b |');
    expect(tables).toContain('<p>The <strong>next</strong></p>');
  });
});
