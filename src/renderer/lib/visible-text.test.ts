import { describe, it, expect } from 'vitest';
import { visibleText } from './visible-text.js';

describe('visibleText', () => {
  it('shows characters that reorder or hide text as codes', () => {
    expect(visibleText('git log \u202egpj.x\u202c')).toBe('git log <U+202E>gpj.x<U+202C>');
    expect(visibleText('a\u200bb\u2066c\ufeff\u00ad')).toBe('a<U+200B>b<U+2066>c<U+FEFF><U+00AD>');
    expect(visibleText('a\u{e0061}b')).toBe('a<U+E0061>b');
    expect(visibleText('a\u2028b')).toBe('a<U+2028>b');
  });

  it('shows control characters, but not line ends and tabs', () => {
    expect(visibleText('echo \x1b[2K\x08')).toBe('echo <U+001B>[2K<U+0008>');
    expect(visibleText('safe\rrm x')).toBe('safe<U+000D>rm x');
    expect(visibleText('a\tb\r\nc\r')).toBe('a\tb\r\nc\r');
  });

  it('leaves other text alone, emoji and other scripts included', () => {
    for (const text of ['npm install zod', 'héllo 日本語 עברית', '👩‍💻 ❤️ 👩🏽‍🚀 1️⃣']) expect(visibleText(text)).toBe(text);
    expect(visibleText('a\u200db\ufe0f')).toBe('a<U+200D>b<U+FE0F>');
  });
});
