/**
 * User messages are stored as sent to the agent: the prompt editor prepends a
 * `<file path="…">…</file>` / `<folder path="…">…</folder>` block for each
 * attached text file and @-reference (see renderer/lib/prompt-file-refs.ts),
 * then a blank line and the typed text. These helpers recover what the user
 * typed and saw.
 */

/** `@` and everything up to whitespace or a character no Windows name has:
 *  names with `+`, `[ ]`, `( )`, `@` or non-ASCII letters survive (SvelteKit
 *  `+page.svelte`, Next.js `[id].tsx`, `@types/…`, `café.ts`), while
 *  `@src/a.ts:12` and `@click="save"` end where a name would. An alias
 *  (`@/lib/utils`) is no path in the project. Paths with spaces aren't
 *  supported. */
const AT_REF_RE = /@((?:[A-Za-z]:(?=[\\/])|(?![\\/]))[^\s"<>|?*:]+)/g;
/** The content of an @-reference's block when what it names can't be read. */
export const COULD_NOT_READ = '(could not read)';
/** Punctuation that ends a sentence or closes a bracket around a reference. */
const TRAILING_PUNCT_RE = /[.,;:!?'"`)\]}>]+$/;

/** Extract @-references from prompt text. A trailing `/` marks a folder. */
export function extractAtRefs(text: string): string[] {
  const refs: string[] = [];
  let match;
  while ((match = AT_REF_RE.exec(text)) !== null) {
    const ref = match[1].replace(TRAILING_PUNCT_RE, '');
    if (ref) refs.push(ref);
  }
  return refs;
}

/**
 * Wrap file or folder content in the block the agent receives. `length` lets
 * parseSentPrompt skip exactly the content, which may itself contain a
 * `</file>` line (an XML file, or this very module). `ref` is what an
 * attached thread or pull request is known by (AttachedFile).
 */
export function buildContentBlock(tag: 'file' | 'folder', path: string, content: string, ref?: string): string {
  return `<${tag} path="${path}" length="${content.length}"${ref ? ` ref="${ref}"` : ''}>\n${content}\n</${tag}>`;
}

/** A leading block's opening tag. `length` is absent in messages sent before
 *  it was added. */
const BLOCK_OPEN_RE = /^<(file|folder) path="([^\n]*?)"(?: length="(\d+)"(?: ref="([^"\n]*)")?)?>\n/;

/** A leading content block: the file or folder path and what it held. */
export interface SentBlock {
  path: string;
  content: string;
  ref?: string;
}

/** The leading content block of `text`, and where it ends. */
function leadingBlock(text: string): (SentBlock & { tag: 'file' | 'folder'; end: number }) | null {
  const open = BLOCK_OPEN_RE.exec(text);
  // Pasted code once left a `"` in the path of a block with a length. Without
  // one it is no block of ours.
  if (!open || (open[3] === undefined && open[2].includes('"'))) return null;
  const tag = open[1] as 'file' | 'folder';
  const start = open[0].length;
  const close = `\n</${tag}>`;
  let contentEnd = start + Number(open[3] ?? 0);
  // No length, or it doesn't line up: end at the first closing tag
  if (open[3] === undefined || !text.startsWith(close, contentEnd)) contentEnd = text.indexOf(close, start);
  if (contentEnd < 0) return null;
  let end = contentEnd + close.length;
  while (text[end] === '\n') end++;
  return { tag, path: open[2], content: text.slice(start, contentEnd), ...(open[4] ? { ref: open[4] } : {}), end };
}

/** Split a sent message into its leading content blocks (in order) and the
 *  typed text after them. */
function splitSentPrompt(sent: string): { blocks: (SentBlock & { tag: 'file' | 'folder' })[]; typed: string } {
  const blocks: (SentBlock & { tag: 'file' | 'folder' })[] = [];
  let typed = sent;
  for (let b = leadingBlock(typed); b; b = leadingBlock(typed)) {
    const { end, ...block } = b;
    blocks.push(block);
    typed = typed.slice(end);
  }
  return { blocks, typed };
}

/** The first `max` characters of `text`, one less rather than half of an
 *  emoji or another character that takes two. */
export function cutWhole(text: string, max: number): string {
  const split = max < text.length && /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[max]);
  return text.slice(0, split ? max - 1 : max);
}

/**
 * A sent message with its content blocks cut so that it fits in about `max`
 * characters, the longest cut first, each saying so with `how` to read it.
 * What was typed is left as it is, and returned apart.
 */
export function cutSentBlocks(sent: string, max: number, how: string): { blocks: string; typed: string } {
  const blocks: (SentBlock & { tag: 'file' | 'folder' })[] = [];
  let typed = sent;
  for (let b = leadingBlock(typed); b; b = leadingBlock(typed)) {
    blocks.push(b);
    typed = typed.slice(b.end);
  }
  // Shared out from the shortest, so what one doesn't need goes to the rest.
  let room = Math.max(0, max - typed.length);
  const shares = new Map<SentBlock, number>();
  blocks.toSorted((a, b) => a.content.length - b.content.length).forEach((b, i) => {
    const share = Math.min(b.content.length, Math.floor(room / (blocks.length - i)));
    shares.set(b, share);
    room -= share;
  });
  return {
    typed,
    blocks: blocks.map((b) => {
      const share = shares.get(b)!;
      const content = share < b.content.length ? `${cutWhole(b.content, share)}\n[${b.path} is cut here: ${how}]` : b.content;
      return `${buildContentBlock(b.tag, b.path, content)}\n\n`;
    }).join(''),
  };
}

/** Split a sent message into the paths of its leading content blocks (in
 *  order) and the typed text after them. */
export function parseSentPrompt(sent: string): { paths: string[]; typed: string } {
  const { blocks, typed } = splitSentPrompt(sent);
  return { paths: blocks.map((b) => b.path), typed };
}

/** The typed prompt from a sent message, without the content blocks. */
export function stripFileContext(sent: string): string {
  return parseSentPrompt(sent).typed;
}

/**
 * The files attached to a sent message, with their content, and the typed
 * text. Blocks for @-references are left out: the reference stays in the text.
 * One that names nothing in the project has no block.
 */
export function attachedFilesFromSent(sent: string): { files: SentBlock[]; typed: string } {
  const { blocks, typed } = splitSentPrompt(sent);
  return { files: blocks.slice(0, attachedCount(blocks, typed)).map(({ tag: _tag, ...file }) => file), typed };
}

/** How many of a sent message's blocks are attached files. */
function attachedCount(blocks: readonly SentBlock[], typed: string): number {
  if (blocks.length === 0) return 0;
  // The editor adds one block per @-reference after the attached files. Take
  // them off the end by count, so an attached file with the same name as a
  // reference stays. One that couldn't be read is always a reference's, even
  // if older versions took more of the text for its name.
  const refs = new Map<string, number>();
  for (const ref of extractAtRefs(typed)) refs.set(ref, (refs.get(ref) ?? 0) + 1);
  let end = blocks.length;
  while (end > 0) {
    const left = refs.get(blocks[end - 1].path) ?? 0;
    if (left === 0 && blocks[end - 1].content !== COULD_NOT_READ) break;
    refs.set(blocks[end - 1].path, left - 1);
    end--;
  }
  return end;
}

/**
 * Several messages as sent, joined into one in the order the editor builds
 * one: every attached file, then every @-reference, then the typed texts with
 * a blank line between them. Joined as they are, the later ones' blocks would
 * read as typed text.
 */
export function mergeSent(sents: readonly string[]): string {
  const files: string[] = [];
  const refs: string[] = [];
  const texts: string[] = [];
  for (const sent of sents) {
    const { blocks, typed } = splitSentPrompt(sent);
    const attached = attachedCount(blocks, typed);
    blocks.forEach((b, i) => (i < attached ? files : refs).push(buildContentBlock(b.tag, b.path, b.content, b.ref)));
    if (typed.trim()) texts.push(typed);
  }
  return [[...files, ...refs].join('\n'), ...texts].filter(Boolean).join('\n\n');
}

/** A typed prompt with its attachment names as a leading "[a.ts, b.png] "
 *  label, or just the label for attachments sent with nothing typed. */
export function withAttachmentLabel(names: string[], typed: string): string {
  if (names.length === 0) return typed;
  const label = `[${names.join(', ')}]`;
  return typed ? `${label} ${typed}` : label;
}

/**
 * A sent message as one line of text: attached text files, then `others`
 * (images and other files), as a leading "[a.ts, shot.png] " label,
 * @-references left in the text. Those others aren't part of the sent text,
 * so they are passed in (from the event).
 */
export function displayTextFromSent(sent: string, others: { name?: string }[] = []): string {
  return userEventText({ text: sent, images: others });
}

type UserEventLike = { text: string; images?: { name?: string }[]; files?: { name: string }[] };

/** A user_message event split for display: what was typed, and the names of
 *  what was attached (text files, then images, then other files). */
export function userEventParts(e: UserEventLike): { typed: string; names: string[] } {
  const { files, typed } = attachedFilesFromSent(e.text);
  return {
    typed,
    names: [
      ...files.map((f) => f.path),
      ...(e.images ?? []).flatMap((img) => (img.name ? [img.name] : [])),
      ...(e.files ?? []).map((f) => f.name),
    ],
  };
}

/** A user_message event as one line of text, as displayTextFromSent. */
export function userEventText(e: UserEventLike): string {
  const { typed, names } = userEventParts(e);
  return withAttachmentLabel(names, typed);
}
