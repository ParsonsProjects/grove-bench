import { describe, it, expect } from 'vitest';
import { drawnLine } from './drawn-text.js';

describe('drawnLine', () => {
  it('puts it on one line, without what no font draws', () => {
    expect(drawnLine('a.md\r\n\nNote:\u2028b\u0085c\u{E0041}\u{E0042}')).toBe('a.md Note: b c');
  });

  it('leaves names as they are otherwise', () => {
    for (const name of ['src/my  notes (1).md', 'Café 👩‍💻 日本', 'fix/login']) expect(drawnLine(name)).toBe(name);
  });
});
