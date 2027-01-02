import type { CloneProgress } from './new-project.js';
import type { PublishChoices, PublishOpts } from './publish.js';
import type { ToolView } from './tool-view.js';
import type { GitConflictCode } from './git-conflicts.js';
import type { LimitKind } from './limits.js';
import type { ThreadItems } from './thread-items.js';
import type { ScheduleRunReport, SkillMissing, SkillRunTarget, SkillSchedule, SkillScheduleInput } from './skill-schedules.js';
import type { CiLogTail } from './ci-log.js';
import type { FollowUp, FollowUpPriority, FollowUpsChange } from './follow-ups.js';
import type { PreviewEmulation } from './preview-emulation.js';
import type { SidebarViewFolds, SidebarViewsState } from './sidebar-views.js';
import type { BoardViewsState } from './board-views.js';
import type { ShellCommand } from './shell-command.js';
import type { PlainModelServer, PlainModelSettings } from './plain-model.js';

// ─── Worktree ───

export interface WorktreeConfig {
  repoPath: string;
  branchName: string;
  baseBranch?: string;
  useExisting?: boolean;
  /** Pre-generated ID — if omitted, a random one is created. */
  id?: string;
  /** Which adapter will run in this worktree (for generating agent-specific settings). */
  adapterType?: string;
  /** What is set up in the worktree once it is made (the manifest's settingUp). */
  settingUp?: string[];
}

/** A folder the user picked to add as a project. A folder outside any git
 *  repository comes back as `folder` and is added as a plain folder. */
export type PickedProject =
  | { kind: 'git'; path: string }
  | { kind: 'folder'; path: string };

/** Where a new project's folder is made. */
export interface NewProjectOpts {
  /** The folder it goes in, which must exist. */
  parent: string;
  /** The project's own folder, which must not. */
  name: string;
}

export interface CloneProjectOpts extends NewProjectOpts {
  address: string;
}

/** `warning`: cloned, but not every file could be written. */
export type ClonedProject = PickedProject & { warning?: string };

/** What a project just added can bring over: the memory files, follow-ups and
 *  own settings of one with the same folder name, whose folder (`from`) is
 *  gone. */
export interface LeftBehind {
  from: string;
  notes: number;
  followUps: number;
  settings: boolean;
}

/** What a project path is now: a git repository, a plain folder (projects
 *  without git), or gone. */
export type ProjectKind = 'git' | 'folder' | 'missing';

export interface WorktreeInfo {
  id: string;
  path: string;
  branch: string;
  repoPath: string;
  createdAt: number;
  /** Timestamp (ms) of the last activity: a message sent, or a turn the
   *  agent finished. Rows show their age from it and sort by it. */
  lastActiveAt?: number;
  /** True when session runs directly on the repo (no worktree created). */
  direct?: boolean;
  /** The conversation runs in a folder that isn't a git repository (always
   *  direct). Checkpoints, branches and the Changes tab don't apply. */
  noGit?: boolean;
  /** User-assigned or auto-generated display name, persisted across restart. */
  displayName?: string | null;
  /** Adapter id of the agent the session runs, from the manifest. */
  agentType?: string;
  /** Other projects the thread also works in, each through its own
   *  worktree (docs/linked-projects-plan.md). */
  linked?: LinkedCheckout[];
  /** Git couldn't be asked about its worktree, so this is what Grove last
   *  recorded of it. */
  unchecked?: true;
}

/** Another project a thread works in besides its own: a worktree of that
 *  project, made for the thread, on the thread's branch name. */
export interface LinkedCheckout {
  /** The linked project's folder. */
  repoPath: string;
  /** The thread's worktree of it: <worktree folder>/<project hash>/<thread id>. */
  path: string;
  /** The branch it was linked on. The worktree may have another checked out
   *  since; its status reads what is checked out now. */
  branch: string;
}

/** A folder in one of a thread's worktrees. */
export interface WorktreeFolder {
  /** Path from its worktree, with `/`. */
  path: string;
  /** The linked project it is in; absent for the thread's own. */
  repoPath?: string;
}

/** What a thread's worktrees take on disk (disk-usage.ts). */
export interface ThreadDiskUsage {
  bytes: number;
  /** Folders that can be deleted while the thread stays: packages and caches
   *  that git ignores and a tool fills again. */
  refilled: Array<WorktreeFolder & { bytes: number }>;
  /** Git couldn't say what it ignores in one of them, so `refilled` has none
   *  of that one's. */
  partial: boolean;
  /** Other threads working in its worktree. */
  sharers: string[];
}

/** How deleting a thread's refilled folders went, for those not gone. */
export interface FreeSpaceResult {
  /** Left where they are: something is using them. */
  inUse: WorktreeFolder[];
  /** Out of the worktree, but still on disk until a later sweep. */
  pending: WorktreeFolder[];
}

/** Which of a project's files go into its new worktrees (copy-files.ts). */
export interface CopyFilesMatch {
  /** Paths from the project's folder, with `/`. */
  files: string[];
  /** How many more match but are in git, so a worktree has them already. */
  tracked: number;
  /** More match than are copied (MAX_COPIED_FILES). */
  more: boolean;
}

/** What Settings > Projects says about the files to copy. */
export interface ProjectCopyFiles extends CopyFilesMatch {
  /** The list these are for. */
  patterns: string[];
  /** Files git doesn't ignore, so an agent can commit them. */
  unignored: string[];
  /** Why the files couldn't be looked for. */
  error?: string;
}

/** What the user set for one project, over the settings for all of them. A
 *  field left out uses those. */
export interface ProjectSettings {
  /** As defaultBaseBranch. */
  baseBranch?: string;
  /** As branchNamingRule. */
  branchNamingRule?: string;
  /** The permission mode new threads start in, by agent id. */
  permissionModes?: Record<string, string>;
  /** Files to copy into new worktrees: paths in the project, `*` allowed.
   *  Left out = Grove's own list; empty = none. */
  copyFiles?: string[];
  /** A command line to run in each new worktree before the agent starts
   *  (setup-command.ts). */
  setupCommand?: string;
}

// ─── Session ───

export interface CreateSessionOpts {
  /** Id picked by the renderer (8 hex characters), so the thread's row can
   *  show before main's checks and setup are done. Main refuses one that is
   *  malformed or already in use. */
  id?: string;
  repoPath: string;
  branchName: string;
  baseBranch?: string;
  useExisting?: boolean;
  /** A new branch named after the group the conversation joins: when the
   *  project has that branch already, continue on it instead of refusing the
   *  name. Refused when another checkout has it. */
  continueBranch?: boolean;
  /** Run directly on the repo checkout — no worktree is created. */
  direct?: boolean;
  /** Other projects the thread also works in, each through a worktree made
   *  for it on the thread's branch name (docs/linked-projects-plan.md).
   *  Needs a thread in its own worktree. */
  linkedRepos?: string[];
  /** Which adapter to use for this session (defaults to registry default). */
  adapterType?: string;
  /** Mode to start in instead of the agent's saved default (e.g. 'plan' for
   *  a review). Falls back to the default when the agent doesn't offer it. */
  permissionMode?: PermissionMode;
  /** Model to start on instead of the agent's default model. */
  model?: string;
  /** Starting values for the agent's other controls (effort, thinking, …),
   *  keyed by control id. Values the model doesn't offer are ignored. */
  controls?: Record<string, string>;
}

/** 'sleeping': an open conversation whose agent process was shut down after
 *  it sat idle. It keeps its place in the Conversations list and its live
 *  state (mode, controls, always-allowed tools) and wakes when opened or sent
 *  a message. The terminal is left running. */
export type SessionStatus = 'starting' | 'installing' | 'running' | 'sleeping' | 'stopped' | 'error';

export interface SessionInfo {
  id: string;
  branch: string;
  worktreePath: string;
  repoPath: string;
  status: SessionStatus;
  agentType: string;
  createdAt: number;
  /** User-assigned display name — shown instead of branch when set. */
  displayName?: string | null;
  /** A new thread whose worktree is being made or set up: its agent starts
   *  after that, and the worktree may not be listed yet. */
  settingUp?: true;
  /** One of those that will work in the project folder. */
  direct?: true;
}

/** Who wrote a conversation's goal: generated ('auto') or typed ('user').
 *  A goal is only generated once; Refresh makes a new one on request. */
export type ConversationGoalSource = 'auto' | 'user';

/** Longest goal the user can type. */
export const MAX_USER_GOAL_LENGTH = 500;

/** The one-line goal pinned at the top of a conversation's Thread tab. */
export interface ConversationGoal {
  /** What the conversation is trying to get done, or null when there is
   *  none yet (or the user cleared it). */
  text: string | null;
  /** Null until a goal has been generated or typed. */
  source: ConversationGoalSource | null;
  /** The bar was closed for this conversation. */
  hidden: boolean;
}

// ─── Prerequisites ───

/** How finished an agent's support in Grove Bench is. An alpha agent stays
 *  out of the agent picker until the user turns it on in Settings
 *  (`enabledAlphaAgents`), and is labelled Alpha where it shows. */
export type AgentStage = 'alpha';

/** A registered agent as the renderer sees it. */
export interface AgentSummary {
  id: string;
  displayName: string;
  /** Set for an agent that is still being tested (see AgentStage). */
  stage?: AgentStage;
  capabilities: Record<string, boolean>;
  /** The built-in default agent, for when the user hasn't picked one
   *  (settings.defaultAgent; see agentsStore.defaultId). */
  isDefault?: boolean;
  /** The adapter's own model for background tasks, if it declares one. */
  backgroundModel?: string;
  /** It declares none: its background tasks run on the model the agent itself
   *  starts on, unless the user picks one. */
  noCheapModel?: boolean;
  /** How the agent handles MCP servers. Absent: no MCP support Grove can drive. */
  mcp?: McpSupport;
  /** Untracked files Grove writes into the agent's worktrees for it. */
  generatedFiles?: string[];
  /** Set for one of the user's other Claude accounts. `removed`: taken out of
   *  Settings this run, so it isn't offered any more; threads already on it
   *  keep it until Grove Bench restarts. */
  account?: { name: string; configDir: string; removed?: boolean };
}

/** The folder an account being added would use, or why it can't be added. */
export type ClaudeAccountPreview = { ok: true; configDir: string } | { ok: false; error: string };

/** One agent's install and sign-in state. */
export interface AgentPrerequisiteStatus {
  available: boolean;
  path?: string;
  authenticated?: boolean;
  /** Signing in can't be checked before a conversation starts, so
   *  `authenticated` only means nothing says it is missing. */
  authUnchecked?: boolean;
  authMethod?: string;
  email?: string;
  /** Adapter-provided error message when not available (e.g. install instructions). */
  errorMessage?: string;
  /** Adapter-provided message when not authenticated. */
  authErrorMessage?: string;
  /** The agent's own words the last time it turned Grove down for sign-in. */
  authMessage?: string;
  /** The agent can be asked whether it is signed in (checkAgentSignIn). */
  signInCheckable?: boolean;
  /** When the agent isn't installed: the command that installs it, for the
   *  user to copy and run (Grove never runs it). */
  installCommand?: ShellCommand;
  /** Conversations run the installed program, so a saved key alone isn't
   *  enough (ACP agents; Claude Code runs on the SDK's own copy). */
  installRequired?: boolean;
  /** The version Grove is tested with, for an agent whose next major version
   *  may work differently, and the one installed, when it says. */
  testedVersion?: string;
  version?: string;
  /** Present when the provider accepts an API key entered in the app. The
   *  key itself never reaches the renderer. */
  apiKey?: {
    label: string;
    helpUrl: string;
    /** How using a key is paid for, and what it does to the agent's own
     *  sign-in, shown under the field. */
    billingNote?: string;
    /** A key is saved. While saved it is used instead of any CLI sign-in,
     *  but see unverified. */
    saved: boolean;
    /** The OS can encrypt a key. Without it no key can be saved. */
    canStore: boolean;
    /** The provider refused the saved key the last time it was used. Cleared
     *  when a key is saved or removed. */
    rejected?: boolean;
    /** The key couldn't be checked: the provider couldn't be reached. The
     *  next conversation finds out. Until then an agent that would lose its
     *  own sign-in (Gemini CLI) keeps to that. */
    unverified?: boolean;
  };
  /** Present when the user can sign in with the provider's CLI instead of a
   *  key. `available` above says whether that CLI is installed. */
  cliSignIn?: {
    accountLabel: string;
    accountDetail?: string;
    cliName: string;
    command: ShellCommand;
    setupUrl: string;
  };
}

export interface PrerequisiteStatus {
  git: {
    available: boolean;
    version?: string;
    meetsMinimum?: boolean;
  };
  /** One entry per registered agent, keyed by adapter id. */
  agents: Record<string, AgentPrerequisiteStatus>;
  /** GitHub CLI — optional; only gates PR automation, never blocks the app. */
  gh?: {
    available: boolean;
    version?: string;
    authenticated?: boolean;
  };
}

// ─── Tool Categories (adapter-agnostic) ───

/**
 * Adapter-agnostic tool categories for renderer display logic.
 * Adapters map their provider-specific tool names to these categories
 * so the renderer doesn't need to know provider-specific tool names.
 */
export type ToolCategory = 'edit' | 'read' | 'bash' | 'question' | 'web_fetch' | 'agent' | 'other';

/** How long a permission request waits for an answer before it is denied,
 *  so a query can't hang forever on a prompt nobody sees. */
export const PERMISSION_TIMEOUT_MINUTES = 30;

/** Tokens the model read and wrote. `input` counts all it read, prompt
 *  caching included (cache reads and writes). */
export interface TokenCounts {
  input: number;
  output: number;
}

/** What a thread has used over its life, as its agent reported it. */
export interface ThreadUsage {
  spendUsd: number;
  tokens: TokenCounts;
}

/** How full a thread's context was at its latest reply (the counts of its
 *  latest usage event), with the window its latest turn's result named.
 *  Usage events aren't kept in the history (TRANSIENT_EVENT_TYPES), so main
 *  saves this with the thread: a thread opened again, after a restart too,
 *  shows its context meter before its next reply. */
export interface ThreadContextUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** A count of the whole context (after a compaction), not split by cache. */
  noCacheSplit?: boolean;
  contextWindow?: number;
  /** The thread's model when its result named the window. One saved by an
   *  older version has none. */
  windowModel?: string;
}

/** One model's part of a turn: its tokens (as TokenCounts) and, when the
 *  agent reports cost, its share of the turn's cost. */
export interface ModelTurnUsage extends TokenCounts {
  model: string;
  costUsd?: number;
}

/** One model's running totals over a query, keyed in the result by the
 *  provider's own name for it, so a resumed query can tell each turn's
 *  share (running-cost.ts). */
export interface ModelTotals extends TokenCounts {
  costUsd: number;
}

/** One turn in the usage ledger (main's usage-ledger.ts), kept after its
 *  thread is gone so all-time figures don't shrink. */
export interface UsageRecord {
  /** When the turn ended (epoch ms). For a turn from before turns were
   *  stamped, the time of the prompt before it, or none when that isn't
   *  known either. */
  at?: number;
  thread: string;
  /** The thread's project and name when the turn ended, for a thread that
   *  has since been removed. */
  repoPath?: string;
  title?: string;
  /** The agent's adapter id. */
  agent: string;
  /** The turn's cost, as turnSpend counts it (0 when none was reported). */
  usd: number;
  tokens: TokenCounts;
  /** How long the turn took, as the agent reported it. */
  ms: number;
  /** The models that did the turn, the thread's main model (which the
   *  turn's time goes to) first. None for turns from before models were
   *  recorded, or whose agent didn't name one. */
  models?: ModelTurnUsage[];
  /** Added up from a thread's history when the ledger began, so `at` is the
   *  prompt's time, not the turn's end. */
  backfilled?: true;
  /** Not a turn: what the agent used after its last one ended (a suggestion
   *  for the next prompt), counted when it was put to sleep or closed. */
  betweenTurns?: true;
}

/** Cost, tokens, time and turns, added up. */
export interface UsageTotals extends TokenCounts {
  usd: number;
  ms: number;
  turns: number;
}

/** Usage across every thread over a range, for the Usage dialog. */
export interface UsageSummary {
  total: UsageTotals;
  /** By model and agent. Turns with no model recorded (from before models
   *  were, or whose agent didn't name one) are under model '' for their
   *  agent. A turn and its time go to the thread's main model. Largest cost
   *  first, then most tokens. */
  byModel: (UsageTotals & { model: string; agent: string })[];
  /** By thread, largest cost first, then most tokens. `removed`: the thread
   *  is gone; title and project are from when it last ran. */
  byThread: (UsageTotals & { thread: string; title: string; repoPath: string; agent: string; removed: boolean; lastAt?: number })[];
  /** By local calendar day (YYYY-MM-DD, as localDay gives it), oldest
   *  first. Only days with a turn; undated turns are in none of them. */
  byDay: (UsageTotals & { day: string })[];
  /** Turns whose date isn't known (from before turns were stamped, with no
   *  prompt time either): counted only in all-time figures. */
  undated: UsageTotals;
  /** When live recording began (epoch ms), or null before any turn ended. */
  recordingSince: number | null;
  /** Still adding up threads' older history (first open only). */
  backfilling: boolean;
}

/** What a denied tool call tells the agent when the user typed no reply. */
export const DEFAULT_DENY_MESSAGE = 'User denied permission';
/** What "Approve and start fresh…" tells the agent as it declines the plan
 *  prompt to clear the thread and start the plan afresh. */
export const PLAN_RESTART_MESSAGE = 'Clearing and restarting with the plan.';

// ─── Agent Events (renderer-side, serializable) ───

/**
 * Serializable events sent from main → renderer via IPC.
 * These are adapter-agnostic events simplified for safe serialization
 * across the IPC boundary.
 */
