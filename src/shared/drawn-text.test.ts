import { describe, it, expect } from 'vitest';
import { drawnLine, withoutHidden } from './drawn-text.js';

describe('drawnLine', () => {
  it('puts it on one line, without what no font draws', () => {
    expect(drawnLine('a.md\r\n\nNote:\u2028b\u0085c\u{E0041}\u{E0042}')).toBe('a.md Note: b c');
  });

  it('leaves names as they are otherwise', () => {
    for (const name of ['src/my  notes (1).md', 'Café 👩‍💻 日本', 'fix/login']) expect(drawnLine(name)).toBe(name);
  });
});

describe('withoutHidden', () => {
  /** `text` as characters nothing draws. */
  const inTags = (text: string) => [...text].map((c) => String.fromCodePoint(0xE0000 + c.charCodeAt(0))).join('');
  const inSelectors = (text: string) => [...text].map((c) => String.fromCodePoint(0xE0100 + c.charCodeAt(0) - 16)).join('');

  it.each([
    ['tags', inTags('hello')],
    ['tags after a flag that is not one', `\u{1F3F4}${inTags('hello')}\u{E007F}`],
    ['variation selectors after an emoji', `😀${inSelectors('hello')}`],
    ['a run of the ones emoji use', '😀\uFE0F\uFE0E\uFE0F\uFE0E'],
    ['zero-width characters', 'a\u200Bb\u200Cc\u200Dd\u2060e\uFEFFf'],
    ['a run of joiners after a letter that takes one', 'می\u200C\u200D\u200C\u200Dخ'],
    ['direction marks', 'a\u202Eb\u202C\u2066c\u2069\u200Ed\u061C'],
    ['fillers and soft hyphens', 'a\u3164b\u115Fc\u00ADd\u034Fe'],
    ['control characters', 'a\u0000b\u001Bc\u0007d'],
  ])('leaves out %s', (_what, text) => {
    const shown = withoutHidden(`Fix${text}it`);
    // One that changes how a letter or an emoji is drawn may stay.
    expect(shown.replace(/^(.*?)(?:\uFE0F|[\u200C\u200D])/su, '$1')).not.toMatch(/(?![\t\n\r])[\p{DI}\p{Cc}]/u);
    expect(shown).toMatch(/^Fix.*it$/su);
  });

  it.each([
    'Café, naïve, 日本語 and 한국어',
    '👩‍💻 👨‍👩‍👧 ❤️‍🔥 🏳️‍🌈 👍🏽 🧑🏽‍🚀 🤷‍♀️ ✔️ ☎︎ 1️⃣ 🇳🇱',
    '🏴󠁧󠁢󠁥󠁮󠁧󠁿 🏴󠁧󠁢󠁳󠁣󠁴󠁿',
    'می‌خواهم این را درست کنم',
    'क्‍ष and क्‌ष',
    'ශ්‍රී ලංකා',
    'first line\r\n\n\t- second line',
  ])('leaves %j as it is', (text) => {
    expect(withoutHidden(text)).toBe(text);
  });
});
