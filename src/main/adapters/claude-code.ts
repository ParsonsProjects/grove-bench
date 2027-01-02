/**
 * Claude Code adapter — wraps the @anthropic-ai/claude-agent-sdk.
 */
import type { ControlDescriptor, ControlOption, LiveBackgroundTask, McpServerInfo, McpConfiguredServer, McpAddServerOpts, McpConfigScope, McpElicitationRequest, McpServerContextCost, McpServerManager, McpSupport, PermissionMode, PluginPlace, ProviderUsage, SkillDefinition, ThinkingLevel, TokenCounts, UsageWindow } from '../../shared/types.js';
import { CONTROL_IDS, PERMISSION_TIMEOUT_MINUTES, THINKING_LEVELS, isImageMediaType, isPermissionMode } from '../../shared/types.js';
import { powershellCommand } from '../../shared/shell-command.js';
import { isRecord } from '../persisted-state.js';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentQueryHandle,
  AdapterConfig,
  AdapterEvent,
  AdapterPrerequisiteStatus,
  ApiKeyDescriptor,
  CliSignInDescriptor,
  ContextBreakdown,
  GenerateTextOptions,
  ModelInfo,
  PreparedText,
  PrepareTextOptions,
  TextCallUsage,
  ToolImageData,
  TurnFigures,
  UserMessage,
} from './types.js';
import { ResumeNotFoundError } from './types.js';
import { getApiKey } from '../credentials.js';
import { findInstalled } from '../windows-path.js';
import { loadModelCatalog, saveModelCatalog } from '../app-state.js';
import { catalogs } from '../catalogs.js';
import { z } from 'zod';
import { asarUnpackedPath, cleanEnv, isPathInside, toolCallSpecifier, readableStreamToAsyncIterable } from '../agent-utils.js';
import { decideToolCall, editsInsideWorktree, filesToEdit, groveServersOf, hidesFromDenyRules, refusedToolCall, type PolicyCall, type PolicyDecision } from '../tool-policy.js';
import { mayUseProjectSettings } from '../project-trust.js';
import { claudeMcpServers, claudeProjectLimits, claudeProjectRuns, claudeTrustsFolder } from './claude-project-runs.js';
import { categoryForView, claudeToolView } from '../../shared/tool-view.js';
import { nonNegative } from '../../shared/limits.js';
import { WRITTEN_BY_GROVE } from '../../shared/project-settings.js';
import { attachedFilesNote } from './file-attachments.js';
import { SteerTracker, STEER_HOLD_MS, type SteerObservation } from './claude-steers.js';
import { ScheduleTracker } from './claude-schedules.js';
import { checkKeyWithGet, type KeyCheckFetch } from './key-check.js';
import { createMemoryMcpServer } from './memory-mcp-server.js';
import { createPreviewMcpServer } from './preview-mcp-server.js';
import { followUpsServer, projectsServer, threadServer } from './grove-tools.js';
import { toSdkMcpServer } from './sdk-mcp.js';
import * as skillsModule from '../skills.js';
import { leadsOutOf } from '../real-folders.js';
import { accountEnv, accountSignInCommand, type ClaudeAccount } from './claude-accounts.js';
import { logger } from '../logger.js';
import { textCallUsageLine } from '../token-usage-log.js';
import { writeFileAtomic } from '../fs-utils.js';
import { RunningCost, RunningModels, RunningTokens, type RunningModel } from './running-cost.js';
import { runProcess, spawnProcess, type HostedOptions, type HostedProcess, type ProcessResult } from '../process-host.js';
import { runInAgentHost, type AgentHostRunOptions } from '../process-host-run.js';
import { within } from '../within.js';
import { windowsExeName } from '../process-memory.js';
import { extractJsonObject } from '../extract-json.js';
import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';

/**
 * Run the `claude` CLI as Node's execFile with `shell: true` did: the
 * command line in cmd.exe on Windows (its arguments quoted with quoteArg),
 * failing when it exits non-zero. It runs in the agent host
 * (runInAgentHost), so the launch never holds up the window, and a plugin
 * install or a hung `mcp list` neither is stopped by nor stops the git host,
 * which is restarted when a command goes unanswered. A timeout kills the
 * whole tree, not just cmd.exe.
 */
async function runClaudeCli(file: string, args: string[], options: AgentHostRunOptions = {}): Promise<ProcessResult> {
  try {
    return await runInAgentHost(file, args, { ...options, shell: true });
  } catch (e) {
    // Settings show this one as it is.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error("The claude command wasn't found. Install Claude Code, or add its folder to PATH.", { cause: e });
    throw e;
  }
}

/** Shown when Claude can't sign in: a bad or revoked API key, or an expired
 *  Claude Code sign-in. */
/** The native installer (code.claude.com/docs/en/setup). It has no line for
 *  Git Bash, and the one for WSL installs in Linux, where Grove Bench can't
 *  use it, so those two run PowerShell's. */
const CLAUDE_INSTALL_COMMAND = powershellCommand(
  'irm https://claude.ai/install.ps1 | iex',
  'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd',
);

export const CLAUDE_AUTH_ERROR_MESSAGE = 'Claude couldn\'t sign in. Check or replace your Anthropic API key in Settings → Agents (Grovekeepers), or run "claude auth login" in a terminal and sign in, then try again.';

/** CLAUDE_AUTH_ERROR_MESSAGE for one of the user's other accounts, which
 *  signs in with its own command, for its own folder. */
export function claudeAccountAuthErrorMessage(accountName: string): string {
  return `Claude couldn't sign in to your ${accountName} account. Check or replace its Anthropic API key in Settings → Agents (Grovekeepers), or run its sign-in command from there in a terminal, then try again.`;
}

// ─── SDK dynamic import (ESM-only module in a CJS Electron main process) ───

type Query = import('@anthropic-ai/claude-agent-sdk').Query;
type SDKMessage = import('@anthropic-ai/claude-agent-sdk').SDKMessage;
type SDKUserMessage = Extract<SDKMessage, { type: 'user' }>;
type SpawnOptions = import('@anthropic-ai/claude-agent-sdk').SpawnOptions;
type SdkElicitationRequest = import('@anthropic-ai/claude-agent-sdk').ElicitationRequest;
type HookCallback = import('@anthropic-ai/claude-agent-sdk').HookCallback;
type Settings = import('@anthropic-ai/claude-agent-sdk').Settings;
type SdkPermissionUpdate = import('@anthropic-ai/claude-agent-sdk').PermissionUpdate;

/**
 * Custom spawn used for the SDK's `spawnClaudeCodeProcess` hook.
 *
 * The binary starts in the agent host (spawnProcess, process-host.ts), not
 * here: on Windows, starting a process holds the main process until the OS
 * has created it, which took 1 s or more per launch and up to 21 s on a PC
 * running an antivirus, with the window frozen meanwhile.
 *
 * The SDK runs its native `claude` binary, which it finds next to its own
 * module. In the packaged app that path is inside app.asar: Electron can read
 * files there, so the SDK sees the binary, but the OS can't run one (spawn
 * fails with ENOTDIR or ENOENT). electron-builder unpacks the binary to
 * app.asar.unpacked (see asarUnpack in electron-builder.yml), so it runs
 * from there.
 *
 * A `node` command (older SDKs ran `node <…/cli.js>`) is redirected to
 * Electron's own binary with ELECTRON_RUN_AS_NODE=1: a GUI-launched app on
 * Windows often has no `node` on PATH, and `process.execPath` is always valid.
 */

export function spawnClaudeCodeProcess(
  opts: SpawnOptions,
  onStderr?: (data: string) => void,
): HostedProcess {
  const isNode = isNodeCommand(opts.command);
  const command = isNode ? process.execPath : asarUnpackedPath(opts.command);
  const env = isNode
    ? { ...opts.env, ELECTRON_RUN_AS_NODE: '1' }
    : opts.env;
  const child = spawnProcess(command, opts.args, { cwd: opts.cwd, env });
  // What spawn()'s `signal` option did: stop the process when it aborts.
  const signal = opts.signal as AbortSignal | undefined;
  if (signal?.aborted) {
    child.kill();
  } else if (signal) {
    const abort = () => child.kill();
    signal.addEventListener('abort', abort, { once: true });
    child.once('exit', () => signal.removeEventListener('abort', abort));
  }
  if (onStderr) {
    child.stderr.on('data', (d: string) => onStderr(d));
  } else {
    // Unread, it would pile up in memory for the life of the process.
    child.stderr.resume();
  }
  return child;
}

function isNodeCommand(command: string): boolean {
  return /^node(\.exe)?$/i.test(path.basename(command));
}

/** The executable spawnClaudeCodeProcess starts for the SDK's `command`, as
 *  the health line's process list names it (windowsExeName): claude.exe, or
 *  Electron's own binary for a `node` command. */
export function claudeProcessExe(command: string): string {
  return windowsExeName(isNodeCommand(command) ? process.execPath : command);
}

// A real import() of the ESM-only SDK: Vite would turn a plain one into
// require() in main's CommonJS bundle.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const dynamicImport = new Function('specifier', 'return import(specifier)') as
  (specifier: string) => Promise<typeof import('@anthropic-ai/claude-agent-sdk')>;

let _sdk: typeof import('@anthropic-ai/claude-agent-sdk') | undefined;
async function getSdk() {
  if (!_sdk) {
    _sdk = await dynamicImport('@anthropic-ai/claude-agent-sdk');
  }
  return _sdk;
}

async function getQuery() {
  return (await getSdk()).query;
}

/** Use `sdk` in place of the SDK, or load it again (undefined). Tests only:
 *  Vitest's module runner gives the import above no way to run ("A dynamic
 *  import callback was not specified"), so start() can't load the SDK. */
export function setSdkForTests(sdk: typeof import('@anthropic-ai/claude-agent-sdk') | undefined): void {
  _sdk = sdk;
}

// ─── Tool calls ───

/**
 * Claude's own checks in the shared policy (its `guard`): with a sandbox,
 * Bash runs without a prompt when the sandbox config opts in (matching SDK
 * semantics). Read-safe mode's sandbox deliberately does NOT: there the
 * sandbox is an enforcement backstop and Bash approval stays with the
 * read-only classifier in the session's permission handler. The sandbox
 * confines commands only: an edit outside Claude's folders is asked about.
 */
export function sandboxDecision(toolName: string, config: Pick<AdapterConfig, 'sandbox'>): PolicyDecision | null {
  return config.sandbox?.autoAllowBashIfSandboxed && toolName === 'Bash' ? { behavior: 'allow' } : null;
}

// Re-exported so existing importers (tests) keep working after the move to
// agent-utils, where non-adapter modules can share it.
export { isPathInside };
// Moved to agent-utils (the MCP bridge launcher uses it too); importers keep working.
export { asarUnpackedPath };

// ─── SDKMessage → AgentEvent transform ───

/**
 * Context carried through the message-handling loop. The adapter's `start()`
 * method creates one of these per query and the event generator mutates it.
 */
interface MessageContext {
  /** Maps toolUseId → toolName for matching tool_results back to their tool. */
  toolUseMap: Map<string, string>;
  /** The background shells: the calls that may start one, by toolUseId, what
   *  each running one was started with, by task id, and the CLI's last list. */
  shells?: {
    calls: Map<string, ShellStart>;
    started: Map<string, ShellStart>;
    listed: LiveBackgroundTask[];
  };
  /** Grove Bench-level permission mode. The SDK runs in 'default' for Edit
   *  and Read-safe (toSdkPermissionMode), so a 'default' it reports is
   *  translated back to the one Grove is in. */
  groveMode?: PermissionMode;
  /** Claude is in Plan mode: picked, or one it entered by itself, which
   *  groveMode doesn't follow. */
  planning?: boolean;
  /** Turns the query's running cost total into each turn's cost. Without
   *  one, each result is read as the first of a new conversation. */
  cost?: RunningCost;
  /** The same for its running token totals. */
  tokens?: RunningTokens;
  /** Splits each turn's tokens and cost by model. */
  models?: RunningModels;
  /** Set until the first result of a resumed conversation when the CLI
   *  hasn't said what totals it resumed from (askStartingTotals): where the
   *  thread's history says they were. `unusable`: that can't stand in for
   *  them, as in a rewind's fork. */
  start?: { costUsd: number; tokens: TokenCounts; unusable: boolean };
  /** Shown when the API refuses the sign-in. CLAUDE_AUTH_ERROR_MESSAGE when
   *  unset; an account agent names its own. */
  authErrorMessage?: string;
  /** The model the main agent is on: the one a turn starts with, or the one
   *  that replied (a fallback). `picked`: set by the user since the turn
   *  under way started, so its replies may be the last model's. */
  model?: { id: string; picked?: boolean };
}

/** What a shell's tool call says of it that the CLI's list of tasks doesn't. */
type ShellStart = Pick<LiveBackgroundTask, 'shellKind' | 'command'>;

/** How much of a shell's command its task carries: each change to the list
 *  of tasks is kept in the thread's history with all of them. */
const SHELL_COMMAND_LEN = 2000;
/** How many of the latest shell calls are looked up when a task starts: an
 *  agent can make thousands, and a task starts soon after its call. */
const SHELL_CALLS_KEPT = 200;

function shellsOf(ctx: MessageContext): NonNullable<MessageContext['shells']> {
  return ctx.shells ??= { calls: new Map(), started: new Map(), listed: [] };
}

function shellStart(toolName: string, input: unknown): ShellStart | null {
  const command: unknown = (input as { command?: unknown } | null)?.command;
  if (typeof command !== 'string' || !command) return null;
  return {
    ...(toolName === 'Monitor' ? { shellKind: 'monitor' } : {}),
    command: command.length > SHELL_COMMAND_LEN ? `${command.slice(0, SHELL_COMMAND_LEN)}…` : command,
  };
}

/** Claude Code's running totals by model (the SDK's modelUsage). */
type ClaudeModelUsage = Record<string, {
  contextWindow?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  costUSD?: number;
  canonicalModel?: string;
}>;

/** The context window of the model the main agent is on, from a result's
 *  `modelUsage`. That counts from the query's start, so after a change of
 *  model the old one can lead it for many turns. With no model known, the
 *  entry that did most: helper models (Haiku for titles) are in it too.
 *  Undefined for a model just picked that hasn't replied yet. */
function mainContextWindow(modelUsage: ClaudeModelUsage, model: MessageContext['model']): number | undefined {
  type Entry = ClaudeModelUsage[string];
  const total = (u: Entry) => (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
  const biggest = (entries: Entry[]) => entries.reduce<Entry | undefined>((best, u) => (best && total(best) >= total(u) ? best : u), undefined);
  if (model) {
    const base = baseModelId(model.id);
    const own = modelUsage[model.id] ?? biggest(Object.entries(modelUsage)
      .filter(([key, u]) => baseModelId(key) === base || (!!u.canonicalModel && baseModelId(u.canonicalModel) === base))
      .map(([, u]) => u));
    if (own || model.picked) return own?.contextWindow;
  }
  return biggest(Object.values(modelUsage))?.contextWindow;
}

/** `modelUsage` as running totals: each model's, and all of them together.
 *  Input counts what the model read from cache. Each model is shown under
 *  the id its price was looked up by, which leaves off provider prefixes and
 *  aliases. */
function runningTotals(modelUsage: ClaudeModelUsage): { tokens: TokenCounts; models: RunningModel[] } {
  const models = Object.entries(modelUsage).map(([key, u]) => ({
    key,
    model: u.canonicalModel || key,
    input: (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0),
    output: u.outputTokens ?? 0,
    costUsd: nonNegative(u.costUSD),
  }));
  return {
    tokens: models.reduce((sum, m) => ({ input: sum.input + m.input, output: sum.output + m.output }), { input: 0, output: 0 }),
    models,
  };
}

/** Count `ctx`'s next turn on from these running totals. */
function countFrom(ctx: MessageContext, costUsd: number, modelUsage: ClaudeModelUsage): void {
  const { tokens, models } = runningTotals(modelUsage);
  ctx.start = undefined;
  ctx.cost = new RunningCost(costUsd);
  ctx.tokens = new RunningTokens(tokens);
  ctx.models = new RunningModels(Object.fromEntries(
    models.map((m) => [m.key, { input: m.input, output: m.output, costUsd: m.costUsd }]),
  ));
}

/** What a turn cost, from the running totals it ended on, with those totals.
 *  Both run over the whole query and every model it used, subagents and
 *  compaction included. */
function turnFigures(ctx: MessageContext, totalCostUsd: number | undefined, modelUsage: ClaudeModelUsage | undefined, isError: boolean): TurnFigures {
  const runningCost = typeof totalCostUsd === 'number' && Number.isFinite(totalCostUsd) ? totalCostUsd : undefined;
  const running = modelUsage ? runningTotals(modelUsage) : undefined;
  const { input = 0, output = 0 } = running?.tokens ?? {};
  // A failed start or crash can report zeroed totals, which say nothing
  // about where the conversation was: the next result decides.
  const zeroed = isError && !runningCost && input === 0 && output === 0;
  if (ctx.start && !zeroed) {
    // How much of the totals is this turn's can't be told: count nothing,
    // cost and tokens alike, rather than charge the earlier turns again.
    const { costUsd, tokens, unusable } = ctx.start;
    if (unusable || (runningCost ?? 0) < costUsd || input < tokens.input || output < tokens.output) {
      logger.warn(`[ClaudeCodeAdapter] couldn't tell what the resumed conversation had cost before this turn, so the turn counts as $0 (total now $${runningCost ?? 0}, last known $${costUsd})`);
      countFrom(ctx, runningCost ?? 0, modelUsage ?? {});
    }
    ctx.start = undefined;
  }
  // The session totals are the trackers' rather than the result's, which
  // a failed start or crash can report zeroed: saved as the totals to
  // resume from, those would count the earlier turns again.
  const cost = ctx.cost ?? new RunningCost();
  const tokens = ctx.tokens ?? new RunningTokens();
  const models = ctx.models ?? new RunningModels();
  const turnCostUsd = runningCost !== undefined ? cost.turnCost(runningCost, isError) : undefined;
  const turnTokens = running ? tokens.turnTokens(running.tokens, isError) : undefined;
  const turnModels = models.turnModels(running?.models ?? [], { ...(turnTokens ?? { input: 0, output: 0 }), ...(turnCostUsd !== undefined ? { costUsd: turnCostUsd } : {}) }, isError);
  return {
    ...(turnCostUsd !== undefined ? { totalCostUsd: turnCostUsd, sessionCostUsd: cost.total } : {}),
    ...(turnTokens ? { turnTokens, sessionTokens: tokens.total } : {}),
    ...(running?.models.length ? {
      ...(turnModels.length > 0 ? { models: turnModels } : {}),
      sessionModels: models.totals,
    } : {}),
  };
}

/** The running totals Claude Code has now, as its next result would give
 *  them, or null when it can't say: the SDK marks the call as experimental
 *  and says its name will change. */
async function askTotals(q: Query): Promise<{ costUsd: number; modelUsage: ClaudeModelUsage } | null> {
  const ask = (q as Partial<Query>).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (typeof ask !== 'function') return null;
  // Without skipBehaviors it reads every transcript of the last seven days.
  const session = (await ask.call(q, { skipBehaviors: true }) as Partial<Awaited<ReturnType<typeof ask>>> | undefined)?.session;
  if (!session || !Number.isFinite(session.total_cost_usd) || !isRecord(session.model_usage)) return null;
  return { costUsd: session.total_cost_usd, modelUsage: session.model_usage };
}

/** Strip ANSI escape sequences from provider-authored text before it is
 *  shown in the UI (the SDK warns that decision reasons may carry them). */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

/** Told to the model when a tool call is refused because the turn is being
 *  stopped: the user stopped at a limit, or its agent is being ended. */
export const TURN_STOPPED_REASON = 'This turn is being stopped, by the user or at a limit they set in Grove Bench (spend, tool calls or time). Do not retry.';

/**
 * A Claude Code deny rule that stops its file-editing tools in `root` and
 * below. `Edit` rules "apply to all built-in tools that edit files", and
 * `//path` is a path from the filesystem root; on Windows paths are matched
 * in POSIX form, `C:\Users\alice` as `/c/Users/alice`
 * (https://code.claude.com/docs/en/permissions). Null for a path that isn't
 * absolute, or that holds a character the rule would read as a pattern.
 */
export function editDenyRule(root: string): string | null {
  const drive = /^([A-Za-z]):[\\/]/.exec(root);
  let posix: string;
  if (drive) posix = `/${drive[1].toLowerCase()}/${root.slice(3).replace(/\\/g, '/')}`;
  else if (root.startsWith('/')) posix = root;
  else return null;
  posix = posix.replace(/\/+$/, '');
  // Gitignore syntax: these would match more than the folder (or escape).
  if (posix === '' || /[*?[\]\\]/.test(posix)) return null;
  return `Edit(/${posix}/**)`;
}

/**
 * A PreToolUse hook for Grove's limits (AdapterConfig.beforeToolUse).
 * PreToolUse fires on every tool call, ahead of the permission flow
 * (https://code.claude.com/docs/en/hooks), unlike canUseTool, which only
 * hears about the calls that need asking. Holds the call while a reached
 * limit is put to the user and refuses it if they stop. Returning no
 * decision leaves the call to the normal permission flow.
 */
export function limitHook(beforeToolUse: NonNullable<AdapterConfig['beforeToolUse']>): HookCallback {
  return async (input, toolUseID, { signal }) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const decision = await beforeToolUse({ toolName: input.tool_name, toolUseId: input.tool_use_id || toolUseID || '' }, signal);
    if (decision === 'continue') return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: TURN_STOPPED_REASON,
      },
    };
  };
}

