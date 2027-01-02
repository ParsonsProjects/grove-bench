/**
 * State of a live conversation in the main process, shared by the session
 * manager (agent-session.ts) and the modules it delegates to.
 */
import type { BrowserWindow } from 'electron';
import type { TurnFiles } from './turn-files.js';
import type { AgentEvent, AgentSystemInfo, CavemanMode, LinkedCheckout, LiveBackgroundTask, McpElicitationResponse, PermissionMode, ScheduledPrompt, SessionStatus, ThreadContextUsage, ToolCategory } from '../shared/types.js';
import type { AdapterConfig, AgentAdapter, AgentQueryHandle, PermissionResponse, UserMessage } from './adapters/types.js';
import type { Checkpoints } from './no-git-checkpoints.js';
import type { SessionLimits } from './session-limits.js';
import type { SessionProjectLinks } from './session-project-links.js';
import type { StreamDeltas } from './session-stream.js';
import type { PromptPartSize } from './token-usage-log.js';

/** Why closeAll() stops a new thread's setup, as its signal's reason: the
 *  thread is kept, where one stopped by deleting it is not. */
export const SETUP_QUIT = new Error('Grove Bench is closing.');

export type Emit = (event: AgentEvent) => void;

export interface PendingPermission {
  requestId: string;
  toolName: string;
  toolUseId: string;
  toolInput: Record<string, unknown>;
  toolCategory?: ToolCategory;
  resolve: (result: PermissionResponse) => void;
  /** The user has answered: don't time out while the answer's files save. */
  stopTimeout: () => void;
}

/** An MCP elicitation waiting on the user. `resolve` answers the server,
 *  emits elicitation_resolved and drops the entry. */
export interface PendingElicitation {
  requestId: string;
  resolve: (response: McpElicitationResponse) => void;
}

