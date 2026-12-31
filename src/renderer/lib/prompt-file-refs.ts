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
import { buildContentBlock } from '../../shared/prompt-text.js';

/** The longest a message waits for one file, such as one on a network drive
 *  that is gone: the messages after it wait too. */
const READ_LIMIT_MS = 15_000;

function withinLimit(read: Promise<string>): Promise<string> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    read,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Took too long')), READ_LIMIT_MS); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Read each @-reference and wrap it in a `<file>`/`<folder>` tag. Unreadable
 * refs (typos, or false positives like the domain of an e-mail address) still
 * produce a tag with a "(could not read)" body so the model knows the
 * reference could not be resolved.
 */
export async function buildRefTags(
  refs: string[],
  readFile: (path: string) => Promise<string>,
): Promise<string[]> {
  return Promise.all(
    refs.map(async (ref) => {
      const tag = ref.endsWith('/') ? 'folder' : 'file';
      try {
        return buildContentBlock(tag, ref, await withinLimit(readFile(ref)));
      } catch {
        return buildContentBlock(tag, ref, '(could not read)');
      }
    }),
  );
}

/**
 * Assemble the message actually sent to the LLM: content tags (dropped
 * attachments first, then @-references) followed by the user's text.
 */
export function buildOutgoingMessage(tags: string[], text: string): string {
  if (tags.length === 0) return text;
  return text ? tags.join('\n') + '\n\n' + text : tags.join('\n');
}