/** A Stop hook that passes on the prompts Claude Code says it still has to
 *  run (claude-schedules.ts). It never holds the turn open. */
function schedulesHook(turnEnding: ScheduleTracker['turnEnding']): HookCallback {
  return (input) => {
    if (input.hook_event_name === 'Stop') turnEnding(input.session_crons);
    return Promise.resolve({});
  };
}

/** The result of a turn that did nothing: as it resumes a conversation,
 *  Claude Code first reports the background commands that ended with the
 *  last process, as a turn of its own that never reaches the model. */
function isEmptyNotificationTurn(message: SDKMessage): boolean {
  return message.type === 'result' && message.subtype === 'success' && !message.is_error
    && message.num_turns === 0 && !message.result && message.origin?.kind === 'task-notification';
}

/**
 * A PreToolUse hook for what Grove refuses whatever the mode: canUseTool
 * isn't asked about the calls Claude Code runs by itself (reads, read-only
 * commands, what the user's Claude settings allow), so a deny rule checked
 * only there wouldn't stop them. It hears subagents' calls too. Claude Code
 * goes ahead when a hook fails, so a check that throws refuses the call.
 * One it can't settle is asked about, through canUseTool, in every mode.
 */
export function refusalHook(check: (toolName: string, input: Record<string, unknown>) => HookVerdict | null): HookCallback {
  return (input) => {
    if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
    let verdict: HookVerdict | null;
    try {
      verdict = check(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>);
    } catch (e) {
      logger.warn(`[ClaudeCodeAdapter] could not check ${input.tool_name} against the tool rules:`, e);
      verdict = { behavior: 'deny', reason: 'Grove Bench could not check this call against its tool rules, so it did not run.' };
    }
    return Promise.resolve(verdict === null ? {} : {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: verdict.behavior, permissionDecisionReason: verdict.reason },
    });
  };
}

/** How long an edit waits for a project the user agreed to, after the time
 *  they have to answer: its worktree is made and its dependencies installed. */
const LINK_SETUP_MINUTES = 15;

/**
 * A PreToolUse hook for edits in the folder of another of the user's projects
 * (AdapterConfig.beforeProjectEdit). A hook, so that it holds for edits Claude
 * Code would run without asking, such as in Auto mode. Claude Code goes ahead
 * when a hook fails or runs out of time, so this refuses the edit first.
 */
export function projectEditHook(check: (toolName: string, input: Record<string, unknown>, toolUseId: string, signal: AbortSignal) => Promise<string | null>, waitMs = (PERMISSION_TIMEOUT_MINUTES + LINK_SETUP_MINUTES) * 60_000): HookCallback {
  return async (input, toolUseID, { signal }) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    let timer: NodeJS.Timeout | undefined;
    let refusal: string | null;
    try {
      refusal = await Promise.race([
        check(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, input.tool_use_id || toolUseID || '', signal),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('This edit is in the folder of another of the user\'s projects, whose worktree for this thread is still being made. Call project_link for it in a while, to hear where that is.'), waitMs);
        }),
      ]);
    } catch (e) {
      logger.warn(`[ClaudeCodeAdapter] could not check whether ${input.tool_name} edits another project:`, e);
      refusal = 'Grove Bench could not check whether this edit is in another of the user\'s projects, so it did not run.';
    } finally {
      clearTimeout(timer);
    }
    return refusal === null ? {} : {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal },
    };
  };
}

type HookVerdict = { behavior: 'deny' | 'ask'; reason: string };

/** Whether Grove applies the mode itself: Edit and Read-safe approve edits
 *  inside the worktree. The SDK's acceptEdits would also run rm, cp, mkdir
 *  and the like there without asking, so the SDK stays in 'default'. */
const approvesEdits = (mode: PermissionMode | undefined): mode is 'acceptEdits' | 'readSafe' => mode === 'acceptEdits' || mode === 'readSafe';

/** Map Grove Bench permission modes to what the SDK understands. Edit and
 *  Read-safe are Grove's own (approvesEdits, and read-only calls in the
 *  permission handler). 'auto' is the SDK's own classifier mode and passes
 *  through. */
export function toSdkPermissionMode(mode: PermissionMode): 'default' | 'plan' | 'auto' {
  return approvesEdits(mode) ? 'default' : mode;
}

/** Translate an SDK-reported mode back to the Grove-level mode for mode_sync
 *  events: while Grove is in Edit or Read-safe, the SDK reports 'default',
 *  and the UI mustn't flip to Ask. Null for a mode Grove doesn't have (the
 *  SDK's bypassPermissions and dontAsk), which the UI has nothing to show
 *  for. */
export function fromSdkSyncMode(mode: PermissionMode, ctx: MessageContext): PermissionMode;
export function fromSdkSyncMode(mode: string, ctx: MessageContext): PermissionMode | null;
export function fromSdkSyncMode(mode: string, ctx: MessageContext): PermissionMode | null {
  if ((mode === 'default' || mode === 'acceptEdits') && approvesEdits(ctx.groveMode)) return ctx.groveMode;
  return isPermissionMode(mode) ? mode : null;
}


/**
 * A user message as the SDK takes it: attached images as content blocks
 * ahead of the text, and a note with the path of every other attached file
 * (PDFs included), which Claude reads with its own tools. An image sent with
 * nothing typed goes without a text block: the API refuses an empty one
 * (the CLI drops one itself today, but this doesn't rely on that).
 */
export function userMessageContent(message: UserMessage): string | Array<Record<string, unknown>> {
  const files = message.files ?? [];
  const note = files.length > 0 ? attachedFilesNote(files) : '';
  const text = [note, message.text].filter((part) => part.trim()).join('\n\n');
  if (!message.images?.length) return text;
  return [
    ...message.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
    ...(text ? [{ type: 'text', text }] : []),
  ];
}

/** The base64 images in a tool result's content: API image blocks (Read on an
 *  image file) or MCP ones (`data` + `mimeType`), in case they arrive unconverted. */
export function toolResultImages(content: unknown[]): ToolImageData[] {
  const images: ToolImageData[] = [];
  for (const c of content) {
    if (!isRecord(c) || c.type !== 'image') continue;
    const source = isRecord(c.source) && c.source.type === 'base64' ? c.source : null;
    const data = source ? source.data : c.data;
    const mediaType = source ? source.media_type : c.mimeType;
    if (typeof data === 'string' && data && isImageMediaType(mediaType)) {
      images.push({ data, mediaType });
    }
  }
  return images;
}

/** How the CLI answers a resume of a conversation it no longer has (its
 *  transcript was deleted or moved), or not at the point to cut it at (a
 *  rewind): an error result, before any init. */
const MISSING_CONVERSATION_RE = /No conversation found with session ID\b|No message found with message\.uuid\b/;

/** The CLI's error for either, when `message` is that result. */
export function missingConversationError(message: SDKMessage): string | null {
  if (message.type !== 'result' || !message.is_error || !('errors' in message)) return null;
  return message.errors.find((e) => MISSING_CONVERSATION_RE.test(e)) ?? null;
}

/** The parentToolUseId field for an event from an SDK message's
 *  parent_tool_use_id, or nothing for the main agent's own messages. */
function subagentTag(parentToolUseId: string | null | undefined): { parentToolUseId?: string } {
  return parentToolUseId ? { parentToolUseId } : {};
}

/**
 * Transform a single SDKMessage into zero or more AgentEvents.
 * This is a pure function (given a context bag) extracted from the former
 * `AgentSessionManager.handleMessage()`.
 */
export function transformMessage(
  message: SDKMessage,
  ctx: MessageContext,
): AdapterEvent[] {
  const events: AdapterEvent[] = [];

  switch (message.type) {
    case 'system': {
      if (message.subtype === 'init') {
        if (message.model) ctx.model = { id: message.model };
        events.push({
          type: 'system_init',
          sessionId: message.session_id,
          model: message.model,
          tools: message.tools,
          agents: message.agents,
          skills: message.skills,
          slashCommands: message.slash_commands,
          mcpServers: message.mcp_servers,
        });
      } else if (message.subtype === 'compact_boundary') {
        const meta = message.compact_metadata ?? {};
        events.push({
          type: 'compact_boundary',
          trigger: meta.trigger ?? 'manual',
          preTokens: meta.pre_tokens ?? 0,
          ...(typeof meta.post_tokens === 'number' ? { postTokens: meta.post_tokens } : {}),
        });
      } else if (message.subtype === 'status') {
        const m = message;
        if (m.status === 'compacting') {
          events.push({ type: 'status', message: 'Compacting thread...' });
        }
        // Older SDKs sent the mode as permission_mode.
        const modeValue = m.permissionMode ?? (m as { permission_mode?: typeof m.permissionMode }).permission_mode;
        if (modeValue) ctx.planning = modeValue === 'plan';
        const mode = modeValue && fromSdkSyncMode(modeValue, ctx);
        if (mode) events.push({ type: 'mode_sync', mode, source: 'sdk' });
      } else if (message.subtype === 'informational') {
        // The CLI's own warnings (e.g. a sandbox that could not start) reach
        // the user; lower levels are transcript-only chatter in the CLI too.
        const m = message as { content?: unknown; level?: unknown };
        if (m.level === 'warning' && typeof m.content === 'string' && m.content.trim()) {
          events.push({ type: 'status', level: 'warning', message: m.content.trim() });
        }
      } else if (message.subtype === 'local_command_output') {
        const content = message.content;
        if (content) {
          events.push({ type: 'status', message: content });
          if (/mode.*plan/i.test(content) || /plan mode/i.test(content)) {
            events.push({ type: 'mode_sync', mode: 'plan', source: 'sdk' });
          } else if (/mode.*code/i.test(content) || /code mode/i.test(content) || /default mode/i.test(content)) {
            events.push({ type: 'mode_sync', mode: 'default', source: 'sdk' });
          } else if (/mode.*accept/i.test(content) || /acceptEdits/i.test(content) || /edit mode/i.test(content)) {
            events.push({ type: 'mode_sync', mode: fromSdkSyncMode('acceptEdits', ctx), source: 'sdk' });
          }
        }
      } else if (message.subtype === 'task_started') {
        const m = message;
        // Ambient tasks (live-update watchers, skip_transcript work) are not
        // activity; the SDK asks hosts to keep them out of activity indicators.
        if (m.ambient) return events;
        events.push({
          type: 'task_started',
          taskId: m.task_id ?? '',
          toolUseId: m.tool_use_id,
          description: m.description ?? '',
          taskType: m.task_type,
          ...(m.is_backgrounded === false ? { foreground: true } : {}),
        });
        const shells = shellsOf(ctx);
        const start = m.tool_use_id ? shells.calls.get(m.tool_use_id) : undefined;
        if (start && m.task_id) {
          shells.started.set(m.task_id, start);
          // The CLI lists a new shell just before it says which call it is.
          if (shells.listed.some((t) => t.taskId === m.task_id)) {
            shells.listed = shells.listed.map((t) => (t.taskId === m.task_id ? { ...start, ...t } : t));
            events.push({ type: 'background_tasks_changed', tasks: shells.listed });
          }
        }
      } else if (message.subtype === 'task_progress') {
        const m = message;
        const usage = m.usage ?? {};
        events.push({
          type: 'task_progress',
          taskId: m.task_id ?? '',
          toolUseId: m.tool_use_id,
          description: m.description ?? '',
          summary: m.summary,
          lastToolName: m.last_tool_name,
          totalTokens: usage.total_tokens ?? 0,
          toolUses: usage.tool_uses ?? 0,
          durationMs: usage.duration_ms ?? 0,
        });
      } else if (message.subtype === 'task_notification') {
        const m = message;
        if (m.ambient) return events;
        // One in the list goes with it: a list from just before can follow.
        if (!ctx.shells?.listed.some((t) => t.taskId === m.task_id)) ctx.shells?.started.delete(m.task_id);
        events.push({
          type: 'task_notification',
          taskId: m.task_id ?? '',
          toolUseId: m.tool_use_id,
          taskStatus: m.status ?? 'completed',
          summary: m.summary ?? '',
          outputFile: m.output_file ?? '',
          totalTokens: m.usage?.total_tokens,
          toolUses: m.usage?.tool_uses,
          durationMs: m.usage?.duration_ms,
        });
      } else if (message.subtype === 'background_tasks_changed') {
        const m = message;
        const tasks = Array.isArray(m.tasks) ? m.tasks : [];
        const shells = shellsOf(ctx);
        for (const { taskId } of shells.listed) if (!tasks.some((t) => t.task_id === taskId)) shells.started.delete(taskId);
        shells.listed = tasks.filter((t) => !t.ambient).map((t) => {
          // Sent by the CLI but not in the SDK's types: what a local_bash
          // task is ('monitor' for the Monitor tool), and whether one of
          // the agent's observers started it.
          const extra = t as { shell_kind?: unknown; observer_owned?: unknown };
          return {
            taskId: t.task_id ?? '',
            taskType: t.task_type,
            ...shells.started.get(t.task_id),
            description: t.description ?? '',
            ...(typeof extra.shell_kind === 'string' && extra.shell_kind ? { shellKind: extra.shell_kind } : {}),
            ...(extra.observer_owned === true ? { observerOwned: true } : {}),
          };
        });
        events.push({ type: 'background_tasks_changed', tasks: shells.listed });
      } else if (message.subtype === 'hook_started') {
        const m = message;
        events.push({
          type: 'hook_event',
          subtype: 'started',
          hookId: m.hook_id ?? '',
          hookName: m.hook_name ?? '',
          hookEvent: m.hook_event ?? '',
        });
      } else if (message.subtype === 'hook_progress') {
        const m = message;
        events.push({
          type: 'hook_event',
          subtype: 'progress',
          hookId: m.hook_id ?? '',
          hookName: m.hook_name ?? '',
          hookEvent: m.hook_event ?? '',
          output: m.output || m.stdout || m.stderr || '',
        });
      } else if (message.subtype === 'hook_response') {
        const m = message;
        events.push({
          type: 'hook_event',
          subtype: 'response',
          hookId: m.hook_id ?? '',
          hookName: m.hook_name ?? '',
          hookEvent: m.hook_event ?? '',
          output: m.output || m.stdout || m.stderr || '',
          outcome: m.outcome ?? 'success',
          exitCode: m.exit_code,
        });
      } else if (message.subtype === 'elicitation_complete') {
        const m = message;
        events.push({
          type: 'elicitation_complete',
          serverName: m.mcp_server_name ?? '',
          elicitationId: m.elicitation_id ?? '',
        });
      } else if (message.subtype === 'files_persisted') {
        const m = message;
        events.push({
          type: 'files_persisted',
          files: (m.files ?? []).map((f) => ({ filename: f.filename, fileId: f.file_id })),
          failed: m.failed ?? [],
        });
      } else if (message.subtype === 'permission_denied') {
        // A tool call denied without a prompt (auto-mode classifier, deny
        // rule, ...). The CLI shows a notification for these; surface the
        // same so a blocked action in auto mode isn't silent.
        const m = message;
        const reason = typeof m.decision_reason === 'string' ? stripAnsi(m.decision_reason).trim() : '';
        const who = m.decision_reason_type === 'classifier' ? 'Auto mode blocked' : 'Blocked';
        events.push({ type: 'status', message: `${who} ${m.tool_name ?? 'a tool call'}${reason ? `: ${reason}` : ''}` });
      } else {
        // Try to extract permission mode from any unhandled system message
        // (none of the SDK's types for them has one).
        const m = message as { permissionMode?: unknown; permission_mode?: unknown; mode?: unknown };
        const modeVal = m.permissionMode ?? m.permission_mode ?? m.mode;
        const mode = typeof modeVal === 'string' && fromSdkSyncMode(modeVal, ctx);
        if (mode) events.push({ type: 'mode_sync', mode, source: 'sdk' });
      }
      break;
    }

    case 'assistant': {
      // The API refused the credentials. The message's text is the CLI's own
      // ("Invalid API key · Fix external API key"), which names nothing in
      // Grove, so say where to fix it instead.
      if ((message as { error?: string }).error === 'authentication_failed') {
        events.push({ type: 'error', message: ctx.authErrorMessage ?? CLAUDE_AUTH_ERROR_MESSAGE, auth: true, keyRejected: true });
        break;
      }
      // A subagent's messages carry the id of the Agent call that started it.
      // Tagged with it, they go to that subagent's own thread instead of
      // reading as the main agent's reply.
      const subagent = subagentTag(message.parent_tool_use_id);
      // The API turned the prompt away at a limit: the text is the CLI's own.
      const limitNotice = (message as { error?: string }).error === 'rate_limit' ? { limitNotice: true as const } : {};
      const content = message.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'text') {
            events.push({ type: 'assistant_text', text: block.text, uuid: message.uuid, ...subagent, ...limitNotice });
          } else if (block.type === 'tool_use') {
            ctx.toolUseMap.set(block.id, block.name);
            const shell = shellStart(block.name, block.input);
            if (shell) {
              const { calls } = shellsOf(ctx);
              calls.set(block.id, shell);
              if (calls.size > SHELL_CALLS_KEPT) calls.delete(calls.keys().next().value!);
            }
            events.push({
              type: 'assistant_tool_use',
              toolName: block.name,
              toolInput: block.input,
              toolUseId: block.id,
              uuid: message.uuid,
              toolCategory: categoryForView(claudeToolView(block.name, block.input)),
              ...subagent,
            });
          } else if (block.type === 'thinking') {
            events.push({
              type: 'thinking',
              thinking: block.thinking || '',
              uuid: message.uuid,
              ...subagent,
            });
          }
        }
      }
      // Only track token usage from the main conversation — subagent messages
      // carry a parent_tool_use_id and would cause the status-bar values to
      // fluctuate wildly as their smaller contexts overwrite the main context size.
      const usage = message.message?.usage;
      if (!subagent.parentToolUseId) {
        // Kept when it's the same model: a reply leaves out the "[1m]". The
        // CLI's own messages name no model ("<synthetic>").
        const id = message.message?.model;
        if (id && !id.startsWith('<') && !ctx.model?.picked && (!ctx.model || baseModelId(ctx.model.id) !== baseModelId(id))) ctx.model = { id };
      }
      if (usage && !subagent.parentToolUseId) {
        events.push({
          type: 'usage',
          inputTokens: usage.input_tokens ?? 0,
          outputTokens: usage.output_tokens ?? 0,
          // The API sends null for none; the renderer reads both as 0.
          cacheReadTokens: usage.cache_read_input_tokens ?? undefined,
          cacheCreationTokens: usage.cache_creation_input_tokens ?? undefined,
        });
      }
      break;
    }

    case 'user': {
      const content = message.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_result') {
            const resultContent = Array.isArray(block.content)
              ? block.content.map((c) => ('text' in c ? c.text : '') || '').join('')
              : typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
            const imageData = Array.isArray(block.content) ? toolResultImages(block.content) : [];
            events.push({
              type: 'tool_result',
              toolUseId: block.tool_use_id,
              content: resultContent,
              isError: block.is_error,
              ...(imageData.length > 0 && { imageData }),
              ...subagentTag(message.parent_tool_use_id),
            });
          }
        }
      }
      break;
    }

    case 'result': {
      const modelUsage = message.modelUsage as ClaudeModelUsage | undefined;
      const contextWindow = modelUsage && mainContextWindow(modelUsage, ctx.model);
      if (ctx.model?.picked) ctx.model = { id: ctx.model.id };
      events.push({
        type: 'result',
        subtype: message.subtype,
        result: 'result' in message ? message.result : undefined,
        structured_output: 'structured_output' in message ? message.structured_output : undefined,
        ...turnFigures(ctx, message.total_cost_usd, modelUsage, message.is_error),
        durationMs: message.duration_ms,
        isError: message.is_error,
        errors: 'errors' in message ? message.errors : undefined,
        contextWindow,
      });
      break;
    }

    case 'tool_progress': {
      const m = message;
      events.push({
        type: 'tool_progress',
        toolName: m.tool_name ?? '',
        // A heartbeat has an id of its own, and the call's as its parent.
        toolUseId: (m.heartbeat ? m.parent_tool_use_id : undefined) ?? m.tool_use_id ?? '',
        elapsedSeconds: m.elapsed_time_seconds ?? 0,
      });
      break;
    }

    case 'stream_event': {
      // The live stream and activity are the main agent's. A subagent's text
      // arrives whole as an assistant message; its deltas would run into the
      // main agent's reply.
      if (message.parent_tool_use_id) break;
      const event = message.event;
      if (event.type === 'content_block_delta') {
        const delta = event.delta;
        if (delta?.type === 'text_delta' && delta.text) {
          events.push({ type: 'partial_text', text: delta.text });
        } else if (delta?.type === 'thinking_delta' && delta.thinking) {
          events.push({ type: 'partial_thinking', text: delta.thinking });
        }
      } else if (event.type === 'content_block_start') {
        const block = event.content_block;
        if (block?.type === 'thinking') {
          events.push({ type: 'activity', activity: 'thinking' });
        } else if (block?.type === 'text') {
          events.push({ type: 'activity', activity: 'generating' });
        } else if (block?.type === 'tool_use') {
          events.push({ type: 'activity', activity: 'tool_starting', toolName: block.name });
        }
      } else if (event.type === 'message_start') {
        events.push({ type: 'activity', activity: 'generating' });
      }
      break;
    }

    case 'auth_status': {
      const m = message;
      events.push({
        type: 'auth_status',
        isAuthenticating: m.isAuthenticating ?? false,
        output: m.output ?? [],
        authError: m.error,
      });
      break;
    }

    case 'tool_use_summary': {
      const m = message;
      events.push({
        type: 'tool_use_summary',
        summary: m.summary ?? '',
        toolUseIds: m.preceding_tool_use_ids ?? [],
      });
      break;
    }

    case 'rate_limit_event': {
      const m = message;
      const info = m.rate_limit_info ?? {};
      // Older SDKs sent these two in snake_case.
      const legacy = info as { resets_at?: number; rate_limit_type?: typeof info.rateLimitType };
      // Past the plan's limit, requests go on when extra usage covers them.
      const extraUsage = info.isUsingOverage === true || info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning';
      events.push({
        type: 'rate_limit',
        status: info.status ?? 'allowed',
        resetsAt: legacy.resets_at ?? info.resetsAt,
        utilization: info.utilization,
        rateLimitType: legacy.rate_limit_type ?? info.rateLimitType,
        ...(extraUsage ? { extraUsage: true } : {}),
      });
      break;
    }

    case 'conversation_reset': {
      // /clear starts the running totals again
      // (https://code.claude.com/docs/en/agent-sdk/cost-tracking). A turn
      // can read more than the whole conversation before it, so the drop
      // RunningCost looks for may not come. Other resets aren't documented
      // to start them again, so those are left to that check.
      if (message.trigger === 'clear') {
        ctx.start = undefined;
        ctx.cost = new RunningCost();
        ctx.tokens = new RunningTokens();
        ctx.models = new RunningModels();
        events.push({ type: 'conversation_cleared' });
      }
      break;
    }

    case 'prompt_suggestion': {
      const m = message;
      events.push({
        type: 'prompt_suggestion',
        suggestion: m.suggestion ?? '',
      });
      break;
    }

    default:
      break;
  }

  return events;
}

