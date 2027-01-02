/**
 * An agent that speaks the Agent Client Protocol (ACP, version 1) over stdio:
 * Gemini CLI (`gemini --acp`), GitHub Copilot CLI (`copilot --acp`), or any
 * agent the user adds in settings. One adapter instance per agent definition.
 * https://agentclientprotocol.com
 *
 * Grove is the ACP client. Per conversation query it starts the agent,
 * initializes, creates (or resumes) a session in the worktree and turns the
 * agent's `session/update` notifications into Grove events. The agent asks
 * before running tools with `session/request_permission`; Grove answers from
 * its rules, the conversation's mode, or the user. Grove advertises no file
 * system or terminal capability, so the agent works on the worktree itself.
 *
 * Grove's permission modes are applied here, on the client side, because
 * they work on the permission requests: Ask puts every request to the user,
 * Edit approves file edits inside the worktree, Read-safe also approves
 * read-only calls (session-permissions.ts). The agent's own modes (Gemini's
 * Auto Edit, YOLO, Plan, ...) are a separate control.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app } from 'electron';
import type {
  AdapterConfig, AdapterEvent, AdapterPrerequisiteStatus, AgentAdapter, AgentCapabilities, AgentQueryHandle,
  ApiKeyDescriptor, CliSignInDescriptor, GenerateTextOptions, ModelInfo, PermissionResponse, PreparedText, PrepareTextOptions,
  ProjectRuns, SignInCheck, TextCallUsage, UserMessage,
} from '../types.js';
import { PromptUnsentError } from '../types.js';
import type { AgentStage, ControlDescriptor, ControlOption, McpServerInfo, McpSupport, PermissionMode, ImageMediaType, SkillDefinition, TokenCounts } from '../../../shared/types.js';
import { CONTROL_IDS, isImageMediaType } from '../../../shared/types.js';
import { commandFor, type ShellCommand } from '../../../shared/shell-command.js';
import { cleanEnv, withEnv } from '../../agent-utils.js';
import { decideToolCall, filesToEdit, groveServersOf, type PolicyCall } from '../../tool-policy.js';
import { RunningCost } from '../running-cost.js';
import { runProcess, spawnProcess } from '../../process-host.js';
import { runInAgentHost } from '../../process-host-run.js';
import type { HostedProcess } from '../../process-host-spawn.js';
import { getApiKey, noteKeyCheck, openSecret } from '../../credentials.js';
import { findInstalled } from '../../windows-path.js';
import { logger } from '../../logger.js';
import { textCallUsageLine } from '../../token-usage-log.js';
import { isReadOnlyToolCall } from '../../read-only-tools.js';
import { loadAgentSignIn, loadModelCatalog, saveAgentSignIn, saveModelCatalog } from '../../app-state.js';
import { catalogs, installFor } from '../../catalogs.js';
import { AUDIO_INLINE_BUDGET_BYTES, inlineAudioType } from '../file-attachments.js';
import { groveToolOf, type GroveServerName } from '../../../shared/grove-tools.js';
import { followUpsServer, isAutoAllowedGroveTool, memoryServer, previewServer, projectsServer, threadServer, type GroveServer } from '../grove-tools.js';
import { isSlashCommand } from '../../../shared/slash-command.js';
import { startGroveMcpHttp, type GroveCall, type GroveMcpHttp } from '../grove-mcp-http.js';
import { stdioBridgeLaunch } from '../mcp-bridge/launch.js';
import { listSkills as listSkillsIn, writeSkill, SHARED_SKILL_DIRS, type SkillDirs } from '../../skills.js';
import { GroveApprovals, type TitleShowsArguments } from './grove-approvals.js';
import { JsonRpcConnection, JsonRpcError, RPC_ERRORS, errorText } from './rpc.js';
import {
  ACP_PROTOCOL_VERSION,
  type AcpConfigOption, type AcpInitializeResponse, type AcpMcpServer, type AcpModeState, type AcpModelState,
  type AcpPermissionOutcome, type AcpPermissionRequest, type AcpPlanEntry, type AcpSessionSetup, type AcpSessionUpdate,
  type AcpPromptResponse, type AcpStopReason, type AcpToolCall,
} from './protocol.js';
import {
  AGENT_MODE_CONTROL, agentControls, categoryForKind, commandOf, configIdForControl, contentImages, contentText, firstText, folderOf,
  mergeToolCall, modelList, pickPermissionOption, planSummary, planText, specifierFor, toolNameFor, toolViewFor,
  type AcpModelList,
} from './mapping.js';

/** An ACP agent Grove can start. */
export interface AcpAgentDefinition {
  /** Adapter id, stable across launches (conversations record it). */
  id: string;
  displayName: string;
  /** Program to run, found on PATH. */
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Variables the user set for their own agent, encrypted (sealSecret).
   *  They win over every other source of one. */
  sealedEnv?: Record<string, string>;
  /** An API key the user can save in Grove; the agent gets it in
   *  `apiKey.envVar`, over any value inherited from Grove's environment. */
  apiKey?: ApiKeyDescriptor;
  /** The sign-in method the agent itself is set to, for one that keeps to it
   *  over a key in its environment. Null when there is none or it can't be
   *  told. */
  signInMethod?(env: Readonly<Record<string, string | undefined>>): string | null;
  /** Checks a key before it is saved (AgentAdapter.verifyApiKey). */
  verifyApiKey?(key: string): Promise<boolean | null>;
  /** Whether a turn on `model` that failed with `e` may have failed because
   *  its provider refused the key, for an agent that reports that like any
   *  other failure. The key is then checked with verifyApiKey. */
  keyMayBeRefused?(e: JsonRpcError, model: string): boolean;
  /** Whether a turn failed with `e` for a reason that passes (a busy or
   *  unreachable service), for an agent whose errors say so by more than
   *  their text (PASSING_ERROR). The same prompt may do next time. */
  passingError?(e: JsonRpcError): boolean;
  /** Variables computed for each process from the environment it is about to
   *  start with (a fresh secret, config merged over the user's). `savedKey`
   *  says whether `apiKey` came from Grove's saved key; `groveServers` are
   *  the tool servers Grove gives the thread, none in the background. */
  spawnEnv?(env: Readonly<Record<string, string>>, info: { savedKey: boolean; groveServers?: ReadonlySet<GroveServerName> }): Record<string, string>;
  /** Arguments worked out for each process, after `args`. */
  spawnArgs?(env: Readonly<Record<string, string>>): string[];
  /** For an agent that uses a project's files, and any MCP server, only in
   *  a folder the user trusts: what to ask the user about first
   *  (AgentAdapter.projectRuns), and the variables that tell it their answer.
   *  `mcpOff` is why it will start no MCP server. */
  projectTrust?: {
    runs(cwd: string): Promise<ProjectRuns | null>;
    start(env: Readonly<Record<string, string>>, cwd: string, skipSettings: boolean): { env: Record<string, string>; mcpOff?: string };
  };
  /** What the thread says when it goes to a mode of the agent's that may
   *  act without asking though Grove set the agent to ask, or null. */
  modeNote?(mode: { id: string; name: string }): string | null;
  /** A call as the protocol has fields for it, from an agent that says what
   *  it is in a way of its own. `version` is what the agent calls itself,
   *  `cwd` the thread's folder. */
  readCall?(call: AcpToolCall, version: string | undefined, cwd: string): AcpToolCall;
  /** Its request for a command leaves out the folder, which only the tool
   *  call names. That can come after the request. */
  requestOmitsFolder?: true;
  /** The file a permission request is about when the agent itself asks to
   *  read one the prompt links, before the model gets the prompt; null for a
   *  request about anything else. */
  promptFile?(call: AcpToolCall): string | null;
  /** For an agent that asks about MCP calls with a title only: whether it
   *  shows all of a call's arguments, so a yes to it can count for the call. */
  titleShowsArguments?: TitleShowsArguments;
  /** How the user signs in with the agent's own CLI, when it has one. */
  cliSignIn?: CliSignInDescriptor;
  /** The command that installs the program, shown with a copy button when
   *  it isn't found. The ACP Registry's, when it has one, comes first. */
  installCommand?: ShellCommand;
  /** The version Grove was last run with, for an agent whose next major
   *  version may work differently. The installed one is then looked up
   *  (`<command> --version`), and Settings says when it is newer. */
  testedVersion?: string;
  /** The agent's id in the ACP Registry (catalogs.ts), for its current
   *  install command and version. */
  registryId?: string;
  /** The models.dev provider its model ids belong to (e.g. 'google'), for
   *  context sizes. OpenCode's ids name their provider themselves. */
  modelProvider?: string;
  /** 'alpha' to keep it out of the agent picker until the user turns it on. */
  stage?: AgentStage;
  /** Where the agent reads Agent Skills (SKILL.md folders), so Grove can list
   *  them to run or schedule. Without it, the shared `.agents/skills`. The
   *  agent runs its skills itself; Grove only reads the list. */
  skillDirs?: SkillDirs;
  /** It takes what follows `file://` in a link as the path itself, so a link
   *  has to carry the path as Windows writes it, not as a URL does. */
  plainFileLinks?: true;
  /** What leads the text it sends, in place of the protocol's
   *  current_mode_update, when its mode changes: the mode's id follows. */
  modeTextPrefix?: string;
  /** Its `inputTokens` leave out the cached tokens it read and wrote, which
   *  the protocol's usage reports beside them. */
  cacheOutsideInput?: true;
  /** A prompt it has begun to answer stays in its conversation when the turn
   *  fails or is stopped. Without it, such a prompt counts as forgotten
   *  (promptDropped). */
  keepsUnfinishedPrompts?: true;
}

/** How long the agent gets to answer `initialize` and set up a session. */
const STARTUP_TIMEOUT_MS = 60_000;
/** How long the agent gets to take the thread's saved model and controls,
 *  all of them together, before it goes on without the rest. */
export const CHOICES_TIMEOUT_MS = 20_000;
/** What each of them gets at least, also after a slow one took all of that. */
export const CHOICE_WAIT_MS = 5_000;
/** How long the agent gets to say its version. */
const VERSION_TIMEOUT_MS = 5_000;
/** How long before one that didn't say is asked again: Settings and the
 *  window's focus can check often, and it may hang each time. */
export const VERSION_RETRY_MS = 60_000;
/** How long the agent gets to connect to Grove's servers before the MCP list
 *  says it hasn't. */
const MCP_CONNECT_MS = 20_000;
/** How long a turn gets to end after a cancel. */
const INTERRUPT_TIMEOUT_MS = 10_000;
/** How long an agent that has exited gets to finish its output, which
 *  something it started can hold open for good. */
export const EXIT_OUTPUT_MS = 1_000;
/** A turn the agent went on with outside a prompt (AcpQuery.late) ends after
 *  this long with nothing more from it. */
export const LATE_QUIET_MS = 3_000;
/** The same while a tool call in it is still open. */
export const LATE_TOOL_QUIET_MS = 120_000;
/** How long to wait for the agent's slash commands, which agents send just
 *  after the session starts, before telling Grove the session is ready. */
const COMMANDS_WAIT_MS = 300;
/** How long a request waits for the call that names its folder
 *  (requestOmitsFolder), before it counts as not said. */
const FOLDER_WAIT_MS = 500;
/** How long a background request (generateText) may take to answer. */
const GENERATE_TIMEOUT_MS = 180_000;
/** How much of the agent's stderr is kept for error messages. */
const STDERR_TAIL_CHARS = 4_000;
/** The tool call fields a Grove tool event is built from (describe()). */
const SHOWN_FIELDS = ['name', 'kind', 'title', 'rawInput', 'locations', 'content'] as const;
/** Kinds of call Grove's modes and rules guard: an agent that runs these
 *  without asking is out of their reach (warnIfUnasked). */
const GUARDED_KINDS: ReadonlySet<string> = new Set(['edit', 'delete', 'move', 'execute', 'fetch']);

const MODE_OPTIONS: ControlOption[] = [
  { value: 'default', label: 'Ask', tone: 'info', description: 'Check with you whenever the agent asks to run something' },
  { value: 'acceptEdits', label: 'Edit', tone: 'accent', description: 'Approve file edits inside the worktree; everything else still asks' },
  { value: 'readSafe', label: 'Read-safe', tone: 'success', group: 'Grove Bench', description: 'Approve edits and read-only commands inside the worktree; everything else asks' },
];

/** What a conversation taught us about the agent, kept for the next launch. */
interface LearnedAgent {
  models: AcpModelList['models'];
  controls: ControlDescriptor[];
  /** It can't reopen a session. Left out when it can, or hasn't said. */
  reopens?: false;
}

/** A push-based async iterable: the adapter pushes events as they arrive. */
class EventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiting: ((r: IteratorResult<T>) => void) | null = null;
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: undefined as never, done: true });
    }
  }

  get isEnded(): boolean {
    return this.ended;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) return Promise.resolve({ value: this.items.shift()!, done: false });
        if (this.ended) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((resolve) => { this.waiting = resolve; });
      },
      return: () => {
        this.end();
        return Promise.resolve({ value: undefined as never, done: true });
      },
    };
  }
}

