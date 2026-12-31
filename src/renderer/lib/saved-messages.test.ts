import { describe, it, expect, beforeEach } from 'vitest';
import { saveFiles, saveText } from './saved-messages.js';

beforeEach(() => localStorage.clear());

describe('saved-messages', () => {
  it('leaves a part of localStorage that files may not take, which text may', () => {
    expect(saveFiles('a', 'x'.repeat(4_000_000))).toBe(true);
    expect(saveFiles('b', 'x'.repeat(500_000))).toBe(false);
    expect(localStorage.getItem('b')).toBeNull();
    expect(saveText('b', 'x'.repeat(500_000))).toBe(true);
    // Its own old value doesn't count against it.
    expect(saveFiles('a', 'y'.repeat(3_700_000))).toBe(true);
  });
});
