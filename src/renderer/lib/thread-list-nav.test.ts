import { describe, it, expect } from 'vitest';
import { navFollow, navStep, numberedRows, type NavItem } from './thread-list-nav.js';

const heading = (key: string): NavItem => ({ key });
const row = (under: string, thread: string): NavItem => ({ key: `${under}|${thread}`, thread });

const list = [heading('working'), row('working', 'a'), heading('idle'), row('idle', 'b'), row('idle', 'c')];

describe('numberedRows', () => {
  it('counts threads only, each at its first row', () => {
    expect(numberedRows([{ key: 'draft' }, ...list, heading('mine'), row('mine', 'a'), row('mine', 'd')]))
      .toEqual([row('working', 'a'), row('idle', 'b'), row('idle', 'c'), row('mine', 'd')]);
    expect(numberedRows([heading('empty')])).toEqual([]);
  });

  it('stops at nine', () => {
    const many = Array.from({ length: 12 }, (_, i) => row('all', String(i)));
    expect(numberedRows(many)).toEqual(many.slice(0, 9));
  });
});

describe('navStep', () => {
  it('goes through headings and rows, and stops at the ends', () => {
    expect(navStep(list, 'working', 'ArrowDown')).toBe('working|a');
    expect(navStep(list, 'working|a', 'ArrowDown')).toBe('idle');
    expect(navStep(list, 'idle|c', 'ArrowDown')).toBe('idle|c');
    expect(navStep(list, 'working', 'ArrowUp')).toBe('working');
    expect(navStep(list, 'idle', 'End')).toBe('idle|c');
    expect(navStep(list, 'idle', 'Home')).toBe('working');
  });

  it('leaves other keys alone', () => {
    expect(navStep(list, 'idle', 'ArrowLeft')).toBeNull();
    expect(navStep(list, 'idle', 'x')).toBeNull();
  });
});

describe('navFollow', () => {
  it('stays on what is still there', () => {
    expect(navFollow(list, list.slice(1), 'idle|b')).toBe('idle|b');
  });

  it('follows a thread to another heading', () => {
    const now = [heading('idle'), row('idle', 'a'), row('idle', 'b'), row('idle', 'c')];
    expect(navFollow(list, now, 'working|a')).toBe('idle|a');
  });

  it('goes to the next thread when it is gone, else the one before', () => {
    expect(navFollow(list, [heading('idle'), row('idle', 'b'), row('idle', 'c')], 'working|a')).toBe('idle|b');
    expect(navFollow(list, list.slice(0, 4), 'idle|c')).toBe('idle|b');
  });

  it('goes to a heading once no thread is left, and nowhere in an empty list', () => {
    expect(navFollow([heading('p1'), heading('p2'), row('p2', 'a')], [heading('p1'), heading('p2')], 'p2|a')).toBe('p2');
    expect(navFollow([row('', 'a')], [], '|a')).toBeNull();
  });

  it('goes from a heading that is gone to its first thread, wherever it is now', () => {
    expect(navFollow([heading('g'), row('g', 'a')], [heading('none'), row('none', 'z'), row('none', 'a')], 'g')).toBe('none|a');
  });
});
