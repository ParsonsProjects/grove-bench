/**
 * What may leave with usage data and crash reports. PostHog adds the page's
 * address to every event by itself, and that is a file in the user's own
 * folder; an error's message and stack can name their projects. So each event
 * goes through here last (before_send), whole: whatever PostHog adds in a
 * later version is judged by what it holds, not by its name.
 */
import type { CaptureResult } from 'posthog-js';

/** The most of a crash's message or function name that is sent. */
export const CRASH_TEXT_MAX = 200;
/** The most of one that is looked at: past this it can't be shown anyway. */
const SCAN_MAX = 2000;

/** Files whose names are kept when their folders are cut. Any other last
 *  part of a path may be a folder's name, and so may a word before a space. */
const FILE_NAME = /^[^\\/\s]*?\.(?:[cm]?[jt]sx?|svelte|css|html?|jsonl?|md|ya?ml|toml|txt|log|lock|env|exe|cmd|bat|ps1|dll|node|asar|png|svg)(?![\w-])/i;
/** What a quoted name in code looks like: `reading 'title'`. */
const CODE_NAME = /^[\w$.:#-]{1,40}$/;
/** What the browser and Electron write before one. Anywhere else a quoted
 *  word may be the user's: a branch, a project. */
const BEFORE_CODE_NAME = /(?:\((?:reading|setting) |remote method |handler registered for |Unexpected token |Failed to execute |Failed to execute '\w+' on |(?:set|destructure|redefine|delete) property |export named |Identifier |not of type )$/;
/** All a built app's Svelte error says is where it's explained. */
const SVELTE_ERROR = /https:\/\/svelte\.dev\/e\/(\w+)/g;
/** An id or key: long, unbroken, and with a digit in it. */
const LONG_TOKEN = /(?=[\w+=~-]*\d)[\w+=~-]{20,}/g;
/** Quoted text, to the end when the quote isn't closed. An apostrophe inside
 *  a word neither opens nor closes one. */
const QUOTED = /(?<!\w)(['"`])(.*?)(?:\1(?!\w)|$)/g;
/** A failed command, as execa words it: the program, then its arguments. */
const COMMAND = /^(.*?\bCommand (?:failed|timed out|was killed|didn't start)[^:]*: ).*$/;

/** The end of a path, once its folders are gone: the file's name and what
 *  follows it. Without a file's name, where the path ends can't be told from
 *  the words after it, so those go too. */
function pathEnd(rest: string): string {
  return FILE_NAME.test(rest) ? rest : '<path>';
}

/**
 * A crash's message, function name or file, cut down to what says which bug
 * it was: its first line, with paths cut to file names, and without quoted
 * text (but for names from code), commands' arguments, addresses, ids and keys.
 */
export function crashText(text: string): string {
  // Node's own files have no user's folder in them.
  if (/^node:[\w/]+$/.test(text)) return text;
  const line = text.slice(0, SCAN_MAX).trimStart().split(/[\r\n]/, 1)[0];
  let cut = line
    .replace(SVELTE_ERROR, 'svelte:$1')
    .replace(COMMAND, '$1<command>')
    .replace(QUOTED, (_all, quote: string, inside: string, at: number, whole: string) => {
      const isPath = /[\\/]/.test(inside);
      const kept = isPath ? pathEnd(inside.replace(/^.*[\\/]/, '')) : inside;
      const keep = kept === '<path>' || (CODE_NAME.test(kept) && (isPath || BEFORE_CODE_NAME.test(whole.slice(0, at))));
      return `${quote}${keep ? kept : '<text>'}${quote}`;
    })
    // Not quoted, a path may have spaces: from the word it starts in to the
    // last separator on the line.
    .replace(/\S*[\\/](?:.*[\\/])?(.*)$/, (_all, rest: string) => pathEnd(rest))
    .replace(/\S+@\S+/g, '<address>');
  // A stack frame's file, whose build hash tells one version from another.
  if (FILE_NAME.exec(cut)?.[0] === cut) return cut;
  cut = cut.replace(LONG_TOKEN, '<id>');
  return cut.length > CRASH_TEXT_MAX ? `${cut.slice(0, CRASH_TEXT_MAX - 1)}…` : cut;
}

/** An address or an absolute path, anywhere in a value. */
const ADDRESS_OR_PATH = /[a-z][a-z\d+.-]*:[\\/]|\\|(?:^|[\s"'(=,])[~.]*\//i;
/** Names of properties that say where the page is or came from, for values
 *  that don't look like an address (a host, "$direct"). */
const PAGE_PROPERTY = /(?:url|path(?:name)?|referr(?:er|ing_domain)|host)$/i;

/** `value` with `text` run on every string in it. */
function mapStrings(value: unknown, text: (s: string) => string): unknown {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, text));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, text)]));
  }
  return value;
}

/** Whether a string anywhere in `value` is or holds an address or path. */
function holdsPath(value: unknown): boolean {
  let found = false;
  mapStrings(value, (s) => {
    found ||= ADDRESS_OR_PATH.test(s);
    return s;
  });
  return found;
}

/** An event's properties without the ones that name an address or a path.
 *  The error in a crash report is cut down instead (crashText). */
function filterProperties<T extends Record<string, unknown> | undefined>(properties: T): T {
  if (!properties) return properties;
  return Object.fromEntries(Object.entries(properties).flatMap(([name, value]) => {
    if (name.startsWith('$exception')) return [[name, mapStrings(value, crashText)]];
    return PAGE_PROPERTY.test(name) || holdsPath(value) ? [] : [[name, value]];
  })) as T;
}

/** PostHog's before_send hook: the last step before an event is queued. */
export function filterEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  return {
    ...event,
    properties: filterProperties(event.properties),
    ...(event.$set ? { $set: filterProperties(event.$set) } : {}),
    ...(event.$set_once ? { $set_once: filterProperties(event.$set_once) } : {}),
  };
}
