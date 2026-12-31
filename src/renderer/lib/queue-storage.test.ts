import { describe, it, expect, beforeEach, vi } from 'vitest';
import { forgetFirstMessage, forgetQueue, loadQueues, saveFirstMessage, saveQueue } from './queue-storage.js';
import type { QueuedMessage } from '../stores/messages.svelte.js';
import { attachmentPayload, type AttachedFile } from './file-attachments.js';
import { buildOutgoingMessage } from './prompt-file-refs.js';

const item = (id: string, text = id): QueuedMessage => ({ id, displayText: text, outgoing: text });

beforeEach(() => localStorage.clear());

describe('queue-storage', () => {
  it('saves each thread\'s queue and loads them all back', () => {
    saveQueue('a', [item('1'), item('2')]);
    saveQueue('b', [item('3')]);

    const queues = loadQueues();

    expect(queues.a.map((m) => m.id)).toEqual(['1', '2']);
    expect(queues.b.map((m) => m.id)).toEqual(['3']);
  });

  it('forgets a queue once it is empty, or with its thread', () => {
    saveQueue('a', [item('1')]);
    saveQueue('a', []);
    saveQueue('b', [item('2')]);
    forgetQueue('b');

    expect(loadQueues()).toEqual({});
  });

  it("brings a new thread's first message back ahead of its queue, until main has it", () => {
    const first = { ...item('first-a', 'fix it'), first: true };
    saveFirstMessage('a', { displayText: 'fix it', outgoing: 'fix it' });
    saveQueue('a', [item('1')]);
    expect(loadQueues()).toEqual({ a: [first, item('1')] });
    localStorage.clear();
    // Whichever of the two is read first.
    saveQueue('a', [item('1')]);
    saveFirstMessage('a', { displayText: 'fix it', outgoing: 'fix it' });
    expect(loadQueues()).toEqual({ a: [first, item('1')] });

    forgetFirstMessage('a');
    expect(loadQueues()).toEqual({ a: [item('1')] });
    saveFirstMessage('b', { displayText: 'x', outgoing: 'x' });
    forgetQueue('b');
    expect(loadQueues().b).toBeUndefined();
  });

  it('keeps attachments once, and makes the images and files again on load', () => {
    const typed = { text: 'look', attachments: [
      { type: 'image' as const, name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' },
      { type: 'file' as const, name: 'b.pdf', dataUrl: 'data:application/pdf;base64,BBBB', mediaType: 'application/pdf', size: 3 },
    ] };
    const item: QueuedMessage = {
      id: '1', displayText: '[a.png, b.pdf] look', outgoing: 'look', typed,
      images: [{ data: 'AAAA', mediaType: 'image/png', name: 'a.png' }],
      files: [{ data: 'BBBB', mediaType: 'application/pdf', name: 'b.pdf' }],
    };
    saveQueue('a', [item]);

    expect(localStorage.getItem('grove-bench:queue:a')).not.toContain('"images"');
    expect(loadQueues().a).toEqual([item]);
  });

  it('removes the saved copy when a save fails, so a restart brings back nothing stale', () => {
    saveQueue('a', [item('1')]);
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    saveQueue('a', [item('2')]);

    expect(loadQueues().a).toBeUndefined();
    warn.mockRestore();
  });

  describe('attachments there is no room for', () => {
    const typed = (item: QueuedMessage, attachments: AttachedFile[]): QueuedMessage => ({ ...item, typed: { text: item.outgoing, attachments } });
    const big: AttachedFile = { type: 'image', name: 'big.png', dataUrl: `data:image/png;base64,${'A'.repeat(5_300_000)}` };
    const small: AttachedFile = { type: 'image', name: 'small.png', dataUrl: 'data:image/png;base64,BBBB' };

    it('are left out, the largest first, and named on the message that had them', () => {
      expect(saveQueue('a', [item('one'), typed(item('two'), [big, small]), typed(item('three'), [small])])).toBe('text');

      const [one, two, three] = loadQueues().a;
      expect(one).toEqual(item('one'));
      expect(two).toMatchObject({ outgoing: 'two', typed: { text: 'two', attachments: [small] }, lost: ['big.png'], images: [{ name: 'small.png', data: 'BBBB' }] });
      expect(three.lost).toBeUndefined();
      expect(three.images).toHaveLength(1);
      // Saved again, it still says so.
      expect(saveQueue('a', [two])).toBe('all');
      expect(loadQueues().a).toEqual([two]);
    });

    it("are left out of a new thread's first message", () => {
      const { id: _id, ...first } = typed(item('x', 'look at this'), [big]);
      expect(saveFirstMessage('a', first)).toBe('text');
      expect(loadQueues().a).toEqual([{ ...first, id: 'first-a', first: true, typed: { text: 'look at this', attachments: [] }, lost: ['big.png'] }]);
    });

    it('go from what is sent too, for a text file, which is in it', () => {
      const log: AttachedFile = { type: 'text', name: 'log.txt', content: `$& ${'x'.repeat(3_000_000)}` };
      const outgoing = buildOutgoingMessage(attachmentPayload([log]).tags, 'why?');
      expect(saveQueue('a', [{ id: '1', displayText: '[log.txt] why?', outgoing, typed: { text: 'why?', attachments: [log] } }])).toBe('text');
      expect(loadQueues().a).toEqual([{ id: '1', displayText: '[log.txt] why?', outgoing: 'why?', typed: { text: 'why?', attachments: [] }, lost: ['log.txt'] }]);
    });

    it('leave no old copy behind when the text has no room either', () => {
      saveQueue('a', [item('gone already')]);
      const setItem = vi.mocked(localStorage.setItem);
      const real = setItem.getMockImplementation()!;
      setItem.mockImplementation(() => { throw new Error('QuotaExceededError'); });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(saveQueue('a', [typed(item('two'), [small])])).toBe('none');
      } finally {
        setItem.mockImplementation(real);
        warn.mockRestore();
      }
      expect(loadQueues()).toEqual({});
    });
  });

  it('skips damaged entries, other versions and items that are not messages', () => {
    localStorage.setItem('grove-bench:queue:bad', '{not json');
    localStorage.setItem('grove-bench:queue:old', JSON.stringify({ v: 0, items: [item('1')] }));
    localStorage.setItem('grove-bench:queue:mixed', JSON.stringify({ v: 1, items: [item('2'), { id: 3 }, null, { ...item('5'), lost: 'x' }, { ...item('6'), lost: [1, 'a.png'] }] }));
    localStorage.setItem('grove-bench:other', JSON.stringify({ v: 1, items: [item('4')] }));

    expect(loadQueues()).toEqual({ mixed: [item('2'), item('5'), { ...item('6'), lost: ['a.png'] }] });
  });
});
