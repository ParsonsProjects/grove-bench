import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { snoozeStore } from './snooze.svelte.js';
import { pinStore } from './pins.svelte.js';

beforeEach(() => {
  vi.clearAllMocks();
  snoozeStore.resetForTests({}, true);
});

afterEach(() => {
  snoozeStore.resetForTests();
  pinStore.ids = [];
  pinStore.ready = false;
  mockGroveBench.getSnoozedSessions.mockReset().mockResolvedValue({});
});

describe('snoozeStore', () => {
  it('reads what was saved, and asks again while the file can\'t be read', async () => {
    snoozeStore.resetForTests();
    mockGroveBench.getSnoozedSessions.mockResolvedValueOnce(null).mockResolvedValueOnce({ a: 5 });
    await snoozeStore.load(0);
    expect(snoozeStore.ready).toBe(true);
    expect(snoozeStore.until('a')).toBe(5);
    expect(snoozeStore.has('b')).toBe(false);
  });

  it('saves nothing until then', () => {
    snoozeStore.resetForTests();
    snoozeStore.set('a', 5);
    expect(snoozeStore.has('a')).toBe(false);
    expect(mockGroveBench.setSnoozedSessions).not.toHaveBeenCalled();
  });

  it('saves a snooze, a new time for it and its end', () => {
    snoozeStore.set('a', 5);
    snoozeStore.set('b', 6);
    snoozeStore.set('a', 7);
    expect(mockGroveBench.setSnoozedSessions).toHaveBeenLastCalledWith({ a: 7, b: 6 });
    snoozeStore.end('a');
    expect(mockGroveBench.setSnoozedSessions).toHaveBeenLastCalledWith({ b: 6 });
    snoozeStore.end('a');
    expect(mockGroveBench.setSnoozedSessions).toHaveBeenCalledTimes(4);
  });
});

describe('pinStore', () => {
  it('saves pins through its own calls', () => {
    pinStore.ready = true;
    pinStore.set('a', true);
    expect(mockGroveBench.setPinnedSessions).toHaveBeenLastCalledWith(['a']);
    expect(mockGroveBench.setTodoSessions).not.toHaveBeenCalled();
  });
});
