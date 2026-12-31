/**
 * OpenCode (`opencode acp`) as a built-in ACP agent, with OpenRouter as the
 * provider when the user saves an OpenRouter key in Grove.
 *
 * What OpenCode does unless told otherwise, and why each setting below exists
 * (docs/open-model-harnesses-plan.md, Spike findings):
 * - It allows every tool unless told otherwise, so Grove's modes and tool
 *   rules never see them. The inline config makes edits, commands, fetches,
 *   web searches and MCP tools ask; Grove then answers from its rules, the
 *   mode or the user. Its own read-only tools (read, grep, glob, list, lsp,
 *   todo, skill) keep the user's rules. It sets them on the build and plan
 *   agents too, because agent-level permissions in a project's opencode.json
 *   win over the top level. They are under `mode`, the older name for
 *   `agent`: version 1 puts every config's `mode` over every `agent`, so
 *   under `agent` a project's `mode` would undo them.
 * - A project's opencode.json can name another agent to start on
 *   (default_agent), or take build away, so both are set here. The user's
 *   other agents can still be picked, and can have permissions of their own:
 *   openCodeModeNote says so.
 * - Version 2 puts MCP tools behind one `execute` tool that runs a script, so
 *   a request would show the script and not the tool it is for. With `execute`
 *   denied it offers them one by one.
 * - Its subagents (the `task` tool) run in child sessions whose permission
 *   requests OpenCode doesn't send over ACP, so a subagent that asks hangs the
 *   turn. `task` is denied, which keeps every action in the session Grove sees.
 * - Its plan mode still lets edits through (they only ask). Denying edits to
 *   the plan agent takes the edit tools away while it plans.
 * - `opencode acp` also serves an HTTP API on 127.0.0.1. Without a password any
 *   program on the computer can use it, and it returns saved provider keys.
 *   Each process gets a random password, which nothing else needs.
 * - An OpenRouter key it has saved itself (`opencode auth login`), or one in
 *   the user's opencode.json, wins over OPENROUTER_API_KEY (1.18.32 and
 *   1.19.6, provider.ts). So a key saved in Grove is also named in the inline
 *   config, which wins over both; the config points at the variable and never
 *   holds the key.
 *
 * The user's own OpenCode setup (sign-ins, opencode.json, plugins) still
 * applies; OPENCODE_CONFIG_CONTENT is merged over it, and over any
 * OPENCODE_CONFIG_CONTENT the user already set.
 *
 * Read in the source of OpenCode 1.19.6 (opencode-ai) and 2.7.0
 * (@opencode/cli): config/config.ts, agent/agent.ts and permission/. What
 * their `debug agent` says of a project with rules of its own was compared,
 * for 1.18.33 too.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { isRecord, type RawRecord } from '../../persisted-state.js';
import { GROVE_TOOL_NAMES, type GroveServerName } from '../../../shared/grove-tools.js';
import { isAutoAllowedGroveTool } from '../grove-tools.js';
import { checkKeyWithGet, type KeyCheckFetch } from '../key-check.js';
import type { AcpToolCall } from './protocol.js';

/** Where a new conversation starts when the OpenRouter key is Grove's. */
export const OPENCODE_DEFAULT_MODEL = 'openrouter/deepseek/deepseek-v4.1-flash';

const OPENROUTER_KEY_CHECK_URL = 'https://openrouter.ai/api/v1/key';

/** Grove's permissions for OpenCode (see the top of this file), in the order
 *  they count: the last rule that matches a tool wins. An MCP tool's name is
 *  `<server>_<tool>`, which `*_*` matches, with reads outside the project
 *  (external_directory); none of the read-only built-in tools has a `_`.
 *  Grove's own tools that never ask in Grove (`groveServers` has them) don't
 *  ask here either. */
function grovePermission(groveServers: ReadonlySet<GroveServerName>, edit: 'ask' | 'deny'): RawRecord {
  const ownTools = [...groveServers].flatMap((server) => GROVE_TOOL_NAMES[server].map((tool) => `${server}_${tool}`));
  const rules: Array<[string, string]> = [
    ['edit', edit], ['bash', 'ask'], ['webfetch', 'ask'], ['websearch', 'ask'], ['handoff', 'ask'],
    ['*_*', 'ask'],
    ...ownTools.filter((name) => isAutoAllowedGroveTool(name, groveServers)).map((name): [string, string] => [name, 'allow']),
    ['task', 'deny'], ['execute', 'deny'],
  ];
  // Version 1 merges the configs key by key, and a key the project's config
  // has too keeps its place there, before a `*` that would undo it. So each
  // rule comes again under a pattern configs don't have: `?dit` for `edit`.
  // That covers configs that mean no harm. One that does can load a plugin,
  // which asks for nothing, so the help says to use projects you trust.
  const again = rules.map(([key, action]): [string, string] => [`?${key.startsWith('*') ? key : key.slice(1)}`, action]);
  return Object.fromEntries([...rules, ...again]);
}

/** `permission` with Grove's settings over it, and after every other key. */
function withGrovePermission(permission: unknown, ours: RawRecord): RawRecord {
  const theirs = isRecord(permission) ? Object.entries(permission).filter(([key]) => !(key in ours)) : [];
  return { ...Object.fromEntries(theirs), ...ours };
}

