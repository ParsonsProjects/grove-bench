/**
 * Agent adapter interfaces.
 *
 * Any AI agent (Claude Code, Codex CLI, Aider, Gemini CLI, etc.) can be
 * plugged into Grove Bench by implementing the AgentAdapter interface.
 */
import type { ToolView } from '../../shared/tool-view.js';
import type { SkillDirs } from '../skills.js';
import type { MemorySearchOptions, MemorySearchResult } from '../memory-search.js';
import type { FollowUp, FollowUpPriority } from '../../shared/follow-ups.js';
import type { PreviewEmulation } from '../../shared/preview-emulation.js';
import type { AgentStage, AgentEvent, MemoryEntry, ModelTotals, ScheduledPrompt, TokenCounts, PermissionMode, PluginPlace, ControlDescriptor, ProviderUsage, McpServerInfo, McpAuthStartResult, McpConfiguredServer, McpAddServerOpts, McpConfigScope, McpElicitationRequest, McpElicitationResponse, McpServerContextCost, McpSupport, SkillDefinition, SkillInfo, ToolCategory, ToolRule, ImageAttachment, ImageMediaType } from '../../shared/types.js';
import type { ShellCommand } from '../../shared/shell-command.js';

// ─── Capability Flags ───

export interface AgentCapabilities {
  /** Supports permission prompting via canUseTool callback */
  permissions: boolean;
  /** Supports switching permission modes at runtime */
  permissionModes: boolean;
  /** Supports resuming a previous conversation */
  resume: boolean;
  /** Can resume a conversation cut off at an earlier point, forgetting the
   *  turns after it (AdapterConfig.resumeAtUuid). Rewinding a conversation on
   *  an agent without it starts the agent on a new conversation. */
  rewind?: boolean;
  /** Supports switching models at runtime */
  modelSwitching: boolean;
  /** Supports adjusting the thinking/reasoning level at runtime */
  thinking: boolean;
  /** Can return a readable summary of the model's thinking, switched by the
   *  showThinkingSummaries setting (see AdapterConfig.thinkingSummaries). */
  thinkingSummaries?: boolean;
  /** Guesses the user's next prompt itself after each turn, as a
   *  prompt_suggestion event (see AdapterConfig.promptSuggestions). Grove
   *  asks other agents for one with a background request instead
   *  (session-prompt-suggestions.ts). */
  promptSuggestions?: boolean;
  /** Supports plugins/extensions */
  plugins: boolean;
  /** Supports packaged skill instructions (discovery via listSkills, authoring
   *  via addSkill, and turning them off with AdapterConfig.disabledSkills). */
  skills?: boolean;
  /** Reports account-level plan usage windows (see AgentQueryHandle.getUsage) */
  usage?: boolean;
  /** Has a command (/compact) that replaces the conversation so far with a
   *  summary to free context. The UI offers it only for these agents, or one
   *  that lists a `compact` command itself. */
  compact?: boolean;
  /** Takes a message into a turn that is already running, read once its
   *  current tool calls finish (AgentQueryHandle.steer). Other agents queue
   *  it for the next turn. */
  steering?: boolean;
  /** False: saying no to a request tells the agent only that, without the
   *  message (PermissionResponse). What the user typed with it is then sent
   *  as their next message (messageStore.submitReply). */
  denyMessages?: boolean;
  /** Supports image attachments in messages */
  imageAttachments: boolean;
  /** Supports structured JSON output */
  structuredOutput: boolean;
  /** Supports sandbox/restricted execution */
  sandbox: boolean;
  /** Can load the project instructions (CLAUDE.md) of the folders in
   *  AdapterConfig.additionalDirectories itself, when
   *  AdapterConfig.additionalDirectoryInstructions asks. Other agents are
   *  told which files to read instead. */
  additionalDirectoryInstructions?: boolean;
  /** Has no system prompt: gets AdapterConfig.appendSystemPrompt with the
   *  first message of a conversation, and not again when it is resumed. */
  instructionsByMessage?: boolean;
  /** The user can add other accounts with this provider, each run as its own
   *  agent (Settings > Agents, claude-accounts.ts). */
  accounts?: boolean;
}

// ─── Model Info ───

export interface ModelInfo {
  id: string;
  label: string;
  /** Optional grouping, e.g. "Claude", "GPT" */
  family?: string;
  /** Context window in tokens; display fallback until the SDK reports the real value */
  contextWindow?: number;
}

// ─── Permission Handling ───

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolUseId: string;
  toolInput: Record<string, unknown>;
  decisionReason?: string;
  suggestions?: unknown[];
  /** Set by the adapter when this permission is for executing a plan. */
  isPlanExecution?: boolean;
  /** Adapter-agnostic tool category for renderer display logic. */
  toolCategory?: ToolCategory;
  /** What the call does, for adapters whose tools aren't Claude Code's (see
   *  shared/tool-view.ts). Read-safe mode and the prompt's display use it. */
  toolView?: ToolView;
  /** Plan text extracted by the adapter for plan execution permissions. */
  planText?: string;
  /** The user's or the project's own settings ask for a prompt here (an
   *  `ask` rule or a hook), or a yes would hold beyond this call, so
   *  Read-safe mode doesn't answer for the user. */
  mustAsk?: boolean;
}

