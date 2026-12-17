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

  describe('the open comment box', () => {
    const draft = { id: null, msgId: 'm1', messageUuid: 'u1', quote: { exact: 'x', prefix: '', suffix: '' }, at: 3, passage: 'x', body: '' };

    it('makes a new comment of what is typed, and none of an empty box', () => {
      threadCommentStore.openDraft(SID, { ...draft, body: '  8080  ' });
      expect(threadCommentStore.draft(SID)?.body).toBe('  8080  ');
      threadCommentStore.saveDraft(SID);
      expect(threadCommentStore.draft(SID)).toBeNull();
      expect(threadCommentStore.list(SID)).toEqual([expect.objectContaining({ msgId: 'm1', at: 3, body: '8080' })]);

      threadCommentStore.openDraft(SID, draft);
      threadCommentStore.saveDraft(SID);
      expect(threadCommentStore.list(SID)).toHaveLength(1);
    });

    it('saves the box open before when another opens', () => {
      const made = threadCommentStore.add(SID, base);
      threadCommentStore.openDraft(SID, { ...draft, id: made.id, body: 'Yes, please' });
      threadCommentStore.openDraft(SID, { ...draft, body: 'Other' });
      expect(threadCommentStore.list(SID).map((c) => c.body)).toEqual(['Yes, please']);
      expect(threadCommentStore.draft(SID)?.body).toBe('Other');
    });

    it('keeps a comment as it was when its box is emptied or closed', () => {
      const made = threadCommentStore.add(SID, base);
      threadCommentStore.openDraft(SID, { ...draft, id: made.id, body: '' });
      threadCommentStore.saveDraft(SID);
      threadCommentStore.openDraft(SID, { ...draft, id: made.id, body: 'Changed' });
      threadCommentStore.closeDraft(SID);
      expect(threadCommentStore.list(SID)[0].body).toBe('Yes');
    });

    it('closes when its comment goes, or the thread does', () => {
      const made = threadCommentStore.add(SID, base);
      threadCommentStore.openDraft(SID, { ...draft, id: made.id, body: 'Changed' });
      threadCommentStore.remove(SID, made.id);
      expect(threadCommentStore.draft(SID)).toBeNull();

      threadCommentStore.openDraft(SID, { ...draft, body: 'typed' });
      threadCommentStore.clear(SID);
      expect(threadCommentStore.draft(SID)).toBeNull();
      expect(threadCommentStore.list(SID)).toEqual([]);
    });
  });

  it('ignores storage that holds something else', () => {
    localStorage.setItem('grove-bench:thread-comments:broken', '{"not":"a list"}');
    expect(threadCommentStore.list('broken')).toEqual([]);
    localStorage.removeItem('grove-bench:thread-comments:broken');
  });
});
