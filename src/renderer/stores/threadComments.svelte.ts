import type { TextQuote } from '../../shared/types.js';
import { saveText } from '../lib/saved-messages.js';
import { COMMENTS_NOT_SAVED } from './review.svelte.js';
import { unsentStore } from './unsent.svelte.js';

/**
 * Comments on passages of a thread, waiting to go to the agent with the
 * next message (lib/thread-comment-reply.ts): a reply to each part of a long
 * answer, written where that part is. Kept per thread in localStorage, as
 * the Changes tab's line comments are (review.svelte.ts), so a reload keeps
 * them.
 */
export interface ThreadComment {
  id: string;
  /** The row it was made on. Message ids are new each run, so after a
   *  restart the comment is found by `messageUuid`. */
  msgId: string | null;
  /** The message's event uuid, which lasts. Null for a message without one. */
  messageUuid: string | null;
  quote: TextQuote;
  /** Where the passage starts in its message (text-anchor.ts: quoteOf), to
   *  order the comments on one message. */
  at: number;
  /** The passage as selected, its links written in as Markdown: what the
   *  reply quotes. */
  passage: string;
  body: string;
  createdAt: number;
}

/** The comment box open in a thread (OutputPanel): a new comment (`id`
 *  null) or one made before, and what's typed in it. Kept here rather than
 *  in the thread, so a message sent meanwhile takes what's typed
 *  (PromptEditor). */
export interface CommentDraft {
  id: string | null;
  msgId: string | null;
  messageUuid: string | null;
  quote: TextQuote;
  at: number;
  passage: string;
  body: string;
}

const STORAGE_PREFIX = 'grove-bench:thread-comments:';
/** Longest passage a comment quotes, as a bookmark keeps (bookmarks.ts). */
const MAX_PASSAGE = 2000;

function load(sessionId: string): ThreadComment[] {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + sessionId);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as ThreadComment[]) : [];
  } catch {
    return [];
  }
}

function persist(sessionId: string, comments: ThreadComment[]): void {
  try {
    if (comments.length === 0) localStorage.removeItem(STORAGE_PREFIX + sessionId);
    else if (!saveText(STORAGE_PREFIX + sessionId, JSON.stringify(comments))) unsentStore.say(sessionId, COMMENTS_NOT_SAVED, true);
  } catch { /* best-effort */ }
}

let nextCommentId = 1;

class ThreadCommentStore {
  bySession = $state<Record<string, ThreadComment[]>>({});
  /** A comment to show in the thread (the comments bar's Go to): its box
   *  opens there. Consumed by the thread's OutputPanel. */
  openRequest = $state<{ sessionId: string; id: string } | null>(null);
  /** Each thread's open comment box. Not stored: a reload closes it. */
  drafts = $state<Record<string, CommentDraft>>({});
  /** Threads read from storage but not yet written to. Kept outside the
   *  reactive record so a read from inside a $derived never mutates state. */
  private loaded = new Map<string, ThreadComment[]>();

  list(sessionId: string): ThreadComment[] {
    const live = this.bySession[sessionId];
    if (live) return live;
    let comments = this.loaded.get(sessionId);
    if (!comments) {
      comments = load(sessionId);
      this.loaded.set(sessionId, comments);
    }
    return comments;
  }

  private set(sessionId: string, comments: ThreadComment[]): void {
    this.loaded.set(sessionId, comments);
    this.bySession = { ...this.bySession, [sessionId]: comments };
    persist(sessionId, comments);
  }

  add(sessionId: string, comment: Omit<ThreadComment, 'id' | 'createdAt'>): ThreadComment {
    const full: ThreadComment = {
      ...comment,
      passage: comment.passage.slice(0, MAX_PASSAGE),
      id: `tc-${Date.now()}-${nextCommentId++}`,
      createdAt: Date.now(),
    };
    this.set(sessionId, [...this.list(sessionId), full]);
    return full;
  }

  update(sessionId: string, id: string, body: string): void {
    this.set(sessionId, this.list(sessionId).map((c) => (c.id === id ? { ...c, body } : c)));
  }

  remove(sessionId: string, id: string): void {
    this.removeMany(sessionId, [id]);
  }

  /** Drop these comments (sent with a message, or put in the prompt), and
   *  keep any added since. A box open on one of them closes. */
  removeMany(sessionId: string, ids: readonly string[]): void {
    const drop = new Set(ids);
    this.set(sessionId, this.list(sessionId).filter((c) => !drop.has(c.id)));
    const open = this.drafts[sessionId];
    if (open?.id != null && drop.has(open.id)) this.closeDraft(sessionId);
  }

  draft(sessionId: string): CommentDraft | null {
    return this.drafts[sessionId] ?? null;
  }

  /** Open a comment box, keeping what was typed in the one open before. */
  openDraft(sessionId: string, draft: CommentDraft): void {
    this.saveDraft(sessionId);
    this.drafts[sessionId] = draft;
  }

  /** Close the open box, dropping what's typed in it. */
  closeDraft(sessionId: string): void {
    if (sessionId in this.drafts) delete this.drafts[sessionId];
  }

  /** Keep what's typed in the open box, and close it (Save, another box
   *  opening, a message sent). An empty box keeps a comment as it was, and
   *  makes no new one. */
  saveDraft(sessionId: string): void {
    const open = this.drafts[sessionId];
    if (!open) return;
    const { id, body, ...rest } = $state.snapshot(open);
    this.closeDraft(sessionId);
    const text = body.trim();
    if (!text) return;
    if (id !== null) this.update(sessionId, id, text);
    else this.add(sessionId, { ...rest, body: text });
  }

  requestOpen(sessionId: string, id: string): void {
    this.openRequest = { sessionId, id };
  }

  clearOpenRequest(): void {
    this.openRequest = null;
  }

  /** Forget a deleted thread's comments, its storage too. */
  clear(sessionId: string): void {
    this.loaded.delete(sessionId);
    this.closeDraft(sessionId);
    const { [sessionId]: _gone, ...rest } = this.bySession;
    this.bySession = rest;
    try {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    } catch { /* ignore */ }
  }
}

export const threadCommentStore = new ThreadCommentStore();
