import { describe, expect, it } from 'vitest';
import type { PrReviewComment } from '../../shared/types.js';
import { commentThreads, listThreads, shownComments, threadMarked, threadsToSend } from './pr-comments.js';

const comment = (id: string, over: Partial<PrReviewComment> = {}): PrReviewComment => ({ id, author: 'alice', authorAssociation: 'MEMBER', body: id, ...over });

describe('commentThreads', () => {
  it('puts replies under the comment they answer, the thread last written in first', () => {
    const threads = commentThreads([
      comment('comment-1', { path: 'a.ts', line: 3, createdAt: '2026-01-01T00:00:00Z' }),
      comment('discussion-2', { createdAt: '2026-01-02T00:00:00Z' }),
      comment('comment-3', { path: 'a.ts', line: 3, replyTo: 'comment-1', createdAt: '2026-01-03T00:00:00Z' }),
    ]);
    expect(threads.map((t) => t.comments.map((c) => c.id))).toEqual([['comment-1', 'comment-3'], ['discussion-2']]);
    expect(threads[0]).toMatchObject({ id: 'comment-1', path: 'a.ts', line: 3, resolved: false, outdated: false });
  });

  it('keeps replies together when the comment they answer is missing', () => {
    const threads = commentThreads([comment('comment-2', { replyTo: 'comment-1' }), comment('comment-3', { replyTo: 'comment-1' })]);
    expect(threads.map((t) => t.comments.length)).toEqual([2]);
  });
});

describe('listThreads', () => {
  const threads = ['a', 'b', 'c', 'd'].map((id) => commentThreads([comment(id, { resolved: id === 'c' ? true : undefined })])[0]);
  const ids = (writing: string[], drawn = { open: ['c', 'b', 'a'], settled: [] as string[] }) => {
    const { open, settled } = listThreads(threads, (t) => t.resolved, new Set(writing), drawn);
    return [open, settled].map((list) => list.map((t) => t.id).join(''));
  };

  it('keeps each card in its place while a reply is written, and lists them as they come otherwise', () => {
    expect(ids([])).toEqual(['abd', 'c']);
    expect(ids(['b'])).toEqual(['bad', 'c']);
    // Resolved meanwhile, or while the tab was closed.
    expect(ids(['c'])).toEqual(['cbad', '']);
    expect(ids(['c'], { open: [], settled: [] })).toEqual(['abcd', '']);
    // A reply to one you had dismissed.
    expect(ids(['a'], { open: ['d'], settled: ['a'] })).toEqual(['db', 'ac']);
  });
});

describe('what has been sent', () => {
  const list = [
    comment('comment-1'),
    comment('comment-2', { replyTo: 'comment-1', mine: true }),
    comment('comment-3'),
    comment('comment-4', { resolved: true }),
  ];
  const left = (...sent: string[]) => threadsToSend(list, new Set(sent), new Set()).map((t) => t.id);

  it("counts a thread as sent whatever you replied, until someone else does", () => {
    const [thread] = commentThreads(list.slice(0, 2));
    expect(threadMarked(thread, new Set(['comment-1']))).toBe(true);
    const [answered] = commentThreads([...list.slice(0, 2), comment('comment-9', { replyTo: 'comment-1' })]);
    expect(threadMarked(answered, new Set(['comment-1']))).toBe(false);
  });

  it('sends the open threads not sent yet, or all of them again', () => {
    expect(left()).toEqual(['comment-1', 'comment-3']);
    expect(left('comment-1')).toEqual(['comment-3']);
    expect(left('comment-1', 'comment-3')).toEqual(['comment-1', 'comment-3']);
    // Never a dismissed one.
    expect(threadsToSend(list, new Set(), new Set(['comment-1'])).map((t) => t.id)).toEqual(['comment-3']);
  });
});

it('leaves out comments that show nothing', () => {
  const said = comment('discussion-1', { body: 'Done<!-- bot -->' });
  expect(shownComments([said, comment('discussion-2', { body: '<!-- bot -->' })])).toEqual([said]);
});

describe('shownComments', () => {
  it('leaves out only those that show nothing, whatever else there is', () => {
    const list = [comment('a'), comment('note', { body: '<!-- for bots -->' }), comment('deep', { body: '> '.repeat(32_000) }), comment('tags', { body: '<b>'.repeat(20_000) }), comment('b')];
    expect(shownComments(list).map((c) => c.id)).toEqual(['a', 'deep', 'tags', 'b']);
  });
});
