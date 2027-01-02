import type { ReviewComment, ReviewDraft } from '../lib/diff-types.js';
import { saveText } from '../lib/saved-messages.js';
import { unsentStore } from './unsent.svelte.js';

/** Per-session review state for the Changes tab: which files the user has
 *  marked viewed (with the content hash they saw, so a later edit shows
 *  as "changed since viewed"), and line comments waiting to be sent to
 *  the agent as one prompt. Persisted in localStorage so a reload keeps it. */
interface SessionReview {
  viewed: Record<string, string>;
  comments: ReviewComment[];
}

const STORAGE_PREFIX = 'grove-bench:review:';
/** Open comment boxes are stored apart from the comments: they are written
 *  on every key typed. */
const DRAFTS_PREFIX = 'grove-bench:review-drafts:';
/** Between a thread's id and a linked project's folder in that project's
 *  review key (linkedReviewKey). */
const LINKED_SEPARATOR = '::linked::';
export const COMMENTS_NOT_SAVED = "There isn't room to save your comments, so they will be lost if Grove Bench closes.";

/** The review key for a thread's view of one of its linked projects
 *  (docs/linked-projects-plan.md): its viewed marks and comments are kept
 *  apart from the thread's own, which may name the same paths. */
export function linkedReviewKey(sessionId: string, repoPath: string): string {
  return `${sessionId}${LINKED_SEPARATOR}${repoPath}`;
}

function load(sessionId: string): SessionReview {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + sessionId);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SessionReview>;
      return { viewed: parsed.viewed ?? {}, comments: parsed.comments ?? [] };
    }
  } catch { /* storage unavailable or corrupt — start clean */ }
  return { viewed: {}, comments: [] };
}

/** Said in the thread's message box, also for a linked project's. */
function sayNotSaved(key: string): void {
  unsentStore.say(key.split(LINKED_SEPARATOR)[0], COMMENTS_NOT_SAVED, true);
}

function persist(sessionId: string, review: SessionReview): void {
  try {
    if (Object.keys(review.viewed).length === 0 && review.comments.length === 0) {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    } else if (!saveText(STORAGE_PREFIX + sessionId, JSON.stringify(review)) && review.comments.length > 0) {
      sayNotSaved(sessionId);
    }
  } catch { /* best-effort */ }
}

function loadDrafts(): Record<string, ReviewDraft[]> {
  const drafts: Record<string, ReviewDraft[]> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(DRAFTS_PREFIX)) continue;
      const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (Array.isArray(parsed)) drafts[key.slice(DRAFTS_PREFIX.length)] = parsed as ReviewDraft[];
    }
  } catch { /* storage unavailable or corrupt: none */ }
  return drafts;
}

let nextCommentId = 1;

class ReviewStore {
  bySession = $state<Record<string, SessionReview>>({});
  /** Sessions read from storage but not yet written to. Kept outside the
   *  reactive record so a read from inside a $derived never mutates state. */
  private loaded = new Map<string, SessionReview>();
  /** Open comment boxes and what's typed in them, by review key. Here
   *  rather than in the diff they're drawn in, so no text is lost when that
   *  goes: another file selected, the file gone from the list, the thread or
   *  Grove Bench closed. */
  private draftsByKey = $state<Record<string, ReviewDraft[]>>(loadDrafts());

  private get(sessionId: string): SessionReview {
    const live = this.bySession[sessionId];
    if (live) return live;
    let r = this.loaded.get(sessionId);
    if (!r) {
      r = load(sessionId);
      this.loaded.set(sessionId, r);
    }
    return r;
  }

  private set(sessionId: string, review: SessionReview): void {
    this.loaded.set(sessionId, review);
    this.bySession = { ...this.bySession, [sessionId]: review };
    persist(sessionId, review);
  }

  // ── Viewed ──
  // A file is stored with the content hash the user saw. Hashes are best-effort
  // (the main process may skip them for huge change sets or a transient git
  // failure), so an unknown hash never flips a verdict: a viewed file stays
  // viewed, and a file marked viewed without a hash matches any later content.
  // `file` names the comparison too (ReviewDiffPanel: viewedKey). Marks saved
  // before it did are under the bare path, which nothing asks for any more.

  private static ANY = '*';

  /** True when the file was marked viewed at its current content. */
  isViewed(sessionId: string, file: string, contentHash: string | undefined): boolean {
    const stored = this.get(sessionId).viewed[file];
    if (stored === undefined) return false;
    if (stored === ReviewStore.ANY || contentHash === undefined) return true;
    return stored === contentHash;
  }

  /** True when the file was marked viewed but its content changed since. */
  changedSinceViewed(sessionId: string, file: string, contentHash: string | undefined): boolean {
    const stored = this.get(sessionId).viewed[file];
    if (stored === undefined || stored === ReviewStore.ANY || contentHash === undefined) return false;
    return stored !== contentHash;
  }

  setViewed(sessionId: string, file: string, contentHash: string | undefined, viewed: boolean): void {
    const r = this.get(sessionId);
    const next = { ...r.viewed };
    if (viewed) next[file] = contentHash ?? ReviewStore.ANY;
    else delete next[file];
    this.set(sessionId, { ...r, viewed: next });
  }

  // ── Line comments ──

  getComments(sessionId: string): ReviewComment[] {
    return this.get(sessionId).comments;
  }

