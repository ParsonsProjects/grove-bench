import { describe, it, expect } from 'vitest';
import { visibleText, visibleCode } from './visible-text.js';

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

describe('visibleCode', () => {
  it('shows what can mislead as codes, as visibleText does', () => {
    for (const text of ['if (a) \u202e} \u2066// ok\u2069', 'admin\u200b', 'user\u200e', 'a\u200db', '\ufeffconst a', 'x\u00ad', 'a\u{e0061}', 'a\ufe0f', '\x1b[2K', '\u3164 = 1']) {
      expect(visibleCode(text)).toBe(visibleText(text));
      expect(visibleCode(text)).not.toBe(text);
    }
  });

  it('leaves the ones languages are written with', () => {
    for (const text of [
      'npm install zod\r', '👩‍💻 ❤️ 👩🏽‍🚀 1️⃣',
      'می\u200cخواهم', // Persian: a non-joiner inside a word
      'क्\u200dष ശ്രീ ന്\u200d', // Devanagari and Malayalam: joiners
      'שלום!\u200f (test)', 'אבג \u200e(1)', // marks beside Hebrew
      '葛\u{e0100}', '㐂\ufe00', // which form of a Han character
    ]) expect(visibleCode(text)).toBe(text);
  });

  it('shows the same ones where the language has no use for them', () => {
    expect(visibleCode('می\u200c')).toBe('می<U+200C>');
    expect(visibleCode('\u200dक')).toBe('<U+200D>क');
    expect(visibleCode('שלום \u202eabc')).toBe('שלום <U+202E>abc');
  });
});
