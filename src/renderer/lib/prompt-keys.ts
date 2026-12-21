import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

/**
 * Single keys that answer the open thread's prompt (docs/inbox-plan.md,
 * Needs me): A allows, S allows always, D denies, 1 to 9 pick a question's
 * option. They must never fire while you type, so a key counts only when the
 * cursor is outside text boxes, editors, the terminal and dialogs.
 */

/** Whether a key pressed with this focus belongs to what has it: a text
 *  box, an editor, the terminal, a menu or a dialog. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  return !!target.closest('.xterm, [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"]');
}

/** The key, in lower case, when it is a bare key press a prompt may take:
 *  no Ctrl, Alt or Meta, not held down, not already handled, and not typed
 *  into something. Null otherwise. */
export function promptKey(e: KeyboardEvent): string | null {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.defaultPrevented) return null;
  if (isTypingTarget(e.target)) return null;
  return e.key.length === 1 ? e.key.toLowerCase() : null;
}

/** The request id of the thread's first unanswered prompt (a permission, a
 *  question, an MCP form or a limit), or null. Keys only act on this one, so
 *  two prompts waiting at once never both take the same key. */
export function firstOpenPrompt(msgs: readonly ChatMessage[], except?: string): string | null {
  for (const m of msgs) {
    if ((m.kind === 'permission' || m.kind === 'question' || m.kind === 'elicitation' || m.kind === 'limit') && !m.resolved && m.requestId !== except) {
      return m.requestId;
    }
  }
  return null;
}

/** Whether keys answer this prompt now: its thread is open on the Thread
 *  tab, with no board or settings over it, and it is the thread's first
 *  unanswered prompt. The prompt's buttons show their keys while it is. */
export function promptKeysLive(sessionId: string, requestId: string): boolean {
  return store.activeSessionId === sessionId
    && !boardStore.open
    && !settingsStore.panelOpen
    && messageStore.getActiveTab(sessionId) === 'activity'
    && firstOpenPrompt(messageStore.getMessages(sessionId)) === requestId;
}