  addComment(sessionId: string, comment: Omit<ReviewComment, 'id' | 'createdAt'>): ReviewComment {
    const r = this.get(sessionId);
    const full: ReviewComment = { ...comment, id: `rc-${Date.now()}-${nextCommentId++}`, createdAt: Date.now() };
    this.set(sessionId, { ...r, comments: [...r.comments, full] });
    return full;
  }

  updateComment(sessionId: string, id: string, body: string): void {
    const r = this.get(sessionId);
    this.set(sessionId, { ...r, comments: r.comments.map(c => (c.id === id ? { ...c, body } : c)) });
  }

  removeComment(sessionId: string, id: string): void {
    this.removeComments(sessionId, [id]);
  }

  /** Drop several comments at once (those just posted to a PR). A box open
   *  on one of them stays if it was changed, now as a new comment's. */
  removeComments(sessionId: string, ids: readonly string[]): void {
    const drop = new Set(ids);
    const isOpen = (d: ReviewDraft) => !!d.commentId && drop.has(d.commentId);
    if (this.drafts(sessionId).some(isOpen)) {
      this.setDrafts(sessionId, this.drafts(sessionId)
        .filter((d) => !isOpen(d) || !this.isUntouched(sessionId, d))
        .map((d) => (isOpen(d) ? { ...d, commentId: undefined } : d)));
    }
    const r = this.get(sessionId);
    this.set(sessionId, { ...r, comments: r.comments.filter(c => !drop.has(c.id)) });
  }

  clearComments(sessionId: string): void {
    this.removeComments(sessionId, this.getComments(sessionId).map((c) => c.id));
  }

  // ── Open comment boxes ──

  drafts(key: string): ReviewDraft[] {
    return this.draftsByKey[key] ?? [];
  }

  private setDrafts(key: string, drafts: ReviewDraft[]): void {
    if (drafts.length > 0) this.draftsByKey[key] = drafts;
    else delete this.draftsByKey[key];
    this.persistDrafts(key);
  }

  private persistDrafts(key: string): void {
    try {
      const typed = this.drafts(key).filter((d) => !this.isUntouched(key, d));
      if (typed.length === 0) localStorage.removeItem(DRAFTS_PREFIX + key);
      else if (!saveText(DRAFTS_PREFIX + key, JSON.stringify(typed))) sayNotSaved(key);
    } catch { /* best-effort */ }
  }

  /** Whether closing this box would lose nothing. */
  isUntouched(key: string, draft: ReviewDraft): boolean {
    const text = draft.body.trim();
    return !text || (!!draft.commentId && this.getComments(key).some((c) => c.id === draft.commentId && c.body === text));
  }

  openDraft(key: string, draft: Omit<ReviewDraft, 'id'>): string {
    const id = `rd-${Date.now()}-${nextCommentId++}`;
    this.setDrafts(key, [...this.drafts(key), { ...draft, id }]);
    return id;
  }

  updateDraft(key: string, id: string, change: Partial<ReviewDraft>): void {
    const draft = this.drafts(key).find((d) => d.id === id);
    if (!draft) return;
    Object.assign(draft, change);
    this.persistDrafts(key);
  }

  closeDraft(key: string, id: string): void {
    this.setDrafts(key, this.drafts(key).filter((d) => d.id !== id));
  }

  /** Close the boxes of a comparison that have nothing typed in them. */
  closeUntouchedDrafts(key: string, context: string | undefined): void {
    const kept = this.drafts(key).filter((d) => (d.context ?? '') !== (context ?? '') || !this.isUntouched(key, d));
    if (kept.length < this.drafts(key).length) this.setDrafts(key, kept);
  }

  /** Make a box's text a comment, or the comment it changes, and close it. */
  saveDraft(key: string, id: string): void {
    const draft = this.drafts(key).find((d) => d.id === id);
    const body = draft?.body.trim();
    if (!draft || !body) return;
    const { id: _id, commentId, ...comment } = $state.snapshot(draft);
    this.closeDraft(key, id);
    if (commentId) this.updateComment(key, commentId, body);
    else this.addComment(key, { ...comment, body });
  }

  /** Drop a deleted thread's review state, its linked projects' too. */
  clear(sessionId: string): void {
    const linkedPrefix = sessionId + LINKED_SEPARATOR;
    const keys = [sessionId];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(STORAGE_PREFIX + linkedPrefix)) keys.push(key.slice(STORAGE_PREFIX.length));
        if (key?.startsWith(DRAFTS_PREFIX + linkedPrefix)) keys.push(key.slice(DRAFTS_PREFIX.length));
      }
    } catch { /* storage unavailable */ }
    for (const key of [...this.loaded.keys(), ...Object.keys(this.bySession), ...Object.keys(this.draftsByKey)]) {
      if (key.startsWith(linkedPrefix)) keys.push(key);
    }
    const drop = new Set(keys);
    for (const key of drop) {
      this.loaded.delete(key);
      this.setDrafts(key, []);
    }
    this.bySession = Object.fromEntries(Object.entries(this.bySession).filter(([key]) => !drop.has(key)));
    try {
      for (const key of drop) localStorage.removeItem(STORAGE_PREFIX + key);
    } catch { /* ignore */ }
  }
}

export const reviewStore = new ReviewStore();
