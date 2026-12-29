import type { ChatMessage } from '../stores/messages.svelte.js';
import { isRenderedCopyButton, renderedCode, renderedTable } from './copy-mark.js';
import { isPreviewableMarkdown } from './markdown-detect.js';
import { toolViewOf } from '../../shared/tool-view.js';
import { elementOf, htmlWithLinks, markdownWithLinks, selectionLinks, type FoundLink } from './selection-links.js';

/** Text selected inside a pane, and the Activity row the selection starts in
 *  (null outside the Activity thread, e.g. the diff view). */
export interface PaneSelection {
  text: string;
  msgId: string | null;
  range: Range;
}

/** The current selection when it sits inside `container` and isn't blank. */
export function selectionIn(container: Element): PaneSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const msgId = elementOf(range.startContainer)?.closest('[data-msg-id]')?.getAttribute('data-msg-id') ?? null;
  return { text, msgId, range };
}

/** What sits under the pointer when the Activity context menu opens. */
export interface ActivityMenuTarget {
  /** `links`: the links in it, which `text` leaves out (selection-links).
   *  `range`: a copy of the selection's range, which bookmarks and
   *  comments find the passage by (text-anchor.ts). */
  selection?: { text: string; msgId: string | null; links: FoundLink[]; range: Range };
  /** Source of the code block under the pointer. */
  code?: string;
  /** Table under the pointer: its Markdown source, tab-separated text and
   *  rendered HTML. */
  table?: { markdown: string; tsv: string; html: string };
  /** href of the link under the pointer. */
  link?: string;
  /** The Activity row under the pointer. */
  message?: ChatMessage;
  /** The text of the whole message, when the menu is the Message actions
   *  button's: it offers to comment on and bookmark all of it. */
  whole?: Range;
}

/** Read the menu target from the DOM around `el`. Code blocks and tables are
 *  found through the copy buttons MarkdownBlock renders for them; look-alikes
 *  written as raw HTML in a reply are skipped. */
export function readActivityTarget(
  el: Element,
  container: Element,
  messages: readonly ChatMessage[],
): ActivityMenuTarget {
  const target: ActivityMenuTarget = {};
  const sel = selectionIn(container);
  if (sel) target.selection = { text: sel.text, msgId: sel.msgId, links: selectionLinks(sel.range), range: sel.range.cloneRange() };

  const codeBtn = el.closest('.code-block-wrapper')?.querySelector(':scope > .code-copy-btn');
  const code = isRenderedCopyButton(codeBtn) ? renderedCode(codeBtn) : null;
  if (code !== null) target.code = code;

  const tableBtn = el.closest('.table-wrapper')?.querySelector(':scope > .table-copy-btn');
  const table = isRenderedCopyButton(tableBtn) ? renderedTable(tableBtn) : null;
  if (table) target.table = table;

  // A link to a worktree file keeps its path in data-local-href (MarkdownBlock).
  const anchor = el.closest('a[href]');
  const href = anchor?.getAttribute('data-local-href') ?? anchor?.getAttribute('href');
  if (href) target.link = href;

  const msgId = el.closest('[data-msg-id]')?.getAttribute('data-msg-id');
  const message = msgId ? messages.find((m) => m.id === msgId) : undefined;
  if (message) target.message = message;
  return target;
}

/** The menu target of a message's Message actions button: all of the message,
 *  whatever is selected. */
export function wholeMessageTarget(msgId: string, container: Element, messages: readonly ChatMessage[]): ActivityMenuTarget {
  const message = messages.find((m) => m.id === msgId);
  const row = [...container.querySelectorAll('[data-msg-id]')].find((el) => el.getAttribute('data-msg-id') === msgId);
  if (!message || !row) return { message };
  const whole = document.createRange();
  // Its text, without a prompt's time beside it.
  whole.selectNodeContents(row.querySelector('.markdown-content') ?? row);
  return { message, whole };
}

export type ActivityMenuAction =
  | { kind: 'copy'; text: string }
  | { kind: 'copy-rich'; text: string; html: string }
  | { kind: 'bookmark'; text: string; msgId: string | null; links: FoundLink[]; range: Range }
  | { kind: 'comment'; text: string; msgId: string; links: FoundLink[]; range: Range }
  | { kind: 'to-prompt'; text: string }
  | { kind: 'rewind'; uuid: string }
  | { kind: 'focus'; content: string };

