import { store } from '../stores/sessions.svelte.js';
import { groupStore } from '../stores/groups.svelte.js';
import { pinStore } from '../stores/pins.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import { todoStore } from '../stores/todo.svelte.js';
import { forgetConversation } from './forget-conversation.js';

/**
 * Drop what is kept (groups, pins, to-dos, snoozes, being open or unread)
 * for threads that are gone for good: deleted while they weren't listed, as
 * those in a missing project's folder are when it is removed. Threads that
 * only didn't load stay, as main still has them. Throws, with nothing
 * dropped, when main can't say which it has.
 */
export async function forgetGoneThreads(): Promise<void> {
  const known = new Set(await window.groveBench.listThreadIds());
  // Read after the wait: a thread started meanwhile may not be in main's list.
  for (const s of store.sessions) known.add(s.id);
  const kept = new Set([
    ...groupStore.groups.flatMap((g) => g.sessionIds),
    ...pinStore.ids,
    ...todoStore.ids,
    ...Object.keys(snoozeStore.all),
    ...store.awayOpen,
    ...store.awayUnread,
  ]);
  for (const id of kept) if (!known.has(id)) forgetConversation(id);
}
