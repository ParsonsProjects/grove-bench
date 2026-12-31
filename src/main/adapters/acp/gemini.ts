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
 * so it is asked once, not at every start (Gemini CLI 0.74.1,
 * acpSessionManager.ts and `authenticate` in acpRpcDispatcher.ts).
 */
import { groveToolOf } from '../../../shared/grove-tools.js';
import { checkKeyWithGet, type KeyCheckFetch } from '../key-check.js';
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
 * `params.command`, and nothing cuts it on its way out). Rules and Read-safe
 * trust that title, so a version nobody has read stays out.
 */
const TITLE_IS_COMMAND = { from: 40, to: 74 };

function titleIsCommand(version: string | undefined): boolean {
  const minor = Number(/^0\.(\d+)\.\d+/.exec(version ?? '')?.[1] ?? NaN);
  return minor >= TITLE_IS_COMMAND.from && minor <= TITLE_IS_COMMAND.to;
}

/**
 * A call with what Gemini CLI says outside the protocol's fields. It sends
 * no name and no input, only a title. That is the command for a call of kind
 * `execute`, which only its shell tool has; a request about an MCP tool names
 * the server and the tool in `_meta` (acpSession.ts, 0.74.1).
 */
export function readGeminiCall(call: AcpToolCall, version: string | undefined): AcpToolCall {
  if (call.kind === 'execute' && call.title && call.rawInput == null && titleIsCommand(version)) {
    return { ...call, rawInput: { command: call.title } };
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
 */
export function geminiTitleShows(title: string, tool: string, args: Record<string, unknown>, fields: readonly string[]): boolean {
  const given = Object.entries(args).filter(([, v]) => v !== undefined);
  if (given.length === 0) return groveToolOf(title)?.tool === tool;
  if (!title.startsWith(`${tool}(`) || !title.endsWith(')')) return false;
  const parts = given.map(([key, value]) => ({ text: `${key}: ${titleValue(value)}`, value: titleValue(value) }));
  if (parts.some((p) => fields.some((f) => p.value.includes(`, ${f}: `)))) return false;
  const inOrder = (rest: string, left: typeof parts): boolean => left.some((p) => {
    const others = left.filter((o) => o !== p);
    return others.length === 0 ? rest === p.text : rest.startsWith(`${p.text}, `) && inOrder(rest.slice(p.text.length + 2), others);
  });
  return inOrder(title.slice(tool.length + 1, -1), parts);
}
