import { describe, it, expect, beforeEach, vi } from 'vitest';
import { linkedReviewKey, reviewStore } from './review.svelte.js';

const SID = 'review-session';

beforeEach(() => {
  reviewStore.clear(SID);
  localStorage.clear();
});

describe('reviewStore — viewed', () => {
  it('marks viewed at a content hash and clears when the hash changes', () => {
    reviewStore.setViewed(SID, 'a.ts', 'h1', true);
    expect(reviewStore.isViewed(SID, 'a.ts', 'h1')).toBe(true);
    expect(reviewStore.changedSinceViewed(SID, 'a.ts', 'h1')).toBe(false);

    expect(reviewStore.isViewed(SID, 'a.ts', 'h2')).toBe(false);
    expect(reviewStore.changedSinceViewed(SID, 'a.ts', 'h2')).toBe(true);

    reviewStore.setViewed(SID, 'a.ts', 'h2', false);
    expect(reviewStore.changedSinceViewed(SID, 'a.ts', 'h2')).toBe(false);
  });

  it('does not flip the verdict when the hash is unknown', () => {
    reviewStore.setViewed(SID, 'a.ts', 'h1', true);
    expect(reviewStore.isViewed(SID, 'a.ts', undefined)).toBe(true);
    expect(reviewStore.changedSinceViewed(SID, 'a.ts', undefined)).toBe(false);
    // Marked viewed without a hash: matches whatever content shows up later.
    reviewStore.setViewed(SID, 'b.ts', undefined, true);
    expect(reviewStore.isViewed(SID, 'b.ts', 'later')).toBe(true);
    expect(reviewStore.changedSinceViewed(SID, 'b.ts', 'later')).toBe(false);
  });

  it('persists to localStorage and reloads', async () => {
    reviewStore.setViewed(SID, 'a.ts', 'h1', true);
    // A reload starts a new store with nothing in memory, so it can only
    // know what was stored.
    vi.resetModules();
    const { reviewStore: reloaded } = await import('./review.svelte.js');
    expect(reloaded).not.toBe(reviewStore);
    expect(reloaded.isViewed(SID, 'a.ts', 'h1')).toBe(true);
  });
});

describe('reviewStore — comments', () => {
  it('adds, updates, removes, and clears comments', () => {
    const c = reviewStore.addComment(SID, { filePath: 'a.ts', side: 'new', startLine: 1, endLine: 2, snippet: 'x', body: 'first' });
    expect(reviewStore.getComments(SID)).toHaveLength(1);
    reviewStore.updateComment(SID, c.id, 'edited');
    expect(reviewStore.getComments(SID)[0].body).toBe('edited');
    reviewStore.addComment(SID, { filePath: 'b.ts', side: 'old', startLine: 3, endLine: 3, snippet: '', body: 'second' });
    reviewStore.removeComment(SID, c.id);
    expect(reviewStore.getComments(SID).map(c => c.body)).toEqual(['second']);
    reviewStore.clearComments(SID);
    expect(reviewStore.getComments(SID)).toEqual([]);
  });
});

describe('reviewStore — linked projects', () => {
  const linked = linkedReviewKey('s-linked', '/code/billing');

  it("keeps a linked project's marks apart from the thread's own, for the same path", () => {
    reviewStore.setViewed(linked, 'src/a.ts', 'h1', true);
    expect(reviewStore.isViewed(linked, 'src/a.ts', 'h1')).toBe(true);
    expect(reviewStore.isViewed('s-linked', 'src/a.ts', 'h1')).toBe(false);
    reviewStore.clear('s-linked');
  });

  it("clears a deleted thread's linked projects' state with its own, stored or not", () => {
    reviewStore.setViewed('s-linked', 'src/own.ts', 'h0', true);
    reviewStore.setViewed(linked, 'src/a.ts', 'h1', true);
    reviewStore.addComment(linked, { filePath: 'src/a.ts', startLine: 1, endLine: 1, side: 'new', snippet: 'x', body: 'fix' });
    // Another thread's are kept.
    const other = linkedReviewKey('s-other', '/code/billing');
    reviewStore.setViewed(other, 'src/a.ts', 'h1', true);

    reviewStore.clear('s-linked');

    expect(reviewStore.isViewed('s-linked', 'src/own.ts', 'h0')).toBe(false);
    expect(reviewStore.isViewed(linked, 'src/a.ts', 'h1')).toBe(false);
    expect(reviewStore.getComments(linked)).toEqual([]);
    expect(localStorage.getItem(`grove-bench:review:${linked}`)).toBeNull();
    expect(reviewStore.isViewed(other, 'src/a.ts', 'h1')).toBe(true);
    reviewStore.clear('s-other');
  });
});

describe('reviewStore: open comment boxes', () => {
  const box = { filePath: 'a.ts', side: 'new' as const, startLine: 1, endLine: 1, snippet: 'x', body: '' };

  it('makes a comment of what was typed, or changes the one it is about', () => {
    const id = reviewStore.openDraft(SID, box);
    reviewStore.saveDraft(SID, id); // nothing typed: stays open
    expect(reviewStore.drafts(SID)).toHaveLength(1);
    reviewStore.updateDraft(SID, id, { body: ' first ' });
    reviewStore.saveDraft(SID, id);
    expect(reviewStore.drafts(SID)).toEqual([]);
    const [made] = reviewStore.getComments(SID);
    expect(made).toMatchObject({ ...box, body: 'first' });

    const change = reviewStore.openDraft(SID, { ...box, body: 'second', commentId: made.id });
    reviewStore.saveDraft(SID, change);
    expect(reviewStore.getComments(SID)).toEqual([{ ...made, body: 'second' }]);

    // Sent while it was being changed: the change is a comment of its own.
    const late = reviewStore.openDraft(SID, { ...box, body: 'third', commentId: made.id });
    reviewStore.openDraft(SID, { ...box, body: 'second', commentId: made.id });
    reviewStore.clearComments(SID);
    expect(reviewStore.drafts(SID).map((d) => d.body)).toEqual(['third']);
    reviewStore.saveDraft(SID, late);
    expect(reviewStore.getComments(SID).map((c) => c.body)).toEqual(['third']);
  });

  it('closes the ones with nothing typed, of one comparison', () => {
    const made = reviewStore.addComment(SID, { ...box, body: 'as it was' });
    reviewStore.openDraft(SID, box);
    reviewStore.openDraft(SID, { ...box, body: 'as it was', commentId: made.id });
    reviewStore.openDraft(SID, { ...box, body: 'typed' });
    reviewStore.openDraft(SID, { ...box, context: 'branch vs main' });
    reviewStore.closeUntouchedDrafts(SID, undefined);
    expect(reviewStore.drafts(SID).map((d) => [d.body, d.context])).toEqual([['typed', undefined], ['', 'branch vs main']]);
  });

  it('keeps what was typed after a restart, until the thread is deleted', async () => {
    const id = reviewStore.openDraft(SID, box);
    reviewStore.updateDraft(SID, id, { body: 'half a thou' });
    const linked = linkedReviewKey(SID, '/code/billing');
    reviewStore.openDraft(linked, { ...box, body: 'linked' });
    vi.resetModules();
    const { reviewStore: reloaded } = await import('./review.svelte.js');
    expect(reloaded.drafts(SID).map((d) => d.body)).toEqual(['half a thou']);
    reloaded.clear(SID);
    expect(reloaded.drafts(SID)).toEqual([]);
    expect(reloaded.drafts(linked)).toEqual([]);
    expect(localStorage).toHaveLength(0);
  });
});