/** `usage` with everything the agent read in its input tokens, as
 *  TokenCounts has it. */
function withCachedInput(def: AcpAgentDefinition, usage: AcpPromptResponse['usage']): AcpPromptResponse['usage'] {
  if (!def.cacheOutsideInput || typeof usage?.inputTokens !== 'number') return usage;
  return { ...usage, inputTokens: usage.inputTokens + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0) };
}

/** What a background request used, from session/prompt's usage (null when
 *  the agent reported none). The usage read here (AcpPromptResponse) has
 *  no cache split or cost. */
export function acpTextCallUsage(usage: AcpPromptResponse['usage'], model: string | null, sentAt: number | null): TextCallUsage | null {
  const input = usage?.inputTokens;
  const output = usage?.outputTokens;
  if (typeof input !== 'number' && typeof output !== 'number') return null;
  return {
    models: model ? [model] : [],
    input: typeof input === 'number' ? input : 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: typeof output === 'number' ? output : 0,
    noCacheSplit: true,
    ...(sentAt !== null ? { durationMs: Date.now() - sentAt } : {}),
  };
}

class TimedOut extends Error {}

/** Why a background request's reply isn't a whole answer, or undefined when
 *  it is one. */
function unfinished(stopReason: AcpStopReason | undefined): string | undefined {
  switch (stopReason) {
    case 'refusal': return 'refused to answer';
    case 'max_tokens': return 'hit its output token limit before its answer was done';
    case 'max_turn_requests': return 'hit its limit of model requests before its answer was done';
    case 'cancelled': return 'stopped before its answer was done';
    default: return undefined;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimedOut(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Start the agent program with Grove's usual options, in the agent host
 *  (spawnProcess) so a slow start (a cold npm shim, an antivirus scan) never
 *  holds up the window, as for Claude Code. The command is found as a shell
 *  would, npm's .cmd shims included. Shared by conversations, generateText
 *  and the sign-in check so a start-up fix lands in all of them. */
/** The folders each thread (by its cwd) was last warned its agent can't be
 *  given (warnUnusedRoots), so a restart or wake doesn't say it again. */
const unusedRootsWarned = new Map<string, string>();
/** What sayOnce has said, by thread. */
const saidOnce = new Set<string>();

/** The user's own variables for an agent, decrypted. One that can't be read
 *  stops the start: without its key the agent would only fail less clearly. */
function openEnv(def: AcpAgentDefinition): Record<string, string> {
  return Object.fromEntries(Object.entries(def.sealedEnv ?? {}).map(([name, sealed]) => {
    const value = openSecret(sealed);
    if (value === null) {
      throw new Error(`${def.displayName} can't start: the value saved for ${name} can't be read on this Windows account. Remove the agent in Settings > Agents, add it again and restart Grove Bench.`);
    }
    return [name, value];
  }));
}

/** Where the agent's program is on the PATH it will be started with (the
 *  user's own, when they gave the agent one), or null. In the process host,
 *  like git, so the lookup never holds up the window. It only reads, so it
 *  runs again if the host dies under it. */
async function findProgram(def: AcpAgentDefinition): Promise<string | null> {
  const env = lookupEnv(def);
  // By its full path: the user's PATH may not have Windows' own folders.
  const lookup = process.platform !== 'win32' ? 'which'
    : process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'where.exe') : 'where.exe';
  try {
    const { stdout, exitCode } = await runProcess(lookup, [def.command], { env, extendEnv: false, reject: false, timeout: 10_000, idempotent: true });
    return (exitCode === 0 && String(stdout).trim().split(/\r?\n/)[0]) || null;
  } catch {
    return null;
  }
}

/** Grove's environment, with the PATH the user gave the agent, if any. */
function lookupEnv(def: AcpAgentDefinition): Record<string, string> {
  const own = Object.entries(def.sealedEnv ?? {}).flatMap(([name, sealed]) => {
    const value = /^path(ext)?$/i.test(name) ? openSecret(sealed) : null;
    return value === null ? [] : [[name, value]];
  });
  return withEnv(cleanEnv(process.env) as Record<string, string>, Object.fromEntries(own) as Record<string, string>);
}

function spawnAgent(def: AcpAgentDefinition, cwd: string, { extraEnv, groveServers, trust }: { extraEnv?: Record<string, string> | null; groveServers?: ReadonlySet<GroveServerName>; trust?: (env: Record<string, string>) => Record<string, string> } = {}): HostedProcess {
  const savedKey = def.apiKey ? getApiKey(def.id) : null;
  const env = withEnv({
    ...cleanEnv(process.env),
    ...(def.env ?? {}),
    ...(extraEnv ?? {}),
    ...(savedKey && def.apiKey ? { [def.apiKey.envVar]: savedKey } : {}),
  } as Record<string, string>, openEnv(def));
  Object.assign(env, def.spawnEnv?.(env, { savedKey: savedKey !== null, groveServers }), trust?.(env));
  return spawnProcess(def.command, [...def.args, ...def.spawnArgs?.(env) ?? []], { cwd, env, findCommand: true });
}

/** Call `onEnd` once the agent program has gone, with its exit code and, when
 *  it never started or was stopped by a signal, why. It waits for the last of
 *  the output ('close'), but not for long: a program the agent left running
 *  keeps that open, and the turn would never end. */
export function onAgentEnd(proc: HostedProcess, onEnd: (exitCode: number | undefined, failure?: string) => void): void {
  let failure: string | undefined;
  proc.on('error', (e: Error) => { failure ??= e.message; });
  let ended = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const end = (code: number | null, signal: NodeJS.Signals | null) => {
    if (ended) return;
    ended = true;
    clearTimeout(waiting);
    onEnd(code ?? undefined, failure ?? (code === null && signal ? `was stopped (${signal})` : undefined));
  };
  proc.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    waiting = setTimeout(() => end(code, signal), EXIT_OUTPUT_MS);
  });
  proc.once('close', end);
}

/** End an agent program with everything it started. On Windows it runs under
 *  npm's .cmd shim: kill() would stop only cmd.exe, and leave the agent
 *  running in the folder. A tree kill that fails still stops cmd.exe
 *  (createSpawnRunner), so it is only logged. */
async function endAgent(proc: HostedProcess, agentId: string): Promise<void> {
  try {
    await proc.killTree();
  } catch (e) {
    logger.warn(`[${agentId}] could not end everything the agent started:`, e);
  }
}

/** Keep the last STDERR_TAIL_CHARS of the agent's stderr for error messages. */
function collectStderr(proc: HostedProcess, onTail: (tail: string) => void): void {
  let tail = '';
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_TAIL_CHARS);
    onTail(tail);
  });
}

/** `initialize`, with no fs or terminal capability: the agent reads, writes
 *  and runs commands in the worktree itself, so its own tools and
 *  permission requests apply. `clientInfo.version` is required by the
 *  protocol's Implementation type; OpenCode rejects the request without it. */
async function initializeAgent(rpc: JsonRpcConnection, displayName: string): Promise<AcpInitializeResponse> {
  const init = await withTimeout(rpc.request<AcpInitializeResponse>('initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: 'grove-bench', title: 'Grove Bench', version: app.getVersion() },
  }), STARTUP_TIMEOUT_MS, `${displayName} start-up`);
  if (init?.protocolVersion !== ACP_PROTOCOL_VERSION) {
    throw new Error(`${displayName} speaks ACP version ${init?.protocolVersion}; Grove Bench speaks version ${ACP_PROTOCOL_VERSION}.`);
  }
  return init;
}

/** Errors about the connection to the model or a limit on use, not about
 *  what was sent. The codes are Node's. */
const PASSING_ERROR = /\b(fetch failed|unable to connect|network error|socket hang up|connection (error|reset|refused|closed|timed out)|rate limit|quota|overloaded|ECONN[A-Z]+|ENOTFOUND|EAI_AGAIN|ETIMEDOUT)\b/i;

function isAuthRequired(e: unknown): e is JsonRpcError {
  return e instanceof JsonRpcError && e.code === RPC_ERRORS.authRequired;
}

/** The provider refused the saved key when Grove asked. The message says all
 *  there is to say. */
class SavedKeyRefused extends JsonRpcError {
  constructor(def: AcpAgentDefinition) {
    super(RPC_ERRORS.authRequired, `The saved ${def.apiKey!.label} was refused, so ${def.displayName} keeps its own sign-in. Save another key in Settings > Agents, or remove this one to use that sign-in, then try again.`);
  }
}

/**
 * Run a session request (new, resume, load), signed in with the key saved in
 * Grove. The key reaches the agent in its environment variable, which is
 * enough unless the agent was set to sign in some other way. Then it is
 * asked to sign in with the key, if it offers that method (Gemini CLI's
 * 'gemini-api-key'): first when it says it is set to another one, which it
 * would use without a word, else once it turns the request down.
 *
 * Switching can take away the sign-in it has, so the key is checked first
 * when that can be done. One that couldn't be checked isn't used:
 * `onOwnSignIn` hears that the request goes ahead on the agent's own.
 */
async function withKeySignIn<T>(rpc: JsonRpcConnection, def: AcpAgentDefinition, init: AcpInitializeResponse | null, request: () => Promise<T>, onOwnSignIn?: () => void): Promise<T> {
  const methodId = def.apiKey?.authMethodId;
  const key = methodId && init?.authMethods?.some((m) => m?.id === methodId) ? getApiKey(def.id) : null;
  if (!key) return request();
  const signIn = () => rpc.request('authenticate', { methodId, _meta: { 'api-key': key } });
  const setTo = def.signInMethod?.(process.env);
  if (setTo && setTo !== methodId) {
    if (def.verifyApiKey) {
      const accepted = await def.verifyApiKey(key);
      noteKeyCheck(def.id, accepted);
      if (accepted === false) throw new SavedKeyRefused(def);
      if (accepted === null) {
        onOwnSignIn?.();
        return request();
      }
    }
    await signIn();
    return request();
  }
  try {
    return await request();
  } catch (e) {
    if (!isAuthRequired(e)) throw e;
    await signIn();
    return request();
  }
}

/** Throw away a session a check opened, when the agent lets us. */
async function closeSession(rpc: JsonRpcConnection, init: AcpInitializeResponse | null, sessionId: string): Promise<void> {
  if (!init?.agentCapabilities?.sessionCapabilities?.close) return;
  await rpc.request('session/close', { sessionId }).catch(() => {});
}

/** Ask the agent to switch a session's model the way it lists them. Returns
 *  the full config options when it answers with them. */
async function requestModel(rpc: JsonRpcConnection, sessionId: string, models: AcpModelList, model: string): Promise<AcpConfigOption[] | undefined> {
  if (models.via === 'set_model') {
    await rpc.request('session/set_model', { sessionId, modelId: model });
    return undefined;
  }
  const res = await rpc.request<{ configOptions?: AcpConfigOption[] }>('session/set_config_option', {
    sessionId, configId: models.via.configId, value: model,
  });
  return res?.configOptions;
}