/** The user's answer. For a question (toolCategory 'question', its choices
 *  in toolView.questions) the answer comes back as a deny whose message is
 *  what the user picked or typed: Claude Code hands that message to the
 *  model as the tool's result. */
export type PermissionResponse =
  | { behavior: 'allow'; updatedInput: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: 'deny'; message: string };

/** `signal` aborts when the agent stops waiting for the answer (it stopped
 *  the subagent that asked), for an agent that says so. */
export type PermissionHandler = (request: PermissionRequest, signal?: AbortSignal) => Promise<PermissionResponse>;

/** Ask the user to answer an MCP elicitation. `signal` aborts when the agent
 *  stops waiting (the server gave up or the query ended). */
export type ElicitationHandler = (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResponse>;

// ─── User Message ───

export interface UserMessage {
  text: string;
  images?: MessageImage[];
  /** Other files attached to the message, already saved to disk. See
   *  file-attachments.ts for how each adapter passes them on. */
  files?: MessageFile[];
  /** Bytes of audio that may already be inline in the agent's conversation
   *  (audioSentInline), so the inline budget holds across restarts. */
  audioInHistory?: number;
  /** Set when the text leads with the transcript an agent gets after a switch
   *  (agent-handoff.ts). `ifNew`: the text to send instead when the session
   *  the agent was to carry on in can't be reopened, with all of it. */
  handoff?: { ifNew: string };
}

/** An image attached to a message. `path` is its saved copy, for an agent
 *  that can't take images but can be given a file's path. */
export type MessageImage = ImageAttachment & { path?: string };

/** A file attached to a message (shared FileAttachment) once the session
 *  manager has saved it to the conversation's attachments folder. */
export interface MessageFile {
  name: string;
  /** MIME type, or '' when unknown. */
  mediaType: string;
  /** base64-encoded content, only for a file that may go inline (audio of
   *  a listed type and size); others go by path and don't carry it. */
  data?: string;
  /** Absolute path of the saved copy, for agents that open it themselves. */
  path: string;
  /** Size in bytes. */
  size: number;
}

// ─── Memory Operations ───

/** Adapter-agnostic memory operations. Each adapter decides how to expose
 *  these to the agent (MCP tools, function calls, etc.). */
export interface MemoryOperations {
  list(): MemoryEntry[];
  read(path: string): string | null;
  /** Throws, with the file's text, when it isn't as the agent last saw it. */
  write(path: string, content: string): void;
  /** Throws as write does. False when there is no such file. */
  delete(path: string): boolean;
  /** Keyword search over the memory files and archived thread notes (memory-search.ts). */
  search(query: string, options: MemorySearchOptions): Promise<MemorySearchResult>;
}

// ─── Follow-up Operations ───

/** Follow-ups (shared/follow-ups.ts) as a session's agent sees them: what
 *  it adds is recorded as from this thread, in its own project unless it
 *  names another (`project`: a project's name or path). It can list, finish
 *  and close any project's. Failures throw with a message for the agent. */
export interface FollowUpOperations {
  /** `raised`: an open one with that title was there, and asking with a
   *  higher priority raised its priority. `sameBranch`: a done or closed one
   *  with that title was there, finished on the thread's own branch. */
  add(input: { title: string; details: string; priority?: FollowUpPriority; project?: string }): Promise<{ followUp: FollowUp; existing: boolean; raised?: boolean; sameBranch?: boolean }>;
  /** The thread's project's, or `project`'s ("all": every project's). Open
   *  ones, highest priority first and oldest first inside each; with
   *  `includeDone`, done and closed ones after them. */
  list(opts: { includeDone?: boolean; project?: string }): Promise<FollowUp[]>;
  /** `already`: it had ended before, so nothing was changed. */
  done(id: string, note?: string): FollowUp & { already?: true };
  /** Closed without being done: it isn't needed, or won't be done. */
  close(id: string, reason?: string): FollowUp & { already?: true };
}

// ─── Thread Operations ───

/** What was said in the thread before its agent had it (agent-handoff.ts). */
export interface ThreadOperations {
  read(range: { from?: number; to?: number; offset?: number }): string;
}

// ─── Project Operations ───

/** The user's other projects, for an agent whose work reaches into one
 *  (session-project-links.ts). */
export interface ProjectOperations {
  /** Have the thread also work in `project` (its name or path), once the
   *  user agrees: they are asked once for each. Resolves to what to tell the
   *  agent of its worktree there; throws, with words for the agent, when it
   *  isn't to work there. `signal` aborts when the agent stops waiting. */
  link(project: string, reason?: string, signal?: AbortSignal): Promise<string>;
}

// ─── Preview (browser) Operations ───

/** Where to click or type: a CSS selector, the visible text of a clickable
 *  element, or the label/placeholder/name of a form field. */
export interface PreviewTarget {
  selector?: string;
  text?: string;
  label?: string;
}

export interface PreviewScreenshot {
  data: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  url: string;
}

/** Adapter-agnostic browser operations on the conversation's Preview page for
 *  the agent (its own page, separate from the one the user drives). Text
 *  results are ready to show the agent. Failures throw with a readable message.
 *  `signal` aborts when the agent stops waiting for the call (Stop). */
export interface PreviewOperations {
  open(opts: { url?: string; width?: number; height?: number }, signal?: AbortSignal): Promise<string>;
  screenshot(signal?: AbortSignal): Promise<PreviewScreenshot>;
  read(opts: { selector?: string; maxChars?: number }, signal?: AbortSignal): Promise<string>;
  logs(opts: { errorsOnly?: boolean; all?: boolean }, signal?: AbortSignal): Promise<string>;
  /** `dialogs`: how to answer an alert or confirm the action opens (default accept). */
  click(target: PreviewTarget, opts?: { dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal): Promise<string>;
  type(target: PreviewTarget, text: string, opts: { clear?: boolean; submit?: boolean; dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal): Promise<string>;
  /** Run a script in the page and return its value as text. */
  evaluate(script: string, signal?: AbortSignal): Promise<string>;
  /** The page's requests, or with `id` one request in full. */
  network(opts: { id?: string; filter?: string; include?: 'api' | 'all'; limit?: number }, signal?: AbortSignal): Promise<string>;
  /** Change the settings given (colour scheme, reduced motion, network and
   *  CPU speed) and return all of them. */
  emulate(opts: Partial<PreviewEmulation>, signal?: AbortSignal): Promise<string>;
  hover(target: PreviewTarget, signal?: AbortSignal): Promise<string>;
  pressKey(key: string, opts?: { dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal): Promise<string>;
}

// ─── Adapter Configuration ───

export interface AdapterConfig {
  cwd: string;
  /** Folders outside cwd the agent may also work in, as absolute paths: the
   *  "Additional working directories" setting and the thread's linked
   *  projects' worktrees. Claude Code takes them as additionalDirectories
   *  (--add-dir); an ACP agent gets them only when it advertises
   *  sessionCapabilities.additionalDirectories. */
  additionalDirectories?: string[] | null;
  /** Load the project instructions of additionalDirectories, as a thread
   *  with linked projects asks (capability additionalDirectoryInstructions). */
  additionalDirectoryInstructions?: boolean;
  /** The thread's linked projects' worktrees (also in
   *  additionalDirectories): edits and reads there count as the thread's own
   *  for the modes Grove applies. */
  linkedWorktrees?: string[] | null;
  /** What to call folders in additionalDirectories when telling the user
   *  about them, by path: a linked project's name for its worktree (whose
   *  own folder is named after the thread). Others go by their folder's name. */
  folderNames?: Record<string, string> | null;
  /** Folders the agent must not edit, as absolute paths: each linked
   *  project's own folder, whose worktree (in additionalDirectories) it edits
   *  instead. */
  protectedEditRoots?: string[] | null;
  /** The folder files attached to this conversation's messages are saved in,
   *  outside cwd. Claude Code lets the agent read there without a prompt. */
  attachmentsDir?: string | null;
  permissionMode: PermissionMode;
  /** Model to start the session with. When unset, the provider's own default is used. */
  model?: string | null;
  appendSystemPrompt?: string | null;
  /** appendSystemPrompt as it should be now, for an adapter that gives it
   *  again when the running agent starts a new conversation (/clear). */
  freshInstructions?: () => string | null;
  customSystemPrompt?: string | null;
  allowedTools?: Set<string> | null;
  /** Skills the user turned off, by name: hidden from the model and from
   *  its commands. Every other skill stays on, including ones added while
   *  the session runs. */
  disabledSkills?: string[] | null;
  outputFormat?: { type: 'json_schema'; schema: Record<string, unknown> } | null;
  sandbox?: Record<string, unknown> | null;
  extraEnv?: Record<string, string> | null;
  /** Values for the adapter's declared controls (see getControls) to start
   *  the session with, keyed by control id. permissionMode is passed
   *  separately. Missing ids mean the provider default applies. */
  controls?: Record<string, string> | null;
  /** Show a readable summary of the model's thinking (false: show none).
   *  Unset means true. Only adapters with the thinkingSummaries capability
   *  read it. */
  thinkingSummaries?: boolean;
  /** Guess the user's next prompt after each turn (false: don't). Unset
   *  means false. Only adapters with the promptSuggestions capability read it. */
  promptSuggestions?: boolean;
  /** Memory operations for this session's repo. Adapters decide how to surface
   *  these to the agent (e.g. Claude Code registers them as an SDK MCP server). */
  memoryOperations?: MemoryOperations | null;
  /** Follow-ups for this session's project (grove-followups). */
  followUpOperations?: FollowUpOperations | null;
  /** Set when the user switched the thread to this agent and agreed to send
   *  it the transcript (grove-thread). */
  threadOperations?: ThreadOperations | null;
  /** Linking the user's other projects to the thread (grove-projects). Unset
   *  for a thread that can't: one in its project's own folder. */
  projectOperations?: ProjectOperations | null;
  /** The agent may not have appendSystemPrompt in the session it resumes: no
   *  turn there kept a message that carried it (promptDropped), or the thread
   *  left that session for another agent and it may have changed since (linked
   *  projects). An adapter that gives it only to new sessions gives it to this
   *  one too. */
  repeatInstructions?: boolean;
  /** Browser operations on the conversation's Preview page. Unset when the
   *  user turned the agent's browser tools off. */
  previewOperations?: PreviewOperations | null;
  /** Leave the project's own agent settings out: the user hasn't said to
   *  use what they run (AgentAdapter.projectRuns). */
  skipProjectSettings?: boolean;
  /** The project's settings changed while the agent runs. Resolves to
   *  whether it may take them on. */
  onProjectSettingsChange?: () => Promise<boolean>;
  resumeSessionId?: string | null;
  /** Resume the conversation only up to and including this provider chain-entry
   *  UUID, forking to a new provider session id (used by rewind so the agent
   *  keeps the turns before the rewind point and forgets everything after).
   *  Only meaningful together with resumeSessionId. */
  resumeAtUuid?: string | null;
  /** When resuming: the running cost total the conversation last reached
   *  (lastRunningCost), for an agent that reports cost that way, so the
   *  first result after resuming isn't charged for the turns before it. Used
   *  for Claude Code only when the CLI can't say itself what it resumed from
   *  (askStartingTotals). */
  priorCostUsd?: number | null;
  /** The running token totals it had reached, for the same reason. */
  priorTokens?: TokenCounts | null;
  /** And each model's running totals (lastRunningModels), so the first
   *  turn after resuming splits by what it did rather than by the totals. */
  priorModels?: Record<string, ModelTotals> | null;
  /** When resuming: the prompts the agent had scheduled for itself that it
   *  brings back, for an adapter that reports them (scheduled_prompts). */
  scheduledPrompts?: ScheduledPrompt[] | null;
  onPermissionRequest: PermissionHandler;
  /** Called before a tool call runs, wherever the adapter can hold one:
   *  every call for Claude Code (a PreToolUse hook), the calls the agent
   *  asks about for ACP agents. It waits while a reached limit is put to the
   *  user (session-limits.ts); 'stop' means refuse the call, as the turn is
   *  being stopped. Without it every call goes ahead. */
  beforeToolUse?: (call: { toolName: string; toolUseId: string }, signal?: AbortSignal) => Promise<'continue' | 'stop'>;
  /** Called before an edit of `files` (filesToEdit) runs, wherever the
   *  adapter can hold one, whatever the mode. When one is in
   *  another git repository, the user is asked whether the thread
   *  works there too, as projectOperations.link does. Resolves to why the
   *  edit is refused, for the agent, or null to go on. `tellsAgent`: the
   *  adapter can pass that reason on; without it the agent is told of a
   *  project linked here with the user's next message. */
  beforeProjectEdit?: (files: readonly string[], call: { toolUseId: string; tellsAgent: boolean }, signal?: AbortSignal) => Promise<string | null>;
  /** Answers MCP elicitations. Without it the adapter declines them. */
  onElicitation?: ElicitationHandler;
  /** The user's rules as they are now: read them for each call rather than
   *  keeping a copy, as Settings can change them while the thread runs. */
  readonly toolAllowRules: ToolRule[];
  readonly toolDenyRules: ToolRule[];
  alwaysAllowedTools: Set<string>;
}

// ─── Running Query Handle ───

/** Image data a tool returned, before the session manager saves it. */
export interface ToolImageData {
  /** base64-encoded image data (no data: prefix) */
  data: string;
  mediaType: ImageMediaType;
}

/** An event as an adapter yields it: an AgentEvent, except that a tool_result
 *  carries the image data its tool returned. The session manager saves those
 *  images and passes the event on with references instead (attachments.ts). */
export type AdapterEvent =
  | Exclude<AgentEvent, { type: 'tool_result' }>
  | (Omit<Extract<AgentEvent, { type: 'tool_result' }>, 'images'> & { imageData?: ToolImageData[] })
  // A steer (AgentQueryHandle.steer) the agent has read, or let go of
  // unread. Only the session manager sees these (claude-steers.ts).
  | { type: 'steer_read'; uuid: string }
  | { type: 'steer_dropped'; uuid: string }
  // A turn the agent starts, whoever asked for it: sent as it starts, ahead
  // of any reply, by an adapter whose agent always ends one with a result.
  // `turn_empty` stands in for the result of one that did nothing and that
  // nobody asked for. Only the session manager sees these.
  | { type: 'turn_started' }
  | { type: 'turn_empty' };

/** Thrown by a handle's `events` when the agent no longer has the conversation
 *  it was asked to resume (e.g. its transcript was deleted). The session
 *  manager then starts a new conversation instead. */
export class ResumeNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeNotFoundError';
  }
}

/** Thrown by a handle's `interrupt` when it can't stop the agent in place, and
 *  the prompt that is stopped never reached the agent. */
export class PromptUnsentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptUnsentError';
  }
}