// ─── 1M context window ───

/** SDK beta flag that unlocks the 1M-token context window for capable models. */
export const CONTEXT_1M_BETA = 'context-1m-2025-08-07';

/**
 * Whether to send CONTEXT_1M_BETA when starting `model`. This only decides the
 * request; the context size Grove shows comes from the turn's usage and
 * models.dev (see getModels).
 *
 * In the bundled CLI's model table, Opus 4.7+, Sonnet 5 and Fable have 1M
 * natively, while Sonnet 4.x and Opus 4.6 reach 1M only with this beta. The
 * CLI adds the SDK's betas to every request without checking the model, so
 * Haiku is left out rather than sent a beta it may not accept. When the model
 * is unset the SDK uses its own default (a 1M-capable model), so we opt in.
 */
export function supportsLargeContext(model: string | null | undefined): boolean {
  if (!model) return true;
  return !/haiku/i.test(model);
}

/**
 * Thinking level → max thinking tokens for the Claude SDK's runtime control
 * (`setMaxThinkingTokens`). 0 disables thinking; null clears the limit
 * (provider default/maximum — which on adaptive-capable models means the
 * model decides when and how much to think, so 'adaptive' also maps to null).
 * The low/medium budgets mirror Claude Code's own "think" / "megathink" tiers.
 */
export const THINKING_LEVEL_TOKENS: Record<ThinkingLevel, number | null> = {
  off: 0,
  low: 4_000,
  medium: 10_000,
  high: null,
  adaptive: null,
};

/**
 * How thinking text is returned: a readable summary, or none. Opus 4.7+,
 * Opus 5/5.5, Fable 5/5.1/5.2 and Sonnet 5/5.5 default to 'omitted' (thinking
 * blocks with empty text), and Claude Code doesn't ask for anything else in
 * SDK mode, so we always send one. Claude Code drops the field for models
 * that don't take it (Haiku 4.5, Claude 3).
 */
export type ThinkingDisplay = 'summarized' | 'omitted';

/** The display the showThinkingSummaries setting asks for (unset = on). */
export function thinkingDisplayFor(summaries: boolean | undefined): ThinkingDisplay {
  return summaries === false ? 'omitted' : 'summarized';
}

type ThinkingConfig =
  | { type: 'adaptive'; display: ThinkingDisplay }
  | { type: 'disabled' }
  | { type: 'enabled'; budgetTokens: number; display: ThinkingDisplay };

/**
 * Thinking level → the SDK's query-start `thinking` config, which (unlike the
 * deprecated runtime token control) can express adaptive thinking explicitly.
 * Returns null for 'high' (and unset) so the provider default applies.
 */
export function thinkingConfigFor(
  level: ThinkingLevel | null | undefined,
  display: ThinkingDisplay = 'summarized',
): ThinkingConfig | null {
  if (!level || level === 'high') return null;
  if (level === 'adaptive') return { type: 'adaptive', display };
  if (level === 'off') return { type: 'disabled' };
  return { type: 'enabled', budgetTokens: THINKING_LEVEL_TOKENS[level]!, display };
}

// ─── Session controls ───

/** Claude's effort levels, lowest first (the SDK's `EffortLevel`). */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** What a model accepts for thinking and effort. */
export interface ClaudeModelCaps {
  /** Effort levels offered, lowest first; empty = no effort parameter. */
  effortLevels: readonly EffortLevel[];
  /** Adaptive thinking (the model decides when and how much to think). */
  adaptiveThinking: boolean;
  /** Thinking can be switched off. Fable 5/5.1/5.2, Opus 5.5 and Sonnet 5.5
   *  reject it, and Claude Code keeps thinking on for them regardless of what
   *  is sent. */
  thinkingOff: boolean;
}

/**
 * Models that reject turning thinking off, matched by prefix, so
 * 'claude-fable-5' also covers Fable 5.1 and 5.2. The SDK's model rows don't
 * say this, so it is the one model fact Grove still keeps itself. Opus 5.6 and
 * Sonnet 5.6 have no way to turn thinking off. Sonnet 5.5 answers thinking:
 * disabled with a 400 (its way to turn thinking off, between_tools, isn't one
 * Grove sends). Haiku 5.5 is not here: it takes disabled at effort high or
 * below.
 */
const THINKING_ALWAYS_ON = ['claude-fable-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6'];

/**
 * A model the SDK has never described to Grove: a custom id, or any model
 * before the first read. (One it stops listing keeps its description, see
 * LearnedModel.retired.) Nothing is offered or
 * sent (no effort, no thinking setting), so Claude Code uses the model's own
 * defaults rather than Grove guessing, say, adaptive thinking for a Haiku
 * that only takes fixed budgets. `thinkingOff` false here means no Thinking
 * control, as for the models that can't turn it off.
 */
const UNDESCRIBED_CAPS: ClaudeModelCaps = { effortLevels: [], adaptiveThinking: false, thinkingOff: false };

/**
 * Capabilities for `model`. `learned` is what the SDK reported for it (see
 * modelsFromSdk), which gives its effort levels and adaptive thinking. With
 * no model (Claude Code picks its own default) everything is offered and
 * Claude Code downgrades what the model can't take; a model the SDK hasn't
 * described gets nothing (UNDESCRIBED_CAPS).
 */
export function claudeModelCaps(model: string | null | undefined, learned?: LearnedModel): ClaudeModelCaps {
  if (model && !learned) return UNDESCRIBED_CAPS;
  return {
    effortLevels: learned ? EFFORT_LEVELS.filter((l) => learned.effortLevels.includes(l)) : EFFORT_LEVELS,
    adaptiveThinking: learned ? learned.adaptiveThinking : true,
    thinkingOff: !model || !THINKING_ALWAYS_ON.some((prefix) => model.startsWith(prefix)),
  };
}

/**
 * Fast mode (faster output, same model), where the SDK says the model has it.
 * With no model it is offered, as effort is; a model the SDK hasn't
 * described doesn't get it.
 */
export function supportsFastMode(model: string | null | undefined, learned?: LearnedModel): boolean {
  return learned ? learned.fastMode : !model;
}

const PERMISSION_MODE_OPTIONS: ControlOption[] = [
  { value: 'default', label: 'Ask', tone: 'info', description: 'Check with you before each edit or command (reading files and read-only commands run freely)' },
  { value: 'plan', label: 'Plan', tone: 'warning', description: 'Explore and plan without editing files' },
  { value: 'acceptEdits', label: 'Edit', tone: 'accent', description: 'Auto-accept file edits inside the worktree; commands still ask' },
  { value: 'auto', label: 'Auto', tone: 'highlight', description: "Claude's classifier approves or blocks each action instead of asking" },
  // Grove's own mode, listed after Claude's so the divider shows it isn't one
  // of the CLI's.
  { value: 'readSafe', label: 'Read-safe', tone: 'success', group: 'Grove Bench', description: 'Auto-accept edits and read-only commands; everything else asks. Uses an OS sandbox where one can start' },
];

/**
 * Auto mode (a classifier model reviews actions instead of prompting), where
 * the SDK says the model has it. With no model it is offered, as effort is; a
 * model the SDK hasn't described doesn't get it.
 */
export function supportsAutoMode(model: string | null | undefined, learned?: LearnedModel): boolean {
  return learned ? learned.autoMode : !model;
}

// Labels are shown under a "Thinking" heading and in the status-bar subtitle,
// so they carry no prefix.
const THINKING_OPTIONS: Record<ThinkingLevel, ControlOption> = {
  off: { value: 'off', label: 'Off', tone: 'muted', description: 'No extended thinking' },
  low: { value: 'low', label: 'Low', tone: 'accent-soft', description: 'Brief reasoning on hard steps' },
  medium: { value: 'medium', label: 'Medium', tone: 'accent-soft', description: 'Moderate reasoning budget' },
  high: { value: 'high', label: 'High', tone: 'accent', description: 'Provider default / maximum reasoning' },
  adaptive: { value: 'adaptive', label: 'On', tone: 'accent', description: 'Model decides when and how much to think; Effort sets how much' },
};

/** The effort control's value for the model's own default effort. Grove
 *  sends no effort and clears the session's, at a thread's start (before its
 *  first message) and when picked mid-thread, so Default means the same in
 *  both. An effort saved in Claude Code's own settings doesn't apply, as it
 *  didn't before Default existed (Grove always sent a level then). */
export const DEFAULT_EFFORT = 'default';

const DEFAULT_EFFORT_OPTION: ControlOption = {
  value: DEFAULT_EFFORT, label: 'Default', tone: 'neutral', description: "The model's own default effort",
};

const EFFORT_OPTIONS: Record<EffortLevel, ControlOption> = {
  low: { value: 'low', label: 'Low', tone: 'muted', description: 'Fastest and cheapest; brief reasoning' },
  medium: { value: 'medium', label: 'Medium', tone: 'accent-soft', description: 'Balanced speed and depth' },
  high: { value: 'high', label: 'High', tone: 'accent', description: 'Deep reasoning' },
  xhigh: { value: 'xhigh', label: 'Extra', tone: 'accent', description: 'Deeper than High; suits long coding and agentic work' },
  max: { value: 'max', label: 'Max', tone: 'highlight', description: 'Uncapped reasoning; slow and token-hungry, for the hardest tasks' },
};

const SPEED_OPTIONS: ControlOption[] = [
  { value: 'standard', label: 'Standard', tone: 'neutral', description: 'Normal output speed' },
  { value: 'fast', label: 'Fast', tone: 'highlight', description: 'Faster output on the same model' },
];

/**
 * Thinking options for a model. Adaptive models are On/Off (effort sets the
 * depth, and Claude Code ignores fixed budgets for them). Haiku keeps fixed
 * budgets because it has no effort parameter. Models that can't turn
 * thinking off get no Thinking control at all.
 */
function thinkingOptionsFor(caps: ClaudeModelCaps): { options: ControlOption[]; default: ThinkingLevel } | null {
  if (!caps.thinkingOff) return null;
  if (caps.adaptiveThinking) {
    return { options: [THINKING_OPTIONS.off, THINKING_OPTIONS.adaptive], default: 'adaptive' };
  }
  return {
    options: THINKING_LEVELS.filter((l) => l !== 'adaptive').map((l) => THINKING_OPTIONS[l]),
    default: 'high',
  };
}

/** Controls the Claude Code adapter exposes for `model`, given what the SDK
 *  reported for it when known. Pure so it can be unit-tested without an SDK. */
export function claudeControlsFor(model?: string | null, learned?: LearnedModel): ControlDescriptor[] {
  const caps = claudeModelCaps(model, learned);
  const modeOptions = PERMISSION_MODE_OPTIONS
    .filter((o) => o.value !== 'auto' || supportsAutoMode(model, learned));
  const controls: ControlDescriptor[] = [
    { id: CONTROL_IDS.permissionMode, label: 'Mode', options: modeOptions, default: 'default' },
  ];
  if (caps.effortLevels.length > 0) {
    controls.push({
      id: CONTROL_IDS.effort,
      label: 'Effort',
      options: [DEFAULT_EFFORT_OPTION, ...caps.effortLevels.map((l) => EFFORT_OPTIONS[l])],
      default: DEFAULT_EFFORT,
    });
  }
  const thinking = thinkingOptionsFor(caps);
  if (thinking) {
    controls.push({ id: CONTROL_IDS.thinking, label: 'Thinking', options: thinking.options, default: thinking.default });
  }
  if (supportsFastMode(model, learned)) {
    controls.push({ id: CONTROL_IDS.speed, label: 'Speed', options: SPEED_OPTIONS, default: 'standard' });
  }
  return controls;
}

/**
 * The query-start `thinking` and `effort` options for recorded control values.
 * Models that reject disabled thinking get no Thinking control, so a stale
 * recorded value (e.g. 'off' carried over from another model) is not sent;
 * they always think adaptively, and we send that only to set the display.
 */
export function reasoningOptionsFor(
  model: string | null | undefined,
  controls: Record<string, string> | null | undefined,
  learned?: LearnedModel,
  display: ThinkingDisplay = 'summarized',
): { thinking: ReturnType<typeof thinkingConfigFor>; effort: EffortLevel | undefined } {
  const caps = claudeModelCaps(model, learned);
  const thinking = caps.thinkingOff
    ? thinkingConfigFor(controls?.[CONTROL_IDS.thinking] as ThinkingLevel | undefined, display)
    : caps.adaptiveThinking ? thinkingConfigFor('adaptive', display) : null;
  return { thinking, effort: effortFor(model, controls?.[CONTROL_IDS.effort], learned) };
}

/** A recorded effort value the model accepts, else undefined (send nothing). */
export function effortFor(model: string | null | undefined, value: string | undefined, learned?: LearnedModel): EffortLevel | undefined {
  const levels = claudeModelCaps(model, learned).effortLevels;
  return levels.includes(value as EffortLevel) ? (value as EffortLevel) : undefined;
}

// ─── Model catalog ───

type SdkModelInfo = import('@anthropic-ai/claude-agent-sdk').ModelInfo;

/** A model as reported by the SDK, with the capabilities it declares. */
export interface LearnedModel {
  /** The concrete model id (the SDK row's resolvedModel). */
  id: string;
  /** e.g. "Opus 5.5". */
  label: string;
  /** The SDK's alias for the row ("opus", "haiku"), when it had one. */
  alias?: string;
  effortLevels: EffortLevel[];
  adaptiveThinking: boolean;
  fastMode: boolean;
  autoMode: boolean;
  /** The context window a turn on this model last reported (modelUsage).
   *  The SDK's model rows don't give it. */
  contextWindow?: number;
  /** The SDK listed it once and no longer does (a newer model took its
   *  alias). It isn't offered, but threads still on it keep its controls. */
  retired?: true;
}

const learnedModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  alias: z.string().optional(),
  effortLevels: z.array(z.enum(EFFORT_LEVELS)),
  adaptiveThinking: z.boolean(),
  fastMode: z.boolean(),
  autoMode: z.boolean(),
  contextWindow: z.number().int().positive().optional(),
  retired: z.literal(true).optional(),
});

/** The family new conversations start on when the user hasn't picked a model:
 *  Opus, as before the list came from the SDK. Its row is listed first. */
const DEFAULT_ALIAS = 'opus';
/** The family background tasks use unless the user picks another model.
 *  Sent as the alias itself until the SDK's list says which model it is:
 *  Claude Code resolves it. */
const BACKGROUND_ALIAS = 'haiku';

/** The models.dev provider Claude's model ids belong to, for context sizes. */
const MODELS_DEV_PROVIDER = 'anthropic';

/** How long the launch-time model list read may take before it gives up. */
const MODEL_LIST_TIMEOUT_MS = 30_000;

/** How long a thread's first message waits for Default effort to be applied
 *  (start) before it goes anyway. */
const EFFORT_RESET_TIMEOUT_MS = 15_000;

/** The same for what a resumed conversation had cost (askStartingTotals). */
const STARTING_TOTALS_TIMEOUT_MS = 15_000;

/** How long ending the agent waits to hear what its last turn cost. */
const UNREPORTED_USAGE_TIMEOUT_MS = 1_000;

/** The 1M context Grove asks for with CONTEXT_1M_BETA. */
const LARGE_CONTEXT_WINDOW = 1_000_000;

/**
 * Turn the SDK's model rows (`Query.supportedModels()`) into Grove's list.
 * The SDK lists aliases ("opus", "sonnet", "haiku") with the concrete model
 * each resolves to; Grove keeps the concrete id so saved choices and
 * conversation models keep matching. The "default" row (the account's
 * recommended model) repeats another row and is skipped: Grove has its own
 * Default entry. A boolean the SDK omits means the model lacks it (Haiku's
 * row carries none of them).
 */
export function modelsFromSdk(rows: readonly SdkModelInfo[]): LearnedModel[] {
  const seen = new Set<string>();
  const models: LearnedModel[] = [];
  for (const row of rows) {
    if (row.value === 'default') continue;
    const id = row.resolvedModel || row.value;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    // "Opus 5.5 · Best for everyday, complex tasks" names the version; the
    // display name is only the family ("Opus").
    const version = row.description?.includes(' · ') ? row.description.split(' · ')[0].trim() : '';
    models.push({
      id,
      label: version || row.displayName || id,
      ...(row.value !== id ? { alias: row.value } : {}),
      effortLevels: row.supportsEffort ? (row.supportedEffortLevels ?? [...EFFORT_LEVELS]) : [],
      adaptiveThinking: row.supportsAdaptiveThinking === true,
      fastMode: row.supportsFastMode === true,
      autoMode: row.supportsAutoMode === true,
    });
  }
  const preferred = models.findIndex((m) => m.alias === DEFAULT_ALIAS);
  if (preferred > 0) models.unshift(...models.splice(preferred, 1));
  return models;
}

/** A cached list from app-state, or null when absent or malformed. */
export function parseLearnedModels(raw: unknown): LearnedModel[] | null {
  const parsed = z.array(learnedModelSchema).safeParse(raw);
  return parsed.success && parsed.data.length > 0 ? parsed.data : null;
}

/** The entry in `models` for `model`, matching dated or suffixed ids
 *  ("claude-opus-5-5-<date>", "[1m]") by the longest id they start with, so
 *  "claude-opus-5-5" never reads as "claude-opus-5". */
function matchLearned(models: readonly LearnedModel[], model: string | null | undefined): LearnedModel | undefined {
  if (!model) return undefined;
  return models
    .filter((m) => model.startsWith(m.id))
    .sort((a, b) => b.id.length - a.id.length)[0];
}

/** A model id without its date ("-20251001") or context suffix ("[1m]"). */
function baseModelId(id: string): string {
  return id.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
}

