/**
 * @-file inclusion for the prompt editor.
 *
 * When the user references files with `@path/to/file` (or `@dir/` for a
 * folder), the referenced content is read from the session worktree and
 * prepended to the outgoing message as `<file path="...">` / `<folder
 * path="...">` tags, so the LLM receives the actual content — the visible
 * chat message keeps only the original text.
 */

// Shared with main, which reads @-references back out of stored messages.
export { extractAtRefs } from '../../shared/prompt-text.js';
import { buildContentBlock, COULD_NOT_READ, withAttachmentLabel } from '../../shared/prompt-text.js';
import { attachmentPayload, type AttachedFile } from './file-attachments.js';
import type { QueuedMessage } from '../stores/messages.svelte.js';

/** The longest a message waits for one file, such as one on a network drive
 *  that is gone: the messages after it wait too. */
const READ_LIMIT_MS = 15_000;

function withinLimit<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    read,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Took too long')), READ_LIMIT_MS); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Read each @-reference and wrap it in a `<file>`/`<folder>` tag. `readFile`
 * gives null for one that names nothing in the project, such as a decorator in
 * pasted code or an e-mail address: it has no tag, unless a file in `attached`
 * has its name, whose block would be taken for the reference's when the
 * message is read back. One that is there but can't be read has a tag saying so.
 */
export async function buildRefTags(
  refs: string[],
  readFile: (path: string) => Promise<string | null>,
  attached: readonly string[] = [],
): Promise<string[]> {
  const tags = await Promise.all(
    refs.map(async (ref) => {
      const content = await withinLimit(readFile(ref)).catch(() => COULD_NOT_READ);
      if (content === null && !attached.includes(ref)) return [];
      return [buildContentBlock(ref.endsWith('/') ? 'folder' : 'file', ref, content ?? COULD_NOT_READ)];
    }),
  );
  return tags.flat();
}

/**
 * Assemble the message actually sent to the LLM: content tags (dropped
 * attachments first, then @-references) followed by the user's text.
 */
export function buildOutgoingMessage(tags: string[], text: string): string {
  if (tags.length === 0) return text;
  return text ? tags.join('\n') + '\n\n' + text : tags.join('\n');
}

/** A thread's message as the store takes it. `refs` are the files it names,
 *  whose content the store adds before it goes (withRefTags). */
export function composeMessage(
  text: string, attachments: AttachedFile[], refs: string[],
): Pick<QueuedMessage, 'displayText' | 'outgoing' | 'images' | 'files' | 'refs'> & Required<Pick<QueuedMessage, 'typed'>> {
  // Text files go in the message text; images and other files alongside it.
  const { tags, images, files } = attachmentPayload(attachments);
  return {
    displayText: withAttachmentLabel(attachments.map((f) => f.name), text),
    outgoing: buildOutgoingMessage(tags, text),
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
    // Kept so Edit can restore it as typed.
    typed: { text, attachments },
    ...(refs.length > 0 ? { refs } : {}),
  };
}

/** A message with the files it names, once they are read: behind the ones
 *  attached to it, ahead of what was typed. */
export function withRefTags(item: QueuedMessage, tags: string[]): QueuedMessage {
  const { refs: _refs, ...rest } = item;
  if (tags.length === 0) return rest;
  const typed = item.typed?.text ?? item.displayText;
  if (!typed || !item.outgoing.endsWith(typed)) return { ...rest, outgoing: buildOutgoingMessage(tags, item.outgoing) };
  const ahead = item.outgoing.slice(0, item.outgoing.length - typed.length).trimEnd();
  return { ...rest, outgoing: buildOutgoingMessage([...(ahead ? [ahead] : []), ...tags], typed) };
}