/** What a turn used, as its result event carries it. */
export type TurnFigures = Pick<Extract<AgentEvent, { type: 'result' }>,
  'totalCostUsd' | 'sessionCostUsd' | 'turnTokens' | 'sessionTokens' | 'models' | 'sessionModels'>;

/** Represents a running agent query. Returned by adapter.start(). */
export interface AgentQueryHandle {
  /** The folders in its AdapterConfig (additionalDirectories,
   *  linkedWorktrees, protectedEditRoots) changed while it runs: work with
   *  them from now on. False when the agent has to start again for them all,
   *  as one without this does. */
  takeFolders?(): Promise<boolean>;
  /** Async iterable of events from the agent */
  events: AsyncIterable<AdapterEvent>;
  /** Send a follow-up user message into the conversation */
  sendMessage(message: UserMessage): void;
  /** Send a message into the turn that is running now, for the agent to
   *  read once its current tool calls finish. `uuid` names it in the
   *  steer_read / steer_dropped events that follow. Only for adapters with
   *  capabilities.steering. */
  steer?(message: UserMessage, uuid: string): void;
  /** Abort the current query */
  abort(): void;
  /** Close the query gracefully */
  close(): void;
  /** Interrupt the current turn *without* killing the process, so the session
   *  stays alive and the next message can be sent immediately (no cold respawn
   *  or resume). Optional — adapters that can't interrupt in place are stopped
   *  via close()/abort() and a fresh query instead.
   *  Drops prompts that sendMessage() took but the agent hasn't been given
   *  yet (it is still starting). 'unsent' when that was the whole turn, so no
   *  result will follow for it. Rejects when the turn wouldn't stop, or the
   *  agent hasn't got as far as taking one and may never (PromptUnsentError
   *  if a prompt was dropped): it is then ended, and started again. */
  interrupt?(): Promise<void | 'unsent'>;
  /** Stop a single running background task by id. The adapter emits a
   *  task_notification with taskStatus 'stopped' once it is gone. Optional. */
  stopTask?(taskId: string): Promise<void>;
  /** The provider-specific session ID (for resumption), available after system_init */
  getSessionId(): string | null;
  /** Signal no more messages — for single-shot sessions */
  closeInput?(): void;
  /** PID of the local agent process while it is running: undefined before it
   *  spawns and once it has exited. */
  processId?(): number | undefined;
  /** Kill the agent's process and everything it started, so background tasks
   *  don't keep ports open once the conversation closes. The agent host that
   *  runs it does it (HostedProcess.killTree), so it works before the host
   *  has reported the pid. Resolves with the pid whose tree was killed, or
   *  undefined when there was nothing to kill (no process yet, or it had
   *  exited). Rejects when the kill failed. */
  killProcessTree?(): Promise<number | undefined>;
  /** The executable processId() names, lowercase, as Windows lists the
   *  process (claude.exe), when the adapter knows it. The health line checks
   *  its process list against it (process-memory.ts). */
  processExe?(): string | undefined;

