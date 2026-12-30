import { describe, it, expect } from 'vitest';
import { nameList } from './name-list.js';

describe('nameList', () => {
  it.each([
    [[], ''],
    [['A'], 'A'],
    [['A', 'B'], 'A and B'],
    [['A', 'B', 'C'], 'A, B and C'],
    [['A', 'B', 'C', 'D', 'E'], 'A, B, C and 2 more'],
  ])('%j reads "%s"', (names, text) => {
    expect(nameList(names)).toBe(text);
  });
});