/** The known model a turn's usage entry is for: by its key (the id the turn
 *  sent), else its canonical (pricing) id, which drops the date. Ids are
 *  compared whole, without date or suffix, so a model missing from the list
 *  never takes the window of one whose id it starts with. */
function usageModel(models: readonly LearnedModel[], key: string, canonical?: string): LearnedModel | undefined {
  for (const id of [key, canonical]) {
    if (!id) continue;
    const base = baseModelId(id);
    const hit = models.find((m) => m.id === id) ?? models.find((m) => baseModelId(m.id) === base);
    if (hit) return hit;
  }
  return undefined;
}

/** `source`, read only once `gate` settles: a query's messages wait for
 *  settings that must apply before its first turn. */
async function* afterGate<T>(source: AsyncIterable<T>, gate: Promise<void>): AsyncGenerator<T> {
  await gate;
  yield* source;
}

/** A prompt stream that sends nothing and ends when `signal` aborts, for a
 *  query opened only to ask the CLI something (refreshModels). */
function idlePrompt(signal: AbortSignal): AsyncIterable<SDKUserMessage> {
  const inputStream = new ReadableStream<SDKUserMessage>({
    start(controller) {
      if (signal.aborted) controller.close();
      else signal.addEventListener('abort', () => controller.close(), { once: true });
    },
  });
  return readableStreamToAsyncIterable(inputStream);
}

/** Where the adapter keeps its learned list between launches. */
export interface ModelCatalogStore {
  load(adapterId: string): unknown;
  save(adapterId: string, models: LearnedModel[]): void;
}

const appStateModelStore: ModelCatalogStore = {
  load: (adapterId) => loadModelCatalog(adapterId),
  save: (adapterId, models) => saveModelCatalog(adapterId, models),
};

// ─── Plan usage ───

interface ClaudeUsageWindow { utilization: number | null; resets_at: string | null }

/** Shape of the SDK's experimental `/usage` control response (the parts we read). */
export interface ClaudeUsageResponse {
  subscription_type?: string | null;
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: ClaudeUsageWindow | null;
    seven_day?: ClaudeUsageWindow | null;
    seven_day_opus?: ClaudeUsageWindow | null;
    seven_day_sonnet?: ClaudeUsageWindow | null;
    model_scoped?: Array<ClaudeUsageWindow & { display_name: string }>;
    extra_usage?: (ClaudeUsageWindow & { is_enabled: boolean }) | null;
  } | null;
}

/**
 * Map the SDK's `/usage` response to the neutral ProviderUsage shape. SDK
 * utilization is a 0–100 percentage and resets are ISO strings; the neutral
 * shape uses 0–1 fractions and epoch seconds (matching rate_limit events).
 * Windows without a utilization value are dropped. Null when there is a plan
 * but its figures couldn't be read just now: that says nothing new.
 */
export function mapClaudeUsage(res: ClaudeUsageResponse | null | undefined, now = Date.now()): ProviderUsage | null {
  const plan = res?.subscription_type ?? null;
  const rl = res?.rate_limits;
  if (res?.rate_limits_available && !rl) return null;
  if (!res?.rate_limits_available || !rl) return { available: false, plan, windows: [], fetchedAt: now };

  const windows: UsageWindow[] = [];
  const push = (id: string, label: string, w: ClaudeUsageWindow | null | undefined) => {
    if (!w || w.utilization === null || w.utilization === undefined || Number.isNaN(w.utilization)) return;
    const resets = w.resets_at ? Date.parse(w.resets_at) : NaN;
    windows.push({
      id,
      label,
      utilization: Math.max(0, Math.min(1, w.utilization / 100)),
      ...(Number.isNaN(resets) ? {} : { resetsAt: Math.round(resets / 1000) }),
    });
  };
  push('five_hour', '5-hour', rl.five_hour);
  push('seven_day', 'Weekly', rl.seven_day);
  push('seven_day_opus', 'Weekly · Opus', rl.seven_day_opus);
  push('seven_day_sonnet', 'Weekly · Sonnet', rl.seven_day_sonnet);
  for (const m of rl.model_scoped ?? []) push(`model:${m.display_name}`, `Weekly · ${m.display_name}`, m);
  if (rl.extra_usage?.is_enabled) push('extra_usage', 'Extra usage', rl.extra_usage);
  return { available: true, plan, windows, fetchedAt: now };
}

// ─── MCP config CLI helpers ───

/** Server names `claude mcp add` accepts (it is stricter than Grove's own
 *  shell-safety check, validateMcpName). */
const CLAUDE_MCP_NAME_PATTERN = '^[A-Za-z0-9_-]+$';

/** What Grove can offer for Claude Code's MCP servers, and how to word it. */
export const CLAUDE_MCP_SUPPORT: McpSupport = {
  controls: { list: true, reconnect: true, toggle: true, signIn: true, contextCost: true },
  // The CLI saves a disconnect to disabledMcpServers for the project (keyed by
  // the main repo root, so every worktree shares it), not just this conversation.
  disconnectHint: 'Disconnect this server in this project. New threads here also start without it until you connect it again.',
  config: {
    scopes: [
      { value: 'user', label: 'User', description: 'Available in all projects on this machine' },
      { value: 'project', label: 'Project', description: 'Shared with the team via .mcp.json in the project folder. Threads in a worktree get it once that file is committed and on their branch, new ones in the project folder itself at once' },
      { value: 'local', label: 'Local', description: 'Only this machine, only the chosen project' },
    ],
    namePattern: CLAUDE_MCP_NAME_PATTERN,
    nameRule: 'Server names can only contain letters, numbers, hyphens and underscores',
    approvalHint: "From this project's .mcp.json. Grove Bench can't check it until you approve it. Threads connect it once you say to use the project's settings. Only approve servers you trust: they run on your machine.",
  },
};

/**
 * Spot servers that `claude mcp list` shows but `claude mcp remove` can't
 * remove, by the names the CLI gives them: `plugin:<plugin>:<server>` for a
 * plugin's servers and `claude.ai <Name>` for claude.ai connectors.
 */
export function mcpServerManager(name: string): McpServerManager | undefined {
  const plugin = name.match(/^plugin:([^:]+):./)?.[1];
  if (plugin) {
    return { label: `${plugin} plugin`, hint: 'To turn it off, disable or uninstall the plugin in the Plugins tab.' };
  }
  if (name.startsWith('claude.ai ')) {
    return { label: 'claude.ai', hint: 'To turn it off, manage your connectors on claude.ai.' };
  }
  return undefined;
}

/** A short label for where a live server comes from. The CLI's `source` is
 *  trusted over the name: sdk (a server Grove registers, e.g. its memory
 *  tools), plugin, or a config scope such as user, project or claudeai. */
export function claudeMcpOrigin(s: { source?: string; scope?: string }): string | undefined {
  const origin = s.source ?? s.scope;
  if (!origin) return undefined;
  if (origin === 'sdk') return 'Grove Bench';
  if (origin === 'claudeai') return 'claude.ai';
  return origin;
}

/**
 * The server part of an MCP tool name (`mcp__<key>__<tool>`), which is how
 * context usage reports a tool's server. Mirrors the CLI's normalization:
 * anything outside `[A-Za-z0-9_-]` becomes `_`, and claude.ai connector names
 * also collapse and trim underscores.
 */
export function mcpToolServerKey(name: string): string {
  const key = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  return name.startsWith('claude.ai ') ? key.replace(/_+/g, '_').replace(/^_|_$/g, '') : key;
}

/**
 * Sum context usage's per-tool token counts by server. Tools the CLI defers
 * until the agent searches for them (`isLoaded: false`) don't sit in the
 * context window, so they count separately. Keys that match no known server
 * keep the normalized key as the name.
 */
export function mcpContextCostByServer(
  tools: ReadonlyArray<{ serverName: string; tokens: number; isLoaded?: boolean }>,
  serverNames: readonly string[],
): McpServerContextCost[] {
  const nameByKey = new Map(serverNames.map((n) => [mcpToolServerKey(n), n]));
  const costs = new Map<string, McpServerContextCost>();
  for (const tool of tools) {
    const serverName = nameByKey.get(tool.serverName) ?? tool.serverName;
    const cost = costs.get(serverName) ?? { serverName, tokens: 0, deferredTokens: 0 };
    if (tool.isLoaded === false) cost.deferredTokens += tool.tokens;
    else cost.tokens += tool.tokens;
    costs.set(serverName, cost);
  }
  return [...costs.values()];
}

/** Map the SDK's elicitation request to the neutral shape. The SDK leaves
 *  `mode` unset for plain form requests. */
export function toMcpElicitationRequest(r: SdkElicitationRequest): McpElicitationRequest {
  return {
    serverName: r.serverName,
    message: r.message,
    mode: r.mode === 'url' ? 'url' : 'form',
    ...(r.url ? { url: r.url } : {}),
    ...(r.requestedSchema ? { requestedSchema: r.requestedSchema } : {}),
    ...(r.title ? { title: r.title } : {}),
  };
}

/** Settings keys that record which .mcp.json servers the user approved or
 *  rejected (the CLI's approval prompt writes them to settings.local.json). */
const MCPJSON_APPROVAL_KEYS = ['enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers'] as const;

/** The .mcp.json approval keys present in a settings object. */
export function mcpjsonApprovalsFrom(settings: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of MCPJSON_APPROVAL_KEYS) {
    if (settings[key] !== undefined) out[key] = settings[key];
  }
  return out;
}

/** Settings with `name` approved: added to enabledMcpjsonServers and taken
 *  out of disabledMcpjsonServers, as the CLI's own prompt does. */
export function withMcpjsonApproval(settings: Record<string, unknown>, name: string): Record<string, unknown> {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const enabled = list(settings.enabledMcpjsonServers);
  const disabled = list(settings.disabledMcpjsonServers).filter((n) => n !== name);
  const next: Record<string, unknown> = {
    ...settings,
    enabledMcpjsonServers: enabled.includes(name) ? enabled : [...enabled, name],
  };
  if (disabled.length > 0) next.disabledMcpjsonServers = disabled;
  else delete next.disabledMcpjsonServers;
  return next;
}

/** Deny rules Grove used to write into each worktree. They blocked nothing
 *  outside it, and Claude Code read `Read(../../**)` as covering the worktree
 *  itself, so Grep and Glob searches there found no files. */
const LEGACY_WORKTREE_DENY_RULES: readonly unknown[] = ['Read(../../**)', 'Edit(../../**)'];

/** Settings without Grove's old worktree deny rules, or null when it has none
 *  of them. Other deny rules and keys stay as they are. */
export function withoutLegacyDenyRules(settings: Record<string, unknown>): Record<string, unknown> | null {
  const permissions = settings.permissions;
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return null;
  const { deny, ...rest } = permissions as Record<string, unknown>;
  if (!Array.isArray(deny) || !deny.some((r) => LEGACY_WORKTREE_DENY_RULES.includes(r))) return null;
  const kept = deny.filter((r) => !LEGACY_WORKTREE_DENY_RULES.includes(r));
  const nextPermissions = kept.length > 0 ? { ...rest, deny: kept } : rest;
  const next: Record<string, unknown> = { ...settings, permissions: nextPermissions };
  if (Object.keys(nextPermissions).length === 0) delete next.permissions;
  return next;
}

/** Read a JSON settings file. A missing file reads as `{}`; one that isn't a
 *  JSON object throws, so callers don't overwrite it. */
async function readSettingsFile(file: string): Promise<Record<string, unknown>> {
  const fs = await import('node:fs/promises');
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') return {};
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Could not read ${file}: it isn't valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Could not read ${file}: expected a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/** A folder's settings.local.json, and whether writing it would land outside
 *  the folder: `.claude` can be a link the repository has, and whoever wrote
 *  that chose where it goes. */
function localSettingsOf(dir: string): { file: string; outside: boolean } {
  const file = path.join(dir, '.claude', 'settings.local.json');
  return { file, outside: leadsOutOf(dir, file) };
}

/** Names the CLI accepts and that are safe to pass through a shell. */
export function validateMcpName(name: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error('Server name may only contain letters, digits, dots, dashes, and underscores');
  }
}

/** Plugin ids as the CLI lists them (`name@marketplace`). The claude CLI runs
 *  through the shell (a .cmd shim on Windows), and ids reach it from the
 *  renderer and, before that, from marketplace listings that may be
 *  third-party, so only shell-inert characters are accepted, and no leading
 *  dash (it would read as a CLI option). */
export function validatePluginId(id: unknown): string {
  if (typeof id !== 'string' || id.startsWith('-') || !/^[A-Za-z0-9._/:@+-]+$/.test(id)) {
    throw new Error(`Invalid plugin id: ${String(id).slice(0, 80)}`);
  }
  return id;
}

const CONFIG_SCOPES: ReadonlySet<string> = new Set<McpConfigScope>(['local', 'user', 'project']);
const MCP_TRANSPORTS: ReadonlySet<string> = new Set(['stdio', 'http', 'sse']);

/** A settings scope for the claude CLI's -s/--scope; anything else throws. */
export function validateConfigScope(scope: unknown): McpConfigScope {
  if (typeof scope !== 'string' || !CONFIG_SCOPES.has(scope)) throw new Error(`Invalid scope: ${String(scope).slice(0, 40)}`);
  return scope as McpConfigScope;
}

/**
 * Quote a single argument for a command run with `shell: true` (runClaudeCli:
 * cmd.exe on Windows gets the args joined with spaces, NOT quoted). Values that could
 * defeat double-quoting (`"`, `%`, control chars) are rejected outright. The
 * message calls the argument `what`, as its text may hold a key.
 */