export type AgentEvent =
  | { type: 'system_init'; sessionId: string; model: string; tools: string[]; agents?: string[]; skills?: string[]; slashCommands?: string[]; mcpServers?: { name: string; status: string }[] }
  // parentToolUseId: set when a subagent produced the event, to the id of the
  // Agent call that started it. See subagentParent().
  /** `limitNotice`: the agent's program saying that a limit was reached, in
   *  place of an answer. `unfinished`: a reply as far as it was streamed when
   *  its turn ended (stopped, cut off), with no uuid. If the agent sends the
   *  whole of it after all, that takes its place in the history, and comes to
   *  the window with the same index. */
  | { type: 'assistant_text'; text: string; uuid: string; parentToolUseId?: string; limitNotice?: true; unfinished?: true }
  | { type: 'assistant_tool_use'; toolName: string; toolInput: unknown; toolUseId: string; uuid: string; toolCategory?: ToolCategory; toolView?: ToolView; parentToolUseId?: string }
  /** More about a tool call the agent already reported: a title, its input
   *  or its edits once known (ACP agents fill a call in as it runs). Only
   *  the fields present change. */
  | { type: 'tool_update'; toolUseId: string; toolName?: string; toolInput?: unknown; toolCategory?: ToolCategory; toolView?: ToolView }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean; images?: StoredImage[]; parentToolUseId?: string }
  /** Files the agent made during the turn, sent just before its result.
   *  `more`: how many others were left off the list. `incomplete`: too much
   *  changed at once to see every file, so there may be others. */
  | { type: 'files_made'; files: MadeFile[]; more?: number; incomplete?: boolean }
  /** Restoring files kept a copy (`copy`, a commit) of the ones it replaced:
   *  after a rewind, after bringing a copy back, or when a restore failed
   *  partway (`unfinished`). The thread offers it back (bringBackFiles). `at`: when
   *  the copy was made (absent in older threads), as a rewind past the offer
   *  sends it again. */
  | { type: 'files_kept'; reason: 'rewind' | 'bring_back' | 'unfinished'; copy: string; at?: number }
  /** `totalCostUsd`: what this turn cost, in USD as the agent estimates it
   *  (absent when it doesn't say). `sessionCostUsd`: the conversation's
   *  running total the agent reported with it, when it reports one; a turn
   *  carrying it counts toward spend limits (older history has none).
   *  `turnTokens`: the tokens this turn used, when the agent says;
   *  `sessionTokens`: the conversation's running total it came from (Claude
   *  Code reports totals, which a resume starts from). */
  /** `at`: when the turn ended (epoch ms), stamped by main; older history
   *  has none. `models`: the turn's tokens and cost by model, the thread's
   *  main model first. `sessionModels`: each model's running totals, to
   *  resume from (Claude Code). `promptDropped`: the prompt failed, was
   *  stopped or hit a limit unanswered, and the agent may have forgotten it. `tookTranscript`: the agent
   *  got the transcript it was due after a switch in this turn, and kept it
   *  (agent-handoff.ts). `promptRefused`: a dropped prompt the agent itself
   *  turned down, not one that was stopped or that a connection, sign-in or
   *  usage limit failed. `refusedTranscript`: that prompt carried the
   *  transcript. `overtaken`: the next message had joined the history
   *  already, so its turn is under way and this is not its end. */
  | { type: 'result'; overtaken?: true; promptDropped?: true; promptRefused?: true; tookTranscript?: true; refusedTranscript?: true; subtype: string; result?: string; structured_output?: unknown; totalCostUsd?: number; sessionCostUsd?: number; turnTokens?: TokenCounts; sessionTokens?: TokenCounts; models?: ModelTurnUsage[]; sessionModels?: Record<string, ModelTotals>; durationMs?: number; isError: boolean; errors?: string[]; contextWindow?: number; at?: number }
  | { type: 'permission_request'; toolName: string; toolInput: unknown; toolUseId: string; requestId: string; decisionReason?: string; suggestions?: unknown[]; isPlanExecution?: boolean; toolCategory?: ToolCategory; toolView?: ToolView; planText?: string }
  | { type: 'thinking'; thinking: string; uuid: string; parentToolUseId?: string }
  | { type: 'partial_text'; text: string }
  | { type: 'partial_thinking'; text: string }
  /** `noCacheSplit`: inputTokens is the whole context, counted, with no split
   *  between cached and not (after a compaction). */
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number; noCacheSplit?: boolean }
  /** `postTokens`: the agent's estimate of the context left after compacting
   *  (Claude Code's post_tokens). Older history has none. */
  | { type: 'compact_boundary'; trigger: 'manual' | 'auto'; preTokens: number; postTokens?: number }
  | { type: 'tool_progress'; toolName: string; toolUseId: string; elapsedSeconds: number }
  | { type: 'activity'; activity: 'thinking' | 'tool_starting' | 'generating' | 'idle' ; toolName?: string }
  /** `at`: when it was sent (epoch ms). Older history has none. `steer`: sent
   *  into a running turn and logged where the agent read it; it has no
   *  checkpoint of its own, so there is no rewinding to it. `continued`: sent
   *  by Continue on a turn that was cut off (cut-off.ts). */
  | { type: 'user_message'; text: string; uuid?: string; images?: StoredImage[]; files?: StoredFile[]; at?: number; steer?: true; continued?: true }
  /** Steers the agent never read, given back to be queued: Stop came first
   *  (`stopped`), or the agent let them go. Live only (TRANSIENT_EVENT_TYPES). */
  | { type: 'steer_returned'; steers: { uuid: string; text: string }[]; stopped?: true }
  /** `level: 'warning'` renders prominently (e.g. read-safe mode without a sandbox).
   *  `newConversation` marks where the agent started a new conversation: it
   *  doesn't remember the turns above, so a rewind can't fork from them. */
  | { type: 'status'; message: string; level?: 'warning'; newConversation?: true }
  /** `auth`: a sign-in failure, so the UI offers a way to fix it. `keyRejected`:
   *  the provider refused the credentials outright (a bad or revoked key).
   *  `undelivered`: the last message never reached the agent (ipc.ts);
   *  `uuid` is the one the window gave it. */
  | { type: 'error'; message: string; auth?: boolean; keyRejected?: boolean; undelivered?: boolean; uuid?: string }
  | { type: 'process_exit'; exitCode?: number }
  /** The agent did a /clear: it has started afresh and remembers nothing
   *  above. Only the agent's adapter sends it, so nothing empties a thread for
   *  a /clear that failed or was never sent. Live only
   *  (TRANSIENT_EVENT_TYPES): main clears the history as it passes it on. */
  | { type: 'conversation_cleared' }
  /** The turn under way ended because Grove Bench stopped (cut-off.ts):
   *  written just before that turn's process_exit, by a quit (its `reason`),
   *  or at the next start for one a crash left unfinished ('unknown'). The
   *  thread offers to continue it until a prompt is sent or it's dismissed
   *  (turn_cut_off_dismissed). `at`: when, if known (epoch ms). */
  | { type: 'turn_cut_off'; reason: CutOffReason; at?: number }
  | { type: 'turn_cut_off_dismissed' }
  /** Only in the history: a message was here that has gone again since, in
   *  place of this try (sendMessage's `replaces`). It holds the place, as the
   *  window asks for older events, and jumps to one, by their index. */
  | { type: 'sent_again' }
  // Rate limiting
  /** `extraUsage`: the plan's own limit is reached but requests go on,
   *  billed as extra usage (overage). Present only when true. */
  | { type: 'rate_limit'; status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?: number; utilization?: number; rateLimitType?: string; extraUsage?: boolean }
  // Background tasks (Agent tool sub-tasks)
  /** `foreground`: the turn waits on it, a command that takes a while say. One
   *  moved to the background later turns up in background_tasks_changed. */
  | { type: 'task_started'; taskId: string; toolUseId?: string; description: string; taskType?: string; foreground?: true }
  | { type: 'task_progress'; taskId: string; toolUseId?: string; description: string; summary?: string; lastToolName?: string; totalTokens: number; toolUses: number; durationMs: number }
  | { type: 'task_notification'; taskId: string; toolUseId?: string; taskStatus: 'completed' | 'failed' | 'stopped'; summary: string; outputFile: string; totalTokens?: number; toolUses?: number; durationMs?: number }
  /** Authoritative list of every live background task (replace semantics).
   *  Foreground tasks, which the turn waits on, aren't in it. `at`: when the
   *  agent sent it (epoch ms), which main adds (see openCutOff). `restarted`:
   *  main's own, empty, as a new agent process starts: the tasks that ran
   *  went with the last one. */
  | { type: 'background_tasks_changed'; tasks: LiveBackgroundTask[]; at?: number; restarted?: true }
  /** Every prompt the agent has scheduled for itself and that is still to
   *  run (replace semantics). Kept in the history, so main knows which of
   *  them the agent brings back when it starts again. */
  | { type: 'scheduled_prompts'; prompts: ScheduledPrompt[] }
  // Auth status
  | { type: 'auth_status'; isAuthenticating: boolean; output: string[]; authError?: string }
  // Tool use summary (after compaction)
  | { type: 'tool_use_summary'; summary: string; toolUseIds: string[] }
  /** A guess at the user's next prompt, shown in the message box after a
   *  turn (at most one per turn; live only, see TRANSIENT_EVENT_TYPES). */
  | { type: 'prompt_suggestion'; suggestion: string }
  // Hook execution
  | { type: 'hook_event'; subtype: 'started' | 'progress' | 'response'; hookId: string; hookName: string; hookEvent: string; output?: string; outcome?: string; exitCode?: number }
  // MCP elicitation: a server asks the user for input mid-tool-call
  | { type: 'elicitation_request'; requestId: string; request: McpElicitationRequest }
  | { type: 'elicitation_resolved'; requestId: string; action: McpElicitationResponse['action'] }
  // MCP elicitation complete
  | { type: 'elicitation_complete'; serverName: string; elicitationId: string }
  // Files persisted to disk
  | { type: 'files_persisted'; files: { filename: string; fileId: string }[]; failed: { filename: string; error: string }[] }
  // Permission mode sync — source is required so the renderer knows whether to
  // respect user-explicit overrides ('sdk' may be stale, 'session' is authoritative)
  | { type: 'mode_sync'; mode: PermissionMode; source: 'sdk' | 'session' }
  // Adapter-declared session controls (descriptors depend on the model) and
  // their current values: emitted on query start, model switch, and control change.
  // `model`: the agent says it is on this one now (agent_model).
  | { type: 'controls_sync'; descriptors: ControlDescriptor[]; values: Record<string, string>; model?: string }
  // The user switched the conversation to another agent. Kept in the log:
  // it marks who answered which turns, and `transcript` says whether the new
  // agent gets a short transcript with the next message (agent-handoff.ts).
  // `fromSession` and `fromModel`: the old agent's own session and model, for
  // going back to it. `returned`: the new agent carries on in the session it
  // had here before (agent-conversation.ts). `tracked`: a result says when the
  // agent has the transcript (`tookTranscript`). Older history has neither,
  // and there the agent's first reply says so.
  | { type: 'agent_changed'; from: string; to: string; fromName: string; toName: string; transcript: boolean; tracked?: true; fromSession?: string; fromModel?: string; returned?: true }
  // The agent changed its own controls (an ACP agent leaving plan mode by
  // itself). Main records the values and sends controls_sync instead, so this
  // never reaches the renderer or the event log.
  | { type: 'agent_controls'; values: Record<string, string> }
  // The same for its model: one it took late, or what it stays on after it
  // turned the user's choice down.
  | { type: 'agent_model'; model: string }
  // Permission resolved (authoritative — emitted by main for all resolution paths)
  | {
      type: 'permission_resolved';
      requestId: string;
      toolUseId: string;
      decision: 'allow' | 'deny';
      /** The user's typed reply for a question (AskUserQuestion) or deny
       *  reason, so replayed history can still show what was answered. */
      message?: string;
      /** What the user attached to the answer. */
      images?: StoredImage[];
      files?: StoredFile[];
      /** Set when nobody answered: the request waited
       *  PERMISSION_TIMEOUT_MINUTES and was denied. */
      reason?: 'timeout';
    }
  // A limit was reached (shared/limits.ts): the thread waits before its next
  // tool call until the user continues or stops. `used` and `reachedAt` are
  // in the limit's units (USD, tool calls, minutes). `at`: when it asked.
  | { type: 'limit_request'; requestId: string; limit: LimitKind; used: number; reachedAt: number; nextAllowance: number; at?: number }
  // How it ended. `allowance`: the new point to stop at after Continue, kept
  // in the log so a thread's spend allowance survives a restart, and
  // `setting` the round of the limit it gave. Neither when nothing was in
  // the way any more (a new day, the limit turned off).
  | { type: 'limit_resolved'; requestId: string; limit: LimitKind; decision: 'continue' | 'stop'; allowance?: number; setting?: number; reason?: 'timeout' | 'withdrawn' }
  // Memory auto-save status. `savedTo`: how many of the history's events have
  // been read for memory by then, so a thread opened again isn't read afresh,
  // but for the messages at `unread`, which didn't fit.
  | { type: 'memory_autosave'; status: 'started' | 'completed' | 'skipped'; filesWritten?: string[]; savedTo?: number; unread?: number[] }
  /** Rewind checkpoint. `message`: the message it went back to, for the
   *  message box, as the window may not have loaded that far. Sent to the
   *  window only: the log just lost that message. */
  | { type: 'rewind'; toMessageId: string; conversationOnly?: boolean; filesOnly?: boolean; message?: { text: string; images?: StoredImage[]; files?: StoredFile[] } }
  // Git has no user.name/user.email for this conversation's checkout, so the
  // agent's commits will likely fail. Emitted at most once per conversation.
  | { type: 'git_identity_missing' };

/** The Agent call whose subagent produced this event, or undefined for the
 *  conversation's own events. A subagent's work belongs to its own thread,
 *  not the conversation's turn: it can carry on after the turn ends. */
export function subagentParent(event: AgentEvent): string | undefined {
  return 'parentToolUseId' in event ? event.parentToolUseId : undefined;
}

/**
 * Where a thread's agent is as its history ends, from main: whether a turn is
 * under way, and the requestIds of the prompts still waiting on the user
 * (permission prompts and the agent's questions, MCP questions, limit
 * questions). The history alone can't tell: one cut off mid-turn (the app
 * quit or was killed then) ends just like a turn still running. A thread
 * with no live agent (closed, or still being set up) runs no turn and asks
 * nothing.
 */
export interface ThreadTurnState {
  midTurn: boolean;
  pendingPromptIds: string[];
  /** The agent's process is up, between turns too. Background tasks it
   *  started (a dev server) run on until it stops, so the history's
   *  running ones are still running; without it they are gone. */
  agentLive: boolean;
  /** While the agent is live, its latest list of live background tasks,
   *  when it isn't empty. The history page may not reach back to the event
   *  that listed a long-running one (a dev server), and /clear wipes it. */
  backgroundTasks?: LiveBackgroundTask[];
}

/** One task in the agent's own list of its live background tasks
 *  (background_tasks_changed). `shellKind` is a local_bash task's kind when
 *  the agent gives one: 'monitor' for the Monitor tool's watch command.
 *  `command`: what a shell or monitor runs, when its call is known (the
 *  description is the agent's own words for it).
 *  `observerOwned`: a shell or monitor started by one of the agent's
 *  observers rather than by the agent or its subagents. */
export interface LiveBackgroundTask {
  taskId: string;
  taskType?: string;
  description: string;
  shellKind?: string;
  command?: string;
  observerOwned?: boolean;
}

/** Task types that are an agent at work: a subagent, or a workflow run here
 *  or remotely. Not a background shell ('local_bash'): that can be a dev
 *  server that never ends. */
export const AGENT_TASK_TYPES: ReadonlySet<string> = new Set(['local_agent', 'local_workflow', 'remote_agent']);

/** A prompt the agent scheduled for itself: a repeating or one-time prompt,
 *  or a wakeup of the loop it is in. Its text isn't kept. */
export interface ScheduledPrompt {
  id: string;
  /** Runs again and again, until it is deleted or `expiresAt`. */
  recurring?: true;
  /** When a one-time prompt or a wakeup runs. */
  dueAt?: number;
  expiresAt?: number;
  /** Saved in the project's folder, not only in the agent's process. */
  saved?: true;
  /** Ends with the agent's process: a wakeup, or a prompt from before a
   *  /clear. The rest come back when the thread is resumed. */
  untilExit?: true;
}

/** A page of a thread's history. `turn` is read in the same step as the
 *  events, so it fits the end of the history as main had it then: an event
 *  logged later is in neither. */
export interface EventHistoryPage {
  events: AgentEvent[];
  totalCount: number;
  startIndex: number;
  turn: ThreadTurnState;
}

/** What a thread's agent has, as main last learned it: from its reports
 *  (system_init) and, for an agent that reports only with the first prompt
 *  (Claude Code), from asking it as it starts. Main keeps it, so a pane
 *  shows it whatever its history page holds. */
export interface AgentSystemInfo {
  tools: string[];
  agents: string[];
  skills: string[];
  slashCommands: string[];
  mcpServers: { name: string; status: string }[];
}

/** A single full-history search match (main-process search over event history). */
export interface EventSearchHit {
  /** Index of the matching event in the session's (prelaunch-prefixed) history. */
  eventIndex: number;
  /** Display category for the dropdown (user / assistant / thinking / tool / …). */
  kind: string;
  /** Whitespace-collapsed text window around the match, ellipsised when truncated. */
  snippet: string;
  /** Words search (the thread finder): the event holds every word of the
   *  query, but not together as typed. Such hits rank after the others. */
  wordsApart?: boolean;
}

/** A search match from the cross-session search (SessionFinder "in conversations"). */
export interface CrossSessionSearchHit extends EventSearchHit {
  /** Session whose history contained the match. */
  sessionId: string;
}

/** Lightweight conversation context for a session, derived from its event history.
 *  Used for sidebar subtitles / search entries when the renderer hasn't loaded
 *  the session's messages (e.g. stopped sessions). */
export interface SessionPreview {
  /** First real user prompt (slash commands skipped), whitespace-collapsed. */
  firstPrompt: string;
  /** Most recent user/assistant text, whitespace-collapsed. */
  lastText: string;
  /** Its last turn ended with an error (last-turn.ts). Present only when true. */
  failed?: true;
  /** Its last turn was cut off and nothing has answered that yet (cut-off.ts). */
  cutOff?: CutOff;
}

/** A turn cut off when Grove Bench stopped, still waiting for Continue or
 *  Dismiss: why, and when if known (cut-off.ts). */
export interface CutOff {
  reason: CutOffReason;
  at?: number;
}

// ─── PTY / Terminal ───

/** @deprecated Legacy shell output event — replaced by PTY data stream. */
/** Permission decision from renderer → main */
export interface PermissionDecision {
  requestId: string;
  behavior: 'allow' | 'deny' | 'allowAlways';
  message?: string; // denial message
  /** Attached to a question's answer, which goes as a denial. */
  images?: ImageAttachment[];
  files?: FileAttachment[];
  updatedPermissions?: unknown[]; // PermissionUpdate[] from adapter suggestions
}

// ─── Git Status ───

/** 'conflicted': a merge, rebase or cherry-pick left the file unmerged
 *  (one entry, never staged; `conflict` says how). */
export type GitFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'copied' | 'conflicted';

export interface GitStatusEntry {
  filePath: string;
  status: GitFileStatus;
  staged: boolean;
  origPath?: string;
  /** A conflicted file's status code (see CONFLICT_KINDS). */
  conflict?: GitConflictCode;
  /** Line counts of the row's diff, from `git diff --numstat`; absent for untracked files. */
  additions?: number;
  deletions?: number;
  /** What the row's diff goes from and to: the ids git has for both. Lets the
   *  UI tell when the diff changed since the user last viewed it. Only for
   *  comparing. */
  contentHash?: string;
  /** A checkpoint comparison: still on disk, but ignored by git since, so
   *  the later snapshot doesn't have it. No line counts. */
  nowIgnored?: true;
}

/** What the Changes tab shows. `working`: Uncommitted, the working tree
 *  (staged / unstaged / untracked, like a git client). `branch`: Committed,
 *  the branch's commits since it diverged from the base (like a pull
 *  request), from HEAD and never the working files. */
export type DiffScope = 'working' | 'branch';

/** At most this many of a branch's commits to pick from in Changes. */
export const MAX_LISTED_COMMITS = 300;

export interface GitStatusOptions {
  scope?: DiffScope;
  /** Base branch (merge-base with HEAD is the comparison point). The
   *  `working` scope takes it to count what is committed. */
  base?: string;
  /** `base` is an open pull request's: compare with origin's copy of it, as
   *  GitHub does. */
  asPr?: boolean;
  /** `branch` scope: list what this one of its commits changed (a full id).
   *  When the branch no longer has it (amended, rebased), all of them. */
  commit?: string;
  /** Kill each git command after this many ms, answering with `error`: for
   *  a check the user waits on (the delete and remove-project dialogs). */
  timeout?: number;
  /** Someone waits on this read (Changes opened, a tab picked, Try again),
   *  so it doesn't wait its turn behind the other projects' reads. */
  waiting?: boolean;
  /** Read the thread's worktree of this linked project instead of its own.
   *  A git operation stopped part way there isn't reported: the Changes tab
   *  only finishes or aborts the thread's own. */
  linkedRepo?: string;
  /** Count what else goes with the thread's worktree, for the checks before
   *  it is deleted: commits no branch has (`loose` in the answer), and those
   *  and stashes only its submodules, or other repositories inside it, have
   *  (`submoduleCommits`), whose new files are
   *  listed too, as a change to the submodule. Uncommitted scope only. */
  loose?: boolean;
}

/** A git operation stopped part way, waiting on the user: a merge, rebase,
 *  cherry-pick or revert with conflicts to resolve (or resolved, waiting
 *  to be finished). */
export interface GitOperation {
  kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert';
  /** Merge: the branch coming in. Rebase: the branch it goes onto. */
  incoming?: string;
  /** The branch being merged into or rebased. */
  branch?: string;
  /** Rebase: how far it has got. */
  step?: number;
  total?: number;
  /** Cherry-pick or revert: the commit, short. */
  commit?: string;
  /** Merge: git's message for the merge commit (MERGE_MSG, without comments). */
  message?: string;
  /** Picking or reverting several commits, between two of them, when git
   *  never started the next (a file was in the way, or a stopped one was
   *  reset away): that commit, short. git's --continue passes over it. */
  passesOver?: string;
  /** Picking or reverting several commits, between two of them, after a
   *  commit made by hand: git's abort won't take the branch back. */
  byHand?: true;
}

/** A file changed on the branch, committed or not. */
export interface ChangedFile {
  filePath: string;
  /** The name it was renamed from. */
  origPath?: string;
  /** Committed lists it, Uncommitted lists it, or both. */
  committed?: true;
  uncommitted?: true;
  /** Not in the working tree any more. */
  gone?: true;
}

export interface GitStatusResult {
  /** The rows of the scope asked for. */
  entries: GitStatusEntry[];
  /** Every file changed on the branch, each once, whichever scope was asked
   *  for. */
  changed?: ChangedFile[];
  /** How many files each scope lists, each file once. `committed` is absent
   *  when there is no base to compare with, or it couldn't be read. */
  committed?: number;
  uncommitted?: number;
  /** A checkpoint comparison: how many files it leaves out, as all that
   *  changed in them came in with a merge, pull or rebase. */
  broughtIn?: number;
  /** Uncommitted files in conflict. */
  conflicts?: number;
  /** A merge, rebase, cherry-pick or revert in progress. */
  operation?: GitOperation;
  /** The ref `base` resolved to (`main` or `origin/main`). */
  baseRef?: string;
  /** `branch` scope: the branch's commits that can be shown by themselves,
   *  newest first. */
  commits?: CommitEntry[];
  /** The one of them `entries` are of, when one was asked for. */
  commit?: string;
  /** Set when the branch scope could not find a merge base with `base`. */
  scopeError?: string;
  /** Uncommitted scope: what is staged, as git names its content. Given back
   *  on commit, which goes ahead only if it is still that. */
  stagedAs?: string;
  /** Commits made with HEAD detached that no branch, tag or remote has, when
   *  asked for: they go with the worktree, even if its branch is kept. */
  loose?: number;
  /** Commits and stashes its submodules, and other repositories inside it,
   *  have that their remotes don't, when `loose` is asked for: their clones
   *  go with the worktree. */
  submoduleCommits?: number;
  /** Files and folders git ignores that go with the worktree, when `loose` is
   *  asked for and there are any: not those a tool fills again, nor files
   *  copied from the project and still the same there. */
  ignored?: string[];
  /** Those of them that were copied from the project (.env) and differ from
   *  its own now. */
  changedCopies?: string[];
  /** Set when git could not read the status: `entries` being empty then
   *  does not mean the tree is clean. */
  error?: string;
}

export interface FileDiffOptions {
  /** Diff the commits, from the merge-base with this branch to HEAD, instead
   *  of the uncommitted files. */
  base?: string;
  /** As in GitStatusOptions. */
  asPr?: boolean;
  /** With `base`: what this one commit changed instead (a full id). */
  commit?: string;
  /** A renamed file's old name, else its diff shows all of it as new. */
  renamedFrom?: string;
  /** Read the thread's worktree of this linked project instead of its own
   *  (read only: docs/linked-projects-plan.md). */
  linkedRepo?: string;
}

/** Lines of the "new side" of a file (working tree, the index for a staged
 *  diff, HEAD for a committed one), used to expand context around hunks. Null when unreadable / binary. */
export type FileLinesResult = { lines: string[] } | null;

/** Which checkpoint comparison to show: what one turn changed, everything
 *  since a checkpoint (rewind preview), or the whole session. */
export type CheckpointDiffScope = 'turn' | 'since' | 'full';

/** Result of a single-file diff request. Text files carry a unified patch; binary
 *  and image files are flagged so the UI can show a card / thumbnails instead of garbled text. */
export type FileDiffResult =
  | { kind: 'text'; patch: string }
  | { kind: 'binary' }
  /** Data URLs of the image before and after, null where it isn't there. */
  | { kind: 'image'; before: string | null; after: string | null }
  /** A diff too big to show: a new file over the size limit, or a patch over
   *  it. `atLeast`: git was stopped at the limit, so `bytes` is only that. */
  | { kind: 'tooLarge'; bytes: number; atLeast?: boolean };

/** How far a rewind reaches. Default (neither flag) restores files AND
 *  truncates the conversation. `conversationOnly` keeps the files on disk;
 *  `filesOnly` keeps the conversation (used for checkpoints from before a
 *  `/clear`, whose messages no longer exist to rewind to). */
export interface RewindOptions {
  conversationOnly?: boolean;
  filesOnly?: boolean;
}

export interface CheckpointListItem {
  uuid: string;
  turn: number;
  ref: string;
  text?: string;
  /** When it was taken (epoch ms, to the second). */
  at?: number;
  /** True when this checkpoint was captured before the most recent `/clear`.
   *  Its files can still be restored, but its message is no longer part of
   *  the conversation, so a conversation rewind to it is not offered. */
  beforeClear?: boolean;
  /** False when its message has left the thread (before a /clear, or the
   *  target of an earlier rewind): only its files can be restored. */
  inThread?: false;
  /** The snapshot for this message failed, so there is nothing to compare
   *  with or go back to, and what its turn changed counts as part of the
   *  checkpoint before it, whose number `turn` is. `ref` is empty. */
  missing?: true;
}

/** Aggregate diff statistics (git diff --numstat totals). */
export interface DiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}

/** One turn in the session's diff history: what that turn changed on disk. */
export interface DiffHistoryEntry extends DiffStats {
  uuid: string;
  turn: number;
  text?: string;
}

/** Per-turn diff history plus the cumulative stats across the whole session. */
export interface DiffHistoryResult {
  entries: DiffHistoryEntry[];
  total: DiffStats;
  /** What the thread's snapshots leave out that is still there. Absent when
   *  there is nothing. */
  leftOut?: LeftOutPath[];
}

/** A file or folder snapshots leave out, which a rewind doesn't touch: a
 *  git repository with no commit yet, which git can't take in, a file that
 *  couldn't be read, or an untracked one too large to copy. */
export interface LeftOutPath {
  /** From the top of the worktree. */
  path: string;
  why: 'no-commits' | 'unreadable' | 'too-large';
}

// ─── PR Info ───

/** Rollup of a PR's status checks (CI). Null when the PR has no checks. */
export interface PrChecksSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  /** Didn't run (their conditions weren't met): neither passed nor in the
   *  way. Absent when none. */
  skipped?: number;
}

/** An open pull request, as listed for picking one to review. */
/** A PR asking the gh user for a review (Waiting for my review). */
export interface ReviewRequest extends OpenPrSummary {
  /** Where its branch is checked out in the project already, by git (the
   *  project folder, a thread's worktree or one made outside Grove Bench),
   *  when it is: git allows a branch in one worktree at a time. */
  checkedOutAt?: string;
}

/** One PR's details, for the agent it is attached for (lib/pr-reference.ts). */
export interface PrDetails {
  number: number;
  title: string;
  body: string;
  author: string;
  /** OPEN, CLOSED or MERGED. */
  state: string;
  isDraft: boolean;
  url: string;
  baseRefName: string;
  headRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** The first 100: gh lists no more. */
  files: { path: string; additions: number; deletions: number }[];
}

