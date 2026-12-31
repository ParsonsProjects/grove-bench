/**
 * What is Gemini CLI's alone: its API key, and how it describes tool calls.
 *
 * The key: Google stopped serving Gemini CLI to personal Google
 * accounts on 18 June 2026 ("This client is no longer supported for Gemini
 * Code Assist for individuals"); API keys, Vertex AI and Code Assist
 * Standard or Enterprise still work, so a key saved in Grove is the way in
 * for most people.
 *
 * Gemini CLI reads the key from GEMINI_API_KEY only once it is set to sign in
 * with a key. Set to another sign-in, it uses that one, or turns session/new
 * down if it no longer works (the old Google sign-in). So the adapter asks it
 * to sign in with method 'gemini-api-key', passing the key in
 * `_meta['api-key']`. Gemini CLI then saves that choice in its own settings,
 * so it is asked once, not at every start, and it deletes the Google sign-in
 * it had, so the key is checked before (Gemini CLI 0.74.1,
 * acpSessionManager.ts and `authenticate` in acpRpcDispatcher.ts).
 */
import { groveToolOf } from '../../../shared/grove-tools.js';
import { checkKeyWithGet, type KeyCheckFetch } from '../key-check.js';
import { comparable } from './gemini-settings.js';
import { firstText } from './mapping.js';
import type { AcpToolCall } from './protocol.js';

/** Lists models, which any working key may do (Gemini API, models.list). */
const GEMINI_KEY_CHECK_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';

/** True when Google accepts the key, false when it refuses it (400 for a key
 *  that isn't valid, 401/403 for one that may not call the Gemini API), null
 *  when that couldn't be told (offline, a server error). */
export async function verifyGeminiKey(
  key: string,
  { fetchFn }: { fetchFn?: KeyCheckFetch } = {},
): Promise<boolean | null> {
  return checkKeyWithGet(GEMINI_KEY_CHECK_URL, { 'x-goog-api-key': key }, { refused: [400, 401, 403], label: 'gemini', fetchFn });
}

/**
 * Versions whose title for a command is the command itself, whole: 0.40.1 to
 * 0.74.1 were read (getDisplayTitle in tools/shell.ts returns
 * `params.command`, and nothing cuts it on its way out). Deny rules read that
 * title, and allow rules and Read-safe trust it when the command runs in the
 * thread's folder (commandFolder), so a version nobody has read stays out.
 */
const TITLE_IS_COMMAND = { from: 40, to: 74 };

function titleIsCommand(version: string | undefined): boolean {
  const minor = Number(/^0\.(\d+)\.\d+/.exec(version ?? '')?.[1] ?? NaN);
  return minor >= TITLE_IS_COMMAND.from && minor <= TITLE_IS_COMMAND.to;
}

/**
 * Where a command runs (AcpToolCall.otherFolder). The model can name a folder
 * (`dir_path`), which isn't in the title but in the text with it:
 * `[in <dir_path>]`, or `[current working directory <its own>]` without one.
 * The model's description of the command and `[background]` come after, so how
 * the text starts is Gemini CLI's own word (getContextualDetails in
 * tools/shell.ts, 0.40.1 to 0.74.1; the text is with the call since 0.43.0).
 */
function commandFolder(call: AcpToolCall, cwd: string): string | false {
  const text = firstText(call.content) ?? '';
  const own = /^\[current working directory ([^\]]+)\]/.exec(text)?.[1];
  if (own && comparable(own) === comparable(cwd)) return false;
  // A name with brackets could end anywhere: then all of the text is shown.
  return /^\[(?:in|current working directory) ([^\]]*)\](?: \([^\]]*\))?(?: \[background\])?$/.exec(text)?.[1] ?? text;
}

/**
 * A call with what Gemini CLI says outside the protocol's fields. It sends
 * no name and no input, only a title. That is the command for a call of kind
 * `execute`, which only its shell tool has; a request about an MCP tool names
 * the server and the tool in `_meta` (acpSession.ts, 0.74.1). The text of a
 * call that has ended is what the command wrote, not where it ran.
 */
export function readGeminiCall(call: AcpToolCall, version: string | undefined, cwd: string): AcpToolCall {
  if (call.kind === 'execute' && call.title && call.rawInput == null && titleIsCommand(version)) {
    const ended = call.status === 'completed' || call.status === 'failed';
    return { ...call, rawInput: { command: call.title }, ...(ended ? {} : { otherFolder: commandFolder(call, cwd) }) };
  }
  const meta = call._meta?.['gemini-cli'] as { mcp?: { server_name?: unknown; tool_name?: unknown } } | undefined;
  const { server_name: server, tool_name: tool } = meta?.mcp ?? {};
  return typeof server === 'string' && typeof tool === 'string' ? { ...call, name: `mcp__${server}__${tool}` } : call;
}

/**
 * The path in Gemini CLI's own request to read a file the prompt links,
 * before the prompt goes to the model, or null for any other request
 * (#resolvePrompt in acpSession.ts, 0.74.1). It has an id of its own and names
 * the file only in words, and Gemini CLI says nothing more about it. A tool
 * call the model makes has the id Google's API or Gemini CLI gave it.
 */
export function geminiPromptFile(call: AcpToolCall): string | null {
  const file = /^Allow access to absolute path: (.+)$/s.exec(call.title ?? '')?.[1];
  if (!file || call.kind !== 'read' || call.rawInput != null || call._meta || call.locations?.length) return null;
  const start = `resolve-prompt-${file}-`;
  return call.toolCallId.startsWith(start) && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(call.toolCallId.slice(start.length)) ? file : null;
}

/** A value as Gemini CLI writes it in a title (formatParamValue in
 *  mcp-tool.ts, 0.74.1). */
function titleValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(titleValue).join(', ')}]`;
  if (value && typeof value === 'object') {
    return `(${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${titleValue(v)}`).join(', ')})`;
  }
  return String(value);
}

/**
 * Whether `title` is how Gemini CLI writes a call of `tool` with `args`:
 * `tool(key: value, key: value)`, uncut and in the order the model gave them
 * (formatToolDescription in mcp-tool.ts, 0.74.1), or the tool's display name
 * without any. A value that itself reads like another argument could be two
 * different calls, so it doesn't count. Nor does any other way of writing it.
 * It adds a field to every tool, `wait_for_previous`, which only sets the
 * order it runs calls in (tools.ts). The title shows it, but Grove's server
 * leaves out what isn't one of the tool's `fields`, so it isn't in `args`.
 */
export function geminiTitleShows(title: string, tool: string, args: Record<string, unknown>, fields: readonly string[]): boolean {
  const given = Object.entries(args).filter(([, v]) => v !== undefined);
  if (given.length === 0 && groveToolOf(title)?.tool === tool) return true;
  if (!title.startsWith(`${tool}(`) || !title.endsWith(')')) return false;
  const parts = given.map(([key, value]) => ({ text: `${key}: ${titleValue(value)}`, value: titleValue(value) }));
  if (parts.some((p) => [...fields, 'wait_for_previous'].some((f) => p.value.includes(`, ${f}: `)))) return false;
  const inOrder = (rest: string, left: typeof parts): boolean => left.some((p) => {
    const others = left.filter((o) => o !== p);
    return others.length === 0 ? rest === p.text : rest.startsWith(`${p.text}, `) && inOrder(rest.slice(p.text.length + 2), others);
  });
  const shown = title.slice(tool.length + 1, -1);
  if (inOrder(shown, parts)) return true;
  return !fields.includes('wait_for_previous')
    && ['true', 'false'].some((value) => inOrder(shown, [...parts, { text: `wait_for_previous: ${value}`, value }]));
}