  // ─── Optional runtime controls — check adapter capabilities first ───

  setModel?(model: string): Promise<void>;
  /** Rejects when the agent didn't take the mode, which leaves it in the
   *  one it was in. */
  setPermissionMode?(mode: PermissionMode): void | Promise<void>;
  /** Apply a declared control (anything but permissionMode) mid-session.
   *  Adapters map the value to their provider's mechanism (token budgets,
   *  effort params, flag settings, ...). Values are pre-validated against
   *  the descriptors from getControls(). */
  setControl?(controlId: string, value: string): Promise<void>;

  /** What the agent has used since its last result, asked just before its
   *  process is killed or closed: a turn cut short has no result to say so,
   *  and a suggestion made after one is in no turn. Null when there is
   *  nothing to ask, or it can't say; never keeps the caller long. */
  unreportedUsage?(): Promise<TurnFigures | null> | null;

  /** Current plan usage for the account behind this query. Returns null when
   *  the provider has no such data. Check capabilities.usage first. */
  getUsage?(): Promise<ProviderUsage | null>;

  /** The tokens the context window holds now, counted rather than taken
   *  from the last reply. Read after a compaction, which no reply follows. */
  getContextTokens?(): Promise<number>;
  /** What the context holds, part by part, for the token log. */
  getContextBreakdown?(): Promise<ContextBreakdown>;
  /** The agent's slash commands (its skills among them) as it has them now,
   *  by the names its system_init gives them, for an agent that reports
   *  that only with the first prompt. Ones it can't name that way are taken
   *  from `lastReported`, its last report's list. */
  listSlashCommands?(lastReported: readonly string[]): Promise<string[]>;

