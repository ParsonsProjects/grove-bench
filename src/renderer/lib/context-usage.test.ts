import { describe, it, expect } from 'vitest';
import { contextUsage, contextWindowFor, formatTokens } from './context-usage.js';

describe('contextUsage', () => {
  it('counts cached tokens as used', () => {
    expect(contextUsage({ inputTokens: 2_000, cacheReadTokens: 170_000, cacheCreationTokens: 8_000 }, 200_000))
      .toEqual({ usedTokens: 180_000, freeTokens: 20_000, usedPercent: 90 });
  });

  it('stops at full', () => {
    expect(contextUsage({ inputTokens: 250_000, cacheReadTokens: 0, cacheCreationTokens: 0 }, 200_000))
      .toEqual({ usedTokens: 250_000, freeTokens: 0, usedPercent: 100 });
  });
});

describe('contextWindowFor', () => {
  const options = [
    { value: 'claude-opus-5-5', contextWindow: 1_000_000 },
    { value: 'claude-sonnet-5', contextWindow: 200_000 },
    { value: 'claude-haiku-4-5-20251001', contextWindow: 200_000 },
    { value: 'unsized' },
  ];

  it("takes the window the model's own turn named", () => {
    expect(contextWindowFor('claude-opus-5-5', { size: 400_000, model: 'claude-opus-5-5' }, options)).toBe(400_000);
    // The same model by its dated id.
    expect(contextWindowFor('claude-opus-5-5-20260101', { size: 400_000, model: 'claude-opus-5-5' }, options)).toBe(400_000);
  });

  it("takes the picked model's known window when another model's turn named it", () => {
    const opus = { size: 1_000_000, model: 'claude-opus-5-5' };
    expect(contextWindowFor('claude-haiku-4-5-20251001', opus, options)).toBe(200_000);
    expect(contextWindowFor('claude-haiku-4-5', opus, options)).toBe(200_000);
    expect(contextWindowFor('claude-opus-5-5', { size: 200_000, model: 'claude-haiku-4-5' }, options)).toBe(1_000_000);
  });

  it('counts a [1m] model as 1M, whatever the one without holds', () => {
    expect(contextWindowFor('claude-sonnet-5[1m]', { size: 200_000, model: 'claude-sonnet-5' }, options)).toBe(1_000_000);
    expect(contextWindowFor('claude-sonnet-5', { size: 1_000_000, model: 'claude-sonnet-5[1m]' }, options)).toBe(200_000);
  });

  it("prefers the known window over a saved one that doesn't say whose it is", () => {
    expect(contextWindowFor('claude-haiku-4-5-20251001', { size: 1_000_000 }, options)).toBe(200_000);
  });

  it('keeps the last window named for a model it knows no size of, then 200k', () => {
    for (const model of ['opus', 'unsized', '']) {
      expect(contextWindowFor(model, { size: 1_000_000, model: 'claude-opus-5-5' }, options)).toBe(1_000_000);
      expect(contextWindowFor(model, undefined, options)).toBe(200_000);
    }
  });
});

describe('formatTokens', () => {
  it.each([
    [999, '999'],
    [1_234, '1.2k'],
    [1_500_000, '1.5M'],
  ])('%d -> %s', (n, out) => {
    expect(formatTokens(n)).toBe(out);
  });
});