export function quoteArg(arg: string, what = 'An argument'): string {
  if (/["%\r\n\0]/.test(arg)) {
    throw new Error(`${what} can't have a double quote, a percent sign or a line break in it.`);
  }
  // Backslashes just before the closing quote would escape it, unless doubled.
  return /^[A-Za-z0-9._/:@=+,-]+$/.test(arg) ? arg : `"${arg.replace(/\\+$/, '$&$&')}"`;
}

/** Words that end the name of something secret: `--api-key`, `GITHUB_TOKEN`. */
const SECRET_NAME = String.raw`(?:[\w.-]*(?:key|token|secret|pass(?:word|wd|phrase)?|pwd|auth|authorization|cookie|credential|conn(?:ection)?[-_]?str(?:ing)?)s?|(?:[\w.-]*[-_.])?pat)`;
/** What a field of a JSON config holds: a string, a whole list or object (to
 *  the end, as it can hold any), or a word. Its quotes may be escaped. */
const JSON_VALUE = String.raw`(?:\\"(?:[^"\\]|\\[^"])*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|[[{].*|[^\s,}\]]+)`;

const SECRETS = {
  header: /((?:^|\s)(?:--headers?|-H)[\s=]+[^\s:]+:\s*)\S.*?(?=\s--?[A-Za-z]|$)/g,
  json: new RegExp(String.raw`([{,]\s*\\?["']?${SECRET_NAME}\\?["']?\s*:\s*)${JSON_VALUE}`, 'gi'),
  option: new RegExp(String.raw`(\s--?${SECRET_NAME}\s+)(?!-)\S+`, 'gi'),
  optionJoined: new RegExp(String.raw`(\s(?:--?|/)${SECRET_NAME}[:=])\S+`, 'gi'),
  // Spaces too, in a connection string that starts with it.
  variable: new RegExp(String.raw`((?:^|\s)${SECRET_NAME}=)(?:[^\s;=]*(?: [^\s;=-][^\s;=]*){1,5}(?=;)|\S+)`, 'gi'),
  query: new RegExp(String.raw`([?&](?:${SECRET_NAME}|code|sig|signature)=)[^\s&#]+`, 'gi'),
};
const ENDS_SECRET = new RegExp(String.raw`(?:^|[\s"'])${SECRET_NAME}\s*$`, 'i');

/**
 * A server's command line or address as settings can show it: the values of
 * headers, and of arguments that are keys or are named like one, hidden. The
 * CLI gives it without quotes, so a header's value runs to the next option.
 * Where it can't tell, it hides.
 */
function withoutKeys(target: string): string {
  return target
    .replace(SECRETS.header, '$1***')
    .replace(SECRETS.json, '$1***')
    // Connection strings: `Server=x;Password=y`.
    .replace(/;([^;=]*)=([^;]*)/g, (part, name: string) => (ENDS_SECRET.test(name) ? `;${name}=***` : part))
    .replace(SECRETS.option, '$1***')
    .replace(SECRETS.optionJoined, '$1***')
    .replace(SECRETS.variable, '$1***')
    .replace(SECRETS.query, '$1***')
    .replace(/(:\/\/)[^\s/?#]*@/g, '$1***@')
    // A password with a slash in it, which a port and an @ in the path aren't.
    .replace(/(:\/\/)[^\s/?#:@]{0,200}:(?!\d{1,5}[/?#])\S{0,500}@/g, '$1***@')
    // Addresses that are a key themselves: whoever has one can post to it.
    .replace(/(:\/\/(?:hooks?\.[\w.-]{1,200}|[\w.-]{0,200}\.webhook\.[\w.-]{1,200}|[^\s/]{1,200}\/(?:[^\s/]{1,200}\/){0,8}(?:web)?hooks?)\/)\S+/gi, '$1***')
    .replace(/\b((?:Bearer|Basic)\s+)\S+/gi, '$1***')
    // Keys by themselves: the best known prefixes, long random words and ids.
    .replace(/(?<![\w-])(?:sk[-_]|gh[oprsu]_|github_pat_|glpat-|xox[a-z]-|AKIA|ASIA|AIza)(?=[\w-]*\d)[\w-]+/g, '***')
    .replace(/(?<![\w-])(?:pplx-|hf_|gsk_|xai-|tvly-|npm_|lin_api_|ntn_|secret_|figd_|shp[a-z]{2}_|[rp]k_(?:live|test)_|whsec_|sbp_|dop_v1_|BSA|eyJ|ya29\.|SG\.)(?=[\w.-]*\d)[\w.-]{16,}/g, '***')
    .replace(/(?<![\w-])(?:(?=\w*\d)(?=\w*[a-z])\w{32,}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?![\w-])/gi, '***')
    .replace(/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{24,}/g, '***');
}

/**
 * Parse `claude mcp list` output. Lines look like:
 *   `name: https://example.com/mcp (HTTP) - ✔ Connected`
 *   `my-server: npx my-mcp-server - ! Needs authentication`
 * Names may hold a colon (e.g. `plugin:figma:figma`) but not one before a
 * space, while a header in the command does (`Authorization: Bearer ...`), so
 * the name ends at the first `: `.
 */
export function parseMcpListOutput(stdout: string): McpConfiguredServer[] {
  const servers: McpConfiguredServer[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    // The one before the status' mark (✔, ✘, ⏸, !): an argument or the
    // error can hold another.
    const mark = line.search(/ - (?=(?:!|\P{ASCII}+) |(?:- )?not checked\b)/iu);
    const statusSep = mark >= 0 ? mark : line.lastIndexOf(' - ');
    if (statusSep < 0) continue; // banner/blank lines
    const left = line.slice(0, statusSep);
    // The label only: what follows its dash is the server's own error, which
    // can say anything ("database disconnected").
    const statusText = line.slice(statusSep + 3).split(' — ', 1)[0].toLowerCase();

    const nameSep = left.indexOf(': ');
    if (nameSep < 0) continue;
    const name = left.slice(0, nameSep);
    let target = left.slice(nameSep + 2);

    let transport: string | undefined;
    const transportMatch = target.match(/\s+\(([A-Za-z]+)\)$/);
    if (transportMatch) {
      transport = transportMatch[1];
      target = target.slice(0, -transportMatch[0].length);
    }

    // Unapproved .mcp.json servers: "⏸ Pending approval (run `claude` to
    // approve)" and "✘ Rejected (see disabledMcpjsonServers in settings)".
    // Check these first (they also contain "pending" and "disabled"), and
    // only as the label itself, after its symbol, not inside an error text.
    const status: McpConfiguredServer['status'] =
      /^\S*\s*pending approval\b/.test(statusText) ? 'needs-approval'
        : /^\S*\s*rejected\b/.test(statusText) ? 'rejected'
        : /^\S*\s*not checked\b/.test(statusText) ? 'not-checked'
        : statusText.includes('connected') && !statusText.includes('not connected') ? 'connected'
        : statusText.includes('auth') ? 'needs-auth'
        : statusText.includes('pending') ? 'pending'
        : statusText.includes('disabled') ? 'disabled'
        : 'failed';

    const managedBy = mcpServerManager(name);
    servers.push({ name, target: withoutKeys(target), ...(transport ? { transport } : {}), status, ...(managedBy ? { managedBy } : {}) });
  }
  return servers;
}

/** A server as it is set up, for a list whose check ran out of time. */
function uncheckedServer(name: string, config: Record<string, unknown>): McpConfiguredServer {
  const words = typeof config.url === 'string' ? [config.url] : [config.command, ...(Array.isArray(config.args) ? config.args as unknown[] : [])];
  const transport = typeof config.url === 'string' && typeof config.type === 'string' ? config.type.toUpperCase() : undefined;
  return {
    name,
    target: withoutKeys(words.filter((w) => typeof w === 'string').join(' ')),
    ...(transport ? { transport } : {}),
    status: 'not-checked',
    statusHint: "Claude Code ran out of time before it said how this one is. A server that doesn't answer holds up the others: remove it if you don't need it, then refresh.",
  };
}

/** An installed plugin as the CLI lists it. */
type ListedPlugin = { id: string; name?: string; enabled?: boolean; scope?: string; projectPath?: string };

/** How long asking about plugins in their projects' folders may hold up the
 *  list, for all of them, and how many folders are asked at once. */
const PROJECT_PLUGINS_TIMEOUT_MS = 10_000;
const PROJECT_PLUGINS_AT_ONCE = 4;

/** The scopes `claude mcp remove` names when it won't pick one itself:
 *  `claude mcp remove <name> -s <scope>`, a line each. */
function scopesToPickFrom(e: unknown): McpConfigScope[] {
  const { stderr, stdout } = e as Partial<ProcessResult>;
  const said = `${stderr ?? ''}\n${stdout ?? ''}`;
  if (!said.includes('multiple scopes')) return [];
  return [...said.matchAll(/mcp remove .+ -s (\w+)/g)].map((m) => m[1]).filter((s): s is McpConfigScope => CONFIG_SCOPES.has(s));
}

/** Shape of the CLI's `mcp_authenticate` control response (undocumented). */
interface McpAuthenticateResponse {
  authUrl?: string;
  requiresUserAction?: boolean;
  callbackExpected?: boolean;
  callbackPort?: number;
}

/** Values shorter than this are left in the CLI's words: hiding every "1" or
 *  "on" would garble them, and none is a key. */
const MIN_SECRET_CHARS = 6;

/**
 * Why `claude mcp add` failed: what the CLI said, or how it ended. Without
 * the command line, which runInAgentHost's message starts with and which
 * holds the environment variables and headers, and with their values hidden
 * where the CLI repeats one.
 */
export function mcpAddFailure(e: unknown, opts: McpAddServerOpts): string {
  const err = e as Partial<ProcessResult> & { message?: string; shortMessage?: string };
  const how = (err?.shortMessage ?? err?.message ?? String(e)).replace(`: ${err?.command}`, '');
  const said = String(err?.stderr || err?.stdout || '').trim();
  const secrets = [
    ...Object.values(opts.env ?? {}),
    ...(opts.headers ?? []).flatMap((header) => {
      const value = header.slice(header.indexOf(':') + 1).trim();
      // "Bearer <key>": the key by itself too.
      return [value, value.split(/\s+/).at(-1)!];
    }),
  ].filter((s) => s.length >= MIN_SECRET_CHARS).sort((a, b) => b.length - a.length);
  return secrets.reduce((text, secret) => text.replaceAll(secret, '***'), said && !err.timedOut ? said : how);
}

/** Build the `claude mcp add ...` argument list for the given options. */
export function buildMcpAddArgs(opts: McpAddServerOpts): string[] {
  validateMcpName(opts.name);
  if (!MCP_TRANSPORTS.has(opts.transport)) throw new Error(`Invalid transport: ${String(opts.transport).slice(0, 40)}`);
  const args = ['mcp', 'add'];
  // -e and -H take every word up to the next option, so they come first: just
  // before the name, they would take that too.
  for (const [key, value] of Object.entries(opts.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid environment variable name: ${key}`);
    }
    args.push('-e', quoteArg(`${key}=${value}`, `The value of ${key}`));
  }
  for (const header of opts.headers ?? []) {
    args.push('-H', quoteArg(header, header.includes(':') ? `The header ${header.split(':', 1)[0].trim()}` : 'A header'));
  }
  args.push('-s', validateConfigScope(opts.scope), '-t', opts.transport, opts.name);
  if (opts.transport === 'stdio') {
    // `--` stops the CLI from parsing the command's own flags
    args.push('--', quoteArg(opts.commandOrUrl), ...(opts.args ?? []).map((arg) => quoteArg(arg)));
  } else {
    args.push(quoteArg(opts.commandOrUrl));
  }
  return args;
}

// ─── Credentials ───

/** A GUI-launched `where`/`which` or `claude auth status` can hang (network,
 *  a first-run prompt). Without a limit, the check never settles. */
const CLI_LOOKUP_TIMEOUT_MS = 10_000;
const AUTH_STATUS_TIMEOUT_MS = 15_000;

interface AuthStatus { loggedIn: boolean; authMethod?: string; email?: string }

/** The sign-in from `claude auth status --json`, or null when `stdout` holds
 *  none. Text around the JSON (a notice, a warning), braces included, is
 *  skipped: each `{` is tried until one starts the status object. */
function parseAuthStatus(stdout: string): AuthStatus | null {
  for (let i = stdout.indexOf('{'); i !== -1; i = stdout.indexOf('{', i + 1)) {
    const json = extractJsonObject(stdout.slice(i));
    if (!json) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const { loggedIn, authMethod, email } = parsed as Record<string, unknown>;
    if (typeof loggedIn !== 'boolean') continue;
    return {
      loggedIn,
      authMethod: typeof authMethod === 'string' ? authMethod : undefined,
      email: typeof email === 'string' ? email : undefined,
    };
  }
  return null;
}

/** Why `claude auth status` gave no sign-in, for the log. Email addresses are
 *  left out: people attach the log to bug reports. */
function describeAuthStatusFailure(err: unknown, stdout: string): string {
  const output = stdout.trim() ? ` Output: ${stdout.trim().slice(0, 300)}` : '';
  let text: string;
  if (!err) {
    text = `no sign-in in its output.${output}`;
  } else {
    const { code, signal, killed } = typeof err === 'object' ? err as { code?: unknown; signal?: unknown; killed?: unknown } : {};
    const details = [
      killed ? 'timed out' : null,
      code !== undefined && code !== null ? `code ${String(code)}` : null,
      signal ? `signal ${String(signal)}` : null,
    ].filter(Boolean).join(', ');
    // execFile's message is the command line and its stderr.
    const message = (err instanceof Error ? err.message : String(err)).trim().slice(0, 500);
    text = `${message}${details ? ` (${details})` : ''}.${output}`;
  }
  // No slashes in an address, so a scoped package path (\node_modules\@scope\...) stays.
  return text.replace(/[^\s"'<>(),;:@\\/]+@[^\s"'<>(),;:@\\/]+\.[^\s"'<>(),;:@\\/]+/g, '<email>');
}

/**
 * How a thread's title is looked up: the sessions in its own folder only.
 * The SDK runs in Grove's main process, and looking in a folder's git
 * worktrees too (getSessionInfo always does when the transcript isn't in
 * the folder itself) starts `git worktree list` from there with its own
 * execFile, which holds the window while it starts on Windows. A thread's
 * transcript is in its own folder, as its agent runs there; one that isn't
 * (deleted by Claude Code's cleanup) has no title to find elsewhere.
 * Grove's own sessions are the SDK's ("programmatic"), so they're asked for
 * by name rather than left to a default.
 */
export function titleListOptions(cwd: string): import('@anthropic-ai/claude-agent-sdk').ListSessionsOptions {
  return { dir: cwd, includeWorktrees: false, includeProgrammatic: true };
}

/** A session's own title among the sessions listed: a /rename title, else
 *  the one Claude Code generates from the conversation (its ai-title entry).
 *  Not `summary`, which falls back to prompt text Grove derives itself. */
export function titleFromSessions(
  sessions: readonly import('@anthropic-ai/claude-agent-sdk').SDKSessionInfo[],
  providerSessionId: string,
): string | null {
  const info = sessions.find((s) => s.sessionId === providerSessionId);
  return info?.customTitle?.replace(/\s+/g, ' ').trim() || null;
}

/** The CLI to run from `where`/`which` output. An npm install on Windows puts
 *  a shell script named plain `claude` next to `claude.cmd`, and `where` can
 *  list it first; Windows can't run that script itself, so on Windows the
 *  first line with a runnable extension wins. */
export function pickCliPath(stdout: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (platform !== 'win32') return lines[0];
  return lines.find((line) => /\.(exe|cmd|bat|com)$/i.test(line)) ?? lines[0];
}

/** Provider switches the agent reads from the environment
 *  (https://code.claude.com/docs/en/agent-sdk/quickstart). */
const PROVIDER_ENV_FLAGS: ReadonlyArray<[flag: string, method: string]> = [
  ['CLAUDE_CODE_USE_BEDROCK', 'Amazon Bedrock'],
  ['CLAUDE_CODE_USE_ANTHROPIC_AWS', 'Claude Platform on AWS'],
  ['CLAUDE_CODE_USE_VERTEX', 'Google Vertex AI'],
  ['CLAUDE_CODE_USE_FOUNDRY', 'Microsoft Foundry'],
  ['CLAUDE_CODE_USE_MANTLE', 'Amazon Bedrock (Mantle)'],
  ['CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'Claude Platform on Google Cloud'],
];

/** How the agent will authenticate from the environment alone: an
 *  ANTHROPIC_API_KEY or a third-party provider switch. Null when neither is
 *  set. Cloud provider credentials themselves aren't verified here; a bad one
 *  surfaces as an auth error when the conversation starts. */
export function envAuthMethod(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.ANTHROPIC_API_KEY?.trim()) return 'ANTHROPIC_API_KEY';
  for (const [flag, method] of PROVIDER_ENV_FLAGS) {
    const value = env[flag]?.trim().toLowerCase();
    if (value === '1' || value === 'true') return method;
  }
  return null;
}

/** Lists one model: it needs only the key and runs no model, so it shows
 *  whether Anthropic accepts a key (https://platform.claude.com/docs/en/api/models/list). */
const API_KEY_CHECK_URL = 'https://api.anthropic.com/v1/models?limit=1';
/** Whether Anthropic accepts `key`: true when it does, false when it answers
 *  401, null when that couldn't be told (checkKeyWithGet). With
 *  ANTHROPIC_BASE_URL set, conversations go to that endpoint instead, which
 *  may take other keys, so nothing is checked. */
export async function verifyAnthropicKey(
  key: string,
  { env = process.env, fetchFn }: { env?: NodeJS.ProcessEnv; fetchFn?: KeyCheckFetch } = {},
): Promise<boolean | null> {
  if (env.ANTHROPIC_BASE_URL?.trim()) return null;
  return checkKeyWithGet(API_KEY_CHECK_URL, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, { refused: [401], label: 'ClaudeCodeAdapter', fetchFn });
}

/**
 * Query options that keep generateText to a single reply. The model gets no
 * tools: a tool call would use up the one turn and fail the query with
 * "Reached maximum number of turns (1)". No plan mode either, as its reminder
 * tells the model to explore the code before answering; 'dontAsk' still
 * denies anything that isn't pre-approved.
 */
export const TEXT_GENERATION_OPTIONS: Pick<
  import('@anthropic-ai/claude-agent-sdk').Options,
  'tools' | 'strictMcpConfig' | 'permissionMode' | 'maxTurns'
> = {
  tools: [],
  strictMcpConfig: true,
  permissionMode: 'dontAsk',
  maxTurns: 1,
};

/**
 * Environment for a one-turn text request, added to the inherited one. Every
 * settings source still loads, as project and local settings can hold what
 * the CLI needs to reach the API (env, apiKeyHelper), unless the user hasn't
 * said to use what the project's run (project-trust.ts).
 *
 * - Claude Code's own auto memory (its MEMORY.md for the project) is left
 *   out: no text request needs it.
 * - The prompt is cached for 5 minutes, not the hour Claude Code picks on a
 *   subscription, whose cache writes cost twice the input price. A brief
 *   request isn't cached at all: the token log showed no later request
 *   reading one.
 * - With `instructionFiles: false`, the CLAUDE.md files (the user's and the
 *   project's, and the files they import) are left out. The token log showed
 *   them as most of a request's input, Grove's prompt being a few hundred
 *   tokens of several thousand.
 */
export function textGenerationEnv(options?: Pick<PrepareTextOptions, 'brief' | 'instructionFiles'>): Record<string, string> {
  return {
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ...(options?.brief ? { DISABLE_PROMPT_CACHING: '1' } : { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' }),
    ...(options?.instructionFiles === false ? { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' } : {}),
  };
}

/**
 * Thinking and effort for a brief one-turn text request (a commit message,
 * a branch name, a thread goal): answers of a few words or lines, which
 * thinking only makes slower and dearer. Claude Code thinks unless told not
 * to, and the token log showed about 1,200 output tokens for a 2 to 5 word
 * branch name. Longer work (memory compaction, memory and skill extraction)
 * keeps the model's own defaults.
 *
 * A model with effort levels gets the lowest, and keeps its thinking: with
 * thinking off, Opus 4.8 and Opus 5 can write their reasoning into the reply
 * instead, and Opus 5.5, Sonnet 5.5 and Fable can't turn it off. A model
 * with no effort parameter (Haiku 4.5) has thinking turned off. A model the
 * SDK hasn't described gets neither, as in conversations (claudeModelCaps);
 * with no model, Claude Code downgrades the effort for its default model.
 */
export function textReasoningOptions(
  model: string | null | undefined,
  learned?: LearnedModel,
): Pick<import('@anthropic-ai/claude-agent-sdk').Options, 'thinking' | 'effort'> {
  const caps = claudeModelCaps(model, learned);
  const effort = caps.effortLevels[0];
  if (effort) return { effort };
  return model && learned && caps.thinkingOff ? { thinking: { type: 'disabled' } } : {};
}

/**
 * The reply text of a one-turn text query (generateText). The CLI reports an
 * API failure (a usage limit, a rejected key, an outage) as an assistant
 * message flagged with `error`, whose text is the notice. That is not the
 * reply: returned, a commit message or memory note would read "You've hit
 * your limit". So it throws with the notice instead, as a timeout does.
 * 'max_output_tokens' is left as before: the reply may be there, cut short.
 */
export async function collectGeneratedText(messages: AsyncIterable<SDKMessage>, authErrorMessage = CLAUDE_AUTH_ERROR_MESSAGE): Promise<string> {
  let text = '';
  for await (const message of messages) {
    if (message.type !== 'assistant') continue;
    const content = message.message?.content;
    const blockText = Array.isArray(content)
      ? content.map((block) => (block.type === 'text' ? block.text : '')).join('')
      : '';
    const { error } = message;
    if (error === 'authentication_failed') throw new Error(authErrorMessage);
    if (error && error !== 'max_output_tokens') throw new Error(blockText.trim() || `Claude Code reported an error: ${error}`);
    text += blockText;
  }
  return text;
}

/** The messages as they come, saying when the first arrives (the CLI sends
 *  its init message once it is up, before the model replies) and which model
 *  the init message names. */
export async function* watchStart(
  messages: AsyncIterable<SDKMessage>,
  on: { onStarted?: () => void; onModel?: (model: string | null) => void },
): AsyncGenerator<SDKMessage> {
  let first = true;
  for await (const message of messages) {
    if (first) {
      first = false;
      on.onStarted?.();
    }
    if (message.type === 'system' && message.subtype === 'init') on.onModel?.(message.model || null);
    yield message;
  }
}

/** The tokens a one-turn text query used, from its result: every model's
 *  running totals (modelUsage), else the main loop's own usage. */
export function textCallUsageOf(result: Extract<SDKMessage, { type: 'result' }>): TextCallUsage {
  const modelUsage = (result.modelUsage ?? {}) as Record<string, {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadInputTokens?: number;
    cacheCreationInputTokens?: number;
    canonicalModel?: string;
  }>;
  const entries = Object.entries(modelUsage);
  const usage = result.usage as { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined;
  const totals = entries.length > 0
    ? entries.reduce((t, [, u]) => ({
      input: t.input + (u.inputTokens ?? 0),
      cacheRead: t.cacheRead + (u.cacheReadInputTokens ?? 0),
      cacheWrite: t.cacheWrite + (u.cacheCreationInputTokens ?? 0),
      output: t.output + (u.outputTokens ?? 0),
    }), { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 })
    : {
      input: usage?.input_tokens ?? 0,
      cacheRead: usage?.cache_read_input_tokens ?? 0,
      cacheWrite: usage?.cache_creation_input_tokens ?? 0,
      output: usage?.output_tokens ?? 0,
    };
  const cost = result.total_cost_usd;
  return {
    models: entries.map(([key, u]) => u.canonicalModel || key),
    ...totals,
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
    ...(typeof result.duration_ms === 'number' ? { durationMs: result.duration_ms } : {}),
  };
}

/** The tokens of one reply, from an assistant message's own usage: what a
 *  request that ended before its result has to show. */
function replyUsageOf(message: Extract<SDKMessage, { type: 'assistant' }>): TextCallUsage | null {
  const usage = message.message?.usage as { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined;
  if (!usage) return null;
  const model = (message.message as { model?: string } | undefined)?.model;
  return {
    models: model ? [model] : [],
    input: usage.input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  };
}

/** The messages as they come, logging what the request used
 *  (token-usage-log.ts): from its result, or, when it ends without one (an
 *  API error stops the reader, an abort or a time limit stops the CLI), from
 *  its last reply, else with no counts. Every request gets its line. */
export async function* logTextUsage(
  messages: AsyncIterable<SDKMessage>,
  purpose: string | undefined,
  promptChars: number,
): AsyncGenerator<SDKMessage> {
  const label = purpose ?? 'text request';
  let logged = false;
  let lastReply: TextCallUsage | null = null;
  try {
    for await (const message of messages) {
      if (message.type === 'assistant') lastReply = replyUsageOf(message) ?? lastReply;
      if (message.type === 'result' && !logged) {
        logged = true;
        logger.info(textCallUsageLine(label, promptChars, textCallUsageOf(message)));
      }
      yield message;
    }
  } finally {
    if (!logged) {
      logger.info(textCallUsageLine(label, promptChars, lastReply, lastReply ? 'ended before its result: its last reply\'s counts' : 'ended before any reply'));
    }
  }
}

/** What a thread's context holds, from the CLI's /context figures: the
 *  parts that take room or are held back (not the free space or the
 *  compaction reserve), its instruction files, and each MCP server's tools
 *  under the name it is configured by. */
export function contextBreakdownOf(
  usage: import('@anthropic-ai/claude-agent-sdk').SDKControlGetContextUsageResponse,
  serverNames: readonly string[],
): ContextBreakdown {
  return {
    model: usage.model,
    totalTokens: usage.totalTokens,
    maxTokens: usage.maxTokens,
    categories: usage.categories
      // An older CLI gives no kind; its free space and reserve rows then go by name.
      .filter((c) => c.kind ? c.kind === 'used' || c.kind === 'deferred' : !/free space|buffer/i.test(c.name))
      .map((c) => ({ name: c.name, tokens: c.tokens, deferred: c.kind ? c.kind === 'deferred' : !!c.isDeferred })),
    memoryFiles: (usage.memoryFiles ?? []).map((f) => ({ path: f.path, type: f.type, tokens: f.tokens })),
    mcpServers: mcpContextCostByServer(usage.mcpTools ?? [], serverNames),
  };
}

/** One user message, as the prompt of a one-turn text query. */
function oneMessage(text: string): AsyncIterable<SDKUserMessage> {
  let inputController: ReadableStreamDefaultController<SDKUserMessage> | null = null;
  const inputStream = new ReadableStream<SDKUserMessage>({
    start(c) { inputController = c; },
  });
  inputController!.enqueue({
    type: 'user',
    session_id: '',
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
  });
  inputController!.close();
  return readableStreamToAsyncIterable(inputStream);
}

/** A ConfigChange hook that keeps a running agent from taking on project
 *  settings Grove hasn't cleared: the CLI applies a changed file at once,
 *  hooks included (https://code.claude.com/docs/en/hooks#configchange). A
 *  change to the user's own settings waits too while the project's do: the
 *  CLI reads every file again for it. */
export function projectSettingsHook(mayApply: () => Promise<boolean>): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'ConfigChange' || input.source === 'policy_settings') return {};
    const ok = await mayApply().catch(() => false);
    return ok ? {} : { decision: 'block', reason: "Grove Bench asks the user before using this project's changed settings." };
  };
}

/** Tells the agent of the project's CLAUDE.md files the CLI won't load. */
function unloadedInstructionsNote(cwd: string): string {
  const files = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].filter((f) => existsSync(path.join(cwd, f)));
  return files.length === 0 ? '' : `This project's instructions are not loaded for you. Before anything else, read ${files.join(' and ')} in the working directory and follow ${files.length === 1 ? 'it' : 'them'}.`;
}

// ─── Claude Code Adapter ───

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly authErrorMessage: string;
  readonly apiKey: ApiKeyDescriptor = {
    envVar: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API key',
    helpUrl: 'https://platform.claude.com/',
    // https://support.claude.com/en/articles/9876003
    billingNote: 'Billed per use by Anthropic, separately from any Claude plan.',
  };
  // Anthropic's own sign-in in its own CLI; Grove only reads `claude auth
  // status` (DESIGN.md, "Allowed: the user's own Claude subscription").
  readonly cliSignIn: CliSignInDescriptor;
  readonly mcp = CLAUDE_MCP_SUPPORT;
  readonly generatedFiles = WRITTEN_BY_GROVE;
  readonly capabilities: AgentCapabilities = {
    permissions: true,
    permissionModes: true,
    resume: true,
    rewind: true,
    modelSwitching: true,
    thinking: true,
    thinkingSummaries: true,
    promptSuggestions: true,
    plugins: true,
    skills: true,
    usage: true,
    compact: true,
    steering: true,
    imageAttachments: true,
    structuredOutput: true,
    sandbox: true,
    additionalDirectoryInstructions: true,
    accounts: true,
  };

  /** Skill folders: the user level is in the account's folder for an
   *  account agent. */
  readonly skillDirs: skillsModule.SkillDirs;

  /** `account`: one of the user's other Claude accounts (claude-accounts.ts),
   *  run with its own Claude Code folder. Omit for the default account. */
  constructor(
    private readonly modelStore: ModelCatalogStore = appStateModelStore,
    readonly account?: ClaudeAccount,
  ) {
    // The Agent SDK branding guidelines rule out "Claude Code" as a label in
    // our UI and suggest "Claude Agent" for menus
    // (https://code.claude.com/docs/en/agent-sdk/overview#branding-guidelines).
    this.id = account?.id ?? 'claude-code';
    this.displayName = account ? `Claude Agent (${account.name})` : 'Claude Agent';
    this.authErrorMessage = account ? claudeAccountAuthErrorMessage(account.name) : CLAUDE_AUTH_ERROR_MESSAGE;
    this.cliSignIn = {
      accountLabel: 'Claude plan',
      accountDetail: 'Pro, Max, Team or Enterprise',
      cliName: 'Claude Code',
      // `claude auth login` goes straight to the sign-in and exits. Plain
      // `claude` asks only on first launch, then opens a session, so it can't
      // switch account (https://code.claude.com/docs/en/authentication,
      // https://code.claude.com/docs/en/cli-reference).
      command: account ? accountSignInCommand(account.configDir) : 'claude auth login',
      setupUrl: 'https://code.claude.com/docs/en/setup',
    };
    this.skillDirs = account
      ? { ...skillsModule.CLAUDE_SKILL_DIRS, user: [path.join(account.configDir, 'skills')] }
      : skillsModule.CLAUDE_SKILL_DIRS;
  }

  verifyApiKey(key: string): Promise<boolean | null> {
    // An account agent doesn't take ANTHROPIC_BASE_URL from Grove's
    // environment, so its key is checked with Anthropic itself.
    return verifyAnthropicKey(key, this.account ? { env: accountEnv(process.env, this.account.configDir) } : {});
  }

  // ─── Models ───
  // The list comes from the SDK (`Query.supportedModels()`), read at launch
  // (refreshModels) or when a thread starts, and cached for the next launch.
  // Until the first read there is no list: new threads then start on the
  // SDK's own default model. Context sizes come from the turns' usage, then
  // models.dev.

  /** undefined until the cache has been read; null when there is none. */
  private learned: LearnedModel[] | null | undefined;
  /** This run's read of the list: true once read, false when it failed.
   *  null before one starts, and again after a failure so a later call can
   *  try again. */
  private modelsRead: Promise<boolean> | null = null;
  private modelListeners = new Set<() => void>();
  private unsubscribeCatalogs: (() => void) | null = null;
  /** The models.dev sizes last shown, so a catalogs update that doesn't
   *  change them (the ACP registry's) doesn't notify. */
  private modelsDevShown = '';

  /** Every model the SDK has described, the retired ones too. */
  private learnedModels(): LearnedModel[] | null {
    if (this.learned === undefined) {
      try {
        this.learned = parseLearnedModels(this.modelStore.load(this.id));
      } catch {
        this.learned = null;
      }
    }
    return this.learned;
  }

  /** The models the SDK lists now: what the pickers offer and defaults use. */
  private listedModels(): LearnedModel[] {
    return (this.learnedModels() ?? []).filter((m) => !m.retired);
  }

  /** What the SDK reported for `model`, matching dated or suffixed ids by the
   *  longest known prefix. */
  private learnedFor(model: string | null | undefined): LearnedModel | undefined {
    return matchLearned(this.learnedModels() ?? [], model);
  }

  getModels(): ModelInfo[] {
    return this.listedModels().map((m) => {
      const contextWindow = m.contextWindow ?? this.guessedContextWindow(m.id);
      return { id: m.id, label: m.label, family: 'Claude', ...(contextWindow ? { contextWindow } : {}) };
    });
  }

  /** A model's context size before a turn on it has reported one (a turn's
   *  report reflects the 1M beta and the account). models.dev gives the
   *  standard size; Grove asks for 1M for the models supportsLargeContext
   *  names, so those count as 1M, as they did before models.dev was used. */
  private guessedContextWindow(id: string): number | undefined {
    const listed = this.modelsDevContext(id);
    return supportsLargeContext(id) ? Math.max(listed ?? 0, LARGE_CONTEXT_WINDOW) : listed;
  }

  /** models.dev's context size for `id`, from Anthropic's own entries only
   *  (another provider's limit for the same id can be lower). */
  private modelsDevContext(id: string): number | undefined {
    const models = catalogs.models()[MODELS_DEV_PROVIDER];
    return (models?.[id] ?? models?.[baseModelId(id)])?.context;
  }

  private modelsDevSignature(): string {
    return JSON.stringify(this.listedModels().map((m) => this.modelsDevContext(m.id) ?? null));
  }

  /** The SDK's current Haiku, so background tasks follow new Haiku releases. */
  get backgroundModel(): string {
    return this.listedModels().find((m) => m.alias === BACKGROUND_ALIAS)?.id ?? BACKGROUND_ALIAS;
  }

  getControls(model?: string | null): ControlDescriptor[] {
    return claudeControlsFor(model, this.learnedFor(model));
  }

  onModelsChanged(listener: () => void): () => void {
    // New context sizes from models.dev reach the pickers like a new list.
    if (!this.unsubscribeCatalogs) {
      this.modelsDevShown = this.modelsDevSignature();
      this.unsubscribeCatalogs = catalogs.onChange(() => {
        const shown = this.modelsDevSignature();
        if (shown === this.modelsDevShown) return;
        this.modelsDevShown = shown;
        this.notifyModelsChanged();
      });
    }
    this.modelListeners.add(listener);
    return () => {
      this.modelListeners.delete(listener);
      if (this.modelListeners.size === 0) {
        this.unsubscribeCatalogs?.();
        this.unsubscribeCatalogs = null;
      }
    };
  }

  /** Tell each listener. One that throws is logged, not passed on: this runs
   *  inside a thread's message loop (learnContextWindows). */
  private notifyModelsChanged(): void {
    for (const listener of this.modelListeners) {
      try {
        listener();
      } catch (err) {
        logger.warn('[ClaudeCodeAdapter] a model list listener failed:', err);
      }
    }
  }

  /** Keep `models` as the learned list, saved for the next launch. */
  private setLearned(models: LearnedModel[]): void {
    this.learned = models;
    try {
      this.modelStore.save(this.id, models);
    } catch (err) {
      logger.warn('[ClaudeCodeAdapter] could not cache the model list:', err);
    }
    this.notifyModelsChanged();
  }

  /** Record the SDK's model rows. A model they no longer have is kept, as
   *  retired: a thread saves the model it started on, and without its
   *  description would lose its effort, speed, auto mode and thinking
   *  summaries. Saves and notifies only when the list changed. Returns
   *  whether it did. */
  learnModels(rows: readonly SdkModelInfo[]): boolean {
    const previous = this.learnedModels() ?? [];
    // The rows have no context size: keep the ones turns reported.
    const models = modelsFromSdk(rows).map((m) => {
      const contextWindow = previous.find((p) => p.id === m.id)?.contextWindow;
      return contextWindow ? { ...m, contextWindow } : m;
    });
    if (models.length === 0) return false;
    for (const p of previous) {
      if (!models.some((m) => m.id === p.id)) models.push({ ...p, retired: true });
    }
    if (JSON.stringify(models) === JSON.stringify(previous)) return false;
    this.setLearned(models);
    return true;
  }

  /** Record the context window each model in a result's `modelUsage`
   *  reported, for the models it knows (usageModel). Saves and notifies only
   *  when one changed. Returns whether one did. */
  learnContextWindows(usage: Readonly<Record<string, { contextWindow?: number; canonicalModel?: string }>>): boolean {
    const learned = this.learnedModels();
    if (!learned) return false;
    const sizes = new Map<string, number>();
    for (const [key, u] of Object.entries(usage)) {
      const size = u.contextWindow;
      if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) continue;
      const model = usageModel(learned, key, u.canonicalModel);
      if (model && model.contextWindow !== size) sizes.set(model.id, size);
    }
    if (sizes.size === 0) return false;
    this.setLearned(learned.map((m) => (sizes.has(m.id) ? { ...m, contextWindow: sizes.get(m.id) } : m)));
    return true;
  }

  /** Start a read of the list with `read`, as this run's read (modelsRead).
   *  Resolves true once learned, false when it failed. */
  private readModels(read: () => Promise<readonly SdkModelInfo[]>): Promise<boolean> {
    const attempt: Promise<boolean> = Promise.resolve().then(read).then(
      (rows) => { this.learnModels(rows); return true; },
      (err: unknown) => {
        logger.debug('[ClaudeCodeAdapter] could not read the model list:', err);
        if (this.modelsRead === attempt) this.modelsRead = null;
        return false;
      },
    );
    this.modelsRead = attempt;
    return attempt;
  }

  /** Read the model list now, without a thread: a query whose prompt sends
   *  nothing, closed once the list is in. Called at launch so the pickers
   *  have the CLI's current models before a thread starts. Sends no prompt,
   *  so no turn is run. Does nothing once a read has started this run. */
  async refreshModels(): Promise<void> {
    if (this.modelsRead) return;
    const abortController = new AbortController();
    let q: Query | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.readModels(async () => {
        const sdk = await getSdk();
        q = sdk.query({ prompt: idlePrompt(abortController.signal), options: await this.textQueryOptions('', undefined, abortController) });
        return Promise.race([
          q.supportedModels(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`no answer in ${MODEL_LIST_TIMEOUT_MS / 1000} s`)), MODEL_LIST_TIMEOUT_MS);
          }),
        ]);
      });
    } finally {
      clearTimeout(timer);
      abortController.abort();
      try { q?.close(); } catch { /* already ended */ }
    }
  }

  /** Read the model list from a thread's query, once per run. The list only
   *  changes when the bundled CLI or the account does. While another read
   *  is under way (the launch read), this one waits, and asks this query
   *  only if that read fails. */
  private refreshModelsFrom(q: Query): void {
    // Never let the model list get in the way of starting a thread.
    if (typeof q.supportedModels !== 'function') return;
    const pending = this.modelsRead;
    if (!pending) {
      void this.readModels(() => q.supportedModels());
      return;
    }
    void pending.then((read) => {
      if (!read && !this.modelsRead) void this.readModels(() => q.supportedModels());
    });
  }

  /** The last check didn't find the CLI, so the next one also looks in
   *  folders added to PATH since. */
  private cliMissing = false;

  /** Where the claude CLI is, if anywhere. */
  private async findCli(): Promise<string | undefined> {
    // Try to locate the claude CLI binary.  On Windows, Electron processes
    // launched from Start Menu / desktop shortcuts often inherit a minimal
    // PATH that does not include user-level directories such as
    // %USERPROFILE%\.local\bin or npm global bin.  We therefore try
    // `where.exe` / `which` first, and if that fails, probe well-known
    // install locations before giving up.
    // Neither CLI call starts in the main process: from there, one `where
    // claude` held the window for 3.5 s. The lookup runs in the process host
    // with git (runProcess): a short, single process with no shell, which
    // its timeout really ends, so it can't hang that host. `auth status`
    // runs the claude CLI, in the agent host (runClaudeCli). Both only read,
    // so they run again if their host dies under them (idempotent).
    let claudePath: string | undefined;
    try {
      const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
      // From Grove's own folder: `where` looks in its working folder first,
      // which is a project's when Grove was started from one.
      const { stdout } = await runProcess(cmd, ['claude'], { cwd: path.dirname(process.execPath), timeout: CLI_LOOKUP_TIMEOUT_MS, idempotent: true });
      claudePath = pickCliPath(stdout);
    } catch {
      // `where`/`which` failed — try known Windows install locations
      if (process.platform === 'win32') {
        const fs = await import('node:fs');
        const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
        const candidates = [
          path.join(home, '.local', 'bin', 'claude.exe'),
          path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd'),
          path.join(home, 'AppData', 'Roaming', 'npm', 'claude'),
        ];
        for (const c of candidates) {
          if (fs.existsSync(c)) {
            claudePath = c;
            break;
          }
        }
      }
    }
    return claudePath;
  }

  async checkPrerequisites(): Promise<AdapterPrerequisiteStatus> {
    const claudePath = await findInstalled(() => this.findCli(), this.cliMissing);
    this.cliMissing = !claudePath;

    // Conversations run on the SDK's bundled binary, not the installed CLI,
    // so credentials in the environment are enough on their own. The CLI is
    // only needed to sign in and for MCP / plugin configuration. An account
    // agent doesn't get Grove's environment credentials (cliEnv), so only its
    // folder's sign-in counts.
    const envMethod = this.account ? null : envAuthMethod();

    if (!claudePath) {
      return {
        available: false,
        authenticated: envMethod !== null,
        ...(envMethod ? { authMethod: envMethod } : {}),
        errorMessage: 'Claude Code CLI not found',
        installCommand: CLAUDE_INSTALL_COMMAND,
      };
    }

    if (envMethod) {
      return { available: true, path: claudePath, authenticated: true, authMethod: envMethod };
    }

    let stdout = '';
    let failure: unknown;
    try {
      // Quoted: with `shell: true`, cmd.exe gets the command line unquoted,
      // so a path with a space (C:\Users\Jo Smith\...) would be cut short.
      ({ stdout } = await runClaudeCli(quoteArg(claudePath), ['auth', 'status', '--json'], { timeout: AUTH_STATUS_TIMEOUT_MS, idempotent: true, ...this.cliEnv() }));
    } catch (err) {
      failure = err;
      // Signed out exits 1 with the JSON still on stdout
      // (https://code.claude.com/docs/en/cli-reference).
      const out = (err as { stdout?: unknown } | null)?.stdout;
      if (typeof out === 'string') stdout = out;
    }

    const auth = parseAuthStatus(stdout);
    if (auth) {
      return {
        available: true,
        path: claudePath,
        authenticated: auth.loggedIn,
        authMethod: auth.authMethod,
        email: auth.email,
      };
    }
    // The check itself broke: the CLI didn't start, timed out or printed
    // something else. That says nothing about the sign-in, so it mustn't
    // lock out someone who is signed in. The thread starts, and a missing
    // sign-in comes back from the agent as an auth error.
    logger.warn(`[ClaudeCodeAdapter] couldn't read "claude auth status" (${claudePath}): ${describeAuthStatusFailure(failure, stdout)}`);
    return { available: true, path: claudePath, authenticated: true, authUnchecked: true };
  }

  /** The API key saved in the app, as env for the agent process. Spread after
   *  the inherited env so it wins over a stale shell ANTHROPIC_API_KEY. */
  private savedKeyEnv(): Record<string, string> {
    const key = getApiKey(this.id);
    return key ? { [this.apiKey.envVar]: key } : {};
  }

  /** `env` for the agent process: for an account agent, without the sign-ins
   *  inherited from Grove's environment and pointed at the account's folder.
   *  The saved key is added after. */
  private agentEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
    return this.account ? accountEnv(env, this.account.configDir) : env;
  }

  /** Options for `claude` CLI commands (auth status, mcp, plugin): nothing
   *  extra for the default account, which uses Grove's own environment; an
   *  account agent's environment otherwise, without the saved key so `auth
   *  status` reports the folder's own sign-in. That environment is the
   *  whole of it (extendEnv: false), or the sign-ins it leaves out would
   *  come back from the one the command inherits. */
  private cliEnv(): Pick<HostedOptions, 'env' | 'extendEnv'> {
    return this.account ? { env: accountEnv(process.env, this.account.configDir), extendEnv: false } : {};
  }

  async start(config: AdapterConfig): Promise<AgentQueryHandle> {
    const queryFn = await getQuery();

    // Register Grove memory operations as an SDK MCP server
    let mcpServers: import('@anthropic-ai/claude-agent-sdk').Options['mcpServers'];
    if (config.memoryOperations) {
      const memoryServer = await createMemoryMcpServer(config.memoryOperations);
      mcpServers = { 'grove-memory': memoryServer };
    }

    // Browser tools for the conversation's Preview tab. Looking runs without
    // a prompt, like the memory tools (tool-policy.ts); clicking and typing
    // ask like other action tools.
    if (config.previewOperations) {
      const previewServer = await createPreviewMcpServer(config.previewOperations);
      mcpServers = { ...(mcpServers ?? {}), 'grove-preview': previewServer };
    }

    // Follow-ups for later threads. Run without a prompt, like memory.
    if (config.followUpOperations) {
      const followUps = await toSdkMcpServer(followUpsServer(config.followUpOperations));
      mcpServers = { ...(mcpServers ?? {}), 'grove-followups': followUps };
    }

    // What was said before the user switched the thread to Claude.
    if (config.threadOperations) {
      const thread = await toSdkMcpServer(threadServer(config.threadOperations));
      mcpServers = { ...(mcpServers ?? {}), 'grove-thread': thread };
    }

    // Linking the user's other projects. Grove asks the user itself.
    if (config.projectOperations) {
      const projects = await toSdkMcpServer(projectsServer(config.projectOperations));
      mcpServers = { ...(mcpServers ?? {}), 'grove-projects': projects };
    }

    // Create input stream for multi-turn conversations
    let inputController: ReadableStreamDefaultController<SDKUserMessage> | null = null;
    const inputStream = new ReadableStream<SDKUserMessage>({
      start(controller) {
        inputController = controller;
      },
    });

    const abortController = new AbortController();
    let sessionId: string | null = null;
    let agentProcess: ReturnType<typeof spawnClaudeCodeProcess> | undefined;
    let agentExe: string | undefined;

    // Build the canUseTool callback from the adapter config.
    const groveServers = groveServersOf(config);
    const policyCall = (toolName: string, input: Record<string, unknown>): PolicyCall => {
      const view = claudeToolView(toolName, input);
      const category = categoryForView(view);
      return {
        toolName,
        category,
        view,
        specifier: toolCallSpecifier(toolName, input, category),
        // Monitor doesn't say which shell runs its command, so rules read
        // it as both: a deny in either denies, an allow needs both.
        shells: toolName === 'Monitor' ? ['bash', 'powershell'] : [toolName === 'PowerShell' ? 'powershell' : 'bash'],
      };
    };
    const checkRules = (toolName: string, input: Record<string, unknown>): HookVerdict | null => {
      const call = policyCall(toolName, input);
      const refused = refusedToolCall(call, config);
      if (refused) return { behavior: 'deny', reason: refused.message };
      return hidesFromDenyRules(call, config)
        ? { behavior: 'ask', reason: "You have a deny rule for shell commands, and Grove Bench can't tell whether it applies to a part of this one." }
        : null;
    };
    const claudeFolder = path.resolve(this.account?.configDir ?? (process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')));
    const beforeProjectEdit = async (toolName: string, input: Record<string, unknown>, toolUseId: string, signal: AbortSignal) => {
      const call = policyCall(toolName, input);
      // Not Claude's own files (its plans, its memory), if its folder is a project.
      const files = filesToEdit(call, config).filter((file) => !isPathInside(claudeFolder, file));
      // One that is refused anyway needs no answer.
      if (files.length === 0 || (config.allowedTools && !config.allowedTools.has(toolName)) || refusedToolCall(call, config)) return null;
      return config.beforeProjectEdit!(files, { toolUseId, tellsAgent: true }, signal);
    };
    const canUseTool = async (
      toolName: string,
      input: Record<string, unknown>,
      options: { signal?: AbortSignal; toolUseID: string; decisionReason?: string; decisionReasonType?: string; matchedAskRule?: unknown; suggestions?: unknown[] },
    ) => {
      // Grove's shared policy (tool-policy.ts): allowed tools, the user's
      // rules (neutral shell(...), edit(...), ... or Claude's tool names; a
      // PowerShell command is split by PowerShell's own syntax), attached
      // files, Grove's own tools and always-allow. The sandbox checks below
      // come before always-allow.
      const call = policyCall(toolName, input);
      const { category } = call;
      // An ask rule or a hook of the user's or the project's.
      const mustAsk = options.matchedAskRule !== undefined || options.decisionReasonType === 'rule' || options.decisionReasonType === 'hook';
      const decision = decideToolCall(call, {
        cwd: config.cwd,
        attachmentsDir: config.attachmentsDir,
        allowedTools: config.allowedTools,
        toolAllowRules: config.toolAllowRules,
        toolDenyRules: config.toolDenyRules,
        alwaysAllowedTools: config.alwaysAllowedTools,
        groveServers,
        protectedEditRoots: config.protectedEditRoots,
        // Edit and Read-safe. An edit with a reason to ask isn't one of the
        // plain ones: a file Claude Code guards (.claude, .bashrc, ...), an
        // `ask` rule, Plan mode, a path outside its folders ('workingDir').
        // So one without is inside them. One in a project linked since Claude
        // started, whose folder it may not have taken, counts as inside too.
        approveEditsInWorktree: approvesEdits(ctx.groveMode) && !options.matchedAskRule && (!options.decisionReasonType
          || (options.decisionReasonType === 'workingDir' && editsInsideWorktree(call.view, config.cwd, config.linkedWorktrees ?? []))),
        agentCheckedFolders: true,
        editMustAsk: mustAsk || options.decisionReasonType === 'mode' || ctx.planning,
        linkedWorktrees: config.linkedWorktrees,
        workingFolders: config.additionalDirectories,
        guard: () => sandboxDecision(toolName, config),
      });
      if (decision.behavior === 'deny') return { behavior: 'deny' as const, message: decision.message };
      if (decision.behavior === 'allow') return { behavior: 'allow' as const, updatedInput: input };

      // Forward to the permission handler (which prompts the user).
      // The session manager assigns the canonical requestId; we pass an empty
      // placeholder that will be overwritten by onPermissionRequest.
      const response = await config.onPermissionRequest({
        requestId: '',
        toolName,
        toolUseId: options.toolUseID,
        toolInput: input,
        decisionReason: options.decisionReason,
        suggestions: options.suggestions,
        isPlanExecution: toolName === 'ExitPlanMode',
        toolCategory: category,
        planText: toolName === 'ExitPlanMode' && typeof input.plan === 'string' ? input.plan : undefined,
        mustAsk,
      }, options.signal);
      // updatedPermissions are the SDK's own suggestions above, handed back
      // when the user picks Always allow.
      return response.behavior === 'allow'
        ? { ...response, updatedPermissions: response.updatedPermissions as SdkPermissionUpdate[] | undefined }
        : response;
    };

    // Without the project's settings the CLI leaves out its CLAUDE.md too, so
    // the agent is told to read it, and the limits they set are passed on.
    const projectLimits = config.skipProjectSettings ? await claudeProjectLimits(config.cwd) : null;
    const instructionsNote = config.skipProjectSettings ? unloadedInstructionsNote(config.cwd) : '';
    const appendSystemPrompt = [config.appendSystemPrompt, instructionsNote].filter(Boolean).join('\n\n');

    // Build SDK query options
    const systemPrompt = config.customSystemPrompt
      ? [config.customSystemPrompt, instructionsNote].filter(Boolean).join('\n\n')
      : appendSystemPrompt
        ? { type: 'preset' as const, preset: 'claude_code' as const, append: appendSystemPrompt }
        : { type: 'preset' as const, preset: 'claude_code' as const };

    const learned = this.learnedFor(config.model);
    const thinkingDisplay = thinkingDisplayFor(config.thinkingSummaries);
    const { thinking, effort } = reasoningOptionsFor(config.model, config.controls, learned, thinkingDisplay);
    // Default effort is the model's own, as picking Default mid-thread gives
    // (setControl): cleared before the first message, so an effort saved in
    // Claude Code's settings doesn't apply at the start only.
    const clearEffort = !effort && claudeModelCaps(config.model, learned).effortLevels.length > 0;
    let openInput = () => {};
    const inputOpen = new Promise<void>((resolve) => { openInput = resolve; });
    // Prompts taken before then: out of the stream, so a Stop can drop them.
    let held: SDKUserMessage[] | null = [];
    let prompted = false;
    const releaseHeld = () => {
      const messages = held ?? [];
      held = null;
      try {
        for (const message of messages) inputController?.enqueue(message);
      } catch (e) {
        logger.warn('[ClaudeCodeAdapter] the query ended before it took its prompt:', e);
      }
    };
    void inputOpen.then(releaseHeld);
    const fastMode = config.controls?.[CONTROL_IDS.speed] === 'fast' && supportsFastMode(config.model, learned);
    // Skills turned off in Grove are off for the model and for /, by name.
    // A deny list rather than the `skills` allowlist, so every other skill
    // stays on, including one added while the thread runs.
    const skillOverrides = config.disabledSkills?.length
      ? Object.fromEntries(config.disabledSkills.map((name) => [name, 'off' as const]))
      : null;
    // From the folders as they are now (takeFolders).
    const permissionSettings = () => {
      const deny = [
        ...(config.protectedEditRoots ?? []).flatMap((root) => editDenyRule(root) ?? []),
        ...(projectLimits?.deny ?? []),
      ];
      return {
        ...(deny.length > 0 ? { deny } : {}),
        ...(projectLimits?.ask.length ? { ask: projectLimits.ask } : {}),
      };
    };
    const permissions = permissionSettings();
    const flagSettings = {
      ...(fastMode ? { fastMode: true } : {}),
      ...(skillOverrides ? { skillOverrides } : {}),
      // Deny rules hold in every permission mode, bypassPermissions too
      // (https://code.claude.com/docs/en/permission-modes).
      ...(Object.keys(permissions).length > 0 ? { permissions } : {}),
      ...(projectLimits?.attribution !== undefined ? { attribution: projectLimits.attribution as Settings['attribution'] } : {}),
    };

    // The prompts Claude has scheduled for itself (claude-schedules.ts).
    const schedules = new ScheduleTracker(config.resumeSessionId ? config.scheduledPrompts ?? [] : []);

    const q: Query = queryFn({
      prompt: afterGate(readableStreamToAsyncIterable(inputStream), inputOpen),
      options: {
        cwd: config.cwd,
        ...(config.additionalDirectories?.length ? { additionalDirectories: [...config.additionalDirectories] } : {}),
        abortController,
        includePartialMessages: true,
        // Subagents' text and thinking too, not only their tool calls: the
        // thread shows each subagent's own thread in a panel. Without this
        // the CLI sends them for background subagents only.
        forwardSubagentText: true,
        // We render a per-task stop control (see stopTask below), so an
        // interrupt only aborts the current turn and leaves background
        // tasks running. Without this the CLI fails closed and kills them.
        perTaskStopAffordance: true,
        settingSources: config.skipProjectSettings ? ['user'] : ['user', 'project', 'local'],
        systemPrompt,
        permissionMode: toSdkPermissionMode(config.permissionMode),
        ...(config.model ? { model: config.model } : {}),
        ...(supportsLargeContext(config.model) ? { betas: [CONTEXT_1M_BETA] } : {}),
        ...(config.outputFormat ? { outputFormat: config.outputFormat } : {}),
        // One suggestion after each turn's result, made from the turn's
        // prompt cache. The CLI still holds it back on a thread's first
        // turn, in plan mode and near the plan's usage limit.
        ...(config.promptSuggestions ? { promptSuggestions: true } : {}),
        ...(thinking ? { thinking } : {}),
        ...(effort ? { effort } : {}),
        ...(Object.keys(flagSettings).length > 0 ? { settings: flagSettings } : {}),
        ...(config.sandbox ? { sandbox: config.sandbox } : {}),
        ...(mcpServers ? { mcpServers } : {}),
        ...(config.resumeSessionId ? { resume: config.resumeSessionId } : {}),
        // Truncating resume (rewind): keep the conversation up to and including
        // the given chain-entry uuid and fork to a new session id, so the old
        // (pre-rewind) session stays intact on disk.
        ...(config.resumeSessionId && config.resumeAtUuid
          ? { resumeSessionAt: config.resumeAtUuid, forkSession: true }
          : {}),
        canUseTool,
        hooks: {
          PreToolUse: [{
            hooks: [...(config.beforeToolUse ? [limitHook(config.beforeToolUse)] : []), refusalHook(checkRules)],
            // Seconds. Longer than Grove waits for an answer to a limit
            // (PERMISSION_TIMEOUT_MINUTES), so Grove settles it first. Claude
            // Code goes ahead with a call whose hook ran out of time.
            timeout: PERMISSION_TIMEOUT_MINUTES * 60 + 60,
          }, ...(config.beforeProjectEdit ? [{
            hooks: [projectEditHook(beforeProjectEdit)],
            timeout: (PERMISSION_TIMEOUT_MINUTES + LINK_SETUP_MINUTES) * 60 + 60,
          }] : [])],
          Stop: [{ hooks: [schedulesHook((crons) => schedules.turnEnding(crons))] }],
          ...(config.onProjectSettingsChange ? { ConfigChange: [{ hooks: [projectSettingsHook(config.onProjectSettingsChange)] }] } : {}),
        },
        // Without a handler the SDK declines every elicitation.
        ...(config.onElicitation ? {
          onElicitation: async (request: SdkElicitationRequest, { signal }: { signal: AbortSignal }) => {
            const { action, content } = await config.onElicitation!(toMcpElicitationRequest(request), signal);
            return { action, ...(action === 'accept' && content ? { content } : {}) };
          },
        } : {}),
        spawnClaudeCodeProcess: (o: SpawnOptions) => {
          agentProcess = spawnClaudeCodeProcess(o, (data) => logger.debug(`[ClaudeCodeAdapter] SDK stderr: ${data}`));
          agentExe = claudeProcessExe(o.command);
          return agentProcess;
        },
        env: {
          ...this.agentEnv(cleanEnv()),
          CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
          // "By default, CLAUDE.md files from these directories are not
          // loaded" (https://code.claude.com/docs/en/memory).
          ...(config.additionalDirectoryInstructions && config.additionalDirectories?.length
            ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' }
            : {}),
          ...this.savedKeyEnv(),
          ...(config.extraEnv ?? {}),
        },
        stderr: (data: string) => {
          logger.debug(`[ClaudeCodeAdapter] SDK stderr: ${data}`);
        },
      },
    });

    const beforeInput: Promise<unknown>[] = [];
    if (clearEffort && typeof q.applyFlagSettings === 'function') {
      beforeInput.push(within(
        q.applyFlagSettings({ effortLevel: null })
          .catch((err: unknown) => { logger.debug('[ClaudeCodeAdapter] could not apply Default effort:', err); }),
        EFFORT_RESET_TIMEOUT_MS,
      ));
    }

    // Learn the current model list from the CLI (once per run).
    this.refreshModelsFrom(q);
    // Each model's context window, from the turns' usage (getModels).
    const learnContextWindows = (usage: Parameters<ClaudeCodeAdapter['learnContextWindows']>[0]) => {
      this.learnContextWindows(usage);
    };

    // Message context for the transform function
    const ctx: MessageContext = {
      toolUseMap: new Map(),
      groveMode: config.permissionMode,
      planning: config.permissionMode === 'plan',
      cost: new RunningCost(config.resumeSessionId ? (config.priorCostUsd ?? null) : null),
      tokens: new RunningTokens(config.resumeSessionId ? (config.priorTokens ?? null) : null),
      models: new RunningModels(config.resumeSessionId ? (config.priorModels ?? null) : null),
      ...(config.resumeSessionId ? {
        start: {
          costUsd: config.priorCostUsd ?? 0,
          tokens: config.priorTokens ?? { input: 0, output: 0 },
          unusable: !!config.resumeAtUuid || typeof config.priorCostUsd !== 'number' || !config.priorTokens,
        },
      } : {}),
      authErrorMessage: this.authErrorMessage,
    };

    // What a resumed conversation counts on from is what its transcript kept,
    // and the CLI only writes that as it exits by itself. After a sleep, a
    // close or anything else that killed it, that is an older total or none,
    // and a rewind's fork starts from the total before the rewind. So ask,
    // ahead of the first prompt. An answer that comes once Claude has begun
    // to reply may count part of the turn, and isn't used.
    let replying = false;
    const askStartingTotals = async () => {
      let refused = false;
      const answered = await within(askTotals(q).then((totals) => {
        if (totals && ctx.start && !replying) countFrom(ctx, totals.costUsd, totals.modelUsage);
        else refused = !totals;
      }, (err: unknown) => {
        refused = true;
        logger.debug('[ClaudeCodeAdapter] could not read the running totals:', err);
      }), STARTING_TOTALS_TIMEOUT_MS);
      // A CLI that can't say is taken to have kept the thread's own totals.
      // One that could, and hasn't yet, may hold any.
      if (!answered && !refused && ctx.start) ctx.start.unusable = true;
    };
    if (ctx.start) beforeInput.push(askStartingTotals());
    if (beforeInput.length > 0) void Promise.all(beforeInput).then(openInput);
    else openInput();

    // Create the async event generator
    // Steers sent into the running turn, and the result held while one is
    // unread (claude-steers.ts).
    const steers = new SteerTracker();
    // A prompt was sent that no result has answered yet.
    let promptWaiting = false;

    function* handleMessage(message: SDKMessage): Generator<AdapterEvent> {
      // Capture session ID from system_init
      if (message.type === 'system' && message.subtype === 'init') {
        sessionId = message.session_id;
        // One opens every turn, a slash command's and one Claude starts by
        // itself included, and none comes without a turn.
        yield { type: 'turn_started' };
      }
      // Its result isn't the prompt's: the prompt's own turn comes next. What
      // it cost, if anything, is in the running totals of that turn's result.
      if (isEmptyNotificationTurn(message)) {
        if (!promptWaiting) yield { type: 'turn_empty' };
        return;
      }
      if (message.type === 'result') promptWaiting = false;
      if (message.type === 'result' && message.modelUsage) learnContextWindows(message.modelUsage);

      // The conversation to resume is gone. Say so instead of passing on
      // the error result, so the session manager can start a new one.
      const missing = config.resumeSessionId ? missingConversationError(message) : null;
      if (missing) throw new ResumeNotFoundError(missing);

      schedules.observe(message, ctx.toolUseMap);
      const scheduled = schedules.takeChange();
      if (scheduled) yield { type: 'scheduled_prompts', prompts: scheduled };

      if (message.type === 'assistant' || message.type === 'stream_event') replying = true;
      yield* transformMessage(message, ctx);
    }

    function* handleObservation(seen: SteerObservation): Generator<AdapterEvent> {
      yield* seen.events;
      for (const message of seen.pass) yield* handleMessage(message);
    }

    async function* eventGenerator(): AsyncGenerator<AdapterEvent> {
      const messages = q[Symbol.asyncIterator]();
      // A read still waiting for the next message: kept across a hold that
      // ran out, asked for afresh after each message is handled.
      let pending: Promise<IteratorResult<SDKMessage>> | null = null;
      // When a held result goes out anyway: STEER_HOLD_MS from when it was
      // held, however many other messages (a subagent's) arrive meanwhile.
      let holdUntil: number | null = null;
      try {
        for (;;) {
          pending ??= messages.next();
          if (!steers.holding) holdUntil = null;
          else holdUntil ??= Date.now() + STEER_HOLD_MS;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const step = await (holdUntil !== null
            ? Promise.race([pending, new Promise<'hold-over'>((resolve) => { timer = setTimeout(() => resolve('hold-over'), Math.max(0, holdUntil! - Date.now())); })])
            : pending);
          clearTimeout(timer);
          if (step === 'hold-over') {
            holdUntil = null;
            yield* handleObservation(steers.holdOver());
            continue;
          }
          pending = null;
          if (step.done) break;
          const message = step.value;
          if (abortController.signal.aborted) break;

          // A subagent's token stream makes no events (see transformMessage):
          // skip it before any other work. The SDK has parsed it already.
          if (message.type === 'stream_event' && message.parent_tool_use_id) continue;

          yield* handleObservation(steers.observe(message));
        }
        // A result still held when the stream ends goes out with it.
        if (!abortController.signal.aborted) yield* handleObservation(steers.release());
      } finally {
        // As for await does on an early exit: close the query. Not waited on
        // while a read is still out, which would wait for that message.
        if (pending) void messages.return?.();
        else await messages.return?.();
      }
    }

    // Only while it runs: once it has exited, Windows can give its PID to an
    // unrelated process.
    const runningPid = () =>
      agentProcess?.exitCode === null && agentProcess.signalCode == null ? agentProcess.pid : undefined;

    // Whether the live query's thinking is held back: off, or a fixed budget
    // (Haiku 4.5's levels). setControl keeps it up to date, and setModel
    // lifts it for a model with no Thinking control to do so.
    let thinkingLimited = thinking?.type === 'disabled' || thinking?.type === 'enabled';
    const learnedFor = (model: string) => this.learnedFor(model);
    // The CLI reads the project's settings again with these, changed ones
    // Grove holds back included. Then the run is about to restart, which
    // takes the new value too.
    const applySettings = async (flags: Parameters<Query['applyFlagSettings']>[0]): Promise<boolean> => {
      const mayApply = await (config.onProjectSettingsChange?.() ?? Promise.resolve(true)).catch(() => false);
      if (mayApply) await q.applyFlagSettings(flags);
      return mayApply;
    };

    const handle: AgentQueryHandle = {
      events: eventGenerator(),

      async takeFolders() {
        // The whole of `permissions`: a flag setting replaces the one before.
        const took = await applySettings({ permissions: { ...permissionSettings(), additionalDirectories: [...(config.additionalDirectories ?? [])] } });
        // A sandbox's folders are set as it starts.
        return took && !config.sandbox;
      },

      sendMessage(message: UserMessage) {
        if (!inputController) {
          console.warn('[ClaudeCodeAdapter] sendMessage called but inputController is null — message dropped');
          return;
        }

        const input = {
          type: 'user',
          session_id: sessionId ?? '',
          message: { role: 'user', content: userMessageContent(message) },
          parent_tool_use_id: null,
        } as SDKUserMessage;
        promptWaiting = true;
        prompted = true;
        if (held) held.push(input);
        else inputController.enqueue(input);
      },

      steer(message: UserMessage, uuid: string) {
        // Thrown, so the session manager queues it for the next turn rather
        // than waiting on a read that can't come.
        if (!inputController) throw new Error("the agent's input is closed");
        releaseHeld(); // it follows the prompt it steers
        // 'next': read once the tool calls in flight finish. 'now' would
        // cancel them and report them refused (claude-steers.ts). Tracked
        // only once it is in the stream.
        inputController.enqueue({
          type: 'user',
          uuid,
          priority: 'next',
          session_id: sessionId ?? '',
          message: { role: 'user', content: userMessageContent(message) },
          parent_tool_use_id: null,
        } as SDKUserMessage);
        steers.add(uuid);
      },

      abort() {
        abortController.abort();
      },

      async interrupt() {
        // Not given to the agent yet, which has nothing else to stop: it is
        // only starting.
        if (held?.length) {
          held = [];
          promptWaiting = false;
          return 'unsent';
        }
        // Cancels the in-flight turn via a control request but leaves the
        // process running, so a follow-up message resumes instantly.
        await q.interrupt();
      },

      async stopTask(taskId: string) {
        // Stops one background task; the SDK follows up with a
        // task_notification (status 'stopped') for it.
        await q.stopTask(taskId);
      },

      close() {
        held = null;
        try { inputController?.close(); } catch { /* may already be closed */ }
        try { q.close(); } catch { /* may already be closed */ }
      },

      getSessionId() {
        return sessionId;
      },

      processId: runningPid,

      async killProcessTree() {
        const proc = agentProcess;
        return proc && (await proc.killTree()) ? proc.pid : undefined;
      },

      processExe() {
        return agentExe;
      },

      closeInput() {
        if (!inputController) return;
        releaseHeld();
        try {
          inputController.close();
          inputController = null;
        } catch { /* may already be closed */ }
      },

      async setModel(model: string) {
        await q.setModel(model);
        ctx.model = { id: model, picked: true };
        // A model with no Thinking control (one that always thinks, or one
        // the SDK hasn't described) leaves the user no way to lift an Off or
        // a fixed budget kept from the last model, and the models that always
        // think reject both. Go back to the model's own default, as a query
        // started on it would. The switch itself has happened either way.
        if (thinkingLimited && !claudeModelCaps(model, learnedFor(model)).thinkingOff) {
          try {
            await q.setMaxThinkingTokens(null, thinkingDisplay);
            thinkingLimited = false;
          } catch (e) {
            logger.warn(`[ClaudeCodeAdapter] Couldn't turn thinking back on after switching to ${model}:`, e);
          }
        }
      },

      async setPermissionMode(mode) {
        const before = ctx.groveMode;
        ctx.groveMode = mode;
        try {
          await q.setPermissionMode(toSdkPermissionMode(mode));
          ctx.planning = mode === 'plan';
        } catch (e) {
          if (ctx.groveMode === mode) ctx.groveMode = before;
          throw e;
        }
      },

      async setControl(controlId: string, value: string) {
        switch (controlId) {
          case CONTROL_IDS.thinking:
            // The runtime token control can't express 'adaptive'; null clears
            // the limit so the provider default (adaptive on capable models)
            // applies until the next query start passes the full config.
            // A session that started with thinking off has no display set,
            // so turning it on must send it again.
            {
              const tokens = THINKING_LEVEL_TOKENS[value as ThinkingLevel] ?? null;
              await q.setMaxThinkingTokens(tokens, value === 'off' ? undefined : thinkingDisplay);
              thinkingLimited = tokens !== null;
            }
            return;
          case CONTROL_IDS.effort:
            // Session-scoped; 'max' is accepted here though never persisted
            // to Claude Code's own settings files. null goes back to the
            // model's own default effort, as a thread starting on Default
            // gets (start).
            await applySettings({ effortLevel: value === DEFAULT_EFFORT ? null : value as EffortLevel });
            return;
          case CONTROL_IDS.speed:
            await applySettings({ fastMode: value === 'fast' });
            return;
          default:
            throw new Error(`Unknown control "${controlId}" for Claude Code`);
        }
      },

      unreportedUsage() {
        // Nothing was asked of it, or it has exited: nothing to hear.
        if (held?.length || !prompted || runningPid() === undefined) return null;
        return (async () => {
          let figures: TurnFigures | null = null;
          const answered = await within(askTotals(q).then((totals) => {
            // Where the count starts isn't known, so neither is the turn's.
            if (totals && !ctx.start) figures = turnFigures(ctx, totals.costUsd, totals.modelUsage, true);
          }), UNREPORTED_USAGE_TIMEOUT_MS);
          if (!answered) logger.warn("[ClaudeCodeAdapter] the agent didn't say in time what it had used since its last turn ended");
          return figures;
        })();
      },

      async getUsage(): Promise<ProviderUsage | null> {
        // The SDK marks this control as experimental and says the name will
        // change. Probe for it so an SDK bump degrades to "no usage" instead
        // of throwing from the status bar.
        const fn = (q as unknown as Record<string, unknown>)['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'];
        if (typeof fn !== 'function') return null;
        // Without skipBehaviors it reads every transcript of the last seven
        // days, for figures Grove doesn't show.
        const res = await (fn as (opts: { skipBehaviors: boolean }) => Promise<ClaudeUsageResponse>).call(q, { skipBehaviors: true });
        return mapClaudeUsage(res);
      },

      async getContextTokens() {
        // 'full' counts each part (system prompt, tools, messages) with the
        // token-count API; 'summary' would only estimate them.
        const usage = await q.getContextUsage({ detail: 'full' });
        return usage.totalTokens;
      },

      async listSlashCommands(lastReported: readonly string[]) {
        // The same list as system_init's slash_commands (CLI 2.1.326), but
        // an MCP prompt is "server:prompt (MCP)" here and "mcp__server__prompt"
        // there, which is what runs it: those keep the last report's names.
        // Rows can share a name (a builtin and the user's own): once each.
        const live = (await q.supportedCommands()).map((c) => c.name).filter((name) => !name.endsWith(' (MCP)'));
        return [...new Set([...live, ...lastReported.filter((name) => name.startsWith('mcp__'))])];
      },

      async listMcpServers(): Promise<McpServerInfo[]> {
        const statuses = await q.mcpServerStatus();
        return statuses.map((s) => ({
          name: s.name,
          status: s.status,
          ...(s.error ? { error: s.error } : {}),
          ...(s.scope ? { scope: s.scope } : {}),
          ...(claudeMcpOrigin(s) ? { origin: claudeMcpOrigin(s) } : {}),
          ...(s.tools ? {
            toolCount: s.tools.length,
            tools: s.tools.map((t) => ({
              name: t.name,
              ...(t.description ? { description: t.description } : {}),
              ...(t.annotations?.readOnly ? { readOnly: true } : {}),
              ...(t.annotations?.destructive ? { destructive: true } : {}),
            })),
          } : {}),
        }));
      },

      async getContextBreakdown(): Promise<ContextBreakdown> {
        // 'summary' estimates each part locally, with no token-count calls.
        const [usage, statuses] = await Promise.all([
          q.getContextUsage({ detail: 'summary' }),
          q.mcpServerStatus(),
        ]);
        return contextBreakdownOf(usage, statuses.map((s) => s.name));
      },

      async getMcpContextCost(): Promise<McpServerContextCost[]> {
        // 'summary' estimates locally instead of calling the token-count API
        // for every category; close enough for a per-server figure.
        const [usage, statuses] = await Promise.all([
          q.getContextUsage({ detail: 'summary' }),
          q.mcpServerStatus(),
        ]);
        return mcpContextCostByServer(usage.mcpTools ?? [], statuses.map((s) => s.name));
      },

      async reconnectMcpServer(serverName: string) {
        await q.reconnectMcpServer(serverName);
      },

      async setMcpServerEnabled(serverName: string, enabled: boolean) {
        await q.toggleMcpServer(serverName, enabled);
      },

      async authenticateMcpServer(serverName: string) {
        // `mcpAuthenticate` is shipped in the SDK bundle but missing from its
        // public typings. It asks the CLI to start the OAuth flow with browser
        // opening suppressed and returns the URL for the host to open.
        const authenticate = (q as unknown as {
          mcpAuthenticate?: (name: string, redirectUri?: string) => Promise<McpAuthenticateResponse | undefined>;
        }).mcpAuthenticate;
        if (typeof authenticate !== 'function') {
          throw new Error('MCP sign-in is not supported by this version of the Claude Agent SDK');
        }
        const res = await authenticate.call(q, serverName);
        return {
          ...(res?.authUrl ? { authUrl: res.authUrl } : {}),
          callbackExpected: res?.callbackExpected === true,
        };
      },
    };

    return handle;
  }

  // ─── Skill management (.claude/skills/<name>/SKILL.md; new skills go in
  // the shared .agents/skills with a link here) ───

  async listSkills(worktreePath: string) {
    return skillsModule.listSkills(worktreePath, this.skillDirs);
  }

  async addSkill(worktreePath: string, def: SkillDefinition, userLinks?: readonly string[]) {
    return skillsModule.writeSkill(worktreePath, def, { ...this.skillDirs, userLinks });
  }

  // ─── MCP server configuration (delegates to `claude mcp` CLI) ───

  async listConfiguredMcpServers(cwd?: string): Promise<McpConfiguredServer[]> {
    // `claude mcp list` health-checks each server, so this can take seconds.
    // It starts those of the folder it runs in, so without a project it runs
    // in the user's own, not Grove's, which may be some project's.
    try {
      const { stdout } = await runClaudeCli('claude', ['mcp', 'list'], {
        cwd: cwd ?? homedir(),
        timeout: 60_000,
        idempotent: true,
        ...this.cliEnv(),
      });
      return await this.withTrustHints(parseMcpListOutput(stdout), cwd);
    } catch (e) {
      // It checks a few at a time and waits half a minute for one that hangs,
      // so some of those can use up the time. The list has to come all the
      // same: it is where the user removes them.
      const { timedOut, stdout } = e as Partial<ProcessResult>;
      if (!timedOut) throw e;
      const printed = await this.withTrustHints(parseMcpListOutput(stdout ?? ''), cwd);
      const configured = await claudeMcpServers(cwd, this.account?.configDir).catch(() => new Map<string, Record<string, unknown>>());
      const rest = [...configured].filter(([name]) => !printed.some((s) => s.name === name)).map(([name, config]) => uncheckedServer(name, config));
      if (printed.length + rest.length === 0) throw e;
      return [...printed, ...rest];
    }
  }

  /** Why Claude Code didn't check some of a project's servers. */
  private async withTrustHints(servers: McpConfiguredServer[], cwd: string | undefined): Promise<McpConfiguredServer[]> {
    if (!cwd || !servers.some((s) => s.status === 'not-checked' || s.status === 'needs-approval')) return servers;
    // Neither is checked in a folder the user hasn't trusted in Claude Code,
    // where one approved already still reads as waiting for approval.
    const settings = await readSettingsFile(localSettingsOf(cwd).file).catch((): Record<string, unknown> => ({}));
    const approved = (name: string) => settings.enableAllProjectMcpServers === true
      || (Array.isArray(settings.enabledMcpjsonServers) && settings.enabledMcpjsonServers.includes(name));
    const why = `Claude Code doesn't check servers in a folder you haven't trusted there. Threads in Grove Bench still connect it. To see its status here, run claude once in ${cwd} and say you trust the folder.`;
    return servers.map((s): McpConfiguredServer => {
      if (s.status === 'not-checked') return { ...s, statusHint: why };
      return s.status === 'needs-approval' && approved(s.name) ? { ...s, status: 'not-checked', statusHint: `Approved. ${why}` } : s;
    });
  }

  async addConfiguredMcpServer(opts: McpAddServerOpts): Promise<void> {
    const args = buildMcpAddArgs(opts);
    await runClaudeCli('claude', args, {
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      timeout: 30_000,
      ...this.cliEnv(),
    }).catch((e: unknown) => { throw new Error(mcpAddFailure(e, opts)); });
  }

  async removeConfiguredMcpServer(name: string, scope?: McpConfigScope, cwd?: string): Promise<McpConfigScope[] | void> {
    const managedBy = mcpServerManager(name);
    if (managedBy) {
      throw new Error(`${name} can't be removed from Grove Bench (${managedBy.label}). ${managedBy.hint}`);
    }
    validateMcpName(name);
    const args = ['mcp', 'remove', ...(scope ? ['-s', validateConfigScope(scope)] : []), quoteArg(name)];
    try {
      await runClaudeCli('claude', args, {
        // Where the list without a project came from: a server can be set up
        // for that folder alone.
        cwd: cwd ?? homedir(),
        timeout: 30_000,
        ...this.cliEnv(),
      });
    } catch (e) {
      const scopes = scope ? [] : scopesToPickFrom(e);
      if (scopes.length < 2) throw e;
      return scopes;
    }
  }

  // ─── Plugin management (delegates to `claude` CLI) ───

  /** Where the CLI is to change a plugin. A project's is changed from its
   *  folder. */
  private pluginAt({ scope, projectPath }: PluginPlace) {
    if (projectPath && !existsSync(projectPath)) throw new Error(`The project it is installed in, ${projectPath}, wasn't found.`);
    return { args: ['--scope', validateConfigScope(scope)], options: { ...(projectPath ? { cwd: projectPath } : {}), ...this.cliEnv() } };
  }

  async listPlugins(): Promise<{ installed: Array<{ id: string; name?: string; enabled?: boolean }>; available: unknown[] }> {
    const { stdout } = await runClaudeCli('claude', ['plugin', 'list', '--json', '--available'], { idempotent: true, timeout: 60_000, ...this.cliEnv() });
    let parsed: unknown;
    try { parsed = JSON.parse(stdout); } catch { /* said below */ }
    if (!isRecord(parsed)) throw new Error("Claude Code's answer wasn't a list of plugins. Updating Claude Code may help.");
    // The CLI's own JSON: a part that isn't there, or isn't a list, reads as empty.
    return {
      installed: await this.withProjectStates(Array.isArray(parsed.installed) ? parsed.installed as ListedPlugin[] : []),
      available: Array.isArray(parsed.available) ? parsed.available : [],
    };
  }

  /** `installed` with whether each project's plugins are on, which the CLI
   *  only says in the project's folder: anywhere else it says off. Left unsaid
   *  for a folder that has gone, or that isn't read in time. */
  private async withProjectStates(installed: ListedPlugin[]): Promise<ListedPlugin[]> {
    const folders = [...new Set(installed.map((p) => p?.projectPath).filter((p) => typeof p === 'string'))];
    if (folders.length === 0) return installed;
    const until = Date.now() + PROJECT_PLUGINS_TIMEOUT_MS;
    const lists = new Map<string, ListedPlugin[]>();
    const readNext = async (): Promise<void> => {
      const folder = folders.shift();
      if (folder === undefined) return;
      const left = until - Date.now();
      if (left <= 0) return;
      try {
        // A folder on a network drive can take long just to be looked up.
        if (await within(access(folder), left)) {
          const { stdout } = await runClaudeCli('claude', ['plugin', 'list', '--json'], { cwd: folder, idempotent: true, timeout: Math.max(1, until - Date.now()), ...this.cliEnv() });
          const parsed: unknown = JSON.parse(stdout);
          const list = isRecord(parsed) ? parsed.installed : parsed;
          if (Array.isArray(list)) lists.set(folder, list as ListedPlugin[]);
        }
      } catch { /* left unsaid */ }
      return readNext();
    };
    await Promise.all(Array.from({ length: PROJECT_PLUGINS_AT_ONCE }, readNext));
    return installed.map((plugin) => {
      const { projectPath, id, scope } = plugin ?? {};
      if (typeof projectPath !== 'string') return plugin;
      const there = lists.get(projectPath)?.find((p) => p?.id === id && p.scope === scope && p.projectPath === projectPath);
      return { ...plugin, enabled: there?.enabled };
    });
  }

  async installPlugin(pluginId: string, scope = 'user'): Promise<void> {
    await runClaudeCli('claude', ['plugin', 'install', validatePluginId(pluginId), '--scope', validateConfigScope(scope)], this.cliEnv());
  }

  async uninstallPlugin(pluginId: string, place: PluginPlace): Promise<void> {
    const { args, options } = this.pluginAt(place);
    await runClaudeCli('claude', ['plugin', 'uninstall', validatePluginId(pluginId), ...args], options);
  }

  async enablePlugin(pluginId: string, place: PluginPlace): Promise<void> {
    const { args, options } = this.pluginAt(place);
    await runClaudeCli('claude', ['plugin', 'enable', validatePluginId(pluginId), ...args], options);
  }

  async disablePlugin(pluginId: string, place: PluginPlace): Promise<void> {
    const { args, options } = this.pluginAt(place);
    await runClaudeCli('claude', ['plugin', 'disable', validatePluginId(pluginId), ...args], options);
  }

  // ─── Text generation (for memory extraction) ───

  async generateText(systemPrompt: string, userMessage: string, options?: GenerateTextOptions): Promise<string> {
    const queryFn = await getQuery();

    const abortController = new AbortController();
    if (options?.abortSignal) {
      options.abortSignal.addEventListener('abort', () => abortController.abort());
    }

    const q = queryFn({
      prompt: oneMessage(userMessage),
      options: await this.textQueryOptions(systemPrompt, options, abortController),
    });

    const promptChars = systemPrompt.length + userMessage.length;
    return collectGeneratedText(logTextUsage(watchStart(q, options ?? {}), options?.purpose, promptChars), this.authErrorMessage);
  }

  /** The SDK's startup() runs the CLI and its initialize handshake now, and
   *  writes the message to the ready process when it comes. The init message
   *  may have gone by then, so the agent counts as up once startup() is done. */
  prepareText(systemPrompt: string, options?: PrepareTextOptions): PreparedText {
    const abortController = new AbortController();
    const warm = Promise.all([getSdk(), this.textQueryOptions(systemPrompt, options, abortController)])
      .then(([sdk, queryOptions]) => sdk.startup({ options: queryOptions }));
    warm.catch(() => { /* send reports it; close has nothing to end */ });
    let state: 'waiting' | 'sent' | 'closed' = 'waiting';
    return {
      send: async (userMessage, sendOptions) => {
        if (state !== 'waiting') throw new Error('This text request was already sent or closed');
        state = 'sent';
        const onAbort = () => abortController.abort();
        sendOptions?.abortSignal?.addEventListener('abort', onAbort, { once: true });
        if (sendOptions?.abortSignal?.aborted) onAbort();
        try {
          const handle = await warm;
          if (abortController.signal.aborted) {
            handle.close();
            throw new Error('Aborted');
          }
          sendOptions?.onStarted?.();
          const q = handle.query(oneMessage(userMessage));
          const promptChars = systemPrompt.length + userMessage.length;
          return await collectGeneratedText(
            logTextUsage(watchStart(q, { onModel: sendOptions?.onModel }), options?.purpose, promptChars),
            this.authErrorMessage,
          );
        } finally {
          sendOptions?.abortSignal?.removeEventListener('abort', onAbort);
        }
      },
      close: () => {
        if (state !== 'waiting') return;
        state = 'closed';
        void warm.then((handle) => handle.close(), () => {});
      },
    };
  }

  /** Query options for a one-turn text request (generateText, prepareText). */
  private async textQueryOptions(systemPrompt: string, options: PrepareTextOptions | undefined, abortController: AbortController): Promise<import('@anthropic-ai/claude-agent-sdk').Options> {
    const cwd = options?.cwd ?? process.cwd();
    const useProject = await mayUseProjectSettings(this, cwd);
    // `env` replaces the inherited environment rather than merging.
    const env = {
      ...(this.account ? this.agentEnv(process.env) : process.env),
      ...this.savedKeyEnv(),
      ...textGenerationEnv(options),
    };
    return {
      cwd,
      abortController,
      systemPrompt,
      ...(useProject ? {} : { settingSources: ['user'] }),
      ...TEXT_GENERATION_OPTIONS,
      ...(options?.brief ? textReasoningOptions(options.model, this.learnedFor(options.model)) : {}),
      ...(options?.model ? { model: options.model } : {}),
      env,
      spawnClaudeCodeProcess: (o: SpawnOptions) => spawnClaudeCodeProcess(o),
    };
  }

  // ─── Conversation title ───

  async getConversationTitle(providerSessionId: string, cwd: string): Promise<string | null> {
    // The SDK reads transcripts in Grove's own process, from the folder in
    // Grove's CLAUDE_CONFIG_DIR, and takes no folder of its own. An account's
    // transcripts are elsewhere, so Grove names those threads itself.
    if (this.account) return null;
    const sdk = await getSdk();
    return titleFromSessions(await sdk.listSessions(titleListOptions(cwd)), providerSessionId);
  }

  // ─── Project settings ───

  projectRuns(cwd: string, linked?: readonly import('./types.js').LinkedFolder[]): Promise<import('./types.js').ProjectRuns | null> {
    return claudeProjectRuns(cwd, linked);
  }

  trustsProject(folder: string): Promise<boolean> {
    return claudeTrustsFolder(folder, this.account?.configDir);
  }

  // ─── Worktree configuration ───

  async generateWorktreeSettings(wtPath: string, repoPath?: string): Promise<void> {
    const fs = await import('node:fs/promises');
    const { file: settingsPath, outside } = localSettingsOf(wtPath);
    if (outside) {
      // The thread works without: commits get Claude Code's own attribution,
      // and the project's MCP servers stay pending.
      logger.warn(`[ClaudeCodeAdapter] ${settingsPath} leads outside the worktree, so its settings aren't written`);
      return;
    }

    // The worktree gets its own settings.local.json, so carry over the
    // project's .mcp.json approvals or its servers stay pending in every
    // conversation (an SDK session can't show the CLI's approval prompt).
    const approvals = repoPath
      ? mcpjsonApprovalsFrom(await readSettingsFile(path.join(repoPath, '.claude', 'settings.local.json')).catch(() => ({})))
      : {};

    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(
      settingsPath,
      JSON.stringify(
        {
          attribution: {
            commit: '',
            pr: '',
          },
          ...approvals,
        },
        null,
        2
      )
    );
  }

  async updateWorktreeSettings(wtPath: string): Promise<void> {
    const { file: settingsPath, outside } = localSettingsOf(wtPath);
    if (outside) return; // not one Grove wrote
    // A file we can't parse is the user's to fix; overwriting it would lose their settings.
    const next = withoutLegacyDenyRules(await readSettingsFile(settingsPath));
    // Atomic: another thread on this checkout may be starting Claude Code,
    // which reads the file.
    if (next) await writeFileAtomic(settingsPath, JSON.stringify(next, null, 2));
  }

  async approveProjectMcpServer(name: string, dirs: string[]): Promise<void> {
    if (!name) throw new Error('Server name is required');
    const fs = await import('node:fs/promises');
    const all = dirs.map(localSettingsOf);
    // Checked first, so a refusal changes nothing.
    const refused = all.find((s) => s.outside);
    if (refused) throw new Error(`${refused.file} leads outside the project through a link, and Grove doesn't write there. Put a .claude folder of the project's own in its place, or approve the server in Claude Code.`);
    for (const { file: settingsPath } of all) {
      // A file we can't parse is the user's to fix; overwriting it would lose their settings.
      const current = await readSettingsFile(settingsPath);
      await fs.mkdir(path.dirname(settingsPath), { recursive: true });
      await fs.writeFile(settingsPath, JSON.stringify(withMcpjsonApproval(current, name), null, 2));
    }
  }
}