  // ─── Optional MCP server control — declare each in AgentAdapter.mcp.controls ───

  /** Current status of the agent's MCP server connections. */
  listMcpServers?(): Promise<McpServerInfo[]>;
  /** Context-window cost of each server's tool definitions. */
  getMcpContextCost?(): Promise<McpServerContextCost[]>;
  /** Reconnect a (failed or disconnected) MCP server by name. */
  reconnectMcpServer?(serverName: string): Promise<void>;
  /** Enable (connect) or disable (disconnect) an MCP server by name. */
  setMcpServerEnabled?(serverName: string, enabled: boolean): Promise<void>;
  /** Start an OAuth sign-in for a server stuck in `needs-auth`. Returns the
   *  URL the user must open; the caller is responsible for opening it. */
  authenticateMcpServer?(serverName: string): Promise<McpAuthStartResult>;
}

// ─── Prerequisite Status ───

export interface AdapterPrerequisiteStatus {
  available: boolean;
  path?: string;
  authenticated?: boolean;
  /** Signing in can't be checked before a session starts, so `authenticated`
   *  only means nothing says it is missing. */
  authUnchecked?: boolean;
  authMethod?: string;
  email?: string;
  errorMessage?: string;
  installCommand?: ShellCommand;
  /** The agent's own words the last time it turned Grove down for sign-in
   *  (e.g. Gemini CLI's "This client is no longer supported..."). */
  authMessage?: string;
  /** Conversations need the installed program even with a saved key. */
  installRequired?: boolean;
  /** The version Grove is tested with, for an agent whose next major version
   *  may work differently, and the one installed, when it says. */
  testedVersion?: string;
  version?: string;
}

