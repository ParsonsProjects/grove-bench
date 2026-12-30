import { describe, it, expect } from 'vitest';
import { ThreadHistory } from './threadHistory.svelte.js';

const any = () => true;

function visited(...ids: string[]): ThreadHistory {
  const history = new ThreadHistory();
  for (const id of ids) history.opened(id);
  return history;
}

/** Every thread Back goes to from here, nearest first. */
function allBack(history: ThreadHistory, open: string | null): string[] {
  const seen: string[] = [];
  for (let id = history.go(-1, open, any); id !== null; id = history.go(-1, id, any)) seen.push(id);
  return seen;
}

describe('ThreadHistory', () => {
  it('has nowhere to go at first', () => {
    const history = new ThreadHistory();
    expect(history.go(-1, null, any)).toBeNull();
    expect(history.go(1, null, any)).toBeNull();
  });

  it('adds nothing when the same thread is opened again, after the landing too', () => {
    const history = visited('a', 'b', 'b');
    expect(allBack(history, 'b')).toEqual(['a']);
  });

  it('drops the way forward once another thread is opened, but not the same one', () => {
    const history = visited('a', 'b', 'c');
    history.go(-1, 'c', any);
    history.opened('b'); // as the store does on going there
    expect(history.peek(1, 'b', any)).toBe('c');
    history.opened('d');
    expect(history.peek(1, 'd', any)).toBeNull();
    expect(allBack(history, 'd')).toEqual(['b', 'a']);
  });

  it('looks without moving', () => {
    const history = visited('a', 'b', 'c');
    expect(history.peek(-1, 'c', any)).toBe('b');
    expect(history.peek(-1, 'c', any)).toBe('b');
    expect(history.peek(1, 'c', any)).toBeNull();
  });

  it('stays where it is when nothing that way can be gone to', () => {
    const history = visited('a', 'b');
    expect(history.go(-1, 'b', () => false)).toBeNull();
    expect(history.go(-1, 'b', any)).toBe('a');
  });

  it('passes over the open thread, both ways', () => {
    const history = visited('a', 'x', 'a', 'x', 'a', 'b');
    const notX = (id: string) => id !== 'x';
    expect(history.go(-1, 'b', notX)).toBe('a');
    expect(history.go(-1, 'a', notX)).toBeNull();
    expect(history.go(1, 'a', notX)).toBe('b');
  });

  it('keeps its place as threads before and after it are deleted', () => {
    const history = visited('a', 'b', 'a', 'c', 'd');
    history.go(-1, 'd', any); // on c
    history.forget('a');
    expect(history.peek(-1, 'c', any)).toBe('b');
    expect(history.peek(1, 'c', any)).toBe('d');
    history.forget('d');
    expect(history.peek(1, 'c', any)).toBeNull();
  });

  it('can still go forward once the first thread, open, is deleted', () => {
    const history = visited('a', 'b');
    history.go(-1, 'b', any);
    history.forget('a');
    expect(history.peek(-1, null, any)).toBeNull();
    expect(history.go(1, null, any)).toBe('b');
  });

  it('keeps the last 50', () => {
    const history = visited(...Array.from({ length: 60 }, (_, i) => `t${i}`));
    const back = allBack(history, 't59');
    expect(back).toHaveLength(49);
    expect(back.at(-1)).toBe('t10');
  });
});