export class AcpAdapter implements AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly authErrorMessage: string;
  readonly cliSignIn?: CliSignInDescriptor;
  readonly apiKey?: ApiKeyDescriptor;
  readonly verifyApiKey?: (key: string) => Promise<boolean | null>;
  readonly stage?: AgentStage;
  readonly capabilities: AgentCapabilities = {
    permissions: true,
    permissionModes: true,
    // Resuming needs session/resume or session/load from the agent; start()
    // falls back to a new session (and says so) when it has neither.
    resume: true,
    rewind: false,
    modelSwitching: true,
    thinking: false,
    plugins: false,
    skills: false,
    usage: false,
    // ACP has no compaction request; an agent that lists a compact command
    // gets it from its own command list.
    compact: false,
    // The protocol's answer is only which option was picked.
    denyMessages: false,
    // Sent only when the agent says it takes images (promptCapabilities).
    imageAttachments: true,
    structuredOutput: false,
    sandbox: false,
    instructionsByMessage: true,
  };

  /** Grove's own servers only: the agent has no list of its others. */
  readonly mcp: McpSupport = {
    controls: { list: true, reconnect: false, toggle: false, signIn: false, contextCost: false },
    disconnectHint: '',
  };
  readonly projectRuns?: (cwd: string) => Promise<ProjectRuns | null>;

  private learned: LearnedAgent | null | undefined;
  private modelListeners = new Set<() => void>();
  /** Titles the agent gave its sessions (session_info_update). */
  private titles = new Map<string, string>();

  constructor(private readonly def: AcpAgentDefinition) {
    this.id = def.id;
    this.displayName = def.displayName;
    this.cliSignIn = def.cliSignIn;
    this.apiKey = def.apiKey;
    this.stage = def.stage;
    if (def.verifyApiKey) this.verifyApiKey = (key) => def.verifyApiKey!(key);
    this.authErrorMessage = this.signInHelp();
    if (def.projectTrust) this.projectRuns = (cwd) => def.projectTrust!.runs(cwd);
    if (def.cliSignIn) this.checkSignIn = () => this.probeSignIn();
    // New model details from models.dev reach the pickers like a new list.
    catalogs.onChange(() => { for (const l of this.modelListeners) l(); });
  }

  get skillDirs(): SkillDirs {
    return this.def.skillDirs ?? SHARED_SKILL_DIRS;
  }

  /** The skills the agent can see in `worktreePath`, read from its folders.
   *  capabilities.skills stays off: Grove can't turn an ACP agent's skills
   *  off. */
  async listSkills(worktreePath: string) {
    return listSkillsIn(worktreePath, this.skillDirs);
  }

  /** A new skill goes in the shared folder, which the agent reads. */
  async addSkill(worktreePath: string, def: SkillDefinition, userLinks?: readonly string[]) {
    return writeSkill(worktreePath, def, { ...this.skillDirs, userLinks });
  }

  /** How to install the program: the ACP Registry's command when it has an
   *  npm or Python package for it, else the definition's own. */
  private installCommand(): ShellCommand | undefined {
    const listed = catalogs.registryAgent(this.def.registryId);
    const fromRegistry = listed ? installFor(listed) : null;
    return fromRegistry && 'command' in fromRegistry ? fromRegistry.command : this.def.installCommand;
  }

  /** What to do about a sign-in refusal, after the agent's own reason. */
  private signInHelp(reason?: string): string {
    const { cliSignIn, apiKey } = this.def;
    const lead = reason && !/^authentication required\.?$/i.test(reason.trim())
      ? `${this.displayName} needs you to sign in: ${reason.trim().replace(/[.\s]*$/, '')}.`
      : `${this.displayName} needs you to sign in.`;
    const how = cliSignIn
      ? `Run "${commandFor(cliSignIn.command, 'cmd')}" in a terminal and sign in${apiKey ? `, or save a ${apiKey.label} in Settings > Agents` : ''}, then try again.`
      : apiKey ? `Save a ${apiKey.label} in Settings > Agents, or sign in with its own command line tool, then try again.`
        : 'Sign in with its own command line tool, then try again.';
    return `${lead} ${how}`;
  }

  /** The sign-in message for a refusal from the agent. */
  authFailure(e: JsonRpcError): string {
    return e instanceof SavedKeyRefused ? e.message : this.signInHelp(e.message);
  }

  /** Remember what a session start (or a check) found out about sign-in,
   *  so the draft pane can ask before the next conversation fails. */
  recordSignIn(signedIn: boolean, message?: string): void {
    try {
      saveAgentSignIn(this.id, { signedIn, ...(message ? { message } : {}), checkedAt: Date.now() });
    } catch (e) {
      logger.warn(`[${this.id}] could not save sign-in state:`, e);
    }
  }

  /**
   * Start the agent in an empty folder and open a session, which is where
   * agents check sign-in, then throw both away. Signed in when the session
   * opens; turned down (with the agent's reason) on auth_required; null when
   * something else went wrong. Only agents that sign in through their own
   * CLI get it (Gemini CLI, Copilot CLI): for others a session can cost
   * something (OpenCode names each new session with a model request).
   */
  readonly checkSignIn?: () => Promise<SignInCheck>;

  private async probeSignIn(): Promise<SignInCheck> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-signin-'));
    const proc = spawnAgent(this.def, dir);
    let stderr = '';
    collectStderr(proc, (tail) => { stderr = tail; });
    const rpc = new JsonRpcConnection(proc.stdout, proc.stdin, {
      onRequest: async (method) => { throw new JsonRpcError(RPC_ERRORS.methodNotFound, `Not supported: ${method}`); },
      onNotification: () => {},
    });
    try {
      const init = await initializeAgent(rpc, this.displayName);
      const setup = await withTimeout(
        withKeySignIn(rpc, this.def, init, () => rpc.request<AcpSessionSetup>('session/new', { cwd: dir, mcpServers: [] })),
        STARTUP_TIMEOUT_MS, `${this.displayName} sign-in check`,
      );
      if (setup?.sessionId) await closeSession(rpc, init, setup.sessionId);
      this.recordSignIn(true);
      return { signedIn: true };
    } catch (e) {
      if (isAuthRequired(e)) {
        this.recordSignIn(false, e.message);
        return { signedIn: false, message: e.message };
      }
      const message = e instanceof Error ? e.message : String(e);
      logger.warn(`[${this.id}] sign-in check failed: ${message}${stderr.trim() ? `\n${stderr.trim().slice(-400)}` : ''}`);
      return { signedIn: null, message };
    } finally {
      rpc.close();
      await endAgent(proc, this.id);
      try {
        // Not rmSync, which deletes what a junction leads to (remove-tree-walk.ts).
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch (e) {
        // A folder still in use mustn't turn the answer into an error.
        logger.debug(`[${this.id}] could not remove ${dir}:`, e);
      }
    }
  }

  // ─── What the agent offers (learned from its sessions) ───

  private learnedAgent(): LearnedAgent | null {
    if (this.learned === undefined) {
      try {
        const raw = loadModelCatalog(this.id)?.[0] as LearnedAgent | undefined;
        this.learned = raw && Array.isArray(raw.models) && Array.isArray(raw.controls) ? raw : null;
      } catch {
        this.learned = null;
      }
    }
    return this.learned;
  }

  /** Whether the agent said, as it last started, that it can reopen a session. */
  private canReopen: boolean | undefined;

  reopensSessions(): boolean {
    return this.canReopen ?? this.learnedAgent()?.reopens !== false;
  }

  /** Record what a session reported. Listeners hear only real changes.
   *  A control's default is the value a new session starts with, and only a
   *  new session (`fresh`) shows it: later reports carry what someone chose
   *  since (a mode switched to YOLO), which must not become the start of
   *  every new conversation. */
  private learn(configOptions: AcpConfigOption[] | null | undefined, modes: AcpModeState | null | undefined, models: AcpModelState | null | undefined, fresh: boolean): void {
    const prev = this.learnedAgent();
    let controls = agentControls(configOptions, modes);
    if (!fresh && prev) {
      controls = controls.map((c) => {
        const before = prev.controls.find((p) => p.id === c.id)?.default;
        return before !== undefined && c.options.some((o) => o.value === before) ? { ...c, default: before } : c;
      });
    }
    const next: LearnedAgent = {
      models: modelList(configOptions, models)?.models ?? prev?.models ?? [],
      controls,
      ...(!this.reopensSessions() && { reopens: false as const }),
    };
    if (JSON.stringify(next) === JSON.stringify(this.learnedAgent())) return;
    this.learned = next;
    try {
      saveModelCatalog(this.id, [next]);
    } catch (e) {
      logger.warn(`[${this.id}] could not save what the agent offers:`, e);
    }
    for (const l of this.modelListeners) l();
  }

  /** What the agent last offered, with context sizes from models.dev so
   *  the context meter has a size before the first reply reports one. */
  getModels(): ModelInfo[] {
    return (this.learnedAgent()?.models ?? []).map((m) => {
      const context = catalogs.model(m.id, this.def.modelProvider)?.context;
      return { id: m.id, label: m.label, ...(context ? { contextWindow: context } : {}) };
    });
  }

  onModelsChanged(listener: () => void): () => void {
    this.modelListeners.add(listener);
    return () => this.modelListeners.delete(listener);
  }

  getControls(): ControlDescriptor[] {
    return [
      { id: CONTROL_IDS.permissionMode, label: 'Mode', options: MODE_OPTIONS, default: 'default' },
      ...(this.learnedAgent()?.controls ?? []),
    ];
  }

  async getConversationTitle(providerSessionId: string): Promise<string | null> {
    return this.titles.get(providerSessionId) ?? null;
  }

  // ─── Install check ───

  /** The last check didn't find the program, so the next one also looks in
   *  folders added to PATH since: the user may have just installed it. */
  private missing = false;

  async checkPrerequisites(): Promise<AdapterPrerequisiteStatus> {
    // A full path is checked directly: where.exe takes a name or
    // path:pattern, not a path.
    if (path.isAbsolute(this.def.command)) {
      if (fs.existsSync(this.def.command)) return { available: true, path: this.def.command, installRequired: true, ...this.knownSignIn() };
      return {
        available: false,
        installRequired: true,
        authenticated: false,
        errorMessage: `${this.displayName} not found at ${this.def.command}`,
        ...(this.installCommand() ? { installCommand: this.installCommand() } : {}),
      };
    }
    const found = await findInstalled(() => findProgram(this.def), this.missing);
    this.missing = !found;
    // Signing in happens in the agent's own CLI and is only reported when a
    // session starts (an auth_required error), so it isn't checked here: the
    // answer is what the last start (or Check sign-in) found.
    if (found) return { available: true, path: found, installRequired: true, ...this.knownSignIn(), ...await this.versions(found) };
    return {
      available: false,
      installRequired: true,
      authenticated: false,
      errorMessage: `${this.displayName} not found (looked for "${this.def.command}")`,
      ...(this.installCommand() ? { installCommand: this.installCommand() } : {}),
    };
  }

  /** The installed version, asked once for each program file found, or
   *  again after VERSION_RETRY_MS (`until`) when it didn't say. */
  private installed: { file: string; version: Promise<string | null>; until: number } | null = null;

  /** The version Grove is tested with and the one installed, for an agent
   *  where that matters (testedVersion). */
  private async versions(program: string): Promise<Pick<AdapterPrerequisiteStatus, 'testedVersion' | 'version'>> {
    const { testedVersion } = this.def;
    if (!testedVersion) return {};
    // An update writes the file again.
    const file = `${program} ${fs.statSync(program, { throwIfNoEntry: false })?.mtimeMs ?? ''}`;
    if (this.installed?.file !== file || Date.now() >= this.installed.until) {
      const asked = { file, version: this.askVersion(), until: Infinity };
      this.installed = asked;
      void asked.version.then((version) => { if (!version) asked.until = Date.now() + VERSION_RETRY_MS; });
    }
    const version = await this.installed.version;
    return { testedVersion, ...(version ? { version } : {}) };
  }

  /** What the program says its version is, or null. */
  private async askVersion(): Promise<string | null> {
    try {
      const { stdout } = await runInAgentHost(this.def.command, ['--version'], {
        env: lookupEnv(this.def), extendEnv: false, timeout: VERSION_TIMEOUT_MS, idempotent: true, findCommand: true,
      });
      return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null;
    } catch (e) {
      logger.debug(`[${this.id}] could not read its version:`, e);
      return null;
    }
  }

  /** Sign-in as last found out: turned down, let in by the last check, or
   *  (never checked) assumed fine until a session says so. */
  private knownSignIn(): Pick<AdapterPrerequisiteStatus, 'authenticated' | 'authUnchecked' | 'authMessage'> {
    // Only an agent that can be checked again (Check sign-in) is held back
    // by an old refusal; any other would have no way back but a conversation
    // that happens to get through.
    if (!this.checkSignIn) return { authenticated: true, authUnchecked: true };
    let known: ReturnType<typeof loadAgentSignIn> = null;
    try {
      known = loadAgentSignIn(this.id);
    } catch {
      // unknown
    }
    if (known && !known.signedIn) return { authenticated: false, ...(known.message ? { authMessage: known.message } : {}) };
    // A check got in: that is known, not assumed. A session that is turned
    // down later records it, as above.
    if (known?.signedIn) return { authenticated: true };
    return { authenticated: true, authUnchecked: true };
  }

  // ─── One-shot text (commit messages, branch names, memory notes) ───

  /** Ask the agent once, in a session of its own, with every tool request
   *  turned down. ACP has no system prompt, so it leads the message. */
  async generateText(systemPrompt: string, userMessage: string, options?: GenerateTextOptions): Promise<string> {
    return this.prepareText(systemPrompt, options).send(userMessage, options);
  }

  /** Start the agent and its session now (as generateText), so the message
   *  goes to a ready session when it comes. */
  prepareText(systemPrompt: string, options?: PrepareTextOptions): PreparedText {
    const cwd = options?.cwd ?? os.tmpdir();
    const proc = spawnAgent(this.def, cwd);
    let stderr = '';
    collectStderr(proc, (tail) => { stderr = tail; });
    let sessionId: string | null = null;
    let text = '';
    const rpc = new JsonRpcConnection(proc.stdout, proc.stdin, {
      onRequest: async (method, params) => {
        if (method !== 'session/request_permission') throw new JsonRpcError(RPC_ERRORS.methodNotFound, `Not supported: ${method}`);
        const option = pickPermissionOption((params as AcpPermissionRequest)?.options ?? [], 'deny');
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
      },
      onNotification: (method, params) => {
        const p = params as { sessionId?: string; update?: AcpSessionUpdate } | null;
        if (method !== 'session/update' || !sessionId || p?.sessionId !== sessionId) return;
        const u = p.update;
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') text += u.content.text;
      },
    });
    const end = () => {
      rpc.close();
      void endAgent(proc, this.id);
    };

    // The session, and the model its replies come from: the one asked for
    // once switched to, else the session's own (null when it names none).
    const ready = (async (): Promise<string | null> => {
      const init = await initializeAgent(rpc, this.displayName);
      const setup = await withTimeout(
        withKeySignIn(rpc, this.def, init, () => rpc.request<AcpSessionSetup>('session/new', { cwd, mcpServers: [] })),
        STARTUP_TIMEOUT_MS, `${this.displayName} session start`,
      );
      if (!setup?.sessionId) throw new Error(`${this.displayName} did not start a session`);
      sessionId = setup.sessionId;
      const models = modelList(setup.configOptions, setup.models);
      let model = models?.current ?? null;
      if (options?.model && models && models.current !== options.model && models.models.some((m) => m.id === options.model)) {
        try {
          await requestModel(rpc, sessionId, models, options.model);
          model = options.model;
        } catch (e) {
          logger.warn(`[${this.id}] background model not set:`, e);
        }
      }
      return model;
    })();
    ready.catch(() => { /* send reports it; close has nothing to end */ });

    let state: 'waiting' | 'sent' | 'closed' = 'waiting';
    return {
      send: async (userMessage, sendOptions) => {
        if (state !== 'waiting') throw new Error('This text request was already sent or closed');
        state = 'sent';
        const abort = () => {
          rpc.close(new Error('Aborted'));
          void endAgent(proc, this.id);
        };
        sendOptions?.abortSignal?.addEventListener('abort', abort, { once: true });
        if (sendOptions?.abortSignal?.aborted) abort();
        const promptText = `${systemPrompt}\n\n${userMessage}`;
        // For the [token-usage] line, logged however the request ends.
        let model: string | null = null;
        let usage: AcpPromptResponse['usage'] = null;
        let sentAt: number | null = null;
        let note: string | undefined = 'failed before it was sent';
        try {
          model = await ready;
          sendOptions?.onStarted?.();
          sendOptions?.onModel?.(model);
          sentAt = Date.now();
          note = 'failed or stopped before its reply';
          const res = await withTimeout(
            rpc.request<AcpPromptResponse>('session/prompt', { sessionId, prompt: [{ type: 'text', text: promptText }] }),
            sendOptions?.timeoutMs ?? GENERATE_TIMEOUT_MS,
            `${this.displayName} background request`,
          );
          usage = withCachedInput(this.def, res?.usage) ?? null;
          note = unfinished(res?.stopReason);
          // Half an answer, or a refusal, isn't what was asked for.
          if (note) throw new Error(`${this.displayName} ${note}.`);
          return text.trim();
        } catch (e) {
          const message = errorText(e);
          throw new Error(stderr.trim() ? `${message}\n${stderr.trim().slice(-800)}` : message, { cause: e });
        } finally {
          sendOptions?.abortSignal?.removeEventListener('abort', abort);
          end();
          logger.info(textCallUsageLine(
            options?.purpose ?? 'text request',
            promptText.length,
            acpTextCallUsage(usage, model, sentAt),
            note ?? (usage ? undefined : `${this.displayName} reported no usage`),
          ));
        }
      },
      close: () => {
        if (state !== 'waiting') return;
        state = 'closed';
        end();
      },
    };
  }

  // ─── A conversation query ───

  async start(config: AdapterConfig): Promise<AgentQueryHandle> {
    return new AcpQuery(this, this.def, config, {
      learn: (c, m, models, fresh) => this.learn(c, m, models, fresh),
      setReopens: (can) => { this.canReopen = can; },
      setTitle: (sessionId, title) => { this.titles.set(sessionId, title); },
      currentModels: () => this.learnedAgent()?.models ?? [],
    }).handle();
  }
}

