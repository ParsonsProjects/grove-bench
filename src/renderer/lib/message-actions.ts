import { getContext, setContext } from 'svelte';

/** Opens a message's menu (ActivityContextMenu) at its Message actions button. */
export type OpenMessageActions = (msgId: string, button: HTMLElement) => void;

const KEY = Symbol('message-actions');

/** A thread's pane offers the menu to the messages drawn in it. */
export function provideMessageActions(open: OpenMessageActions): void {
  setContext(KEY, open);
}

/** The pane's menu. None in a subagent's panel, whose messages have no menu. */
export function messageActions(): OpenMessageActions | undefined {
  return getContext<OpenMessageActions | undefined>(KEY);
}
