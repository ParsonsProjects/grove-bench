import { describe, expect, it } from 'vitest';
import { nextContextUsage, parseContextUsage, sameContextUsage } from './session-context-usage.js';

describe('nextContextUsage', () => {
  it('takes a usage event\'s counts and keeps the window it had', () => {
    const prev = { inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3, contextWindow: 1_000_000 };
    expect(nextContextUsage(prev, { type: 'usage', inputTokens: 10, outputTokens: 99, cacheReadTokens: 20 }))
      .toEqual({ inputTokens: 10, cacheReadTokens: 20, cacheCreationTokens: 0, contextWindow: 1_000_000 });
  });

  it('marks a count of the whole context, after a compaction', () => {
    expect(nextContextUsage(null, { type: 'usage', inputTokens: 5_000, outputTokens: 0, noCacheSplit: true }))
      .toEqual({ inputTokens: 5_000, cacheReadTokens: 0, cacheCreationTokens: 0, noCacheSplit: true });
  });

  it('takes the window a result names, and nothing from a result with no counts before it', () => {
    const prev = { inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3 };
    expect(nextContextUsage(prev, { type: 'result', subtype: 'success', isError: false, contextWindow: 200_000 }))
      .toEqual({ ...prev, contextWindow: 200_000 });
    expect(nextContextUsage(prev, { type: 'result', subtype: 'success', isError: false })).toBe(prev);
    expect(nextContextUsage(null, { type: 'result', subtype: 'success', isError: false, contextWindow: 200_000 })).toBeNull();
  });
});

describe('sameContextUsage', () => {
  it('compares every figure', () => {
    const a = { inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3, contextWindow: 4 };
    expect(sameContextUsage(a, { ...a })).toBe(true);
    expect(sameContextUsage(a, { ...a, contextWindow: 5 })).toBe(false);
    expect(sameContextUsage(a, { ...a, noCacheSplit: true })).toBe(false);
    expect(sameContextUsage(a, null)).toBe(false);
    expect(sameContextUsage(null, undefined)).toBe(true);
  });
});

describe('parseContextUsage', () => {
  it('reads back a saved snapshot', () => {
    const saved = { inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3, noCacheSplit: true, contextWindow: 200_000 };
    expect(parseContextUsage(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it('drops what isn\'t one: missing or bad counts, a bad window', () => {
    expect(parseContextUsage(undefined)).toBeUndefined();
    expect(parseContextUsage('12')).toBeUndefined();
    expect(parseContextUsage({ inputTokens: 1, cacheReadTokens: 2 })).toBeUndefined();
    expect(parseContextUsage({ inputTokens: -1, cacheReadTokens: 2, cacheCreationTokens: 3 })).toBeUndefined();
    expect(parseContextUsage({ inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3, contextWindow: 0, noCacheSplit: 'yes' }))
      .toEqual({ inputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 3 });
  });
});