/** A PR attached to a message. `comments` is null when they couldn't be read. */
export interface PrReference {
  pr: PrDetails;
  comments: PrReviewComments | null;
}

/** A thread attached to a message: its title, and what the agent reads. */
export interface ThreadReference {
  title: string;
  text: string;
}

export interface OpenPrSummary {
  number: number;
  title: string;
  /** The PR's head branch. */
  headRefName: string;
  /** Login of the PR's author; empty when gh didn't report one. */
  author: string;
  isDraft: boolean;
  /** Head branch lives in a fork, so it isn't a branch of this repo. */
  isCrossRepository: boolean;
  url: string;
}

/** A failed job of a GitHub Actions run, by the check that reports it. */
export interface FailingJob {
  /** Digits only. Absent when the check's link names only the run, so
   *  there is no job log to read. */
  id?: string;
  /** The check's name, as GitHub shows it. */
  name: string;
  /** How long it ran, in whole seconds, when GitHub says. */
  seconds?: number;
}

/** GitHub's own verdict on merging a PR (mergeStateStatus), lower case:
 *  clean (nothing stops it), behind (its base moved on and must be merged
 *  in first), blocked (a required review, check or rule), dirty
 *  (conflicts), unstable (checks that aren't required failed), has_hooks
 *  (clean, with pre-receive hooks), draft, unknown (not worked out yet). */
export type PrMergeState = 'clean' | 'behind' | 'blocked' | 'dirty' | 'unstable' | 'has_hooks' | 'draft' | 'unknown';

/** A reviewer's latest review that counts. */
export interface PrReviewer {
  login: string;
  state: 'approved' | 'changes_requested' | 'commented';
}

/** A GitHub Actions run with failed jobs: what
 *  `gh run view <runId> --repo <repo> --log-failed` needs, and the failed
 *  jobs, whose own logs can be read while the rest of the run goes on. */
export interface FailingRun {
  /** OWNER/REPO, or HOST/OWNER/REPO off github.com (gh's --repo form). */
  repo: string;
  /** Digits only. */
  runId: string;
  /** The workflow's name, when GitHub gives it. */
  workflow?: string;
  /** Its failed jobs. */
  jobs: FailingJob[];
  /** Other jobs of the run are still going. gh shows the run's log, and
   *  GitHub reruns its failed jobs, only once the whole run has finished. */
  pending?: boolean;
}

export interface PrInfo {
  number: number;
  url: string;
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft?: boolean;
  title?: string;
  /** APPROVED | CHANGES_REQUESTED (by GitHub's decision, or by a reviewer
   *  while GitHub has none or another) | REVIEW_REQUIRED | '' (none). */
  reviewDecision?: string;
  checks?: PrChecksSummary | null;
  /** Head commit the checks ran against. */
  headSha?: string;
  /** When it was merged or closed. */
  closedAt?: string;
  /** Names of the currently failing checks. */
  failingChecks?: string[];
  /** The GitHub Actions runs behind the failing checks, in the PR's own
   *  repository. Absent when there are none: checks from other CI services
   *  keep their logs elsewhere. */
  failingRuns?: FailingRun[];
  /** With failingRuns, the names of the failing checks that are not jobs in
   *  them: other CI services', or Actions runs in another repository.
   *  Absent when none, and without failingRuns (then every failing check is
   *  one of these). */
  otherFailingChecks?: string[];
  /** Opaque ids of conversation comments + submitted reviews, diffed to detect
   *  new feedback. One hidden on GitHub ends in HIDDEN_MARK. */
  commentSignature?: string[];
  /** Branch the PR merges from. Not always the session's recorded branch: the
   *  agent may open a PR from another branch it checked out in the session. */
  headRefName?: string;
  /** The repository that branch is in (OWNER/NAME), when it isn't origin,
   *  where Grove pushes: a fork's PR worked on here. */
  headRepo?: string;
  /** Branch the PR merges into. Two open PRs from one head differ only here. */
  baseRefName?: string;
  /** Whether the gh account opened this PR. GitHub doesn't let an author
   *  approve or request changes on their own PR. Absent when either login
   *  is unknown. */
  viewerIsAuthor?: boolean;
  /** GitHub's verdict on merging, when it gives one. */
  mergeState?: PrMergeState;
  /** Auto-merge is on: GitHub merges the PR by itself once nothing stops it. */
  autoMerge?: boolean;
  /** Each reviewer's latest review that counts, oldest first. Absent when none. */
  reviewers?: PrReviewer[];
  /** Whom a review is asked of and hasn't come from yet: logins, or team
   *  names. Absent when none. */
  requestedReviewers?: string[];
  /** Names of the checks not yet passed or failed (checks.pending counts
   *  them): queued, running, or a required status not reported yet. Absent
   *  when none. */
  runningChecks?: string[];
  /** The checks that passed or were skipped. Absent when none. */
  passedChecks?: PrPassedCheck[];
}

/** A check that doesn't hold the PR up. */
export interface PrPassedCheck {
  name: string;
  /** How long it ran, when GitHub says. */
  seconds?: number;
  /** It didn't run (its conditions weren't met), which doesn't hold it up. */
  skipped?: true;
}

/** How a PR merges into its base: one squashed commit, a merge commit, or
 *  its commits rebased onto the base. */
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase'];

/** Which PR an action is for. Its URL names the repository and host, so gh
 *  acts there, not on whatever repository the folder's remotes point to. */
export interface PrRef {
  number: number;
  url: string;
}

/** What the PR tab may offer for a PR (pr-actions.ts): the
 *  repository's merge settings, and what the gh account may do to it. */
export interface PrActionOptions {
  /** The merge methods the repository allows, in MERGE_METHODS order. */
  methods: MergeMethod[];
  /** The repository deletes a merged PR's branch itself. */
  deleteBranchOnMerge: boolean;
  /** Auto-merge can be turned on for PRs in this repository. */
  autoMergeAllowed: boolean;
  /** The base branch has a merge queue: a merge adds the PR to it, and the
   *  queue merges it later, its own way. */
  mergeQueue: boolean;
  /** The account may bypass the base branch's rules and merge now (gh pr
   *  merge --admin), the merge queue too. */
  canMergeAsAdmin: boolean;
  canEnableAutoMerge: boolean;
  canDisableAutoMerge: boolean;
  /** The branch is behind its base, and the account may bring it up to date. */
  canUpdateBranch: boolean;
  /** The account may push to this repository and the PR's branch is in it
   *  (not a fork's), so it may delete the branch after the merge. */
  canDeleteBranch: boolean;
  /** Open PRs based on this PR's branch: deleting it would pull their base
   *  from under them, so it's kept. */
  stackedPrs: number;
}

/** A merge the user confirmed in the PR tab. */
export interface PrMergeRequest extends PrRef {
  method: MergeMethod;
  /** The head commit the confirm showed: GitHub refuses the merge if the
   *  branch has moved since (gh pr merge --match-head-commit). */
  headSha: string;
  /** Bypass the base branch's rules (gh pr merge --admin). */
  admin?: boolean;
  /** Then delete the PR's branch on GitHub. Never the local one: the
   *  thread's worktree has it checked out. */
  deleteBranch?: boolean;
}

/** What a merge, or a branch delete, came to. */
export interface PrActionResult {
  /** GitHub merged it (rather than adding it to a merge queue, say). */
  merged?: boolean;
  /** The branch was deleted on GitHub (or was already gone). */
  branchDeleted?: boolean;
  /** What the user should know: it went to the merge queue, or the branch
   *  was kept and why. */
  note?: string;
}

/** Why Update branch left the thread's copy as it was. */
export type PrUpdateSkip =
  /** An agent is working in the checkout. */
  | 'busy'
  /** The checkout is on another branch. */
  | 'other-branch'
  /** The checkout's branch isn't what GitHub had before (commits not
   *  pushed, or not pulled): changing it could lose work. */
  | 'diverged'
  /** GitHub hadn't moved the branch yet when we looked. */
  | 'not-yet';

/** What Update branch did to the thread's copy, once GitHub had updated the
 *  PR's branch. */
export interface PrUpdateResult {
  pulled: boolean;
  skipped?: PrUpdateSkip;
  /** git's reason, when bringing the copy up to date failed. */
  pullError?: string;
}

export type PrReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

/** A line comment from the Changes tab, to post with a PR review. Lines are
 *  numbered as in Committed's diff: `old` is the base side. */
export interface PrReviewLineComment {
  filePath: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  /** The commented lines' text, quoted when the comment can't go on its lines. */
  snippet: string;
  body: string;
}

export interface PrReviewSubmit {
  prNumber: number;
  event: PrReviewEvent;
  /** The review summary (Markdown). GitHub needs one to comment or request changes. */
  body: string;
  comments: PrReviewLineComment[];
}

export interface PrReviewSubmitResult {
  /** The review on GitHub, when it said. */
  url: string | null;
  /** Comments posted on their lines. */
  inline: number;
  /** Comments quoted in the summary instead: their lines aren't in the PR's
   *  diff, or read differently there than when the comment was written. */
  quoted: number;
}

/** A review comment or review body on a PR (flattened for prompts/UI). */
export interface PrReviewComment {
  id: string;
  author: string;
  /** OWNER | MEMBER | COLLABORATOR | CONTRIBUTOR | NONE | ... */
  authorAssociation: string;
  /** File the comment is anchored to (absent for review bodies / conversation comments). */
  path?: string;
  line?: number;
  /** The lines of the diff it is on, the last one its own, each with its
   *  +, - or space. Not on replies. */
  hunk?: string;
  body: string;
  /** When it was there to read (ISO), which for one on a line of code is when
   *  its review was sent, and its page on GitHub. */
  createdAt?: string;
  url?: string;
  /** For a reply on a line of code: the id of the comment that started it. */
  replyTo?: string;
  /** Written by the gh account: you, or the agent for you. */
  mine?: true;
  /** Its thread was marked resolved on GitHub. Only on comments on a line of
   *  code: GitHub has nothing like it for the others. */
  resolved?: true;
  /** The line it was on has changed since. */
  outdated?: true;
  /** For one on a line of code: GitHub's id of its thread, and what the gh
   *  account may do to that. */
  thread?: { id: string; canReply?: true; /** Or reopen it, when resolved. */ canResolve?: true };
}

/** How the failure ends when a reply to a review comment may have been posted
 *  all the same (prReply). */
export const PR_REPLY_UNSURE = 'The reply may still have been posted, so check the PR before you post it again.';

/** GitHub's own limit on a comment's length. */
export const MAX_COMMENT_CHARS = 65_536;

/** A PR's comments, as far as they are read. */
export interface PrReviewComments {
  list: PrReviewComment[];
  /** GitHub may have more: it filled a page with one kind of them. */
  more: boolean;
  /** How many were left out as hidden on GitHub (spam, off-topic, outdated and
   *  so on). Null when it didn't say of all of them, so some may be in `list`. */
  hidden?: number | null;
}

export interface PrCreateOpts {
  title: string;
  body: string;
  base: string;
  draft?: boolean;
}

/** What a push fails with when the user stopped it (stopPush). */
export const PUSH_STOPPED = 'The push was stopped';

/** How the failure starts when a pull request was made but couldn't be read
 *  back (createPr): trying again would only be refused. */
export const PR_MADE_UNREAD = "The pull request was made, but it couldn't be read back. Check it on GitHub.";

/** Where the local branch stands against its copy on GitHub. */
export interface GitSyncStatus {
  /** That copy, as git names it (`origin/feat`). Null: never pushed, or no
   *  longer there (deleted after a merge). */
  upstream: string | null;
  ahead: number;
  behind: number;
  /** GitHub has commits of the branch that were never fetched, which
   *  `behind` doesn't count. */
  unfetched?: true;
  /** Commits pushed since the branch's PR was merged, in neither it nor its
   *  base. Absent when there are none. */
  sinceMerge?: number;
  /** The branch has commits that may be from after its PR ended or not: where
   *  that left off was never fetched. `ahead` doesn't count them. */
  uncounted?: true;
  /** The project has no remote to push to, or its origin has nothing on it
   *  yet (unpublished in git.ts). */
  unpublished?: 'no-remote' | 'empty';
}

/** The PR of the branch checked out, which says where GitHub has it
 *  (syncStatus in git.ts). */
export interface SyncPr {
  headSha: string;
  headRefName: string;
  /** Merged or closed: its head no longer says where GitHub has the branch. */
  over?: true;
  /** Its base, once merged. */
  mergedInto?: string;
  /** When it was merged or closed. */
  endedAt?: string;
  /** Its branch is in another repository than origin. */
  fork?: true;
}

/** A thread's linked project as git sees it now (git:linkedStatus): for its
 *  block in the PR tab and the delete checks. Each null is "couldn't tell". */
export interface LinkedProjectStatus {
  repoPath: string;
  /** The thread's worktree of it. */
  path: string;
  /** The worktree's folder isn't there. */
  missing?: boolean;
  /** Nor is the folder it was made in (a drive that isn't connected), so it
   *  may still hold work. Without this it was deleted, and holds none. */
  away?: boolean;
  /** The project's own folder is gone, so git can't read the worktree. */
  projectMissing?: boolean;
  /** The branch checked out there now (null: none, or detached). */
  branch: string | null;
  /** Files changed there and not committed. */
  uncommitted: number | null;
  sync: GitSyncStatus | null;
  /** The project's default branch, which `unmerged` counts against. */
  base: string | null;
  /** Commits on the branch that `base` doesn't have. */
  unmerged: number | null;
  /** Commits made there with HEAD detached that no branch, tag or remote
   *  has: they go with the worktree, even if its branch is kept. */
  loose: number | null;
  /** Commits and stashes its submodules, and other repositories inside it,
   *  have that their remotes don't, which go with the worktree too. Null when they can't be counted, absent when not
   *  asked for (`loose`). */
  submoduleCommits?: number | null;
  /** As GitStatusResult's, for its worktree, when `loose` is asked for. */
  ignored?: string[];
  changedCopies?: string[];
}

/** A branch that deleting a thread was asked to delete too and kept: it has
 *  commits that aren't merged and Grove didn't make it (or the thread had
 *  left it), it is checked out somewhere else, it is the project's default
 *  or base branch, or git failed. */
export interface KeptBranch {
  branch: string;
  repoPath: string;
  reason: 'unmerged' | 'inUse' | 'base' | 'failed';
}

/** One commit on the session branch that isn't on the base branch. */
export interface BranchCommit {
  subject: string;
  body: string;
}

/** getBranchCommits' answer. With `error` set, `commits` is empty because
 *  they couldn't be listed, not because there are none. */
export interface BranchCommitsResult {
  commits: BranchCommit[];
  error?: string;
  /** The repository has neither <base> nor origin/<base>: the base branch
   *  setting names a branch this project doesn't have. */
  missingBase?: true;
}

/** A commit with its id, for pickers (cherry-pick source lists). */
export interface CommitEntry {
  sha: string;
  shortSha: string;
  subject: string;
}

/** Outcome of a branch operation (rebase / cherry-pick / squash). A failed
 *  operation is always unwound (`--abort`) before returning, so the worktree
 *  is never left mid-operation; `conflicts` lists the files that clashed. */
export interface GitOpResult {
  success: boolean;
  conflicts?: string[];
  error?: string;
  /** A rebase that had nothing to move: the branch has all of it already. */
  upToDate?: boolean;
  /** A rebase that couldn't fetch first, so what it used may be behind. */
  notFetched?: boolean;
}

/** Outcome of switching a conversation's checkout to another branch. Every
 *  conversation sharing that checkout moves with it, so `sessionIds` lists
 *  all of them (the one that asked included). */
export type BranchSwitchResult =
  /** `hookError`: switched, but the project's post-checkout hook failed, printing this. */
  | { success: true; branch: string; sessionIds: string[]; hookError?: string }
  | { success: false; error: string };

/** The recorded branch moved to follow the checkout (the agent or a terminal
 *  ran `git checkout`). `sessionIds` are every conversation sharing it. */
export interface BranchSyncResult {
  branch: string;
  sessionIds: string[];
}

// ─── Thinking Level ───

/** Provider-agnostic thinking/reasoning effort level. Each adapter maps these
 *  to its own mechanism (token budgets, effort params, on/off, ...).
 *  'high' means the provider's default/maximum reasoning behavior.
 *  'adaptive' lets the model decide when and how much to think. */
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'adaptive';

/** Canonical order of the Claude adapter's thinking options. */
export const THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'adaptive'];

// ─── Session Controls ───

/** Visual weight for a control option's status-bar badge. Adapters pick a
 *  tone; the renderer maps it to theme colours so providers never hardcode
 *  CSS. */
export type ControlTone = 'muted' | 'neutral' | 'info' | 'warning' | 'accent' | 'accent-soft' | 'success' | 'highlight' | 'danger';

export interface ControlOption {
  value: string;
  /** Short badge text, e.g. "Plan" or "Think: Low". */
  label: string;
  /** Longer explanation for settings UIs and tooltips. */
  description?: string;
  tone?: ControlTone;
  /** Options that belong to a different source than the provider's own
   *  (e.g. an app-level mode) name it here. The UI draws a divider and this
   *  heading where the group changes, so ungrouped options come first. */
  group?: string;
}

/**
 * A runtime toggle an adapter exposes for a session (permission mode, effort,
 * speed, ...). Adapters declare these per model so the status bar renders
 * exactly the options a provider supports instead of forcing every provider
 * into one fixed enum. Well-known ids get app-level keyboard shortcuts (see
 * CONTROL_SHORTCUTS); any other id is rendered as a plain cycling badge.
 */
export interface ControlDescriptor {
  id: string;
  /** Human label for tooltips and settings, e.g. "Mode", "Thinking". */
  label: string;
  /** Ordered options; the badge cycles through them in this order. */
  options: ControlOption[];
  /** Value applied when the session has no recorded choice. */
  default: string;
  /** A well-known control this one stands in for, so its shortcut applies:
   *  an ACP agent's thought level ('acp:effort') is its Effort. */
  role?: 'thinking' | 'effort' | 'speed';
}

/** Control ids the app knows about. Permission mode is special-cased because
 *  the session manager implements app-level behaviour (read-safe mode) on top of
 *  the adapter's mapping; everything else is opaque to the app. */
export const CONTROL_IDS = {
  permissionMode: 'permissionMode',
  thinking: 'thinking',
  effort: 'effort',
  speed: 'speed',
} as const;

/** An ACP agent's own controls get this prefix, so they never collide with
 *  Grove's ids. */
export const AGENT_CONTROL_PREFIX = 'acp:';

/** App-level shortcuts bound to well-known control ids. */
export const CONTROL_SHORTCUTS: Record<string, string> = {
  [CONTROL_IDS.permissionMode]: 'Alt+M',
  [CONTROL_IDS.thinking]: 'Alt+T',
  [CONTROL_IDS.effort]: 'Alt+E',
};

/** The shortcut for a control: its own id's, or the one of the well-known
 *  control it stands in for. */
export function controlShortcut(d: Pick<ControlDescriptor, 'id' | 'role'>): string | undefined {
  return CONTROL_SHORTCUTS[d.id] ?? (d.role ? CONTROL_SHORTCUTS[d.role] : undefined);
}

// ─── Provider usage ("runway") ───

/** One plan rate-limit window as reported by a provider. */
export interface UsageWindow {
  /** Provider-defined id, e.g. 'five_hour', 'seven_day', 'model:Fable'. */
  id: string;
  /** Short display label, e.g. "5-hour", "Weekly · Opus". */
  label: string;
  /** Fraction of the window consumed, 0–1. */
  utilization: number;
  /** Epoch seconds when the window resets. */
  resetsAt?: number;
}

/** Account-level usage for a provider. Not per session: every session on the
 *  same sign-in shares these windows. */
export interface ProviderUsage {
  /** False when the sign-in has no plan limits to report (API key, Bedrock,
   *  Vertex, ...). `windows` is empty in that case. */
  available: boolean;
  /** Subscription name when known, e.g. 'pro', 'max'. */
  plan?: string | null;
  windows: UsageWindow[];
  /** Epoch ms of the fetch that produced this snapshot. */
  fetchedAt: number;
  /** Epoch ms of the latest rate-limit event folded in since that fetch. */
  updatedAt?: number;
}

/** Snapshot of a session's controls: the descriptors valid for its current
 *  model plus the recorded value for each. `values` never carries
 *  permissionMode — that flows through mode_sync so stale-SDK handling stays
 *  in one place. */
export interface SessionControls {
  descriptors: ControlDescriptor[];
  values: Record<string, string>;
}

// ─── Skills ───

/** A skill discovered on disk or reported by a running session. */
export interface SkillInfo {
  /** Skill name (SKILL.md frontmatter `name`, falling back to the directory name). */
  name: string;
  /** Frontmatter `description` — empty when the manifest has none or the skill
   *  is only known from a session's init report. */
  description: string;
  /** Where the skill was found: one of the agent's folders in the worktree
   *  (`.claude/skills`, `.agents/skills`), one in the home directory, or only
   *  reported by the running session (e.g. a plugin-provided skill with no
   *  scannable location). */
  source: 'project' | 'user' | 'session';
  /** Absolute path to SKILL.md for on-disk skills. */
  path?: string;
  /** A project skill in this thread's worktree that the project folder
   *  doesn't have yet (skills.ts markWorktreeOnly): a new thread won't find
   *  it until it is committed and merged. */
  worktreeOnly?: boolean;
  /** Its SKILL.md is there but couldn't be read (a passing lock, say), so
   *  `name` is its folder's. */
  unreadable?: boolean;
}

/** A skill's SKILL.md as the Skills drawer edits it (skills.ts readSkillFile). */
export interface SkillFile {
  /** The file Save writes: a shared skill's own SKILL.md, not Claude Code's
   *  link to it. */
  path: string;
  /** Its text, with LF line endings and no byte order mark. Save puts back
   *  whichever the file had. */
  content: string;
  /** Claude Code's link to the skill, which Save brings up to date. */
  linkPath?: string;
}

/** Who can use a skill, as the Skills drawer sets it (skill-sharing.ts
 *  setSkillReach): Claude Agent alone (its own folders) or every agent (the
 *  shared `.agents/skills`), in this project or all the user's projects. */
export interface SkillReach {
  agents: 'claude' | 'all';
  projects: 'project' | 'all';
}

/** What Share in the Skills drawer would change (skill-sharing.ts): the
 *  skills only Claude Code can see. */
export interface SkillSharing {
  toShare: SkillInfo[];
}

/** What Share or Link did, by skill name. */
export interface SkillChanges {
  done: string[];
  skipped: { name: string; reason: string }[];
}

/** Provider-neutral definition for authoring a new skill, written to the
 *  shared `.agents/skills` folder (skills.ts writeSkill). */
export interface SkillDefinition {
  /** Kebab-case identifier, e.g. "release-notes". */
  name: string;
  /** When the agent should invoke the skill. */
  description: string;
  /** Markdown instruction body. */
  instructions: string;
  /** 'project' writes into the session's worktree (ships with the branch);
   *  'user' writes under the home directory (all repos). */
  scope: 'project' | 'user';
}