interface AdapterHooks {
  learn(configOptions: AcpConfigOption[] | null | undefined, modes: AcpModeState | null | undefined, models: AcpModelState | null | undefined, fresh: boolean): void;
  setReopens(can: boolean): void;
  setTitle(sessionId: string, title: string): void;
  currentModels(): AcpModelList['models'];
}

/** The model, among the user's choices (AcpQuery.picks). Controls start with 'acp:'. */
const MODEL = 'model';

/** Choices the agent turned down, and those it hasn't answered about. */
interface NotTaken {
  refused: string[];
  late: string[];
}

/** One running agent process and its session. */
class AcpQuery {
  private readonly events = new EventQueue<AdapterEvent>();
  private proc: HostedProcess | null = null;
  private rpc: JsonRpcConnection | null = null;
  private mcp: GroveMcpHttp | null = null;
  private groveServers: GroveServer[] = [];
  /** Grove's servers the agent has come to, and when it was told of them. */
  private readonly mcpReached = new Set<GroveServerName>();
  private mcpGivenAt = 0;
  /** Why the agent will start no MCP server (projectTrust). */
  private mcpOff: string | null = null;
  /** The user's yeses to Grove's tools, until the calls they were for come. */
  private readonly approvals: GroveApprovals;
  /** The agent runs on its own sign-in though a key is saved, as that
   *  couldn't be checked (withKeySignIn): a refusal isn't about the key. */
  private ownSignIn = false;
  /** The user stopped the turn: until the next, nothing more is allowed. */
  private stopped = false;
  /** Grove's tool servers as the agent is told about them (also for /clear). */
  private mcpServers: AcpMcpServer[] = [];
  private init: AcpInitializeResponse | null = null;
  private sessionId: string | null = null;
  private configOptions: AcpConfigOption[] = [];
  private modes: AcpModeState | null = null;
  private models: AcpModelList | null = null;
  private commands: string[] = [];
  private commandsSeen!: () => void;
  private readonly commandsArrived = new Promise<void>((resolve) => { this.commandsSeen = resolve; });
  private stderrTail = '';
  private closing = false;
  /** session/load replays the conversation; Grove has its own copy. */
  private replaying = false;
  private groveMode: PermissionMode;
  /** Grove's instructions (path rules, project memory, the user's own),
   *  sent ahead of the first prompt of a new session: ACP has no system
   *  prompt. Pending until a turn that carried them ends with the agent
   *  keeping its prompt (promptDropped). A resumed session already has them
   *  (but see repeatInstructions). */
  private pendingInstructions: string | null = null;
  /** The session it was to resume couldn't be reopened, so it began a new one. */
  private startedAfresh = false;

  private readonly ready: Promise<boolean>;
  /** `ready` has come true. */
  private started = false;
  private queue: UserMessage[] = [];
  private promptInFlight: Promise<void> | null = null;
  /** A /clear under way: a model or control the user picks meanwhile waits
   *  for it, as it is for the new session. */
  private clearing: Promise<void> | null = null;
  /** The thread's saved choices have been applied, or the start failed: one
   *  the user makes before that goes after them. */
  private savedApplied!: () => void;
  private readonly afterSaved = new Promise<void>((resolve) => { this.savedApplied = resolve; });
  /** How often the user has chosen each thing: the model (MODEL) or a control,
   *  by id. What the agent says about an earlier choice no longer counts. */
  private readonly picks = new Map<string, number>();
  /** The user's choices the agent hasn't answered yet. */
  private readonly picking = new Set<Promise<void>>();
  /** The value each control was last asked to take, until it is answered. */
  private readonly asked = new Map<string, string>();
  /** A turn no prompt of Grove's started: text or tool calls the agent sent
   *  after it answered the last one, or by itself. The protocol gives such a
   *  turn no end, so it ends once the agent has gone quiet (LATE_QUIET_MS):
   *  the thread would otherwise count as working for good. */
  private late: { timer: ReturnType<typeof setTimeout>; from: number; last: number } | null = null;

  // Per turn
  private tools = new Map<string, AcpToolCall>();
  /** Tool calls reported to Grove and not yet finished. */
  private openTools = new Set<string>();
  private text = { kind: null as 'text' | 'thinking' | null, buffer: '', messageId: null as string | null };
  private planCallId: string | null = null;
  /** The agent has sent some of its answer to the prompt. */
  private replied = false;
  /** The paths of the files the prompt links. */
  private linked = new Set<string>();
  private contextSize: number | undefined;
  /** The session's running cost in USD (usage_update), or undefined while
   *  unknown: a new session starts at 0, a resumed one only knows it once
   *  the agent reports. */
  private sessionCost: number | undefined;
  /** Turns that running cost into each turn's, from where a resumed
   *  conversation had got to (priorCostUsd), as for Claude Code. */
  private runningCost = new RunningCost();
  /** Context tokens the agent last reported. */
  private contextUsed = 0;
  /** Permission requests waiting on the user; answered "cancelled" on interrupt. */
  private pendingPermissions = new Set<(outcome: AcpPermissionOutcome) => void>();
  /** Calls this turn the agent asked Grove about. */
  private askedCalls = new Set<string>();
  /** Requests waiting for their call's folder (folderSaid), by call. */
  private folderWaits = new Map<string, () => void>();
  /** Whether this process was already caught acting without asking. */
  private warnedUnasked = false;

  constructor(
    private readonly adapter: AcpAdapter,
    private readonly def: AcpAgentDefinition,
    private readonly config: AdapterConfig,
    private readonly hooks: AdapterHooks,
  ) {
    this.groveMode = config.permissionMode;
    this.approvals = new GroveApprovals(def.titleShowsArguments);
    this.ready = this.setUp().then(
      () => {
        this.started = true;
        return true;
      },
      (e) => {
        this.fail(e);
        this.savedApplied();
        return false;
      },
    );
  }

  handle(): AgentQueryHandle {
    // Only while it runs, as for Claude Code: once it has exited, been
    // killed or lost with its host (exit code null, signal SIGKILL),
    // Windows can give its pid to an unrelated process.
    const processId = () => (this.proc && this.proc.exitCode === null && this.proc.signalCode == null ? this.proc.pid : undefined);
    return {
      events: this.events,
      sendMessage: (message) => this.enqueue(message),
      abort: () => { void this.shutdown(); },
      close: () => { void this.shutdown(); },
      interrupt: () => this.interrupt(),
      getSessionId: () => this.sessionId,
      closeInput: () => { /* prompts are sent one at a time; nothing to close */ },
      processId,
      killProcessTree: async () => {
        const proc = this.proc;
        return proc && (await proc.killTree()) ? proc.pid : undefined;
      },
      listMcpServers: async () => (await this.ready ? this.mcpStatus() : []),
      setModel: (model) => this.pick(MODEL, () => this.setModel(model)),
      setPermissionMode: (mode) => { this.groveMode = mode; },
      setControl: (id, value) => this.pick(id, async () => {
        await this.setControl(id, value);
        this.noteMode();
      }),
    };
  }

  private emit(event: AdapterEvent): void {
    if (!this.replaying) this.events.push(event);
  }

  // ─── Start-up ───

  private async setUp(): Promise<void> {
    const { config, def } = this;
    const trust = (env: Record<string, string>) => {
      const start = def.projectTrust?.start(env, config.cwd, config.skipProjectSettings === true);
      this.mcpOff = start?.mcpOff ?? null;
      return start?.env ?? {};
    };
    const proc = spawnAgent(def, config.cwd, { extraEnv: config.extraEnv, groveServers: groveServersOf(config), trust });
    this.proc = proc;
    collectStderr(proc, (tail) => { this.stderrTail = tail; });
    onAgentEnd(proc, (exitCode, failure) => this.onExit(exitCode, failure));

    if (!proc.stdout || !proc.stdin) throw new Error(`Could not start ${def.displayName}`);
    this.rpc = new JsonRpcConnection(proc.stdout, proc.stdin, {
      onRequest: (method, params) => this.onAgentRequest(method, params),
      onNotification: (method, params) => this.onAgentNotification(method, params),
      onBadLine: (line) => logger.debug(`[${def.id}] non-protocol output: ${line.slice(0, 200)}`),
    });

    this.init = await initializeAgent(this.rpc, def.displayName);

    const mcpServers = await this.groveMcpServers();
    await withTimeout(this.openSession(mcpServers), STARTUP_TIMEOUT_MS, `${def.displayName} session start`);
    await this.applyStartingChoices();
    this.savedApplied();
    // What the user picked meanwhile, for system_init to say. One that takes
    // longer is reported once the agent has it (pick).
    await withTimeout(Promise.allSettled([...this.picking]), CHOICE_WAIT_MS, 'Setting what was picked').catch(() => { /* reported later */ });
    await Promise.race([this.commandsArrived, new Promise((resolve) => setTimeout(resolve, COMMANDS_WAIT_MS))]);

    this.emit({
      type: 'system_init',
      sessionId: this.sessionId!,
      model: this.models?.current ?? config.model ?? '',
      tools: [],
      slashCommands: this.commands,
      ...(this.mcp ? { mcpServers: this.mcpStatus().map(({ name, status }) => ({ name, status })) } : {}),
    });
    if (this.ownSignIn) this.sayOnce(this.ownSignInNote());
    if (this.mcp && this.mcpOff) this.sayOnce(`${this.mcpOff} Grove Bench's tools are off in this thread.`);
    this.noteMode();
  }

