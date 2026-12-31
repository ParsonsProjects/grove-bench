import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AttachedFile } from '../lib/file-attachments.js';

const SID = 's1';
const KEY = `grove-bench:prompt-stash:${SID}`;
const image = (size = 4): AttachedFile => ({ type: 'image', name: 'a.png', dataUrl: `data:image/png;base64,${'A'.repeat(size)}` });
const notes: AttachedFile = { type: 'text', name: 'notes.txt', content: 'hi' };

/** The store as the app has it when it starts. */
async function start() {
  vi.resetModules();
  return (await import('./promptStash.svelte.js')).promptStash;
}

beforeEach(() => localStorage.clear());

describe('promptStash', () => {
  it('keeps each thread\'s messages over a restart, newest first', async () => {
    const stash = await start();
    expect(stash.add(SID, 'one', [image()])).toBe('all');
    stash.add(SID, 'two', []);
    stash.add('s2', 'other', []);

    const again = await start();
    expect(again.list(SID).map((p) => p.text)).toEqual(['two', 'one']);
    expect(again.list(SID)[1].attachments).toEqual([image()]);
    expect(again.list('s2').map((p) => p.text)).toEqual(['other']);
  });

  it('puts what the box held where the one taken out was', async () => {
    const stash = await start();
    for (const text of ['one', 'two', 'three']) stash.add(SID, text, []);
    const back = stash.swap(SID, stash.list(SID)[1].id, { text: 'typed', attachments: [notes] });

    expect(back?.item.text).toBe('two');
    expect(stash.list(SID).map((p) => p.text)).toEqual(['three', 'typed', 'one']);
    expect(stash.swap(SID, 'gone', { text: '', attachments: [] })).toBeNull();
  });

  it('leaves nothing in storage once the last one is taken out of an empty box', async () => {
    const stash = await start();
    stash.add(SID, 'one', []);
    stash.swap(SID, stash.list(SID)[0].id, { text: ' ', attachments: [] });

    expect(stash.list(SID)).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('saves the text without images and files that are too big', async () => {
    const stash = await start();
    stash.add(SID, '', [image(2_000_000)]);
    expect(stash.add(SID, 'look', [image(2_000_000), notes])).toBe('text');
    expect(stash.list(SID)[0].attachments).toHaveLength(2);

    const again = await start();
    // The one that was only an image has nothing left to bring back.
    expect(again.list(SID)).toEqual([expect.objectContaining({ text: 'look', attachments: [notes] })]);
  });

  it('counts what other threads saved, so the queue and settings have room', async () => {
    const stash = await start();
    expect(stash.add(SID, 'one', [image(1_400_000)])).toBe('all');
    expect(stash.add('s2', 'two', [image(1_400_000)])).toBe('text');

    const again = await start();
    expect(again.list(SID)[0].attachments).toHaveLength(1);
    expect(again.list('s2')).toEqual([expect.objectContaining({ text: 'two', attachments: [] })]);
  });

  it('leaves out text files, then the longest message, before the others', async () => {
    const stash = await start();
    stash.add(SID, 'one', []);
    stash.add(SID, 'two', [{ type: 'text', name: 'log.txt', content: 'x'.repeat(3_000_000) }]);
    expect((await start()).list(SID).map((p) => [p.text, p.attachments.length])).toEqual([['two', 0], ['one', 0]]);

    expect(stash.add(SID, 'y'.repeat(3_000_000), [])).toBe('part');
    expect(stash.list(SID)).toHaveLength(3);
    expect((await start()).list(SID).map((p) => p.text)).toEqual(['two', 'one']);
  });

  it('keeps no old copy when storage is full', async () => {
    const stash = await start();
    stash.add(SID, 'one', []);
    const setItem = vi.mocked(localStorage.setItem);
    const before = setItem.getMockImplementation();
    setItem.mockImplementation(() => { throw new Error('QuotaExceededError'); });
    try {
      expect(stash.add(SID, 'two', [])).toBe('part');
    } finally {
      setItem.mockImplementation(before!);
    }
    expect(stash.list(SID)).toHaveLength(2);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('skips what it can\'t read', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: 'a', text: 'ok', attachments: [] }, null, { id: 3 }]));
    localStorage.setItem('grove-bench:prompt-stash:bad', '{not json');
    const stash = await start();
    expect(stash.list(SID).map((p) => p.text)).toEqual(['ok']);
    expect(stash.list('bad')).toEqual([]);
    localStorage.setItem('grove-bench:prompt-stash:files', JSON.stringify([{ id: 'a', text: 'ok', attachments: [null, { type: 'image' }, notes] }]));
    expect(stash.list('files')).toEqual([{ id: 'a', text: 'ok', attachments: [notes] }]);
  });
});