/** A proposed skill mined from recurring session patterns. */
export interface SkillSuggestion {
  /** Stable id derived from the underlying pattern — dismissals key on it. */
  id: string;
  /** Mined from similar requests, or from one command. Absent on ones saved
   *  before Grove kept it. */
  kind?: 'prompt' | 'command';
  /** Proposed kebab-case skill name. */
  name: string;
  /** Proposed trigger description. */
  description: string;
  /** Draft instruction body to prefill the Add Skill dialog with. */
  draftInstructions: string;
  /** One-line human-readable why (e.g. "Similar requests in 4 sessions"). */
  rationale: string;
  /** Example prompt/command excerpts the pattern was mined from. */
  evidence: string[];
  /** Distinct sessions the pattern appeared in. */
  sessionCount: number;
}

// ─── MCP Servers ───

/** Provider-agnostic snapshot of an agent's MCP server connection. */
export interface McpServerInfo {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  /** Error message when status is 'failed'. */
  error?: string;
  /** Config scope (e.g. project, user, local) when the provider reports one. */
  scope?: string;
  /** Where the server comes from, as a short label for display (e.g. user,
   *  project, a plugin). Worked out by the adapter. */
  origin?: string;
  /** Number of tools the server exposes, when connected. */
  toolCount?: number;
  /** The server's tools, when connected. */
  tools?: McpToolInfo[];
}

/** A server that is down: it needs a sign-in, or it failed to connect. The
 *  MCP badge counts these, and a reconnect across threads retries them. */
export function isMcpServerDown(status: string): boolean {
  return status === 'needs-auth' || status === 'failed';
}

export interface McpToolInfo {
  name: string;
  description?: string;
  /** Server-declared hints (MCP tool annotations). */
  readOnly?: boolean;
  destructive?: boolean;
}

/** An MCP server asking the user for input during a tool call (MCP
 *  elicitation). Form mode asks for fields; URL mode asks the user to open a
 *  page, e.g. to sign in. */
export interface McpElicitationRequest {
  serverName: string;
  message: string;
  mode: 'form' | 'url';
  /** Page to open (URL mode). */
  url?: string;
  /** JSON Schema of the requested fields (form mode). The MCP spec limits it
   *  to a flat object of string, number, integer, boolean and enum fields. */
  requestedSchema?: Record<string, unknown>;
  /** Heading the server supplied, if any. */
  title?: string;
}

export interface McpElicitationResponse {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, string | number | boolean | string[]>;
}

/** How much of the context window one MCP server's tool definitions use. */
export interface McpServerContextCost {
  serverName: string;
  /** Tokens of tool definitions loaded into the context window. */
  tokens: number;
  /** Tokens of tool definitions held back until the agent searches for them. */
  deferredTokens: number;
}

/** How long a browser sign-in the agent finishes by itself is waited on.
 *  A reconnect across threads leaves the server alone meanwhile, as a
 *  reconnect could cancel the sign-in. */
export const MCP_SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000;

/** Result of kicking off an OAuth sign-in for an MCP server. */
export interface McpAuthStartResult {
  /** URL the user must open to authorize. Absent when no user action is needed. */
  authUrl?: string;
  /** True when the provider will redirect back to the agent, which then
   *  finishes the flow and reconnects on its own. False means the user must
   *  reconnect manually after authorizing (e.g. claude.ai connectors). */
  callbackExpected: boolean;
}

/** An MCP server from the agent CLI's configuration (settings page view).
 *  Unlike McpServerInfo this is config-level, not tied to a running session. */
export interface McpConfiguredServer {
  name: string;
  /** Command line (stdio) or URL (http/sse) the server is configured with. */
  target: string;
  /** Transport when the CLI reports one (e.g. HTTP, SSE). */
  transport?: string;
  /** `needs-approval` and `rejected` are project (.mcp.json) servers the user
   *  hasn't approved, or has turned down. Neither is connected. */
  status: McpServerInfo['status'] | 'needs-approval' | 'rejected' | 'not-checked';
  /** Why it wasn't checked, and what to do about it. */
  statusHint?: string;
  /** Set when something else owns the server (e.g. a plugin), so it can't be
   *  removed from Grove. */
  managedBy?: McpServerManager;
}

/** What the settings list for a project. */
export interface McpConfigList {
  servers: McpConfiguredServer[];
  /** Only the user's own servers: listing the project's starts them, and the
   *  user hasn't said to use its settings. */
  projectLeftOut?: boolean;
}

/** The owner of an MCP server Grove can't remove, as the adapter describes it. */
export interface McpServerManager {
  /** Short tag shown in place of Remove, e.g. "figma plugin". */
  label: string;
  /** How to turn the server off instead. */
  hint: string;
}

/**
 * How an agent handles MCP servers, and the wording and rules the UI uses
 * for them. Each adapter describes its own, so nothing in the UI assumes
 * one agent's behaviour.
 */
export interface McpSupport {
  /** Controls on a running conversation. Each needs the matching optional
   *  AgentQueryHandle method. */
  controls: {
    /** Live server status (listMcpServers). */
    list: boolean;
    reconnect: boolean;
    /** Connect / Disconnect (setMcpServerEnabled). */
    toggle: boolean;
    /** Browser sign-in for a server that needs it (authenticateMcpServer). */
    signIn: boolean;
    /** Context-window cost per server (getMcpContextCost). */
    contextCost: boolean;
  };
  /** Tooltip for Disconnect: how long it lasts and what it affects. */
  disconnectHint: string;
  /** Editing configured servers (Settings > MCP servers). Absent: not supported. */
  config?: {
    /** Scopes a server can be added to. */
    scopes: { value: McpConfigScope; label: string; description: string }[];
    /** Server names the agent accepts, as a RegExp source, and the rule in words. */
    namePattern: string;
    nameRule: string;
    /** Set when project servers must be approved before they connect: the
     *  explanation shown next to Approve. */
    approvalHint?: string;
  };
}

export type McpConfigScope = 'local' | 'user' | 'project';

/** Options for registering a new MCP server in the agent CLI's config. */
export interface McpAddServerOpts {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  /** Command (stdio) or URL (http/sse). */
  commandOrUrl: string;
  /** Extra command arguments (stdio only). */
  args?: string[];
  /** Environment variables (stdio only). */
  env?: Record<string, string>;
  /** Request headers, e.g. "Authorization: Bearer ..." (http/sse only). */
  headers?: string[];
  scope: McpConfigScope;
  /** Repo directory the scope is resolved against (local/project scopes). */
  cwd?: string;
}

// ─── OS Notifications ───

/** Renderer → main request to show a desktop notification. Main gates on
 *  window focus and the per-kind settings, so callers can fire unconditionally. */
export interface OsNotificationRequest {
  kind: 'turn_complete' | 'permission_request' | 'pr_alert' | 'plan_usage' | 'schedule_failed';
  /** Session to focus when the notification is clicked. None for a scheduled
   *  run that started no thread: a click only brings the window back. */
  sessionId?: string;
  title: string;
  body: string;
}

/** How Settings' test notification went: handed to the OS, refused by it
 *  (Windows reports this), or not possible on this system. */
export type TestNotificationResult = 'sent' | 'failed' | 'unsupported';

// ─── Spell check ───

/** Main → renderer: the user right-clicked a misspelled word. The renderer
 *  draws the suggestion menu in the app's own style. */
export interface SpellcheckMenuRequest {
  /** Where the click landed, in window coordinates (fallback position). */
  x: number;
  y: number;
  misspelledWord: string;
  suggestions: string[];
}

// ─── Image Attachment ───

export const IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

/** Whether `mediaType` is an image type agents take inline (ImageMediaType). */
export function isImageMediaType(mediaType: unknown): mediaType is ImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly unknown[]).includes(mediaType);
}

export interface ImageAttachment {
  /** base64-encoded image data (no data: prefix) */
  data: string;
  mediaType: ImageMediaType;
  name: string;
}

/** An image saved in a conversation's attachments folder (main/attachments.ts).
 *  Events carry this instead of the image data so the event log stays small. */
export interface StoredImage {
  /** File name in the attachments folder. */
  file: string;
  /** The name it was attached under. Absent for images a tool returned. */
  name?: string;
}

/** Where an image the thread shows is, so main can save a copy to Downloads
 *  or show it in its folder: a saved copy (and the worktree file it was
 *  copied from, for one the agent made), a file in the worktree, or one just
 *  sent, whose saved copy main finds by its content. */
export type ImageSource =
  | { kind: 'stored'; file: string; path?: string }
  | { kind: 'worktree'; path: string }
  | { kind: 'inline'; data: string; mediaType: string };

// ─── Files the agent made ───

/** What kind of file the agent made in a turn, which decides how the thread
 *  shows it: images as thumbnails, the rest as chips that open them. */
export type MadeFileKind = 'image' | 'pdf' | 'html' | 'video' | 'audio' | 'data' | 'document';

/** A file the agent created or changed in its worktree during a turn, by any
 *  route: a script it ran, an MCP tool, Write (main/turn-files.ts). */
export interface MadeFile {
  /** Path relative to the worktree, with forward slashes. */
  path: string;
  kind: MadeFileKind;
  size: number;
  /** A copy of an image, saved like a tool's images, so the thread shows it
   *  as it was that turn. Images without one load from the worktree. */
  image?: StoredImage;
}

/** Where a file an edit named sits among the thread's projects, for the
 *  Changes tab (main/worktree-files.ts locateChangedFile): its path relative
 *  to the project, with forward slashes, and the linked project it's in
 *  (none: the thread's own). */
export interface ChangedFileLocation {
  linkedRepo?: string;
  path: string;
}

/** What opening a worktree file did: opened it in its default app, showed it
 *  in its folder, or (a web page) handed back the URL to open in the Preview
 *  tab. `missing` when it's gone or outside the worktree. */
export type OpenWorktreeFileResult =
  | { kind: 'opened' }
  | { kind: 'shown' }
  | { kind: 'preview'; url: string }
  /** A Markdown file's text, for the Focus panel. */
  | { kind: 'markdown'; content: string }
  /** Any other text file's text (source code, logs), read-only in the Focus panel. */
  | { kind: 'text'; content: string }
  | { kind: 'missing' };

// ─── File Attachment ───

/** A file attached to a message that goes neither as text nor as an image:
 *  a PDF, an audio clip, or any other file. Agents get it inline where they
 *  can take that type, otherwise the path of the saved copy. */
export interface FileAttachment {
  /** base64-encoded file content (no data: prefix) */
  data: string;
  /** MIME type, or '' when unknown. */
  mediaType: string;
  name: string;
}

/** A file attachment saved in a conversation's attachments folder
 *  (main/attachments.ts). Events carry this instead of the file's data. */
export interface StoredFile {
  /** File name in the attachments folder. */
  file: string;
  /** The name it was attached under. */
  name: string;
  /** MIME type, or '' when unknown. */
  mediaType: string;
  /** Size in bytes. */
  size: number;
}

// ─── Plugins ───

export interface InstalledPlugin {
  id: string;
  version: string;
  scope: McpConfigScope;
  /** Not there when Claude Code couldn't say: a project's plugin whose folder
   *  has gone, or wasn't read in time. */
  enabled?: boolean;
  installPath: string;
  installedAt: string;
  lastUpdated: string;
  projectPath?: string;
}

/** Which installed copy of a plugin: it can be in several projects, and for
 *  the user too. */
export type PluginPlace = Pick<InstalledPlugin, 'scope' | 'projectPath'>;

export interface AvailablePlugin {
  pluginId: string;
  name: string;
  description: string;
  marketplaceName: string;
  version: string;
  source: string;
  installCount: number;
}

export interface PluginListResult {
  installed: InstalledPlugin[];
  available: AvailablePlugin[];
}

/** Sidebar session ordering: key + direction (persisted via app-state). */
export interface SessionSortState {
  key: 'name' | 'age';
  dir: 'asc' | 'desc';
}

/** The board's lanes (renderer lib/board.ts): none, one row per project, or
 *  one per group, in the order the board offers them. Main's saved layout
 *  checks against this list too, so a new value only needs adding here. */
export const BOARD_LANES = ['none', 'project', 'group'] as const;
export type BoardLanes = (typeof BOARD_LANES)[number];

/** The order of a column's thread cards on the board: the ones that need a
 *  look first (unread, then a pull request that needs you), or most recently
 *  active first. In the order the board offers them; like BOARD_LANES, main
 *  checks the saved layout against it. */
export const BOARD_SORTS = ['unread-first', 'last-active'] as const;
export type BoardSort = (typeof BOARD_SORTS)[number];

/** How the board was laid out before Board views. Main still reads it once,
 *  to open the Board on the matching starter view. */
export interface BoardLayout {
  lanes: BoardLanes;
  sort: BoardSort;
}

/** Conversations that belong to one piece of work, usually in different
 *  projects (an API change and the web change that uses it). Short-lived:
 *  the group goes when its last conversation leaves it. Each conversation
 *  still runs in its own project; the group only lists them together.
 *  Persisted via app-state. */
export interface ConversationGroup {
  id: string;
  name: string;
  /** Conversation ids, in the order they joined. Never empty, and a
   *  conversation is in at most one group. */
  sessionIds: string[];
}

/** Panels that fold: sidebars down to a thin rail, and the sidebar's Groups
 *  and Projects sections down to their heading. The Changes and Checkpoints
 *  file lists are separate so each tab keeps its own. */
export const COLLAPSIBLE_PANELS = ['sidebar', 'changesFiles', 'checkpointList', 'checkpointFiles', 'groupsSection', 'projectsSection'] as const;
export type CollapsiblePanel = (typeof COLLAPSIBLE_PANELS)[number];
/** Which panels are collapsed (persisted via app-state). Absent = open. */
export type CollapsedPanels = Partial<Record<CollapsiblePanel, boolean>>;

// ─── IPC API (exposed via contextBridge) ───

// ─── Preview tab ───

/** The two pages behind a conversation's Preview tab: yours (an interactive
 *  browser view) and Claude's (an offscreen page the agent's browser tools
 *  drive). They share cookies and storage. */
export type PreviewPageKind = 'user' | 'agent';

/** Where your page sits in the window, in CSS pixels from the top-left. */
export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PreviewPageState {
  /** '' until something is loaded. */
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Last main-frame load failure; cleared by the next successful load. */
  error: { code: number; description: string; url: string } | null;
  /** The page's process died. Reload to recover. */
  crashed: boolean;
  /** Your page only: a site asks for a name and password (HTTP Basic). */
  login?: PreviewLogin | null;
  /** The agent's page only: its last action and when it happened. */
  lastAction?: { text: string; at: number } | null;
  /** The agent's page only: viewport size in CSS pixels. */
  size?: { width: number; height: number };
  /** The agent's page only: the device settings preview_emulate changed.
   *  Absent or null while the page runs as normal. */
  emulation?: PreviewEmulation | null;
}

/** A site asking your page for a name and password. */
export interface PreviewLogin {
  id: number;
  /** Host, with its port. */
  site: string;
  /** What the site calls what it guards. Its own words, maybe ''. */
  realm: string;
  /** https, or this computer: nobody can read the password on its way. */
  encrypted: boolean;
  /** The last name and password didn't work. */
  failed: boolean;
}

export type PreviewCommand = 'back' | 'forward' | 'reload' | 'hardReload' | 'stop' | 'devtools';

/** What find has in your page: the match shown, from 1, and how many. */
export interface PreviewFound {
  at: number;
  of: number;
}

/** What your page hands to Grove: a key pressed in it that Grove should
 *  handle, the keyboard as the page is hidden under it (`left`), or that you
 *  clicked in it (`clicked`). */
export type PreviewKeyForward =
  | { action: 'left' }
  | { action: 'clicked' }
  | { action: 'focusAddress' }
  | { action: 'find' }
  | { action: 'key'; key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean };

/** What starting a thread's terminal did; `error` says why it didn't.
 *  `missingShell`: the shell picked in Settings isn't on this PC, so it runs
 *  Command Prompt. */
export type PtySpawnResult = { ok: true; missingShell?: TerminalShell } | { ok: false; error: string };

export interface GroveBenchAPI {
  // Repo operations
  /** Pick a folder to add as a project. Null when cancelled. */
  addRepo(): Promise<PickedProject | null>;
  /** Clone a repository into a new folder, and add it as a project. Null
   *  when it was stopped. One at a time. */
  cloneProject(opts: CloneProjectOpts): Promise<ClonedProject | null>;
  /** Stop the clone and delete what it had downloaded. */
  stopClone(): Promise<void>;
  onCloneProgress(callback: (progress: CloneProgress) => void): () => void;
  /** Make an empty project, with git set up and a first commit, and add it. */
  createProject(opts: NewProjectOpts): Promise<PickedProject>;
  /** The folder new projects go in unless the user picks another. */
  newProjectParent(): Promise<string>;
  /** Pick that folder, starting at `from`. Null when cancelled. */
  pickProjectParent(from: string): Promise<string | null>;
  /** Whether a project path is a git repository, a plain folder, or gone. */
  repoKind(path: string): Promise<ProjectKind>;
  /** What a project just added can bring over from where it was, or null. */
  leftBehind(repoPath: string): Promise<LeftBehind | null>;
  /** Move the memory and follow-ups of the project at `from` to `repoPath`. */
  bringOver(from: string, repoPath: string): Promise<void>;
  /** Keep a project in the remembered list (one found some other way than
   *  the folder picker, such as the old localStorage list). */
  rememberRepo(path: string): Promise<void>;
  /** Whether git has a user.name and user.email for commits in this folder. */
  hasGitIdentity(path: string): Promise<boolean>;
  removeRepo(repoPath: string): Promise<void>;
  validateRepo(path: string): Promise<boolean>;

  // Session operations
  /** `noGit` when the conversation runs in a folder without git. */
  createSession(opts: CreateSessionOpts): Promise<{ id: string; branch: string; agentType: string; noGit?: boolean }>;
  resumeSession(id: string, repoPath: string): Promise<{ id: string; branch: string }>;
  /** Stop the current turn; the agent process stays up for the next message. */
  stopSession(id: string): Promise<void>;
  /** Close a conversation: shut down its agent, background tasks and
   *  terminal (and the ports they hold), keeping it resumable. */
  closeSession(id: string): Promise<void>;
  /** Put an idle conversation to sleep: shut down its agent process but keep
   *  it open. Resolves false when it is busy or not live, and stays awake. */
  sleepSession(id: string): Promise<boolean>;
  /** Wake a sleeping conversation (restart its agent on the same transcript). */
  wakeSession(id: string): Promise<void>;
  /** Stop one running background task (Agent tool sub-task) without
   *  interrupting the session's current turn. */
  stopBackgroundTask(sessionId: string, taskId: string): Promise<void>;
  /** Delete a thread and its worktree. Resolves with the branches it was
   *  asked to delete and kept. `deleteConversation`: its saved conversation
   *  goes too, once its usage is in the ledger. `mergedHeads`: the heads of
   *  its merged pull requests, as the checks before found them: a branch with
   *  nothing since goes, though git can't tell a squash merge. */
  destroySession(id: string, deleteBranch?: boolean, deleteConversation?: boolean, mergedHeads?: string[]): Promise<KeptBranch[]>;
  /** Have the thread also work in `repoPath` from now on, through a new
   *  worktree on its branch name (docs/linked-projects-plan.md). Refused
   *  mid-turn: its agent restarts to take the folder. `warning`: something
   *  that didn't work but didn't stop it, such as the dependency install. */
  linkProject(sessionId: string, repoPath: string): Promise<{ link: LinkedCheckout; warning?: string }>;
  /** Stop the thread working in a linked project: its worktree is removed,
   *  and its branch too when asked and the thread made it. Refused mid-turn. */
  unlinkProject(sessionId: string, repoPath: string, deleteBranch: boolean): Promise<void>;
  /** The agent asked to work in another project too, and the thread now
   *  does: `repos` are all its linked projects. */
  onLinksChanged(callback: (sessionId: string, repos: string[]) => void): () => void;
  renameSession(sessionId: string, displayName: string): Promise<void>;
  /** Save the thread to a file the user picks (Markdown or JSON); the path, or null if cancelled. */
  exportThread(sessionId: string): Promise<string | null>;
  /** Another thread, written up for an agent it is attached for. Throws, with
   *  a message to show, when it's gone or has no messages. */
  getThreadReference(sessionId: string): Promise<ThreadReference>;
  /** Refresh a conversation's automatic name (provider title, else a name
   *  from the first prompt). Resolves to the new name, or null when it is
   *  unchanged or was set by the user. */
  autoNameSession(sessionId: string): Promise<string | null>;
  /** Rename a conversation's placeholder branch (see tempBranchName) to one
   *  generated from its task. Returns the new name, or null when nothing
   *  changed (already named, pushed, no prompt yet, or generation failed). */
  autoNameBranch(sessionId: string): Promise<string | null>;
  /** A conversation's goal, or null for an unknown conversation. */
  getConversationGoal(sessionId: string): Promise<ConversationGoal | null>;
  /** Several conversations' goals in one call (the sidebar's tooltips).
   *  Unknown ids are left out. */
  getConversationGoals(sessionIds: string[]): Promise<Record<string, ConversationGoal>>;
  /** Save a goal the user typed. Empty text clears it; either way it is
   *  never replaced automatically. */
  setConversationGoal(sessionId: string, text: string): Promise<ConversationGoal | null>;
  /** Generate a goal for a conversation that has never had one, after a
   *  turn ends. Resolves to the new goal, or null when nothing changed (goals
   *  turned off, one exists already, no reply yet, or generation failed). */
  autoConversationGoal(sessionId: string): Promise<ConversationGoal | null>;
  /** Generate a new goal now, replacing the current one, typed or not.
   *  Rejects when generation fails. `substituteAgent`: the agent to use when
   *  the conversation's own agent is gone (backgroundAgentStore asks). */
  refreshConversationGoal(sessionId: string, substituteAgent?: string): Promise<ConversationGoal | null>;
  /** Close (or reopen) the goal bar for one conversation. */
  setConversationGoalHidden(sessionId: string, hidden: boolean): Promise<ConversationGoal | null>;
  listSessions(): Promise<SessionInfo[]>;
  /** Whether main has a thread, or is setting it up. Rejects when it can't
   *  tell. */
  hasThread(sessionId: string): Promise<boolean>;

  // Worktree operations
  listWorktrees(repoPath: string): Promise<WorktreeInfo[]>;
  listRepos(): Promise<string[]>;
  /** The id of every thread Grove has, one in a project whose folder isn't
   *  there included. */
  listThreadIds(): Promise<string[]>;

  // Branch operations
  /** Local and remote branch names (remote prefix stripped). Fetches first
   *  unless `fetch` is false. */
  listBranches(repoPath: string, opts?: { fetch?: boolean }): Promise<string[]>;
  /** Branches checked out somewhere in the project, the project folder
   *  included, each with the folder it is checked out in. Git won't check
   *  one out a second time, so a new thread can't open them. */
  listCheckedOutBranches(repoPath: string): Promise<Record<string, string>>;
  /** The repo's default branch (origin/HEAD, falling back to main/master). */
  getDefaultBranch(repoPath: string): Promise<string>;
  /** The same, or null when it would only be a guess. */
  getKnownDefaultBranch(repoPath: string): Promise<string | null>;
  /** Which files `patterns` would copy into the project's new worktrees.
   *  Null: the list used when the user has set none, which `patterns` in the
   *  answer gives. */
  projectCopyFiles(repoPath: string, patterns: string[] | null): Promise<ProjectCopyFiles>;
  /** What a thread's worktrees take on disk. Null when it has none of its own:
   *  it runs in the project folder or in another thread's worktree, or its
   *  folder isn't there. */
  threadDiskUsage(sessionId: string): Promise<ThreadDiskUsage | null>;
  /** Delete the refilled folders of a closed thread. Rejects when it, or
   *  another thread in its worktree, is open. */
  freeThreadSpace(sessionId: string): Promise<FreeSpaceResult>;
  renameBranch(sessionId: string, newBranchName: string): Promise<{ branch: string }>;
  /** Check out another branch in the conversation's checkout, or with
   *  `create` a new one at HEAD. `busySessionIds` are conversations mid-turn;
   *  the switch is refused if any of them shares the checkout. */
  switchBranch(sessionId: string, branch: string, opts: { create: boolean; busySessionIds: string[] }): Promise<BranchSwitchResult>;
  /** Record the branch the conversation's checkout is on now, if it moved
   *  outside the app. Null when nothing changed. */
  syncBranch(sessionId: string): Promise<BranchSyncResult | null>;
  /** The conversations working in this conversation's checkout, itself
   *  included (another conversation can be attached to the same one). */
  getCheckoutSharers(sessionId: string): Promise<string[]>;

