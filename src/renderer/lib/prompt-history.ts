import type { ChatMessage } from '../stores/messages.svelte.js';

/** A message you sent, for Up in the empty message box to bring back. */
export interface SentPrompt {
  /** The messages it stands for: more than one when it was sent again
   *  straight after. */
  ids: string[];
  text: string;
}

/** What you sent in a thread, oldest first. The same text sent again straight
 *  after counts once. Without messages that were only attachments, and the
 *  Continue prompt, which you didn't type. */
export function sentPrompts(messages: readonly ChatMessage[]): SentPrompt[] {
  const prompts: SentPrompt[] = [];
  for (const m of messages) {
    if (m.kind !== 'user' || m.continued) continue;
    // As a text box holds it, so the two can be compared.
    const text = m.text.replace(/\r\n?/g, '\n');
    if (!text.trim()) continue;
    const last = prompts.at(-1);
    if (last?.text === text) last.ids.push(m.id);
    else prompts.push({ ids: [m.id], text });
  }
  return prompts;
}

/** Where a prompt is in the list, or -1. By any of its messages: it may have
 *  been sent again, or joined by an older one, since. */
export function promptIndex(prompts: readonly SentPrompt[], prompt: SentPrompt): number {
  return prompts.findIndex((p) => p.ids.some((id) => prompt.ids.includes(id)));
}
