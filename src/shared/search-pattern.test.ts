import { describe, it, expect } from 'vitest';
import { searchPattern } from './search-pattern.js';

const finds = (query: string, text: string) => new RegExp(searchPattern(query), 'i').exec(text)?.[0] ?? null;

describe('searchPattern', () => {
  it('finds a word with or without its accents, however they are stored', () => {
    for (const query of ['cafe', 'café', 'CAFE\u0301']) {
      for (const text of ['cafe', 'Café', 'cafe\u0301']) expect(finds(query, `un ${text} noir`)).toBe(text);
    }
    expect(finds('eleni', 'Ελένη')).toBeNull();
    expect(finds('ελενη', 'Ελένη')).toBe('Ελένη');
  });

  it('takes one quote mark for another', () => {
    expect(finds("it's", 'it\u2019s done')).toBe('it\u2019s');
    expect(finds('\u201cdone\u201d', 'say "done"')).toBe('"done"');
  });

  it('keeps letters apart that a mark makes another letter', () => {
    expect(finds('мои', 'мой')).toBeNull();
    expect(finds('мой', 'мои\u0306')).toBe('мои\u0306');
  });

  it('finds every letter as it is typed, composed or not', () => {
    const missed: string[] = [];
    for (let code = 0x21; code < 0x20000; code++) {
      const char = code >= 0xd800 && code < 0xe000 ? '' : String.fromCodePoint(code);
      if (!/\p{L}/u.test(char)) continue;
      for (const text of [char, char.normalize('NFC'), char.normalize('NFD')]) {
        if (finds(char, text) !== text) missed.push(`${char} (${code.toString(16)})`);
      }
    }
    expect(missed).toEqual([]);
  });

  it('finds an accent that composes with no letter, typed or left out', () => {
    for (const [word, bare] of [['ọ́bẹ̀', 'obe'], ['lė́kti', 'lekti'], ['бе́лый', 'белый'], ['за́мок', 'замок'], ['mɛ́', 'mɛ']]) {
      for (const text of [word, word.normalize('NFC'), word.normalize('NFD')]) {
        expect(finds(word, `a ${text} b`)).toBe(text);
        expect(finds(bare, `a ${text} b`)).toBe(text);
      }
    }
  });

  it('takes İ, I, ı and i for one letter', () => {
    const ways = ['İzmir', 'izmir', 'IZMIR', 'ızmır', 'I\u0307zmir'];
    for (const query of ways) for (const text of ways) expect(finds(query, text)).toBe(text);
  });

  it('takes ẞ for ß', () => {
    expect(finds('groß', 'GROẞ')).toBe('GROẞ');
  });

  it("doesn't take the ι after a Greek letter for an accent on it", () => {
    expect(finds('κα', 'και')).toBe('κα');
    expect(finds('ᾳ', 'ᾳ'.normalize('NFD'))).toBe('ᾳ'.normalize('NFD'));
  });

  it('treats the characters of a regular expression as text', () => {
    expect(finds('a.*(b)', 'x a.*(b)')).toBe('a.*(b)');
    expect(finds('a.b', 'axb')).toBeNull();
  });
});