  // Agent I/O (replaces terminal I/O)
  /** `opts.continued`: Continue on a cut-off turn sends it (cut-off.ts).
   *  `opts.uuid`: the uuid its user_message is to have, so the window knows it
   *  again. One main has already isn't sent a second time. */
  sendMessage(sessionId: string, content: string, images?: ImageAttachment[], files?: FileAttachment[], opts?: { continued?: boolean; replaces?: string[]; uuid?: string }): void;
  /** Dismiss the turn a thread had cut off (cut-off.ts). False when there was
   *  nothing to dismiss, or no thread. */
  dismissCutOff(sessionId: string): Promise<boolean>;
  /** Send a message into the turn that is running now, for the agent to
   *  read after its current tool calls (agents with capabilities.steering).
   *  'not-running' or 'unsupported' when it didn't go: queue it instead.
   *  `uuid` names it in the user_message the agent's read of it brings. */
  steerMessage(sessionId: string, content: string, uuid: string): Promise<'steered' | 'not-running' | 'unsupported'>;
  /** Open a file attached to a message (PDFs and audio in their default app),
   *  or show it in its folder for other types. False when it's gone. */
  openAttachedFile(sessionId: string, file: string): Promise<boolean>;
  /** Show a file attached to a message (Grove's saved copy) in its folder.
   *  False when it's gone. */
  showAttachedFileInFolder(sessionId: string, file: string): Promise<boolean>;
  /** A saved attachment's content (base64), to attach it again. Null when
   *  it's gone. */
  readAttachedFile(sessionId: string, file: string): Promise<string | null>;
  /** Open a file in the conversation's worktree that the agent made or
   *  linked to (main/worktree-files.ts). */
  openWorktreeFile(sessionId: string, filePath: string): Promise<OpenWorktreeFileResult>;
  /** Show a file in the thread's worktree in its folder. False when it's gone. */
  showWorktreeFileInFolder(sessionId: string, filePath: string): Promise<boolean>;
  /** Which of the thread's projects a file an edit named is in, and its path
   *  there ("open in Changes"). Null outside them all, or without git. */
  locateChangedFile(sessionId: string, filePath: string): Promise<ChangedFileLocation | null>;
  /** Save a copy of an image in the thread to the Downloads folder, under
   *  `name` (a number added if it's taken). The name it was saved under, or
   *  null when the image is gone. */
  downloadImage(sessionId: string, source: ImageSource, name?: string): Promise<string | null>;
  /** Show an image in the thread in its folder. False when it's gone. */
  showImageInFolder(sessionId: string, source: ImageSource): Promise<boolean>;
  respondToPermission(sessionId: string, decision: PermissionDecision): Promise<boolean>;
  /** Answer an MCP elicitation. False when it already resolved or timed out. */
  respondToElicitation(sessionId: string, requestId: string, response: McpElicitationResponse): Promise<boolean>;
  /** Continue past a limit or stop the turn. False when it already resolved. */
  respondToLimit(sessionId: string, requestId: string, decision: 'continue' | 'stop'): Promise<boolean>;
  /** Today's estimated spend across threads, in USD, as the daily limit counts it. */
  getDailySpend(): Promise<number>;
  /** What one thread has used over its life: spend and tokens, as its agent reported them. */
  getThreadUsage(sessionId: string): Promise<ThreadUsage>;
  /** How full the thread's context was at its latest reply, as main last
   *  saw or saved it; null when it has none. */
  getContextUsage(sessionId: string): Promise<ThreadContextUsage | null>;
  /** Usage across every thread since `since` (epoch ms; null for all time). */
  getUsageSummary(since: number | null): Promise<UsageSummary>;
  /** Save the turns since `since` (epoch ms; null for all time) to a CSV
   *  file the user picks; the path, or null if cancelled. */
  exportUsage(since: number | null): Promise<string | null>;
  /** `index`: the event's place in the thread's history (as in
   *  EventHistoryPage.startIndex), for one the history keeps. */
  onAgentEvent(sessionId: string, callback: (event: AgentEvent, index?: number) => void): () => void;
  offAgentEvent(sessionId: string): void;
  getEventHistory(sessionId: string): Promise<AgentEvent[]>;
  /** Load the last `limit` events, optionally ending before `beforeIndex`,
   *  with where the thread's turn stands (see ThreadTurnState). */
  getEventHistoryPage(sessionId: string, limit: number, beforeIndex?: number): Promise<EventHistoryPage>;
  /** Get the total number of persisted events for a session. */
  getEventHistoryCount(sessionId: string): Promise<number>;
  /** The thread's to-do list and files, from its whole history
   *  (shared/thread-items.ts). */
  getThreadItems(sessionId: string): Promise<ThreadItems>;
  /** Search the full event history (main-process), newest match first. */
  searchEventHistory(sessionId: string, query: string, limit?: number): Promise<EventSearchHit[]>;
  /** Search every given session's full history (main-process), in the given
   *  order. Hits are capped per session and tagged with their sessionId, newest
   *  match first per session; the search stops once `maxHits` are found. */
  searchAllEventHistory(sessionIds: string[], query: string, limitPerSession?: number, maxHits?: number): Promise<CrossSessionSearchHit[]>;
  /** First-prompt / last-message previews for the given sessions (main-process). */
  getSessionPreviews(sessionIds: string[]): Promise<Record<string, SessionPreview>>;
  /** Resolve a message's stable SDK uuid to its absolute event index (or null). */
  findEventIndexByUuid(sessionId: string, uuid: string): Promise<number | null>;

  // Bookmarks
  listBookmarks(): Promise<Bookmark[]>;
  addBookmark(bookmark: Omit<Bookmark, 'id' | 'createdAt'>): Promise<Bookmark>;
  removeBookmark(id: string): Promise<void>;
  updateBookmark(id: string, patch: Partial<Pick<Bookmark, 'note' | 'eventIndex'>>): Promise<void>;

  // Follow-ups (shared/follow-ups.ts)
  /** Every project's follow-ups, or null while the file can't be read. */
  listFollowUps(): Promise<FollowUp[] | null>;
  /** Copies kept of a follow-ups file that couldn't be read in full, by path,
   *  until the user closes the message about them. */
  getFollowUpsCopies(): Promise<string[]>;
  dismissFollowUpsCopies(): Promise<void>;
  /** Show one in File Explorer: they are all in one folder. */
  openFollowUpsCopy(): Promise<void>;
  /** Add one by hand to a project. `existing` when an open one already has
   *  that title: it is returned and nothing is added. */
  addFollowUp(repoPath: string, title: string, details: string, priority?: FollowUpPriority): Promise<{ followUp: FollowUp; existing: boolean }>;
  /** Mark one done (true), or open it again (false), done or closed. */
  setFollowUpDone(id: string, done: boolean): Promise<void>;
  /** Close one without doing it. setFollowUpDone(id, false) reopens it. */
  closeFollowUp(id: string): Promise<void>;
  setFollowUpPriority(id: string, priority: FollowUpPriority): Promise<void>;
  followUpStarted(id: string, sessionId: string): Promise<void>;
  removeFollowUp(id: string): Promise<void>;
  /** What changed in each save, by an agent or another window
   *  (applyFollowUpsChange applies it to the list). */
  onFollowUpsChanged(callback: (change: FollowUpsChange) => void): () => void;

  /** Threads removed because git no longer lists their worktrees, whose
   *  folders are still in the trash, or because those folders are gone.
   *  None once dismissed. */
  getTrashedThreads(): Promise<TrashedThread[]>;
  /** The user can see the notice: their folders' last week starts, for those
   *  not shown before. Returns them as they are now. */
  trashedThreadsShown(): Promise<TrashedThread[]>;
  dismissTrashedThreads(): Promise<void>;
  openTrashedThreads(): Promise<void>;
  onTrashedThreadsChanged(callback: () => void): () => void;

  /** Whether threads' newest messages can't be saved right now. */
  getSaveTrouble(): Promise<SaveTrouble | null>;
  onSaveTroubleChanged(callback: () => void): () => void;

  /** Branches kept though asked to go, by the sweep finishing a delete later
   *  or as a project left a thread. Each is given once: take them only to
   *  show them. */
  takeKeptBranches(): Promise<KeptBranch[]>;
  /** There are some to take. */
  onBranchesKept(callback: () => void): () => void;

  // Prerequisites
  /** Full check of git + agent CLI (spawns processes; excludes gh). */
  checkPrerequisites(): Promise<PrerequisiteStatus>;
  /** Last check result, from this or a previous launch, or null. Instant. */
  getCachedPrerequisites(): Promise<PrerequisiteStatus | null>;
  /** GitHub CLI availability/auth — may hit the network, never gates the app. */
  checkGhPrerequisite(): Promise<NonNullable<PrerequisiteStatus['gh']>>;
  /** Encrypt and save an API key for one agent. Rejects with a user-facing
   *  message when the key is malformed or can't be stored. Resolves with the
   *  updated status. */
  setApiKey(adapterId: string, key: string): Promise<PrerequisiteStatus>;
  /** Remove an agent's saved API key. `accountRemoved`: its account was, and
   *  its threads keep the key until Grove Bench closes. Resolves with the
   *  updated status. */
  clearApiKey(adapterId: string, accountRemoved?: boolean): Promise<PrerequisiteStatus>;
  /** Encrypt a value to keep in the settings (AcpAgentSetting.env). Rejects
   *  with a user-facing message when it can't be. */
  sealSecret(value: string): Promise<string>;
  /** The model API for background jobs (main's plain-model.ts): its key, the
   *  models it offers, and one short request to try it, which gives how long
   *  it took in ms. */
  plainModelKeyState(server: PlainModelServer): Promise<PlainModelKeyState>;
  savePlainModelKey(server: PlainModelServer, key: string): Promise<PlainModelKeyState>;
  clearPlainModelKey(server: PlainModelServer): Promise<PlainModelKeyState>;
  listPlainModels(server: PlainModelServer): Promise<string[]>;
  testPlainModel(server: PlainModelServer, model: string): Promise<number>;
  /** Start an agent briefly to find out whether it is signed in
   *  (signInCheckable agents). Resolves with the updated status. */
  checkAgentSignIn(adapterId: string): Promise<PrerequisiteStatus>;
  /** Tell main that startup session restore has finished. */
  notifyRestoreComplete(): void;

  // Session status updates (from main → renderer)
  onSessionStatus(callback: (sessionId: string, status: SessionStatus) => void): () => void;

  // Mode control
  setMode(sessionId: string, mode: PermissionMode): Promise<void>;

  // Model control
  setModel(sessionId: string, model?: string): Promise<void>;

  // Session controls (adapter-declared: thinking, speed, ...)
  /** Descriptors for the session's current model plus recorded values. Falls
   *  back to the default adapter's descriptors for an unknown session. */
  getControls(sessionId: string): Promise<SessionControls>;
  /** Set a non-permission control; rejects unknown ids/values. */
  setControl(sessionId: string, controlId: string, value: string): Promise<void>;
  /** Switch a conversation to another agent. It starts a session of its own;
   *  with `transcript` its first message carries a short transcript of the
   *  conversation so far. */
  switchAgent(sessionId: string, adapterId: string, transcript: boolean): Promise<void>;
  /** Whether switching the thread to this agent carries on in the session it
   *  had here before, rather than starting it afresh. */
  canReturnToAgent(sessionId: string, adapterId: string): Promise<boolean>;
  /** Plan usage windows for the session's provider, or null when the session
   *  has no live query or the adapter cannot report usage. */
  getUsage(sessionId: string): Promise<ProviderUsage | null>;
  /** The plan usage an agent last reported, saved across conversations and
   *  launches, or null when it never has. */
  getCachedUsage(adapterId: string): Promise<ProviderUsage | null>;

  // MCP server control
  listMcpServers(sessionId: string): Promise<McpServerInfo[]>;
  /** Context-window cost of each MCP server's tools. Empty when the
   *  conversation has no live query or the agent can't report it. */
  getMcpContextCost(sessionId: string): Promise<McpServerContextCost[]>;
  /** Ask again whether the thread's agent may use the project's own settings.
   *  Resolves to false when there is nothing to ask about. */
  askProjectSettingsAgain(sessionId: string): Promise<boolean>;
  /** Skills visible to a session (its agent's project and user folders).
   *  Resolves the session's worktree when it is running; `fallbackPath`
   *  (typically the repo path) covers stopped sessions. */
  listSkills(sessionId: string, fallbackPath: string): Promise<SkillInfo[]>;
  /** The skills an agent can see in a project, without a thread: for running
   *  or scheduling one. Empty for an agent Grove can't list skills for. */
  listAgentSkills(agentId: string, repoPath: string): Promise<SkillInfo[]>;
  /** Why a new thread started for a skill wouldn't have it. Null when it
   *  would, or when that can't be told. May fetch the base branch. */
  skillMissing(run: SkillRunTarget): Promise<SkillMissing | null>;
  /** Author a new skill in the shared folder, linked for Claude Code when
   *  the session's agent is Claude Code. Project scope writes into the
   *  session's worktree; user scope applies to all repos. */
  addSkill(sessionId: string, fallbackPath: string, def: SkillDefinition): Promise<SkillInfo>;
  /** A listed skill's SKILL.md to edit (`skillPath` as listSkills gave it):
   *  for a Claude Code link, the shared file it points to. */
  readSkill(sessionId: string, fallbackPath: string, skillPath: string): Promise<SkillFile>;
  /** Save a listed skill's SKILL.md. Rejects if the file no longer reads
   *  `expected` (readSkill's content), or if the text renames the skill. */
  saveSkill(sessionId: string, fallbackPath: string, skillPath: string, expected: string, content: string): Promise<SkillInfo>;
  /** Set who can use a listed skill: Claude Agent alone or every agent, in
   *  this project or all the user's projects (skill-sharing.ts setSkillReach). */
  setSkillReach(sessionId: string, fallbackPath: string, skillPath: string, reach: SkillReach): Promise<void>;
  /** Show a listed skill's SKILL.md in its folder in Explorer: for a Claude
   *  Code link, the shared skill's. */
  showSkillFolder(sessionId: string, fallbackPath: string, skillPath: string): Promise<void>;
  /** Open a listed skill's SKILL.md in VS Code, Cursor or the system default. */
  openSkillInEditor(sessionId: string, fallbackPath: string, skillPath: string): Promise<void>;
  /** Claude Code's own skills other agents can't see, and its links that
   *  are missing, out of date or to deleted skills, for the session's
   *  project. Links only in a Claude Code thread. */
  getSkillSharing(sessionId: string, fallbackPath: string): Promise<SkillSharing>;
  /** Bring Claude Code's links in line with the shared folder. */
  linkSkills(sessionId: string, fallbackPath: string): Promise<SkillChanges>;
  /** Cached skill suggestions for a repo (last analysis result). */
  getSkillSuggestions(repoPath: string): Promise<SkillSuggestion[]>;
  /** Mine the repo's session history for patterns and refresh suggestions. */
  analyzeSkillSuggestions(repoPath: string): Promise<SkillSuggestion[]>;
  /** Permanently dismiss one suggestion for a repo. */
  dismissSkillSuggestion(repoPath: string, suggestionId: string): Promise<void>;
  reconnectMcpServer(sessionId: string, serverName: string): Promise<void>;
  setMcpServerEnabled(sessionId: string, serverName: string, enabled: boolean): Promise<void>;
  /** Start OAuth sign-in for a `needs-auth` server and open the auth URL in the browser. */
  authenticateMcpServer(sessionId: string, serverName: string): Promise<McpAuthStartResult>;
  /** Reconnect the MCP servers that are down (needs-auth or failed) in every
   *  live thread on this thread's agent, which share its sign-ins. With
   *  `serverName`, only that server and only in the other threads. Resolves
   *  once this thread is done; the others carry on in the background and
   *  report through onMcpStatus. A thread mid-turn waits for the turn to end. */
  reconnectDownMcpServers(sessionId: string, serverName?: string): Promise<void>;
  /** A thread's live MCP status, sent after a background reconnect. */
  onMcpStatus(callback: (sessionId: string, servers: McpServerInfo[]) => void): () => void;
  /** What a thread's agent has (AgentSystemInfo), or null when it has never
   *  said. */
  getSystemInfo(sessionId: string): Promise<AgentSystemInfo | null>;
  /** A thread's AgentSystemInfo, each time main learns more of it. */
  onSystemInfo(callback: (sessionId: string, info: AgentSystemInfo) => void): () => void;

  // File operations (for @ file picker)
  listFiles(sessionId: string): Promise<string[]>;
  readFile(sessionId: string, filePath: string): Promise<string | null>;
  openInEditor(sessionId: string, filePath: string, line?: number, opts?: { linkedRepo?: string }): Promise<void>;

  // File revert (for changes review). `renamedFrom`: a rename's old path,
  // which comes back (not a copy's: its source was never removed).
  // `shownDeleted`: the list showed the file as deleted. `shown`: the content
  // hash of each row it takes changes from, which must still be the same.
  revertFile(sessionId: string, filePath: string, staged?: boolean, renamedFrom?: string, shownDeleted?: boolean, shown?: (string | undefined)[]): Promise<void>;
  getFileDiff(sessionId: string, filePath: string, staged?: boolean, opts?: FileDiffOptions): Promise<FileDiffResult>;
  getFileLines(sessionId: string, filePath: string, staged?: boolean, opts?: Pick<FileDiffOptions, 'base' | 'commit' | 'linkedRepo'>): Promise<FileLinesResult>;
  stageFile(sessionId: string, filePath: string): Promise<void>;
  unstageFile(sessionId: string, filePath: string): Promise<void>;
  /** Commit what the list showed as staged (`shown`, its `stagedAs`), or
   *  nothing when something else is staged by now: the error says what.
   *  Answers with what to tell the user when the commit was made but what is
   *  staged couldn't be brought up to date. */
  commit(sessionId: string, message: string, shown: string): Promise<string | undefined>;
  /** Continue a rebase, cherry-pick or revert whose conflicts are resolved (GitStatusResult.operation). */
  continueGitOperation(sessionId: string, kind: GitOperation['kind']): Promise<void>;
  /** Abort a merge, rebase, cherry-pick or revert, back to how the branch was before it. */
  abortGitOperation(sessionId: string, kind: GitOperation['kind']): Promise<void>;
  /** Ask the agent to write a commit message for the staged changes.
   *  `substituteAgent`: the agent to use when the conversation's own agent
   *  is gone (backgroundAgentStore asks). */
  generateCommitMessage(sessionId: string, substituteAgent?: string): Promise<string>;
  push(sessionId: string): Promise<void>;
  /** Stop the push under way from a checkout (push, pushBaseBranch or
   *  createPr), which then fails with PUSH_STOPPED. False when there is none
   *  left to stop. */
  stopPush(id: string): Promise<boolean>;
  /** Who the project's GitHub repository can belong to, and the branch that
   *  is pushed to it. */
  getPublishChoices(id: string): Promise<PublishChoices>;
  /** Make a GitHub repository for the project and add it as origin.
   *  pushBaseBranch then puts the first branch there. */
  publishProject(id: string, opts: PublishOpts): Promise<void>;
  /** Push the base branch to an origin with nothing on it. */
  pushBaseBranch(id: string): Promise<void>;
  getGitSyncStatus(sessionId: string, pr?: SyncPr): Promise<GitSyncStatus>;
  /** The thread's linked projects as git sees them now, in the order they
   *  were linked. `timeout`: kill each git command after this many ms (a
   *  check the user waits on). */
  getLinkedStatus(sessionId: string, opts?: { timeout?: number; loose?: boolean }): Promise<LinkedProjectStatus[]>;
  /** Commits on the thread's branch that `base` doesn't have. Check `error`
   *  before reading an empty list as none. `timeout`: kill each git command
   *  after this many ms. */
  getBranchCommits(sessionId: string, base: string, opts?: { timeout?: number; merged?: string[]; asPr?: boolean }): Promise<BranchCommitsResult>;
  /** Commits on `ref` (a branch name or commit) that aren't on `base`, newest first, with ids. */
  gitLogCommits(sessionId: string, ref: string, base: string): Promise<CommitEntry[]>;
  /** Rebase the session branch onto another branch. Conflicts are aborted and reported. */
  gitRebase(sessionId: string, onto: string): Promise<GitOpResult>;
  /** Apply one commit onto the session branch. Conflicts are aborted and reported. */
  gitCherryPick(sessionId: string, sha: string): Promise<GitOpResult>;
  /** Squash every commit since the merge base with `base` into one. */
  gitSquash(sessionId: string, base: string, message: string): Promise<GitOpResult>;

  // Checkpoint rewind
  rewindSession(sessionId: string, userMessageId: string, options?: RewindOptions): Promise<void>;
  /** Put back a kept copy of the files (a files_kept event's), keeping the ones it replaces. */
  bringBackFiles(sessionId: string, copy: string): Promise<void>;
  getCheckpointDiff(sessionId: string, userMessageId: string): Promise<string>;
  listCheckpoints(sessionId: string): Promise<CheckpointListItem[]>;

  // Diff history tracking
  getDiffHistory(sessionId: string): Promise<DiffHistoryResult>;
  getCheckpointFiles(sessionId: string, uuid: string, scope: CheckpointDiffScope): Promise<GitStatusResult>;
  getCheckpointFileDiff(sessionId: string, uuid: string, scope: CheckpointDiffScope, filePath: string, renamedFrom?: string): Promise<FileDiffResult>;
  getCheckpointFileLines(sessionId: string, uuid: string, scope: CheckpointDiffScope, filePath: string): Promise<FileLinesResult>;

  // Git status
  getGitStatus(sessionId: string, opts?: GitStatusOptions): Promise<GitStatusResult>;

