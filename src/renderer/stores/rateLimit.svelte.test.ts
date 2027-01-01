import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushSync } from 'svelte';
import { rateLimitStore } from './rateLimit.svelte.js';

const SID = 'test-session';

beforeEach(() => {
  rateLimitStore.bySession = {};
});

describe('rateLimitStore', () => {
  it('returns null for unknown sessions', () => {
    expect(rateLimitStore.get('unknown')).toBeNull();
  });

  it('drops a status once its window has reset, such as one replayed from old history', () => {
    const now = Math.floor(Date.now() / 1000);
    rateLimitStore.set(SID, { status: 'rejected', resetsAt: now - 3600 });
    expect(rateLimitStore.get(SID)).toBeNull();

    rateLimitStore.set(SID, { status: 'rejected', resetsAt: now + 3600 });
    expect(rateLimitStore.get(SID)?.status).toBe('rejected');
  });

  it('stores and returns rate limit state', () => {
    rateLimitStore.set(SID, { status: 'allowed_warning', utilization: 0.85 });
    const rl = rateLimitStore.get(SID);
    expect(rl!.status).toBe('allowed_warning');
    expect(rl!.utilization).toBe(0.85);
  });

  it('overwrites prior state on set', () => {
    rateLimitStore.set(SID, { status: 'allowed_warning', utilization: 0.85 });
    rateLimitStore.set(SID, { status: 'rejected', rateLimitType: 'token' });
    const rl = rateLimitStore.get(SID);
    expect(rl!.status).toBe('rejected');
    expect(rl!.rateLimitType).toBe('token');
    expect(rl!.utilization).toBeUndefined();
  });

  it('destroy clears state for a session', () => {
    rateLimitStore.set(SID, { status: 'rejected' });
    rateLimitStore.destroy(SID);
    expect(rateLimitStore.get(SID)).toBeNull();
    expect(rateLimitStore.bySession[SID]).toBeUndefined();
  });
});

describe('rateLimitStore at the reset', () => {
  const HOUR = 3600_000;
  let seen: (string | null)[] = [];
  let stop = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-04T10:00:00Z'));
    seen = [];
    stop = $effect.root(() => {
      $effect(() => { seen.push(rateLimitStore.get(SID)?.status ?? null); });
    });
    flushSync();
  });

  afterEach(() => {
    stop();
    rateLimitStore.destroy(SID);
    vi.useRealTimers();
  });

  const limitedFor = (ms: number) => {
    rateLimitStore.set(SID, { status: 'rejected', resetsAt: Math.floor((Date.now() + ms) / 1000) });
    flushSync();
  };

  it('tells what shows it that the limit is over', () => {
    limitedFor(HOUR);
    vi.advanceTimersByTime(HOUR - 1000);
    flushSync();
    expect(seen).toEqual([null, 'rejected']);
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(seen).toEqual([null, 'rejected', null]);
  });

  it('holds a limit that resets later than a timer can wait', () => {
    limitedFor(30 * 24 * HOUR);
    vi.advanceTimersByTime(29 * 24 * HOUR);
    flushSync();
    expect(seen).toEqual([null, 'rejected']);
    vi.advanceTimersByTime(24 * HOUR);
    flushSync();
    expect(seen.at(-1)).toBeNull();
  });

  // A PC asleep stops the timers, not the clock.
  it.each([
    ['the window has the focus again', () => window.dispatchEvent(new Event('focus'))],
    ['the window shows again', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('drops one that reset while the PC slept once %s', (_, look) => {
    limitedFor(HOUR);
    vi.setSystemTime(Date.now() + 5 * HOUR);
    look();
    flushSync();
    expect(seen.at(-1)).toBeNull();
  });

  it('drops one that reset while the PC slept within a minute, looked at or not', () => {
    limitedFor(HOUR);
    vi.setSystemTime(Date.now() + 5 * HOUR);
    vi.advanceTimersByTime(60_000);
    flushSync();
    expect(seen.at(-1)).toBeNull();
  });
});
