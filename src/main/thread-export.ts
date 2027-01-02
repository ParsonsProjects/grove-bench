/**
 * A thread saved to a file the user picks (the sidebar's Export Thread…):
 * Markdown to read, or JSON to keep everything.
 *
 * The Markdown has the messages, each tool call as one line saying what it
 * worked on, and errors. No tool output and no thinking, which would bury
 * the conversation; the JSON has all of it, as the thread's saved events.
 */
import { Marked, type Token, type Tokens } from 'marked';
import type { AgentEvent } from '../shared/types.js';
import { DEFAULT_DENY_MESSAGE, PLAN_RESTART_MESSAGE, subagentParent } from '../shared/types.js';
import { toolViewOf, toolViewSummary } from '../shared/tool-view.js';
import { localDay } from '../shared/limits.js';
import { lexBounded, markdownLimits } from '../shared/markdown-limits.js';
import { userEventParts } from '../shared/prompt-text.js';
import { safeFileName } from './fs-utils.js';
import { toolCalls } from './tool-calls.js';

export interface ThreadExportInfo {
  id: string;
  /** What the sidebar calls it: its name, or its branch. */
  title: string;
  project: string;
  branch: string;
  /** The agent the thread runs on now. */
  agent: string;
}

/** Bumped when the JSON's shape changes. */
export const THREAD_EXPORT_VERSION = 1;

type AgentChanged = Extract<AgentEvent, { type: 'agent_changed' }>;

/** `text` as inline code, on one line (its first, when it has more), with
 *  a fence it can't close early. */
function inlineCode(text: string): string {
  const lines = text.trim().split(/\r\n|\r|\n/);
  const line = lines.length > 1 ? `${lines[0]} …` : lines[0];
  const longest = Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${line}${pad}${fence}`;
}

/** `text` on one line, read as plain text rather than Markdown or HTML (a
 *  tool name can be an agent's title for the call). An underscore inside a
 *  word is left as it is (run_shell_command): only one at a word's edge can
 *  start emphasis. */
function plain(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
    .replace(/[\\`*[\]<>#~&]/g, '\\$&')
    .replace(/_(?![A-Za-z0-9])|(?<![A-Za-z0-9])_/g, '\\_');
}

const markdown = new Marked(markdownLimits());
/** A message as Markdown, in a time that goes by its length whatever it says:
 *  the whole app waits for it. */
const readMarkdown = (text: string) => lexBounded(text, markdown.defaults);

/** The fence that would close the code block `text` leaves open (a reply cut
 *  off, say), or '' when none is. One in a list or a quote ends with that. */
function openFence(text: string): string {
  if (!/`{3}|~{3}/.test(text)) return '';
  const last = readMarkdown(text).at(-1);
  const [first, ...rest] = last?.type === 'code' ? last.raw.split('\n') : [''];
  const [, fence] = /^ {0,3}(`{3,}|~{3,})/.exec(first) ?? [];
  if (!fence) return '';
  const [, end] = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rest.at(-1) ?? '') ?? [];
  return end?.startsWith(fence) ? '' : fence;
}

/** Elements that need no end tag: what follows shows all the same. */
const NO_END_TAG = new Set(('area base br col embed hr img input link meta param source track wbr '
  + 'html head body p li dt dd tr td th thead tbody tfoot colgroup option optgroup rp rt').split(' '));
/** Elements whose start hides or takes in what follows, `/>` or not. */
const TAKES_REST = new Set('script style title textarea xmp iframe noembed noframes noscript plaintext template select details dialog svg math object video audio canvas'.split(' '));
/** Elements whose content is only text, up to their end tag. */
const ONLY_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes']);
/** A comment, an instruction, a declaration or a tag in HTML, or the start of
 *  one that isn't finished (no group). */
const HTML_PART = /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[[^]*?\]\]>|<![a-z][^>]*>|<(\/?)([a-z][^\s/>]*)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*?)?(\/?)>|<(?=[a-z/!?])/gi;
/** Where one may start. */
const HTML_START = /<(?=[a-z/!?])/gi;

/** The `<` of each bit of HTML in `text` that is never finished or closed,
 *  counted from the first `<` in it. Only the first of each stretch of HTML,
 *  as what follows it there may be something else once that one is text (a
 *  code block after a `<script>`), unless `all`. */
