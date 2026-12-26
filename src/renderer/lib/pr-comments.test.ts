import { describe, expect, it } from 'vitest';
import type { PrReviewComment } from '../../shared/types.js';
import { commentMarkdown, commentThreads, moreOnGitHub, threadMarked, threadsToSend } from './pr-comments.js';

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

it('says GitHub has more once one kind fills its page', () => {
  const many = (kind: string, n: number) => Array.from({ length: n }, (_, i) => comment(`${kind}-${i}`));
  expect(moreOnGitHub([...many('comment', 99), ...many('review', 99)])).toBe(false);
  expect(moreOnGitHub(many('discussion', 100))).toBe(true);
});

describe('commentMarkdown', () => {
  it('makes pictures links and drops what bots hide', () => {
    expect(commentMarkdown('<!-- bot -->Look: ![a shot](https://x.example/a.png "title")')).toBe('Look: [a shot](https://x.example/a.png)');
    expect(commentMarkdown('![](https://x.example/a.png)')).toBe('[image](https://x.example/a.png)');
    expect(commentMarkdown('<img width="3" src="https://x.example/b.png" alt="b">')).toBe('<a href="https://x.example/b.png">image</a>');
  });

  it('drops a hidden note that only shows once another is taken out', () => {
    expect(commentMarkdown('a<!-<!-- x -->- hidden -->b')).toBe('ab');
  });
});
