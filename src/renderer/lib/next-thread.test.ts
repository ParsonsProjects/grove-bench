import { describe, it, expect } from 'vitest';
import { nextThread } from './next-thread.js';

const threads = [
  { id: 'a', lastActiveAt: 5 },
  { id: 'b', lastActiveAt: 1 },
  { id: 'c', lastActiveAt: 3 },
  { id: 'd', lastActiveAt: null, createdAt: 9 },
];
const is = (waiting: string[], unread: string[]) => ({
  waiting: (t: { id: string }) => waiting.includes(t.id),
  unread: (t: { id: string }) => unread.includes(t.id),
});

describe('nextThread', () => {
  it('goes to one waiting on you before an unread one, however recent', () => {
    expect(nextThread(threads, 'a', is(['b'], ['c', 'd']))).toBe('b');
  });

  it('takes the latest of several', () => {
    expect(nextThread(threads, 'a', is(['b', 'c'], []))).toBe('c');
    expect(nextThread(threads, 'a', is([], ['c', 'd']))).toBe('d');
  });

  it('never goes back to the thread it came from, and stops when nothing wants you', () => {
    expect(nextThread(threads, 'a', is(['a'], ['a']))).toBeNull();
  });
});