  /** Grove's memory, Preview, follow-up, thread and project tools. They are served over HTTP on this
   *  computer; an agent that can connect by address (the optional
   *  mcpCapabilities.http) gets the address, and any other starts Grove's
   *  stdio bridge to it (stdio is the one transport every agent supports). */
  private async groveMcpServers(): Promise<AcpMcpServer[]> {
    const servers: GroveServer[] = [];
    if (this.config.memoryOperations) servers.push(memoryServer(this.config.memoryOperations));
    if (this.config.previewOperations) servers.push(previewServer(this.config.previewOperations));
    if (this.config.followUpOperations) servers.push(followUpsServer(this.config.followUpOperations));
    if (this.config.threadOperations) servers.push(threadServer(this.config.threadOperations));
    if (this.config.projectOperations) servers.push(projectsServer(this.config.projectOperations));
    if (servers.length === 0) return [];
    this.groveServers = servers;
    this.mcp = await startGroveMcpHttp(servers, {
      gate: (call) => this.groveToolGate(call),
      onContact: (name) => { this.mcpReached.add(name); },
    });
    this.mcpGivenAt = Date.now();
    // Closed while it started: shutdown() had nothing to close yet.
    if (this.closing) {
      await this.mcp.close();
      throw new Error('The thread was closed');
    }
    const http = this.init?.agentCapabilities?.mcpCapabilities?.http === true;
    this.mcpServers = this.mcp.endpoints.map((e): AcpMcpServer => {
      if (http) return { type: 'http', name: e.name, url: e.url, headers: e.headers };
      const launch = stdioBridgeLaunch(e);
      return {
        name: launch.name,
        command: launch.command,
        args: launch.args,
        env: Object.entries(launch.env).map(([name, value]) => ({ name, value })),
      };
    });
    return this.mcpServers;
  }

  private async openSession(mcpServers: AcpMcpServer[]): Promise<void> {
    const rpc = this.rpc!;
    const { cwd, resumeSessionId } = this.config;
    const caps = this.init?.agentCapabilities;
    const roots = this.rootsParams();
    this.warnUnusedRoots();
    this.hooks.setReopens(!!caps?.sessionCapabilities?.resume || caps?.loadSession === true);
    if (resumeSessionId) {
      if (this.config.repeatInstructions) this.pendingInstructions = this.instructions();
      try {
        if (caps?.sessionCapabilities?.resume) {
          this.takeSetup(await this.signedIn(() => rpc.request<AcpSessionSetup>('session/resume', { sessionId: resumeSessionId, cwd, mcpServers, ...roots })), false);
          this.sessionId = resumeSessionId;
          return;
        }
        if (caps?.loadSession) {
          this.replaying = true;
          try {
            this.takeSetup(await this.signedIn(() => rpc.request<AcpSessionSetup>('session/load', { sessionId: resumeSessionId, cwd, mcpServers, ...roots })), false);
          } finally {
            this.replaying = false;
          }
          this.sessionId = resumeSessionId;
          return;
        }
        // newConversation: what came before belongs to a conversation the
        // agent no longer has (running cost, rewind points, inline audio).
        this.emit({ type: 'status', level: 'warning', newConversation: true, message: `${this.def.displayName} can't reopen earlier threads, so it starts afresh. The thread above stays, but the agent won't remember it.` });
      } catch (e) {
        if (isAuthRequired(e)) throw e;
        logger.warn(`[${this.def.id}] resume failed:`, e);
        this.emit({ type: 'status', level: 'warning', newConversation: true, message: `${this.def.displayName} couldn't reopen this thread, so it starts afresh. The thread above stays, but the agent won't remember it.` });
      }
      this.startedAfresh = true;
    }
    const setup = await this.signedIn(() => rpc.request<AcpSessionSetup>('session/new', { cwd, mcpServers, ...roots }));
    if (!setup?.sessionId) throw new Error(`${this.def.displayName} did not start a session`);
    this.sessionId = setup.sessionId;
    this.takeSetup(setup, true);
    this.pendingInstructions = this.instructions();
  }

  /** A session request, signing in with the saved key if the agent asks.
   *  An answer means the agent is signed in, which the adapter remembers. */
  private async signedIn<T>(request: () => Promise<T>): Promise<T> {
    this.ownSignIn = false;
    const result = await withKeySignIn(this.rpc!, this.def, this.init, request, () => { this.ownSignIn = true; });
    this.adapter.recordSignIn(true);
    return result;
  }

  private ownSignInNote(): string {
    const { displayName, apiKey } = this.def;
    return `Grove Bench couldn't check the saved ${apiKey!.label}, so ${displayName} uses its own sign-in for now. The key is tried again the next time ${displayName} starts.`;
  }

  /** Whether a sign-in failure is the saved key's. */
  private keyRejected(): boolean {
    return !!this.def.apiKey && !this.ownSignIn && getApiKey(this.def.id) !== null;
  }

  /** The folders outside cwd a session request carries
   *  (AdapterConfig.additionalDirectories), sent only to an agent that
   *  advertises sessionCapabilities.additionalDirectories. On load and
   *  resume the list replaces the session's earlier one. */
  private rootsParams(): { additionalDirectories?: string[] } {
    const dirs = this.config.additionalDirectories ?? [];
    if (dirs.length === 0 || !this.init?.agentCapabilities?.sessionCapabilities?.additionalDirectories) return {};
    return { additionalDirectories: [...dirs] };
  }

  /** Says so when there are folders outside cwd that the agent can't be
   *  given, because it didn't advertise them: once for the thread (its
   *  cwd) and these folders, not again on each restart or wake. */
  private warnUnusedRoots(): void {
    const dirs = this.config.additionalDirectories ?? [];
    if (dirs.length === 0 || this.init?.agentCapabilities?.sessionCapabilities?.additionalDirectories) return;
    const key = [...dirs].sort().join('\n');
    if (unusedRootsWarned.get(this.config.cwd) === key) return;
    unusedRootsWarned.set(this.config.cwd, key);
    const names = dirs.map((d) => this.config.folderNames?.[d] ?? (path.basename(d) || d)).join(', ');
    this.emit({
      type: 'status',
      level: 'warning',
      message: `${this.def.displayName} didn't say it can use folders outside the project, so it may not be able to edit ${names}.`,
    });
  }

  private instructions(): string | null {
    const { customSystemPrompt, freshInstructions, appendSystemPrompt } = this.config;
    const text = customSystemPrompt || (freshInstructions ? freshInstructions() : appendSystemPrompt);
    // They name Grove's tools, which an agent in a folder it doesn't trust
    // doesn't get: without this it looks for them.
    const off = this.mcp && this.mcpOff
      ? `In this conversation you can't use the tools these instructions name (${this.mcp.endpoints.map((e) => e.name).join(', ')}): skip what they ask you to do with them.\n\n` : '';
    return text?.trim() ? `Instructions from Grove Bench, the app running this conversation:\n\n${off}${text.trim()}` : null;
  }

  /** `fresh`: a new session, so its values are the agent's defaults. */
  private takeSetup(setup: AcpSessionSetup | null | undefined, fresh: boolean): void {
    // A resumed session keeps whatever cost a replay reported, and counts
    // from where the conversation had got to, even when the agent's answer
    // to the resume is empty.
    if (fresh) {
      // Not 0: an agent that never reports a cost would seem free.
      this.sessionCost = undefined;
      this.contextUsed = 0;
      this.runningCost = new RunningCost();
    } else {
      this.runningCost = new RunningCost(this.config.priorCostUsd ?? null);
    }
    if (!setup) return;
    if (Array.isArray(setup.configOptions)) this.configOptions = setup.configOptions;
    if (setup.modes) this.modes = setup.modes;
    this.models = modelList(this.configOptions, setup.models);
    this.hooks.learn(this.configOptions, this.modes, setup.models, fresh);
  }

  /** Apply the conversation's model and control values where they differ
   *  from what the agent started with. One it refuses, or doesn't answer in
   *  time, is named in the thread, which goes on without it. */
  private async applyStartingChoices(): Promise<void> {
    const notTaken = await this.applyChoices(this.config.model, this.config.controls, new Map());
    if (this.closing) return;
    this.sayNotTaken(notTaken);
    // The badge shows what the agent is on, not what was asked of it: one in
    // Plan that can edit is worse than having to pick Plan again.
    const saved = this.config.controls ?? {};
    const now = this.controlValues();
    const other = Object.keys(saved).filter((id) => now[id] !== undefined && now[id] !== saved[id] && !this.picks.has(id));
    if (other.length > 0) this.emit({ type: 'agent_controls', values: Object.fromEntries(other.map((id) => [id, now[id]])) });
  }

  /** Returns what the agent didn't take, by name. `picks`: the user's choices
   *  these come after. */
  private async applyChoices(model: string | null | undefined, controls: Record<string, string> | null | undefined, picks: ReadonlyMap<string, number>): Promise<NotTaken> {
    const until = Date.now() + CHOICES_TIMEOUT_MS;
    const notTaken: NotTaken = { refused: [], late: [] };
    const { sessionId } = this;
    const apply = async (set: Promise<void>, name: string, value: string, id: string) => {
      try {
        await withTimeout(set, Math.max(CHOICE_WAIT_MS, until - Date.now()), `Setting ${name}`);
      } catch (e) {
        logger.warn(`[${this.def.id}] could not set ${name} to ${value}:`, e);
        notTaken[e instanceof TimedOut ? 'late' : 'refused'].push(`${name} (${value})`);
        // One it was only slow to take still counts: the message box follows,
        // unless the user has picked another since.
        set.then(() => {
          if (this.sessionId === sessionId && this.picks.get(id) === picks.get(id)) this.reportChoice(id);
        }, () => { /* refused, as logged */ });
      }
    };
    const wanted = model && model !== this.models?.current ? this.models?.models.find((m) => m.id === model) : undefined;
    if (wanted) await apply(this.setModel(wanted.id), 'model', wanted.label, MODEL);
    for (const [id, value] of Object.entries(controls ?? {})) {
      if (id === CONTROL_IDS.permissionMode) continue;
      const control = agentControls(this.configOptions, this.modes).find((c) => c.id === id);
      await apply(this.setControl(id, value), control?.label ?? id, control?.options.find((o) => o.value === value)?.label ?? value, id);
    }
    return notTaken;
  }

  private sayNotTaken({ refused, late }: NotTaken): void {
    const warn = (message: string) => this.emit({ type: 'status', level: 'warning', message });
    if (refused.length > 0) {
      warn(`${this.def.displayName} didn't take this thread's saved ${refused.join(' or ')}, so it goes on with its own. Choose it again to retry.`);
    }
    if (late.length > 0) {
      warn(`${this.def.displayName} hasn't answered about this thread's saved ${late.join(' or ')}, so it goes on with its own for now. The message box shows it if the agent still takes it.`);
    }
  }

  private fail(e: unknown): void {
    if (this.closing) return;
    if (isAuthRequired(e)) {
      this.adapter.recordSignIn(false, e.message);
      const message = `${this.adapter.authFailure(e)}${this.ownSignIn ? ` ${this.ownSignInNote()}` : ''}`;
      logger.error(`[${this.def.id}] ${message}`);
      // A saved key is used over any other sign-in, so it is the one turned
      // down: flag it so new conversations ask for another.
      this.events.push({ type: 'error', message, auth: true, ...(this.keyRejected() ? { keyRejected: true } : {}) });
      void this.shutdown();
      return;
    }
    const message = `${errorText(e)}${this.stderrTail.trim() ? `\n${this.stderrTail.trim().slice(-800)}` : ''}`;
    logger.error(`[${this.def.id}] ${message}`);
    this.events.push({ type: 'error', message });
    void this.shutdown();
  }

  private onExit(exitCode: number | undefined, failure?: string): void {
    this.rpc?.close(new Error(`${this.def.displayName} exited`));
    if (this.closing) return;
    const detail = failure ?? `exited with code ${exitCode ?? 'unknown'}`;
    const stderr = this.stderrTail.trim();
    this.events.push({ type: 'error', message: `${this.def.displayName} ${detail}${stderr ? `\n${stderr.slice(-800)}` : ''}` });
    void this.shutdown();
  }

  async shutdown(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    for (const answer of this.pendingPermissions) answer({ outcome: { outcome: 'cancelled' } });
    this.pendingPermissions.clear();
    this.rpc?.close();
    if (this.late) clearTimeout(this.late.timer);
    if (this.proc) void endAgent(this.proc, this.def.id);
    await this.mcp?.close().catch(() => {});
    this.events.end();
  }

