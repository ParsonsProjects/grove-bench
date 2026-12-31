import { subagentParent, type AgentEvent, type EventSearchHit, type SessionPreview } from '../shared/types.js';
import { lastTurnFailedIn } from '../shared/last-turn.js';
import { stripFileContext, userEventText } from '../shared/prompt-text.js';
import { oneLine, plainSnippet, stripMarkdown } from '../shared/plain-text.js';
import { isSlashCommand } from '../shared/slash-command.js';
import type { ToolView } from '../shared/tool-view.js';

export type { EventSearchHit };

/** The strings and numbers in a tool's input, however it nests them (bounded:
 *  a question's options are five deep). */
function leaves(input: unknown, depth = 0): string[] {
  if (depth > 6 || input == null) return [];
  if (typeof input === 'string' || typeof input === 'number') return [String(input)];
  return typeof input === 'object' ? Object.values(input).flatMap((v) => leaves(v, depth + 1)) : [];
}

/** What a tool call shows: its name, its input, and what only its view says
 *  (some agents send no input, or a title of their own). */
function callText(call: { toolName?: string; toolInput?: unknown; toolView?: ToolView }): string {
  const input = [call.toolName ?? '', ...leaves(call.toolInput)].filter(Boolean).join(' ');
  if (!call.toolView) return input;
  const { path, morePaths, edits, write, moreEdits, command, pattern, url, query, summary, questions, prompt } = call.toolView;
  const more = leaves([path, morePaths, edits, write, moreEdits, command, pattern, url, query, summary, questions, prompt]);
  return [input, ...more.filter((part) => part && !input.includes(part))].filter(Boolean).join(' ');
}

/** Display label for a matched event, mirroring how the renderer categorises messages. */
export function eventKind(event: AgentEvent): string {
  switch (event.type) {
    case 'user_message':
      return 'user';
    case 'assistant_text':
    case 'tool_use_summary':
      return 'assistant';
    case 'thinking':
      return 'thinking';
    case 'assistant_tool_use':
    case 'tool_update':
    case 'tool_result':
      return 'tool';
    case 'permission_request':
      return 'permission';
    case 'result':
      return 'result';
    default:
      return 'system';
  }
}

/**
 * Extract searchable text from a raw AgentEvent — the event-level analogue of the
 * renderer's message-level searchableText. Transient/noise events (streaming
 * deltas, activity, usage, progress, …) return '' so they're never matched,
 * and so do a subagent's, which the thread shows in its own panel.
 */
export function searchableEventText(event: AgentEvent): string {
  if (subagentParent(event)) return '';
  switch (event.type) {
    case 'user_message':
      // As the chat shows it, so a hit never lands in attached file content.
      return userEventText(event);
    case 'assistant_text':
    case 'tool_use_summary':
      return 'text' in event ? event.text : event.summary;
    case 'thinking':
      return event.thinking;
    case 'assistant_tool_use':
    case 'tool_update':
      return callText(event);
    case 'tool_result':
      return event.content;
    case 'permission_request':
      return `${callText(event)} ${event.planText ?? ''}`.trim();
    case 'result':
      return [event.result ?? '', ...(event.errors ?? [])].join(' ');
    case 'status':
    case 'error':
      return event.message;
    case 'compact_boundary':
      return `Context compacted (${event.trigger})`;
    case 'files_made':
      return event.files.map((f) => f.path).join(' ');
    default:
      return '';
  }
}

