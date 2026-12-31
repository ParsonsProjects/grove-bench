import { describe, it, expect } from 'vitest';
import { matchCommands } from './slash-list.js';

describe('matchCommands', () => {
  const items = ['code-review', 'review-pr', 'Review', 'clear'].map((name) => ({ name }));
  const names = (typed: string) => matchCommands(items, typed).map((c) => c.name);

  it('puts the exact name first, then those that start with it, then the rest', () => {
    expect(names('review')).toEqual(['Review', 'review-pr', 'code-review']);
    expect(names('RE')).toEqual(['review-pr', 'Review', 'code-review']);
  });

  it('keeps the order given with nothing typed', () => {
    expect(names('')).toEqual(items.map((c) => c.name));
    expect(names('nope')).toEqual([]);
  });
});
