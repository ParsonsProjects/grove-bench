import { messageStore } from '../stores/messages.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { BookmarkLink, TextQuote } from '../../shared/types.js';
import { quoteOf } from './text-anchor.js';

/** Bookmark selected text, linked to the Activity row it came from when there
 *  is one (`msgId`); without one it is a text-only bookmark. `links`: the
 *  links in the selection (selection-links), which `text` leaves out.
 *  `range`: the selection, to find the passage in its row again and
 *  highlight it there (thread-marks.ts). */
export async function bookmarkSelection(
  sessionId: string,
  text: string,
  msgId: string | null,
  links: readonly BookmarkLink[],
  range?: Range,
): Promise<void> {
  let messageUuid: string | null = null;
  let eventIndex: number | null = null;
  let quote: TextQuote | undefined;
  if (msgId) {
    // Before anything is awaited, while the row is the one selected.
    const row = range ? document.querySelector(`[data-msg-id="${msgId}"]`) : null;
    if (row && range) quote = quoteOf(row, range)?.quote;
    const msg = messageStore.getMessages(sessionId).find((m) => m.id === msgId);
    const uuid = (msg && 'uuid' in msg ? (msg as { uuid?: string }).uuid : '') || '';
    messageUuid = uuid || null;
    eventIndex = messageStore.getEventIndexForMessageId(sessionId, msgId);
    if (eventIndex == null && uuid) {
      eventIndex = await window.groveBench.findEventIndexByUuid(sessionId, uuid);
    }
  }
  const session = store.sessions.find((s) => s.id === sessionId);
  await bookmarkStore.add({
    sessionId,
    repoPath: session?.repoPath ?? '',
    sessionLabel: session?.displayName || session?.branch || sessionId,
    messageUuid,
    eventIndex,
    selectedText: text,
    // Just what's saved (a FoundLink also says how the selection shows it).
    links: links.map(({ kind, href, text: linkText }) => ({ kind, href, text: linkText })),
    ...(quote ? { quote } : {}),
  });
}
