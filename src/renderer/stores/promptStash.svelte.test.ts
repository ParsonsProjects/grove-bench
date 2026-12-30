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

  it('keeps no old copy when it can\'t save', async () => {
    const stash = await start();
    stash.add(SID, 'one', []);
    const full = () => { throw new Error('QuotaExceededError'); };
    vi.mocked(localStorage.setItem).mockImplementationOnce(full).mockImplementationOnce(full);

    expect(stash.add(SID, 'two', [])).toBe('none');
    expect(stash.list(SID)).toHaveLength(2);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('skips what it can\'t read', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: 'a', text: 'ok', attachments: [] }, null, { id: 3 }]));
    localStorage.setItem('grove-bench:prompt-stash:bad', '{not json');
    const stash = await start();
    expect(stash.list(SID).map((p) => p.text)).toEqual(['ok']);
    expect(stash.list('bad')).toEqual([]);
  });
});
