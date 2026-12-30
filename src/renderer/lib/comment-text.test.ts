import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { commentMarkdown, commentText } from './comment-text.js';
import MarkdownBlock from '../components/MarkdownBlock.svelte';

/** What the PR tab draws of a comment, as an element. */
function drawn(body: string): HTMLElement {
  return render(MarkdownBlock, { props: { content: commentMarkdown(body), media: false } }).container.querySelector<HTMLElement>('.markdown-content')!;
}
afterEach(cleanup);

describe('commentText', () => {
  it('gives the words of a comment, with what its Markdown says', () => {
    expect(commentText('Rename `foo_bar` to **baz**, ~~or drop it~~.\n\n- one\n- two')).toBe('Rename `foo_bar` to **baz**, ~~or drop it~~.\n- one\n- two');
    expect(commentText('```suggestion\nconst a = 1 < 2;\n```')).toBe('```\nconst a = 1 < 2;\n```');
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
      `Fix this${[...'secret'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}`,
    ];
    for (const body of hidden) {
      expect(commentText(body)).toBe('Fix this');
      expect(drawn(body).textContent?.trim()).not.toContain('secret');
    }
    expect(commentText('<!-- only for bots -->')).toBe('');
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

describe('commentMarkdown', () => {
  it('makes pictures links and drops what bots hide', () => {
    expect(commentMarkdown('<!-- bot -->Look: ![a shot](https://x.example/a.png "title")')).toBe('Look: [a shot](https://x.example/a.png)');
    expect(commentMarkdown('![](https://x.example/a.png)')).toBe('[image](https://x.example/a.png)');
    expect(commentMarkdown('<img width="3" src="https://x.example/b.png" alt="b">')).toBe('<a href="https://x.example/b.png">image</a>');
  });

  it('drops a hidden note that only shows once another is taken out', () => {
    expect(commentMarkdown('a<!-<!-- x -->- hidden -->b')).toBe('ab');
  });
});
