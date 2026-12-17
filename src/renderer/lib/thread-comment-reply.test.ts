import { describe, it, expect } from 'vitest';
import { commentReply, inThreadOrder } from './thread-comment-reply.js';
import type { ThreadComment } from '../stores/threadComments.svelte.js';
import type { ChatMessage } from '../stores/messages.svelte.js';

function comment(id: string, over: Partial<ThreadComment> = {}): ThreadComment {
  return {
    id,
    msgId: null,
    messageUuid: null,
    quote: { exact: id, prefix: '', suffix: '' },
    at: 0,
    passage: `passage ${id}`,
    body: `body ${id}`,
    createdAt: 0,
    ...over,
  };
}

const messages = [
  { kind: 'text', id: 'm1', text: 'first', uuid: 'u1' },
  { kind: 'text', id: 'm2', text: 'second', uuid: 'u2' },
] as ChatMessage[];

describe('inThreadOrder', () => {
  it('orders comments by where their passages are in the thread', () => {
    const list = [
      comment('late', { msgId: 'm2', at: 0 }),
      comment('second-in-m1', { msgId: 'm1', at: 20 }),
      comment('first-in-m1', { msgId: 'm1', at: 3 }),
    ];
    expect(inThreadOrder(list, messages).map((c) => c.id)).toEqual(['first-in-m1', 'second-in-m1', 'late']);
  });

  it("finds a message by its uuid when the comment's row id is from an earlier run", () => {
    const list = [comment('b', { msgId: 'old-2', messageUuid: 'u2' }), comment('a', { msgId: 'old-1', messageUuid: 'u1' })];
    expect(inThreadOrder(list, messages).map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('puts comments whose message is not loaded last, in the order they were made', () => {
    const list = [comment('gone-1', { msgId: 'x' }), comment('here', { msgId: 'm2' }), comment('gone-2')];
    expect(inThreadOrder(list, messages).map((c) => c.id)).toEqual(['here', 'gone-1', 'gone-2']);
  });
});

describe('commentReply', () => {
  it('quotes each passage with its comment under it, after what was typed', () => {
    const list = [
      comment('a', { passage: 'Should we use Redis?\n\nIt adds a service.', body: 'No, keep it in memory.' }),
      comment('b', { passage: 'Which port?', body: '  8080  ' }),
    ];
    expect(commentReply(list, '  Thanks, a few answers:  ')).toBe([
      'Thanks, a few answers:',
      '',
      '> Should we use Redis?',
      '>',
      '> It adds a service.',
      '',
      'No, keep it in memory.',
      '',
      '> Which port?',
      '',
      '8080',
    ].join('\n'));
  });

  it('is the comments alone when nothing was typed', () => {
    expect(commentReply([comment('a', { passage: 'Q?', body: 'A.' })], '')).toBe('> Q?\n\nA.');
  });
});