/** What a sign-in check found: signed in, turned down (with the agent's
 *  reason), or couldn't tell (null). */
export interface SignInCheck {
  signedIn: boolean | null;
  message?: string;
}

/** An API key the user can enter in the app instead of signing in through the
 *  provider's CLI. The main process stores it encrypted (see credentials.ts)
 *  and the adapter passes it to the agent in `envVar`. */
export interface ApiKeyDescriptor {
  /** Environment variable the agent reads the key from. */
  envVar: string;
  /** Field label shown in the UI, e.g. "Anthropic API key". */
  label: string;
  /** Page where the user can create a key. */
  helpUrl: string;
  /** How using a key is paid for, shown under the field, e.g. that it is
   *  billed separately from a subscription, and what it does to the sign-in
   *  the agent has. */
  billingNote?: string;
  /** ACP agents: the sign-in method to ask for with the saved key when the
   *  agent turns a session down or is set to another method, once the key is
   *  known to work (Gemini CLI's 'gemini-api-key'). The key
   *  goes in the request's `_meta['api-key']`. */
  authMethodId?: string;
}

/** Signing in through the provider's own CLI instead of an API key: the
 *  user runs the CLI in a terminal and its own sign-in flow stores the
 *  credentials. Grove never handles them. */
export interface CliSignInDescriptor {
  /** What the sign-in uses, for a heading such as "Use your Claude plan". */
  accountLabel: string;
  /** Who can sign in this way, e.g. "Pro, Max, Team or Enterprise". */
  accountDetail?: string;
  /** The CLI's product name, e.g. "Claude Code". */
  cliName: string;
  /** The command that signs in, or starts the CLI so it asks
   *  (e.g. `copilot login`, `claude`). Shown with a copy button. */
  command: ShellCommand;
  /** The provider's install and setup page. */
  setupUrl: string;
}

/** What a thread's context holds, part by part, as its agent counts it
 *  (Claude Code's /context), for the token log (token-usage-log.ts). */
export interface ContextBreakdown {
  model: string;
  totalTokens: number;
  maxTokens: number;
  /** The parts that take room (system prompt, tools, memory files,
   *  messages). `deferred`: tool definitions held back until the agent
   *  looks them up, which take none yet. */
  categories: { name: string; tokens: number; deferred: boolean }[];
  /** Instruction files the agent loaded (CLAUDE.md and the like). */
  memoryFiles: { path: string; type: string; tokens: number }[];
  mcpServers: McpServerContextCost[];
}

/** The tokens one text request (generateText) used, as its agent reported
 *  them, for the token log. `input` is what wasn't read from the cache. */
export interface TextCallUsage {
  models: string[];
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** The agent gave input as one count, with no cache split (ACP). */
  noCacheSplit?: boolean;
  costUsd?: number;
  durationMs?: number;
}

/** Options fixed when an agent is started for one text request. */
export interface PrepareTextOptions {
  cwd?: string;
  /** What the request is for ("commit message"), naming it in the token
   *  log (token-usage-log.ts). */
  purpose?: string;
  /** The model to ask for. An agent that can't switch to it answers on its
   *  own default: onModel says which. */
  model?: string;
  /** The reply is a few words or lines (a branch name, a commit message, a
   *  thread goal): ask for as little reasoning as the model allows. */
  brief?: boolean;
  /** false: leave out the instruction files (CLAUDE.md and the like), for a
   *  reply that doesn't need the project's rules. By default they load, so
   *  a commit message or branch name follows the rules they give. */
  instructionFiles?: boolean;
}

/** Options for sending the message of one text request. */
export interface SendTextOptions {
  abortSignal?: AbortSignal;
  /** Called once the agent's process is up and has the message, so a caller
   *  can time startup apart from the reply (memory compaction). */
  onStarted?: () => void;
  /** Called with the model the reply comes from, once the agent says; null
   *  when it answers on its own default without naming it. */
  onModel?: (model: string | null) => void;
  /** The longest the reply may take, in place of the adapter's own limit
   *  (ACP agents: 3 minutes), for a caller that times calls itself. */
  timeoutMs?: number;
}

