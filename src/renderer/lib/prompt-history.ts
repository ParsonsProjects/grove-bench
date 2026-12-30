import type { ChatMessage } from '../stores/messages.svelte.js';

/** A message you sent, for Up in the empty message box to bring back. */
export interface SentPrompt {
  id: string;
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
    // The newer one stays: an older page joining above can't change it.
    if (prompts.at(-1)?.text === text) prompts.pop();
    prompts.push({ id: m.id, text });
  }
  return prompts;
}
