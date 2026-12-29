/**
 * What the agent waits on the user for (a permission, a question, a form, a
 * limit, a plan), and getting the keyboard to it. The blocks that draw one
 * mark themselves while it waits: `data-waiting` is the thread, `data-request`
 * the request, and `data-waiting-focus` the control that takes the keyboard.
 */
import { tick } from 'svelte';
import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
import { toolViewOf, toolViewSummary } from '../../shared/tool-view.js';
import { focusLost, focusMessageBox } from './return-focus.js';
import { approvalRequest } from './tool-names.js';

export type RequestMessage = Extract<ChatMessage, { kind: 'permission' | 'question' | 'elicitation' | 'limit' }>;

/** A request nobody has answered yet. */
export function isWaiting(msg: ChatMessage): msg is RequestMessage {
  return (msg.kind === 'permission' || msg.kind === 'question' || msg.kind === 'elicitation' || msg.kind === 'limit') && !msg.resolved;
}

/** What a request asks for, worded as the sidebar words it
 *  (sessionSubtitle), and what it would act on. */
export function waitingFor(msg: RequestMessage): { what: string; target?: string } {
  switch (msg.kind) {
    case 'permission': {
      const view = toolViewOf(msg);
      const what = approvalRequest(msg.toolName, view);
      return { what: what.charAt(0).toUpperCase() + what.slice(1), target: toolViewSummary(view) || undefined };
    }
    case 'question': return { what: 'Waiting for your answer' };
    case 'elicitation': return { what: 'Waiting for your input' };
    case 'limit': return { what: 'Paused at a limit' };
  }
}

/** The line a screen reader hears when the agent starts to wait, and again
 *  when how many it waits for changes. Empty when it waits for nothing. */
export function waitingText(waiting: readonly RequestMessage[]): string {
  if (waiting.length === 0) return '';
  if (waiting.length > 1) return `The agent is waiting for ${waiting.length} answers from you.`;
  const { what, target } = waitingFor(waiting[0]);
  return `The agent is waiting for you. ${what}${target ? `: ${target}` : ''}`;
}

/** Call as the keyboard is about to move because of a key press. A key still
 *  held down would press what it moves to as well: allow the next request, or
 *  send what's typed in the message box. Its repeats do nothing until it is
 *  let go. */
export function ignoreHeldKey(): void {
  const stop = () => {
    window.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('keyup', onKeyup, true);
  };
  const onKeydown = (e: KeyboardEvent) => {
    if (!e.repeat) { stop(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // Letting go of Ctrl in Ctrl+Enter leaves Enter held.
  const onKeyup = (e: KeyboardEvent) => {
    if (!['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) stop();
  };
  window.addEventListener('keydown', onKeydown, true);
  window.addEventListener('keyup', onKeyup, true);
}

/** The keyboard is on a control of `block`. Not when the mouse put it there:
 *  a click leaves it on the button too, and a mouse user expects nothing to
 *  move. */
export function keyboardIn(block: Element | null | undefined): boolean {
  const at = document.activeElement;
  return !!at && !!block?.contains(at) && at.matches(':focus-visible');
}

/** The keyboard is on a request in `container` that no longer waits. Ask
 *  before the page is updated: after it, there is no telling. */
export function requestLosesKeyboard(container: Element | null | undefined, waiting: readonly RequestMessage[]): boolean {
  const block = document.activeElement?.closest<HTMLElement>('[data-request]');
  return !!block && !!container?.contains(block) && keyboardIn(block)
    && !waiting.some((m) => m.requestId === block.dataset.request);
}

function focusFirstShown(sessionId: string): boolean {
  for (const block of document.querySelectorAll<HTMLElement>('[data-waiting]')) {
    if (block.dataset.waiting !== sessionId || block.checkVisibility?.({ visibilityProperty: true }) === false) continue;
    // What the block marks is never what says yes: a press made too soon
    // turns a request down, which can be put right, and doesn't allow it.
    const control = block.querySelector<HTMLElement>('[data-waiting-focus]')
      ?? block.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)');
    if (!control) continue;
    block.scrollIntoView?.({ block: 'nearest' });
    control.focus();
    if (document.activeElement === control) return true;
  }
  return false;
}

/** Bring the first request the thread waits on into view and put the keyboard
 *  on it: on Deny (Keep planning, Stop the turn, Decline), a question's first
 *  answer or a form's first field. Shows the chat first if another panel
 *  covers it. False, with the keyboard left where it was, when nothing waits. */
export async function focusWaitingRequest(sessionId: string): Promise<boolean> {
  if (!messageStore.needsInput(sessionId)) return false;
  messageStore.showThread(sessionId);
  ignoreHeldKey();
  await tick();
  return focusFirstShown(sessionId);
}

/** The request with the keyboard was answered, or timed out, and its buttons
 *  go with it: on to the next one waiting, else to the message box. */
export async function focusAfterAnswer(sessionId: string): Promise<void> {
  ignoreHeldKey();
  await tick();
  if (focusLost() && !focusFirstShown(sessionId)) focusMessageBox(sessionId);
}