export interface ActivityMenuEntry {
  label: string;
  action: ActivityMenuAction;
  /** Draw a divider above this entry (it starts a new group). */
  separator?: boolean;
}

type Entry = Omit<ActivityMenuEntry, 'separator'>;

const copy = (label: string, text: string): Entry => ({ label, action: { kind: 'copy', text } });

/** Copy actions for a tool call, matching what its hover buttons copy. */
function toolCallEntries(msg: Extract<ChatMessage, { kind: 'tool_call' }>): Entry[] {
  const entries: Entry[] = [];
  const { toolInput } = msg;
  const view = toolViewOf(msg);
  if (view.kind === 'shell') {
    if (view.command) entries.push(copy('Copy command', view.command));
  } else if ((view.kind === 'edit' || view.kind === 'read') && view.path) {
    entries.push(copy('Copy path', view.path));
  } else if (view.kind === 'search' && view.pattern) {
    entries.push(copy('Copy pattern', view.pattern));
  } else if (toolInput != null) {
    const json = JSON.stringify(toolInput, null, 2);
    if (json !== '{}') entries.push(copy('Copy input', json));
  }
  if (msg.result) entries.push(copy('Copy output', msg.result));
  return entries;
}

function messageEntries(msg: ChatMessage): Entry[] {
  switch (msg.kind) {
    case 'user': {
      // A message of only attachments has no text to copy.
      const entries = msg.text.trim() ? [copy('Copy message', msg.text)] : [];
      // A steer has no checkpoint to rewind to.
      if (msg.uuid && !msg.steer) entries.push({ label: 'Rewind to this message', action: { kind: 'rewind', uuid: msg.uuid } });
      return entries;
    }
    case 'text': {
      const entries = [copy('Copy message', msg.text)];
      if (isPreviewableMarkdown(msg.text)) {
        entries.push({ label: 'Read in the Focus panel', action: { kind: 'focus', content: msg.text } });
      }
      return entries;
    }
    case 'thinking':
      return [copy('Copy thinking', msg.thinking)];
    case 'system':
    case 'error':
      return [copy('Copy message', msg.text)];
    case 'tool_call':
      return toolCallEntries(msg);
    default:
      return [];
  }
}

/** Menu entries for a target, most specific first: the selection, then the
 *  code block, table or link under the pointer, then the whole row. */
export function activityMenuEntries(target: ActivityMenuTarget): ActivityMenuEntry[] {
  const groups: Entry[][] = [];
  if (target.selection) {
    const { text, msgId, links, range } = target.selection;
    // The text leaves its links out: Copy puts them in the HTML beside it
    // (as Ctrl+C does), and the prompt gets them written in as Markdown.
    const copySelection: Entry = links.some((l) => l.kind === 'web')
      ? { label: 'Copy', action: { kind: 'copy-rich', text, html: htmlWithLinks(text, links) } }
      : copy('Copy', text);
    groups.push([
      copySelection,
      { label: 'Bookmark selection', action: { kind: 'bookmark', text, msgId, links, range } },
      { label: 'Copy to prompt', action: { kind: 'to-prompt', text: markdownWithLinks(text, links) } },
      // A comment is made on a message of the thread.
      ...(msgId ? [{ label: 'Comment on selection', action: { kind: 'comment', text, msgId, links, range } } satisfies Entry] : []),
    ]);
  }
  const element: Entry[] = [];
  if (target.code !== undefined) element.push(copy('Copy code', target.code));
  if (target.table) {
    const { markdown, tsv, html } = target.table;
    element.push(
      { label: 'Copy table', action: { kind: 'copy-rich', text: tsv, html } },
      copy('Copy table as Markdown', markdown),
    );
  }
  if (target.link) element.push(copy('Copy link', target.link));
  groups.push(element);
  if (target.message) groups.push(messageEntries(target.message));
  if (target.whole && target.message && 'text' in target.message && target.message.text.trim()) {
    const { id: msgId, text } = target.message;
    // The message as written: its links are in it.
    const all = { text, msgId, links: [], range: target.whole };
    groups.push([
      { label: 'Comment on this message', action: { kind: 'comment', ...all } },
      { label: 'Bookmark this message', action: { kind: 'bookmark', ...all } },
    ]);
  }

  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, g) => group.map((entry, i) => (g > 0 && i === 0 ? { ...entry, separator: true } : entry)));
}
