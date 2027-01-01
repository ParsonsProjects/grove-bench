import { describe, it, expect } from 'vitest';
import { flushSync } from 'svelte';
import { rawRecord } from './raw-record.svelte.js';

describe('rawRecord', () => {
  it('reruns what reads a key when that key changes, and nothing else', () => {
    const record = rawRecord<number[]>({ a: [1] });
    const seen: string[] = [];
    const stop = $effect.root(() => {
      $effect(() => { seen.push(`a ${record.a?.length}`); });
      $effect(() => { seen.push(`b ${record.b?.length}`); });
    });
    flushSync();
    expect(seen.splice(0)).toEqual(['a 1', 'b undefined']);

    record.a = [1, 2];
    flushSync();
    expect(seen.splice(0)).toEqual(['a 2']);
    record.b = [];
    flushSync();
    expect(seen.splice(0)).toEqual(['b 0']);
    delete record.a;
    flushSync();
    expect(seen.splice(0)).toEqual(['a undefined']);
    stop();
  });

  it('keeps each value as it is', () => {
    const list = [{ id: 1 }];
    const record = rawRecord({ a: list });
    expect(record.a).toBe(list);
    expect({ ...record }.a).toBe(list);
    record.b = list;
    expect(Object.entries(record)).toEqual([['a', list], ['b', list]]);
    expect(record.b).toBe(list);
    expect('c' in record).toBe(false);
  });
});
