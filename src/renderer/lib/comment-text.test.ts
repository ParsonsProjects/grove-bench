import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { commentSource, commentText } from './comment-text.js';
import MarkdownBlock from '../components/MarkdownBlock.svelte';

/** What the PR tab draws of a comment, as an element. */
function drawn(body: string): HTMLElement {
  return render(MarkdownBlock, { props: { content: body, media: false } }).container.querySelector<HTMLElement>('.markdown-content')!;
}
afterEach(cleanup);

describe('commentText', () => {
  it('gives the words of a comment, with what its Markdown says', () => {
    expect(commentText('Rename `foo_bar` to **baz**, ~~or drop it~~.\n\n- one\n- two')).toBe('Rename `foo_bar` to **baz**, ~~or drop it~~.\n- one\n- two');
    expect(commentText('```suggestion\nconst a = 1 < 2;\n```')).toBe('```suggestion\nconst a = 1 < 2;\n```');
    expect(commentText('See [the docs](https://x.example/a) and https://x.example/b')).toBe('See [the docs](https://x.example/a) and https://x.example/b');
    expect(commentText('![shot](https://x.example/a.png)')).toBe('[shot](https://x.example/a.png)');
    expect(commentText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a | b\n1 | 2');
    expect(commentText('<details><summary>More</summary>\n\nInside\n\n</details>')).toBe('More\nInside');
  });

  it("leaves out what the tab doesn't show", () => {
    const hidden = [
      'Fix this<!-- secret -->',
      'Fix this\n\n<!-- secret',
      'Fix this\n\n[//]: # (secret)',
      'Fix this\n\n[note]: https://x.example "secret"',
      'Fix this\n\n<?secret ?>',
      'Fix this\n\n<template>secret</template>',
      'Fix this<span title="secret"></span>',
      'Fix this[](https://x.example/secret)',
      'Fix this\n\n<!--\n```\nsecret\n```\n-->',
      'Fix this\n\n> <!-- secret -->',
      'Fix this<!-- `secret` -->',
      'Fix this<img alt="secret">',
      `Fix this${[...'secret'].map((c) => `&#${0xe0000 + c.charCodeAt(0)};`).join('')}`,
      `Fix this${[...'secret'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}`,
    ];
    for (const body of hidden) {
      expect(commentText(body)).toBe('Fix this');
      const text = drawn(body).textContent ?? '';
      expect(text).not.toContain('secret');
      expect(text).not.toMatch(/[\u{E0000}-\u{E0FFF}]/u);
    }
    // Neither GitHub nor the tab says what a fence calls its language.
    expect(commentText('```secret\na\n```')).toBe('```\na\n```');
    expect(commentText('<pre><code class="language-secret">a</code></pre>')).toBe('```\na\n```');
    for (const body of ['<!-- only for bots -->', '- <!-- a -->\n- <!-- b -->', '> <!-- a -->']) expect(commentText(body)).toBe('');
  });

  it("shows what a comment tries to hide in the tab, as GitHub does, so both say the same", () => {
    for (const body of [
      '<span class="hidden">odd</span>',
      '<div hidden>odd</div>',
      '<font color="#000000" size="1">odd</font>',
      '<canvas>odd</canvas>',
      '<progress>odd</progress>',
    ]) {
      const el = drawn(body);
      expect(el.textContent).toContain('odd');
      expect(el.querySelector('[class], [hidden], [color], canvas, progress')).toBeNull();
      expect(commentText(body)).toBe('odd');
    }
    // The renderer's own classes stay.
    expect(drawn('```ts\nlet a;\n```').querySelector('.code-block-wrapper pre.hljs code.language-ts')).not.toBeNull();
  });
});

describe('what is code', () => {
  /** Shown by the tab, and as the agent gets it. */
  function both(body: string, shown: string, text: string) {
    expect(drawn(body).textContent).toContain(shown);
    expect(commentText(body)).toBe(text);
  }

  it('keeps an HTML comment in code, where it is text', () => {
    const note = '<!-- keep -->';
    both(`Add \`${note}\` here`, note, `Add \`${note}\` here`);
    both('``a ` b``', 'a ` b', '``` a ` b ```');
    both(`\`\`\`html\n${note}\n\`\`\``, note, `\`\`\`html\n${note}\n\`\`\``);
    both(`~~~html\n${note}\n~~~`, note, `\`\`\`html\n${note}\n\`\`\``);
    both(`See:\n\n    ${note}`, note, `See:\n\`\`\`\n${note}\n\`\`\``);
    both(`\`\`\`html\n${note}`, note, `\`\`\`html\n${note}\n\`\`\``);
    both(`> \`\`\`html\n> ${note}\n> \`\`\``, note, `> \`\`\`html\n> ${note}\n> \`\`\``);
    both(`- one\n  \`\`\`html\n  ${note}\n  \`\`\``, note, `- one\n  \`\`\`html\n  ${note}\n  \`\`\``);
  });

  it('goes by where an HTML comment opens, not by a mark for its end or start in code', () => {
    // Opened outside, closed inside what would be code: hidden to there.
    expect(commentText('a\n\n<!-- secret\n```\nsecret -->\n\nb')).toBe('a\nb');
    expect(drawn('a\n\n<!-- secret\n```\nsecret -->\n\nb').textContent).not.toContain('secret');
    // Opened in code: nothing after it is hidden.
    both('`<!--` starts one, `-->` ends it', 'starts one', '`<!--` starts one, `-->` ends it');
    both('Use \\<div> here <!-- x -->', 'Use <div> here', 'Use <div> here');
    both('a<!-<!-- x -->- shown -->b', 'a<!-- shown -->b', 'a<!-- shown -->b');
  });

  it('leaves the lines of code as they are, in a fence they cannot close', () => {
    expect(commentText('```py\nif a:\n\n\n    b()\n```')).toBe('```py\nif a:\n\n\n    b()\n```');
    expect(commentText('````md\n```\na\n```\n````')).toBe('````md\n```\na\n```\n````');
  });

  it('says a change is suggested, one that deletes the lines too', () => {
    expect(commentText('```suggestion\n```')).toBe('```suggestion\n```');
    for (const body of ['```suggestion\n```', '```suggestion\na\n```']) {
      expect(drawn(body).querySelector('pre > code.language-suggestion')).not.toBeNull();
    }
  });
});

describe('what the rest means', () => {
  it('keeps quotes, tasks, nested lists, headings and tables apart', () => {
    expect(commentText('> Use a map\n>\n> - or a set\n\nNo, a list')).toBe('> Use a map\n> - or a set\nNo, a list');
    expect(commentText('- [x] done\n- [ ] to do')).toBe('- [x] done\n- [ ] to do');
    expect(drawn('- [x] done\n- [ ] to do').textContent).toMatch(/\[x\] done\s+\[ \] to do/);
    expect(commentText('3. one\n   - a\n   - b\n4. two')).toBe('3. one\n   - a\n   - b\n4. two');
    expect(commentText('## Bugs\n\nOne')).toBe('## Bugs\nOne');
    expect(commentText('| a | b |\n|---|---|\n| `x \\| y` | 2 |')).toBe('a | b\n`x \\| y` | 2');
    expect(commentText('<div><button>odd</button></div>')).toBe('odd');
    expect(commentText('<ul>odd<li>one</li></ul>')).toBe('- odd\n- one');
  });

  it('makes pictures links, however they are written, and loads none', () => {
    for (const [body, text] of [
      ['Look: ![a shot](https://x.example/a.png "title")', 'Look: [a shot](https://x.example/a.png)'],
      ['![](https://x.example/a.png)', '[image](https://x.example/a.png)'],
      ['![a shot][1]\n\n[1]: https://x.example/a.png', '[a shot](https://x.example/a.png)'],
      ['<img width="3" src=https://x.example/b.png alt="b">', '[b](https://x.example/b.png)'],
      ['<video src="https://x.example/b.mp4"></video>', '[video](https://x.example/b.mp4)'],
      ['[![build](https://x.example/b.svg)](https://x.example/ci)', '[build](https://x.example/ci)'],
      ['See [the docs][d]\n\n[d]: https://x.example/d', 'See [the docs](https://x.example/d)'],
    ]) {
      expect(commentText(body)).toBe(text);
      const el = drawn(body);
      expect(el.querySelector('img, video')).toBeNull();
      expect(el.querySelector('a')?.getAttribute('href')).toBe(/\((.*)\)/.exec(text)?.[1]);
    }
    expect(drawn('<a href="javascript:alert(1)"><img src="javascript:alert(1)">x</a><img src="javascript:alert(1)">').innerHTML).not.toContain('javascript');
  });
});

describe('commentSource', () => {
  it('is the same when only a hidden note differs, and not when anything shown does', () => {
    const body = (note: string, code = 'a') => `\`<!-- 1 -->\` and \`${code}\`\r\n\r\n> quote\r\n\r\n<!-- ${note} -->\r\n\r\nEnd<!-- ${note} -->`;
    expect(commentSource(body('1'))).toBe(commentSource(body('2')));
    expect(commentSource(body('1'))).toContain('`<!-- 1 -->`');
    expect(commentSource(body('1', 'b'))).not.toBe(commentSource(body('1')));
    expect(commentSource('`<!-- 1 -->`')).not.toBe(commentSource('`<!-- 2 -->`'));
    expect(commentSource('**a**')).not.toBe(commentSource('*a*'));
  });
});

describe('a comment that is slow or impossible to draw', () => {
  // Far more than they take, for a busy machine.
  const LIMIT_MS = 10_000;

  it.each([
    ['emphasis never closed', '*a_ '],
    ['quotes in quotes', '> '],
    ['tags in tags', '<b>'],
    ['hidden notes', '<!-- -->a\n'],
    ['names in code after a bracket', '``a``, ', '['],
  ])('reads one of %s, as long as GitHub takes them', (_, piece, before = '') => {
    const body = before + piece.repeat(65_536 / piece.length);
    const from = performance.now();
    expect(typeof commentText(body)).toBe('string');
    commentSource(body);
    expect(performance.now() - from).toBeLessThan(LIMIT_MS);
  });

  it.each([
    ['', '<b title="0">'],
    [' and closed only in a value', '<b title="0</b>">'],
    [' and closed only in a cell', '<b title="0"><table><tr><td></b></td></tr></table>'],
  ])('reads one of tags left open over many blocks%s as written', (_, tag) => {
    const open = Array.from({ length: 200 }, (_, i) => tag.replace('0', String(i))).join('');
    const body = `${open}\n${'<p>x</p>\n'.repeat(500)}`;
    const from = performance.now();
    expect(commentText(body)).toBe(body.trim());
    expect(performance.now() - from).toBeLessThan(LIMIT_MS);
  });

  it('reads tags left open over a few blocks as the browser does', () => {
    expect(commentText(`<b title="1"><i>${'<p>x</p>'.repeat(3)}`)).toBe('***x***\n***x***\n***x***');
    expect(commentText('<b title="1 > 0">x</b> <p>y</p>'.repeat(400))).toMatch(/^\*\*x\*\*\ny\n/);
  });

  it('has its words as written, without what is hidden', () => {
    const fails = vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(() => { throw new RangeError('too deep'); });
    try {
      expect(commentText('a **b**\u{E0041}\n')).toBe('a **b**');
    } finally {
      fails.mockRestore();
    }
  });
});
