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
import { buildContentBlock, COULD_NOT_READ } from '../../shared/prompt-text.js';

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