export interface ManagedSession {
  id: string;
  branch: string;
  worktreePath: string;
  /** Other projects' worktrees the thread also works in
   *  (docs/linked-projects-plan.md). Read at each query start. */
  linked: LinkedCheckout[];
  repoPath: string;
  status: SessionStatus;
  agentType: string;
  createdAt: number;
  adapter: AgentAdapter;
  queryHandle: AgentQueryHandle | null;
  /** The run of queryHandle ended by itself (the agent exited or crashed). It
   *  still takes a prompt, but nobody reads it (see restartEnded). */
  agentEnded?: boolean;
  /** What the agent has, as main last learned it (see AgentSystemInfo):
   *  its last report, from the history at first, then what it lists as it
   *  starts and its live MCP status. Null until it has said anything. */
  systemInfo: AgentSystemInfo | null;
  /** The run whose own report (system_init) systemInfo holds. Asking that
   *  run for its commands stops then: its report is the newest. */
  systemInfoReportedBy: AgentQueryHandle | null;
  abortController: AbortController;
  pendingPermissions: Map<string, PendingPermission>;
  pendingElicitations: Map<string, PendingElicitation>;
  /** Tools the user has chosen to always allow for this session. Never one
   *  that edits files: "Allow all edits" is Edit mode (respondToPermission). */
  alwaysAllowedTools: Set<string>;
  /** Memory files as the agent last read or wrote them, by memoryPathKey, so
   *  it can't write over what changed since (memory-operations.ts). Emptied
   *  when the agent forgets the conversation. */
  memorySeen: Map<string, string>;
  /** The query that was sent the transcript after an agent switch, until the
   *  turn that has it ends, so a second message in that turn doesn't carry it
   *  again (agent-handoff.ts). `behindTurn`: the agent was still in a turn
   *  before that one, which ends first. */
  handoffSent?: { handle: AgentQueryHandle; behindTurn: boolean };
  providerSessionId: string | null;
  /** Set by rewindFiles(): provider chain-entry uuid to fork the conversation
   *  at on the next query start (resume truncated at this point, forkSession).
   *  Cleared once a query started with it reports in (system_init, which
   *  Claude Code sends with the first prompt): until then providerSessionId
   *  is the whole conversation's, and any restart must cut it again. */
  pendingResumeAt: string | null;
  /** Current model for this session — the source of truth across stop/restart,
   *  in-app resume, and app-restart resume (persisted to the worktree manifest).
   *  Initialised from the restored/default model, updated on model switches and
   *  from the provider's system_init (normalised to a known picker id). */
  model: string | null;
  window: BrowserWindow;
  /** Buffered events for replay after renderer reload. Transient streaming
   *  events (see TRANSIENT_EVENT_TYPES in session-event-store.ts) are not kept here — the renderer
   *  skips them on replay anyway. */
  eventHistory: AgentEvent[];
  /** JSONL lines waiting to be appended to eventLogPath (see SessionEventStore). */
  logBuffer: string[];
  logBufferBytes: number;
  logFlushTimer: ReturnType<typeof setTimeout> | null;
  /** Set by closeSession/destroySession before the query is closed so the
   *  event loop's tail (status update, completion callback, memory auto-save)
   *  is skipped. The session is going away, and on destroy its worktree is
   *  about to be removed, so nothing may spawn inside it. */
  destroying: boolean;
  /** Its turn is logged as cut off already (endWithWindows): a close that
   *  still follows doesn't log it again. */
  cutOffLogged?: boolean;
  /** Last result data for completion callback */
  lastResult: { isError: boolean; totalCostUsd?: number; durationMs?: number } | null;
  /** Permission mode for the SDK query. */
  permissionMode: PermissionMode;
  /** Extra system prompt appended to the adapter's default prompt. */
  appendSystemPrompt: string | null;
  /** The size of each part of appendSystemPrompt, for the token log. */
  appendPromptSizes?: PromptPartSize[];
  /** The user's own part of it (the thread's, or the setting's), kept so
   *  the prompt can be built again when the linked projects change. */
  userAppendPrompt: string | null;
  /** It is the thread's own: a change in Settings leaves it. */
  ownAppendPrompt: boolean;
  /** The response style appendSystemPrompt asks for. */
  cavemanMode: CavemanMode;
  /** Nothing was sent since a /clear: the next message starts the conversation. */
  justCleared?: boolean;
  /** The last message that waits for an agent to go to, and whether it got
   *  one: the next waits for it, so they keep their order. */
  awaitingHandle?: Promise<boolean> | null;
  /** Which conventions (memory.conventionsDigest) appendSystemPrompt holds,
   *  and which the agent was last told in its conversation, which it follows
   *  over those: '' for none. Null: not read from the manifest yet. */
  promptConventions: string;
  /** Which the running agent's own prompt holds: appendSystemPrompt may have
   *  been built again since for its next start (takeLink). */
  runConventions: string;
  toldConventions: string | null;
  /** Said ahead of the next message, once: the project's conventions, which
   *  aren't the ones the agent was given any more. */
  conventionsNote?: { text: string; digest: string } | null;
  /** The user's other git projects when the thread opened (otherGitProjects),
   *  for the prompt. Null: this thread can't link any. */
  otherProjects: string[] | null;
  /** What the user said when its agent asked to work in one. */
  projectLinks: SessionProjectLinks;
  /** What the running agent was given: kept up to date with the thread's
   *  linked projects, so an edit in one's own folder is refused at once. */
  runConfig: AdapterConfig | null;
  /** Projects (folderKey) the running agent was given without a restart, so
   *  its prompt doesn't have them: only its conversation does. */
  takenLinks: Set<string>;
  /** Said ahead of the next message, once: a project linked or unlinked
   *  since the last one (linkChangeNote). Kept with the thread too, until a
   *  reply shows the agent has it. */
  linkNote?: string | null;
  /** The notes the last prompt carried, to say again if a Stop drops that
   *  prompt before the agent has it. */
  turnLinkNote?: string | null;
  /** The linked projects, or the project's own agent settings, changed
   *  while the agent worked: it restarts to take them once that ends. */
  restartAfterTurn?: boolean;
  /** Set while a start waits for the user to say whether to use the
   *  project's own agent settings; resolves once they have, or won't. */
  askingProjectSettings?: Promise<void>;
  /** The settings asked about without an answer (stopped, or nobody there):
   *  this thread runs without them and isn't asked again. */
  unansweredProjectSettings?: string;
  /** Fully custom system prompt — overrides the adapter's default entirely. */
  customSystemPrompt: string | null;
  /** If set, only these tools are allowed — everything else is auto-denied. */
  allowedTools: Set<string> | null;
  /** Force structured JSON output via json_schema. */
  outputFormat: { type: 'json_schema'; schema: Record<string, unknown> } | null;
  /** Sandbox settings for restricted Bash execution. */
  sandbox: Record<string, unknown> | null;
  /** Extra environment variables merged into the adapter query env. */
  extraEnv: Record<string, string> | null;
  /** Path to append-only event log on disk. */
  eventLogPath: string;
  /** User-assigned display name — shown instead of branch when set. */
  displayName: string | null;
  /** Values for the adapter's declared controls (thinking, speed, ...) keyed
   *  by control id — survive stop/restart so query restarts keep them.
   *  permissionMode lives in its own field because the session manager
   *  layers app-level behaviour (read-safe mode) on top of it. */
  controls: Record<string, string>;
  /** Set while a user-initiated in-place interrupt is settling. The resulting
   *  turn reports abort/teardown noise (e.g. "Request was aborted", in-flight
   *  tool failures); this flag lets runQuery treat that as a clean stop instead
   *  of surfacing it as an error. Cleared once the interrupt's result/throw is
   *  consumed. */
  interrupting: boolean;
  /** The run whose turn was interrupted, until that turn's result comes. It
   *  can come late, once the next message has gone (Claude Code), and isn't
   *  that message's then. An agent that reports none for it says when the
   *  next turn begins (system_init). */
  stoppedTurn?: AgentQueryHandle | null;
  /** Whether a memory auto-save is currently in progress. */
  autoSaveInProgress: boolean;
  /** Emit function for sending events to the renderer — set by createEmitter. */
  emit: Emit | null;
  /** Streamed text and thinking held to send as one event (session-stream.ts).
   *  Kept on the session, not the emitter: a stop makes a new emitter while
   *  the old run's deltas may still be held. */
  streamDeltas?: StreamDeltas;
  /** The text streamed since the main agent's last whole one, which only the
   *  window has: written to the history if its turn ends first (`logged`, see
   *  keepUnfinishedReply). */
  unfinishedReply?: { text: string; logged?: Extract<AgentEvent, { type: 'assistant_text' }> };
  /** Counter for permission request IDs; persists across stopQuery restarts
   *  but not a new ManagedSession, so the ids also carry a random part. */
  permRequestCounter: number;
  /** Guard against concurrent runQuery calls (e.g. rapid double-stop). */
  isStartingQuery: boolean;
  /** Set when a stop/restart arrives while a query is still starting up. The
   *  in-flight runQuery honours this once startup settles, so the restart isn't
   *  silently dropped by the isStartingQuery guard. */
  restartRequested: boolean;
  /** Resolves when the current runQuery() finishes initializing queryHandle.
   *  sendMessage() awaits this so messages sent right after stop aren't lost. */
  queryReady: Promise<void> | null;
  /** Resolver for queryReady — called in runQuery after queryHandle is set. */
  resolveQueryReady: (() => void) | null;
  /** Git-based checkpoint manager for rewind functionality. */
  checkpoints: Checkpoints;
  /** The conversation's folder is a git repository. Without git there are no
   *  checkpoints and no commits, so neither is attempted. */
  gitBacked: boolean;
  /** The last checkpoint capture failed. The thread is told once per run of
   *  failures (git missing, a broken repository), not on every message. */
  checkpointFailing?: boolean;
  /** The files the last checkpoint left out as git couldn't read them. The
   *  thread names each once, until it can be read again. */
  checkpointUnread?: ReadonlySet<string>;
  /** Status to go back to when a sleeping session wakes: 'running', or
   *  'starting' when its query had not reported system_init yet. */
  statusBeforeSleep: SessionStatus | null;
  /** Resolves once the agent being ended (a sleep, a stop, one that died) is
   *  gone, and for a stop once the next one is starting. A wake, another
   *  stop, a close or a destroy waits on it, so two agents never share a
   *  transcript. Never rejects. */
  agentEnding: Promise<void> | null;
  /** Resolves once an in-place interrupt has worked, or has failed and the
   *  agent is being ended instead. A prompt sent meanwhile waits on it, or it
   *  would go with that agent. */
  interruptSettled?: Promise<void>;
  /** Resolves once runQuery has killed an agent it started for a thread that
   *  was closing or being deleted. shutDown() waits on it. */
  abandonedStart: Promise<void> | null;
  /** The query whose turn is in progress: set when a message is sent or the
   *  agent starts replying, cleared on its result. Tied to the handle, so a
   *  replaced query never counts as mid-turn. Idle sleep refuses while set,
   *  rather than trusting the renderer's view alone. */
  turnHandle: AgentQueryHandle | null;
  /** Prompts already in the history (their user_message uuids) that haven't
   *  gone to the agent yet: the checkpoint capture, or an agent restarting,
   *  comes first. The thread counts as mid-turn meanwhile, as its history
   *  says it is. Each leaves once turnHandle takes over or the send gives up. */
  unsentPrompts?: Set<string>;
  /** Steers sent into the running turn that the agent hasn't read yet, by
   *  uuid (steerMessage). One joins the history as a user_message only once
   *  it is read, where it was read. `own`: Grove's own note to the agent
   *  (steerNote), which goes back to nobody when it is left unread. */
  pendingSteers?: Map<string, { text: string; sentAt: number; handle: AgentQueryHandle; own?: true }>;
  /** The run a prompt was sent to while it was in a turn already: until that
   *  turn's result it may be waiting in the agent's queue, where only ending
   *  the agent stops it (interruptQuery). */
  promptBehindTurn?: AgentQueryHandle | null;
  /** Steers given back to the renderer unread (a stop, or the agent let
   *  them go). A late read of one is still recorded, so the renderer can
   *  take it off the queue. */
  returnedSteers?: Map<string, { text: string; sentAt: number; handle: AgentQueryHandle }>;
  /** Set from a result's arrival until it is in the history (the files its
   *  turn made go first), and settles then. The turn counts as in flight
   *  meanwhile, and a close waits on it before deciding whether it ended. */
  resultLogging?: Promise<void>;
  /** Prompts sent to a resumed query's `handle` before it reported
   *  system_init. If the agent turns out not to have the conversation it
   *  resumed, they went nowhere, and the new conversation started in its
   *  place gets them. Null for a fresh query, or once the query reports in. */
  promptsBeforeInit: { handle: AgentQueryHandle; prompts: UserMessage[] } | null;
  /** MCP servers to reconnect once the turn in progress ends, if they are
   *  still down: the names, or 'all' for every server that is down. Set when
   *  a reconnect across threads finds this one mid-turn or starting up. */
  mcpReconnectsAfterTurn?: Set<string> | 'all';
  /** The last MCP reconnect queued for this session. Reconnects run one at a
   *  time, so two never work on the same server at once. */
  mcpReconnectQueue?: Promise<void>;
  /** Servers whose browser sign-in started here and that the agent finishes
   *  by itself, with when it started. */
  mcpSignInsStarted?: Map<string, number>;
  /** Spend, tool calls and time measured for the limits that pause the
   *  thread (session-limits.ts), and a limit question waiting on the user. */
  limits: SessionLimits;
  /** Watches the worktree while a turn runs, for the files it makes
   *  (turn-files.ts). Null between turns. */
  turnFiles?: TurnFiles | null;
  /** The last turn's watch stopping: settles once it has let go of the
   *  worktree, which a shutdown waits for (see endTurnFiles). */
  turnFilesStopped?: Promise<void>;
  /** The background tasks the agent says are running, by id, with their
   *  types when it says ('local_bash'): its live set (background_tasks_changed),
   *  emptied when its process starts again. Idle sleep would kill them, so it
   *  waits. Not their descriptions, which can hold a command line's secrets. */
  backgroundTasks?: Map<string, string | undefined>;
  /** The same live set as the agent sent it, descriptions included, for the
   *  renderer's history replay (turnState) only. Never logged: a
   *  description can hold a command line's secrets. */
  liveBackgroundTasks?: LiveBackgroundTask[];
  /** When the last of them ended (ms). The agent then starts a turn to report
   *  on it, and idle sleep gives it a moment to. */
  backgroundTasksEndedAt?: number;
  /** The prompts the agent has scheduled for itself and that are still to
   *  run (scheduled_prompts). They end with its process, so idle sleep waits
   *  for them. */
  scheduledPrompts?: ScheduledPrompt[];
  /** Set when the agent compacts the context, with the size it estimated
   *  after (if it gave one), and cleared by its next usage event or the next
   *  message sent. A turn that ends with it set has no newer size, so one is
   *  asked for then (`asked`: already, so it isn't asked twice). */
  compacted?: { postTokens?: number; asked?: boolean } | null;
  /** How full the context is, from the agent's latest usage event and the
   *  window its latest result named (session-context-usage.ts). Saved with
   *  the thread at each turn's end and after a compaction's count. */
  contextUsage?: ThreadContextUsage | null;
  /** The figures last saved, so an unchanged turn doesn't write them again. */
  savedContextUsage?: ThreadContextUsage | null;
  /** Why idle sleep last refused, so the log says it once, not on every ask. */
  sleepRefusal?: string | null;
  /** apiKeyVersion when its agent started. */
  keyVersion?: number;
}

export interface SessionCompletionResult {
  sessionId: string;
  isError: boolean;
  totalCostUsd?: number;
  durationMs?: number;
}
