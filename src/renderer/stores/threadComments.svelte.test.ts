import { describe, it, expect, beforeEach } from 'vitest';
import { threadCommentStore } from './threadComments.svelte.js';

const SID = 'comments-session';
const KEY = `grove-bench:thread-comments:${SID}`;
const base = { msgId: 'm1', messageUuid: 'u1', quote: { exact: 'x', prefix: '', suffix: '' }, at: 0, passage: 'x', body: 'Yes' };

describe('threadCommentStore', () => {
  beforeEach(() => {
    threadCommentStore.clear(SID);
  });

  it('adds, edits and removes comments, keeping them in localStorage', () => {
    const a = threadCommentStore.add(SID, base);
    const b = threadCommentStore.add(SID, { ...base, body: 'No' });
    expect(threadCommentStore.list(SID).map((c) => c.body)).toEqual(['Yes', 'No']);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(2);

    threadCommentStore.update(SID, a.id, 'Yes, please');
    expect(threadCommentStore.list(SID)[0].body).toBe('Yes, please');

    threadCommentStore.remove(SID, b.id);
    expect(threadCommentStore.list(SID).map((c) => c.id)).toEqual([a.id]);
    expect(JSON.parse(localStorage.getItem(KEY)!)[0].body).toBe('Yes, please');
  });

  it('drops the ones sent and keeps any made since', () => {
    const sent = threadCommentStore.add(SID, base);
    const later = threadCommentStore.add(SID, base);
    threadCommentStore.removeMany(SID, [sent.id]);
    expect(threadCommentStore.list(SID).map((c) => c.id)).toEqual([later.id]);
    threadCommentStore.removeMany(SID, [later.id]);
    // Nothing left: nothing stored.
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('reads what an earlier run stored', () => {
    localStorage.setItem('grove-bench:thread-comments:other', JSON.stringify([{ ...base, id: 'tc-1', createdAt: 1 }]));
    expect(threadCommentStore.list('other').map((c) => c.id)).toEqual(['tc-1']);
    threadCommentStore.clear('other');
    expect(localStorage.getItem('grove-bench:thread-comments:other')).toBeNull();
  });

  it('cuts a long passage to size', () => {
    expect(threadCommentStore.add(SID, { ...base, passage: 'p'.repeat(3000) }).passage).toHaveLength(2000);
  });

  it('ignores storage that holds something else', () => {
    localStorage.setItem('grove-bench:thread-comments:broken', '{"not":"a list"}');
    expect(threadCommentStore.list('broken')).toEqual([]);
    localStorage.removeItem('grove-bench:thread-comments:broken');
  });
});