function openHtml(text: string, all: boolean): Set<number> {
  const found: { at: number; stretch: number }[] = [];
  const elements: { name: string; at: number; stretch: number }[] = [];
  let stretch = 0;
  const count = (s: string) => s.split('<').length - 1;
  let seen = 0;
  const readHtml = (raw: string) => {
    stretch++;
    const lower = raw.toLowerCase();
    // Past the last of what ends one, nothing is finished: known without
    // reading to the end of a long message for each.
    const last = { comment: raw.lastIndexOf('-->'), instruction: raw.lastIndexOf('?>'), tag: raw.lastIndexOf('>') };
    const lastEndTags = new Map<string, number>();
    const endTagFrom = (name: string, from: number) => {
      const tag = `</${name}`;
      const lastOne = lastEndTags.get(name) ?? lower.lastIndexOf(tag);
      lastEndTags.set(name, lastOne);
      return lastOne < from ? -1 : lower.indexOf(tag, from);
    };
    HTML_START.lastIndex = 0;
    let at = seen;
    let counted = 0;
    for (let start = HTML_START.exec(raw); start; start = HTML_START.exec(raw)) {
      at += count(raw.slice(counted, start.index));
      counted = start.index;
      const end = raw.startsWith('<!--', counted) ? last.comment : raw[counted + 1] === '?' ? last.instruction : last.tag;
      HTML_PART.lastIndex = counted;
      const m = end > counted ? HTML_PART.exec(raw)! : start;
      HTML_START.lastIndex = counted + m[0].length;
      const name = m[2]?.toLowerCase();
      if (!name) {
        if (m[0] === '<') found.push({ at, stretch });
      } else if (m[1]) {
        const from = elements.findLastIndex((e) => e.name === name);
        // Those opened in it and not closed end with it, but for these.
        if (from >= 0) found.push(...elements.splice(from).slice(1).filter((e) => TAKES_REST.has(e.name)));
      } else if (!NO_END_TAG.has(name) && (!m[3] || TAKES_REST.has(name))) {
        elements.push({ name, at, stretch });
        const end = ONLY_TEXT.has(name) ? endTagFrom(name, HTML_START.lastIndex) : -1;
        if (end >= 0) HTML_START.lastIndex = end;
      }
    }
  };
  const read = (token: Token) => {
    const before = seen;
    const total = count(token.raw);
    if (token.type === 'html') {
      readHtml(token.raw);
    } else if (total > 0) {
      const t = token as Tokens.Generic;
      const cells = t.type === 'table' ? [...(t as Tokens.Table).header, ...(t as Tokens.Table).rows.flat()].flatMap((c) => c.tokens) : null;
      const parts: Token[] = cells ?? (t.items as Token[] | undefined) ?? t.tokens ?? [];
      // Some of a token's text can be in none of its parts (a link's
      // address): which `<` is which isn't known then, so it is left.
      if (parts.reduce((n, p) => n + count(p.raw), 0) === total) parts.forEach(read);
    }
    seen = before + total;
  };
  readMarkdown(text).forEach(read);
  const first = new Map<number, number>();
  found.push(...elements);
  for (const e of found) first.set(e.stretch, Math.min(e.at, first.get(e.stretch) ?? Infinity));
  return new Set(all ? found.map((e) => e.at) : first.values());
}

/** How often a message is read again for HTML that an open tag had hidden. */
const MAX_HTML_PASSES = 10;

/** `text` with the HTML it leaves open (a `<script>` someone asks about)
 *  as text: a viewer would take all that follows in the file for part of it.
 *  Code, and HTML that is closed, stay as they are. As `&lt;`, since a
 *  backslash is only one more character in a block of HTML. */
function closeHtml(text: string): string {
  let left = text;
  for (let pass = 0; pass < MAX_HTML_PASSES && /<[a-z/!?]/i.test(left); pass++) {
    const open = openHtml(left, pass === MAX_HTML_PASSES - 1);
    if (open.size === 0) break;
    let n = 0;
    left = left.replace(/</g, (lt) => (open.has(n++) ? '&lt;' : lt));
  }
  return left;
}

/** A message's text without the blank lines around it, and with the HTML and
 *  the last code block it leaves open closed: all that follows would be part
 *  of them. Its first line keeps its indent, which can make it code. */
function block(text: string): string {
  const trimmed = closeHtml(text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd());
  const fence = openFence(trimmed);
  return fence ? `${trimmed}\n${fence}` : trimmed;
}

/** Replies the app sends for the user when they typed none: not theirs. */
const DEFAULT_REPLIES: ReadonlySet<string> = new Set([DEFAULT_DENY_MESSAGE, PLAN_RESTART_MESSAGE]);

/** The thread as Markdown: a heading per speaker, the messages as written
 *  (they are Markdown already, and are left as they are), and a line per
 *  tool call. */
