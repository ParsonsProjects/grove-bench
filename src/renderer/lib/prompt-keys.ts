import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';

/**
 * Single keys that answer the open thread's prompt (docs/inbox-plan.md,
 * Needs me): A allows, Shift+A allows always, D denies, 1 to 9 pick a
 * question's option. They must never fire while you type, so a key counts only when the
 * cursor is outside text boxes, editors, the terminal and dialogs.
 */

/** Whether a key pressed with this focus belongs to what has it: a text
 *  box, an editor, the terminal, a menu or a dialog, or a panel marked
 *  data-own-keys (the Follow-ups and Bookmarks drawers, the panel beside the
 *  thread), where a letter is meant for what you are looking at, not a
 *  prompt behind it. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  return !!target.closest('.xterm, [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"], [data-own-keys]');
}

/** How long a prompt must have been on screen before a key answers it. */
export const PROMPT_KEY_GUARD_MS = 500;

/** Holds a prompt's keys back until it has been in front of you for
 *  PROMPT_KEY_GUARD_MS with no key pressed at it, so a second press of a key
 *  meant for the last prompt never answers one you haven't read. */
export class PromptKeyGuard {
  private since = Infinity;

  /** Call when the prompt starts or stops taking keys. */
  setLive(live: boolean): void {
    this.since = live ? performance.now() : Infinity;
  }

  /** Whether a key that would answer the prompt may, now. One that comes
   *  too soon starts the wait again. */
  accept(): boolean {
    const now = performance.now();
    if (now - this.since >= PROMPT_KEY_GUARD_MS) return true;
    if (this.since !== Infinity) this.since = now;
    return false;
  }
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