  // PR info
  /** Every PR tied to the session — its branch plus branches checked out in
   *  it since it started — ordered primary first (open before closed/merged,
   *  newest first within each). Empty when none exist. */
  getPrs(sessionId: string): Promise<PrInfo[]>;
  /** Open PRs in a project, newest first. Throws when gh can't list them. */
  listOpenPrs(repoPath: string): Promise<OpenPrSummary[]>;
  /** A PR of the project, open or not, to attach to a message. Throws, with a message to show, when there is none by that number
   *  or GitHub can't be read. */
  getPrReference(repoPath: string, prNumber: number): Promise<PrReference>;
  /** Open PRs in a project that ask the signed-in GitHub user, or one of
   *  their teams, for a review. Background work: throws while GitHub is
   *  offline or rate limited, or when gh can't list them. */
  listReviewRequests(repoPath: string): Promise<ReviewRequest[]>;
  createPr(sessionId: string, opts: PrCreateOpts): Promise<PrInfo>;
  // PR actions from the PR tab (pr-actions.ts). Each throws with
  // GitHub's reason when it refuses.
  /** What the PR tab may offer for one of the thread's PRs, from `head`. */
  getPrActionOptions(sessionId: string, pr: PrRef, head: string): Promise<PrActionOptions>;
  /** Merge it; `head` is its branch, deleted on GitHub after if asked. */
  mergePr(sessionId: string, req: PrMergeRequest, head?: string): Promise<PrActionResult>;
  /** Delete a merged PR's branch on GitHub, if nothing still needs it. */
  deletePrBranch(sessionId: string, pr: PrRef, branch: string): Promise<PrActionResult>;
  setPrAutoMerge(sessionId: string, pr: PrRef, on: boolean, method?: MergeMethod): Promise<void>;
  /** Back to draft (`true`) or ready for review (`false`). */
  setPrDraft(sessionId: string, pr: PrRef, draft: boolean): Promise<void>;
  /** Reopen (`true`) or close (`false`). */
  setPrOpen(sessionId: string, pr: PrRef, open: boolean): Promise<void>;
  /** Update its branch (`head`) from the base on GitHub, then the thread's
   *  copy too, unless one of `busySessionIds` (or a turn main knows of) is
   *  working in the checkout. */
  updatePrBranch(sessionId: string, pr: PrRef, rebase: boolean, head: string, busySessionIds: string[]): Promise<PrUpdateResult>;
  getPrReviewComments(sessionId: string, prNumber: number): Promise<PrReviewComments>;
  /** Reply to the thread that comment `commentId` started on a line of code.
   *  Null when it was posted but couldn't be read back. */
  replyToPrComment(sessionId: string, pr: PrRef, commentId: string, body: string): Promise<PrReviewComment | null>;
  /** Mark a review thread resolved on GitHub, or open it again. */
  setPrThreadResolved(sessionId: string, pr: PrRef, threadId: string, resolved: boolean): Promise<void>;
  /** Post a review (approve, request changes or comment) on one of the
   *  session's PRs, with line comments placed inline where GitHub can take them. */
  submitPrReview(sessionId: string, review: PrReviewSubmit): Promise<PrReviewSubmitResult>;
  /** The readable end of a failed GitHub Actions job's log, for one of the
   *  session's PRs (FailingRun's repo and a job id). */
  getPrJobLog(sessionId: string, repo: string, jobId: string): Promise<CiLogTail>;
  /** Ask GitHub to rerun a run's failed jobs. */
  rerunPrFailedJobs(sessionId: string, repo: string, runId: string): Promise<void>;

  // External links
  openExternal(url: string): Promise<void>;

  // Preview tab
  /** Load a URL in one of the conversation's Preview pages. Rejects with a
   *  readable reason when the URL isn't allowed there. */
  previewNavigate(sessionId: string, page: PreviewPageKind, url: string): Promise<void>;
  previewCommand(sessionId: string, page: PreviewPageKind, command: PreviewCommand): Promise<void>;
  /** Show your page at these bounds, or hide it (null). `giveBack`: nothing
   *  was pressed in Grove since it was hidden, so it gets the keyboard again
   *  if it had it. */
  previewSetViewport(sessionId: string, bounds: PreviewBounds | null, giveBack?: boolean): void;
  /** Close your page, which frees its memory. Sign-ins stay. */
  previewClosePage(sessionId: string): Promise<void>;
  /** Answer your page's `login`; null cancels it. */
  previewAnswerLogin(sessionId: string, id: number, signIn: { username: string; password: string } | null): Promise<void>;
  /** A picture of your page (JPEG data URL), shown while an overlay covers it. */
  previewSnapshot(sessionId: string): Promise<string | null>;
  /** Put the keyboard in your page. False when it isn't on screen. */
  previewFocus(sessionId: string): Promise<boolean>;
  /** Find text in your page, or go on to the next or previous match of the
   *  same text. Null closes the search and leaves the match selected. */
  previewFind(sessionId: string, text: string | null, step?: 'next' | 'previous'): Promise<void>;
  /** The agent's page as a JPEG data URL, or null when it hasn't changed since
   *  `sinceVersion` (or doesn't exist). */
  previewAgentFrame(sessionId: string, sinceVersion: number): Promise<{ version: number; dataUrl: string } | null>;
  /** Every conversation's open pages, for the renderer to catch up after a reload. */
  previewGetStates(): Promise<Record<string, { user: PreviewPageState | null; agent: PreviewPageState | null }>>;
  /** Sign out of everything in the thread's project's Preview (every thread
   *  in the project shares it). Open pages reload. */
  previewClearSignIns(sessionId: string): Promise<void>;
  /** A page's state changed; null means the page was closed. */
  onPreviewState(callback: (sessionId: string, page: PreviewPageKind, state: PreviewPageState | null) => void): () => void;
  onPreviewKey(callback: (sessionId: string, key: PreviewKeyForward) => void): () => void;
  /** What previewFind found; null while it has nothing to say. */
  onPreviewFound(callback: (sessionId: string, found: PreviewFound | null) => void): () => void;

  // MCP server configuration (agent CLI config, not per-session). `adapterType`
  // picks the agent; the default agent when omitted.
  mcpConfigList(cwd?: string, adapterType?: string): Promise<McpConfigList>;
  mcpConfigAdd(opts: McpAddServerOpts, adapterType?: string): Promise<void>;
  /** Gives the scopes it is set in, with nothing removed, when that is more
   *  than one and `scope` doesn't say which. */
  mcpConfigRemove(name: string, scope?: McpConfigScope, cwd?: string, adapterType?: string): Promise<McpConfigScope[] | void>;
  /** Approve a project server that must be approved before it connects, for
   *  the project at `repoPath` and its conversations' worktrees. */
  mcpConfigApprove(name: string, repoPath: string, adapterType?: string): Promise<void>;

  // Plugins
  pluginList(): Promise<PluginListResult>;
  pluginInstall(pluginId: string, scope?: string): Promise<void>;
  pluginUninstall(pluginId: string, place: PluginPlace): Promise<void>;
  pluginEnable(pluginId: string, place: PluginPlace): Promise<void>;
  pluginDisable(pluginId: string, place: PluginPlace): Promise<void>;

  // Folder
  /** Open the thread's folder, or with `linkedRepo` its worktree of that
   *  linked project. */
  openSessionFolder(sessionId: string, linkedRepo?: string): Promise<void>;

  // Memory
  memoryList(repoPath: string): Promise<MemoryEntry[]>;
  memoryRead(repoPath: string, relativePath: string): Promise<string | null>;
  /** `before`: only write if the file still holds this (null: only if there
   *  is no such file). False when it doesn't; without it, always writes. */
  memoryWrite(repoPath: string, relativePath: string, content: string, before?: string | null): Promise<boolean>;
  /** False when there is no such file. Rejects when it couldn't be deleted. */
  memoryDelete(repoPath: string, relativePath: string): Promise<boolean>;
  memoryCompactPreview(repoPath: string): Promise<MemoryCompactionPreview>;
  memoryCompact(repoPath: string, options: MemoryCompactionOptions): Promise<MemoryCompactionStatus>;
  memoryCompactCancel(repoPath: string): Promise<boolean>;
  onMemoryCompactEvent(callback: (event: MemoryCompactionEvent) => void): () => void;
  memoryListBackups(repoPath: string): Promise<MemoryBackupInfo[]>;
  memoryRestoreBackup(repoPath: string, backupId: string): Promise<MemoryRestoreStatus>;
  /** Undo a compaction run: put back only the files that run changed, and
   *  only where they are still as it left them. */
  memoryUndoCompaction(repoPath: string, backupId: string): Promise<MemoryRestoreStatus>;
  memoryStats(repoPath: string): Promise<MemoryStatsResult>;
  memoryBackupPreview(repoPath: string, backupId: string): Promise<MemoryBackupFile[]>;
  memoryReadBackupFile(repoPath: string, backupId: string, relativePath: string): Promise<string | null>;
  /** Archived thread notes, most recently archived first. Read one with memoryRead. */
  memoryListArchived(repoPath: string): Promise<ArchivedMemoryNote[]>;
  memoryDeleteArchived(repoPath: string, relativePath: string): Promise<boolean>;
  /** A project's memory files changed, whoever did it: an agent, auto-save,
   *  a compaction or this window. Once for changes close together. */
  onMemoryChanged(callback: (repoPath: string) => void): () => void;

  // PTY Terminal (per-session persistent shell)
  /** Waits for a new thread's worktree if it's still being made. */
  ptySpawn(sessionId: string): Promise<PtySpawnResult>;
  ptyWrite(sessionId: string, data: string): void;
  ptyResize(sessionId: string, cols: number, rows: number): void;
  ptyKill(sessionId: string): Promise<void>;
  ptyIsAlive(sessionId: string): Promise<boolean>;
  /** The shells on this PC, to pick from in Settings. */
  terminalShells(): Promise<TerminalShell[]>;
  /** Ask for what the shell printed so far, which onPtyData gets as
   *  `replay`, in place of anything drawn before it. */
  ptyReplay(sessionId: string): void;
  /** The terminal was cleared: Windows' copy of its screen goes too, which
   *  it could otherwise draw again. */
  ptyClear(sessionId: string): void;
  /** Windows' build number, by which xterm knows how its console behaves;
   *  null elsewhere. */
  windowsBuild(): number | null;
  onPtyData(sessionId: string, callback: (data: string, replay?: boolean) => void): () => void;
  onPtyExit(sessionId: string, callback: (exitCode: number, signal?: number) => void): () => void;

  // Settings
  getSettings(): Promise<GroveBenchSettings>;
  saveSettings(settings: GroveBenchSettings): Promise<void>;
  /** Settings main changed itself, such as closeWindow from the first-close
   *  offer. Returns an unsubscribe. */
  onSettingsChanged(callback: (patch: Partial<GroveBenchSettings>) => void): () => void;
  /** What couldn't be read in settings.json and was left out, or null. Told
   *  until dismissed. */
  getSettingsLeftOut(): Promise<SettingsLeftOut | null>;
  dismissSettingsLeftOut(): Promise<void>;
  /** Show the copy of the file in File Explorer. */
  openSettingsCopy(): Promise<void>;

  // App state persistence. What is saved back whole reads as null while
  // app-state.json can't be read, and isn't saved until it could be.
  getOpenTabs(): Promise<string[] | null>;
  setOpenTabs(ids: string[]): void;
  getSessionSort(): Promise<SessionSortState>;
  setSessionSort(sort: SessionSortState): void;
  /** The Board's saved views, or the starter Board views before any are
   *  saved (docs/sidebar-views-plan.md, phase 4). */
  getBoardViews(): Promise<BoardViewsState | null>;
  setBoardViews(state: BoardViewsState): void;
  /** The sidebar's saved views, or the starter views before any are saved
   *  (docs/sidebar-views-plan.md). */
  getSidebarViews(): Promise<SidebarViewsState | null>;
  setSidebarViews(state: SidebarViewsState): void;
  /** Headings folded in each sidebar view. */
  getSidebarViewFolds(): Promise<SidebarViewFolds | null>;
  setSidebarViewFolds(folds: SidebarViewFolds): void;
  getSidebarWidth(): Promise<number | null>;
  setSidebarWidth(width: number): void;
  getCollapsedPanels(): Promise<CollapsedPanels | null>;
  setCollapsedPanels(panels: CollapsedPanels): void;
  /** Projects folded in the Follow-ups drawer, by path. */
  getCollapsedFollowUpProjects(): Promise<string[] | null>;
  setCollapsedFollowUpProjects(repoPaths: string[]): void;
  /** The saved groups, or null while app-state.json can't be read (a
   *  passing lock), so "none" is never mistaken for the real list. */
  getConversationGroups(): Promise<ConversationGroup[] | null>;
  setConversationGroups(groups: ConversationGroup[]): void;
  /** Sessions flagged unread (finished a turn / got a PR alert while not
   *  focused) when the app last ran, so the flag survives a restart. */
  getUnreadSessions(): Promise<string[] | null>;
  setUnreadSessions(ids: string[]): void;
  /** Threads flagged To do, or null while app-state.json can't be read (a
   *  passing lock), so "none" is never mistaken for the real list. */
  getTodoSessions(): Promise<string[] | null>;
  setTodoSessions(ids: string[]): void;
  /** Threads pinned to the top of the sidebar, or null as with To do. */
  getPinnedSessions(): Promise<string[] | null>;
  setPinnedSessions(ids: string[]): void;
  /** When each snoozed thread is due back (epoch ms), by thread id, or null
   *  as with To do. */
  getSnoozedSessions(): Promise<Record<string, number> | null>;
  setSnoozedSessions(snoozed: Record<string, number>): void;

  // Skill schedules (shared/skill-schedules.ts)
  /** The schedules, or null while app-state.json can't be read (a passing
   *  lock), so "none" is never mistaken for the real list. */
  listSkillSchedules(): Promise<SkillSchedule[] | null>;
  /** Save a new schedule (no id) or an edited one; the schedule as saved. */
  saveSkillSchedule(schedule: SkillScheduleInput): Promise<SkillSchedule>;
  deleteSkillSchedule(id: string): Promise<void>;
  /** Note what a run did; the schedule as saved, or null if it was deleted
   *  or the file can't be read just now. */
  recordSkillScheduleRun(id: string, outcome: ScheduleRunReport): Promise<SkillSchedule | null>;
  /** A schedule's time came: start its thread. */
  onSkillScheduleDue(callback: (id: string) => void): () => void;
  /** The scheduler changed the schedules (a run taken or missed). */
  onSkillSchedulesChanged(callback: (schedules: SkillSchedule[]) => void): () => void;

  // App lifecycle
  onAppClosing(callback: () => void): () => void;
  onPowerResume(callback: (resumeIds: string[]) => void): () => void;
  /** An agent's model list changed (it reported its current models). */
  onModelsChanged(callback: (adapterId: string) => void): () => void;

  // Error reporting
  /** Uncaught main-process errors, forwarded so the UI can surface them. */
  onAppError(callback: (report: AppErrorReport) => void): () => void;
  /** Send an uncaught renderer error to main for the file log. */
  reportError(report: AppErrorReport): void;
  /** Send a frame the window took long over to main for the file log. */
  reportFreeze(report: FreezeReport): void;
  /** Send step timings from the window to main for the performance log. */
  reportTiming(report: TimingReport): void;
  /** Send a line from the idle sleep loop (why a thread was or wasn't put
   *  to sleep) to main for the app log. Thread ids only. */
  logIdle(line: string): void;
  /** Record a performance trace for a few seconds; resolves once it's saved. */
  recordPerformanceTrace(): Promise<TraceResult>;
  /** Show the performance log, or the last trace saved, in the file manager. */
  showPerformanceFile(which: 'log' | 'trace'): Promise<void>;

  /** The newest part of the app log. */
  readAppLog(): Promise<AppLogPart>;
  /** Show the app log in the file manager. */
  showAppLog(): Promise<void>;

  // Taskbar attention badge
  /** Overlay `count` on the taskbar icon (Windows overlay icon, macOS dock
   *  badge, Linux badge count). `dataUrl` is a renderer-drawn PNG used for the
   *  Windows overlay; 0 clears the badge. `attention`: how many threads need
   *  the user, whether the badge shows or not, for the tray's menu. */
  setAttentionBadge(count: number, dataUrl: string | null, attention?: number): void;

  // OS notifications
  /** Show it on the desktop while the window is unfocused. True when the
   *  window is focused instead, and may say it to a screen reader. */
  notify(req: OsNotificationRequest): Promise<boolean>;
  /** Show a sample notification now, whatever the focus and settings. */
  testNotification(): Promise<TestNotificationResult>;
  /** Fired when the user clicks an OS notification — jump to that session. */
  onFocusSession(callback: (sessionId: string) => void): () => void;
  /** Fired when the window comes back into focus from another app, whichever
   *  view inside it (the app, or the Preview tab's page) takes the focus. */
  onWindowFocus(callback: () => void): () => void;
  /** Fired when it goes to another app, or the window is minimised or hidden. */
  onWindowBlur(callback: () => void): () => void;

  // Window controls
  winMinimize(): void;
  winMaximize(): void;
  winClose(): void;
  winIsMaximized(): Promise<boolean>;

  // Spell check
  /** Fired when the user right-clicks a misspelled word. */
  onSpellcheckMenu(callback: (req: SpellcheckMenuRequest) => void): () => void;
  /** Replace the misspelled word with one of the offered suggestions. */
  spellcheckReplace(suggestion: string): void;
  /** Add the misspelled word to the user's dictionary. */
  spellcheckAddWord(): void;

  // Agent adapters
  /** Registered agents, in registration order. `isDefault` marks the
   *  built-in default, which new threads use when the user hasn't picked one
   *  (settings.defaultAgent). */
  listAdapters(): Promise<AgentSummary[]>;
  /** Check a Claude account the user is typing in (name and optional
   *  folder) without adding it. */
  previewClaudeAccount(input: { name: string; configDir: string }): Promise<ClaudeAccountPreview>;
  /** Register another Claude account as its own agent, straight away.
   *  Returns the entry for the caller to save in settings.claudeAccounts and
   *  the new agent's id. Rejects with a user-facing message. */
  addClaudeAccount(input: { name: string; configDir: string }): Promise<{ setting: ClaudeAccountSetting; adapterId: string }>;
  /** Agents in the ACP Registry, from the last copy Grove downloaded. */
  listRegistryAgents(): Promise<RegistryAgentSummary[]>;
  /** A registry agent's icon as an SVG data URL, or null. */
  getRegistryIcon(id: string): Promise<string | null>;
  /** Download the ACP Registry and models.dev again now (when allowed). */
  refreshCatalogs(): Promise<{ fetchedAt: number | null }>;
  /** Control descriptors an adapter declares for `model` (null = its default
   *  model), without needing a session. Used by Settings for per-adapter
   *  defaults. Unknown adapter = []. */
  getAdapterControls(adapterType?: string, model?: string | null): Promise<ControlDescriptor[]>;
  getModels(adapterType?: string): Promise<Array<{ id: string; label: string; family?: string; contextWindow?: number }>>;

  // Auto-update
  getUpdateState(): Promise<UpdateState>;
  /** Check now, on the user's behalf. Resolves to the status once the check
   *  is done (null in dev builds). */
  checkForUpdate(): Promise<UpdateStatus | null>;
  downloadUpdate(): Promise<void>;
  /** Stop every agent and shell the way quitting does, then install the
   *  downloaded update and reopen the app. */
  restartToUpdate(): Promise<void>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
}

// ─── Caveman ───

export type CavemanMode = 'off' | 'lite' | 'full' | 'ultra';

// ─── Settings ───

/**
 * A tool allow/deny rule: `<tool>` or `<tool>(<glob>)`.
 *
 * `<tool>` is preferably one of the adapter-neutral keywords below (so the
 * same rule works for every agent), or a provider tool name for anything the
 * keywords don't cover (Claude: `Bash`, `NotebookEdit`, `mcp__github__*`).
 * The glob matches the call's specifier — the command for `shell`, the file
 * path for `edit`/`read`, the URL for `web`, the prompt for `agent`, and the
 * server/tool name after `mcp__` for `mcp`. `*` matches anything.
 *
 *   shell(npm run *)   edit(src/**)   read(**\/.env*)   web(*github.com*)
 *   mcp(github__*)     question       Bash(git push *)
 */
export interface ToolRule {
  pattern: string;
}

/** Neutral rule keywords → the tool category they stand for. `mcp` is
 *  special-cased by the matcher (provider tools prefixed `mcp__`). */
export const TOOL_RULE_KEYWORDS: Record<string, ToolCategory> = {
  shell: 'bash',
  bash: 'bash',
  edit: 'edit',
  write: 'edit',
  read: 'read',
  web: 'web_fetch',
  fetch: 'web_fetch',
  agent: 'agent',
  question: 'question',
};

/** What the ACP Registry gives to start an agent with. */
export interface RegistryLaunch {
  /** npx or uvx. Empty for a download: the user puts its `program` where
   *  they like. */
  command: string;
  program?: string;
  args: string[];
  /** The agent's own variables, such as one that turns its ACP mode on. */
  env?: Record<string, string>;
  /** Names of variables Grove doesn't fill in, as they aren't the agent's
   *  own and could change how other programs run. */
  envLeftOut?: string[];
}

/** One agent in the ACP Registry, as Settings lists it. */
export interface RegistryAgentSummary {
  id: string;
  name: string;
  version: string;
  description?: string;
  website?: string;
  /** A command to copy (npm or uv), or a download for this computer. */
  install: { command: ShellCommand } | { download: string } | null;
  /** How Grove would start it, or null when there is nothing for this
   *  computer. */
  launch: RegistryLaunch | null;
  /** Grove has it built in (ACP_PRESETS). */
  builtIn: boolean;
}

/** An agent the user added that speaks the Agent Client Protocol over stdio. */
export interface AcpAgentSetting {
  /** Stable id (the adapter id is `acp-<id>`), kept when it is renamed: its
   *  threads record it. Older versions saved it empty (withAgentIds). */
  id: string;
  name: string;
  /** Program to run, on PATH or a full path. */
  command: string;
  args: string[];
  /** Environment variables it starts with, such as an API key. The values
   *  are encrypted (sealSecret in main's credentials.ts). */
  env?: Record<string, string>;
}

/** Another Claude account, such as work next to personal. Claude Code keeps
 *  each account's sign-in, history and settings in its own folder
 *  (CLAUDE_CONFIG_DIR); the default account keeps `~/.claude`. */
export interface ClaudeAccountSetting {
  /** Stable id (the adapter id is `claude-account-<id>`); defaults from the name. */
  id: string;
  name: string;
  /** The account's Claude Code folder. Empty for `~/.claude-<id>`. */
  configDir: string;
}

/** Why a turn was cut off (turn_cut_off): Grove Bench was quit, it closed
 *  to install an update, Windows ended the session, or nobody knows (a crash,
 *  or the process killed: found at the next start). */
export type CutOffReason = 'quit' | 'update' | 'windows' | 'unknown';

/** What closing the window does (settings.closeWindow). */
export type CloseWindowAction = 'quit' | 'tray';
export const CLOSE_WINDOW_ACTIONS: readonly CloseWindowAction[] = ['quit', 'tray'];

/** The shell a thread's terminal starts (settings.terminalShell). */
export type TerminalShell = 'cmd' | 'powershell' | 'pwsh' | 'git-bash' | 'wsl';
export const TERMINAL_SHELLS: readonly TerminalShell[] = ['cmd', 'powershell', 'pwsh', 'git-bash', 'wsl'];
export const TERMINAL_SHELL_LABELS: Record<TerminalShell, string> = {
  cmd: 'Command Prompt',
  powershell: 'Windows PowerShell',
  pwsh: 'PowerShell 7',
  'git-bash': 'Git Bash',
  wsl: 'WSL',
};

/** How a new worktree's submodules are checked out (settings.submoduleSetup). */
export type SubmoduleSetup = 'all' | 'top' | 'off';
export const SUBMODULE_SETUPS: readonly SubmoduleSetup[] = ['all', 'top', 'off'];

/** The model API's key (main's plain-model.ts). The key itself never reaches
 *  the window. */
export interface PlainModelKeyState {
  saved: boolean;
  /** False when this computer has no secure storage to keep one in. */
  canStore: boolean;
}

/** What in settings.json couldn't be read, which the settings go on without
 *  (main's settings.ts). */