export function threadMarkdown(events: readonly AgentEvent[], info: ThreadExportInfo, exportedAt: Date): string {
  const calls = toolCalls(events);
  // Who answered each turn: the agent before the first switch, then each
  // switch's new agent (as the handoff transcript does).
  const firstSwitch = events.find((e): e is AgentChanged => e.type === 'agent_changed');
  let agent = firstSwitch?.fromName ?? info.agent;

  /** Paragraphs, joined with a blank line. Tool lines in a row make one
   *  paragraph of lines (not a list, which an agent's own list just above
   *  would take them into). */
  const blocks: string[] = [[
    `# ${plain(info.title)}`,
    '',
    `Project: ${plain(info.project)}  `,
    ...(info.branch ? [`Branch: ${plain(info.branch)}  `] : []),
    `Exported from Grove Bench on ${localDay(exportedAt.getTime())}`,
  ].join('\n')];
  let toolLines = false;
  /** Whose turn the blocks below belong to, so a speaker gets one heading per turn. */
  let section: string | null = null;
  const speak = (who: string) => {
    if (section === who) return;
    section = who;
    blocks.push(`## ${plain(who)}`);
    toolLines = false;
  };
  /** A block from `who`, under their heading. Nothing for an empty one. */
  const say = (who: string, text: string) => {
    if (!text.trim()) return;
    speak(who);
    blocks.push(text);
    toolLines = false;
  };
  const toolLine = (line: string) => {
    speak(agent);
    if (toolLines) blocks[blocks.length - 1] += `  \n${line}`;
    else blocks.push(line);
    toolLines = true;
  };
  /** The turn's last error said, so its result doesn't say it again. */
  let lastError = '';
  const error = (message: string) => {
    const text = plain(message);
    if (!text || text === lastError) return;
    lastError = text;
    say(agent, `> Error: ${text}`);
  };

  const sayAttached = (names: readonly (string | undefined)[]) => {
    const named = names.filter((n) => !!n) as string[];
    if (named.length > 0) say('You', `Attached: ${named.map(inlineCode).join(', ')}`);
  };

  for (const e of events) {
    if (subagentParent(e)) continue;
    switch (e.type) {
      case 'user_message': {
        // What was typed, without the contents of attached text files and
        // @-mentioned files, which are sent with it.
        const { typed, names } = userEventParts(e);
        section = null;
        lastError = '';
        speak('You');
        say('You', block(typed));
        sayAttached(names);
        break;
      }
      case 'assistant_text':
        say(agent, block(e.text));
        break;
      case 'tool_use_summary':
        say(agent, block(e.summary));
        break;
      case 'assistant_tool_use': {
        const call = calls.get(e)!;
        const view = toolViewOf(call);
        if (view.questions?.length) {
          // In full: the answer, given below as yours, means little without it.
          for (const q of view.questions) {
            say(agent, `Asked: ${plain(q.full ?? q.question)}`);
            say(agent, q.options.map((o) => `- ${plain(o.label)}${o.description ? `: ${plain(o.description)}` : ''}`).join('\n'));
          }
          break;
        }
        const summary = toolViewSummary(view);
        toolLine(`→ ${plain(call.toolName)}${summary ? ` ${inlineCode(summary)}` : ''}`);
        break;
      }
      case 'permission_request':
        if (e.planText?.trim()) {
          say(agent, '**Proposed plan:**');
          say(agent, block(e.planText));
        }
        break;
      case 'permission_resolved':
        // A reply the user typed: an answer to the agent's question, or what
        // to change in a plan or why not to run a tool.
        if (e.message && !DEFAULT_REPLIES.has(e.message)) say('You', block(e.message));
        sayAttached([...(e.images ?? []), ...(e.files ?? [])].map((f) => f.name));
        break;
      case 'error':
        error(e.message);
        break;
      case 'result':
        // The reason, when the result has one (Claude Code puts an API error
        // in its text); a failure already reported isn't repeated.
        if (e.isError) error(e.errors?.length ? e.errors.join('; ') : e.result ?? '');
        break;
      case 'agent_changed':
        agent = e.toName;
        section = null;
        blocks.push(`*Switched from ${plain(e.fromName)} to ${plain(e.toName)}.*`);
        toolLines = false;
        break;
    }
  }
  return `${blocks.join('\n\n')}\n`;
}

/** The thread as JSON: what it is, and every event it saved. */
export function threadJson(events: readonly AgentEvent[], info: ThreadExportInfo, exportedAt: Date): string {
  return `${JSON.stringify({
    groveBenchThread: THREAD_EXPORT_VERSION,
    exportedAt: exportedAt.toISOString(),
    thread: info,
    events,
  }, null, 2)}\n`;
}

/** A file name for the save dialog: the title without characters Windows
 *  doesn't allow, kept short, and never a name Windows keeps for a device. */
export function exportFileName(title: string, extension: 'md' | 'json'): string {
  return `${safeFileName(title, 80, 'Thread ') || 'Thread'}.${extension}`;
}
