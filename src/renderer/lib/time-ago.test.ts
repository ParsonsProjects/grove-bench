import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeAgo } from './time-ago.js';

describe('timeAgo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-10T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['2026-03-10T11:59:30Z', 'just now'],
    ['2026-03-10T11:15:00Z', '45m ago'],
    ['2026-03-10T09:00:00Z', '3h ago'],
    ['2026-03-07T12:00:00Z', '3d ago'],
  ])('%s is %s', (iso, words) => expect(timeAgo(iso)).toBe(words));

  it.each([undefined, null, '', 'not a time', '2026-03-10T13:00:00Z'])('says nothing for %s', (iso) => {
    expect(timeAgo(iso)).toBe('');
  });
});
