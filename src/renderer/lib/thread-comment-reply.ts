import type { ChatMessage } from '../stores/messages.svelte.js';
import type { ThreadComment } from '../stores/threadComments.svelte.js';

/** Comments in the order their passages come in the thread, so the replies
 *  follow the answer they reply to. One whose message isn't loaded goes
 *  last, in the order it was made. */
export function inThreadOrder(comments: readonly ThreadComment[], messages: readonly ChatMessage[]): ThreadComment[] {
  const byId = new Map<string, number>();
  const byUuid = new Map<string, number>();
  messages.forEach((m, i) => {
    byId.set(m.id, i);
    const uuid = 'uuid' in m ? m.uuid : undefined;
    if (uuid && !byUuid.has(uuid)) byUuid.set(uuid, i);
  });
  const where = (c: ThreadComment): number =>
    (c.msgId !== null ? byId.get(c.msgId) : undefined)
    ?? (c.messageUuid ? byUuid.get(c.messageUuid) : undefined)
    ?? Number.MAX_SAFE_INTEGER;
  return comments
    .map((comment, i) => ({ comment, i, where: where(comment) }))
    .sort((a, b) => a.where - b.where || a.comment.at - b.comment.at || a.i - b.i)
    .map(({ comment }) => comment);
}

function quoted(text: string): string {
  return text.trim().split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n');
}

/** The message comments go to the agent in: what was typed first, then each
 *  passage quoted with the comment on it under it, as an email reply. */
export function commentReply(comments: readonly ThreadComment[], typed: string): string {
  const parts = typed.trim() ? [typed.trim()] : [];
  for (const c of comments) parts.push(`${quoted(c.passage)}\n\n${c.body.trim()}`);
  return parts.join('\n\n');
}