  // ─── Prompts ───

  private enqueue(message: UserMessage): void {
    this.queue.push(message);
    void this.drain();
  }

  private async drain(): Promise<void> {
    // Checked after the wait: messages queued during start-up each run a
    // drain, and only one may start a turn (ACP takes one prompt at a time).
    if (!(await this.ready) || this.promptInFlight) return;
    const next = this.queue.shift();
    if (!next) return;
    // Written before it was known that the agent doesn't have its session.
    const message = this.startedAfresh && next.handoff ? { ...next, text: next.handoff.ifNew } : next;
    this.promptInFlight = this.runTurn(message).finally(() => {
      this.promptInFlight = null;
      void this.drain();
    });
  }

  private async runTurn(message: UserMessage): Promise<void> {
    this.endLateTurn('', false);
    this.resetTurn();
    if (message.text.trim() === '/clear' && !message.images?.length && !message.files?.length) {
      this.clearing = this.clear().finally(() => { this.clearing = null; });
      await this.clearing;
      return;
    }
    const started = Date.now();
    let stopReason: AcpStopReason | null = null;
    let error: string | null = null;
    /** The error was already shown, as an error the UI offers a fix for. */
    let shown = false;
    /** It failed for a reason that isn't the prompt. */
    let passing = false;
    /** The tokens this turn used, when the agent reports them with its reply. */
    let turnTokens: TokenCounts | null = null;
    try {
      const prompt = this.promptBlocks(message);
      if (!prompt) throw new Error(`Nothing was sent: ${this.def.displayName} couldn't take what was attached, and nothing was typed.`);
      const res = await this.rpc!.request<AcpPromptResponse>('session/prompt', { sessionId: this.sessionId, prompt });
      stopReason = res?.stopReason ?? 'end_turn';
      // The turn's own token counts, when the agent reports them; the context
      // figure stays the one usage_update gave.
      // Without a usage_update yet, the turn's own input count is the best
      // figure for the context; 0 would empty the context meter.
      const out = res?.usage?.outputTokens;
      const turnInput = res?.usage?.inputTokens;
      if (typeof out === 'number' || typeof turnInput === 'number') {
        turnTokens = { input: withCachedInput(this.def, res.usage)?.inputTokens ?? 0, output: typeof out === 'number' ? out : 0 };
      }
      const input = this.contextUsed || (typeof turnInput === 'number' ? turnInput : 0);
      if (typeof out === 'number' && out > 0 && input > 0) this.emit({ type: 'usage', inputTokens: input, outputTokens: out });
    } catch (e) {
      if (this.closing) return;
      const refusal = isAuthRequired(e) ? e : await this.keyRefusal(e);
      if (this.closing) return;
      passing = !!refusal || !(e instanceof JsonRpcError) || PASSING_ERROR.test(errorText(e)) || !!this.def.passingError?.(e);
      if (refusal) {
        // Signed out mid-conversation: say so where the UI offers a fix.
        this.adapter.recordSignIn(false, refusal.message);
        error = this.adapter.authFailure(refusal);
        this.emit({ type: 'error', message: error, auth: true, ...(this.keyRejected() ? { keyRejected: true } : {}) });
        shown = true;
      } else {
        error = errorText(e);
      }
    }
    // An agent that refuses takes the prompt out of its conversation (the
    // protocol says so). One that ran into a limit has read it if it began to
    // answer. Without that the prompt may never have reached the model: Gemini
    // CLI 0.74.1 leaves one out that is too big for the context.
    const unread = (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') && !this.replied;
    const dropped = stopReason === 'refusal' || unread
      || ((error !== null || stopReason === 'cancelled') && !(this.def.keepsUnfinishedPrompts && this.replied));
    if (!dropped && !isSlashCommand(message.text, this.commands)) this.pendingInstructions = null;
    this.flushText();
    this.finishOpenTools(stopReason === 'cancelled' ? 'Cancelled' : error ? 'The turn ended with an error' : '');
    const failed = error !== null || stopReason === 'refusal' || stopReason === 'max_tokens' || stopReason === 'max_turn_requests';
    const reason = error
      ?? (stopReason === 'refusal' ? `${this.def.displayName} refused to continue.`
        : stopReason === 'max_tokens' ? unread
          ? `${this.def.displayName} hit a token limit before it answered. The message, or the thread so far, may be too big for the model. Send a shorter message, or /clear to start over.`
          : `${this.def.displayName} hit its output token limit.`
          : stopReason === 'max_turn_requests' ? `${this.def.displayName} hit its limit of model requests for one turn.`
            : null);
    this.emit({
      type: 'result',
      subtype: stopReason === 'max_turn_requests' ? 'error_max_turns' : failed ? 'error_during_execution' : 'success',
      isError: failed,
      ...(reason && !shown ? { errors: [reason] } : {}),
      ...(dropped ? { promptDropped: true } : {}),
      ...(dropped && !passing && stopReason !== 'cancelled' ? { promptRefused: true } : {}),
      durationMs: Date.now() - started,
      ...this.turnFigures(turnTokens, failed),
    });
  }

  /** `e`, when it ended a turn because the key saved in Grove was refused:
   *  only its provider saying so counts. */
  private async keyRefusal(e: unknown): Promise<JsonRpcError | null> {
    const { def } = this;
    if (this.ownSignIn || !(e instanceof JsonRpcError) || !def.keyMayBeRefused?.(e, this.models?.current ?? '')) return null;
    const key = def.apiKey ? getApiKey(def.id) : null;
    return key && await def.verifyApiKey?.(key) === false ? e : null;
  }

  /** What a turn that ends now used, for its result. */
  private turnFigures(turnTokens: TokenCounts | null, failed: boolean) {
    // usage_update's cost covers the whole session: this turn's is the rise.
    const turnCostUsd = this.sessionCost !== undefined ? this.runningCost.turnCost(this.sessionCost, failed) : undefined;
    // ACP reports one model per session: the whole turn is the one chosen
    // when it ended (a switch mid-turn is rare).
    const model = this.models?.current || this.config.model || '';
    return {
      ...(this.contextSize ? { contextWindow: this.contextSize } : {}),
      ...(turnCostUsd !== undefined ? { totalCostUsd: turnCostUsd, sessionCostUsd: this.sessionCost } : {}),
      ...(turnTokens ? { turnTokens } : {}),
      ...(model ? { models: [{ model, input: turnTokens?.input ?? 0, output: turnTokens?.output ?? 0, ...(turnCostUsd !== undefined ? { costUsd: turnCostUsd } : {}) }] } : {}),
    };
  }

  /** The agent sent something for the thread: outside a prompt, it starts a
   *  late turn or keeps the one under way going. */
  private noteLate(): void {
    if (this.promptInFlight || this.replaying || this.closing) return;
    const now = Date.now();
    if (this.late) clearTimeout(this.late.timer);
    this.late = { from: this.late?.from ?? now, last: now, timer: setTimeout(() => this.lateTurnQuiet(), LATE_QUIET_MS) };
  }

  private lateTurnQuiet(): void {
    if (!this.late) return;
    // A question waits for the user, and a command can run on in silence.
    const working = [...this.openTools].some((id) => id !== this.planCallId);
    if (this.pendingPermissions.size > 0 || (working && Date.now() - this.late.last < LATE_TOOL_QUIET_MS)) {
      this.late.timer = setTimeout(() => this.lateTurnQuiet(), LATE_QUIET_MS);
      return;
    }
    this.endLateTurn('');
  }

  /** End the late turn, if there is one, with what it wrote in the history.
   *  `report`: with a result of its own; the prompt that follows it brings
   *  one for both. */
  private endLateTurn(reason: string, report = true): void {
    if (!this.late) return;
    clearTimeout(this.late.timer);
    const durationMs = this.late.last - this.late.from;
    this.late = null;
    this.flushText();
    this.finishOpenTools(reason);
    if (report) this.emit({ type: 'result', subtype: 'success', isError: false, durationMs, ...this.turnFigures(null, false) });
  }

  /** The prompt for `message`, Grove's instructions first while they are
   *  pending. Not ahead of a slash command, which must lead: they wait for
   *  the next message. Null when nothing of the message is left to send
   *  (nothing typed, and an image the agent can't take). */
  private promptBlocks(message: UserMessage): unknown[] | null {
    const blocks: unknown[] = [];
    // Nothing typed (an image sent on its own): no empty text block.
    if (message.text.trim()) blocks.push({ type: 'text', text: message.text });
    // Every agent takes a link to a file (the protocol's baseline); images
    // and audio go inline only when it says it takes them.
    const caps = this.init?.agentCapabilities?.promptCapabilities;
    const link = (filePath: string, name: string, mimeType: string, size: number) => {
      this.linked.add(filePath);
      return { type: 'resource_link', uri: this.def.plainFileLinks ? `file://${filePath}` : pathToFileURL(filePath).href, name, ...(mimeType ? { mimeType } : {}), size };
    };
    let leftOut = 0;
    for (const img of message.images ?? []) {
      if (caps?.image === true && isImageMediaType(img.mediaType)) blocks.push({ type: 'image', data: img.data, mimeType: img.mediaType });
      else if (img.path) blocks.push(link(img.path, img.name, img.mediaType, Buffer.byteLength(img.data, 'base64')));
      else leftOut++;
    }
    if (leftOut > 0) {
      this.emit({ type: 'status', level: 'warning', message: `${this.def.displayName} can't take images, so the attached image${leftOut > 1 ? 's were' : ' was'} left out.` });
    }
    let audioBytes = message.audioInHistory ?? 0;
    for (const file of message.files ?? []) {
      const audioType = caps?.audio === true && file.data ? inlineAudioType(file) : null;
      if (audioType && audioBytes + file.size <= AUDIO_INLINE_BUDGET_BYTES) {
        audioBytes += file.size;
        blocks.push({ type: 'audio', data: file.data, mimeType: audioType });
      } else {
        blocks.push(link(file.path, file.name, file.mediaType, file.size));
      }
    }
    if (blocks.length === 0) return null;
    if (this.pendingInstructions && !isSlashCommand(message.text, this.commands)) blocks.unshift({ type: 'text', text: this.pendingInstructions });
    return blocks;
  }

  /** /clear: a new session in the same process. What the agent still wrote in
   *  the old one while it started stays with that. The agent starts it with
   *  its own defaults, so the thread's model and controls are set again before
   *  anything can be sent to it. */
  private async clear(): Promise<void> {
    const picks = new Map(this.picks);
    const endOld = () => {
      this.flushText();
      this.finishOpenTools('');
    };
    try {
      // The agent reads the project's settings again for a new session.
      if (this.def.projectTrust && await this.config.onProjectSettingsChange?.() === false) {
        throw new Error("The project's settings changed, so the thread wasn't cleared. Clear it again once you have answered about them.");
      }
      const setup = await this.rpc!.request<AcpSessionSetup>('session/new', {
        cwd: this.config.cwd,
        mcpServers: this.mcpServers,
        ...this.rootsParams(),
      });
      if (!setup?.sessionId) throw new Error(`${this.def.displayName} did not start a session`);
      this.sessionId = setup.sessionId;
      endOld();
      this.emit({ type: 'conversation_cleared' });
      const model = this.models?.current;
      const controls = this.controlValues();
      this.takeSetup(setup, true);
      this.pendingInstructions = this.instructions();
      const notTaken = await this.applyChoices(model, controls, picks);
      if (this.closing) return;
      this.emit({ type: 'system_init', sessionId: this.sessionId, model: this.models?.current ?? this.config.model ?? '', tools: [], slashCommands: this.commands });
      this.sayNotTaken(notTaken);
      this.reportControlChanges(controls);
      this.emit({ type: 'result', subtype: 'success', isError: false });
    } catch (e) {
      endOld();
      this.emit({ type: 'result', subtype: 'error_during_execution', isError: true, errors: [errorText(e)] });
    }
  }

  private async interrupt(): Promise<void | 'unsent'> {
    // Prompts waiting for the agent to connect are part of what is stopped.
    const dropped = this.queue.length > 0;
    this.queue = [];
    // So is an agent that hasn't finished starting, which may never answer:
    // the session manager ends one that fails this, and starts it again.
    if (!this.started) {
      const why = `${this.def.displayName} had not finished starting`;
      throw dropped ? new PromptUnsentError(why) : new Error(why);
    }
    if (dropped && !this.promptInFlight) return 'unsent';
    if (!this.sessionId || !this.rpc) return;
    this.stopped = true;
    // The protocol asks clients to answer waiting permission requests first.
    for (const answer of this.pendingPermissions) answer({ outcome: { outcome: 'cancelled' } });
    this.pendingPermissions.clear();
    this.rpc.notify('session/cancel', { sessionId: this.sessionId });
    this.endLateTurn('Cancelled');
    const inFlight = this.promptInFlight;
    // An agent that ignores the cancel fails this, and the session manager ends
    // it: the turn would otherwise run on, with every later prompt behind it.
    if (inFlight) await withTimeout(inFlight, INTERRUPT_TIMEOUT_MS, 'Stopping the turn');
  }

  // ─── Model and controls ───

  /** Something the user picked, the model (MODEL) or a control by its id. It
   *  goes after the saved choices and after a /clear under way. What the agent
   *  is on after the latest pick is always reported: it may have turned it
   *  down, and an earlier report may have named what it was on before. */
  private pick(id: string, set: () => Promise<void>): Promise<void> {
    const count = (this.picks.get(id) ?? 0) + 1;
    this.picks.set(id, count);
    const picked = (async () => {
      await this.afterSaved;
      await this.clearing;
      // The start failed. The next one goes by what the thread has saved.
      if (this.closing && !this.started) return;
      try {
        await set();
      } finally {
        if (this.picks.get(id) === count) this.reportChoice(id);
      }
    })();
    this.picking.add(picked);
    const settled = () => { this.picking.delete(picked); };
    picked.then(settled, settled);
    return picked;
  }

  private reportChoice(id: string): void {
    if (id === MODEL) {
      if (this.models?.current) this.emit({ type: 'agent_model', model: this.models.current });
      return;
    }
    const now = this.controlValues()[id];
    if (now !== undefined) this.emit({ type: 'agent_controls', values: { [id]: now } });
  }

  private async setModel(model: string): Promise<void> {
    const { sessionId } = this;
    if (!this.rpc || !sessionId) return;
    if (!this.models) throw new Error(`${this.def.displayName} has no models to choose from`);
    const { current } = this.models;
    const options = await requestModel(this.rpc, sessionId, this.models, model);
    // Cleared since: that was the old session's.
    if (this.sessionId !== sessionId) return;
    if (options) this.takeConfigOptions(options);
    else this.models = { ...this.models, current: model };
    // It was the last model's: the agent gives the new one's with its next usage.
    if (this.models.current !== current) this.contextSize = undefined;
  }

  private async setControl(controlId: string, value: string): Promise<void> {
    const { rpc, sessionId } = this;
    if (!rpc || !sessionId || !controlId.startsWith('acp:')) return;
    // It is on this already, and isn't about to take another.
    const isOn = (current: unknown) => current === value && (this.asked.get(controlId) ?? value) === value;
    /** False when the thread was cleared since: that was the old session's. */
    const ask = async <T>(method: string, params: object): Promise<{ res: T } | false> => {
      this.asked.set(controlId, value);
      try {
        const res = await rpc.request<T>(method, { sessionId, ...params });
        return this.sessionId === sessionId && { res };
      } finally {
        if (this.asked.get(controlId) === value) this.asked.delete(controlId);
      }
    };
    const configId = configIdForControl(controlId, this.configOptions);
    if (configId) {
      if (isOn(this.configOptions.find((o) => o.id === configId)?.currentValue)) return;
      const answer = await ask<{ configOptions?: AcpConfigOption[] } | null>('session/set_config_option', { configId, value });
      if (answer) this.takeConfigOptions(answer.res?.configOptions);
      return;
    }
    if (controlId === AGENT_MODE_CONTROL && this.modes) {
      if (isOn(this.modes.currentModeId)) return;
      if (await ask('session/set_mode', { modeId: value })) this.modes = { ...this.modes, currentModeId: value };
    }
  }

  private takeConfigOptions(options: AcpConfigOption[] | null | undefined): void {
    if (!Array.isArray(options)) return;
    this.configOptions = options;
    this.models = modelList(options, null) ?? this.models;
    this.hooks.learn(options, this.modes, null, false);
  }

  /** What each of the agent's controls is set to now, by Grove control id. */
  private controlValues(): Record<string, string> {
    return Object.fromEntries(agentControls(this.configOptions, this.modes).map((c) => [c.id, c.default]));
  }

  /** Tell the session manager about controls the agent changed by itself,
   *  so the badge doesn't keep showing a mode the agent has left. */
  private reportControlChanges(before: Record<string, string>): void {
    const after = this.controlValues();
    const changed = Object.fromEntries(Object.entries(after).filter(([id, v]) => before[id] !== v));
    if (Object.keys(changed).length > 0) this.emit({ type: 'agent_controls', values: changed });
    if (this.started) this.noteMode();
  }

  /** Say what the agent's own mode means for asking (modeNote), once for the
   *  thread (its cwd). */
  private noteMode(): void {
    const control = agentControls(this.configOptions, this.modes).find((c) => c.id === AGENT_MODE_CONTROL);
    const name = control?.options.find((o) => o.value === control.default)?.label ?? control?.default;
    const message = control && this.def.modeNote?.({ id: control.default, name: name ?? '' });
    if (message) this.sayOnce(message);
  }

  /** A warning the thread (its cwd) gets once, however often its agent starts. */
  private sayOnce(message: string): void {
    const key = `${this.config.cwd}\n${message}`;
    if (saidOnce.has(key)) return;
    saidOnce.add(key);
    this.emit({ type: 'status', level: 'warning', message });
  }

  /** Grove's servers, connected once the agent has come to them. */
  private mcpStatus(): McpServerInfo[] {
    return (this.mcp?.endpoints ?? []).map(({ name }) => {
      if (this.mcpReached.has(name)) return { name, status: 'connected' };
      if (this.mcpOff) return { name, status: 'disabled', error: this.mcpOff };
      if (Date.now() - this.mcpGivenAt < MCP_CONNECT_MS) return { name, status: 'pending' };
      return { name, status: 'failed', error: `${this.def.displayName} hasn't connected to this server, so it doesn't have these tools.` };
    });
  }

  // ─── Agent → Grove ───

  private async onAgentRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/request_permission') return this.onPermission(params as AcpPermissionRequest);
    // Grove advertised no fs, terminal or elicitation capability.
    throw new JsonRpcError(RPC_ERRORS.methodNotFound, `Grove Bench does not support ${method}`);
  }