/** Options for one generateText call. */
export interface GenerateTextOptions extends PrepareTextOptions, SendTextOptions {}

/** An agent started for one text request before its message is known
 *  (prepareText), so its startup overlaps other work. */
export interface PreparedText {
  /** Send the message and wait for the reply. Once only. */
  send(userMessage: string, options?: SendTextOptions): Promise<string>;
  /** End the agent without sending, when it isn't needed. Nothing after send. */
  close(): void;
}

// ─── The Adapter Interface ───

/** A linked project's worktree, by the project's name. */
export interface LinkedFolder {
  path: string;
  name: string;
}

/** What a project's own agent settings run without asking. */
export interface ProjectRuns {
  entries: ProjectRun[];
  /** Changes whenever what they run does. */
  fingerprint: string;
  /** The question's own words, for an agent whose settings work in another
   *  way than Claude Code's (projectSettingsQuestion). */
  words?: {
    /** Before the list. */
    intro: string;
    /** What starting without them means. */
    without: string;
  };
}

export interface ProjectRun {
  /** A line for the user to judge by. */
  text: string;
  /** The same line with nothing cut, when `text` is cut short. */
  full?: string;
  /** Names it and what it runs: a change makes it another one. The same in
   *  a project and its worktrees. */
  id: string;
  /** The project folder it came from: the thread's, or a linked one. */
  folder: string;
}

export interface AgentAdapter {
  /** Unique identifier: 'claude-code', 'codex-cli', 'aider', etc. */
  readonly id: string;
  /** Human-readable name for UI display */
  readonly displayName: string;
  /** What this adapter supports */
  readonly capabilities: AgentCapabilities;
  /** How the agent handles MCP servers: which controls the UI may offer, and
   *  the wording and rules it uses. Omit when the agent has no MCP support
   *  Grove can drive; the UI then shows none. */
  readonly mcp?: McpSupport;

  /** False once the agent has said it can't reopen a session, which some
   *  only tell when they run. Unset, capabilities.resume says it all. */
  reopensSessions?(): boolean;

  /** Available models for this provider, default first. May change at run
   *  time when the provider reports its current list (see onModelsChanged). */
  getModels(): ModelInfo[];

  /** Subscribe to changes in getModels() (and anything derived from it, such
   *  as getControls or backgroundModel). Returns an unsubscribe function. */
  onModelsChanged?(listener: () => void): () => void;

  /** Read the current model list now, without a thread, where the agent can.
   *  Grove calls it once at launch (refreshAgentModels). Resolves when done,
   *  failed or not: a failure is the adapter's to log. */
  refreshModels?(): Promise<void>;

  /** Runtime controls this provider exposes for `model` (null = provider
   *  default model). Must include a `permissionMode` descriptor whose values
   *  are Grove PermissionMode ids the adapter can honour; every other id is
   *  provider-defined. Option sets may differ per model — the session manager
   *  resets values that stop being valid after a model switch. */
  getControls(model?: string | null): ControlDescriptor[];

  /** Check if the agent CLI/SDK is available and authenticated */
  checkPrerequisites(): Promise<AdapterPrerequisiteStatus>;

  /** Start a new agent query, returning a handle to interact with it */
  start(config: AdapterConfig): Promise<AgentQueryHandle>;

  /** Human-readable error message shown when authentication fails.
   *  E.g. 'Please run "claude auth login"' or 'Set OPENAI_API_KEY'. */
  readonly authErrorMessage: string;

  /** Set when the provider accepts an API key entered in the app. */
  readonly apiKey?: ApiKeyDescriptor;

  /** Ask the provider whether `key` works, before it is saved: true when it
   *  is accepted, false when it is refused, null when that couldn't be told
   *  (offline, a custom endpoint). Omit to save keys unchecked. */
  verifyApiKey?(key: string): Promise<boolean | null>;

  /** Set when the user can sign in with the provider's CLI instead. */
  readonly cliSignIn?: CliSignInDescriptor;

  /** Find out for real whether the agent is signed in, for agents whose
   *  prerequisite check can't tell (it starts the agent briefly). */
  checkSignIn?(): Promise<SignInCheck>;

  /** Cheap model for background tasks run on this agent: memory notes and
   *  compaction, commit messages, skill suggestions. Used unless the user
   *  picks another in Settings > Agents. Omit to use the agent's own default. */
  readonly backgroundModel?: string;

  /** 'alpha' while Grove Bench's support for the agent is still being
   *  tested: it is offered only once the user turns it on (AgentStage). */
  readonly stage?: AgentStage;

  /** Set when the agent is one of the user's other accounts with this
   *  provider (Settings > Agents), run with its own configuration folder. */
  readonly account?: { readonly name: string; readonly configDir: string };

  /** Release any adapter-level resources (open connections, child processes).
   *  Called during app shutdown. Optional — stateless adapters can omit. */
  dispose?(): Promise<void>;

  // ─── Optional MCP server configuration (CLI config, not per-session) ───