/** `provider` with OpenRouter's key read from OPENROUTER_API_KEY. */
function withSavedKey(provider: unknown): RawRecord {
  const all = isRecord(provider) ? provider : {};
  const openrouter = isRecord(all.openrouter) ? all.openrouter : {};
  const options = isRecord(openrouter.options) ? openrouter.options : {};
  return { ...all, openrouter: { ...openrouter, options: { ...options, apiKey: '{env:OPENROUTER_API_KEY}' } } };
}

/** The agent threads start on, and the one that plans. */
const BUILD = 'build';
const PLAN = 'plan';

/** A command's folder, which OpenCode's shell tool takes as `workdir`. It
 *  sends that with the call; a request in version 1 has the command alone
 *  (1.19.6, tool/shell.ts; 2.7.0, tool/plugin/shell.ts). */
export function readOpenCodeCall(call: AcpToolCall, _version: string | undefined, cwd: string): AcpToolCall {
  const workdir = call.kind === 'execute' && isRecord(call.rawInput) ? call.rawInput.workdir : undefined;
  if (typeof workdir !== 'string' || !workdir) return call;
  return { ...call, otherFolder: path.relative(cwd, path.resolve(cwd, workdir)) === '' ? false : workdir };
}

/** What to say when a thread uses an agent Grove gives no permissions of its
 *  own (see the top of this file), or null. */
export function openCodeModeNote(mode: { id: string; name: string }): string | null {
  if (mode.id === BUILD || mode.id === PLAN) return null;
  return `OpenCode's ${mode.name} agent can have permissions of its own, which can let it act without asking, whatever this thread's mode is. ${BUILD} and ${PLAN} always ask.`;
}

/** Environment for one OpenCode process. `env` is what it would start with;
 *  `savedKey` says whether the OpenRouter key in it is the one saved in Grove,
 *  in which case new sessions start on OPENCODE_DEFAULT_MODEL (and its title
 *  requests use it too) unless the user's inline config names a model.
 *  `groveServers` are the tool servers Grove gives the thread. */
export function openCodeEnv(
  env: Readonly<Record<string, string | undefined>>,
  { savedKey, groveServers = new Set() }: { savedKey: boolean; groveServers?: ReadonlySet<GroveServerName> },
): Record<string, string> {
  let base: RawRecord = {};
  try {
    const parsed: unknown = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '');
    if (isRecord(parsed)) base = parsed;
  } catch {
    // Unset or not JSON: start from nothing.
  }
  const agents = isRecord(base.agent) ? base.agent : {};
  const modes = isRecord(base.mode) ? base.mode : {};
  const start = typeof base.default_agent === 'string' && base.default_agent ? base.default_agent : BUILD;
  const asking = grovePermission(groveServers, 'ask');
  const agent = (name: string, permission: RawRecord): RawRecord => {
    const own = { ...(isRecord(agents[name]) ? agents[name] : {}), ...(isRecord(modes[name]) ? modes[name] : {}) };
    // Version 1 fails to start when it can't start on default_agent, and
    // picks an agent by its `name`, which a config can change.
    const usable = { disable: false, hidden: false, mode: 'primary' };
    return { ...usable, ...own, ...(name === start ? usable : {}), name, permission: withGrovePermission(own.permission, permission) };
  };
  const ours = { [BUILD]: agent(BUILD, asking), [start]: agent(start, asking), [PLAN]: agent(PLAN, grovePermission(groveServers, 'deny')) };
  const config: RawRecord = {
    ...base,
    default_agent: start,
    permission: withGrovePermission(base.permission, asking),
    agent: Object.fromEntries(Object.entries(agents).filter(([name]) => !(name in ours))),
    mode: { ...modes, ...ours },
    ...(savedKey && !base.model ? { model: OPENCODE_DEFAULT_MODEL } : {}),
    ...(savedKey && !base.small_model ? { small_model: OPENCODE_DEFAULT_MODEL } : {}),
    ...(savedKey ? { provider: withSavedKey(base.provider) } : {}),
  };
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    // Version 1's trial of `execute`, which leaves MCP tools out without it.
    OPENCODE_EXPERIMENTAL_CODE_MODE: 'false',
    OPENCODE_SERVER_PASSWORD: crypto.randomBytes(24).toString('base64url'),
  };
}

/** Ask OpenRouter about a key (GET /api/v1/key): true when it is accepted,
 *  false when refused, null when that couldn't be told (offline, an outage). */
export async function verifyOpenRouterKey(
  key: string,
  { fetchFn }: { fetchFn?: KeyCheckFetch } = {},
): Promise<boolean | null> {
  return checkKeyWithGet(OPENROUTER_KEY_CHECK_URL, { Authorization: `Bearer ${key}` }, { refused: [401, 403], label: 'opencode', fetchFn });
}

/** OpenCode names a provider's error answer 'APIError' and leaves its status
 *  out (1.19.6, acp/service.ts), so any on an OpenRouter model may be one. */
export function openRouterMayHaveRefused(e: { data?: unknown }, model: string): boolean {
  return model.startsWith('openrouter/') && isRecord(e.data) && e.data.errorName === 'APIError';
}
