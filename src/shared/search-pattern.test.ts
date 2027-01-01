import { describe, it, expect } from 'vitest';
import { searchPattern } from './search-pattern.js';

const finds = (query: string, text: string, opts?: { composed?: boolean }) => new RegExp(searchPattern(query, opts), 'i').exec(text)?.[0] ?? null;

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

  it('finds composed text without looking for loose accents', () => {
    expect(finds('cafe\u0301', 'café', { composed: true })).toBe('café');
    expect(searchPattern('cafe', { composed: true })).not.toContain('*');
  });

  it('treats the characters of a regular expression as text', () => {
    expect(finds('a.*(b)', 'x a.*(b)')).toBe('a.*(b)');
    expect(finds('a.b', 'axb')).toBeNull();
  });
});
