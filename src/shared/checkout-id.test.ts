import { describe, it, expect } from 'vitest';
import { checkoutId, parseCheckoutId, threadOf } from './checkout-id.js';

describe('checkout ids', () => {
  it("is the thread's id for its own project, and names the linked project's folder otherwise", () => {
    expect(checkoutId('s1')).toBe('s1');
    expect(checkoutId('s1', null)).toBe('s1');
    const linked = checkoutId('s1', 'C:\\code\\api');
    expect(linked).not.toBe('s1');
    expect(parseCheckoutId(linked)).toEqual({ threadId: 's1', linkedRepo: 'C:\\code\\api' });
    expect(parseCheckoutId('s1')).toEqual({ threadId: 's1', linkedRepo: null });
    expect([threadOf(linked), threadOf('s1')]).toEqual(['s1', 's1']);
  });
});
