import type { PrReviewComment } from '../../shared/types.js';
import { commentSource, commentText } from './comment-text.js';
import { hashString } from './agent-sprite.js';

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
  /** What can be done to it on GitHub, for one on a line of code. */
  github?: PrReviewComment['thread'];
}

/** Without the comments that show nothing: a bot's notes to itself. */
export function shownComments(comments: PrReviewComment[]): PrReviewComment[] {
  return comments.filter((c) => commentText(c.body) !== '');
}

/** Changes when a comment is edited, but not when only a bot's hidden note
 *  is. Kept with the marks, so it goes by the text, not by how it is drawn. */
export function commentVersion(comment: PrReviewComment): string {
  return hashString(commentSource(comment.body)).toString(36);
}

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
    byId.set(id, { id, comments: [c], path: c.path, line: c.line, resolved: c.resolved === true, outdated: c.outdated === true, github: c.thread });
  }
  const last = (t: PrCommentThread) => t.comments.reduce((at, c) => (c.createdAt && c.createdAt > at ? c.createdAt : at), '');
  return [...byId.values()].sort((a, b) => last(b).localeCompare(last(a)));
}

/** The threads left to answer and those settled, as the tab lists them. While
 *  a reply is being written each card stays where it was last `drawn` (new
 *  ones go last), and one written to stays in its list, resolved or not:
 *  moving its card would take the keyboard out of the box, and hide what is
 *  written there. */
export function listThreads(
  threads: readonly PrCommentThread[], isSettled: (thread: PrCommentThread) => boolean,
  writing: ReadonlySet<string>, drawn: { open: readonly string[]; settled: readonly string[] },
): { open: PrCommentThread[]; settled: PrCommentThread[] } {
  const settled = (t: PrCommentThread) => (writing.has(t.id) ? drawn.settled.includes(t.id) : isSettled(t));
  const inPlace = (list: PrCommentThread[], ids: readonly string[]) => {
    if (writing.size === 0) return list;
    const at = new Map(ids.map((id, i) => [id, i]));
    const place = (t: PrCommentThread) => at.get(t.id) ?? ids.length;
    return list.sort((a, b) => place(a) - place(b));
  };
  return { open: inPlace(threads.filter((t) => !settled(t)), drawn.open), settled: inPlace(threads.filter(settled), drawn.settled) };
}

/** Whether all of a thread that is there to answer has been marked (sent to
 *  the agent, or dismissed): replies of your own since don't count, and a new
 *  one from anyone else brings it back. */
export function threadMarked(thread: PrCommentThread, sent: ReadonlySet<string>): boolean {
  const theirs = thread.comments.filter((c) => !c.mine);
  return (theirs.length > 0 ? theirs : thread.comments).every((c) => sent.has(c.id));
}

/** The threads left to answer: neither resolved nor dismissed. */
export function openThreads(comments: readonly PrReviewComment[], dismissed: ReadonlySet<string>): PrCommentThread[] {
  return commentThreads(comments).filter((t) => !t.resolved && !threadMarked(t, dismissed));
}

/** The threads to send for "all": neither resolved nor dismissed, and not
 *  sent yet, or every one when they all have been. */
export function threadsToSend(comments: readonly PrReviewComment[], sent: ReadonlySet<string>, dismissed: ReadonlySet<string>): PrCommentThread[] {
  const open = openThreads(comments, dismissed);
  const left = open.filter((t) => !threadMarked(t, sent));
  return left.length > 0 ? left : open;
}