  /** List MCP servers from the provider's configuration (Settings > MCP servers;
   *  describe it in mcp.config). `cwd` scopes local/project servers. */
  listConfiguredMcpServers?(cwd?: string): Promise<McpConfiguredServer[]>;
  /** Register a new MCP server in the provider's configuration. */
  addConfiguredMcpServer?(opts: McpAddServerOpts): Promise<void>;
  /** Remove an MCP server from the provider's configuration. Gives the scopes
   *  it is set in, with nothing removed, when that is more than one and
   *  `scope` doesn't say which. */
  removeConfiguredMcpServer?(name: string, scope?: McpConfigScope, cwd?: string): Promise<McpConfigScope[] | void>;

  // ─── Optional plugin management ───

  /** List installed and available plugins. Only implement if capabilities.plugins is true. */
  listPlugins?(): Promise<{ installed: Array<{ id: string; name?: string; enabled?: boolean }>; available: unknown[] }>;
  /** Install a plugin by ID. */
  installPlugin?(pluginId: string, scope?: string): Promise<void>;
  /** Uninstall a plugin by ID. */
  uninstallPlugin?(pluginId: string, place: PluginPlace): Promise<void>;
  /** Enable an installed plugin. */
  enablePlugin?(pluginId: string, place: PluginPlace): Promise<void>;
  /** Disable an installed plugin. */
  disablePlugin?(pluginId: string, place: PluginPlace): Promise<void>;

  // ─── Optional skill management ───

  /** Skills visible to a session rooted at `worktreePath`, in whatever native
   *  format the provider uses, mapped to neutral SkillInfo entries. An agent
   *  can list its skills (so they can be run and scheduled) without
   *  capabilities.skills, which is for Grove managing them: turning them off,
   *  and suggestions. */
  listSkills?(worktreePath: string): Promise<SkillInfo[]>;
  /** The folders listSkills reads. One without the shared `.agents/skills`
   *  (Claude Code) sees shared skills through links in its first folder. */
  readonly skillDirs?: SkillDirs;
  /** Author a new skill from the neutral definition as
   *  `.agents/skills/<name>/SKILL.md`, which every agent can use, plus a
   *  link for an agent that doesn't read that folder (skills.ts writeSkill).
   *  Project scope writes into the worktree so the skill travels with the
   *  branch; user scope under the home directory, linked too in each of
   *  `userLinks` (every Claude account's folder). Rejects if the skill
   *  already exists. */
  addSkill?(worktreePath: string, def: SkillDefinition, userLinks?: readonly string[]): Promise<SkillInfo>;

  // ─── Optional text generation (used by memory auto-save) ───

  /** Generate text from a system prompt and user message.
   *  Used by memory-autosave to run extraction without being coupled to a specific SDK.
   *  `model` overrides the provider default (e.g. a cheaper model for background calls).
   *  See SendTextOptions for timing, the model used and the reply's time limit. */
  generateText?(systemPrompt: string, userMessage: string, options?: GenerateTextOptions): Promise<string>;

  /** Start the agent for one text request (as generateText) before its
   *  message is known, with the system prompt fixed now, so its process is up
   *  by the time the message is. Optional: callers fall back to generateText. */
  prepareText?(systemPrompt: string, options?: PrepareTextOptions): PreparedText;

  // ─── Optional conversation title ───

  /** The provider's own title for a conversation (e.g. one it generated from
   *  the first prompt), or null when it has none yet. `cwd` is the directory
   *  the conversation ran in. Grove falls back to a heuristic name without it. */
  getConversationTitle?(providerSessionId: string, cwd: string): Promise<string | null>;

  // ─── Optional worktree configuration ───

  /** Untracked files generateWorktreeSettings writes, relative to the
   *  worktree with forward slashes. Deleting a worktree doesn't count them as
   *  unsaved work. */
  readonly generatedFiles?: readonly string[];

  /** Generate agent-specific settings files inside a worktree directory.
   *  E.g. Claude Code creates `.claude/settings.local.json`. `repoPath` is the
   *  project the worktree belongs to, for settings carried over from it. */
  generateWorktreeSettings?(wtPath: string, repoPath?: string): Promise<void>;

  /** Bring the settings files an older Grove wrote into a worktree up to
   *  date, keeping the rest of each file. Runs before each start in a
   *  worktree of Grove's own, never in a direct thread's folder. */
  updateWorktreeSettings?(wtPath: string): Promise<void>;

  /** What the project's own settings for this agent, which come with its
   *  files or a linked project's, run without asking (hooks, servers). Null
   *  for nothing. Grove asks
   *  the user before a thread uses them (project-trust.ts). Omit when the
   *  agent asks about them itself. */
  projectRuns?(cwd: string, linked?: readonly LinkedFolder[]): Promise<ProjectRuns | null>;

  /** Whether the user has already trusted this project's folder in the agent
   *  itself, outside Grove. */
  trustsProject?(folder: string): Promise<boolean>;

  /** Approve a project-scope MCP server (e.g. from `.mcp.json`) in each of
   *  `dirs`: the project root and its conversations' worktrees. */
  approveProjectMcpServer?(name: string, dirs: string[]): Promise<void>;
}