/** Marks inside a line, which part the words the thread shows side by side. */
const INLINE_MARKS = /[`*~]|\]\(|<http/;
/** Longer lines are kept as they are: the rules for emphasis take time by the
 *  square of a line. Splits so that every other part is one. */
const LONG_LINE = /^(.{4001,})$/m;

/** The words of a Markdown message as the thread shows them, when that isn't
 *  how they are written: someone looking for "Run npm test" sees no ticks. */
function plainText(event: AgentEvent, text: string): string | undefined {
  const markdown = event.type === 'user_message' || event.type === 'assistant_text' || event.type === 'tool_use_summary'
    || (event.type === 'permission_request' && !!event.planText);
  if (!markdown || !INLINE_MARKS.test(text)) return undefined;
  const plain = text.split(LONG_LINE).map((part, i) => (i % 2 ? part : stripMarkdown(part))).join('');
  return plain === text ? undefined : plain;
}

/** Whether the turn that ended well at `i` gives as its result the reply just
 *  before it, as Claude Code's do: one message, not to be found twice. */
function repeatsReply(events: readonly AgentEvent[], i: number): boolean {
  const end = events[i];
  if (end.type !== 'result' || end.isError || end.errors?.length || !end.result) return false;
  for (let k = i - 1; k >= 0; k--) {
    const e = events[k];
    if (e.type === 'result') return false;
    if (e.type === 'assistant_text' && !subagentParent(e)) return e.text.trim() === end.result.trim();
  }
  return false;
}

/**
 * Find the index of the first event carrying the given SDK uuid, or -1. Used to
 * re-anchor a bookmark to its source message when runtime ids / cached event
 * indices have shifted across reloads. Empty/blank uuids never match.
 */
export function findEventIndexByUuid(events: AgentEvent[], uuid: string): number {
  if (!uuid) return -1;
  return events.findIndex((e) => 'uuid' in e && e.uuid === uuid);
}

const SNIPPET_RADIUS = 40;
/** Widest stretch between matched words that one snippet shows (words search). */
const SNIPPET_MAX_SPAN = 60;
/** Least text kept before a wide span of words, which needs the room. */
const SNIPPET_MIN_LEAD = 8;

/** Build a whitespace-collapsed window around [from, to), with ellipses when
 *  cut, keeping `lead` characters before it. */
function makeSnippet(normalized: string, from: number, to: number, lead = SNIPPET_RADIUS): string {
  const start = Math.max(0, from - lead);
  const end = Math.min(normalized.length, to + SNIPPET_RADIUS);
  let snippet = normalized.slice(start, end);
  if (start > 0) snippet = `…${snippet}`;
  if (end < normalized.length) snippet = `${snippet}…`;
  return snippet;
}

const PREVIEW_MAX_LEN = 160;

/** Text of the first real user prompt (slash commands and attachment-only
 *  messages skipped), trimmed but otherwise as sent, or null when the history
 *  has none. */
export function firstUserPrompt(events: AgentEvent[]): string | null {
  for (const e of events) {
    if (e.type !== 'user_message') continue;
    const typed = stripFileContext(e.text).trim();
    if (typed && !isSlashCommand(typed)) return e.text.trim();
  }
  return null;
}

/**
 * Derive a lightweight conversation preview from a session's event history:
 * the first real user prompt (slash commands skipped) and the most recent
 * user/assistant text. User messages read as the chat shows them, not with
 * attached file content. Both empty when the history has no such events. And
 * whether its last turn failed.
 */
export function extractSessionPreview(events: AgentEvent[]): SessionPreview {
  let firstPrompt = '';
  for (const e of events) {
    if (e.type !== 'user_message') continue;
    const text = userEventText(e).trim();
    if (!text || isSlashCommand(text)) continue;
    // A message that is only markdown syntax has no preview; try the next.
    firstPrompt = plainSnippet(text, PREVIEW_MAX_LEN);
    if (firstPrompt) break;
  }

  let lastText = '';
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (subagentParent(e)) continue;
    if (e.type === 'assistant_text' || e.type === 'user_message') {
      const text = (e.type === 'user_message' ? userEventText(e) : e.text).trim();
      if (!text || (e.type === 'user_message' && isSlashCommand(text))) continue;
      // A message that is only markdown syntax has no preview; look further back.
      lastText = plainSnippet(text, PREVIEW_MAX_LEN);
      if (lastText) break;
    }
    if (e.type === 'tool_use_summary' && e.summary.trim()) {
      lastText = oneLine(e.summary, PREVIEW_MAX_LEN);
      break;
    }
  }

  return { firstPrompt, lastText, ...(lastTurnFailedIn(events) ? { failed: true } : {}) };
}

/** Escape a string for literal use in a RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One piece of a query, compiled for case-insensitive matching. */
interface Term {
  /** Tests raw event text: any whitespace run matches a space in the query,
   *  so events don't need normalising until one actually matches. */
  raw: RegExp;
  /** Locates the match in whitespace-collapsed text, for the snippet. */
  normalized: RegExp;
}

/** A query compiled for matching against event text. */
interface CompiledQuery {
  /** The whole query, as typed. */
  phrase: Term;
  /** Words search only, for a query of two or more words: each word, which
   *  must all appear in an event, in any order. Null otherwise. */
  words: Term[] | null;
}

/** How a query matches. `phrase` (default): the query as typed, as the
 *  in-thread search bar does. `words`: every word, in any order, with events
 *  holding the query as typed ranked first, as the thread finder does. */
export interface EventSearchOptions {
  mode?: 'phrase' | 'words';
}

function compileTerm(text: string): Term {
  const literal = escapeRegExp(text);
  return { raw: new RegExp(literal.replace(/ /g, '\\s+'), 'i'), normalized: new RegExp(literal, 'i') };
}

function compileQuery(query: string, opts: EventSearchOptions = {}): CompiledQuery | null {
  const q = query.replace(/\s+/g, ' ').trim();
  if (!q) return null;
  const parts = q.split(' ');
  const words = opts.mode === 'words' && parts.length > 1
    ? [...new Set(parts.map((w) => w.toLowerCase()))].map(compileTerm)
    : null;
  return { phrase: compileTerm(q), words };
}

/** Where a snippet should centre in whitespace-collapsed text: around the
 *  longest term's match, widened to take in the others that fit. Null when a
 *  term isn't there. */
function matchSpan(normalized: string, terms: readonly Term[]): [number, number] | null {
  const found: [number, number][] = [];
  for (const term of terms) {
    const match = term.normalized.exec(normalized);
    if (!match) return null;
    found.push([match.index, match.index + match[0].length]);
  }
  let [from, to] = found.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  for (const [s, e] of found) {
    if (Math.max(to, e) - Math.min(from, s) <= SNIPPET_MAX_SPAN) [from, to] = [Math.min(from, s), Math.max(to, e)];
  }
  return [from, to];
}

/** Build the hit for an event whose raw text matched every term. */
function makeHit(text: string, terms: readonly Term[], eventIndex: number, kind: string): EventSearchHit | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const span = matchSpan(normalized, terms);
  if (!span) return null;
  const [from, to] = span;
  // The finder shows a snippet on one cut-off line: the wider the span of
  // words, the less comes before it, so the last word still shows.
  const lead = terms.length > 1 ? Math.max(SNIPPET_MIN_LEAD, SNIPPET_RADIUS - (to - from)) : SNIPPET_RADIUS;
  return { eventIndex, kind, snippet: makeSnippet(normalized, from, to, lead) };
}

/** An event's text, as an index keeps it. */
interface IndexedText {
  text: string;
  /** Its words without their Markdown (plainText), when that differs. */
  plain?: string;
  eventIndex: number;
  kind: string;
  /** For a tool call or an update to one: the index of the call's first
   *  event. They are versions of one message, found once. */
  call?: number;
}

/**
 * Up to `limit` hits in `texts` (oldest first), newest first. In words mode,
 * events holding the query as typed come before those that only hold its
 * words apart (marked `wordsApart`), so the whole history is read unless
 * `limit` of the first kind turn up. A call is found once, in its newest
 * version of the better kind.
 */
function collectHits(query: CompiledQuery, limit: number, texts: readonly IndexedText[]): EventSearchHit[] {
  const together: EventSearchHit[] = [];
  const apart: EventSearchHit[] = [];
  const calls = new Map<number, EventSearchHit>();
  for (let k = texts.length - 1; k >= 0 && together.length < limit; k--) {
    const { text, plain, eventIndex, kind, call } = texts[k];
    const newer = call === undefined ? undefined : calls.get(call);
    if (newer && !newer.wordsApart) continue;
    let hit: EventSearchHit | null = null;
    const typed = query.phrase.raw.test(text) ? text : plain !== undefined && query.phrase.raw.test(plain) ? plain : null;
    if (typed !== null) {
      hit = makeHit(typed, [query.phrase], eventIndex, kind);
      if (hit) {
        together.push(hit);
        if (newer) apart.splice(apart.indexOf(newer), 1);
      }
    } else if (!newer && query.words && apart.length < limit && query.words.every((w) => w.raw.test(text))) {
      hit = makeHit(text, query.words, eventIndex, kind);
      if (hit) {
        hit = { ...hit, wordsApart: true };
        apart.push(hit);
      }
    }
    if (hit && call !== undefined) calls.set(call, hit);
  }
  return [...together, ...apart].slice(0, limit);
}

/**
 * Search a session's event history for a query, newest match first. Returns up to
 * `limit` hits, each with the absolute event index (so the renderer can page in
 * exactly that depth) and a snippet for the results dropdown.
 */
export function searchEvents(events: readonly AgentEvent[], query: string, limit = 100, opts: EventSearchOptions = {}): EventSearchHit[] {
  const index = new EventSearchIndex();
  index.append(events);
  return index.search(query, limit, opts);
}

/** Hits holding the query as typed first, keeping each group's order. */
export function togetherFirst<T extends EventSearchHit>(hits: T[]): T[] {
  return [...hits.filter((h) => !h.wordsApart), ...hits.filter((h) => h.wordsApart)];
}

/**
 * Search text for one conversation, built once and reused across keystrokes:
 * each event's searchable text, so a query no longer re-parses the log or
 * re-extracts every event. Append-only, like the histories it mirrors.
 */
export class EventSearchIndex {
  /** Source events consumed so far; the next append starts here. */
  indexedCount = 0;
  /** Oldest first. */
  private texts: IndexedText[] = [];
  /** Each call by its id (the last one's, when an agent uses an id again):
   *  its first event, and the text last indexed for it. */
  private calls = new Map<string, { at: number; text: string }>();
  private chars = 0;

  /** Retained text size in chars. */
  get size(): number {
    return this.chars;
  }

  /** Index events[indexedCount..]. */
  append(events: readonly AgentEvent[]): void {
    for (let i = this.indexedCount; i < events.length; i++) {
      const event = events[i];
      const text = repeatsReply(events, i) ? '' : searchableEventText(event);
      let call: number | undefined;
      if (event.type === 'assistant_tool_use' || event.type === 'tool_update') {
        const known = event.type === 'tool_update' ? this.calls.get(event.toolUseId) : undefined;
        // Agents send an update for a call's output too, with the same input.
        if (known?.text.includes(text)) continue;
        call = known?.at ?? i;
        this.calls.set(event.toolUseId, { at: call, text });
      }
      if (!text) continue;
      const plain = plainText(event, text);
      this.texts.push({ text, ...(plain !== undefined ? { plain } : {}), eventIndex: i, kind: eventKind(event), ...(call !== undefined ? { call } : {}) });
      this.chars += text.length + (plain?.length ?? 0);
    }
    this.indexedCount = events.length;
  }

  /** Newest-first hits, at most one per event and one per call. */
  search(query: string, limit = 100, opts: EventSearchOptions = {}): EventSearchHit[] {
    const compiled = compileQuery(query, opts);
    return compiled ? collectHits(compiled, limit, this.texts) : [];
  }
}

interface SearchIndexEntry {
  /** What the index was built from: a live history array (grows in place) or
   *  a version string for an immutable snapshot (an on-disk log). */
  source: readonly AgentEvent[] | string;
  index: EventSearchIndex;
  /** Last search pass that used this entry. */
  pass: number;
}

/**
 * Size-bounded cache of per-conversation search indexes. Cross-conversation
 * search walks every conversation in the same order on each keystroke, which
 * defeats plain LRU once they don't all fit (every lookup misses). So entries
 * used by the current pass are never evicted to make room in that pass: an
 * index that doesn't fit is used once and dropped, and the rest stay cached.
 */
export class SearchIndexCache {
  private entries = new Map<string, SearchIndexEntry>();
  private total = 0;
  private pass = 0;

  constructor(private readonly budget: number) {}

  /** Retained text size in chars across all cached indexes. */
  get size(): number {
    return this.total;
  }

  /** Start a search request; entries it touches are protected from eviction until the next one. */
  beginPass(): void {
    this.pass++;
  }

  /** Index for a history that only grows in place (a live session's event array). */
  live(id: string, events: readonly AgentEvent[]): EventSearchIndex {
    const entry = this.lookup(id, events);
    // Histories only grow in place; a shorter array was edited, so rebuild.
    if (!entry || events.length < entry.index.indexedCount) return this.add(id, events, events);
    if (events.length > entry.index.indexedCount) {
      this.total -= entry.index.size;
      entry.index.append(events);
      this.total += entry.index.size;
      this.fit(id);
    }
    return entry.index;
  }

  /** Index for an immutable snapshot identified by `version`. `load` runs only
   *  on a miss; when it returns null (unreadable), nothing is cached. */
  snapshot(id: string, version: string, load: () => readonly AgentEvent[] | null): EventSearchIndex | null {
    const cached = this.lookup(id, version);
    if (cached) return cached.index;
    const events = load();
    return events ? this.add(id, version, events) : null;
  }

  delete(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.total -= entry.index.size;
    this.entries.delete(id);
  }

  private lookup(id: string, source: SearchIndexEntry['source']): SearchIndexEntry | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.source !== source) {
      this.delete(id);
      return undefined;
    }
    // Refresh recency (Map keeps insertion order; oldest is evicted first).
    this.entries.delete(id);
    this.entries.set(id, entry);
    entry.pass = this.pass;
    return entry;
  }

  private add(id: string, source: SearchIndexEntry['source'], events: readonly AgentEvent[]): EventSearchIndex {
    this.delete(id);
    const index = new EventSearchIndex();
    index.append(events);
    this.entries.set(id, { source, index, pass: this.pass });
    this.total += index.size;
    this.fit(id);
    return index;
  }

  /** Evict older entries until within budget; drop `id` itself if it still doesn't fit. */
  private fit(id: string): void {
    for (const [key, entry] of this.entries) {
      if (this.total <= this.budget) return;
      if (key !== id && entry.pass < this.pass) this.delete(key);
    }
    if (this.total > this.budget) this.delete(id);
  }
}
