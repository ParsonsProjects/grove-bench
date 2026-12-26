import type { PrReviewComment } from '../../shared/types.js';

/** A comment on a PR with its replies: a thread on a line of code, or one
 *  comment by itself (a review's words, or one on the PR as a whole). */
export interface PrCommentThread {
  /** Its first comment's id. */
  id: string;
  comments: PrReviewComment[];
  path?: string;
  line?: number;
  resolved: boolean;
  outdated: boolean;
}

/** GitHub is asked for this many of each kind (prReviewComments in main). */
const PAGE = 100;

/** The comments as threads, the ones last written in first. Threads with no
 *  times keep the order they came in. */
export function commentThreads(comments: readonly PrReviewComment[]): PrCommentThread[] {
  const byId = new Map<string, PrCommentThread>();
  for (const c of comments) {
    // A reply whose first comment is missing starts its own.
    const id = c.replyTo ?? c.id;
    const thread = byId.get(id);
    if (thread) {
      thread.comments.push(c);
      continue;
    }
    byId.set(id, { id, comments: [c], path: c.path, line: c.line, resolved: c.resolved === true, outdated: c.outdated === true });
  }
  const last = (t: PrCommentThread) => t.comments.reduce((at, c) => (c.createdAt && c.createdAt > at ? c.createdAt : at), '');
  return [...byId.values()].sort((a, b) => last(b).localeCompare(last(a)));
}

/** Whether all of a thread that is there to answer has been marked (sent to
 *  the agent, or dismissed): replies of your own since don't count, and a new
 *  one from anyone else brings it back. */
export function threadMarked(thread: PrCommentThread, sent: ReadonlySet<string>): boolean {
  const theirs = thread.comments.filter((c) => !c.mine);
  return (theirs.length > 0 ? theirs : thread.comments).every((c) => sent.has(c.id));
}

/** The threads to send for "all": neither resolved nor dismissed, and not
 *  sent yet, or every one when they all have been. */
export function threadsToSend(comments: readonly PrReviewComment[], sent: ReadonlySet<string>, dismissed: ReadonlySet<string>): PrCommentThread[] {
  const open = commentThreads(comments).filter((t) => !t.resolved && !threadMarked(t, dismissed));
  const left = open.filter((t) => !threadMarked(t, sent));
  return left.length > 0 ? left : open;
}

/** One kind filled its page, so GitHub has more than is shown. */
export function moreOnGitHub(comments: readonly PrReviewComment[]): boolean {
  return ['review-', 'comment-', 'discussion-'].some((kind) => comments.filter((c) => c.id.startsWith(kind)).length >= PAGE);
}

/** Again until none is left: taking one out can join up another. */
function withoutHtmlComments(text: string): string {
  let before: string;
  do {
    before = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  } while (text !== before);
  return text;
}

/**
 * A comment's Markdown as the PR tab shows it. Anyone can comment on a
 * public PR, so its pictures become links rather than load from wherever
 * they point; and the notes bots hide in HTML comments go.
 * MarkdownBlock sanitizes what comes of it.
 */
export function commentMarkdown(body: string): string {
  return withoutHtmlComments(body)
    .replace(/!\[([^\]]*)\]\((\S+?)(?:\s+["'][^)]*)?\)/g, (_all, alt: string, url: string) => `[${alt || 'image'}](${url})`)
    .replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (_all, url: string) => `<a href="${url}">image</a>`)
    .trim();
}