export interface SettingsLeftOut {
  /** What they are, in plain words, never with their values. */
  items: string[];
  /** Copies of the file as it was, oldest first: one for each time something
   *  was left out. */
  copies: string[];
  /** The last couldn't be copied: nothing is saved over the file until it is. */
  notSaving: boolean;
}

/** Threads' newest messages can't be written to their history files, and are
 *  kept in memory until they can (main's session-event-store.ts). */
export interface SaveTrouble {
  /** The disk has no room. */
  full: boolean;
}

/** How much the app log keeps: everything, no debug lines, or warnings and
 *  errors only. */
export const LOG_LEVELS = ['debug', 'info', 'warn'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The newest part of the app log (main/app-log.ts). */
export interface AppLogPart {
  text: string;
  /** Older lines are on disk that aren't in `text`. */
  more: boolean;
}

export interface GroveBenchSettings {
  // Permission & Security
  toolAllowRules: ToolRule[];
  toolDenyRules: ToolRule[];
  /** Skill names turned off for Claude Code threads. Applied when a
   *  session's query (re)starts, as `skillOverrides` set to "off" for each:
   *  every other skill stays on. Empty = all skills enabled (the CLI
   *  default). */
  disabledSkills: string[];
  /** Auto-analyze finished sessions for recurring workflows and surface skill
   *  suggestions in the status bar. Off by default — each analysis is a model
   *  call, so the status bar's manual "Suggest" button is the main route. */
  autoSkillSuggestions: boolean;
  /** Pin a one-line goal at the top of each conversation's Thread tab,
   *  generated after its first reply (one background model call per
   *  conversation, plus one per Refresh). Off by default, as each goal is a
   *  model call the user didn't ask for. */
  showConversationGoal: boolean;
  /** After each turn, show a guess at the user's next prompt in the message
   *  box (Tab takes it), from agents that make their own (Claude Code, from
   *  the thread's prompt cache). Default true. */
  promptSuggestions: boolean;
  /** Also ask agents that don't make their own, with a background model
   *  call per turn (session-prompt-suggestions.ts). Needs promptSuggestions.
   *  Off by default, as each is a model call the user didn't ask for. */
  backgroundPromptSuggestions: boolean;

  // Agent Defaults
  /** Model new conversations start on, keyed by adapter id. Missing or empty
   *  means the adapter's first model. */
  defaultModels: Record<string, string>;
  /** Default values for each adapter's declared session controls (permission
   *  mode, thinking, speed, ...), keyed by adapter id then control id. Only
   *  ids the adapter actually offers for the session's model are applied;
   *  anything else is ignored, so a stale entry never breaks a session. */
  adapterDefaults: Record<string, Record<string, string>>;
  /** Ask agents that support it (the `thinkingSummaries` capability) for a
   *  readable summary of the model's thinking. Off asks for none. Applies
   *  when a conversation's agent next starts. Default true. */
  showThinkingSummaries: boolean;
  /** Caveman mode — terse output to reduce token usage. Default 'off'. */
  cavemanMode: CavemanMode;
  workingDirectories: string[];
  defaultSystemPromptAppend: string;
  /** The user's own ACP agents. Read at launch, so a change applies after a restart. */
  acpAgents: AcpAgentSetting[];
  /** Claude accounts besides the default one, each offered as its own agent.
   *  Read at launch, so a change applies after a restart. */
  claudeAccounts: ClaudeAccountSetting[];
  /** Ids of alpha agents (AgentSummary.stage) the user turned on. Others
   *  stay out of the agent picker; their existing conversations still work. */
  enabledAlphaAgents: string[];
  /** Adapter id new threads start on (Settings > Agents). Empty: the open
   *  thread's agent, else the built-in default (AgentSummary.isDefault).
   *  Ignored while that agent isn't offered for new threads (offeredForNew),
   *  so turning an alpha agent off or removing an account can't strand it. */
  defaultAgent: string;

  // Memory
  /** Enable auto-save of memories at end of session / compaction. Default true. */
  memoryAutoSave: boolean;
  /** Abort each model call of a memory compaction (planning, each merge
   *  step) after this many seconds. 30 to 3600, default 300 (5 minutes);
   *  see shared/compact-timeout.ts. */
  memoryCompactTimeoutSeconds: number;
  /** Model for background tasks (memory notes and compaction, commit
   *  messages, skill suggestions), keyed by adapter id. Missing or empty
   *  means the adapter's own cheap default (Haiku for Claude). */
  backgroundModels: Record<string, string>;
  /** A model API that does some background jobs in place of the thread's
   *  agent (shared/plain-model.ts). Off by default. Its key is in main's
   *  credentials.ts, not here. */
  plainModel: PlainModelSettings;

  // Worktree
  /** Install dependencies in new worktrees, with the package manager the
   *  project's lockfile names. Default false. */
  autoInstallDeps: boolean;
  /** Check out a project's submodules in its new worktrees, which `git
   *  worktree add` leaves empty (worktree-submodules.ts): every level, the
   *  top level only, or not at all. Default 'off': checkpoints and rewind
   *  don't cover the files inside a submodule yet. */
  submoduleSetup: SubmoduleSetup;
  /** Folder new worktrees go in, a full path (shared/worktree-folder.ts).
   *  Empty = the app's data folder. Existing worktrees stay where they are. */
  worktreeFolder: string;

  // Preview
  /** Give the agent browser tools that drive its own page in the Preview tab
   *  (local URLs only). Applies when a conversation's agent next starts.
   *  Default true. */
  previewAgentTools: boolean;

  // Sessions
  /** Put a conversation to sleep after this many minutes idle (not focused,
   *  not running a turn or background task, no pending permission) to free
   *  its agent process. It stays open and wakes when opened. 0 disables.
   *  Default 30. */
  idleSleepMinutes: number;

  // General
  /** Base branch for new worktrees and PRs. Empty = auto-detect the
   *  repository's default branch (origin/HEAD, falling back to main/master). */
  defaultBaseBranch: string;
  /** How to name branches that are named automatically, in the user's own
   *  words (e.g. "<type>/<ticket>-<short-description>"). Empty = copy the
   *  pattern of the repo's recent branch names. */
  branchNamingRule: string;
  /** Settings of a project's own, by its folder (shared/project-settings.ts). */
  projectSettings: Record<string, ProjectSettings>;
  theme: 'system' | 'dark' | 'light';
  alwaysOnTop: boolean;
  /** The least serious lines written to the app log. Default 'debug'. */
  logLevel: LogLevel;

  // Updates
  /** Download new versions in the background as soon as they're found; they
   *  install on the next quit, or sooner from the title bar. Off = show the
   *  update and wait for a click to download. Default true. */
  autoDownloadUpdates: boolean;

  // Appearance
  /** Custom accent color per repository path. Keys are repo paths, values are hex colors. */
  repoColors: Record<string, string>;
  /** Show small pixel characters for conversation status: in the sidebar in
   *  place of the status dot, in permission and question prompts, in the
   *  empty states, and walking through the grove while a stopped conversation
   *  starts up again.
   *  Each status gets its own pose as well as its colour. Default true. */
  groveCharacters: boolean;
  /** Alpha: a board button in the sidebar. The board shows the open
   *  threads as cards in columns by stage (Working, Needs you, Review,
   *  Done), with optional lanes per project or group. Default false. */
  boardView: boolean;
  /** Alpha: with no thread open, the main pane shows the open threads as
   *  people at desks in a pixel grove, a room per project, in place of the
   *  Pick a thread list. Default false. */
  groveMap: boolean;

  // Editor
  /** Default diff view mode in the Changes tab. */
  diffViewMode: 'unified' | 'side-by-side';
  /** Activity view a session starts in. Each session can still switch from
   *  the status bar; that choice is per session and not persisted. Default 'summary'. */
  defaultActivityView: ActivityViewMode;
  /** Enable spell checking in the prompt textarea. */
  spellcheck: boolean;
  /** While Claude is working, Enter steers a message into the running turn
   *  and Alt+Enter queues it; false (the default) the other way round.
   *  Agents that can't steer always queue. */
  steerOnEnter: boolean;
  /** What closing the window does: quit (the default), or hide it and keep
   *  running in the tray, threads still working (close-to-tray.ts). */
  closeWindow: CloseWindowAction;
  /** The shell new terminals start. One that isn't on this PC gives Command
   *  Prompt (terminal-shell.ts). Default 'cmd'. */
  terminalShell: TerminalShell;

  // Notifications (OS-level; shown only while the window is unfocused)
  /** Notify when an agent finishes a turn, or a scheduled run can't start.
   *  Default true. */
  notifyOnTurnComplete: boolean;
  /** Notify when an agent is blocked waiting on a permission decision. Default true. */
  notifyOnPermission: boolean;
  /** Notify on PR-watch alerts (new CI failure, review comments, needs-human). Default true. */
  notifyOnPrAlert: boolean;
  /** Flash the taskbar button alongside a notification. Default true. */
  notifyTaskbarFlash: boolean;
  /** Overlay a badge on the taskbar icon with the number of sessions that
   *  need attention (blocked on input, or finished while unfocused). Default true. */
  notifyTaskbarBadge: boolean;
  /** Notify when plan usage passes planUsageAlertPercent. Default true. */
  notifyOnPlanUsage: boolean;

  // Limits and alerts (shared/limits.ts). 0 turns each one off.
  /** Alert when a plan usage window (5-hour, weekly) reaches this percent.
   *  Only agents that report plan usage can raise it. Default 80. */
  planUsageAlertPercent: number;
  /** Pause a thread once its estimated spend reaches this many USD. Default 0. */
  threadSpendLimitUsd: number;
  /** Pause every thread once today's estimated spend, across threads,
   *  reaches this many USD. The day starts at local midnight. Default 0. */
  dailySpendLimitUsd: number;
  /** Pause a turn after this many tool calls. Default 0. */
  turnToolCallLimit: number;
  /** Pause a turn after it has run this many minutes, not counting time
   *  spent waiting on the user. Default 0. */
  turnMinutesLimit: number;

  // Privacy
  /** Enable anonymous usage analytics (PostHog). Off by default. */
  analyticsEnabled: boolean;
  /** Whether the user has been shown the analytics consent prompt. */
  analyticsPrompted: boolean;
  /** Send uncaught exceptions (message + stack, no code or paths beyond the
   *  stack itself) to the analytics backend. Only effective while
   *  analyticsEnabled is on. Off by default. */
  crashReportsEnabled: boolean;
  /** Fetch the ACP Registry and models.dev (at most once a day) for agent
   *  install commands and model details. On by default. */
  onlineCatalogs: boolean;
}

/**
 * Activity panel view modes:
 * - 'detailed': everything (tool calls, thinking, system, ...)
 * - 'summary':  hides thinking and non-essential tool calls
 * - 'focus':    only user prompts, assistant text, question blocks (with
 *               the answer given), unanswered permission blocks, errors,
 *               turns that ended with errors and the calls that start
 *               subagents
 */
export type ActivityViewMode = 'detailed' | 'summary' | 'focus';
export const ACTIVITY_VIEW_MODES: readonly ActivityViewMode[] = ['detailed', 'summary', 'focus'];

// ─── Error reporting ───

/** An uncaught error captured in either process. Main-process errors are
 *  forwarded to the renderer for display; renderer errors are forwarded to
 *  main for the file log. */
export interface AppErrorReport {
  source: 'main' | 'renderer';
  /** What surfaced it: 'uncaughtException', 'unhandledRejection', 'error',
   *  'boundary', ... */
  kind: string;
  message: string;
  stack?: string;
  /** Session whose view raised it, when known (renderer error boundaries). */
  sessionId?: string;
  timestamp: number;
}

/** A frame (or, where the browser can't time frames, a task) the window
 *  took over 100 ms on, sent to main for the freeze log. */
export interface FreezeReport {
  kind: 'frame' | 'task';
  durationMs: number;
  /** Of that, style and layout, when the browser says. */
  renderMs?: number;
  /** The scripts that ran longest in it, longest first, as text. */
  scripts?: string[];
}

/** How long a performance trace records (Settings → Diagnostics). */
export const PERFORMANCE_TRACE_SECONDS = 10;

/** A performance trace that was saved (Settings → Diagnostics). */
export interface TraceResult {
  /** The file's name in the logs folder's traces folder. */
  name: string;
  sizeBytes: number;
  seconds: number;
}

/** How long something in the window took, step by step, sent to main for
 *  the performance log. */
export interface TimingReport {
  /** What was timed, such as "conversation view". */
  label: string;
  sessionId?: string;
  steps: { name: string; ms: number }[];
  /** A short note on the size of the work, such as "200 events". */
  detail?: string;
}

// ─── Memory ───

export interface MemoryEntry {
  relativePath: string;  // e.g. "repo/overview.md"
  title: string;         // from frontmatter
  /** One line from frontmatter, shown in the agent's memory index. */
  description?: string;
  updatedAt: string;     // ISO date from frontmatter
  /** When it was last touched (ISO): the later of `updatedAt` and the file's
   *  modification time, so a note just rewritten with an old or missing date
   *  never looks old. '' when neither is known. */
  touchedAt: string;
  folder: string;        // e.g. "repo", "conventions", "sessions"
}

/** A thread note archived when it expired or was pruned: the Memory panel's
 *  Archived folder, and what memory search finds there. */
export interface ArchivedMemoryNote {
  /** Its path for memoryRead, e.g. "_pruned-sessions/1775001600000-sessions__fix.md". */
  relativePath: string;
  /** Where it was before it was archived, e.g. "sessions/fix.md". */
  originalPath: string;
  title: string;
  description: string;
  /** ISO date from its frontmatter, or '' when it has none. */
  updatedAt: string;
  /** When it was archived (ISO), from its file name, or '' when that can't be read. */
  archivedAt: string;
}

export interface MemoryCompactionStatus {
  compacted: boolean;
  skippedReason?: string;   // why compaction was skipped, when it was
  error?: string;           // the pass was attempted but failed — not a no-op
  filesChanged: string[];   // paths written, rewritten, or deleted
  /** Per-file summary of what the pass did (action, path, model's reason). */
  changes?: Array<{ action: 'update' | 'delete'; path: string; reason: string }>;
  /** Snapshot taken before applying — restore it to undo the compaction. */
  backupId?: string;
  /** Files that got a description from the planning step. */
  descriptionsAdded?: number;
  /** Those files' paths. */
  describedFiles?: string[];
  /** Thread notes the run archived. Undo doesn't bring them back. */
  archivedNotes?: string[];
  /** Merge steps whose result was refused, so nothing of theirs was written. */
  rejectedMerges?: number;
  /** Files too large for a merge step to read, left as they are. */
  tooLarge?: string[];
  /** Merge groups planned but left for the next run. */
  remainingGroups?: number;
  /** Nothing ran: memory changed after the confirm dialog was opened, so the
   *  planning prompt it showed is no longer the one that would be sent. */
  previewOutdated?: boolean;
}

export type MemoryCompactionStage = 'pruning' | 'planning' | 'merging';

/** One model call of a compaction run (the planning call or one merge step),
 *  as the Memory panel lists it: its prompt, model and timings. */
export interface MemoryCompactionStep {
  /** 0 is the planning call; 1 to n are the merge steps. */
  index: number;
  /** "Planning", or the files a merge step reads. */
  label: string;
  state: 'running' | 'done' | 'rejected' | 'failed' | 'timed out' | 'cancelled';
  /** What came of the step, or why it was rejected or failed. */
  detail?: string;
  /** The model the reply comes from, as the agent named it; until it does,
   *  the one asked for. Null: the agent's own default, unnamed. */
  model: string | null;
  systemPrompt: string;
  userMessage: string;
  /** When the call started (epoch ms). */
  startedAt: number;
  /** From the call starting to the agent's process being up, when the agent
   *  reports it. The rest of durationMs is the model working on the reply. */
  startupMs?: number;
  /** The whole call, once it ended. */
  durationMs?: number;
  inputBytes: number;
  outputBytes?: number;
}

/** A step as an event carries it: with its prompts when it starts, and
 *  without them (they don't change) when it ends. */
export type MemoryCompactionStepUpdate = Omit<MemoryCompactionStep, 'systemPrompt' | 'userMessage'>
  & Partial<Pick<MemoryCompactionStep, 'systemPrompt' | 'userMessage'>>;

/** Pushed from main over MEMORY_COMPACT_EVENT while a compaction pass runs.
 *  A merging stage says how many of its steps are done. A step event comes
 *  when a model call starts and again when it ends. */
export type MemoryCompactionEvent =
  | { kind: 'stage'; repoPath: string; stage: MemoryCompactionStage; done?: number; total?: number }
  | { kind: 'step'; repoPath: string; step: MemoryCompactionStepUpdate }
  | { kind: 'done'; repoPath: string; status: MemoryCompactionStatus };

/** What a compaction run would use, shown before it starts. */
export interface MemoryCompactionPreview {
  agentId: string;
  agentName: string;
  /** The model the run uses unless another is picked: the agent's Background
   *  model from Settings, else its own; null for the agent's default. */
  model: string | null;
  /** Files compaction may change, and their size. */
  fileCount: number;
  totalBytes: number;
  /** Merge steps one run does at most, and how many run at once. */
  maxGroups: number;
  parallelMerges: number;
  /** The planning call's prompt as it would be sent now; null when there are
   *  no files to compact. Merge prompts depend on the plan's reply. */
  plan: { systemPrompt: string; userMessage: string } | null;
  /** A hash of `plan`, which the run checks so it sends only this prompt. */
  planDigest: string | null;
  /** Why the run can't call a model on this agent, when it can't. */
  unavailable?: string;
}

/** Choices for one compaction run, from its confirm dialog. */
export interface MemoryCompactionOptions {
  /** The agent the preview showed, so the run uses that one. */
  agentId: string;
  /** A model for this run only; omitted for the preview's model. */
  model?: string;
  /** The preview's planDigest: the run stops before calling the model if
   *  the planning prompt is no longer the one the user saw. */
  planDigest: string;
}

export interface MemoryStatsResult {
  promptBytes: number;       // what memory adds to the system prompt: conventions in full plus the index
  budgetBytes: number;       // system-prompt budget
  fileCount: number;         // non-session files
  sessionNoteCount: number;
  fullFiles: string[];       // conventions/ files loaded in full
  unloadedConventions: string[]; // conventions/ files past the 6 KB that loads in full: agents only see their index line
  unlistedFiles: string[];   // files past the budget, left out of the index
  lastCompactedAt: string | null;
  lastFilesChanged?: number;
}

export interface MemoryBackupFile {
  path: string;
  bytes: number;
}

export interface MemoryBackupInfo {
  id: string;               // snapshot folder name, sortable
  createdAt: string;        // ISO timestamp
  fileCount: number;
}

export interface MemoryRestoreStatus {
  restored: boolean;
  error?: string;
  filesChanged: string[];   // paths written or deleted by the restore
  /** Paths the restore couldn't write or delete. */
  failed?: string[];
  /** Undo only: files changed again since the run, left as they are now. */
  keptNewer?: string[];
}

// ─── Bookmarks ───

export interface Bookmark {
  id: string;                 // randomUUID, assigned in main on add
  sessionId: string;          // per-run session id: fast same-run jump + grouping
  repoPath: string;           // durable grouping/label key
  sessionLabel: string;       // snapshot of displayName/branch for headings
  messageUuid: string | null; // primary durable anchor (SDK event uuid); null if unavailable
  eventIndex: number | null;  // cached fast-jump hint; may go stale -> re-resolve via uuid
  selectedText: string;       // the bookmarked snippet (preview + ultimate fallback)
  /** Links in the selection, which selectedText (plain text) leaves out.
   *  Missing on bookmarks saved before links were kept. */
  links?: BookmarkLink[];
  /** Where the passage sits in its message, to highlight it in the thread
   *  (text-anchor.ts). Missing on bookmarks saved before highlights were,
   *  which are found by selectedText. */
  quote?: TextQuote;
  note?: string;              // optional user note
  createdAt: number;
}

/** A passage of a message, found again by its text: the passage and a little
 *  of the text either side of it, to tell one copy of it from another (the
 *  W3C Web Annotation TextQuoteSelector). Whitespace is left out of all
 *  three, so the rendered text and the selection agree however lines break. */
export interface TextQuote {
  exact: string;
  prefix: string;
  suffix: string;
}

/** A link in a bookmarked selection. */
export interface BookmarkLink {
  /** 'web': an http(s) address. 'file': a file in the thread's worktree,
   *  `href` as the link wrote it (worktree-files: localFileTarget). */
  kind: 'web' | 'file';
  href: string;
  /** What the link said; the address itself for one written as plain text. */
  text: string;
}

// ─── Auto-Update ───

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseName?: string;
  releaseDate?: string;
}

/** Where the updater is. `manual` marks what the user asked for (Check for
 *  updates, or a click to download) as opposed to the background schedule,
 *  so the UI can stay quiet about background work. */
export type UpdateStatus =
  | { state: 'checking'; manual: boolean }
  /** Found, waiting for the user to download it (automatic download off). */
  | { state: 'available'; info: UpdateInfo; checkError?: string }
  | { state: 'not-available'; manual: boolean }
  | { state: 'downloading'; info: UpdateInfo; percent: number; manual: boolean }
  /** Ready: installs on the next quit, or now via restartToUpdate().
   *  `checkError`, here and above: why the user's last check failed.
   *  `cantInstall`: why neither will install it now (no free space). */
  | { state: 'downloaded'; info: UpdateInfo; checkError?: string; cantInstall?: string }
  | { state: 'error'; message: string; during: 'check' | 'download'; manual: boolean };

export interface UpdateState {
  /** The running app's version. */
  currentVersion: string;
  /** False in dev builds: updates are only checked in the installed app. */
  enabled: boolean;
  /** The latest status, or null before the first check. */
  status: UpdateStatus | null;
}

// ─── IPC Channel Names ───

/** Session permission modes.
 *
 *  'readSafe' is Grove Bench's own mode (not an SDK mode): edits are
 *  auto-accepted like acceptEdits, and read-only tool calls scoped to the
 *  worktree (git status/log/diff, ls, grep, …) run without prompting —
 *  mutating, out-of-worktree, network-fetching, or unrecognized calls prompt.
 *  Adapters map it to their closest native mode.
 *
 *  'auto' is the provider's native auto mode (Claude Code's model classifier
 *  approves or blocks each action instead of prompting). It is passed
 *  through to the adapter untouched. */
