import { describe, expect, it } from 'vitest';
import { resizeByKey } from './resize-keys.js';

const side = { min: 200, max: 600, edge: 'left' } as const;

describe('resizeByKey', () => {
  it('moves the handle the way the arrow points', () => {
    expect(resizeByKey('ArrowLeft', 300, side)).toBeGreaterThan(300);
    expect(resizeByKey('ArrowRight', 300, side)).toBeLessThan(300);
    expect(resizeByKey('ArrowRight', 300, { ...side, edge: 'right' })).toBeGreaterThan(300);
  });

  it('stays inside the limits, which Home and End go to', () => {
    expect(resizeByKey('ArrowLeft', 599, side)).toBe(600);
    expect(resizeByKey('ArrowRight', 201, side)).toBe(200);
    expect(resizeByKey('Home', 300, side)).toBe(200);
    expect(resizeByKey('End', 300, side)).toBe(600);
  });

  it('leaves other keys alone', () => {
    expect(resizeByKey('Tab', 300, side)).toBeNull();
  });
});