  private onAgentNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return;
    const p = params as { sessionId?: string; update?: AcpSessionUpdate } | null;
    if (!p?.update || (this.sessionId && p.sessionId !== this.sessionId)) return;
    try {
      this.onUpdate(p.update);
    } catch (e) {
      logger.warn(`[${this.def.id}] bad session/update:`, e);
    }
  }

  private onUpdate(update: AcpSessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (update.content?.type !== 'text' || !update.content.text) return;
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking';
        const mode = kind === 'text' ? this.modeInText(update.content.text) : null;
        if (mode !== null) {
          this.takeMode(mode);
          return;
        }
        this.replied = true;
        const messageId = update.messageId ?? null;
        this.noteLate();
        if (this.text.kind !== kind || (messageId && this.text.messageId && messageId !== this.text.messageId)) {
          this.flushText();
          this.text = { kind, buffer: '', messageId };
          this.emit({ type: 'activity', activity: kind === 'text' ? 'generating' : 'thinking' });
        }
        this.text.buffer += update.content.text;
        this.emit(kind === 'text' ? { type: 'partial_text', text: update.content.text } : { type: 'partial_thinking', text: update.content.text });
        return;
      }
      case 'tool_call':
      case 'tool_call_update':
        this.onToolCall(update);
        return;
      case 'plan':
        this.onPlan(update.entries ?? []);
        return;
      case 'available_commands_update':
        this.commands = (update.availableCommands ?? []).map((c) => c?.name).filter((n): n is string => typeof n === 'string');
        this.commandsSeen();
        return;
      case 'current_mode_update':
        this.takeMode(update.currentModeId);
        return;
      case 'config_option_update': {
        const before = this.controlValues();
        this.takeConfigOptions(update.configOptions);
        this.reportControlChanges(before);
        return;
      }
      case 'session_info_update':
        if (this.sessionId && typeof update.title === 'string' && update.title.trim()) this.hooks.setTitle(this.sessionId, update.title.trim());
        return;
      case 'usage_update':
        if (typeof update.used === 'number') {
          this.contextUsed = update.used;
          this.emit({ type: 'usage', inputTokens: update.used, outputTokens: 0 });
        }
        if (typeof update.size === 'number' && update.size > 0) this.contextSize = update.size;
        if (update.cost && update.cost.currency === 'USD' && Number.isFinite(update.cost.amount)) this.sessionCost = update.cost.amount;
        return;
      default:
        // user_message_chunk: Grove shows its own copy of what the user sent.
        return;
    }
  }

  /** The agent switched its mode by itself. */
  private takeMode(modeId: string): void {
    if (!this.modes) return;
    const before = this.controlValues();
    this.modes = { ...this.modes, currentModeId: modeId };
    this.reportControlChanges(before);
  }

  /** The mode a piece of the agent's text says it switched to
   *  (modeTextPrefix), or null for any other text. */
  private modeInText(text: string): string | null {
    const prefix = this.def.modeTextPrefix;
    if (!prefix || !text.startsWith(prefix)) return null;
    const mode = text.slice(prefix.length);
    return this.modes?.availableModes?.some((m) => m.id === mode) ? mode : null;
  }

  private flushText(): void {
    const { kind, buffer, messageId } = this.text;
    if (kind && buffer) {
      const uuid = messageId ?? crypto.randomUUID();
      this.emit(kind === 'text' ? { type: 'assistant_text', text: buffer, uuid } : { type: 'thinking', thinking: buffer, uuid });
    }
    this.text = { kind: null, buffer: '', messageId: null };
  }

  private resetTurn(): void {
    this.tools.clear();
    this.openTools.clear();
    this.askedCalls.clear();
    this.approvals.clear();
    this.stopped = false;
    this.text = { kind: null, buffer: '', messageId: null };
    this.planCallId = null;
    this.replied = false;
    this.linked.clear();
  }

  /** The Grove event fields for a call as known so far. */
  private describe(call: AcpToolCall) {
    return {
      toolName: toolNameFor(call),
      toolInput: call.rawInput ?? {},
      toolCategory: categoryForKind(call.kind),
      toolView: toolViewFor(call, this.config.cwd),
    };
  }

  private onToolCall(update: AcpToolCall): void {
    if (!update?.toolCallId) return;
    const id = update.toolCallId;
    const prev = this.tools.get(id);
    const { cwd } = this.config;
    const read = this.def.readCall?.(update, this.init?.agentInfo?.version ?? undefined, cwd) ?? update;
    const call = mergeToolCall(prev, { ...read, otherFolder: read.otherFolder ?? folderOf(read.rawInput, cwd) });
    this.tools.set(id, call);
    if (call.otherFolder !== '') this.folderWaits.get(id)?.();
    // A late update to a call that already ended changes nothing shown.
    if (prev && !this.openTools.has(id)) return;
    this.replied = true;
    this.noteLate();
    if (!prev) {
      this.reportToolStart(call);
    } else {
      // mergeToolCall keeps unchanged fields by reference, so a status-only
      // update changes nothing shown and needs no event.
      if (SHOWN_FIELDS.some((k) => prev[k] !== call[k])) this.emit({ type: 'tool_update', toolUseId: id, ...this.describe(call) });
    }
    if (call.status === 'completed') this.warnIfUnasked(call);
    if (call.status === 'completed' || call.status === 'failed') this.reportToolEnd(call);
  }

  /** Grove's modes and rules act on the agent's permission requests. An
   *  agent set to edit and run commands without asking (OpenCode's default
   *  permissions, a YOLO mode) never sends one, so they can't stop it. Say
   *  so once per agent process, the first time it does something Grove
   *  would have asked about or refused. Calls replayed by session/load
   *  happened before this process and aren't shown, so they don't count. */
  private warnIfUnasked(call: AcpToolCall): void {
    if (this.replaying || this.warnedUnasked || this.askedCalls.has(call.toolCallId) || !GUARDED_KINDS.has(call.kind ?? '')) return;
    const d = this.describe(call);
    const decision = this.autoDecision(d);
    if (decision === 'allow') return;
    // Read-safe approves read-only calls when the user is asked
    // (session-permissions.ts), so one that wasn't asked about lost nothing.
    if (decision === 'ask' && this.groveMode === 'readSafe' && isReadOnlyToolCall(d.toolName, d.toolInput, this.config.cwd, d.toolView, this.config.linkedWorktrees ?? [])) return;
    this.warnedUnasked = true;
    const raw = d.toolView.command ?? d.toolView.path ?? d.toolView.summary ?? call.title ?? 'a tool';
    const what = raw.length > 80 ? `${raw.slice(0, 79)}…` : raw;
    const name = this.def.displayName;
    const mode = MODE_OPTIONS.find((o) => o.value === this.groveMode)?.label;
    const notAllowed = this.config.allowedTools && !this.config.allowedTools.has(d.toolName);
    this.emit({
      type: 'status',
      level: 'warning',
      message: decision === 'deny'
        ? `${name} ran "${what}" without asking, though ${notAllowed ? "this thread doesn't allow that tool" : 'one of your tool rules denies it'}. Grove Bench's modes and rules only apply when the agent asks before it acts, so set ${name} to ask first.`
        : `${name} ran "${what}" without asking, so ${mode ? `the ${mode} mode` : "Grove Bench's mode"} and your tool rules don't apply to it. Set ${name} to ask before it edits files or runs commands.`,
    });
  }

  private reportToolStart(call: AcpToolCall): void {
    this.flushText();
    this.openTools.add(call.toolCallId);
    const d = this.describe(call);
    this.emit({ type: 'activity', activity: 'tool_starting', toolName: d.toolName });
    this.emit({ type: 'assistant_tool_use', toolUseId: call.toolCallId, uuid: crypto.randomUUID(), ...d });
  }

  private reportToolEnd(call: AcpToolCall, errorText?: string): void {
    if (!this.openTools.delete(call.toolCallId)) return;
    const images = contentImages(call.content)
      .filter((i) => isImageMediaType(i.mediaType))
      .map((i) => ({ data: i.data, mediaType: i.mediaType as ImageMediaType }));
    const raw = call.rawOutput;
    const text = contentText(call.content)
      || (typeof raw === 'string' ? raw : raw != null ? JSON.stringify(raw, null, 2) : '')
      || errorText
      || '';
    this.emit({
      type: 'tool_result',
      toolUseId: call.toolCallId,
      content: text,
      isError: call.status === 'failed' || errorText !== undefined,
      ...(images.length ? { imageData: images } : {}),
    });
  }

  /** Calls still open when the turn ends were cut short; the plan is done. */
  private finishOpenTools(reason: string): void {
    for (const id of [...this.openTools]) {
      const call = this.tools.get(id);
      if (!call) continue;
      if (id === this.planCallId) this.reportToolEnd({ ...call, status: 'completed' });
      else this.reportToolEnd(call, reason || 'Ended without a result');
    }
  }

  /** The agent's plan shows as one tool call per turn, updated in place and
   *  finished with the turn (finishOpenTools). */
  private onPlan(entries: AcpPlanEntry[]): void {
    const input = { entries };
    const toolView = { kind: 'other' as const, summary: planSummary(entries) };
    this.replied = true;
    this.noteLate();
    // A plan sent after the turn that had one ended is a new turn's.
    if (this.planCallId && !this.openTools.has(this.planCallId)) this.planCallId = null;
    const isNew = !this.planCallId;
    const id = this.planCallId ?? `plan-${crypto.randomUUID()}`;
    this.planCallId = id;
    this.tools.set(id, {
      toolCallId: id, kind: 'think', rawInput: input, status: 'in_progress',
      content: [{ type: 'content', content: { type: 'text', text: planText(entries) } }],
    });
    if (isNew) {
      this.flushText();
      this.openTools.add(id);
      this.emit({ type: 'assistant_tool_use', toolName: 'plan', toolInput: input, toolUseId: id, uuid: crypto.randomUUID(), toolCategory: 'other', toolView });
    } else {
      this.emit({ type: 'tool_update', toolUseId: id, toolInput: input, toolView });
    }
  }

  // ─── Permissions ───

  private async onPermission(req: AcpPermissionRequest): Promise<AcpPermissionOutcome> {
    const cancelled: AcpPermissionOutcome = { outcome: { outcome: 'cancelled' } };
    if (!req?.toolCall?.toolCallId || (this.sessionId && req.sessionId !== this.sessionId) || this.closing || this.stopped) return cancelled;
    this.askedCalls.add(req.toolCall.toolCallId);
    const options = Array.isArray(req.options) ? req.options : [];
    const answer = (decision: 'allow' | 'deny'): AcpPermissionOutcome => {
      const option = pickPermissionOption(options, decision);
      if (option && decision === 'allow') this.approvals.add(d.toolName, call, this.groveServers);
      // The agent says no more about it.
      if (file) this.reportToolEnd({ ...call, status: 'completed', content: [] }, decision === 'deny' ? 'Not allowed to read this file.' : undefined);
      return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
    };

    // The request carries the call; show it first if the agent hadn't yet.
    const id = req.toolCall.toolCallId;
    const command = this.def.requestOmitsFolder && commandOf(req.toolCall.rawInput);
    // Without the call it is for, nobody has said where this command runs.
    const unsaid = command && command !== commandOf(this.tools.get(id)?.rawInput);
    const file = this.promptFileOf(req.toolCall);
    this.onToolCall({
      ...req.toolCall,
      ...(unsaid ? { otherFolder: folderOf(req.toolCall.rawInput, this.config.cwd) ?? '' } : {}),
      ...(file ? { locations: [{ path: file }] } : {}),
    });
    if (file) this.replied = false;
    let call = this.tools.get(id)!;
    let d = this.describe(call);
    if (command && d.toolView.otherFolder === '') {
      const ended = await this.unlessTurnEnds(this.folderSaid(id));
      if (ended) return ended;
      // Only the folder, and only for this command: the request is what runs.
      const now = this.tools.get(id);
      if (commandOf(now?.rawInput) === command) call = { ...call, otherFolder: now?.otherFolder };
      d = this.describe(call);
    }
    const decision = this.autoDecision(d);
    if (decision === 'deny') return answer(decision);
    // An edit in another of the user's projects. The agent hears only a no.
    const files = this.config.beforeProjectEdit ? filesToEdit(this.policyCall(d), this.config) : [];
    if (files.length > 0) {
      const refusal = await this.unlessTurnEnds(this.config.beforeProjectEdit!(files, { toolUseId: call.toolCallId, tellsAgent: false }));
      if (refusal !== null) return typeof refusal === 'string' ? answer('deny') : refusal;
    }
    // A yes would hold for good with this agent, so it has to be the user's.
    const standing = pickPermissionOption(options, 'allow')?.kind === 'allow_always';

    const { toolName, toolInput, toolCategory, toolView } = d;
    const { config } = this;
    // Grove's limits hold the call before it runs, approved or not. Only
    // calls the agent asks about can be held.
    if (config.beforeToolUse) {
      const go = await this.unlessTurnEnds(config.beforeToolUse({ toolName, toolUseId: call.toolCallId }));
      if (go !== 'continue') return go === 'stop' ? answer('deny') : go;
    }
    if (decision === 'allow' && !standing) return answer(decision);

    const isPlan = call.kind === 'switch_mode';
    const asked = config.onPermissionRequest({
      requestId: '',
      toolName,
      toolUseId: call.toolCallId,
      toolInput: (toolInput && typeof toolInput === 'object' ? toolInput : { value: toolInput }) as Record<string, unknown>,
      toolCategory,
      toolView,
      ...(standing ? {
        mustAsk: true,
        decisionReason: `${this.def.displayName} offers no way to allow this once. If you allow it, ${this.def.displayName} may stop asking about calls like it.`,
      } : {}),
      ...(isPlan ? { isPlanExecution: true, planText: firstText(call.content) ?? call.title ?? '' } : {}),
    });
    return this.unlessTurnEnds(asked.then((res: PermissionResponse) => answer(res.behavior === 'allow' ? 'allow' : 'deny')));
  }

  /** The file, when the agent asks to read one this prompt links and the
   *  model hasn't had the prompt yet: nothing of an answer came, nor the call
   *  before the request. */
  private promptFileOf(call: AcpToolCall): string | null {
    if (this.replied || this.tools.has(call.toolCallId)) return null;
    const file = this.def.promptFile?.(call);
    return file && this.linked.has(file) ? file : null;
  }

  /** Waits, not for long, until a call says which folder it runs in. */
  private async folderSaid(id: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.folderWaits.set(id, resolve);
      timer = setTimeout(resolve, FOLDER_WAIT_MS);
    });
    clearTimeout(timer);
    this.folderWaits.delete(id);
  }

  /**
   * Whether a call to one of Grove's own tools may run, asked by the server
   * the agent calls (null: yes). Agents may call without asking first, and
   * custom ones do as they like, so a call no yes covers is decided here as
   * a request of the agent's would be.
   */
  private async groveToolGate({ server, tool, args, signal }: GroveCall): Promise<string | null> {
    const stopped = 'The turn was stopped, so this call did not run.';
    if (this.closing || this.stopped) return stopped;
    if (this.approvals.use(server, tool, args)) return null;
    const toolName = `mcp__${server}__${tool}`;
    const isThis = (id: string) => {
      const of = groveToolOf(toolNameFor(this.tools.get(id)!));
      return of?.server === server && of.tool === tool;
    };
    const toolUseId = [...this.openTools].reverse().find(isThis) ?? crypto.randomUUID();
    const d = this.describe({ toolCallId: toolUseId, kind: 'other', name: toolName, rawInput: args });
    const decision = this.autoDecision(d);
    if (decision === 'deny') return 'The user\'s settings in Grove Bench don\'t allow this tool.';
    if (isAutoAllowedGroveTool(toolName, new Set([server]))) return null;

    const { config } = this;
    if (config.beforeToolUse) {
      const go = await this.unlessTurnEnds(config.beforeToolUse({ toolName, toolUseId }, signal));
      if (go !== 'continue') return stopped;
    }
    if (decision === 'allow') return null;
    const res = await this.unlessTurnEnds(config.onPermissionRequest({
      requestId: '', toolName, toolUseId, toolInput: args, toolCategory: d.toolCategory, toolView: d.toolView,
    }, signal));
    if ('outcome' in res) return stopped;
    return res.behavior === 'allow' ? null : res.message || 'The user said no to this call.';
  }

  /** `pending`, unless the turn ends first: an interrupt or shutdown
   *  answers every waiting permission request "cancelled". */
  private async unlessTurnEnds<T>(pending: Promise<T>): Promise<T | AcpPermissionOutcome> {
    let settle!: (outcome: AcpPermissionOutcome) => void;
    const cancelledByTurn = new Promise<AcpPermissionOutcome>((resolve) => { settle = resolve; });
    this.pendingPermissions.add(settle);
    try {
      return await Promise.race([pending, cancelledByTurn]);
    } finally {
      this.pendingPermissions.delete(settle);
      // The wait for the answer wasn't the agent's silence: that counts from
      // here, as an approved command may run a while before it says anything.
      if (this.late) this.noteLate();
    }
  }

  /** What Grove decides about a call without asking the user (tool-policy.ts):
   *  the conversation's allowed tools, the allow/deny rules, the attached
   *  files, Grove's own tools, always-allow, then the Edit and Read-safe
   *  modes, which approve edits inside the worktree. Shell commands are
   *  matched as both bash and PowerShell, since Grove can't tell which shell
   *  the agent uses: a deny in either denies, an allow needs both. Grove's
   *  own tools have a name of the agent's and one of Grove's
   *  (groveToolGate), and what the user said of either counts. */
  private autoDecision(call: ReturnType<AcpQuery['describe']>): 'allow' | 'deny' | 'ask' {
    const { config } = this;
    const grove = groveToolOf(call.toolName);
    if (!grove || !groveServersOf(config).has(grove.server)) return this.decide(call);
    const same = (name: string) => {
      const other = groveToolOf(name);
      return other?.server === grove.server && other.tool === grove.tool;
    };
    const names = new Set([call.toolName, `mcp__${grove.server}__${grove.tool}`, `${grove.server}_${grove.tool}`,
      ...[...config.alwaysAllowedTools, ...config.allowedTools ?? []].filter(same)]);
    const decisions = [...names].filter((name) => !config.allowedTools || config.allowedTools.has(name))
      .map((toolName) => this.decide({ ...call, toolName }));
    if (decisions.length === 0 || decisions.includes('deny')) return 'deny';
    return decisions.includes('allow') ? 'allow' : 'ask';
  }

  private policyCall({ toolName, toolCategory, toolView }: ReturnType<AcpQuery['describe']>): PolicyCall {
    // Without a command (an agent that sends only a title) the specifier is
    // empty: rules with a glob can't match it, tool-wide ones still apply.
    return { toolName, category: toolCategory, view: toolView, specifier: specifierFor(toolView), shells: ['bash', 'powershell'] };
  }

  private decide(call: ReturnType<AcpQuery['describe']>): 'allow' | 'deny' | 'ask' {
    const { config } = this;
    return decideToolCall(this.policyCall(call), {
      cwd: config.cwd,
      attachmentsDir: config.attachmentsDir,
      allowedTools: config.allowedTools,
      toolAllowRules: config.toolAllowRules,
      toolDenyRules: config.toolDenyRules,
      alwaysAllowedTools: config.alwaysAllowedTools,
      groveServers: groveServersOf(config),
      approveEditsInWorktree: this.groveMode === 'acceptEdits' || this.groveMode === 'readSafe',
      linkedWorktrees: config.linkedWorktrees,
      protectedEditRoots: config.protectedEditRoots,
    }).behavior;
  }
}

