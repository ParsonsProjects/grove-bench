/**
 * Threads and pull requests attached to a message: @ picks a thread (with
 * the files), # a pull request, and a thread's row can be dropped on the
 * message box. Each is attached as text, as it was when it was picked, so
 * it queues, steers, is put aside and rewinds as an attached file does.
 */
import { store } from '../stores/sessions.svelte.js';
import { threadLabel } from './thread-label.js';
import { uniquifyFileName, type AttachedFile } from './file-attachments.js';
import { drawnLine } from '../../shared/drawn-text.js';
import { prReference } from './pr-reference.js';
import type { OpenPrSummary } from '../../shared/types.js';

/** What a dragged thread row carries: the thread's id. */
export const THREAD_DRAG_TYPE = 'application/x-grove-thread';

export interface ThreadChoice {
  id: string;
  label: string;
  /** The project's name, when it isn't the message's own. */
  project: string | null;
  /** When it was last used (epoch ms), or 0. */
  at: number;
}

/** Lowercase, with what joins words in a branch name read as a space: the
 *  text after @ and # can't have spaces. */
const words = (text: string): string => text.toLowerCase().replace(/[-_/\s]+/g, ' ').trim();

/** The threads to offer for `query`, the message's project first, then the
 *  latest used. With nothing typed, only that project's. */
export function threadChoices(query: string, opts: { repoPath: string; exclude?: string; limit: number }): ThreadChoice[] {
  const q = words(query);
  if (query && !q) return [];
  return store.sessions
    .filter((s) => s.id !== opts.exclude && (q ? words(`${threadLabel(s)} ${s.branch}`).includes(q) : s.repoPath === opts.repoPath))
    .map((s) => ({ s, here: s.repoPath === opts.repoPath, at: s.lastActiveAt ?? s.createdAt ?? 0 }))
    .sort((a, b) => Number(b.here) - Number(a.here) || b.at - a.at)
    .slice(0, opts.limit)
    .map(({ s, here, at }) => ({ id: s.id, label: threadLabel(s), project: here ? null : store.repoDisplayName(s.repoPath), at }));
}

export type PrChoice =
  | { kind: 'pr'; pr: OpenPrSummary }
  /** A number that isn't one of the open PRs: read from GitHub if picked. */
  | { kind: 'number'; number: number };

/** The pull requests to offer for `query`: by number, or words of the title,
 *  branch or author. A number that isn't an open one comes first as itself,
 *  so that a longer number that starts with it isn't picked by mistake. */
export function prChoices(prs: readonly OpenPrSummary[], query: string, limit: number): PrChoice[] {
  const choices = (list: readonly OpenPrSummary[]): PrChoice[] => list.slice(0, limit).map((pr) => ({ kind: 'pr', pr }));
  if (!query) return choices(prs);
  if (/^[1-9]\d{0,6}$/.test(query)) {
    const starts = prs.filter((p) => String(p.number).startsWith(query)).sort((a, b) => a.number - b.number);
    const exact = starts[0]?.number === Number(query);
    return [...(exact ? [] : [{ kind: 'number' as const, number: Number(query) }]), ...choices(starts)];
  }
  const q = words(query);
  return q ? choices(prs.filter((p) => words(`${p.title} ${p.headRefName} ${p.author}`).includes(q))) : [];
}

/** The # and what follows it, just before the cursor, or null. It has to
 *  start a word: not the second # of a heading, or the end of a link. */
export function prToken(textBefore: string): { start: number; query: string } | null {
  const match = /(?:^|[\s(])#([^\s#]*)$/.exec(textBefore);
  return match ? { start: textBefore.length - match[1].length - 1, query: match[1] } : null;
}

/** The @ and what follows it, just before the cursor, or null. Not one inside
 *  a word, such as an e-mail address or node_modules/@types, and only up to
 *  where extractAtRefs would end a name. After a quote it goes on past
 *  spaces, until the quote that ends it. */
export function atToken(textBefore: string): { start: number; query: string } | null {
  const match = /(?<![\p{L}\p{N}_.+/-])@(?:"([^"<>|?*:\r\n]*)|([^\s"<>|?*:]*))$/u.exec(textBefore);
  return match ? { start: match.index, query: match[1] ?? match[2] } : null;
}

/** What a picked thread leaves in the message, for the sentence to read: its
 *  name in quotes, less any @, which would name a file. */
export function threadMention(id: string): string {
  const session = store.sessions.find((s) => s.id === id);
  return session ? `"${oneLine(threadLabel(session)).replaceAll('@', '')}"` : '';
}

/** A name on one line, without the quotes that would end it in the message
 *  the agent gets (buildContentBlock). */
function oneLine(text: string): string {
  return drawnLine(text).replace(/\s+/g, ' ').replaceAll('"', "'");
}

/** Read a thread to attach. Throws with a message to show. */
export async function threadAttachment(id: string): Promise<AttachedFile> {
  const { title, text } = await window.groveBench.getThreadReference(id);
  return { type: 'text', name: `Thread: ${oneLine(title)}`, content: text, ref: `thread:${id}` };
}

/** Read a pull request to attach. Throws with a message to show. */
export async function prAttachment(repoPath: string, number: number): Promise<AttachedFile> {
  const read = await window.groveBench.getPrReference(repoPath, number);
  return { type: 'text', name: `PR #${number}: ${oneLine(read.pr.title)}`, content: prReference(read), ref: `pr:${repoPath}#${number}` };
}

/** `attached` with one more. The same thread or PR again takes the place of
 *  the older copy, and two threads by one name are told apart. */
export function withReference(attached: readonly AttachedFile[], added: AttachedFile): AttachedFile[] {
  const ref = added.type === 'text' ? added.ref : undefined;
  const others = attached.filter((f) => !(f.type === 'text' && ref !== undefined && f.ref === ref));
  return [...others, { ...added, name: uniquifyFileName(added.name, new Set(others.map((f) => f.name)), { isTitle: true }) }];
}

/** The id of the thread being dropped, or null when it's something else. */
export function droppedThread(data: DataTransfer | null): string | null {
  return data?.types.includes(THREAD_DRAG_TYPE) ? data.getData(THREAD_DRAG_TYPE) || null : null;
}

/** What a drag would attach, or null when the message box doesn't take it. */
export function dragKind(data: DataTransfer | null): 'files' | 'thread' | null {
  if (data?.types.includes('Files')) return 'files';
  return data?.types.includes(THREAD_DRAG_TYPE) ? 'thread' : null;
}
