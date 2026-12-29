import { NEEDS_ME_VIEW_ID } from '../../shared/sidebar-views.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { sidebarViewsStore, threadFacts, viewContext } from '../stores/sidebarViews.svelte.js';
import { layoutView, type ViewGroup } from './thread-views.js';
import { goHome } from './go-home.js';
import { firstOpenPrompt } from './prompt-keys.js';

/**
 * Working through the Needs me view (docs/inbox-plan.md): a thread opened
 * from it reads in Focus, answering its prompt opens the next one, and
 * Ctrl+G opens the first. Only on that view: elsewhere nothing changes.
 */

/** Whether the sidebar shows the Needs me view. */
export function onNeedsMe(): boolean {
  return sidebarViewsStore.activeId === NEEDS_ME_VIEW_ID;
}

function flatten(groups: readonly ViewGroup[], out: string[]): void {
  for (const g of groups) {
    if (g.subgroups) flatten(g.subgroups, out);
    else for (const t of g.threads) out.push(t.id);
  }
}

/** The threads Needs me lists, top to bottom, each once: only the picked
 *  project's, as the sidebar lists them, so the next thread never leaves it
 *  (opening one from another project would go back to All). Empty when the
 *  view was deleted. */
export function needsMeOrder(): string[] {
  const view = sidebarViewsStore.current(NEEDS_ME_VIEW_ID);
  if (!view) return [];
  const listed = store.sessions.filter((s) => pickedProjectStore.includes(s));
  const layout = layoutView(view, listed.map(threadFacts), viewContext(Date.now()));
  const ids: string[] = [];
  if (layout.kind === 'flat') ids.push(...layout.threads.map((t) => t.id));
  else flatten(layout.groups, ids);
  return [...new Set(ids)];
}

/** Open a thread as Needs me does: on the Thread tab, in Focus unless a view
 *  was picked for it this run. */
export function openFromNeedsMe(id: string): void {
  if (!(id in messageStore.viewModeBySession)) messageStore.setViewMode(id, 'focus');
  messageStore.setActiveTab(id, 'activity');
  store.activeSessionId = id;
  store.clearNeedsAttention(id);
}

/** The thread to open after `sessionId`, such as one just answered: the
 *  next in `before` (Needs me's order when the answer was given) that still needs you, else
 *  the first in the list now. Null when nothing else is left. */
export function nextAfter(sessionId: string, before: readonly string[], now: readonly string[]): string | null {
  const listed = new Set(now);
  listed.delete(sessionId);
  const after = before.slice(before.indexOf(sessionId) + 1).find((id) => listed.has(id));
  return after ?? now.find((id) => id !== sessionId) ?? null;
}

/** What openNextAfterAnswer needs from just before an answer: Needs me's
 *  order, or nothing off that view (no need to work it out). */
export function orderBeforeAnswer(): string[] {
  return onNeedsMe() ? needsMeOrder() : [];
}

/** After prompt `requestId` is answered: on Needs me, with that thread
 *  open and no other prompt waiting in it, open the next thread. `before`
 *  is needsMeOrder() from just before the answer. */
export function openNextAfterAnswer(sessionId: string, requestId: string, before: readonly string[]): void {
  if (!onNeedsMe() || store.activeSessionId !== sessionId) return;
  if (firstOpenPrompt(messageStore.getMessages(sessionId), requestId) !== null) return;
  const next = nextAfter(sessionId, before, needsMeOrder());
  if (next) openFromNeedsMe(next);
}

/** Done on the Needs me view: open the thread after `sessionId` in it, as
 *  Needs me opens one, so Done goes the same way an answer does. `before`
 *  is orderBeforeAnswer() from before the thread closed. False off that
 *  view or with nothing left in it: the caller then does as anywhere else. */
export function openNextInNeedsMe(sessionId: string, before: readonly string[]): boolean {
  if (!onNeedsMe()) return false;
  const next = nextAfter(sessionId, before, needsMeOrder());
  if (!next) return false;
  openFromNeedsMe(next);
  return true;
}

/** The title bar logo and Ctrl+G. On Needs me: the thread after the one
 *  open, back to the top at the end, so pressing it again goes through them
 *  all; the first with none of them open. Otherwise, or with nothing in it, the landing (goHome). */
export function goHomeOrNeedsMe(): void {
  if (onNeedsMe()) {
    const order = needsMeOrder();
    const next = nextAfter(store.activeSessionId ?? '', order, order);
    if (next) {
      boardStore.close();
      openFromNeedsMe(next);
      return;
    }
  }
  goHome();
}
