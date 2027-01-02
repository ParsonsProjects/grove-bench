import type { McpAddServerOpts } from '../../shared/types.js';

/** A server parsed from pasted JSON, ready to add once a scope is picked. */
export type ParsedMcpServer = Omit<McpAddServerOpts, 'scope' | 'cwd'>;

export type McpJsonParseResult = (
  | {
    ok: true;
    servers: ParsedMcpServer[];
    /** What a server's config has that the add command has no option for, by
     *  its name: added without it, the server may not work. */
    leftOut?: Map<string, string[]>;
    /** Servers the config has turned off. Added, they are on. */
    turnedOff?: string[];
    /** The config has VS Code's `inputs`: values it asks for and keeps, which
     *  no add command has an option for. */
    inputsLost?: true;
    /** The `${input:...}` a server would be saved with as they are, by its
     *  name: only VS Code fills them in. */
    asksFor?: Map<string, string[]>;
  }
  | { ok: false; error: string }
) & { /** A single config with no name of its own, named or not: ask for one. */ needsName?: boolean };

/** An agent's rule for server names (see McpSupport.config). */
export interface McpNameRule {
  /** RegExp source a name must match. */
  pattern: string;
  /** The rule in words, for the error. */
  rule: string;
}

/**
 * Parse an MCP server config pasted from a README or another client. Accepts
 * the usual shapes:
 *   { "mcpServers": { "name": { ... } } }   (Claude Desktop, .mcp.json)
 *   { "servers": { "name": { ... } } }      (VS Code)
 *   { "name": { ... } }
 *   { "command": ... } or { "url": ... }    (named by `fallbackName`)
 * Each server becomes the same options the add form produces, so it goes
 * through the agent's own add command like any other. Names are checked
 * against `nameRule` when given, so a bad one is caught before adding.
 */
export function parseMcpJson(text: string, fallbackName = '', nameRule?: McpNameRule): McpJsonParseResult {
  if (!text.trim()) return { ok: false, error: 'Paste a JSON server config' };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!isObject(data)) return { ok: false, error: 'Expected a JSON object' };

  let entries: Array<[string, unknown]>;
  let unnamed: { needsName?: boolean } = {};
  const wrapped = isObject(data.mcpServers) ? data.mcpServers : isObject(data.servers) ? data.servers : null;
  if (wrapped) {
    entries = Object.entries(wrapped);
  } else if (looksLikeServer(data)) {
    const name = fallbackName.trim();
    unnamed = { needsName: true };
    if (!name) return { ok: false, error: 'This config has no server name. Enter one below.', ...unnamed };
    entries = [[name, data]];
  } else {
    entries = Object.entries(data);
  }
  if (entries.length === 0) return { ok: false, error: 'No servers found in the JSON' };

  const nameRe = nameRule ? new RegExp(nameRule.pattern) : null;
  const servers: ParsedMcpServer[] = [];
  const leftOut = new Map<string, string[]>();
  const turnedOff: string[] = [];
  const asksFor = new Map<string, string[]>();
  for (const [name, config] of entries) {
    if (nameRe && !nameRe.test(name)) return { ok: false, error: `"${name}": ${nameRule!.rule.charAt(0).toLowerCase()}${nameRule!.rule.slice(1)}`, ...unnamed };
    const parsed = toServer(name, config);
    if ('error' in parsed) return { ok: false, error: parsed.error, ...unnamed };
    servers.push(parsed);
    const { disabled, enabled, ...rest } = config as Record<string, unknown>;
    if (disabled === true || enabled === false) turnedOff.push(name);
    const unread = Object.keys(rest).filter((key) => !READ_FIELDS[parsed.transport === 'stdio' ? 'stdio' : 'remote'].has(key));
    if (unread.length > 0) leftOut.set(name, unread);
    const asks = [parsed.commandOrUrl, ...parsed.args ?? [], ...Object.values(parsed.env ?? {}), ...parsed.headers ?? []]
      .flatMap((value) => value.match(/\$\{input:[^}]*\}/g) ?? []);
    if (asks.length > 0) asksFor.set(name, [...new Set(asks)]);
  }
  const inputsLost = wrapped !== null && Array.isArray(data.inputs) && data.inputs.length > 0;
  return { ok: true, servers, ...(leftOut.size > 0 ? { leftOut } : {}), ...(turnedOff.length > 0 ? { turnedOff } : {}), ...(inputsLost ? { inputsLost } : {}), ...(asksFor.size > 0 ? { asksFor } : {}), ...unnamed };
}

/** The fields toServer takes from a config. */
const READ_FIELDS = {
  stdio: new Set(['type', 'transport', 'command', 'args', 'env']),
  remote: new Set(['type', 'transport', 'url', 'headers']),
};

function toServer(name: string, config: unknown): ParsedMcpServer | { error: string } {
  if (!isObject(config)) return { error: `"${name}": expected an object with "command" or "url"` };

  const given = config.type ?? config.transport;
  const type = typeof given === 'string' ? given.toLowerCase() : undefined;
  const transport = type === undefined
    ? (typeof config.command === 'string' ? 'stdio' : typeof config.url === 'string' ? 'http' : undefined)
    : type === 'stdio' ? 'stdio'
    : type === 'sse' ? 'sse'
    : type === 'http' || type === 'streamable-http' || type === 'streamablehttp' ? 'http'
    : undefined;
  if (!transport) {
    return { error: type ? `"${name}": transport "${String(given)}" is not supported (use stdio, http or sse)` : `"${name}": needs a "command" or a "url"` };
  }

  if (transport === 'stdio') {
    if (typeof config.command !== 'string' || !config.command.trim()) return { error: `"${name}": "command" must be a string` };
    const args = config.args ?? [];
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return { error: `"${name}": "args" must be a list of strings` };
    const env = stringRecord(config.env);
    if (env === null) return { error: `"${name}": "env" must map names to string values` };
    return {
      name,
      transport,
      commandOrUrl: config.command.trim(),
      ...(args.length > 0 ? { args } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
  }

  if (typeof config.url !== 'string' || !config.url.trim()) return { error: `"${name}": "url" must be a string` };
  const headers = stringRecord(config.headers);
  if (headers === null) return { error: `"${name}": "headers" must map names to string values` };
  const headerLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
  return {
    name,
    transport,
    commandOrUrl: config.url.trim(),
    ...(headerLines.length > 0 ? { headers: headerLines } : {}),
  };
}

function looksLikeServer(o: Record<string, unknown>): boolean {
  return typeof o.command === 'string' || typeof o.url === 'string';
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A string-to-string map, `{}` when absent, null when malformed. */
function stringRecord(v: unknown): Record<string, string> | null {
  if (v === undefined) return {};
  if (!isObject(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== 'string') return null;
    out[k] = val;
  }
  return out;
}
