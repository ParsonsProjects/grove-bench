import type { TextQuote } from '../../shared/types.js';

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
    else localStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify(comments));
  } catch { /* best-effort */ }
}

let nextCommentId = 1;

class ThreadCommentStore {
  bySession = $state<Record<string, ThreadComment[]>>({});
  /** A comment to show in the thread (the comments bar's Go to): its box
   *  opens there. Consumed by the thread's OutputPanel. */
  openRequest = $state<{ sessionId: string; id: string } | null>(null);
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
    this.set(sessionId, this.list(sessionId).filter((c) => c.id !== id));
  }

  /** Drop these comments (sent with a message, or put in the prompt), and
   *  keep any added since. */
  removeMany(sessionId: string, ids: readonly string[]): void {
    const drop = new Set(ids);
    this.set(sessionId, this.list(sessionId).filter((c) => !drop.has(c.id)));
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
    const { [sessionId]: _gone, ...rest } = this.bySession;
    this.bySession = rest;
    try {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    } catch { /* ignore */ }
  }
}

export const threadCommentStore = new ThreadCommentStore();