export const PERMISSION_MODES = ['default', 'plan', 'acceptEdits', 'readSafe', 'auto'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** Whether `mode` is one the app offers (PERMISSION_MODES). */
export function isPermissionMode(mode: unknown): mode is PermissionMode {
  return (PERMISSION_MODES as readonly unknown[]).includes(mode);
}

/** A thread the sweep removed because git no longer lists its worktree (its
 *  project was deleted and cloned again, say), or one that lost a linked
 *  project that way. The files, which may hold work, went to the trash. Or
 *  one whose worktree folder is gone, which has no files left. */
export interface TrashedThread {
  name: string;
  /** The project whose git no longer lists the worktree. */
  repoPath: string;
  /** Where the files are. Absent when the folder was gone already. */
  path?: string;
  /** Then, the branch its commits are on, if the project has it. */
  branch?: string;
  /** Only its worktree of a linked project went: the thread is still there. */
  linked?: true;
  /** When the user was first told. The files are deleted TRASH_RETENTION_MS
   *  after that, not before. */
  shownAt?: number;
  /** The user closed the notice. */
  dismissed?: boolean;
}

/** How long a removed thread's files stay in the trash. */
export const TRASH_RETENTION_MS = 7 * 24 * 60 * 60_000;

export const IPC = {
  FILE_OPEN_IN_EDITOR: 'file:openInEditor',
  REPO_SELECT: 'repo:select',
  REPO_CLONE: 'repo:clone',
  REPO_CLONE_STOP: 'repo:cloneStop',
  REPO_CLONE_PROGRESS: 'repo:cloneProgress',
  REPO_CREATE: 'repo:create',
  REPO_NEW_PARENT: 'repo:newParent',
  REPO_PICK_PARENT: 'repo:pickParent',
  REPO_REMOVE: 'repo:remove',
  REPO_VALIDATE: 'repo:validate',
  REPO_KIND: 'repo:kind',
  REPO_LEFT_BEHIND: 'repo:leftBehind',
  REPO_BRING_OVER: 'repo:bringOver',
  REPO_REMEMBER: 'repo:remember',
  GIT_HAS_IDENTITY: 'git:hasIdentity',
  SESSION_CREATE: 'session:create',
  SESSION_RESUME: 'session:resume',
  SESSION_STOP: 'session:stop',
  SESSION_CLOSE: 'session:close',
  SESSION_SLEEP: 'session:sleep',
  SESSION_WAKE: 'session:wake',
  SESSION_STOP_TASK: 'session:stopTask',
  SESSION_DESTROY: 'session:destroy',
  SESSION_LINK_PROJECT: 'session:linkProject',
  SESSION_UNLINK_PROJECT: 'session:unlinkProject',
  /** Main → renderer: the agent asked to work in another project and the user agreed. */
  SESSION_LINKS_CHANGED: 'session:linksChanged',
  SESSION_RENAME: 'session:rename',
  SESSION_EXPORT: 'session:export',
  SESSION_REFERENCE: 'session:reference',
  SESSION_AUTO_NAME: 'session:autoName',
  SESSION_GOAL_GET: 'session:getGoal',
  SESSION_GOALS_GET: 'session:getGoals',
  SESSION_GOAL_SET: 'session:setGoal',
  SESSION_GOAL_AUTO: 'session:autoGoal',
  SESSION_GOAL_REFRESH: 'session:refreshGoal',
  SESSION_GOAL_HIDE: 'session:setGoalHidden',
  SESSION_LIST: 'session:list',
  SESSION_EXISTS: 'session:exists',
  WORKTREE_LIST: 'worktree:list',
  WORKTREE_LIST_REPOS: 'worktree:listRepos',
  WORKTREE_THREAD_IDS: 'worktree:threadIds',
  BRANCH_LIST: 'branch:list',
  BRANCH_CHECKED_OUT: 'branch:checkedOut',
  BRANCH_DEFAULT: 'branch:default',
  BRANCH_DEFAULT_KNOWN: 'branch:default-known',
  PROJECT_COPY_FILES: 'project:copy-files',
  THREAD_DISK_USAGE: 'thread:disk-usage',
  THREAD_FREE_SPACE: 'thread:free-space',
  BRANCH_RENAME: 'branch:rename',
  BRANCH_SWITCH: 'branch:switch',
  BRANCH_SYNC: 'branch:sync',
  CHECKOUT_SHARERS: 'branch:checkoutSharers',
  BRANCH_AUTO_NAME: 'branch:autoName',
  PREREQUISITES_CHECK: 'prerequisites:check',
  PREREQUISITES_CACHED: 'prerequisites:cached',
  PREREQUISITES_GH: 'prerequisites:gh',
  PREREQUISITES_CHECK_SIGN_IN: 'prerequisites:checkSignIn',
  CREDENTIALS_SET_API_KEY: 'credentials:setApiKey',
  CREDENTIALS_CLEAR_API_KEY: 'credentials:clearApiKey',
  CREDENTIALS_SEAL: 'credentials:seal',
  PLAIN_MODEL_KEY_STATE: 'plainModel:keyState',
  PLAIN_MODEL_SAVE_KEY: 'plainModel:saveKey',
  PLAIN_MODEL_CLEAR_KEY: 'plainModel:clearKey',
  PLAIN_MODEL_LIST: 'plainModel:list',
  PLAIN_MODEL_TEST: 'plainModel:test',
  /** Renderer → main: session restore finished; deferred background work may start. */
  APP_RESTORE_COMPLETE: 'app:restoreComplete',
  AGENT_EVENT: 'agent:event',          // agent:event:{sessionId}
  AGENT_SEND: 'agent:send',
  SESSION_DISMISS_CUT_OFF: 'session:dismissCutOff',
  AGENT_STEER: 'agent:steer',
  ATTACHMENT_OPEN: 'attachment:open',
  ATTACHMENT_SHOW_IN_FOLDER: 'attachment:showInFolder',
  ATTACHMENT_READ: 'attachment:read',
  WORKTREE_FILE_OPEN: 'worktree:openFile',
  WORKTREE_FILE_SHOW_IN_FOLDER: 'worktree:showFileInFolder',
  WORKTREE_FILE_LOCATE: 'worktree:locateFile',
  IMAGE_DOWNLOAD: 'image:download',
  IMAGE_SHOW_IN_FOLDER: 'image:showInFolder',
  AGENT_PERMISSION: 'agent:permission',
  AGENT_HISTORY: 'agent:history',
  AGENT_HISTORY_PAGE: 'agent:history-page',
  AGENT_HISTORY_COUNT: 'agent:history-count',
  AGENT_THREAD_ITEMS: 'agent:thread-items',
  AGENT_HISTORY_SEARCH: 'agent:history-search',
  AGENT_HISTORY_SEARCH_ALL: 'agent:history-search-all',
  SESSION_PREVIEWS: 'session:previews',
  SESSION_STATUS: 'session:status',
  APP_CLOSING: 'app:closing',
  POWER_RESUME: 'power:resume',
  NOTIFY_SHOW: 'notify:show',
  NOTIFY_TEST: 'notify:test',
  NOTIFY_FOCUS_SESSION: 'notify:focusSession',
  WINDOW_FOCUS: 'window:focus',
  WINDOW_BLUR: 'window:blur',
  FILE_LIST: 'file:list',
  FILE_READ: 'file:read',
  AGENT_SET_MODE: 'agent:setMode',
  OPEN_EXTERNAL: 'shell:openExternal',
  FILE_REVERT: 'file:revert',
  FILE_DIFF: 'file:diff',
  FILE_LINES: 'file:lines',
  FILE_STAGE: 'file:stage',
  FILE_UNSTAGE: 'file:unstage',
  GIT_STATUS: 'git:status',
  GIT_COMMIT: 'git:commit',
  GIT_OPERATION_CONTINUE: 'git:operation-continue',
  GIT_OPERATION_ABORT: 'git:operation-abort',
  GIT_PUSH: 'git:push',
  GIT_PUSH_BASE: 'git:push-base',
  GIT_PUSH_STOP: 'git:push-stop',
  PUBLISH_CHOICES: 'publish:choices',
  PUBLISH_PROJECT: 'publish:project',
  GIT_SYNC_STATUS: 'git:syncStatus',
  GIT_LINKED_STATUS: 'git:linkedStatus',
  GIT_BRANCH_COMMITS: 'git:branchCommits',
  GIT_LOG_COMMITS: 'git:logCommits',
  GIT_REBASE: 'git:rebase',
  GIT_CHERRY_PICK: 'git:cherryPick',
  GIT_SQUASH: 'git:squash',
  GIT_GENERATE_COMMIT_MESSAGE: 'git:generateCommitMessage',
  PR_LIST: 'pr:list',
  PR_LIST_OPEN: 'pr:listOpen',
  PR_REFERENCE: 'pr:reference',
  PR_REVIEW_REQUESTS: 'pr:reviewRequests',
  PR_CREATE: 'pr:create',
  PR_ACTION_OPTIONS: 'pr:actionOptions',
  PR_MERGE: 'pr:merge',
  PR_DELETE_BRANCH: 'pr:deleteBranch',
  PR_SET_AUTO_MERGE: 'pr:setAutoMerge',
  PR_SET_DRAFT: 'pr:setDraft',
  PR_SET_OPEN: 'pr:setOpen',
  PR_UPDATE_BRANCH: 'pr:updateBranch',
  PR_REVIEW_COMMENTS: 'pr:reviewComments',
  PR_REPLY: 'pr:reply',
  PR_SET_RESOLVED: 'pr:setResolved',
  PR_SUBMIT_REVIEW: 'pr:submitReview',
  PR_JOB_LOG: 'pr:jobLog',
  PR_RERUN_FAILED: 'pr:rerunFailed',
  AGENT_SET_MODEL: 'agent:setModel',
  AGENT_SET_CONTROL: 'agent:setControl',
  AGENT_GET_CONTROLS: 'agent:getControls',
  AGENT_GET_USAGE: 'agent:getUsage',
  AGENT_SWITCH: 'agent:switch',
  AGENT_CAN_RETURN: 'agent:canReturn',
  AGENT_GET_CACHED_USAGE: 'agent:getCachedUsage',
  AGENT_MCP_LIST: 'agent:mcpList',
  SKILLS_LIST: 'skills:list',
  SKILLS_LIST_FOR_AGENT: 'skills:listForAgent',
  SKILLS_MISSING: 'skills:missing',
  SKILLS_ADD: 'skills:add',
  SKILLS_READ: 'skills:read',
  SKILLS_SAVE: 'skills:save',
  SKILLS_OPEN: 'skills:open',
  SKILLS_SHOW_FOLDER: 'skills:showFolder',
  SKILLS_SET_REACH: 'skills:setReach',
  SKILLS_SHARING: 'skills:sharing',
  SKILLS_LINK: 'skills:link',
  SKILLS_SUGGESTIONS_GET: 'skills:suggestionsGet',
  SKILLS_SUGGESTIONS_ANALYZE: 'skills:suggestionsAnalyze',
  SKILLS_SUGGESTION_DISMISS: 'skills:suggestionDismiss',
  AGENT_MCP_RECONNECT: 'agent:mcpReconnect',
  AGENT_MCP_TOGGLE: 'agent:mcpToggle',
  AGENT_MCP_AUTHENTICATE: 'agent:mcpAuthenticate',
  AGENT_MCP_CONTEXT_COST: 'agent:mcpContextCost',
  AGENT_ASK_PROJECT_SETTINGS: 'agent:askProjectSettings',
  AGENT_MCP_RECONNECT_DOWN: 'agent:mcpReconnectDown',
  /** main → renderer: a thread's live MCP status after a background reconnect. */
  AGENT_MCP_STATUS: 'agent:mcpStatus',
  AGENT_SYSTEM_INFO: 'agent:systemInfo',
  /** main → renderer: a thread's AgentSystemInfo changed. */
  AGENT_SYSTEM_INFO_CHANGED: 'agent:systemInfoChanged',
  AGENT_ELICITATION: 'agent:elicitation',
  AGENT_LIMIT: 'agent:limit',
  LIMITS_DAILY_SPEND: 'limits:dailySpend',
  LIMITS_THREAD_USAGE: 'limits:threadUsage',
  AGENT_CONTEXT_USAGE: 'agent:contextUsage',
  USAGE_SUMMARY: 'usage:summary',
  USAGE_EXPORT: 'usage:export',
  MCP_CONFIG_LIST: 'mcpConfig:list',
  MCP_CONFIG_ADD: 'mcpConfig:add',
  MCP_CONFIG_REMOVE: 'mcpConfig:remove',
  MCP_CONFIG_APPROVE: 'mcpConfig:approve',
  PLUGIN_LIST: 'plugin:list',
  PLUGIN_INSTALL: 'plugin:install',
  PLUGIN_UNINSTALL: 'plugin:uninstall',
  PLUGIN_ENABLE: 'plugin:enable',
  PLUGIN_DISABLE: 'plugin:disable',
  WIN_MINIMIZE: 'win:minimize',
  WIN_MAXIMIZE: 'win:maximize',
  WIN_CLOSE: 'win:close',
  WIN_IS_MAXIMIZED: 'win:isMaximized',
  SETTINGS_GET: 'settings:get',
  /** Main changed a setting itself (the first-close offer): the patch. */
  SETTINGS_CHANGED: 'settings:changed',
  SETTINGS_SAVE: 'settings:save',
  SETTINGS_LEFT_OUT: 'settings:leftOut',
  SETTINGS_LEFT_OUT_DISMISS: 'settings:leftOutDismiss',
  SETTINGS_LEFT_OUT_OPEN: 'settings:leftOutOpen',
  APP_STATE_GET_OPEN_TABS: 'appState:getOpenTabs',
  APP_STATE_SET_OPEN_TABS: 'appState:setOpenTabs',
  APP_STATE_GET_SESSION_SORT: 'appState:getSessionSort',
  APP_STATE_SET_SESSION_SORT: 'appState:setSessionSort',
  APP_STATE_GET_BOARD_VIEWS: 'appState:getBoardViews',
  APP_STATE_SET_BOARD_VIEWS: 'appState:setBoardViews',
  APP_STATE_GET_SIDEBAR_VIEWS: 'appState:getSidebarViews',
  APP_STATE_SET_SIDEBAR_VIEWS: 'appState:setSidebarViews',
  APP_STATE_GET_SIDEBAR_VIEW_FOLDS: 'appState:getSidebarViewFolds',
  APP_STATE_SET_SIDEBAR_VIEW_FOLDS: 'appState:setSidebarViewFolds',
  APP_STATE_GET_SIDEBAR_WIDTH: 'appState:getSidebarWidth',
  APP_STATE_SET_SIDEBAR_WIDTH: 'appState:setSidebarWidth',
  APP_STATE_GET_COLLAPSED_PANELS: 'appState:getCollapsedPanels',
  APP_STATE_SET_COLLAPSED_PANELS: 'appState:setCollapsedPanels',
  APP_STATE_GET_COLLAPSED_FOLLOW_UP_PROJECTS: 'appState:getCollapsedFollowUpProjects',
  APP_STATE_SET_COLLAPSED_FOLLOW_UP_PROJECTS: 'appState:setCollapsedFollowUpProjects',
  APP_STATE_GET_GROUPS: 'appState:getConversationGroups',
  APP_STATE_SET_GROUPS: 'appState:setConversationGroups',
  APP_STATE_GET_UNREAD: 'appState:getUnreadSessions',
  APP_STATE_SET_UNREAD: 'appState:setUnreadSessions',
  APP_STATE_GET_TODO: 'appState:getTodoSessions',
  APP_STATE_SET_TODO: 'appState:setTodoSessions',
  APP_STATE_GET_PINNED: 'appState:getPinnedSessions',
  APP_STATE_SET_PINNED: 'appState:setPinnedSessions',
  APP_STATE_GET_SNOOZED: 'appState:getSnoozedSessions',
  APP_STATE_SET_SNOOZED: 'appState:setSnoozedSessions',
  SKILL_SCHEDULES_LIST: 'skillSchedules:list',
  SKILL_SCHEDULES_SAVE: 'skillSchedules:save',
  SKILL_SCHEDULES_DELETE: 'skillSchedules:delete',
  SKILL_SCHEDULES_RECORD_RUN: 'skillSchedules:recordRun',
  /** Main → renderer: a schedule is due; the renderer starts its thread. */
  SKILL_SCHEDULE_DUE: 'skillSchedules:due',
  /** Main → renderer: the scheduler changed the schedules. */
  SKILL_SCHEDULES_CHANGED: 'skillSchedules:changed',
  /** Main → renderer: an uncaught main-process error. */
  APP_ERROR: 'app:error',
  /** Renderer → main: an uncaught renderer error, for the file log. */
  APP_REPORT_ERROR: 'app:reportError',
  /** Renderer → main: a frame the window took long over, for the file log. */
  APP_REPORT_FREEZE: 'app:reportFreeze',
  /** Renderer → main: step timings from the window, for the performance log. */
  APP_REPORT_TIMING: 'app:reportTiming',
  /** Renderer → main: a line from the idle sleep loop, for the app log. */
  APP_LOG_IDLE: 'app:logIdle',
  /** Record a performance trace for a few seconds and save it. */
  PERF_RECORD_TRACE: 'perf:recordTrace',
  /** Show the performance log, or the last trace, in the file manager. */
  PERF_SHOW_FILE: 'perf:showFile',
  APP_LOG_READ: 'appLog:read',
  APP_LOG_SHOW: 'appLog:show',
  WIN_SET_ATTENTION_BADGE: 'win:setAttentionBadge',
  /** Main → renderer: show the spell check menu for a misspelled word. */
  SPELLCHECK_MENU: 'spellcheck:menu',
  /** Renderer → main: replace the misspelled word with a suggestion. */
  SPELLCHECK_REPLACE: 'spellcheck:replace',
  /** Renderer → main: add the misspelled word to the dictionary. */
  SPELLCHECK_ADD_WORD: 'spellcheck:addWord',
  OPEN_SESSION_FOLDER: 'session:openFolder',
  BOOKMARKS_LIST: 'bookmarks:list',
  BOOKMARK_ADD: 'bookmarks:add',
  BOOKMARK_REMOVE: 'bookmarks:remove',
  BOOKMARK_UPDATE: 'bookmarks:update',
  FOLLOW_UPS_LIST: 'followUps:list',
  FOLLOW_UPS_COPIES: 'followUps:copies',
  FOLLOW_UPS_COPIES_DISMISS: 'followUps:copiesDismiss',
  FOLLOW_UPS_COPIES_OPEN: 'followUps:copiesOpen',
  /** Renderer → main: add one by hand (an agent adds one with followup_add). */
  FOLLOW_UP_ADD: 'followUps:add',
  /** Renderer → main: mark one done (true) or open it again (false). */
  FOLLOW_UP_SET_DONE: 'followUps:setDone',
  /** Renderer → main: close one without doing it. */
  FOLLOW_UP_CLOSE: 'followUps:close',
  /** Renderer → main: change how soon one should be picked up. */
  FOLLOW_UP_SET_PRIORITY: 'followUps:setPriority',
  /** Renderer → main: a thread was started from one. */
  FOLLOW_UP_STARTED: 'followUps:started',
  FOLLOW_UP_REMOVE: 'followUps:remove',
  /** Main → renderer: what changed in the follow-ups (an agent added one, say). */
  FOLLOW_UPS_CHANGED: 'followUps:changed',
  /** Threads whose worktrees the sweep put in the trash (TrashedThread). */
  TRASHED_THREADS_GET: 'trashedThreads:get',
  /** Renderer → main: the user can see the notice now. */
  TRASHED_THREADS_SHOWN: 'trashedThreads:shown',
  TRASHED_THREADS_DISMISS: 'trashedThreads:dismiss',
  /** Renderer → main: show the first folder there is in File Explorer. */
  TRASHED_THREADS_OPEN: 'trashedThreads:open',
  /** Main → renderer: the sweep put more there, or removed a thread with none. */
  TRASHED_THREADS_CHANGED: 'trashedThreads:changed',
  SAVE_TROUBLE_GET: 'saveTrouble:get',
  SAVE_TROUBLE_CHANGED: 'saveTrouble:changed',
  /** Renderer → main: the branches kept since it last asked (KeptBranch). */
  KEPT_BRANCHES_TAKE: 'keptBranches:take',
  /** Main → renderer: there are some. */
  KEPT_BRANCHES_CHANGED: 'keptBranches:changed',
  FIND_EVENT_INDEX_BY_UUID: 'agent:findEventIndexByUuid',
  MEMORY_LIST: 'memory:list',
  MEMORY_READ: 'memory:read',
  MEMORY_WRITE: 'memory:write',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_COMPACT_PREVIEW: 'memory:compactPreview',
  MEMORY_COMPACT: 'memory:compact',
  MEMORY_COMPACT_CANCEL: 'memory:compactCancel',
  MEMORY_COMPACT_EVENT: 'memory:compactEvent',
  MEMORY_LIST_BACKUPS: 'memory:listBackups',
  MEMORY_RESTORE_BACKUP: 'memory:restoreBackup',
  MEMORY_UNDO_COMPACTION: 'memory:undoCompaction',
  MEMORY_STATS: 'memory:stats',
  MEMORY_BACKUP_PREVIEW: 'memory:backupPreview',
  MEMORY_BACKUP_READ_FILE: 'memory:backupReadFile',
  MEMORY_LIST_ARCHIVED: 'memory:listArchived',
  MEMORY_DELETE_ARCHIVED: 'memory:deleteArchived',
  MEMORY_CHANGED: 'memory:changed',
  // PTY channels (per-session persistent terminal)
  PTY_SPAWN: 'pty:spawn',
  PTY_WRITE: 'pty:write',
  PTY_RESIZE: 'pty:resize',
  PTY_KILL: 'pty:kill',
  PTY_IS_ALIVE: 'pty:isAlive',
  PTY_SHELLS: 'pty:shells',
  PTY_REPLAY: 'pty:replay',
  PTY_CLEAR: 'pty:clear',
  PTY_DATA: 'pty:data',      // pty:data:{sessionId}
  PTY_EXIT: 'pty:exit',      // pty:exit:{sessionId}
  AGENT_REWIND: 'agent:rewind',
  AGENT_BRING_BACK_FILES: 'agent:bring-back-files',
  AGENT_CHECKPOINT_DIFF: 'agent:checkpointDiff',
  AGENT_LIST_CHECKPOINTS: 'agent:listCheckpoints',
  AGENT_DIFF_HISTORY: 'agent:diffHistory',
  AGENT_CHECKPOINT_FILES: 'agent:checkpointFiles',
  AGENT_CHECKPOINT_FILE_DIFF: 'agent:checkpointFileDiff',
  AGENT_CHECKPOINT_FILE_LINES: 'agent:checkpointFileLines',
  AGENT_LIST_ADAPTERS: 'agent:listAdapters',
  CLAUDE_ACCOUNT_PREVIEW: 'claudeAccount:preview',
  CLAUDE_ACCOUNT_ADD: 'claudeAccount:add',
  CATALOGS_REGISTRY: 'catalogs:registry',
  CATALOGS_ICON: 'catalogs:icon',
  CATALOGS_REFRESH: 'catalogs:refresh',
  AGENT_MODELS_CHANGED: 'agent:modelsChanged',
  AGENT_GET_ADAPTER_CONTROLS: 'agent:getAdapterControls',
  AGENT_GET_MODELS: 'agent:getModels',
  // Auto-updater
  UPDATE_GET_STATE: 'update:get-state',
  UPDATE_CHECK: 'update:check',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_RESTART: 'update:restart',
  UPDATE_STATUS: 'update:status',
  // Preview tab
  PREVIEW_NAVIGATE: 'preview:navigate',
  PREVIEW_COMMAND: 'preview:command',
  PREVIEW_SET_VIEWPORT: 'preview:setViewport',
  PREVIEW_CLOSE_PAGE: 'preview:closePage',
  PREVIEW_ANSWER_LOGIN: 'preview:answerLogin',
  PREVIEW_SNAPSHOT: 'preview:snapshot',
  PREVIEW_FOCUS: 'preview:focus',
  PREVIEW_FIND: 'preview:find',
  PREVIEW_AGENT_FRAME: 'preview:agentFrame',
  PREVIEW_GET_STATES: 'preview:getStates',
  PREVIEW_CLEAR_SIGN_INS: 'preview:clearSignIns',
  /** Main → renderer: (sessionId, page, state | null). */
  PREVIEW_STATE: 'preview:state',
  /** Main → renderer: (sessionId, PreviewKeyForward). */
  PREVIEW_KEY: 'preview:key',
  /** Main → renderer: (sessionId, PreviewFound | null). */
  PREVIEW_FOUND: 'preview:found',
} as const;

