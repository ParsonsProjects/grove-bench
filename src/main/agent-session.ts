import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { IPC } from '../shared/types.js';
import type { SaveTrouble, SessionPreview, AgentSystemInfo, SessionInfo, SessionStatus, AgentEvent, ThreadUsage, UsageRecord, UsageSummary, PermissionDecision, PermissionMode, McpServerInfo, McpAuthStartResult, McpElicitationResponse, McpServerContextCost, ProviderUsage, SessionControls, ThreadTurnState, EventHistoryPage, LinkedCheckout, CutOffReason, ThreadContextUsage, LiveBackgroundTask } from '../shared/types.js';
import { AGENT_TASK_TYPES, CONTROL_IDS, MCP_SIGN_IN_TIMEOUT_MS, isMcpServerDown, isPermissionMode, subagentParent } from '../shared/types.js';
import { userEventText } from '../shared/prompt-text.js';
import { openCutOff } from '../shared/cut-off.js';
import { errorMessage } from '../shared/error-message.js';
import { applyRateLimit } from '../shared/usage.js';
import { listProjects, loadConversationsToDelete, loadUsageSnapshot, saveUsageSnapshot, type DeletedThread } from './app-state.js';
import { DeletedConversations } from './deleted-conversations.js';
import { agentAfter, sessionToReturnTo, withoutCutSessions, withoutSession } from './agent-conversation.js';
import { answering, canReadThread, clearedHistory, eventsSinceAgentChange, gaveUpTranscript, handoffNote, instructionsDue, lastAgentChange, pendingHandoff, readThread } from './agent-handoff.js';
import { isSlashCommand } from '../shared/slash-command.js';
import { attachmentsFolder, imagePath, pruneAttachments, removeAttachments, saveFiles, saveImages, storeMadeFiles, storeToolImages } from './attachments.js';
import { TurnFiles } from './turn-files.js';
import { toolViewOf } from '../shared/tool-view.js';
import { logger } from './logger.js';
import { freezeLog } from './freeze-log.js';
import { perfSteps } from './perf-steps.js';
import { perfLine } from './perf-log.js';
import { worktreeManager } from './worktree-manager.js';
import * as settings from './settings.js';
import * as memory from './memory.js';
import { memoryOperationsFor } from './memory-operations.js';
import * as memoryAutosave from './memory-autosave.js';
import * as memoryCompact from './memory-compact.js';
import * as followUps from './follow-ups.js';
import { adapterRegistry } from './adapters/index.js';
import { isClaudeAccountId, removedAccountMessage } from './adapters/claude-accounts.js';
import { removedAgentMessage } from './adapters/acp/agent-ids.js';
import { goneAgentName } from '../shared/acp-agents.js';
import type { AdapterConfig, AgentAdapter, AgentQueryHandle, LinkedFolder, MemoryOperations, ProjectRuns, UserMessage } from './adapters/types.js';
import { projectName } from '../shared/project-name.js';
import { savedPermissionMode } from '../shared/project-settings.js';
import { oneLine } from '../shared/plain-text.js';
import { checkProjectSettings, forgetProjectAnswers, projectSettingsQuestion, saveProjectAnswer } from './project-trust.js';
import { audioSentInline, inlineAudioType } from './adapters/file-attachments.js';
import { PromptUnsentError, ResumeNotFoundError } from './adapters/types.js';
import { hasPendingPrompt, lastScheduledPrompts, resumedPrompts } from './adapters/claude-schedules.js';
import { lastRunningCost, lastRunningModels, lastRunningTokens } from './adapters/running-cost.js';
import { getGitIdentity } from './git.js';
import { capToolResult, findRewindForkPoint, isAuthFailure, lastTurnUuid } from './agent-utils.js';
import { apiKeyVersion, hasApiKey, isApiKeyRejected, markApiKeyRejected } from './credentials.js';
import { CheckpointManager, someOf } from './checkpoints.js';
import type { EventSearchHit, EventSearchOptions } from './event-search.js';
import { noGitCheckpoints } from './no-git-checkpoints.js';
import { within } from './within.js';
import { previewManager } from './preview.js';
import { SETUP_QUIT } from './session-types.js';
import type { Emit, ManagedSession, SessionCompletionResult } from './session-types.js';
import { SessionEventStore, whenReadable, TRANSIENT_EVENT_TYPES, eventLogPath, getEventsDir } from './session-event-store.js';
import { UsageLedger, eventLogSources, recordOf, summarize, usageLedgerPath, type ThreadLabel } from './usage-ledger.js';
import { finishesReply, lastSystemInit, systemInfoOf } from '../shared/live-events.js';
import { StreamDeltas, isStreamDelta } from './session-stream.js';
import {
  requestPermission, respondToPermission as answerPermission, answerWithFiles, denyPendingPermissions,
  awaitElicitation, respondToElicitation as answerElicitation, cancelElicitations,
} from './session-permissions.js';
import { missingSkill, missingSkillWarning, SessionSkills } from './session-skills.js';
import { SessionPromptSuggestions } from './session-prompt-suggestions.js';
import {
  addSpend, backgroundAgents, beforeToolUse, cancelLimit, limitsFromHistory, promptSent, respondToLimit as answerLimit,
  savedThreadLimits, toolCallSeen, turnActive, turnElapsedMs, turnEnded, turnStopped, whileAsleep, whileWaiting,
  type LimitDecision, type LimitGateContext, type SavedThreadLimits,
} from './session-limits.js';
import { nextContextUsage, sameContextUsage } from './session-context-usage.js';
import { contextBreakdownLines, promptPartSizes } from './token-usage-log.js';
import {
  readSafeWarning, readSafeSandbox, hasSandboxWarning, startingPermissionMode, restoredPermissionMode,
  initialControls, normalizeModelId, appendedSystemPromptParts, joinAppendedPrompt, linkChangeNote, setupNote,
} from './session-config.js';
import { agentFolders, linkedProjectNotes, threadProjects } from './linked-projects.js';
import { gitRepoOf, hasCommits, inOtherCheckout, inTempFolder } from './git-repo-of.js';
import { closeLinking, folderKey, isLinking, linkProject, linksUnderway, otherGitProjects, stopAllLinking, stopLinking, type MadeLink } from './link-project.js';
import { SessionProjectLinks, type ProjectLinksHost } from './session-project-links.js';

// SDK teardown rejections (a query closed with control responses in flight)
// are filtered in crash-handling.ts, which owns the process-wide handler.

// The agent SDK registers a global process 'exit' handler per query() to
// SIGTERM its child process on shutdown, but never removes it when the query
// closes — so each session/restart leaks one listener.  They are harmless
// (the child is already dead by then), but accumulate past Node's default
// limit of 10 and trigger a MaxListenersExceededWarning.  Raise the cap so the
// warning doesn't fire under normal multi-session use.
process.setMaxListeners(50);

/** The error event for an agent that failed to run: the adapter's sign-in
 *  help when the failure reads as a sign-in problem, else the error itself. */
function failureEvent(adapter: AgentAdapter, detail: string): AgentEvent {
  return isAuthFailure(detail)
    ? { type: 'error', message: adapter.authErrorMessage, auth: true }
    : { type: 'error', message: detail };
}

/** What an agent run can throw: a process failure adds its stderr (or its
 *  cause's) and exit code to the message. */
type RunError = {
  message?: string;
  stderr?: string;
  cause?: { stderr?: string };
  exitCode?: number | string;
  code?: number | string;
};

/** How long endWithWindows goes on writing logs of threads that weren't
 *  working. Windows gives an app about 5 s before it calls it unresponsive. */
const SESSION_END_WRITE_MS = 2_000;

/** How long a quit goes on trying to write what closed threads' logs lack. */
const QUIT_WRITE_MS = 2_000;

/** Said when a running agent goes into Read-safe mode. */
const READ_SAFE_BEFORE_RESTART = 'Read-safe mode on: read-only tool calls run without asking. The sandbox only applies once the agent restarts, and may not start at all on this machine.';

/** A steer's uuid, as the renderer makes it (crypto.randomUUID). */
const WINDOW_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `session` is in a turn: from the prompt's user_message (still on
 *  its way to the agent, see unsentPrompts) or the agent starting to reply,
 *  until the turn's result is in the history (see resultLogging). So the
 *  history and this agree at every point. An agent still starting up isn't,
 *  until a prompt goes to it. */
function turnInFlight(session: ManagedSession): boolean {
  if (session.unsentPrompts?.size || session.resultLogging) return true;
  return !!session.turnHandle && session.turnHandle === session.queryHandle;
}

/** Whether `event`, of the main agent or the thread, comes after the end of
 *  the reply being streamed, though it wasn't sent whole. A message sent into
 *  a turn that runs on doesn't. */
function endsReply(session: ManagedSession, event: AgentEvent): boolean {
  switch (event.type) {
    // One overtaken is of a turn whose message after it did that already.
    case 'result':
      return !event.overtaken;
    case 'process_exit': case 'turn_cut_off': case 'files_made': case 'agent_changed': case 'assistant_tool_use':
      return true;
    case 'user_message':
      return !event.steer && !!session.stoppedTurn;
    default:
      return false;
  }
}

/** The background agents still running for `session` (subagents, workflows),
 *  by task id. Not its background shells and monitors: a dev server never
 *  ends. */
function runningAgents(session: ManagedSession): string[] {
  if (!session.queryHandle || session.agentEnded) return [];
  return [...session.backgroundTasks ?? []].filter(([, type]) => !!type && AGENT_TASK_TYPES.has(type)).map(([id]) => id);
}

/** Throw while `session`'s background agents run: they would keep editing
 *  files that are being put back, and what they do isn't undone with them. */
function refuseWhileAgentsRun(session: ManagedSession): void {
  if (runningAgents(session).length === 0) return;
  throw new Error("This thread's background agents are still working. Wait for them to finish or stop them, then try again.");
}

/** Whether `session` is working: in a turn, or with a background agent still
 *  running after one. Stopping its agent, or changing its files or branch,
 *  would cut that work off. The renderer's is threadWorking. */
function working(session: ManagedSession): boolean {
  return turnInFlight(session) || runningAgents(session).length > 0;
}

/** Take `tasks` as all the background tasks the agent has running. */
function setBackgroundTasks(session: ManagedSession, tasks: LiveBackgroundTask[]): void {
  session.backgroundTasks = new Map(tasks.map((t) => [t.taskId, t.taskType]));
  session.liveBackgroundTasks = tasks;
  backgroundAgents(session.limits, runningAgents(session).length > 0);
}

/** What `session`'s agent has in the background, each in a few words, and by
 *  task id where it is a task: what goes when its process is ended. Not the
 *  prompts it gets back with the conversation (resumedPrompts). */
function inBackground(session: ManagedSession): { taskId?: string; what: string }[] {
  if (!session.queryHandle || session.agentEnded) return [];
  const kinds: Record<string, string> = { local_agent: 'subagent', local_workflow: 'workflow', remote_agent: 'remote agent', local_bash: 'shell', monitor_mcp: 'monitor', monitor_ws: 'monitor' };
  const tasks = (session.liveBackgroundTasks ?? []).filter((t) => !t.observerOwned).map((t) => {
    const kind = t.shellKind === 'monitor' ? 'monitor' : kinds[t.taskType ?? ''] ?? 'task';
    return { taskId: t.taskId, what: t.description ? `${kind} "${oneLine(t.description, 80)}"` : kind };
  });
  const prompts = (session.scheduledPrompts ?? []).filter((p) => p.untilExit && hasPendingPrompt([p])).length;
  return prompts > 0 ? [...tasks, { what: `${prompts} ${prompts > 1 ? 'prompts' : 'prompt'} it had scheduled` }] : tasks;
}

/** The offers to bring files back (Bring them back) among `events`: what a
 *  cut in the history keeps. */
const keptFileOffers = (events: readonly AgentEvent[]) => events.filter((e) => e.type === 'files_kept');

/** Whether a user message is still in the thread. Only then can a rewind to
 *  its checkpoint take the thread back too; otherwise just its files can be
 *  restored. rewindFiles and listCheckpoints both decide by this. */
function messageInThread(session: ManagedSession, uuid: string): boolean {
  return session.eventHistory.some((e) => e.type === 'user_message' && e.uuid === uuid);
}

/** How long a Stop that ends the agent waits to hear what the turn had cost. */
const STOP_USAGE_WAIT_MS = 100;

/** How long idle sleep waits once a thread's last background task has ended,
 *  for the agent to start its turn about it. */
const TASKS_ENDED_HOLD_MS = 30_000;

/** Why idle sleep must leave `session` awake for now, or null when it can
 *  sleep. Checked here rather than trusting the renderer's view alone. */
function sleepRefusal(session: ManagedSession): string | null {
  if (session.status !== 'running' && session.status !== 'starting') return `status is ${session.status}`;
  if (!session.queryHandle || session.isStartingQuery) return 'its agent is starting';
  if (turnInFlight(session)) return 'mid-turn';
  if (session.pendingPermissions.size > 0) return 'waiting on a permission';
  if (session.pendingElicitations.size > 0) return 'waiting on an MCP server question';
  if (session.limits.pending) return 'waiting on a limit question';
  // Their count and types only: this goes to the app log, and a task's
  // description is its command line, secrets and all (OPENAI_API_KEY=sk-...).
  const tasks = session.backgroundTasks;
  if (tasks && tasks.size > 0) {
    const types = [...new Set(tasks.values())].filter((t): t is string => !!t && /^\w{1,40}$/.test(t));
    return `${tasks.size} background task${tasks.size > 1 ? 's' : ''} running${types.length > 0 ? ` (${types.join(', ')})` : ''}`;
  }
  if (session.backgroundTasksEndedAt !== undefined && Date.now() - session.backgroundTasksEndedAt < TASKS_ENDED_HOLD_MS) return 'a background task has only just ended';
  if (hasPendingPrompt(session.scheduledPrompts)) return 'the agent has a prompt scheduled';
  return null;
}

/** Whether the thread's history may still show background tasks running: a
 *  task started, or a task list that wasn't empty, since the last empty
 *  list. The renderer builds its list from these events. */
function historyShowsBackgroundTasks(history: AgentEvent[]): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e.type === 'task_started') return true;
    if (e.type === 'background_tasks_changed') return e.tasks.length > 0;
  }
  return false;
}

/** What a switch from one agent to another leaves in the thread. `left`: the
 *  old agent's own session. `returned`: the new one goes back to its own. */
function switchEvents(
  from: { id: string; displayName: string }, to: AgentAdapter, transcript: boolean, left: { fromSession?: string; fromModel?: string }, returned: boolean,
): AgentEvent[] {
  const names = `from ${from.displayName} to ${to.displayName}`;
  return [
    {
      type: 'agent_changed', from: from.id, to: to.id, fromName: from.displayName, toName: to.displayName, transcript, tracked: true,
      ...left,
      ...(returned && { returned: true as const }),
    },
    returned
      ? {
          type: 'status',
          message: transcript
            ? `Switched back ${names}. It carries on from where it left off, and gets what it missed with your next message that isn't a slash command.`
            : `Switched back ${names}. It carries on from where it left off, without what was said since.`,
        }
      : {
          // A rewind must not fork into the old agent's session.
          type: 'status',
          newConversation: true,
          message: transcript
            ? `Switched ${names}. It gets a transcript of this thread with your next message that isn't a slash command.`
            : `Switched ${names}. It starts without the thread so far, which stays above.`,
        },
  ];
}

/** What an agent has before it has said anything. */
const NO_SYSTEM_INFO: AgentSystemInfo = { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [] };

/** The thread's linked worktrees, by project name. */
function linkedFolders(session: ManagedSession): LinkedFolder[] {
  return session.linked.map((l) => ({ path: l.path, name: projectName(l.repoPath, threadProjects(session)) }));
}

/** The user's other projects the thread's prompt lists: those it doesn't
 *  work in. Null when it can link none. */
function unlinkedProjects(others: readonly string[] | null, linked: readonly LinkedCheckout[]): string[] | null {
  if (!others) return null;
  const has = new Set(linked.map((l) => folderKey(l.repoPath)));
  return others.filter((repo) => !has.has(folderKey(repo)));
}

/** Whether `what` of the manifest's settingUp is the project at `repoPath`.
 *  Ones noted before were by name. */
const isSetUpOf = (what: string, repoPath: string): boolean =>
  (path.isAbsolute(what) ? folderKey(what) === folderKey(repoPath) : what === path.basename(repoPath));

/** What an agent is given of the folders outside the thread's own. */
function folderConfig(session: ManagedSession): Pick<AdapterConfig, 'additionalDirectories' | 'linkedWorktrees' | 'folderNames' | 'protectedEditRoots'> {
  return {
    ...agentFolders(session.worktreePath, settings.getSettings().workingDirectories, session.linked),
    linkedWorktrees: session.linked.map((l) => l.path),
    folderNames: Object.fromEntries(session.linked.map((l) => [path.resolve(l.path), projectName(l.repoPath, threadProjects(session))])),
  };
}

/** The start in flight has ended: let sends waiting for its query handle go
 *  (see awaitQueryHandle), and shutDown(). */
function settleQueryReady(session: ManagedSession): void {
  session.resolveQueryReady?.();
  session.resolveQueryReady = null;
  session.queryReady = null;
}

/** Kill the agent's process tree while it is still running. Once it exits,
 *  whatever it left running can no longer be traced back to it. The agent
 *  host that runs it kills it (killProcessTree), so an agent that has only
 *  just launched, whose pid the host hasn't reported yet, is killed too.
 *  Never throws: a kill that failed is logged, and the close goes on. */
async function killAgentTree(handle: AgentQueryHandle, id: string): Promise<void> {
  if (!handle.killProcessTree) return;
  try {
    const pid = await handle.killProcessTree();
    if (pid !== undefined) logger.info(`Killed agent process tree for ${id}: pid=${pid}`);
  } catch (e) {
    logger.warn(`Couldn't kill the agent process tree for ${id}:`, e);
  }
}

/** What an agent whose conversation may hold an older note on the project's
 *  conventions was told: like none of them, so its next message says what they
 *  are now. */
const UNSURE_CONVENTIONS = 'unsure';

/** Said in a thread whose setup Grove Bench stopped in. `unlinked`: the other
 *  projects it was to work in and doesn't yet. */
const setupCutOff = (unlinked: string[]): string =>
  'Grove Bench closed while this thread was being set up, so its worktree may lack copied files, submodules, dependencies or what its setup command does.'
  + (unlinked.length > 0 ? ` It doesn't work in ${unlinked.join(', ')} yet: to add ${unlinked.length > 1 ? 'them' : 'it'}, open the thread, click the project's name beside its title and pick Add a project…` : '');

/** The same for a project that was being added to one. */
const linkCutOff = (project: string): string =>
  `Grove Bench closed while ${project} was being added to this thread, so its worktree may lack copied files, dependencies or its setup command's work.`;

class AgentSessionManager {
  /** How long destroySession waits once the agent is stopped, so Windows
   *  releases the files its processes held before the worktree is removed.
   *  Tests set it to 0. */
  handleReleaseMs = 500;
  /** A starting agent is asked for its MCP servers and commands this often,
   *  and at most this many times, while one of its servers is still
   *  connecting (see reportOnStart): 30 s in all. Tests change both. */
  mcpStartPollMs = 2_000;
  mcpStartPolls = 15;
  /** How long a close or delete waits for an agent that is still starting.
   *  Tests shorten it. */
  agentStartWaitMs = 10_000;
  /** How long a restart held for background agents gives the agent to start
   *  a turn on what they found. Tests shorten it. */
  reportWaitMs = 30_000;
  private sessions = new Map<string, ManagedSession>();
  private completionCallbacks = new Map<string, (result: SessionCompletionResult) => void>();
  /** Session setups (worktree, dependency install, adapter start) still in
   *  flight, keyed by the id the renderer already holds. The renderer opens
   *  the pane and its input the moment it has an id, so sendMessage() waits
   *  on these instead of bouncing a prompt typed before the session exists. */
  private pendingSetups = new Map<string, Promise<void>>();
  /** The same, but for a thread opened again after a close that waits for its
   *  setup (trackReopen): that setup, and not the reopening, which waits for
   *  the close itself. */
  private setupSteps = new Map<string, Promise<void>>();
  /** Cancels a setup in setupSteps, for setups that can stop part-way: a new
   *  thread's (a resume is only a moment). */
  private pendingSetupAborts = new Map<string, AbortController>();
  /** Tells such a setup that its thread was closed: it still goes on to its
   *  end, but without what can take long (the setup command). */
  private pendingSetupCloses = new Map<string, AbortController>();
  /** closeAll() is running: no agent starts. */
  private quitting = false;
  /** Sessions closeSession() is still shutting down, keyed by id. They are
   *  already out of `sessions`; reopening or destroying one waits on this. */
  private closing = new Map<string, Promise<void>>();
  /** The last closeSession() of a thread still being set up, keyed by id,
   *  until that setup has ended and its agent is gone. Opening the thread
   *  again waits on this. */
  private closesWaiting = new Map<string, Promise<void>>();
  private eventListeners = new Map<string, ((event: AgentEvent) => void)[]>();

  private events = new SessionEventStore();
  /** Threads can't be saved right now (SessionEventStore.onSaveTrouble). */
  saveTrouble: SaveTrouble | null = null;
  onSaveTroubleChanged: (() => void) | null = null;

  constructor() {
    this.events.onSaveTrouble = (trouble) => {
      this.saveTrouble = trouble;
      this.onSaveTroubleChanged?.();
    };
  }

  /** Every turn's usage, across threads, for the Usage dialog. */
  private usage = new UsageLedger(usageLedgerPath, async () => eventLogSources(getEventsDir(), new Map([
    ...Object.entries(loadConversationsToDelete()),
    ...await worktreeManager.threadLabels(),
  ])));
  private deletedConversations = new DeletedConversations(this.usage, this.events, () => worktreeManager.threadLabels());
  private skills = new SessionSkills();
  private promptSuggestions = new SessionPromptSuggestions();

  /** Worktree path for a managed session, if it exists. */
  getWorktreePath(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.worktreePath ?? null;
  }

  /** Adapter for a managed session, if it exists (used by IPC to route
   *  provider-specific operations like skill discovery). */
  getSessionAdapter(sessionId: string): AgentAdapter | null {
    return this.sessions.get(sessionId)?.adapter ?? null;
  }

  /** Mine the project's conversations for skill suggestions (see SessionSkills). */
  analyzeSkillSuggestionsForRepo(repoPath: string) {
    return this.skills.analyzeRepo(repoPath);
  }

  /** Create an emit function bound to a session — buffers events and persists them to JSONL on disk. */
  private createEmitter(session: ManagedSession): Emit {
    const streamDeltas = session.streamDeltas ??= new StreamDeltas((delta) => this.deliver(session, delta));
    const emit = (event: AgentEvent) => {
      // Counted for the freeze log, which names how many a stall handled.
      freezeLog.noteAgentEvent();

      // Streamed text and thinking go out merged, a few times a frame at most
      // (session-stream.ts). Anything else sends them first, keeping order.
      if (isStreamDelta(event)) {
        streamDeltas.add(event);
        if (event.type === 'partial_text') (session.unfinishedReply ??= { text: '' }).text += event.text;
        return;
      }
      streamDeltas.flush();
      if (subagentParent(event) === undefined) {
        if (endsReply(session, event)) this.keepUnfinishedReply(session);
        if (event.type === 'assistant_text' && this.finishReply(session, event)) return;
      }

      // The provider refused the credentials. A saved key is used instead of
      // any other sign-in, so when one is saved it is the bad one: flag it so
      // new conversations ask for another. Unless it was changed since this
      // agent started, which still has the old one.
      if (event.type === 'error' && event.keyRejected && session.keyVersion === apiKeyVersion(session.adapter.id)) markApiKeyRejected(session.adapter.id);

      // Streaming deltas and activity ticks are only useful live: the renderer
      // drops them on replay, search ignores them, and memory extraction never
      // reads them. Keeping them would grow eventHistory and the JSONL log by
      // one entry per token.
      if (!TRANSIENT_EVENT_TYPES.has(event.type)) {
        this.events.append(session, event);
      }

      // What the context meter shows, which the history doesn't keep. A new
      // conversation starts empty: the old figures would say it is full.
      if (event.type === 'usage' || event.type === 'result') this.noteContextUsage(session, event);
      else if ((event.type === 'status' && event.newConversation) || (event.type === 'agent_changed' && event.returned)) this.resetContextUsage(session);

      this.deliver(session, event, TRANSIENT_EVENT_TYPES.has(event.type) ? undefined : session.eventHistory.length - 1);
    };
    session.emit = emit;
    return emit;
  }

  /** The turn is over, or the reply is, and the agent never sent the whole of
   *  what it streamed: write it to the history as far as it got, or it would
   *  be gone when the thread is opened again. */
  private keepUnfinishedReply(session: ManagedSession): void {
    const reply = session.unfinishedReply;
    if (!reply?.text) return;
    this.flushStream(session);
    const { text } = reply;
    reply.text = '';
    if (!text.trim()) return;
    reply.logged = { type: 'assistant_text', text, uuid: '', unfinished: true };
    this.events.append(session, reply.logged);
    this.deliver(session, reply.logged, session.eventHistory.length - 1);
  }

  /** The agent sent a whole text. When it is one the history has unfinished,
   *  it goes in its place, and this is true. */
  private finishReply(session: ManagedSession, whole: Extract<AgentEvent, { type: 'assistant_text' }>): boolean {
    const { text, logged } = session.unfinishedReply ?? {};
    session.unfinishedReply = undefined;
    // With what was streamed since: another reply can start the same.
    if (!logged || !finishesReply(whole.text, logged.text + text)) return false;
    const at = session.eventHistory.lastIndexOf(logged);
    if (at === -1) return false;
    void this.events.replace(session, session.eventHistory.with(at, whole));
    this.deliver(session, whole, at);
    return true;
  }

  /** Agent runs that started a new conversation (no resume) and have not
   *  had their context breakdown logged yet. A resumed run's first turn
   *  holds the whole earlier conversation, which says nothing about the
   *  fixed cost. */
  private freshRuns = new WeakSet<AgentQueryHandle>();
  /** Runs stopQuery ended: their agent going is neither an error nor the end
   *  of the thread. Kept per run, so it says nothing about the next one. */
  private stoppedRuns = new WeakSet<AgentQueryHandle>();

  /** Write what the thread's context holds, part by part, to the app log
   *  (token-usage-log.ts), so where its fixed cost goes can be seen. One
   *  call a line: the log tags only a message's first line. */
  private async logContextBreakdown(session: ManagedSession, handle: AgentQueryHandle): Promise<void> {
    try {
      const breakdown = await handle.getContextBreakdown!();
      for (const line of contextBreakdownLines(session.id, breakdown, session.appendPromptSizes ?? [])) logger.info(line);
    } catch (err) {
      // A run closed meanwhile rejects the call: nothing to log.
      if (session.queryHandle === handle) logger.warn(`[token-usage] could not read the context of ${session.id}:`, err);
    }
  }

  /** Keep the context meter's figures (session-context-usage.ts) as the
   *  agent reports them, and save them with the thread when its turn ends
   *  or a compaction's count comes (no reply follows that one). Not on every
   *  reply: a turn has dozens. */
  private noteContextUsage(session: ManagedSession, event: Extract<AgentEvent, { type: 'usage' | 'result' }>): void {
    session.contextUsage = nextContextUsage(session.contextUsage ?? null, event, session.model);
    if (event.type === 'result' || event.noCacheSplit) void this.saveContextUsage(session);
  }

  /** Save the thread's context figures unless they are what was saved last.
   *  Settles once written, and never rejects. */
  private saveContextUsage(session: ManagedSession): Promise<void> {
    const usage = session.contextUsage ?? null;
    if (!usage || sameContextUsage(usage, session.savedContextUsage)) return Promise.resolve();
    session.savedContextUsage = usage;
    return worktreeManager.saveContextUsage(session.id, usage).catch((e: unknown) => {
      logger.warn(`Failed to save the context usage of ${session.id}:`, e);
    });
  }

  /** Forget the thread's context figures, here and in what is saved: its
   *  agent starts a new conversation, or its history was cleared. */
  private resetContextUsage(session: ManagedSession): void {
    session.contextUsage = null;
    session.savedContextUsage = null;
    worktreeManager.saveContextUsage(session.id, null).catch((e: unknown) => {
      logger.warn(`Failed to clear the context usage of ${session.id}:`, e);
    });
  }

  /** Start from the figures saved with the thread, so the context window
   *  they carry isn't lost and a save before the first result keeps it.
   *  Only while the agent has said nothing: its own figures, or a reset,
   *  are newer. */
  private async seedContextUsage(session: ManagedSession): Promise<void> {
    let saved: ThreadContextUsage | undefined;
    try {
      saved = await worktreeManager.getContextUsage(session.id);
    } catch (e) {
      logger.warn(`Could not read the saved context usage of ${session.id}:`, e);
      return;
    }
    if (session.contextUsage !== undefined) return;
    session.contextUsage = saved ?? null;
    session.savedContextUsage = saved ?? null;
  }

  /** How full a thread's context was at its latest reply: an open thread's
   *  as its agent last said (null after a reset), else as last saved. Null
   *  when there is none. */
  async contextUsage(id: string): Promise<ThreadContextUsage | null> {
    const live = this.sessions.get(id)?.contextUsage;
    if (live !== undefined) return live;
    try {
      return (await worktreeManager.getContextUsage(id)) ?? null;
    } catch (e) {
      logger.warn(`Could not read the saved context usage of ${id}:`, e);
      return null;
    }
  }

  /** Pass an event to the session's listeners and its window, with its index
   *  in the history when it is kept there. */
  private deliver(session: ManagedSession, event: AgentEvent, index?: number): void {
    const { id } = session;
    // Notify registered listeners (used for progress events)
    const listeners = this.eventListeners.get(id);
    if (listeners) {
      for (const cb of listeners) {
        try { cb(event); } catch { /* non-fatal */ }
      }
    }

    const w = session.window;
    if (!w.isDestroyed()) {
      w.webContents.send(`${IPC.AGENT_EVENT}:${id}`, event, ...(index === undefined ? [] : [index]));
    }
  }

  /** Send the streamed text and thinking a session still holds. The session's
   *  next event does it anyway, and sendStatus before a status; this is for
   *  the ways a run ends that may send nothing more. */
  private flushStream(session: ManagedSession): void {
    session.streamDeltas?.flush();
  }

  /** Tell the window a session's status. Every status goes through here: it
   *  has its own channel rather than going through emit, so the streamed text
   *  and thinking the session still holds go first, or it would overtake them. */
  private sendStatus(session: ManagedSession, status: SessionStatus): void {
    this.flushStream(session);
    if (!session.window.isDestroyed()) {
      session.window.webContents.send(IPC.SESSION_STATUS, session.id, status);
    }
  }

  async createSession(opts: {
    id: string;
    branch: string;
    cwd: string;
    repoPath: string;
    window: BrowserWindow;
    resumeSessionId?: string;
    /** Where to cut that session: the thread was rewound, and closed before
     *  its next prompt. */
    resumeAt?: string;
    permissionMode?: PermissionMode;
    /** The mode the thread was in when last saved, when it is reopened. */
    savedMode?: PermissionMode;
    appendSystemPrompt?: string | null;
    customSystemPrompt?: string | null;
    allowedTools?: string[] | null;
    outputFormat?: { type: 'json_schema'; schema: Record<string, unknown> } | null;
    sandbox?: Record<string, unknown> | null;
    extraEnv?: Record<string, string> | null;
    adapterType?: string;
    /** Model to run this session with. Falls back to the default when omitted. */
    model?: string | null;
    /** Starting control values (effort, thinking, …) chosen for this
     *  conversation. Laid over the saved defaults; a value the model doesn't
     *  offer is ignored. */
    controls?: Record<string, string> | null;
    /** Runs in a folder without git (the worktree entry's `noGit`): no
     *  checkpoints and no commit identity. */
    noGit?: boolean;
    /** Hands over events already shown while the conversation was being set
     *  up ("Creating worktree…"), to start its history with. Called once, in
     *  the same tick the session becomes visible, so the caller can drop its
     *  own copy then and a history read never sees them twice. */
    adoptSetupEvents?: () => AgentEvent[];
    /** The thread's spend and spend allowance when last saved (worktree manifest). */
    savedLimits?: SavedThreadLimits;
    /** Other projects' worktrees the thread also works in. */
    linked?: LinkedCheckout[];
  }): Promise<SessionInfo> {
    const { id, branch, cwd, repoPath, window: win } = opts;

    // Reopened while still closing: let the old agent process finish shutting
    // down before a new one resumes the same transcript.
    await this.closing.get(id);
    if (this.quitting) throw SETUP_QUIT;

    // Look up the adapter (fall back to the registry default)
    const adapterType = opts.adapterType ?? adapterRegistry.getDefault().id;
    const adapter = adapterRegistry.get(adapterType);
    if (!adapter) {
      throw new Error(isClaudeAccountId(adapterType) ? removedAccountMessage(adapterType) : removedAgentMessage(adapterType));
    }
    // Record the agent so a restart resumes this conversation on it and its
    // background tasks (memory notes, commit messages) use it.
    worktreeManager.saveAdapterType(id, adapterType).catch((e) => {
      logger.warn(`Failed to record agent for ${id}:`, e);
    });

    const abortController = new AbortController();

    // Apply settings defaults for values not explicitly provided
    const appSettings = settings.getSettings();
    const initialModel = opts.model ?? (appSettings.defaultModels?.[adapter.id] || adapter.getModels()[0]?.id || null);
    // The saved default mode is the project's, else the agent's.
    const defaultMode = savedPermissionMode(appSettings, repoPath, adapter.id);
    const effectivePermissionMode = startingPermissionMode(
      adapter, initialModel, opts.permissionMode ?? restoredPermissionMode(opts.savedMode, defaultMode), defaultMode,
    );
    this.saveMode(id, effectivePermissionMode);
    // Archive expired thread notes first, so the memory index never lists them.
    memoryAutosave.deleteEmptyNotes(repoPath);
    memoryCompact.expireSessionNotes(repoPath);
    // Path rules, linked projects, project memory, caveman mode and the
    // user's own addition.
    const otherProjects = await otherGitProjects(id).catch((e: unknown) => {
      logger.warn(`Couldn't list the projects ${id} could also work in:`, e);
      return null;
    });
    // A project added or removed that its agent wasn't told of before the
    // thread was closed.
    const linkNote = await worktreeManager.getLinkNote(id).catch((e: unknown) => {
      logger.warn(`Couldn't read what ${id}'s agent is to be told of its projects:`, e);
      return undefined;
    });
    const refusedProjects = await worktreeManager.getRefusedProjects(id).catch((e: unknown) => {
      logger.warn(`Couldn't read which projects ${id} is kept out of:`, e);
      return [];
    });
    // Setup nothing finished: Grove Bench crashed or was killed during it. Not
    // that of a project still being added, as when only the agent died.
    const beingAdded = linksUnderway().filter((l) => l.threadId === id).map((l) => l.project);
    const cutOffSetup = opts.adoptSetupEvents ? [] : (await worktreeManager.getSettingUp(id).catch((e: unknown) => {
      logger.warn(`Couldn't read whether ${id} was set up:`, e);
      return [];
    })).filter((what) => !beingAdded.some((repo) => isSetUpOf(what, repo)));
    const userAppendPrompt = opts.appendSystemPrompt ?? (appSettings.defaultSystemPromptAppend || null);
    const appendParts = appendedSystemPromptParts({
      threadId: id,
      cwd,
      repoPath,
      userAppend: userAppendPrompt,
      cavemanMode: appSettings.cavemanMode,
      linked: linkedProjectNotes(opts.linked ?? [], adapter.capabilities.additionalDirectoryInstructions === true, threadProjects(opts)),
      otherProjects: unlinkedProjects(otherProjects, opts.linked ?? []),
    });
    const effectiveAppendPrompt = joinAppendedPrompt(appendParts);
    const promptConventions = memory.conventionsDigest(repoPath) ?? UNSURE_CONVENTIONS;

    // Ensure memory directory exists for this repo
    memory.ensureRepoMemory(repoPath);

    // A folder project isn't a git repository: no checkpoints, no commits.
    const gitBacked = !opts.noGit;

    // Put in its place, a live agent would go on in the same folder with
    // nothing left to stop it.
    const refuseSecond = () => { if (this.sessions.has(id)) throw new Error('This thread has an agent already.'); };
    refuseSecond();

    // The log a stopped thread's pane already read, if still cached. The
    // store keeps no copy from now on: the session's own history is read.
    // One that can't be read stops here: the thread doesn't start without it.
    const eventHistory = await whenReadable(() => this.events.startLive(id));
    // Another may have started during that wait.
    refuseSecond();

    const session: ManagedSession = {
      id,
      branch,
      worktreePath: cwd,
      linked: opts.linked ?? [],
      otherProjects,
      projectLinks: new SessionProjectLinks(eventHistory, refusedProjects, (repoPaths) => {
        worktreeManager.saveRefusedProjects(id, repoPaths).catch((e) => logger.warn(`Failed to save which projects ${id} is kept out of:`, e));
      }),
      runConfig: null,
      takenLinks: new Set(),
      linkNote,
      repoPath,
      status: 'starting',
      agentType: adapterType,
      createdAt: Date.now(),
      adapter,
      queryHandle: null,
      // Its last report, so a pane shows what it had until it says more.
      systemInfo: (() => { const init = lastSystemInit(eventsSinceAgentChange(eventHistory)); return init ? systemInfoOf(init) : null; })(),
      systemInfoReportedBy: null,
      abortController,
      pendingPermissions: new Map(),
      pendingElicitations: new Map(),
      alwaysAllowedTools: new Set(),
      memorySeen: new Map(),
      providerSessionId: opts.resumeSessionId || null,
      pendingResumeAt: (opts.resumeSessionId && opts.resumeAt) || null,
      model: initialModel,
      window: win,
      eventHistory,
      logBuffer: [],
      logBufferBytes: 0,
      logFlushTimer: null,
      destroying: false,
      lastResult: null,
      permissionMode: effectivePermissionMode,
      appendSystemPrompt: effectiveAppendPrompt,
      appendPromptSizes: promptPartSizes(appendParts),
      promptConventions,
      runConventions: promptConventions,
      toldConventions: opts.resumeSessionId ? null : '',
      userAppendPrompt,
      ownAppendPrompt: opts.appendSystemPrompt != null,
      cavemanMode: appSettings.cavemanMode,
      customSystemPrompt: opts.customSystemPrompt ?? null,
      allowedTools: opts.allowedTools ? new Set(opts.allowedTools) : null,
      outputFormat: opts.outputFormat ?? null,
      sandbox: opts.sandbox ?? null,
      extraEnv: opts.extraEnv ?? null,
      eventLogPath: eventLogPath(id),
      displayName: null,
      controls: initialControls(adapter, initialModel, appSettings.adapterDefaults?.[adapter.id], opts.controls),
      interrupting: false,
      autoSaveInProgress: false,
      emit: null,
      permRequestCounter: 0,
      isStartingQuery: false,
      restartRequested: false,
      queryReady: null,
      resolveQueryReady: null,
      checkpoints: gitBacked ? new CheckpointManager() : noGitCheckpoints,
      gitBacked,
      statusBeforeSleep: null,
      agentEnding: null,
      abandonedStart: null,
      turnHandle: null,
      promptsBeforeInit: null,
      limits: limitsFromHistory(eventHistory, opts.savedLimits),
    };

    this.sessions.set(id, session);
    void this.seedContextUsage(session);

    this.events.ensureDir();

    // Keep the setup steps in the history: they were only held until now,
    // and a pane that loads the history later would otherwise miss them.
    for (const event of opts.adoptSetupEvents?.() ?? []) this.events.append(session, event);

    const emit = this.createEmitter(session);

    // The last run left a turn unfinished with nothing saying why (a crash,
    // or the process killed): it ended then. Logged as cut off, so the thread
    // offers to continue it, and as ended, so nothing waits on it.
    if (openCutOff(session.eventHistory, true)?.inferred) {
      emit({ type: 'turn_cut_off', reason: 'unknown' });
      emit({ type: 'process_exit' });
    }
    if (cutOffSetup.length > 0) {
      const among = [...threadProjects(session), ...cutOffSetup.filter(Boolean)];
      const named = (what: string) => projectName(what, among);
      const messages = cutOffSetup.includes('')
        ? [setupCutOff(cutOffSetup.filter((what) => what && !session.linked.some((l) => isSetUpOf(what, l.repoPath))).map(named))]
        : cutOffSetup.map((what) => linkCutOff(named(what)));
      for (const message of messages) emit({ type: 'status', level: 'warning', message });
      session.linkNote = `${session.linkNote ?? ''}${setupNote(messages)}`;
      this.keepLinkNote(session);
      worktreeManager.saveSettingUp(id, cutOffSetup, false).catch((e) => {
        logger.warn(`Failed to record that ${id}'s setup was seen to be cut off:`, e);
      });
    }

    // Tell the renderer which mode the conversation starts in. It shows
    // 'default' until a mode_sync arrives, and adapters don't report the
    // mode a query starts in.
    emit({ type: 'mode_sync', mode: session.permissionMode, source: 'session' });

    if (eventHistory.length > 0) void this.offerUnfinishedRestore(session);

    // Let sendMessage() wait for the first queryHandle instead of dropping a
    // prompt that arrives while adapter.start() is still in flight (the
    // renderer's input is live from the moment the pane mounts). runQuery
    // resolves this once the handle is set, or on start failure.
    session.queryReady = new Promise<void>((resolve) => {
      session.resolveQueryReady = resolve;
    });

    // Setting up the session (memory, prompt, history) ends here; the agent's
    // own steps follow in runQuery.
    perfSteps.step(id, 'session');
    this.runQuery(session, emit).catch((err) => {
        perfSteps.fail(id, 'agent failed to start');
        console.error(`[runQuery] session=${id} FAILED:`, err);
        emit(failureEvent(adapter, errorMessage(err)));
        session.status = 'error';
        this.sendStatus(session, 'error');
        // Fire completion callback on error
        const errCb = this.completionCallbacks.get(id);
        if (errCb) {
          this.completionCallbacks.delete(id);
          errCb({ sessionId: id, isError: true });
        }
      });

    return {
      id: session.id,
      branch: session.branch,
      worktreePath: session.worktreePath,
      repoPath: session.repoPath,
      status: session.status,
      agentType: session.agentType,
      createdAt: session.createdAt,
    };
  }

  /** Relaunch a query loop after a stop/restart that arrived during startup.
   *  Clears the startup guard first so the new run isn't itself deferred.
   *  `resend` goes to the new query first (see runQuery). */
  private relaunchQuery(session: ManagedSession, resend: UserMessage[] = []): void {
    session.isStartingQuery = false;
    session.restartRequested = false;
    const emit = session.emit ?? this.createEmitter(session);
    this.runQuery(session, emit, resend).catch((err) => this.startFailed(session, emit, 'on restart', err));
  }

  /** A start that a stop overtook has ended: start again if the stop has asked
   *  for it. If it hasn't got that far, it starts the next run itself. */
  private relaunchStopped(session: ManagedSession): void {
    session.isStartingQuery = false;
    if (session.restartRequested) this.relaunchQuery(session);
  }

  /** An agent that was to start again didn't: the thread says so. */
  private startFailed(session: ManagedSession, emit: Emit, when: string, err: unknown): void {
    perfSteps.fail(session.id, 'agent failed to start');
    console.error(`[runQuery] session=${session.id} FAILED ${when}:`, err);
    emit(failureEvent(session.adapter, errorMessage(err)));
    session.status = 'error';
    this.sendStatus(session, 'error');
  }

  /** `resend`: prompts to send the new query before any other, carried over
   *  from a run whose conversation turned out to be gone. */
  private async runQuery(
    session: ManagedSession,
    emit: (event: AgentEvent) => void,
    resend: UserMessage[] = [],
  ) {
    const { id, abortController } = session;

    // Closed or deleted: start nothing. A start already in flight settles
    // queryReady itself.
    if (session.destroying) {
      if (!session.isStartingQuery) settleQueryReady(session);
      return;
    }

    // Guard against concurrent runQuery calls (e.g. rapid double-stop).
    // A stop that arrives mid-startup must not be dropped: flag a restart so the
    // in-flight run relaunches once it finishes starting up (see below).
    if (session.isStartingQuery) {
      logger.warn(`[runQuery] session=${id} already starting — deferring restart`);
      session.restartRequested = true;
      return;
    }
    session.isStartingQuery = true;
    session.restartRequested = false;

    logger.debug(`[runQuery] session=${id} starting`);
    // Build adapter config from session state + app settings
    const currentSettings = settings.getSettings();

    // Read the user's git identity so we can force it via env vars.
    // Environment variables take highest precedence in git's identity
    // resolution, ensuring commits are attributed to the user even if
    // the agent SDK sets its own git config. With no identity configured
    // the vars stay unset and git's own rules apply (usually it refuses to
    // commit and asks for one) rather than us inventing an author.
    let gitIdentityEnv: Record<string, string> = {};
    if (session.gitBacked) try {
      const identity = await getGitIdentity(session.worktreePath);
      if (identity) {
        gitIdentityEnv = {
          GIT_AUTHOR_NAME: identity.name,
          GIT_AUTHOR_EMAIL: identity.email,
          GIT_COMMITTER_NAME: identity.name,
          GIT_COMMITTER_EMAIL: identity.email,
        };
      } else {
        logger.warn(`[runQuery] session=${id} git user.name/user.email not set; agent commits use git's own identity rules`);
        // Tell the user once per conversation. eventHistory is reloaded from
        // disk, so this also holds across restarts and app relaunches.
        if (!session.eventHistory.some((e) => e.type === 'git_identity_missing')) {
          emit({ type: 'git_identity_missing' });
        }
      }
    } catch { /* best effort */ }

    // Settings an older Grove wrote into the worktree (its deny rules hid
    // every file from Claude Code's Grep and Glob). A direct thread's folder
    // is the user's.
    if (session.worktreePath !== session.repoPath && session.adapter.updateWorktreeSettings) {
      await session.adapter.updateWorktreeSettings(session.worktreePath)
        .catch((e) => logger.warn(`[runQuery] session=${id} could not update the worktree's agent settings:`, e));
    }

    // Snapshot the rewind fork target for this start attempt. It stays set on
    // the session until a query successfully starts with it, so a stop that
    // lands mid-startup (restartRequested) retries the same truncated resume.
    const resumeAtUuid = session.pendingResumeAt;

    // Claude Code sees shared skills through links, which a new worktree
    // has only if they were committed.
    await this.skills.keepLinks(session);
    const disabledSkills = this.skills.disabledFor(session, currentSettings.disabledSkills ?? []);

    // Read-safe mode leans on a sandbox that may not start: say so once per
    // conversation (eventHistory is reloaded from disk, so across restarts too).
    if (session.permissionMode === 'readSafe' && !session.sandbox && !hasSandboxWarning(session.eventHistory)) {
      emit({ type: 'status', level: 'warning', message: readSafeWarning(session.adapter.capabilities.sandbox === true) });
    }

    // The project's own settings for this agent, where they run something.
    const projectSettings = session.adapter.projectRuns ? await this.clearProjectSettings(session, emit) : { runs: null, use: true };

    // Fresh conversation: snapshot the working tree as the session's baseline
    // before the query can accept a prompt, so the baseline is always the
    // oldest checkpoint and the first turn's diff is measured from it. The
    // manager skips it if the session already has turns (rewind restart).
    // Resumed sessions rebuild their checkpoint state on system_init instead.
    const resumingProviderSession = !!session.providerSessionId;
    if (!resumingProviderSession && session.gitBacked) {
      const baselineStart = performance.now();
      void session.checkpoints.captureBaseline(id, session.worktreePath).then((written) => {
        if (!written) {
          logger.warn(`Checkpoint baseline not captured for ${id}`);
          return;
        }
        // Runs beside the agent starting, so it has its own line.
        perfLine('steps', `checkpoint baseline ${id}: ${Math.round(performance.now() - baselineStart)} ms`);
      });
    }

    // Only hand the agent what it says it supports (AgentCapabilities).
    const caps = session.adapter.capabilities;
    if (session.outputFormat && !caps.structuredOutput) {
      logger.warn(`[runQuery] ${id}: ${session.adapter.id} has no structured output; the output format is ignored`);
    }

    // An agent that can't resume starts a new conversation each time.
    const freshConversation = !(caps.resume && session.providerSessionId);
    // One that starts over, or from an earlier message, forgot files it read.
    if (freshConversation || resumeAtUuid) session.memorySeen.clear();
    const repeatInstructions = !!session.providerSessionId && instructionsDue(session.eventHistory);
    session.runConventions = session.promptConventions;
    if (freshConversation || (repeatInstructions && caps.instructionsByMessage)) {
      this.freshInstructions(session);
    } else {
      if (session.toldConventions === null) {
        const told = await worktreeManager.getToldConventions(id).catch(() => undefined);
        // A thread last open before this was kept: as if told the ones of now.
        if (told || !caps.instructionsByMessage) session.toldConventions = told ?? '';
        else this.toldConventions(session, memory.conventionsDigest(session.repoPath) ?? UNSURE_CONVENTIONS);
      }
      // A rewind may cut the message that told it.
      if (resumeAtUuid) this.conventionsForgotten(session, 'part');
      else this.noteNewConventions(session);
    }
    // Those the last agent had scheduled for itself that this one brings back.
    const scheduledPrompts = freshConversation ? [] : await resumedPrompts(lastScheduledPrompts(session.eventHistory), session.worktreePath, projectSettings.use);

    // Git identity, skills and the baseline above.
    perfSteps.step(id, 'agent setup');
    // Closed or deleted while those ran: start no agent for it.
    if (session.destroying) {
      session.isStartingQuery = false;
      settleQueryReady(session);
      return;
    }
    // Stopped while they ran, which can be minutes with a question open.
    if (session.restartRequested || abortController.signal.aborted) {
      this.relaunchStopped(session);
      return;
    }
    let handle: AgentQueryHandle;
    const given = { model: session.model, permissionMode: session.permissionMode, controls: session.controls };
    try {
    const config: AdapterConfig = {
      cwd: session.worktreePath,
      ...folderConfig(session),
      // B's CLAUDE.md, as a linked project's instructions.
      additionalDirectoryInstructions: session.linked.length > 0,
      attachmentsDir: attachmentsFolder(id),
      // session.model is the source of truth — it survives stop/restart and
      // resume cycles, so the user's selected model isn't lost when the query
      // is torn down and recreated.
      model: session.model,
      permissionMode: session.permissionMode,
      appendSystemPrompt: session.appendSystemPrompt,
      freshInstructions: () => this.freshInstructions(session),
      customSystemPrompt: session.customSystemPrompt,
      allowedTools: session.allowedTools,
      disabledSkills: disabledSkills ?? null,
      outputFormat: caps.structuredOutput ? session.outputFormat : null,
      // Read-safe mode gets OS-level sandbox enforcement as a backstop beneath
      // the read-only classifier (explicit per-session sandbox settings win).
      // Mode is read at query start: switching into read-safe mid-query keeps
      // classifier-only protection until the next query (re)start.
      sandbox: !caps.sandbox ? null
        : session.sandbox ?? (session.permissionMode === 'readSafe' ? readSafeSandbox([session.worktreePath, ...session.linked.map((l) => l.path)]) : null),
      skipProjectSettings: !projectSettings.use,
      onProjectSettingsChange: this.projectSettingsWatch(session, projectSettings.runs, emit),
      memoryOperations: this.memoryOperations(session),
      followUpOperations: followUps.followUpOperationsFor(session, async () => listProjects(await worktreeManager.listRepos())),
      repeatInstructions,
      threadOperations: canReadThread(session.eventHistory) ? { read: (range) => readThread(session.eventHistory, range) } : null,
      previewOperations: currentSettings.previewAgentTools
        ? previewManager.operationsFor(id, session.worktreePath, session.repoPath)
        : null,
      extraEnv: { ...gitIdentityEnv, ...(session.extraEnv ?? {}) },
      controls: session.controls,
      thinkingSummaries: currentSettings.showThinkingSummaries,
      promptSuggestions: currentSettings.promptSuggestions,
      scheduledPrompts,
      // An agent that can't resume starts a new conversation each time; the
      // thread still shows the earlier turns from Grove's own event log.
      resumeSessionId: caps.resume ? session.providerSessionId : null,
      resumeAtUuid: caps.resume && caps.rewind ? resumeAtUuid : null,
      priorCostUsd: caps.resume && session.providerSessionId ? lastRunningCost(session.eventHistory) : null,
      priorTokens: caps.resume && session.providerSessionId ? lastRunningTokens(session.eventHistory) : null,
      priorModels: caps.resume && session.providerSessionId ? lastRunningModels(session.eventHistory) : null,
      // Read on every call, so a rule added or removed in Settings counts for
      // a thread that is already running.
      get toolAllowRules() { return settings.getSettings().toolAllowRules; },
      get toolDenyRules() { return settings.getSettings().toolDenyRules; },
      alwaysAllowedTools: session.alwaysAllowedTools,
      // Time spent waiting on the user doesn't count toward a turn's minutes.
      onElicitation: (request, signal) => whileWaiting(session.limits, awaitElicitation(session, request, signal)),
      onPermissionRequest: (request, signal) => whileWaiting(session.limits, requestPermission(session, request, emit, signal)),
      // Ending an agent takes a moment, in which it works on: it gets no
      // further than its next tool call.
      beforeToolUse: ({ toolUseId }, signal) => (this.stoppedRuns.has(handle) || session.destroying
        ? Promise.resolve('stop')
        : beforeToolUse(this.limitGate(session), toolUseId, signal)),
    };
    session.runConfig = config;
    session.runConventions = session.promptConventions;
    session.takenLinks.clear();
    if (session.otherProjects) {
      const host = this.projectLinksHost(session, emit, (made, told) => this.takeLink(session, handle, made, told));
      config.projectOperations = { link: (project, reason, signal) => session.projectLinks.link(host, project, reason, signal) };
      config.beforeProjectEdit = (files, call, signal) => session.projectLinks.beforeEdit(host, files, { ...call, signal });
    }
    session.keyVersion = apiKeyVersion(session.adapter.id);
    handle = await session.adapter.start(config);

    } catch (startErr) {
      // Closed or deleted meanwhile: no relaunch, and no error for a thread
      // that is going.
      if (session.destroying) {
        logger.debug(`[runQuery] session=${id} failed to start as it closed:`, startErr);
        session.isStartingQuery = false;
        settleQueryReady(session);
        return;
      }
      session.isStartingQuery = false;
      // A stop arrived mid-startup (which can be what made start() fail). Honour
      // the restart instead of surfacing the error or resolving queryReady with
      // no handle — stopQuery has already prepared a fresh abortController/queryReady.
      if (session.restartRequested || abortController.signal.aborted) {
        this.relaunchStopped(session);
        return;
      }
      // A truncated (rewind) resume failed to start — fall back to a fresh
      // conversation rather than wedging the session. The retry cannot loop:
      // both resume fields are cleared before relaunching.
      if (resumeAtUuid) {
        logger.warn(`[runQuery] session=${id} truncated resume failed, falling back to fresh conversation:`, startErr);
        session.pendingResumeAt = null;
        session.providerSessionId = null;
        worktreeManager.saveProviderSessionId(id, '').catch(() => { /* non-fatal */ });
        emit({
          type: 'status',
          level: 'warning',
          newConversation: true,
          message: `${session.adapter.displayName} couldn't go back to this point of the thread, so it starts afresh. The thread above stays, but the agent won't remember it.`,
        });
        this.relaunchQuery(session);
        return;
      }
      // Reject any pending sendMessage() waiters
      settleQueryReady(session);
      throw startErr;
    }

    // Closed or destroyed while start() was in flight: nothing will read this
    // handle, so kill the agent as shutDown() would. shutDown() waits for the
    // kill. Before the restart below: a thread that is going gets no new
    // agent.
    if (session.destroying) {
      session.abandonedStart = (async () => {
        await killAgentTree(handle, id);
        try { handle.close(); } catch { /* may already be closed */ }
      })();
      session.isStartingQuery = false;
      settleQueryReady(session);
      return;
    }

    // If a stop arrived while start() was in flight, discard this now-stale
    // handle and relaunch cleanly rather than installing a handle on an already
    // aborted run (which would leave the session wedged and queryReady resolved
    // against a dead query). Killed first: on Windows close() alone leaves the
    // agent running for seconds beside the new one. Aborted with no restart
    // asked for yet: the stop is still busy between the two (switching the
    // agent, removing a linked project).
    if (session.restartRequested || abortController.signal.aborted) {
      await killAgentTree(handle, id);
      try { handle.close(); } catch { /* may already be closed */ }
      this.relaunchStopped(session);
      return;
    }

    // The agent's process is up: the app's part is done. (Its first message,
    // system_init, only comes with the first prompt, so it isn't waited for.)
    perfSteps.finish(id, 'agent start');
    session.queryHandle = handle;
    session.agentEnded = false;
    session.isStartingQuery = false;
    if (freshConversation) this.freshRuns.add(handle);
    // A new agent process: the previous one's background tasks went with it,
    // and the agent only reports its set when it changes. The renderer is
    // told too, or tasks the old process was running would show as running
    // for good (after a rewind, or reopening a closed thread). Kept in the
    // history, so a replay ends with them gone as well.
    setBackgroundTasks(session, []);
    session.backgroundTasksEndedAt = undefined;
    session.scheduledPrompts = scheduledPrompts;
    if (historyShowsBackgroundTasks(session.eventHistory)) emit({ type: 'background_tasks_changed', tasks: [], restarted: true });
    // Only a resumed conversation can turn out to be missing.
    session.promptsBeforeInit = resumingProviderSession ? { handle, prompts: [] } : null;
    this.applyPicksSince(session, handle, given);
    // Before resolving queryReady below, so they go ahead of sends waiting on it.
    for (const prompt of resend) {
      session.turnHandle = handle;
      try {
        handle.sendMessage(prompt);
        if (prompt.handoff) session.handoffSent = { handle, behindTurn: prompt !== resend[0] };
      } catch (e) {
        logger.warn(`[runQuery] session=${id} failed to resend a prompt:`, e);
      }
    }
    // Signal any pending sendMessage() that the queryHandle is ready
    settleQueryReady(session);
    logger.debug(`[runQuery] session=${id} query created, entering event loop`);

    // Show a connecting message in the thread while waiting for system_init
    emit({ type: 'status', message: `Connecting to ${session.adapter.displayName} — ${session.branch || 'project folder'} · ${session.permissionMode}` });
    void this.reportOnStart(session, handle);

    // Process event stream from the adapter
    try {
      for await (const adapterEvent of handle.events) {
        // A steer the agent read or let go (claude-steers.ts): these are the
        // session manager's own, never passed on as they are.
        if (adapterEvent.type === 'steer_read' || adapterEvent.type === 'steer_dropped') {
          // Not from a run that was stopped or replaced: its steers went
          // back to the window already (returnUnreadSteers).
          if (session.queryHandle === handle) this.settleSteer(session, adapterEvent);
          continue;
        }
        // So are these (AdapterEvent).
        if (adapterEvent.type === 'turn_started' || adapterEvent.type === 'turn_empty') {
          if (abortController.signal.aborted) break;
          if (adapterEvent.type === 'turn_started') this.turnUnderWay(session, handle);
          else this.endEmptyTurn(session, handle, emit);
          continue;
        }
        if (!TRANSIENT_EVENT_TYPES.has(adapterEvent.type)) {
          logger.debug(`[runQuery] session=${id} event type=${adapterEvent.type}`);
        }
        if (abortController.signal.aborted) break;

        // Cap what a tool returned, and save the images it returned; the
        // event passes on references.
        const cappedContent = adapterEvent.type === 'tool_result' && typeof adapterEvent.content === 'string'
          ? capToolResult(adapterEvent.content)
          : undefined;
        const capped = adapterEvent.type === 'tool_result' && cappedContent !== undefined && cappedContent !== adapterEvent.content
          ? { ...adapterEvent, content: cappedContent }
          : adapterEvent;
        const event: AgentEvent = capped.type === 'tool_result' && capped.imageData
          ? await storeToolImages(id, capped)
          : capped;
        // Stopped or closed while they were saved: dropped like anything it
        // sends after, so nothing lands after a close's process_exit.
        if (abortController.signal.aborted) break;
        // A close, a delete or a stop can kill the agent before closing its
        // query, and an agent can report its own death as an error (ACP
        // agents do).
        if (event.type === 'error' && (session.destroying || this.stoppedRuns.has(handle))) continue;

        // Skip adapter user_message events — we emit our own with UUIDs in sendMessage
        if (event.type === 'user_message') continue;

        // The agent switched a control itself: record it so the badge, the
        // next start and the renderer agree with the agent.
        if (event.type === 'agent_controls') {
          this.applyAgentControls(session, event.values);
          continue;
        }
        if (event.type === 'agent_model') {
          this.recordModel(session, event.model);
          emit({ type: 'controls_sync', ...this.reconcileControls(session), model: event.model });
          continue;
        }

        // The agent's guess at the next prompt. Read at agent start, so the
        // setting may have been turned off since; none for a turn the user
        // stopped; and one that lands once the next turn is under way is for
        // the turn before.
        if (event.type === 'prompt_suggestion'
          && (!this.promptSuggestions.acceptsOwn(id) || turnInFlight(session))) continue;

        // Plan usage is the account's, not the conversation's: keep the
        // latest for the next conversation and the next launch.
        if (event.type === 'rate_limit') {
          const adapterId = session.adapter.id;
          const current = loadUsageSnapshot(adapterId);
          const next = applyRateLimit(current, event);
          if (next && next !== current) saveUsageSnapshot(adapterId, next);
        }

        // A reply means a turn is running, including ones the agent starts
        // itself (e.g. when a background task finishes), for an agent that
        // doesn't say so sooner (turn_started). A subagent's work doesn't: a
        // background one carries on after the turn ends.
        if ((event.type === 'assistant_text' || event.type === 'assistant_tool_use'
          || event.type === 'thinking' || event.type === 'partial_text') && !subagentParent(event)) {
          this.turnUnderWay(session, handle);
        }
        // The agent's whole set of running background tasks, for idle sleep.
        // Taken as is each time rather than paired from task_started and
        // task_notification, which can go missing and would keep a finished
        // task running for good.
        if (event.type === 'background_tasks_changed' && session.queryHandle === handle) {
          if (session.backgroundTasks?.size && event.tasks.length === 0) session.backgroundTasksEndedAt = Date.now();
          setBackgroundTasks(session, event.tasks);
          event.at = Date.now();
          // A turn that reports on the agents comes next, and its end runs a
          // held restart. For when none does.
          if (session.restartAfterTurn && !working(session)) setTimeout(() => this.runHeldRestart(session), this.reportWaitMs).unref();
        }
        if (event.type === 'scheduled_prompts' && session.queryHandle === handle) session.scheduledPrompts = event.prompts;
        if (event.type === 'assistant_tool_use') {
          toolCallSeen(session.limits, event.toolUseId);
          const view = toolViewOf(event);
          if (view.kind === 'edit' && view.edits?.length && view.path) session.turnFiles?.noteEdited(view.path);
        }

        // Intercept system_init to capture provider session ID and update status
        if (event.type === 'system_init') {
          session.status = 'running';
          session.stoppedTurn = null;
          session.providerSessionId = handle.getSessionId();
          // A rewind's truncated resume has forked, and that is the fork's id:
          // later restarts resume it as it is. Not before: until the first
          // prompt the id is still the whole conversation's, and a restart (a
          // sleep, a project linked) has to cut it at the same place again.
          if (resumeAtUuid && session.pendingResumeAt === resumeAtUuid) session.pendingResumeAt = null;
          this.setSystemInfo(session, systemInfoOf(event));
          session.systemInfoReportedBy = handle;
          if (session.promptsBeforeInit?.handle === handle) session.promptsBeforeInit = null;
          // A message that asks for a skill the agent doesn't have (turned
          // off, renamed, or not on this branch) gets nowhere: say so once.
          const missing = missingSkill(session.eventHistory, event.skills ?? [], event.slashCommands ?? []);
          if (missing) {
            const warning = missingSkillWarning(missing, session.adapter.displayName);
            if (!session.eventHistory.some((e) => e.type === 'status' && e.message === warning)) emit({ type: 'status', level: 'warning', message: warning });
          }
          this.recordModel(session, event.model);
          // The resolved model decides which controls are valid — tell the
          // renderer what to render now that the query is up.
          emit({ type: 'controls_sync', ...this.reconcileControls(session) });

          // Persist provider session ID so we can resume after app restart
          if (session.providerSessionId) {
            worktreeManager.saveProviderSessionId(session.id, session.providerSessionId).catch((e) => {
              logger.warn(`Failed to persist provider session ID for ${session.id}:`, e);
            });
          }

          this.sendStatus(session, 'running');

          // A resumed provider session (app restart, stop/restart, rewind
          // fork) keeps its refs in git: rebuild the uuid map and turn counter
          // from them. Fresh conversations already captured their baseline
          // before the query started. providerSessionId is set above from the
          // handle on every init, so the decision has to use what it was
          // before this query started.
          if (resumingProviderSession) {
            session.checkpoints.resume(id, session.worktreePath).catch(err => {
              logger.warn(`Checkpoint resume failed for ${id}:`, err);
            });
          }
        }

        if (event.type === 'usage') session.compacted = null;

        if (event.type === 'conversation_cleared') {
          this.conversationCleared(session, handle, emit);
          continue;
        }

        // Save what's new to memory: a long turn may compact before it ends
        if (event.type === 'compact_boundary') {
          this.sayTakenLinks(session);
          session.compacted = { postTokens: event.postTokens };
          // Its summary holds no file's full text, and may leave out a note
          // on conventions.
          session.memorySeen.clear();
          this.conventionsForgotten(session, 'part');
          memoryAutosave.triggerAutoSave(this.autoSaveOptions(session));
          // After compaction, remind the agent to re-read its plan/todo from memory:
          // only files this thread read or wrote, not other threads' plans in the project.
          const planFiles = memory.listMemoryFiles(session.repoPath)
            .filter(f => f.folder === 'sessions' && /plan|todo/i.test(f.relativePath));
          const touched = planFiles.length > 0
            ? new Set(memoryAutosave.memoryFilesTouched(session.eventHistory).map((p) => memory.memoryPathKey(p)))
            : null;
          const ownPlanFiles = planFiles.filter(f => touched?.has(memory.memoryPathKey(f.relativePath)));
          if (ownPlanFiles.length > 0) {
            const fileList = ownPlanFiles.map(f => f.relativePath).join(', ');
            this.steerNote(session, handle,
              `[System] Context was just compacted. You have active plan/todo files in memory: ${fileList}. Use memory_read to restore your progress before continuing.`
            );
          }
        }

        // Track result for completion callback
        if (event.type === 'result') {
          await this.logResult(session, handle, event, emit);
          this.refreshContextAfterCompact(session, handle, emit);
          continue;
        }

        emit(event);
      }
      logger.debug(`[runQuery] session=${id} event loop ended normally`);
      // The agent went mid-turn without an error of its own: say why the
      // turn ended. Not one that a stop, a sleep or a close ended.
      if (session.turnHandle === handle && session.queryHandle === handle && !session.interrupting && !session.destroying && !this.stoppedRuns.has(handle)) {
        this.keepUnfinishedReply(session);
        emit({ type: 'error', message: 'The agent stopped before it finished.' });
      }
    } catch (err) {
      const e = err as RunError | null;
      // Abort errors are expected when the user stops a query — don't surface them.
      // interrupting covers an in-place interrupt that tears down the event loop
      // (the SDK throws "Request was aborted" rather than yielding a result).
      // destroying covers a close or delete, which kills the agent process
      // before closing its query. A handle that is no longer the session's
      // belongs to a run that was put to sleep, which also kills the process.
      if (e?.message === 'Operation aborted' || abortController.signal.aborted || session.interrupting || session.destroying || session.queryHandle !== handle) {
        session.interrupting = false;
        logger.debug(`[runQuery] session=${id} event loop aborted (expected)`);
      } else if (err instanceof ResumeNotFoundError && resumingProviderSession) {
        this.replaceMissingConversation(session, handle, emit, err.message);
        return;
      } else {
        const errMsg = e?.message || String(err);
        const stderr = e?.stderr || e?.cause?.stderr || '';
        const exitCode = e?.exitCode ?? e?.code ?? '';
        const detail = stderr ? `${errMsg}\n${stderr}` : errMsg;
        logger.error(`[runQuery] session=${id} event loop error (exit=${exitCode}):`, detail);

        this.keepUnfinishedReply(session);
        const isAuthError = isAuthFailure(detail);
        if (isAuthError) {
          emit(failureEvent(session.adapter, detail));
        } else {
          emit({ type: 'error', message: detail.slice(0, 500) });
        }
      }
    }

    // A run that ended without a last event (an abort, a stop, a sleep)
    // would leave the text it streamed last waiting on the timer. Those
    // return below with no status, which would send it.
    this.flushStream(session);
    // This run's agent has gone, and with it any steer it hadn't read.
    this.returnUnreadSteers(session, this.stoppedRuns.has(handle), handle);
    // A close or delete decides itself, once the agent is dead, whether the
    // turn ended (see shutDown).
    if (session.turnHandle === handle && !session.destroying) session.turnHandle = null;
    // A turn cut short by an error reports no files. Only this run's: once
    // stopped or put to sleep, a newer run may be watching its own turn.
    if (session.queryHandle === handle || session.destroying) void this.endTurnFiles(session);

    // If the user clicked Stop, don't mark the session as stopped or fire
    // process_exit — stopQuery will restart the query loop.
    if (this.stoppedRuns.has(handle)) return;

    // destroySession closed the query: the session is being torn down and its
    // worktree removed. Don't flip status or fire callbacks. A turn the close
    // or delete cut short gets its process_exit from shutDown.
    if (session.destroying) {
      logger.debug(`[runQuery] session=${id} event loop ended during destroy`);
      return;
    }

    // Put to sleep (or already replaced by a newer run): the conversation
    // stays open, so this is not the end of it. Nothing to report.
    if (session.queryHandle !== handle) {
      logger.debug(`[runQuery] session=${id} event loop ended for a retired query`);
      return;
    }

    // Nobody waits for these answers any more.
    denyPendingPermissions(session, 'The agent ended', emit);
    cancelElicitations(session);
    cancelLimit(session.limits);

    // Query finished
    session.agentEnded = true;
    session.status = 'stopped';
    emit({ type: 'process_exit' });
    this.sendStatus(session, 'stopped');

    // Fire completion callback if registered
    const cb = this.completionCallbacks.get(id);
    if (cb) {
      this.completionCallbacks.delete(id);
      cb({
        sessionId: id,
        isError: session.lastResult?.isError ?? false,
        totalCostUsd: session.lastResult?.totalCostUsd,
        durationMs: session.lastResult?.durationMs,
      });
    }
  }

  /** What a memory auto-save reads, and the line it leaves in the thread: the
   *  files it saved, if any, and how far it read. A save can outlive the
   *  session it started in, so the line goes to the thread as it is by then
   *  (closed and reopened, say). */
  private autoSaveOptions(session: ManagedSession): memoryAutosave.AutoSaveOptions {
    const { id, eventHistory: events } = session;
    const line = (read: memoryAutosave.ReadSoFar, filesWritten?: string[]) => {
      const last = read.savedTo - 1;
      const now = this.sessions.get(id) ?? session;
      // Not how far it read of a history that a /clear took away since.
      const same = JSON.stringify(now.eventHistory[last]) === JSON.stringify(events[last]);
      if (filesWritten) now.emit?.({ type: 'memory_autosave', status: 'completed', filesWritten, ...(same ? read : { savedTo: 0 }) });
      else if (same) now.emit?.({ type: 'memory_autosave', status: 'skipped', ...read });
    };
    return {
      sessionId: id,
      repoPath: session.repoPath,
      events,
      branchName: session.branch,
      adapterType: session.adapter.id,
      onSaved: (filesWritten, read) => line(read, filesWritten),
      onNothingNew: (read) => line(read),
      onGivenUp: (message) => (this.sessions.get(id) ?? session).emit?.({ type: 'status', level: 'warning', message }),
    };
  }

  /** `handle`'s agent is in a turn, whoever started it. */
  private turnUnderWay(session: ManagedSession, handle: AgentQueryHandle): void {
    session.turnHandle = handle;
    turnActive(session.limits);
    this.watchTurnFiles(session);
  }

  /** The turn under way did nothing and nobody asked for it (turn_empty):
   *  over without a result, which would read as a finished turn. */
  private endEmptyTurn(session: ManagedSession, handle: AgentQueryHandle, emit: Emit): void {
    if (session.turnHandle === handle) session.turnHandle = null;
    turnStopped(session.limits);
    void this.endTurnFiles(session, emit);
    this.runHeldMcpReconnects(session);
    this.runHeldRestart(session);
  }

  /** Mark on `event`, a turn's result, whether the turn gave the agent the
   *  transcript it was due and the agent kept it, or turned it down. A turn
   *  that failed or was stopped shows that it was kept only once the agent
   *  had begun to answer. */
  private markTranscript(session: ManagedSession, handle: AgentQueryHandle, event: Extract<AgentEvent, { type: 'result' }>): void {
    const sent = session.handoffSent;
    if (sent?.handle !== handle) return;
    if (sent.behindTurn) {
      sent.behindTurn = false;
      return;
    }
    session.handoffSent = undefined;
    const stopped = session.interrupting || this.stoppedRuns.has(handle);
    if (event.promptDropped) {
      if (event.promptRefused && !stopped) event.refusedTranscript = true;
    } else if (!(event.isError || stopped) || answering(session.eventHistory)) {
      event.tookTranscript = true;
    }
  }

  /** A turn's result from `handle`'s run: list the files the turn made, count
   *  what it cost and log the result. The turn counts as in flight until the
   *  result is in the history (see turnInFlight), so a history page read
   *  meanwhile has both or neither. */
  private async logResult(
    session: ManagedSession,
    handle: AgentQueryHandle,
    event: Extract<AgentEvent, { type: 'result' }>,
    emit: Emit,
  ): Promise<void> {
    const { id } = session;
    // When the turn ended, for the Usage dialog's ranges.
    event.at ??= Date.now();
    // A stopped turn's, after the next message went: that one's turn runs on.
    const late = session.stoppedTurn === handle && !session.interrupting;
    const stopped = late || session.interrupting;
    session.stoppedTurn = null;
    if (!late) this.markTranscript(session, handle, event);
    if (!late && session.promptBehindTurn !== handle) this.settleLinkNote(session, event.promptDropped);
    let logged!: () => void;
    const logging = new Promise<void>((resolve) => { logged = resolve; });
    session.resultLogging = logging;
    // A prompt sent from here on starts the next turn.
    if (session.turnHandle === handle && !late) session.turnHandle = null;
    session.promptBehindTurn = null;
    try {
      // A finished turn is activity too, as much as a prompt sent.
      worktreeManager.updateLastActive(id).catch((e) => {
        logger.warn(`Failed to persist last activity for ${id}:`, e);
      });
      this.denyTurnPermissions(session, 'The turn ended before this was answered', emit);
      // The next message can go while its files are listed: the reply it left
      // unfinished is this turn's. They go just ahead of its result.
      if (!late) {
        this.keepUnfinishedReply(session);
        await this.endTurnFiles(session, emit);
      }
      void this.countUsage(session, event);
      // After a new conversation's first turn: what its context holds
      // before it grows (the token log).
      if (handle.getContextBreakdown && this.freshRuns.delete(handle)) {
        void this.logContextBreakdown(session, handle);
      }
      session.lastResult = {
        isError: event.isError,
        totalCostUsd: event.totalCostUsd,
        durationMs: event.durationMs,
      };

      // A finished turn is new history — refresh skill suggestions soon.
      if (!event.isError) this.skills.scheduleSuggestions(session);
      // Guess the next prompt, for an agent that doesn't itself. Before the
      // interrupt check below clears the flag it reads. A failure here must
      // not cost the turn its result.
      try {
        this.promptSuggestions.afterTurn(session, event, emit,
          () => this.sessions.get(id) === session && !session.destroying && !turnInFlight(session));
      } catch (err) {
        logger.warn(`[prompt-suggestions] could not ask for ${id}:`, err);
      }

      // The next message joined the history meanwhile.
      if (session.unsentPrompts?.size || (session.turnHandle && session.turnHandle === session.queryHandle)) event.overtaken = true;
      // A turn ended by a user interrupt reports abort/teardown errors
      // (e.g. "Request was aborted", in-flight tool failures). The user
      // asked to stop, so present a clean result instead of dumping them.
      if (stopped || session.interrupting || this.stoppedRuns.has(handle)) {
        session.interrupting = false;
        emit({ ...event, isError: false, errors: undefined });
      } else {
        emit(event);
        if (event.refusedTranscript && gaveUpTranscript(session.eventHistory)) {
          emit({
            type: 'status',
            message: `${session.adapter.displayName} turned down the message with the transcript twice, so your next message goes without it. To send the transcript again, switch to another agent and back.`,
          });
        }
        // Save what the turn taught to memory, in the background. One that
        // failed or was stopped waits for the next that finishes, which reads
        // it too.
        if (!event.isError) void memoryAutosave.triggerTurnAutoSave(this.autoSaveOptions(session));
      }
    } finally {
      if (session.resultLogging === logging) session.resultLogging = undefined;
      logged();
    }
    this.runHeldMcpReconnects(session);
    this.runHeldRestart(session);
  }

  /** An agent can end its turn without waiting for the answer to a
   *  permission request: nothing is left to approve. Only the turn's own
   *  calls, which are in the history by now. A background subagent's
   *  request still waits, and so does one from a turn that has already
   *  begun behind this one. */
  private denyTurnPermissions(session: ManagedSession, message: string, emit: Emit): void {
    if (session.pendingPermissions.size === 0) return;
    const calls = session.eventHistory.flatMap((e) => (e.type === 'assistant_tool_use' && !subagentParent(e) ? [e.toolUseId] : []));
    denyPendingPermissions(session, message, emit, new Set(calls));
  }

  /** Add what `event` cost to the thread's and today's spend and its tokens
   *  to the thread's, save the thread's, which its history won't keep through
   *  a rewind, and record it in the usage ledger. */
  private countUsage(session: ManagedSession, event: Extract<AgentEvent, { type: 'result' }>, cutShort?: { betweenTurns: boolean }): Promise<void> {
    const { threadSpendUsd: spent, threadTokens: { input, output } } = session.limits;
    (cutShort ? addSpend : turnEnded)(session.limits, event);
    const { threadSpendUsd, threadTokens } = session.limits;
    if (threadSpendUsd !== spent || threadTokens.input !== input || threadTokens.output !== output) this.saveThreadLimits(session);
    const record = recordOf(event, { id: session.id, agent: session.adapter.id, repoPath: session.repoPath, title: session.displayName || session.branch });
    return record ? this.usage.record(cutShort?.betweenTurns ? { ...record, betweenTurns: true } : record) : Promise.resolve();
  }

  /** Before `handle`'s agent is ended: count what it has used that no result
   *  told of, a turn cut short or a suggestion made after the last one. The
   *  agent keeps no trace of it once killed. Undefined when there is nothing
   *  to ask, so a stop goes on at once. */
  private countUnreported(session: ManagedSession, handle: AgentQueryHandle): Promise<void> | undefined {
    const asked = handle.unreportedUsage?.();
    if (!asked) return undefined;
    const inTurn = turnInFlight(session);
    const { turn } = session.limits;
    const at = Date.now();
    return asked.then(async (used) => {
      if (!used || (!used.totalCostUsd && !used.turnTokens?.input && !used.turnTokens?.output)) return;
      const durationMs = inTurn && turn ? turnElapsedMs(turn, at) : 0;
      await this.countUsage(session, { type: 'result', subtype: 'cut_short', isError: false, ...used, durationMs, at }, { betweenTurns: !inTurn });
    }).catch((e: unknown) => logger.warn(`Couldn't read what the agent of ${session.id} had used before it ended:`, e));
  }

  /** The context meter's size comes with each reply, so a turn that compacted
   *  and then ended (a /compact) would leave it at the size from before. Ask
   *  the agent for the size now, once per compaction, or use its estimate
   *  when it can't say. Dropped if a reply, another compaction, a message
   *  sent (a /clear among them) or a restart (stop, rewind, sleep) comes
   *  first. */
  private refreshContextAfterCompact(session: ManagedSession, handle: AgentQueryHandle, emit: Emit): void {
    const compacted = session.compacted;
    if (!compacted || compacted.asked) return;
    compacted.asked = true;
    const current = () => session.compacted === compacted && session.queryHandle === handle
      && !session.destroying && this.sessions.get(session.id) === session;
    void (async () => {
      let tokens = compacted.postTokens;
      if (handle.getContextTokens) {
        try {
          const counted = await handle.getContextTokens();
          if (!Number.isFinite(counted)) throw new Error(`not a token count: ${String(counted)}`);
          tokens = counted;
        } catch (err) {
          // A query closed by a restart rejects the call: nothing to report.
          if (current()) logger.warn(`Failed to read the context size after compacting for session ${session.id}:`, err);
        }
      }
      if (!current()) return;
      session.compacted = null;
      if (tokens !== undefined) emit({ type: 'usage', inputTokens: tokens, outputTokens: 0, noCacheSplit: true });
    })().catch((err) => {
      logger.warn(`Failed to send the context size after compacting for session ${session.id}:`, err);
    });
  }

  /** Watch the worktree for the files this turn makes, unless a watch for
   *  it is already running (a second message mid-turn). */
  private watchTurnFiles(session: ManagedSession): void {
    if (session.turnFiles || session.destroying || !session.worktreePath) return;
    session.turnFiles = new TurnFiles(session.worktreePath);
  }

  /**
   * The turn is over: stop watching the worktree for the files it made. With
   * `emit`, list them in the thread first (a turn that ended, or one the user
   * interrupted); without, drop them (a stop or rewind that restarts the
   * agent, a sleep, a close). Every way a turn ends comes through here, so a
   * watch never carries over into the next turn. Never fails the turn.
   */
  private async endTurnFiles(session: ManagedSession, emit?: Emit): Promise<void> {
    const turnFiles = session.turnFiles;
    session.turnFiles = null;
    if (!turnFiles) return;
    // The watch runs in the watcher thread, so it stops a moment later;
    // kept so a shutdown can wait for it to let go of the folder.
    session.turnFilesStopped = turnFiles.close(!!emit);
    if (!emit) {
      await session.turnFilesStopped;
      return;
    }
    try {
      const { files, more, incomplete } = await turnFiles.finish();
      if (files.length === 0 && !incomplete) return;
      const made = await storeMadeFiles(session.id, files);
      emit({ type: 'files_made', files: made, ...(more > 0 && { more }), ...(incomplete && { incomplete }) });
    } catch (err) {
      logger.warn(`[turn-files] session=${session.id} could not list the turn's files:`, err);
    }
  }

  /**
   * The conversation `handle` resumed is gone from the agent (its transcript
   * was deleted or moved). Forget it, or every restart would resume it and
   * fail the same way, and start a new conversation in its place. Reporting
   * the agent stopped instead would make the renderer resume the same missing
   * conversation again, in a loop. The new run can't end up here: it has no
   * provider session to resume.
   */
  private replaceMissingConversation(session: ManagedSession, handle: AgentQueryHandle, emit: Emit, reason: string): void {
    const { id } = session;
    logger.warn(`[runQuery] session=${id} provider session ${session.providerSessionId} not found, starting a new conversation: ${reason}`);
    session.providerSessionId = null;
    session.pendingResumeAt = null;
    worktreeManager.saveProviderSessionId(id, '').catch(() => { /* non-fatal */ });

    // Prompts sent while it was starting went nowhere; the new one gets them.
    const unanswered = session.promptsBeforeInit?.handle === handle ? session.promptsBeforeInit.prompts : [];
    session.promptsBeforeInit = null;
    if (session.turnHandle === handle) session.turnHandle = null;
    session.queryHandle = null;
    try { handle.close(); } catch { /* may already be closed */ }

    emit({
      type: 'status',
      level: 'warning',
      newConversation: true,
      message: `${session.adapter.displayName} couldn't find its record of this thread any more, so it starts afresh. The thread above stays, but the agent won't remember it.`,
    });
    // Prompts sent meanwhile wait for the new run (see awaitQueryHandle).
    if (!session.resolveQueryReady) {
      session.queryReady = new Promise<void>((resolve) => {
        session.resolveQueryReady = resolve;
      });
    }
    // One told only what was said while the agent was away needs all of it now.
    this.relaunchQuery(session, unanswered.map((m) => (m.handoff ? { ...m, text: m.handoff.ifNew } : m)));
  }

  /** The transcript the thread's agent is due after a switch, to go ahead of
   *  the prompt `sending` (its uuid), or '' when there's none. `afresh`: should it turn out not to
   *  have the session it was to carry on in. */
  private handoffNote(session: ManagedSession, sending: string, afresh = false): string {
    const history = session.eventHistory;
    const due = pendingHandoff(history);
    const contextWindow = session.adapter.getModels().find((m) => m.id === session.model)?.contextWindow;
    const note = due && handoffNote(history, due.index, { attachmentsDir: attachmentsFolder(session.id), contextWindow, afresh, sending });
    return note ? `${note}\n` : '';
  }

  /**
   * Register an in-flight session setup so prompts sent for `id` before
   * createSession() has run are held until it settles. The entry clears
   * itself once the setup resolves or rejects. `abort`, when given, is how
   * deleting the conversation stops the setup, and `close` how closing it
   * cuts the setup short.
   */
  trackPendingSetup(id: string, setup: Promise<unknown>, abort?: AbortController, close?: AbortController): void {
    const settled = setup.then(() => undefined, () => undefined);
    // Opened again during the step before this one: that stays what prompts,
    // a close and a delete wait for, as it ends last.
    const reopened = this.pendingSetups.get(id) !== this.setupSteps.get(id);
    this.setupSteps.set(id, settled);
    if (!reopened) this.pendingSetups.set(id, settled);
    if (abort) this.pendingSetupAborts.set(id, abort);
    else this.pendingSetupAborts.delete(id);
    if (close) this.pendingSetupCloses.set(id, close);
    else this.pendingSetupCloses.delete(id);
    // Closed during the step before this one.
    if (this.closesWaiting.has(id)) close?.abort();
    void settled.then(() => {
      if (this.pendingSetups.get(id) === settled) this.pendingSetups.delete(id);
      if (this.setupSteps.get(id) !== settled) return;
      this.setupSteps.delete(id);
      this.pendingSetupAborts.delete(id);
      this.pendingSetupCloses.delete(id);
    });
  }

  /** What opening the thread again must wait for: it was closed while it was
   *  still being set up, so the agent of that setup is yet to be stopped. */
  waitingClose(id: string): Promise<void> | undefined {
    return this.closesWaiting.get(id);
  }

  /** trackPendingSetup for a thread opened again after such a close. The
   *  setup that close waits for keeps its place in setupSteps, where the
   *  close finds it, and what stops it: a delete or a quit still can. */
  trackReopen(id: string, setup: Promise<unknown>): void {
    const settled = setup.then(() => undefined, () => undefined);
    this.pendingSetups.set(id, settled);
    void settled.then(() => {
      if (this.pendingSetups.get(id) === settled) this.pendingSetups.delete(id);
    });
  }

  /** Whether a setup for `id` is still in flight (see trackPendingSetup). */
  hasPendingSetup(id: string): boolean {
    return this.pendingSetups.has(id);
  }

  /** Settles when the start of `id` under way ends, for one that leaves the
   *  thread open: not a setup whose thread was closed meanwhile, which
   *  waitingClose is for, unless it was opened again since. */
  startUnderway(id: string): Promise<void> | undefined {
    const start = this.pendingSetups.get(id);
    return this.closesWaiting.has(id) && start === this.setupSteps.get(id) ? undefined : start;
  }

  /** Settles when the setup for `id` in flight now ends, made or not (it
   *  never rejects); undefined when there is none. One step can replace
   *  another (the checks, then the worktree and the rest), so ask again
   *  once it settles. */
  setupSettled(id: string): Promise<void> | undefined {
    return this.pendingSetups.get(id);
  }

  /** Its agent ended by itself, or none started and none is starting. Not
   *  read from the status: one restarted by a rewind says 'stopped' until its
   *  first prompt. */
  private hasNoAgent(session: ManagedSession): boolean {
    return session.status !== 'sleeping' && (session.queryHandle ? !!session.agentEnded : !session.resolveQueryReady);
  }

  /** Stop an agent that a message should find started again, with what
   *  changed in Settings since. */
  private async startAfresh(session: ManagedSession): Promise<void> {
    const { id } = session;
    // Its API key was changed in Settings since its agent started, which got
    // the old one: this message goes with the one saved now.
    if (session.keyVersion !== undefined && session.keyVersion !== apiKeyVersion(session.adapter.id) && !sleepRefusal(session)) {
      logger.info(`[sendMessage] session=${id} starts its agent again with the changed API key`);
      await this.sleepSession(id);
    }
    // The first message since a /clear starts a conversation, which gets the
    // instructions set in Settings now. An agent with them in its system
    // prompt has to start again for that: not while that would end other work.
    const cleared = session.justCleared;
    session.justCleared = false;
    if (cleared && !session.adapter.capabilities.instructionsByMessage && this.promptSettingsChanged(session)
      // Nor while there is something in it: a steer the agent read counts.
      && !session.eventHistory.some((e) => e.type === 'user_message' || e.type === 'assistant_text' || e.type === 'assistant_tool_use' || e.type === 'thinking')) {
      const refusal = session.status === 'sleeping' || this.hasNoAgent(session) ? null : sleepRefusal(session);
      if (refusal) {
        logger.info(`[sendMessage] session=${id} keeps its instructions: ${refusal}`);
        session.emit?.({ type: 'status', message: 'The instructions changed in Settings wait for a later /clear, so the work this agent still has under way isn\'t cut off.' });
      } else {
        logger.info(`[sendMessage] session=${id} starts its agent again with the changed instructions`);
        // There is nothing in it to go on with, and its prompt is the old one.
        session.providerSessionId = null;
        worktreeManager.saveProviderSessionId(id, '').catch(() => { /* non-fatal */ });
        if (!this.hasNoAgent(session)) await this.sleepSession(id);
      }
    }
  }

  /**
   * Resolve once the session has a live query handle. If none is installed
   * but a new query is being initialized (e.g. right after stop), waits for it
   * to become ready. An agent that is asleep, has ended or didn't start is
   * started again first. Returns false when there is nothing to send to.
   * One message at a time, so they reach the agent in the order they came.
   */
  private async awaitQueryHandle(session: ManagedSession): Promise<boolean> {
    const before = session.awaitingHandle;
    const mine = (async () => {
      await before?.catch(() => false);
      return this.findQueryHandle(session);
    })();
    session.awaitingHandle = mine;
    try {
      return await mine;
    } finally {
      if (session.awaitingHandle === mine) session.awaitingHandle = null;
    }
  }

  private async findQueryHandle(session: ManagedSession): Promise<boolean> {
    const id = session.id;
    const QUERY_READY_TIMEOUT_MS = 30_000;
    // A Stop is under way. If the agent doesn't stop it is ended, and would
    // take this prompt with it.
    if (session.interruptSettled) await within(session.interruptSettled, QUERY_READY_TIMEOUT_MS);
    await this.startAfresh(session);
    // A message for a sleeping conversation wakes it; the send then waits for
    // the restarted agent like a send right after a stop does.
    if (session.status === 'sleeping') this.wake(session);
    else if (!session.destroying && this.hasNoAgent(session)) this.restartEnded(session);
    if (!session.queryHandle && session.queryReady) {
      logger.debug(`[sendMessage] session=${id} waiting for queryHandle after stop`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), QUERY_READY_TIMEOUT_MS);
      });
      let result: unknown;
      try {
        result = await Promise.race([session.queryReady, timeout]);
        // The start is waiting for the user, and so does the message.
        while (result === 'timeout' && session.askingProjectSettings) {
          await session.askingProjectSettings;
          result = await Promise.race([session.queryReady, new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), QUERY_READY_TIMEOUT_MS); })]);
        }
      } finally {
        clearTimeout(timer);
      }
      if (result === 'timeout' || !session.queryHandle) {
        logger.warn(`[sendMessage] session=${id} timed out waiting for queryHandle`);
        return false;
      }
    }

    if (!session.queryHandle) {
      logger.debug(`[sendMessage] session=${id} no queryHandle`);
      return false;
    }
    return true;
  }

  /**
   * Send `content` into the turn that is running now (a steer), for the agent
   * to read once its current tool calls finish. It joins the history only
   * when the agent reads it, as a user_message marked `steer`, so the thread
   * shows it where the agent took it in (settleSteer). It takes no
   * checkpoint: it is part of the turn already running. Text only.
   *
   * Returns why it didn't go, so the renderer can queue it instead: there
   * is no turn running to take it, or the agent can't steer. Nor does it go
   * while the agent is due the thread's transcript, which only a message
   * carries, but for into the turn that has it. `uuid` is the
   * renderer's name for it, a UUID, which the user_message carries.
   */
  steerMessage(id: string, content: string, uuid: string): 'steered' | 'not-running' | 'unsupported' {
    const session = this.sessions.get(id);
    const handle = session?.queryHandle;
    if (!session || !handle || session.destroying) return 'not-running';
    if (!session.adapter.capabilities.steering || typeof handle.steer !== 'function') return 'unsupported';
    // The window was reloaded, and doesn't know that the agent has it still:
    // it is read, or given back, as before.
    if (session.pendingSteers?.has(uuid)) return 'steered';
    // Only into a turn the agent is running. A prompt still waiting for its
    // checkpoint hasn't reached it, and a stop is under way.
    if (session.turnHandle !== handle || session.unsentPrompts?.size || session.interrupting) return 'not-running';
    const { handoffSent } = session;
    if (!(handoffSent?.handle === handle && !handoffSent.behindTurn) && pendingHandoff(session.eventHistory)) return 'not-running';
    // The renderer names it, so it can match the read that comes back.
    if (!content.trim() || !WINDOW_UUID.test(uuid)) return 'not-running';
    // This agent let it go, and can pass over a uuid it has had.
    if (session.returnedSteers?.get(uuid)?.handle === handle) return 'not-running';
    const steers = session.pendingSteers ??= new Map();
    steers.set(uuid, { text: content, sentAt: Date.now(), handle });
    try {
      handle.steer({ text: content }, uuid);
    } catch (e) {
      steers.delete(uuid);
      logger.warn(`[steerMessage] session=${id} steer failed:`, e);
      return 'not-running';
    }
    logger.debug(`[steerMessage] session=${id} steered uuid=${uuid}`);
    return 'steered';
  }

  /** Send the agent a note of Grove's own in the turn that is running.
   *  Tracked like a steer: one sent as a prompt would wait in the agent's
   *  queue, and run as a turn of its own after a Stop. */
  private steerNote(session: ManagedSession, handle: AgentQueryHandle, text: string): void {
    if (session.queryHandle !== handle || typeof handle.steer !== 'function') return;
    const uuid = crypto.randomUUID();
    try {
      handle.steer({ text }, uuid);
      (session.pendingSteers ??= new Map()).set(uuid, { text, sentAt: Date.now(), handle, own: true });
    } catch (e) {
      logger.warn(`[steerNote] session=${session.id} steer failed:`, e);
    }
  }

  /** The agent read a steer, or let it go unread. */
  private settleSteer(session: ManagedSession, event: { type: 'steer_read' | 'steer_dropped'; uuid: string }) {
    if (event.type === 'steer_dropped') {
      const steer = session.pendingSteers?.get(event.uuid);
      if (!steer) return;
      session.pendingSteers!.delete(event.uuid);
      (session.returnedSteers ??= new Map()).set(event.uuid, { text: steer.text, sentAt: steer.sentAt, handle: steer.handle });
      if (steer.own) return;
      session.emit?.({ type: 'steer_returned', steers: [{ uuid: event.uuid, text: steer.text }] });
      return;
    }
    // A steer given back and then read after all is still recorded: the
    // renderer takes it off its queue when this arrives.
    const steer = session.pendingSteers?.get(event.uuid) ?? session.returnedSteers?.get(event.uuid);
    if (!steer) return;
    session.pendingSteers?.delete(event.uuid);
    session.returnedSteers?.delete(event.uuid);
    session.emit?.({ type: 'user_message', text: steer.text, uuid: event.uuid, at: steer.sentAt, steer: true });
  }

  /** Give the steers the agent never read back to the window's queue: a
   *  Stop came first (`stopped`), or the agent (`handle`'s run, or any)
   *  went away. */
  private returnUnreadSteers(session: ManagedSession, stopped: boolean, handle?: AgentQueryHandle) {
    const pending = session.pendingSteers;
    if (!pending?.size) return;
    const back: { uuid: string; text: string }[] = [];
    for (const [uuid, steer] of pending) {
      if (handle && steer.handle !== handle) continue;
      pending.delete(uuid);
      (session.returnedSteers ??= new Map()).set(uuid, { text: steer.text, sentAt: steer.sentAt, handle: steer.handle });
      if (!steer.own) back.push({ uuid, text: steer.text });
    }
    if (back.length === 0) return;
    logger.debug(`[steers] session=${session.id} ${back.length} unread steer(s) back to the queue${stopped ? ' (stopped)' : ''}`);
    session.emit?.({ type: 'steer_returned', steers: back, ...(stopped ? { stopped: true as const } : {}) });
  }

  /** Prompts on their way to an agent, per thread: waiting on its setup, its
   *  agent or the checkpoint. A Stop marks them, and they aren't sent. Kept
   *  here, not on the session, which a new thread doesn't have yet. */
  private sending = new Map<string, Set<{ stopped: boolean; uuid?: string }>>();

  /** Stop the thread's prompts that haven't reached the agent yet. */
  private stopSending(id: string): void {
    for (const send of this.sending.get(id) ?? []) send.stopped = true;
  }

  /** Whether a prompt other than `than` is on its way to the agent. */
  private sendingAnother(id: string, than?: { stopped: boolean }): boolean {
    return [...this.sending.get(id) ?? []].some((send) => send !== than && !send.stopped);
  }

  /** Send a prompt. True once the agent has it; false when the session is
   *  gone or never connected; 'nothing-to-send' when every attachment was
   *  left out and nothing was typed; 'stopped' when a Stop came before the
   *  agent had it (it joins the history, as a turn that ended).
   *  `opts.continued`: Continue on a cut-off turn sent it (cut-off.ts); the
   *  thread marks it so. `opts.replaces`: the messages (their uuids) a usage
   *  limit turned away that this one sends again. It takes their place, so
   *  the thread doesn't have it twice. `opts.uuid`: the window's name for it,
   *  which its user_message gets. The window offers a message again after a
   *  restart or a crash unless it knows that main had it, so one that is on
   *  its way ('sending') or in the history ('sent-before') doesn't go twice. */
  async sendMessage(
    id: string,
    content: string,
    images?: import('../shared/types.js').ImageAttachment[],
    files?: import('../shared/types.js').FileAttachment[],
    opts: { continued?: boolean; replaces?: string[]; uuid?: string } = {},
  ): Promise<boolean | 'nothing-to-send' | 'stopped' | 'sending' | 'sent-before'> {
    const uuid = opts.uuid && WINDOW_UUID.test(opts.uuid) ? opts.uuid : undefined;
    const send = { stopped: false, uuid };
    const sending = this.sending.get(id) ?? new Set();
    if (uuid && [...sending].some((other) => other.uuid === uuid)) return 'sending';
    this.sending.set(id, sending.add(send));
    try {
      return await this.sendPrompt(id, content, images, files, opts, send);
    } finally {
      sending.delete(send);
      if (sending.size === 0) this.sending.delete(id);
    }
  }

  private async sendPrompt(
    id: string,
    content: string,
    images: import('../shared/types.js').ImageAttachment[] | undefined,
    files: import('../shared/types.js').FileAttachment[] | undefined,
    opts: { continued?: boolean; replaces?: string[] },
    send: { stopped: boolean; uuid?: string },
  ): Promise<boolean | 'nothing-to-send' | 'stopped' | 'sent-before'> {
    // When it was sent, for the thread to show. Taken before the waits below
    // (setup, a wake), which can take minutes.
    const sentAt = Date.now();
    let session = this.sessions.get(id);

    // The session object is created at the end of setup; a prompt that
    // arrives during worktree creation or dependency install has nowhere to
    // go yet. Wait for setup to settle and look the session up again. A
    // window reloaded during the checks sends before the setup's other steps.
    for (let setup = this.pendingSetups.get(id); !session && setup; setup = this.pendingSetups.get(id)) {
      logger.debug(`[sendMessage] session=${id} waiting for session setup`);
      await setup;
      session = this.sessions.get(id);
    }

    if (!session) {
      logger.debug(`[sendMessage] session=${id} no session`);
      return false;
    }

    if (send.uuid && session.eventHistory.some((e) => e.type === 'user_message' && e.uuid === send.uuid)) return 'sent-before';

    if (!(await this.awaitQueryHandle(session)) || session.destroying) return false;

    // The last turn's suggestion is no longer wanted.
    this.promptSuggestions.cancel(id);

    // A new turn supersedes any pending interrupt: don't let a stale flag
    // sanitize this turn's genuine result.
    session.interrupting = false;
    // The context size after a compaction is no longer wanted: this turn's
    // reply brings a newer one, and a /clear starts a new conversation.
    session.compacted = null;

    // Record in event history with UUID for checkpoint tracking.
    // Use emit() which handles eventHistory, disk persistence, and renderer notification.
    // Attached images and files are saved to disk and the event refers to
    // them, so the thread can show them again when the conversation is
    // reopened, and an agent can be given a file's path.
    const uuid = send.uuid ?? crypto.randomUUID();
    // The composer only offers attachments to agents that take images; this
    // catches any that arrive anyway (a paste racing an agent switch).
    if (images?.length && !session.adapter.capabilities.imageAttachments) {
      session.emit?.({ type: 'status', level: 'warning', message: `${session.adapter.displayName} can't take images, so the attached image${images.length > 1 ? 's were' : ' was'} left out.` });
      images = undefined;
    }
    const storedImages = images?.length ? await saveImages(id, images) : [];
    const savedFiles = files?.length ? await saveFiles(id, files) : [];
    // Closed or deleted meanwhile: its history has ended (see shutDown).
    if (session.destroying) return false;
    if (files && savedFiles.length < files.length) {
      const lost = files.length - savedFiles.length;
      session.emit?.({ type: 'status', level: 'warning', message: `${lost === 1 ? 'An attached file' : `${lost} attached files`} could not be saved, so ${lost === 1 ? 'it was' : 'they were'} left out. See the log for details.` });
    }
    // Nothing typed and every attachment left out: an empty prompt would
    // only fail at the agent. Refused before it joins the history, so the
    // thread keeps no turn that never ran.
    if (!content.trim() && !images?.length && savedFiles.length === 0) {
      logger.debug(`[sendMessage] session=${id} nothing left to send`);
      return 'nothing-to-send';
    }
    // Read before this message joins the history.
    const audioInHistory = savedFiles.length > 0 ? audioSentInline(session.eventHistory) : 0;
    const userEvent: Extract<AgentEvent, { type: 'user_message' }> = {
      type: 'user_message', text: content, uuid, at: sentAt,
      ...(opts.continued && { continued: true as const }),
      ...(storedImages.length > 0 && { images: storedImages }),
      ...(savedFiles.length > 0 && { files: savedFiles.map((f) => f.stored) }),
    };
    // The thread is mid-turn from here, as its history now says, though the
    // prompt reaches the agent only after the checkpoint (see turnInFlight).
    const unsent = session.unsentPrompts ??= new Set();
    unsent.add(uuid);
    // Reached the agent: else the history gets the end of the turn it never
    // started (finally below).
    let delivered = false;
    try {
      session.emit?.(userEvent);
      // After it joined, so the log never has neither.
      const replaced = (e: AgentEvent) => e.type === 'user_message' && !!e.uuid && opts.replaces?.includes(e.uuid) === true;
      if (session.eventHistory.some(replaced)) {
        void this.events.replace(session, session.eventHistory.map((e) => (replaced(e) ? { type: 'sent_again' } : e)));
      }

      // Snapshot the working tree before the agent gets the prompt. The capture
      // is awaited on purpose: fired concurrently, the agent could start editing
      // files while `git add -A` is still scanning, and the "before this turn"
      // checkpoint would silently include part of the turn. capture() never
      // throws; a false result means there is no checkpoint for this message,
      // which the thread shows so a later rewind attempt is not a surprise.
      // Label the checkpoint with what the chat shows, not attached file content.
      const unread = new Set<string>();
      const captured = await session.checkpoints.capture(id, session.worktreePath, uuid, userEventText(userEvent), (leftOut) => {
        for (const l of leftOut) if (l.why === 'unreadable') unread.add(l.path);
      });
      if (session.destroying) return false;
      // Without git there are no checkpoints to capture, so nothing failed.
      if (captured) {
        session.checkpointFailing = false;
        const files = [...unread].filter((file) => !session.checkpointUnread?.has(file));
        session.checkpointUnread = unread;
        if (files.length > 0) {
          session.emit?.({
            type: 'status',
            level: 'warning',
            message: `Couldn't read ${someOf(files)} for this message's checkpoint, as another program may have ${files.length === 1 ? 'it' : 'them'} open. A rewind to here leaves ${files.length === 1 ? 'it as it is' : 'them as they are'}.`,
          });
        }
      } else if (session.gitBacked) {
        logger.warn(`Checkpoint capture failed for ${id} uuid=${uuid}`);
        if (!session.checkpointFailing) {
          session.checkpointFailing = true;
          session.emit?.({
            type: 'error',
            message: 'Checkpoint could not be captured for this message, so rewinding to it will not be available. Later messages won\'t get one either until git works again. See the log for the git error.',
          });
        }
      }
      // The query may have been torn down while the snapshot ran (a model
      // switch); if a replacement is starting, hand the prompt to that one.
      const ready = send.stopped || await this.awaitQueryHandle(session);
      if (!ready || session.destroying) return false;
      // Stopped before the agent had it: the thread showed it stop, so the
      // agent mustn't start on it now. Nothing below waits.
      if (send.stopped) {
        logger.debug(`[sendMessage] session=${id} stopped before the agent had the prompt`);
        return 'stopped';
      }
      const queryHandle = session.queryHandle!;

      const sessionId = session.providerSessionId ?? '';
      logger.debug(`[sendMessage] session=${id} sending to adapter, providerSessionId=${sessionId || '(not yet initialized)'}${images?.length ? ` with ${images.length} image(s)` : ''}${savedFiles.length ? ` with ${savedFiles.length} file(s)` : ''}`);
      // Whether the agent was already in a turn, which a failed send leaves running.
      const turnRunning = session.turnHandle === queryHandle;
      try {
        // Takes over from unsentPrompts (cleared below, in the same tick).
        session.turnHandle = queryHandle;
        promptSent(session.limits);
        this.watchTurnFiles(session);
        // A slash command must lead the text, so the notes below wait for the
        // next message.
        const command = isSlashCommand(content, session.systemInfo?.slashCommands);
        // After a switch the user wanted a transcript for, messages carry it
        // ahead of what they typed until a turn shows the agent has it; the
        // thread shows only theirs. A second message in the same turn doesn't
        // repeat it. Decided and written now, not before the waits above: the
        // user may have switched meanwhile, or the agent said as it started
        // that it lost the session it was to carry on in.
        const withNote = !command && !(turnRunning && session.handoffSent?.handle === queryHandle)
          && pendingHandoff(session.eventHistory) !== null;
        const note = withNote ? this.handoffNote(session, uuid) : '';
        // A project linked or unlinked since the last message, and
        // conventions changed since the agent was given them.
        const { conventionsNote } = session;
        const linkNote = command ? null : `${session.linkNote ?? ''}${conventionsNote?.text ?? ''}` || null;
        const text = `${linkNote ?? ''}${content}`;
        const message: UserMessage = {
          text: `${note}${text}`,
          // With the path of each saved copy when every one was saved (so the
          // lists line up), for an agent that can't take images.
          images: images?.map((img, i) => {
            const saved = storedImages.length === images.length ? imagePath(id, storedImages[i].file) : null;
            return saved ? { ...img, path: saved.path } : img;
          }),
          // Only a clip that may go inline carries its data; the rest go by path.
          ...(savedFiles.length > 0 && {
            files: savedFiles.map(({ stored, path, data }) => ({
              name: stored.name, mediaType: stored.mediaType, size: stored.size, path,
              ...(inlineAudioType(stored) ? { data } : {}),
            })),
            ...(audioInHistory > 0 && { audioInHistory }),
          }),
          ...(withNote && { handoff: { ifNew: `${this.handoffNote(session, uuid, true)}${text}` } }),
        };
        if (withNote) session.handoffSent = { handle: queryHandle, behindTurn: turnRunning };
        else if (!turnRunning) session.handoffSent = undefined;
        queryHandle.sendMessage(message);
        if (turnRunning) session.promptBehindTurn = queryHandle;
        // A stopped turn's result may still be to come, and doesn't settle
        // what that turn's prompt said: the saved copy goes here instead.
        const unsettled = !turnRunning && !!session.turnLinkNote;
        session.turnLinkNote = linkNote ?? (turnRunning ? session.turnLinkNote : null);
        if (linkNote) session.linkNote = null;
        if (unsettled) this.keepLinkNote(session);
        if (linkNote && conventionsNote) {
          session.conventionsNote = null;
          this.toldConventions(session, conventionsNote.digest);
        }
        if (session.promptsBeforeInit?.handle === queryHandle) session.promptsBeforeInit.prompts.push(message);
        logger.debug(`[sendMessage] session=${id} sent successfully`);
        // Update last-active timestamp (fire-and-forget)
        worktreeManager.updateLastActive(id).catch(() => {});
        delivered = true;
        return true;
      } catch (e) {
        console.error(`[sendMessage] session=${id} send FAILED:`, e);
        logger.warn(`Failed to send message to session ${id}:`, e);
        // It never reached the agent, so it started no turn.
        if (!turnRunning && session.turnHandle === queryHandle) session.turnHandle = null;
        return false;
      }
    } finally {
      // Gone to the agent (turnHandle has it now), or given up on.
      unsent.delete(uuid);
      // Given up on, with nothing else under way: the history says its turn
      // ended, as the window was told (ipc's notDelivered), so the next start
      // doesn't take it for a turn a crash cut off (cut-off.ts). A close
      // writes its own (shutDown). Not one stopped with the next prompt on
      // its way: the window would take that one's turn for over.
      if (!delivered && !session.destroying && !turnInFlight(session) && !(send.stopped && this.sendingAnother(id, send))) session.emit?.({ type: 'process_exit' });
    }
  }

  /**
   * Resolve a pending permission request.
   * Returns true if the permission was found and resolved, false if it was
   * already resolved or the session/request no longer exists (e.g. timed out).
   */
  respondToPermission(id: string, decision: PermissionDecision): boolean | Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session) return false;
    return decision.images?.length || decision.files?.length ? answerWithFiles(session, decision) : answerPermission(session, decision);
  }

  /** Answer a pending MCP elicitation. Returns false when it already
   *  resolved (answered, cancelled or timed out). */
  respondToElicitation(id: string, requestId: string, response: McpElicitationResponse): boolean {
    const session = this.sessions.get(id);
    return !!session && answerElicitation(session, requestId, response);
  }

  /** Continue past a reached limit, or stop the turn. False when the
   *  question already ended (answered, stopped or timed out). */
  respondToLimit(id: string, requestId: string, decision: LimitDecision): boolean {
    const session = this.sessions.get(id);
    return !!session && answerLimit(session.limits, requestId, decision);
  }

  /** What the limit gate needs for a tool call in `session`. Settings are
   *  read each time, so a changed limit applies to the next tool call. */
  private limitGate(session: ManagedSession): LimitGateContext {
    const emit = session.emit ?? this.createEmitter(session);
    return {
      limits: session.limits,
      get settings() { return settings.getSettings(); },
      emit: (event) => {
        emit(event);
        // Letting the thread past its spend limit is saved with its spend.
        if (event.type === 'limit_resolved' && event.limit === 'threadSpend' && event.decision === 'continue') {
          this.saveThreadLimits(session);
        }
      },
      stopTurn: () => {
        this.stopAtLimit(session).catch((e) => logger.warn(`[limits] could not stop ${session.id}:`, e));
      },
    };
  }

  /** Stop the turn at a limit, and its background agents, which an interrupt
   *  leaves running. */
  private async stopAtLimit(session: ManagedSession): Promise<void> {
    const { id, queryHandle: handle } = session;
    for (const taskId of runningAgents(session)) {
      handle?.stopTask?.(taskId).catch((e: unknown) => logger.warn(`[limits] could not stop a background agent of ${id}:`, e));
    }
    if (turnInFlight(session)) await this.interruptQuery(id);
    // Only its background agents were at work. An interrupt ends with this
    // too, so the window takes prompts from the thread again.
    else session.emit?.({ type: 'mode_sync', mode: session.permissionMode, source: 'session' });
  }

  private saveMode(id: string, mode: PermissionMode): void {
    worktreeManager.savePermissionMode(id, mode).catch((e) => {
      logger.warn(`Failed to persist permission mode for ${id}:`, e);
    });
  }

  /** Switch a thread's permission mode, at once and for when it is reopened.
   *  Rejects, leaving it in the mode it was in, when it can't have that one
   *  or the agent didn't take it: the window then shows the old one again. */
  async setMode(id: string, mode: string): Promise<void> {
    // Picked while the thread is still being set up, which can take two steps.
    while (!this.sessions.has(id) && this.hasPendingSetup(id)) await this.setupSettled(id);
    const session = this.sessions.get(id);
    if (!session) throw new Error('This thread has no agent running');
    // Only modes the agent offers. The value comes over IPC, and anything else
    // (e.g. the SDK's bypassPermissions) would be passed to the SDK as-is.
    const offered = session.adapter.getControls(session.model).find((d) => d.id === CONTROL_IDS.permissionMode)?.options;
    if (!isPermissionMode(mode) || (offered && !offered.some((o) => o.value === mode))) {
      throw new Error(`${session.adapter.displayName} has no such mode on this model: ${mode}`);
    }

    const prevMode = session.permissionMode;

    // Always update permissionMode on the session so it persists across
    // stop/restart cycles — even when queryHandle is temporarily null.
    session.permissionMode = mode;
    this.saveMode(id, mode);

    // Entering read-safe mode with a live query: the sandbox is only applied
    // at query start, so until the next (re)start the read-only classifier is
    // the sole protection layer. Surface that honestly.
    // An agent Grove can't sandbox never gets one, restart or not.
    if (mode === 'readSafe' && prevMode !== 'readSafe' && session.queryHandle && !session.sandbox) {
      const canSandbox = session.adapter.capabilities.sandbox === true;
      // Once: the mode can go round many times.
      if (canSandbox && !session.eventHistory.some((e) => e.type === 'status' && e.message === READ_SAFE_BEFORE_RESTART)) {
        session.emit?.({ type: 'status', level: 'warning', message: READ_SAFE_BEFORE_RESTART });
      }
      if (!hasSandboxWarning(session.eventHistory)) {
        session.emit?.({ type: 'status', level: 'warning', message: readSafeWarning(canSandbox) });
      }
    }

    // Pass the mode to the adapter so the SDK is kept in sync.
    const handle = session.queryHandle;
    try {
      await handle?.setPermissionMode?.(mode);
    } catch (e) {
      logger.warn(`Failed to set mode for session ${id}:`, e);
      // Another choice was made meanwhile, or the agent has gone: the next one
      // starts in this mode.
      if (session.permissionMode !== mode || session.queryHandle !== handle || session.agentEnded) return;
      session.permissionMode = prevMode;
      this.saveMode(id, prevMode);
      throw e;
    }
  }

  async setModel(id: string, model?: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || !model) return;
    // No live query to update yet (idle/not started) — just record the choice
    // so the next runQuery picks it up.
    if (!session.queryHandle?.setModel) {
      session.model = model;
      worktreeManager.saveModel(id, model).catch((e) => {
        logger.warn(`Failed to persist model for ${id}:`, e);
      });
      return;
    }
    const { adapter } = session;
    try {
      await session.queryHandle.setModel(model);
      // Switched to another agent meanwhile, which has models of its own.
      if (session.adapter !== adapter) return;
      // Persist only after the live switch succeeds so it survives
      // stop/restart and resume cycles without diverging from the SDK.
      session.model = model;
      worktreeManager.saveModel(id, model).catch((e) => {
        logger.warn(`Failed to persist model for ${id}:`, e);
      });
      const before = session.controls;
      const controls = this.reconcileControls(session);
      // Values reset for the new model (e.g. an effort level it doesn't
      // offer) must reach the live query too, or the badge and the
      // provider disagree until the next query start.
      for (const [controlId, value] of Object.entries(controls.values)) {
        if (before[controlId] === value || !session.queryHandle.setControl) continue;
        try {
          await session.queryHandle.setControl(controlId, value);
        } catch (e) {
          logger.warn(`Failed to apply ${controlId}=${value} after model switch for ${id}:`, e);
        }
      }
      session.emit?.({ type: 'controls_sync', ...controls });
    } catch (e) {
      logger.warn(`Failed to set model for session ${id}:`, e);
      throw e;
    }
  }

  /**
   * Descriptors for the session's current model plus recorded values. Values
   * that are no longer offered (e.g. after switching to a model without fast
   * mode) are reset to the descriptor default so the renderer and the next
   * query start never see an option the provider can't honour.
   */
  private reconcileControls(session: ManagedSession): SessionControls {
    const descriptors = session.adapter.getControls(session.model);
    const values: Record<string, string> = {};
    for (const d of descriptors) {
      if (d.id === CONTROL_IDS.permissionMode) {
        // The permission mode lives in its own field, but it is still a
        // per-model option (native auto mode is not offered on every model),
        // so it falls back the same way — and the SDK and renderer are told.
        if (!d.options.some((o) => o.value === session.permissionMode)) {
          this.setMode(session.id, d.default).catch(() => { /* logged there */ });
          session.emit?.({ type: 'mode_sync', mode: session.permissionMode, source: 'session' });
        }
        continue;
      }
      const current = session.controls[d.id];
      values[d.id] = current !== undefined && d.options.some((o) => o.value === current) ? current : d.default;
    }
    session.controls = values;
    return { descriptors, values };
  }

  /** Record the model the provider resolved, normalised back to a known
   *  picker id. The SDK reports a dated alias (e.g. "claude-opus-4-8-
   *  20260101") which must not leak into session.model, or it would
   *  break picker highlighting and round-trip the wrong string on
   *  restart. Only overwrite when we recognise it. */
  private recordModel(session: ManagedSession, model: string): void {
    const normalized = normalizeModelId(model, session.adapter);
    if (!normalized || normalized === session.model) return;
    session.model = normalized;
    worktreeManager.saveModel(session.id, normalized).catch((e) => {
      logger.warn(`Failed to persist model for ${session.id}:`, e);
    });
  }

  /** Give `handle` what the user picked after its start() was handed `given`:
   *  with no agent yet to tell, a pick is only recorded. */
  private applyPicksSince(session: ManagedSession, handle: AgentQueryHandle, given: Pick<ManagedSession, 'model' | 'permissionMode' | 'controls'>): void {
    const tell = (what: string, telling: Promise<void> | void | undefined) => {
      Promise.resolve(telling).catch((e) => logger.warn(`Failed to apply the ${what} picked while the agent of ${session.id} started:`, e));
    };
    const { model, permissionMode, controls } = session;
    if (model && model !== given.model) tell('model', handle.setModel?.(model));
    if (permissionMode !== given.permissionMode) tell('mode', handle.setPermissionMode?.(permissionMode));
    for (const { id, default: unset } of session.adapter.getControls(model)) {
      const value = controls[id] ?? unset;
      if (id !== CONTROL_IDS.permissionMode && value !== (given.controls[id] ?? unset)) tell(id, handle.setControl?.(id, value));
    }
  }

  /** Record control values the agent changed by itself. Only values its
   *  descriptors offer count; nothing is sent back to the agent. */
  private applyAgentControls(session: ManagedSession, values: Record<string, string>): void {
    const descriptors = session.adapter.getControls(session.model);
    let changed = false;
    for (const [controlId, value] of Object.entries(values)) {
      if (controlId === CONTROL_IDS.permissionMode || session.controls[controlId] === value) continue;
      const d = descriptors.find((x) => x.id === controlId);
      if (!d?.options.some((o) => o.value === value)) continue;
      session.controls = { ...session.controls, [controlId]: value };
      changed = true;
    }
    if (changed) session.emit?.({ type: 'controls_sync', ...this.reconcileControls(session) });
  }

  /** Controls for a session. One that isn't running (asleep, closed, or never
   *  restored) gets the descriptors of the agent and model its manifest
   *  records, so a Gemini CLI conversation doesn't show Claude Code's
   *  controls. Only an unknown id falls back to the default agent, so the
   *  status bar still has something to render. */
  async getControls(id: string): Promise<SessionControls> {
    const live = this.sessions.get(id);
    if (live) return this.reconcileControls(live);
    const { adapterType, model } = await worktreeManager.getAgentAndModel(id).catch(() => ({ adapterType: undefined, model: undefined }));
    // It may have started while the manifest was read.
    const started = this.sessions.get(id);
    if (started) return this.reconcileControls(started);
    // An agent that is gone has no controls; another agent's would mislead.
    const adapter = adapterType ? adapterRegistry.get(adapterType) : adapterRegistry.getDefault();
    return { descriptors: adapter?.getControls(model ?? null) ?? [], values: {} };
  }

  async setControl(id: string, controlId: string, value: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    if (controlId === CONTROL_IDS.permissionMode) {
      throw new Error('permissionMode is set through setMode');
    }
    const descriptor = session.adapter.getControls(session.model).find((d) => d.id === controlId);
    if (!descriptor) throw new Error(`Unknown control "${controlId}" for ${session.adapter.displayName}`);
    if (!descriptor.options.some((o) => o.value === value)) {
      throw new Error(`"${value}" is not a valid ${descriptor.label} option for ${session.model ?? 'the default model'}`);
    }
    // Record even without a live handle so the next query start picks it up
    session.controls = { ...session.controls, [controlId]: value };
    if (session.queryHandle?.setControl) {
      try {
        await session.queryHandle.setControl(controlId, value);
      } catch (e) {
        logger.warn(`Failed to set ${controlId} for session ${id}:`, e);
        throw e;
      }
    }
    session.emit?.({ type: 'controls_sync', ...this.reconcileControls(session) });
  }

  /** Plan usage for the session's provider; null without a live query or when
   *  the adapter cannot report it. Failures are logged, never surfaced — the
   *  popover treats null as "nothing to show". Each answer is saved for
   *  getCachedUsage. */
  async getUsage(id: string): Promise<ProviderUsage | null> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.getUsage || session.adapter.capabilities.usage !== true) return null;
    try {
      const usage = await session.queryHandle.getUsage();
      if (usage) saveUsageSnapshot(session.adapter.id, usage);
      return usage;
    } catch (e) {
      logger.warn(`Failed to fetch usage for session ${id}:`, e);
      return null;
    }
  }

  async listMcpServers(id: string): Promise<McpServerInfo[]> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.listMcpServers) return [];
    try {
      const servers = await session.queryHandle.listMcpServers();
      // None means no live status to the renderer, which keeps the last.
      if (servers.length > 0) this.noteMcpServers(session, servers);
      return servers;
    } catch (e) {
      logger.warn(`Failed to list MCP servers for session ${id}:`, e);
      return [];
    }
  }

  async getMcpContextCost(id: string): Promise<McpServerContextCost[]> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.getMcpContextCost) return [];
    try {
      return await session.queryHandle.getMcpContextCost();
    } catch (e) {
      logger.warn(`Failed to read MCP context cost for session ${id}:`, e);
      return [];
    }
  }

  async reconnectMcpServer(id: string, serverName: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.reconnectMcpServer) {
      throw new Error('MCP server control is not available for this thread');
    }
    const handle = session.queryHandle;
    try {
      await this.inMcpReconnectQueue(session, () => handle.reconnectMcpServer!(serverName));
    } catch (e) {
      logger.warn(`Failed to reconnect MCP server "${serverName}" for session ${id}:`, e);
      throw e;
    }
  }

  async authenticateMcpServer(id: string, serverName: string): Promise<McpAuthStartResult> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.authenticateMcpServer) {
      throw new Error('MCP sign-in is not available for this thread');
    }
    try {
      const result = await session.queryHandle.authenticateMcpServer(serverName);
      if (result.authUrl && result.callbackExpected) {
        (session.mcpSignInsStarted ??= new Map()).set(serverName, Date.now());
      }
      return result;
    } catch (e) {
      logger.warn(`Failed to start sign-in for MCP server "${serverName}" in session ${id}:`, e);
      throw e;
    }
  }

  async setMcpServerEnabled(id: string, serverName: string, enabled: boolean): Promise<void> {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.setMcpServerEnabled) {
      throw new Error('MCP server control is not available for this thread');
    }
    try {
      await session.queryHandle.setMcpServerEnabled(serverName, enabled);
    } catch (e) {
      logger.warn(`Failed to ${enabled ? 'enable' : 'disable'} MCP server "${serverName}" for session ${id}:`, e);
      throw e;
    }
  }

  /**
   * Reconnect the MCP servers that are down (needs-auth or failed) in every
   * live thread on the same agent as thread `id`. Threads on one agent share
   * its sign-ins, so a server signed in to in one thread can come back in the
   * others without restarting them. With `serverName`, only that server, and
   * only in the other threads: it was just brought back in this one.
   *
   * Resolves once thread `id` is done. The other threads go on in the
   * background, one at a time, and send their new status with
   * AGENT_MCP_STATUS. A thread in the middle of a turn, or starting up,
   * waits for the turn to end, so its tools don't change under it. A server
   * with a browser sign-in under way is left alone. Failures are logged, not
   * thrown: a server that still can't connect just stays down.
   */
  async reconnectDownMcpServers(id: string, serverName?: string): Promise<void> {
    const origin = this.sessions.get(id);
    if (!origin) return;
    const only = serverName === undefined ? 'all' : new Set([serverName]);
    if (only === 'all') await this.reconnectDownMcpServersIn(origin, only);
    const others = [...this.sessions.values()].filter((s) => s !== origin && s.adapter.id === origin.adapter.id);
    void (async () => {
      for (const session of others) await this.reconnectDownMcpServersIn(session, only);
    })();
  }

  /** Reconnect `session`'s down servers out of `only`, or hold them until its
   *  turn ends. Never throws. */
  private async reconnectDownMcpServersIn(session: ManagedSession, only: Set<string> | 'all'): Promise<void> {
    // Closing, or no agent running (its handle may still be set).
    if (session.destroying || this.sessions.get(session.id) !== session) return;
    if (session.status === 'stopped' || session.status === 'error') return;
    // A thread starting up counts as mid-turn: its agent may have tried its
    // servers before the sign-in was saved.
    if (this.isMidTurn(session.id)) {
      if (session.adapter.mcp?.controls.reconnect) this.holdMcpReconnects(session, only);
      return;
    }
    const handle = session.queryHandle;
    if (!handle?.listMcpServers || !handle.reconnectMcpServer) return;
    await this.inMcpReconnectQueue(session, async () => {
      try {
        const now = Date.now();
        const down = (await handle.listMcpServers!()).filter((s) =>
          isMcpServerDown(s.status) && (only === 'all' || only.has(s.name))
          // A reconnect could cancel a browser sign-in still under way.
          && now - (session.mcpSignInsStarted?.get(s.name) ?? 0) >= MCP_SIGN_IN_TIMEOUT_MS);
        if (down.length === 0) return;
        for (const [i, server] of down.entries()) {
          if (session.destroying || session.queryHandle !== handle) return;
          // A turn started meanwhile: the rest wait for it to end.
          if (this.isMidTurn(session.id)) {
            this.holdMcpReconnects(session, new Set(down.slice(i).map((s) => s.name)));
            return;
          }
          await handle.reconnectMcpServer!(server.name).catch((e) => {
            logger.debug(`MCP server "${server.name}" is still down in session ${session.id}:`, e);
          });
        }
        if (session.destroying || session.queryHandle !== handle) return;
        this.sendMcpStatus(session, await handle.listMcpServers!());
      } catch (e) {
        logger.warn(`Failed to reconnect MCP servers for session ${session.id}:`, e);
      }
    });
  }

  /**
   * Ask an agent that has just started for its MCP servers and slash
   * commands (skills among them), and again as the servers still connecting
   * finish. Claude Code's own report of them (system_init) only comes with
   * the first prompt, so a thread woken from sleep or reopened showed none,
   * or the ones it last reported, until a message was sent. Commands are
   * asked twice, as it starts and one poll later, in case it hadn't loaded
   * them all, and not once it has sent its own report. All of it ends once
   * this run is replaced (a stop, a sleep, a close). An agent that can't
   * list them reports them as it starts.
   */
  private async reportOnStart(session: ManagedSession, handle: AgentQueryHandle): Promise<void> {
    if (!handle.listMcpServers && !handle.listSlashCommands) return;
    const current = () => session.queryHandle === handle && !session.destroying;
    // Its last report's, for what it can only name that way (see
    // listSlashCommands), not what an ask below put there.
    const lastReported = session.systemInfo?.slashCommands ?? [];
    let sentServers = '';
    for (let i = 0; i < this.mcpStartPolls; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, this.mcpStartPollMs));
      if (!current()) return;
      let connecting = false;
      if (handle.listMcpServers) {
        try {
          const servers = await handle.listMcpServers();
          if (!current()) return;
          // Only what changed. None is an answer too: the agent answers once
          // it has read its config (CLI 2.1.326), so there are none.
          const key = JSON.stringify(servers);
          if (key !== sentServers) this.sendMcpStatus(session, servers);
          sentServers = key;
          connecting = servers.some((s) => s.status === 'pending');
        } catch (e) {
          logger.debug(`[mcp] session=${session.id} could not list MCP servers at start:`, e);
        }
      }
      const askCommands = i < 2 && !!handle.listSlashCommands && session.systemInfoReportedBy !== handle;
      if (askCommands) {
        try {
          const names = await handle.listSlashCommands!(lastReported);
          // Its own report may have come meanwhile: that is the newer.
          if (!current()) return;
          if (session.systemInfoReportedBy !== handle) this.setSystemInfo(session, { ...(session.systemInfo ?? NO_SYSTEM_INFO), slashCommands: names });
        } catch (e) {
          logger.debug(`[skills] session=${session.id} could not list slash commands at start:`, e);
        }
      }
      // Commands get their second ask; servers are asked while one connects.
      if (!connecting && !(askCommands && i === 0)) return;
    }
  }

  /** Keep `info` as what the agent has, and tell the renderer if it changed. */
  private setSystemInfo(session: ManagedSession, info: AgentSystemInfo): void {
    const changed = JSON.stringify(info) !== JSON.stringify(session.systemInfo);
    session.systemInfo = info;
    if (changed && !session.window.isDestroyed()) session.window.webContents.send(IPC.AGENT_SYSTEM_INFO_CHANGED, session.id, info);
  }

  /** The agent's live MCP status, into what it has (the renderer updates its
   *  own copy from the list it gets). */
  private noteMcpServers(session: ManagedSession, servers: McpServerInfo[]): void {
    session.systemInfo = { ...(session.systemInfo ?? NO_SYSTEM_INFO), mcpServers: servers.map((s) => ({ name: s.name, status: s.status })) };
  }

  /** Send the renderer the agent's live MCP status. */
  private sendMcpStatus(session: ManagedSession, servers: McpServerInfo[]): void {
    this.noteMcpServers(session, servers);
    if (!session.window.isDestroyed()) session.window.webContents.send(IPC.AGENT_MCP_STATUS, session.id, servers);
  }

  /** Add `only` to the reconnects `session` runs once its turn ends. */
  private holdMcpReconnects(session: ManagedSession, only: Set<string> | 'all'): void {
    const held = session.mcpReconnectsAfterTurn;
    session.mcpReconnectsAfterTurn = held === 'all' || only === 'all' ? 'all' : new Set([...(held ?? []), ...only]);
  }

  /** Run the reconnects held back while a turn ran, now that it has ended. */
  private runHeldMcpReconnects(session: ManagedSession): void {
    const held = session.mcpReconnectsAfterTurn;
    if (!held || this.isMidTurn(session.id)) return;
    session.mcpReconnectsAfterTurn = undefined;
    void this.reconnectDownMcpServersIn(session, held);
  }

  /** Run `work` after the session's earlier MCP reconnects, so two never
   *  reconnect the same server at once. */
  private inMcpReconnectQueue<T>(session: ManagedSession, work: () => Promise<T>): Promise<T> {
    const run = (session.mcpReconnectQueue ?? Promise.resolve()).then(work);
    session.mcpReconnectQueue = run.then(() => {}, () => {});
    return run;
  }

  /** Whether the agent is in the middle of a turn (a message sent or a reply
   *  under way). Same test idle sleep uses. */
  isMidTurn(id: string): boolean {
    const session = this.sessions.get(id);
    return !!session && (session.isStartingQuery || turnInFlight(session));
  }

  /** Whether the thread is working (see `working`), or its agent starting. */
  isWorking(id: string): boolean {
    const session = this.sessions.get(id);
    return !!session && (session.isStartingQuery || working(session));
  }

  /** Where `id`'s turn stands, for a pane loading its history: an agent
   *  starting up counts as idle here (unlike isMidTurn), as it has nothing
   *  to show as working on until a prompt goes to it. A thread without a
   *  live session (closed, or still being set up) runs no turn and asks
   *  nothing. Its agent is live while its process is up: not asleep (no
   *  handle), and not ended by itself (stopped, the handle kept). */
  turnState(id: string): ThreadTurnState {
    const session = this.sessions.get(id);
    if (!session) return { midTurn: false, pendingPromptIds: [], agentLive: false };
    const agentLive = !!session.queryHandle && session.status !== 'stopped';
    const backgroundTasks = agentLive ? session.liveBackgroundTasks ?? [] : [];
    return {
      midTurn: turnInFlight(session),
      pendingPromptIds: [
        ...session.pendingPermissions.keys(),
        ...session.pendingElicitations.keys(),
        ...(session.limits.pending ? [session.limits.pending.requestId] : []),
      ],
      agentLive,
      ...(backgroundTasks.length > 0 ? { backgroundTasks } : {}),
    };
  }

  setBranch(id: string, newBranch: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.branch = newBranch;
    }
  }

  renameSession(id: string, displayName: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.displayName = displayName || null;
    }
  }

  /**
   * Stop the current turn the user-facing way: interrupt it in place while
   * keeping the agent process alive, so the next message is instant (no cold
   * respawn + resume).  Falls back to the heavier stopQuery() teardown when the
   * adapter can't interrupt or there's no live query to interrupt (e.g. a stop
   * that lands mid-startup).
   *
   * Prompts that haven't reached the agent are stopped too (see `sending`),
   * unless `keepUnsent`: switching agents hands them to the new one.
   */
  async interruptQuery(id: string, opts: { keepUnsent?: boolean } = {}): Promise<void> {
    // Before the look-up: a new thread still being set up has no session yet.
    if (!opts.keepUnsent) this.stopSending(id);
    const session = this.sessions.get(id);
    if (!session) return;
    // Nor sent again, if the conversation the agent resumed turns out to be
    // missing (replaceMissingConversation).
    if (session.promptsBeforeInit) session.promptsBeforeInit.prompts = [];

    const handle = session.queryHandle;

    // Some stops end the agent's process, and its background work with it.
    const background = inBackground(session);
    const asked = session.eventHistory.length;
    const stopByEnding = (stopOpts?: { killTree?: boolean }) => this.stopQuery(id, async () => {
      await this.endStoppedTurn(session);
      // Switching agents tells of them itself.
      if (!opts.keepUnsent) this.sayEnded(session, background, asked);
    }, stopOpts);

    // No live handle (still starting up, already torn down) or an adapter that
    // doesn't support in-place interrupt → fall back to the teardown+respawn
    // path, which already handles the startup race via restartRequested.
    if (!handle || typeof handle.interrupt !== 'function') {
      this.returnUnreadSteers(session, true);
      return stopByEnding();
    }

    // An unread steer is in Claude Code's own queue, and a plain interrupt
    // leaves queued messages to run as the next turn (the SDK's interrupt
    // receipt lists them as still_queued). The CLI can cancel them with it
    // (cancel_queued), but the SDK has no documented way to ask, so Stop ends
    // the agent process instead; the steer goes back to the paused queue in
    // the window. A prompt that went out behind a turn (one Claude had just
    // started itself, say) waits there too.
    const promptQueued = session.adapter.capabilities.steering && session.promptBehindTurn === handle;
    if (session.pendingSteers?.size || promptQueued) {
      logger.debug(`[interruptQuery] session=${id} has ${session.pendingSteers?.size ?? 0} unread steer(s)${promptQueued ? ' and a prompt behind the turn' : ''}: stopping the process instead`);
      this.returnUnreadSteers(session, true);
      if (promptQueued) this.returnLinkNote(session);
      return stopByEnding({ killTree: true });
    }

    const emit = session.emit ?? this.createEmitter(session);
    // What the agent wrote up to the stop shows now, not after the interrupt.
    this.flushStream(session);

    // Resolve any pending permissions as denied first so the SDK isn't left
    // awaiting a tool decision.  The process is still alive, so these control
    // responses write cleanly (unlike stopQuery, which closes the transport
    // before resolving and trips "ProcessTransport is not ready for writing").
    // A background agent works on and still waits for its answers, so with one
    // running only what the turn itself surely asked is denied here. The agent
    // takes back the rest of the turn's by itself (the requests' signals).
    if (runningAgents(session).length > 0) {
      this.denyTurnPermissions(session, 'Query stopped by user', emit);
    } else {
      denyPendingPermissions(session, 'Query stopped by user', emit);
      cancelElicitations(session);
      cancelLimit(session.limits);
    }
    turnStopped(session.limits);

    // Interrupt the current turn.  The event loop in runQuery stays parked on
    // handle.events and simply waits for the next user message — no respawn.
    // Flag the interrupt so the resulting turn's abort/teardown noise (reported
    // via the result's errors or a thrown abort) is treated as a clean stop.
    session.interrupting = true;
    if (session.turnHandle === handle) session.stoppedTurn = handle;
    let settle!: () => void;
    const settled = session.interruptSettled = new Promise<void>((r) => { settle = r; });
    let unsent: boolean;
    try {
      unsent = await handle.interrupt() === 'unsent';
    } catch (err) {
      session.interrupting = false;
      if (err instanceof PromptUnsentError) this.returnLinkNote(session);
      logger.warn(`[interruptQuery] session=${id} interrupt failed, falling back to teardown:`, err);
      // Ended since, by another Stop: the next agent has nothing to stop.
      if (session.queryHandle !== handle) {
        await session.agentEnding;
        return;
      }
      // It may still be working on the turn, so its process tree goes first.
      const stopped = stopByEnding({ killTree: true });
      settle();
      return await stopped;
    } finally {
      settle();
      if (session.interruptSettled === settled) session.interruptSettled = undefined;
    }
    // The turn is over even if the agent never reports a result for it.
    if (session.turnHandle === handle) {
      session.turnHandle = null;
      // Dropped before the agent started on it, so no result will end the
      // turn in the history; without one it would read as cut off by a crash
      // (cut-off.ts). Not with the next prompt on its way (see sendPrompt).
      if (unsent) {
        session.stoppedTurn = null;
        if (!this.sendingAnother(id)) emit({ type: 'process_exit' });
        // The next prompt carries what this one would have told the agent.
        session.handoffSent = undefined;
        this.returnLinkNote(session);
      }
    }
    // Its files too, unless its result (handled in runQuery) listed them already.
    await this.endTurnFiles(session, emit);
    this.runHeldMcpReconnects(session);

    // Re-sync the renderer with the current permission mode (parity with
    // stopQuery) — this also clears the renderer's stoppingSession guard so
    // permission requests from the continuing query aren't suppressed.
    emit({ type: 'mode_sync', mode: session.permissionMode, source: 'session' });
  }

  /** Say in the thread what a Stop that ended the agent took with it (or what
   *  `how` tells of), of what ran in the `background` then. Not what ended, and said so, since the
   *  history was `asked` long. */
  private sayEnded(session: ManagedSession, background: { taskId?: string; what: string }[], asked: number, how = `To stop the turn, ${session.adapter.displayName} had to be restarted. That also ended what it had in the background`): void {
    const ended = new Set(session.eventHistory.slice(asked).map((e) => (e.type === 'task_notification' ? e.taskId : null)));
    const lost = background.flatMap((b) => (b.taskId && ended.has(b.taskId) ? [] : [b.what]));
    if (lost.length === 0) return;
    const named = lost.length > 8 ? [...lost.slice(0, 7), `${lost.length - 7} more`] : lost;
    session.emit?.({
      type: 'status',
      level: 'warning',
      message: `${how}: ${named.join(', ')}.`,
    });
  }

  /** The user stopped a turn by ending its agent, which reports no result for
   *  it. Without an end in the history, it would read as cut off by a crash
   *  (cut-off.ts). Not with another prompt on its way: that one takes over. */
  private async endStoppedTurn(session: ManagedSession): Promise<void> {
    await session.resultLogging;
    if (this.sendingAnother(session.id)) return;
    if (openCutOff(session.eventHistory, true)?.inferred) session.emit?.({ type: 'process_exit' });
  }

  /**
   * Stop a single background task without touching the current turn. Throws
   * when the session has no live handle or the adapter can't stop tasks, so
   * the renderer can surface the failure instead of silently doing nothing.
   */
  async stopTask(id: string, taskId: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Session not found: ${id}`);
    const handle = session.queryHandle;
    if (!handle || typeof handle.stopTask !== 'function') {
      throw new Error('This session cannot stop background tasks');
    }
    await handle.stopTask(taskId);
  }

  /**
   * The thread's linked projects changed part way through
   * (docs/linked-projects-plan.md): the prompt is built again with them, the
   * agent is told ahead of its next message (`note`), and a running agent
   * is restarted on the same conversation, as most agents take new folders
   * only as they start (runQuery reads them each time). One asleep, or
   * not running, gets them when it next starts. A project the agent asked
   * for itself doesn't end its turn (takeLink). The caller refuses a link
   * while it works, but its setup takes a while: a turn that started meanwhile
   * (a PR fix, a goal carrying on) runs to its end first, its background
   * agents too.
   */
  async setLinked(id: string, linked: LinkedCheckout[], note: string): Promise<void> {
    // Its agent died meanwhile and another is starting: that one gets it, as
    // it may have read the thread's projects before this one was there.
    while (!this.sessions.has(id) && this.hasPendingSetup(id)) await this.setupSettled(id);
    const session = this.sessions.get(id);
    if (!session) {
      // Closed meanwhile: its agent hears of it once the thread is opened.
      await this.tellWithFirstMessage(id, note);
      return;
    }
    if (session.destroying) return;
    this.applyLinks(session, linked, note);
    if (session.status === 'stopped' || session.status === 'error') return;
    if (this.isWorking(id)) {
      session.restartAfterTurn = true;
      return;
    }
    await this.stopQuery(id);
  }

  /** Have `note` put ahead of the next message to the agent of a thread that
   *  isn't up. The thread itself doesn't show it. */
  async tellWithFirstMessage(id: string, note: string): Promise<void> {
    await this.saveLinkNote(id, `${await worktreeManager.getLinkNote(id).catch(() => undefined) ?? ''}${note}`);
  }

  /** How the thread's agent asks to work in another project. `take` gives a
   *  link that was made to the run that asked. */
  private projectLinksHost(session: ManagedSession, emitter: Emit, take: (made: MadeLink, told: boolean) => Promise<void>): ProjectLinksHost {
    // The setup can outlast the thread, whose log is then closed or gone.
    const emit: Emit = (event) => { if (!session.destroying) emitter(event); };
    // Or only its agent died, and the thread goes on with another.
    const say: Emit = (event) => (session.destroying ? this.sessions.get(session.id)?.emit : emitter)?.(event);
    return {
      session,
      projects: async () => await otherGitProjects(session.id, { unsure: true }) ?? [],
      repoOf: gitRepoOf,
      leaveAlone: async (found, added) => await worktreeManager.isInWorktreeFolder(found.folder)
        || (await inTempFolder(found.folder) && (!added || await inOtherCheckout(found))),
      hasCommits,
      beingAdded: (repoPath) => isLinking(session.id, repoPath),
      workingDirectories: () => settings.getSettings().workingDirectories,
      ask: (request, signal) => whileWaiting(session.limits, requestPermission(session, request, emit, signal)),
      // Nor does the setup count toward the turn's minutes: it isn't the agent's work.
      link: (repoPath, told) => whileWaiting(session.limits, (async () => {
        const thread = await worktreeManager.getWorktreeOrManifest(session.id);
        if (!thread || session.destroying) throw new Error('The thread was closed.');
        const name = projectName(repoPath, threadProjects(session));
        say({ type: 'status', message: `Making a worktree of ${name}…` });
        try {
          const made = await linkProject(thread, repoPath, { anyRepo: true });
          await take(made, told());
          if (!session.window.isDestroyed()) session.window.webContents.send(IPC.SESSION_LINKS_CHANGED, session.id, made.links.map((l) => l.repoPath));
          say({ type: 'status', message: `This thread now also works in ${name}, on the branch ${made.link.branch}.` });
          if (made.warning) say({ type: 'status', level: 'warning', message: made.warning });
          return made;
        } catch (e) {
          say({ type: 'status', level: 'warning', message: `Couldn't add ${name} to this thread: ${errorMessage(e)}` });
          throw e;
        }
      })()),
    };
  }

  /** Give the run that asked for a link its folders, without ending its turn.
   *  An agent that can't take them all as it runs restarts once it ends. One
   *  that hasn't been `told` hears of the project with the next message. */
  private async takeLink(session: ManagedSession, handle: AgentQueryHandle, { link, links, warning }: MadeLink, told: boolean): Promise<void> {
    const running = session.queryHandle === handle && !this.stoppedRuns.has(handle) && !session.destroying;
    // One taken as it runs doesn't have the project's CLAUDE.md loaded.
    const [note] = linkedProjectNotes([link], !running && session.adapter.capabilities.additionalDirectoryInstructions === true, threadProjects({ repoPath: session.repoPath, linked: links }));
    // The agent died, and the thread was opened again with another.
    if (session.destroying && (this.sessions.has(session.id) || this.hasPendingSetup(session.id))) {
      await this.setLinked(session.id, links, linkChangeNote({ linked: note, warning }));
      return;
    }
    this.applyLinks(session, links, told && running ? '' : linkChangeNote({ linked: note, warning }));
    if (!running) {
      // The run that has taken its place started without it.
      if (session.queryHandle || session.isStartingQuery) session.restartAfterTurn = true;
      this.runHeldRestart(session);
      return;
    }
    const took = await handle.takeFolders?.().catch((e: unknown) => {
      logger.warn(`${session.id}: the agent didn't take ${link.path} as it runs:`, e);
      return false;
    });
    if (took) {
      session.takenLinks.add(folderKey(link.repoPath));
      return;
    }
    session.restartAfterTurn = true;
    this.runHeldRestart(session);
  }

  /**
   * Unlink a project from a running thread: the agent is stopped first,
   * its process tree with it, so nothing it started (a dev server, a
   * watcher) still has files open in the worktree, and Windows is given a
   * moment to let them go. Then `remove` takes the worktree away and says
   * what is left, and the agent starts again on the same conversation. A
   * `remove` that throws leaves the links as they were: the agent starts
   * again all the same, and the error is passed on. The caller refuses
   * this mid-turn.
   */
  async unlinkStopped(id: string, remove: () => Promise<{ linked: LinkedCheckout[]; note: string }>): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.destroying || session.status === 'stopped' || session.status === 'error') {
      const { linked, note } = await remove();
      if (!session) await this.saveLinkNote(id, `${await worktreeManager.getLinkNote(id).catch(() => undefined) ?? ''}${note}`);
      else if (!session.destroying) this.applyLinks(session, linked, note);
      return;
    }
    let failure: unknown = null;
    await this.stopQuery(id, async () => {
      await new Promise((r) => setTimeout(r, this.handleReleaseMs));
      try {
        const { linked, note } = await remove();
        this.applyLinks(session, linked, note);
      } catch (e) {
        failure = e;
      }
    }, { killTree: true });
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  }

  /** A Stop dropped the prompt that carried the note on linked projects
   *  before the agent had it: the next one says it again. */
  private returnLinkNote(session: ManagedSession): void {
    if (session.turnLinkNote) session.linkNote = `${session.turnLinkNote}${session.linkNote ?? ''}`;
    session.turnLinkNote = null;
  }

  /** Keep with the thread what its agent is to be told of its projects, so
   *  that closing the thread first doesn't lose it. */
  private saveLinkNote(id: string, note: string): Promise<void> {
    return worktreeManager.saveLinkNote(id, note).catch((e: unknown) => {
      logger.warn(`Failed to keep what ${id}'s agent is to be told of its projects:`, e);
    });
  }

  /** As saveLinkNote, for an open thread: what its last prompt said too, as
   *  long as no reply shows the agent has it. */
  private keepLinkNote(session: ManagedSession): void {
    void this.saveLinkNote(session.id, `${session.turnLinkNote ?? ''}${session.linkNote ?? ''}`);
  }

  /** The turn ended: the agent has what its prompt said of its projects,
   *  unless it `dropped` that prompt. */
  private settleLinkNote(session: ManagedSession, dropped?: boolean): void {
    if (!session.turnLinkNote) return;
    if (dropped) this.returnLinkNote(session);
    else session.turnLinkNote = null;
    this.keepLinkNote(session);
  }

  /** The agent's conversation was cleared or cut to a summary, and only that
   *  held the projects it was given as it ran: the next message has them. */
  private sayTakenLinks(session: ManagedSession): void {
    const taken = session.linked.filter((l) => session.takenLinks.has(folderKey(l.repoPath)));
    for (const linked of linkedProjectNotes(taken, false, threadProjects(session))) {
      const note = linkChangeNote({ linked });
      if (!session.linkNote?.includes(note)) session.linkNote = `${note}${session.linkNote ?? ''}`;
    }
    if (taken.length > 0) this.keepLinkNote(session);
  }

  /** Take the thread's linked projects as they are now: the running agent's
   *  folders with them, the prompt is built again and `note` waits for the next message. */
  private applyLinks(session: ManagedSession, linked: LinkedCheckout[], note: string): void {
    session.linked = linked;
    if (session.runConfig) Object.assign(session.runConfig, folderConfig(session));
    this.rebuildAppendPrompt(session);
    session.linkNote = `${session.linkNote ?? ''}${note}`;
    this.keepLinkNote(session);
  }

  /**
   * Instructions for a conversation that starts afresh, with the project's
   * conventions, and the system prompt append and response style in Settings,
   * as they are now. Built again only when those changed: the same text keeps
   * the provider's prompt cache.
   */
  private freshInstructions(session: ManagedSession): string | null {
    const now = memory.conventionsDigest(session.repoPath);
    const changed = this.promptSettingsChanged(session);
    if (changed) Object.assign(session, this.promptSettings(session));
    if (changed || (now !== null && now !== session.promptConventions)) this.rebuildAppendPrompt(session);
    session.conventionsNote = null;
    this.toldConventions(session, session.adapter.capabilities.instructionsByMessage ? session.promptConventions : '');
    return session.appendSystemPrompt;
  }

  /** What Settings adds to the system prompt now, but for a thread with an
   *  addition of its own. */
  private promptSettings(session: ManagedSession): Pick<ManagedSession, 'userAppendPrompt' | 'cavemanMode'> {
    const { defaultSystemPromptAppend, cavemanMode } = settings.getSettings();
    return { userAppendPrompt: session.ownAppendPrompt ? session.userAppendPrompt : defaultSystemPromptAppend || null, cavemanMode };
  }

  /** Whether that isn't what the thread's prompt was built with. */
  private promptSettingsChanged(session: ManagedSession): boolean {
    const now = this.promptSettings(session);
    return now.userAppendPrompt !== session.userAppendPrompt || now.cavemanMode !== session.cavemanMode;
  }

  /**
   * An agent goes on in a conversation: when the project's conventions aren't
   * the ones it knows, its next message carries them. Its system prompt stays
   * as it was: a new one would make the provider read the whole conversation
   * again, uncached, and an agent that has it with its first message would
   * never see it. While they can't be read it is told nothing.
   */
  private noteNewConventions(session: ManagedSession): void {
    const digest = memory.conventionsDigest(session.repoPath);
    const text = digest === null || digest === this.knownConventions(session) ? null : memory.conventionsNote(session.repoPath);
    session.conventionsNote = digest !== null && text !== null ? { digest, text } : null;
  }

  /** The conventions the agent goes by: the last it was told in its
   *  conversation, else those of the system prompt it runs with. */
  private knownConventions(session: ManagedSession): string {
    return session.toldConventions || session.runConventions;
  }

  /** The agent forgot what its conversation said, but not its system prompt:
   *  all of it (/clear), or part (a compaction, a rewind), which may leave an
   *  older note standing. One without gets its instructions again itself
   *  (freshInstructions). */
  private conventionsForgotten(session: ManagedSession, what: 'all' | 'part'): void {
    if (session.adapter.capabilities.instructionsByMessage) return;
    this.toldConventions(session, what === 'part' && session.toldConventions ? UNSURE_CONVENTIONS : '');
    this.noteNewConventions(session);
  }

  /** The agent's conversation now says the conventions `digest` stands for,
   *  or nothing of them (''). Kept with the thread, as a restart of Grove
   *  Bench gives it a new system prompt but the same conversation. */
  private toldConventions(session: ManagedSession, digest: string): void {
    session.toldConventions = digest;
    worktreeManager.saveToldConventions(session.id, digest).catch((e) => {
      logger.warn(`Failed to record the conventions ${session.id} was told:`, e);
    });
  }

  /** The agent's memory tools. What it changes in conventions/ itself, it
   *  needn't be told. */
  private memoryOperations(session: ManagedSession): MemoryOperations {
    const ops = memoryOperationsFor(session.repoPath, session.memorySeen);
    const own = <T>(relativePath: string, change: () => T): T => {
      if (!memory.memoryPathKey(relativePath).startsWith('conventions/')) return change();
      const knew = memory.conventionsDigest(session.repoPath) === this.knownConventions(session);
      const result = change();
      const now = memory.conventionsDigest(session.repoPath);
      if (knew && now !== null) this.toldConventions(session, now);
      return result;
    };
    return {
      ...ops,
      write: (relativePath, content) => own(relativePath, () => ops.write(relativePath, content)),
      delete: (relativePath) => own(relativePath, () => ops.delete(relativePath)),
    };
  }

  /** Grove's part of the system prompt, built again from what it is made of
   *  now: the thread's linked projects (as its agent is told about them),
   *  memory and follow-ups. The response style and the user's own addition
   *  stay those of the conversation (freshInstructions takes new ones). */
  private rebuildAppendPrompt(session: ManagedSession): void {
    const parts = appendedSystemPromptParts({
      threadId: session.id,
      cwd: session.worktreePath,
      repoPath: session.repoPath,
      userAppend: session.userAppendPrompt,
      cavemanMode: session.cavemanMode,
      linked: linkedProjectNotes(session.linked, session.adapter.capabilities.additionalDirectoryInstructions === true, threadProjects(session)),
      otherProjects: unlinkedProjects(session.otherProjects, session.linked),
    });
    session.appendSystemPrompt = joinAppendedPrompt(parts);
    session.appendPromptSizes = promptPartSizes(parts);
    session.promptConventions = memory.conventionsDigest(session.repoPath) ?? UNSURE_CONVENTIONS;
  }

  /** What the project's own agent settings run, and whether this start may
   *  load them, asking the user when Grove hasn't asked about them
   *  (project-trust.ts). Waits for the answer: the thread's first message
   *  may need the project's skills or servers. */
  private async clearProjectSettings(session: ManagedSession, emit: Emit, agreedTo?: string): Promise<{ runs: ProjectRuns | null; use: boolean }> {
    const check = await checkProjectSettings(session.adapter, session.worktreePath, linkedFolders(session));
    const { runs } = check;
    if (!runs || check.answer) return { runs, use: check.answer === 'use' };
    // Just answered, though it couldn't be saved.
    if (runs.fingerprint === agreedTo) return { runs, use: true };
    if (session.destroying || session.unansweredProjectSettings === runs.fingerprint) return { runs, use: false };
    perfSteps.step(session.id, 'agent setup');
    let done = () => {};
    session.askingProjectSettings = new Promise<void>((resolve) => { done = resolve; });
    try {
      const response = await requestPermission(session, projectSettingsQuestion(check, session.adapter.displayName), emit);
      const answer = await saveProjectAnswer(check.ask, response.behavior === 'deny' ? response.message : '', !!session.adapter.trustsProject);
      if (!answer) session.unansweredProjectSettings = runs.fingerprint;
      if (answer !== 'use') return { runs, use: false };
    } finally {
      perfSteps.step(session.id, 'answer about the project settings');
      session.askingProjectSettings = undefined;
      done();
    }
    // The files may have changed while the question was open.
    return this.clearProjectSettings(session, emit, runs.fingerprint);
  }

  /** For a run started with the project's own agent settings as
   *  `startedWith`: called when they change under it (a pull, a branch
   *  switch, an edit). It may take them on if they run nothing the user
   *  hasn't cleared; otherwise it restarts, which asks. */
  private projectSettingsWatch(session: ManagedSession, startedWith: ProjectRuns | null, emit: Emit): () => Promise<boolean> {
    let held = false;
    return async () => {
      const { runs, answer } = await checkProjectSettings(session.adapter, session.worktreePath, linkedFolders(session));
      if (answer === 'use' || runs?.fingerprint === startedWith?.fingerprint) return true;
      if (!held && !session.destroying) {
        held = true;
        session.restartAfterTurn = true;
        const busy = this.isWorking(session.id);
        emit({ type: 'status', level: 'warning', message: `This project's settings for ${session.adapter.displayName} changed. The new ones are off until you say to use them${busy ? ', which Grove Bench asks when the agent finishes' : ''}.` });
        // Once the agent has its answer.
        if (!busy) setImmediate(() => this.runHeldRestart(session));
      }
      return false;
    };
  }

  /** Ask again whether this thread's agent may use the project's own
   *  settings: the answer the user gave no longer suits them. The agent
   *  restarts for it, after its turn. False when there is nothing to ask. */
  async askProjectSettingsAgain(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session || session.destroying) return false;
    // The question is there now.
    if (session.askingProjectSettings) return true;
    if (!await forgetProjectAnswers(session.adapter, session.worktreePath, linkedFolders(session))) return false;
    session.unansweredProjectSettings = undefined;
    session.restartAfterTurn = true;
    this.runHeldRestart(session);
    return true;
  }

  /** A restart that waited for the turn, and its background agents, to end
   *  (restartAfterTurn). */
  private runHeldRestart(session: ManagedSession): void {
    if (!session.restartAfterTurn || this.isWorking(session.id) || session.destroying) return;
    session.restartAfterTurn = false;
    void this.stopQuery(session.id);
  }

  /**
   * Stop the current query but keep the session alive so the user can send
   * follow-up messages without losing state or remounting the UI: a new
   * query starts at once. `beforeRestart` runs in between, once the old
   * query is closed and aborted (its event loop drops anything it still
   * sends), and also for a sleeping session, whose wake starts the new one.
   */
  async stopQuery(id: string, beforeRestart?: () => Promise<void>, opts: { killTree?: boolean } = {}): Promise<void> {
    const session = this.sessions.get(id);
    // Being deleted (still listed until it's gone): shutDown() stops it.
    if (!session || session.destroying) return;
    for (;;) {
      // Asleep: there is no query to stop. A rewind's fork point (set before
      // this is called) is picked up when the session wakes.
      if (session.status === 'sleeping') {
        await beforeRestart?.();
        return;
      }
      // The old agent is still being killed (by a wake from sleep, or another
      // stop): starting a run now would put a second agent on the transcript
      // beside it, and the other would then start a third. Wait for its run to
      // begin; this stop then restarts that one through restartRequested, like
      // any stop during startup.
      if (!session.agentEnding) break;
      await session.agentEnding;
      if (session.destroying || !this.sessions.has(id)) return;
    }

    const restart = this.endAndRestart(session, beforeRestart, opts);
    const ending = session.agentEnding = restart.then(() => {}, () => {});
    try {
      await restart;
    } finally {
      if (session.agentEnding === ending) session.agentEnding = null;
    }
  }

  /** stopQuery's work, once no other stop or sleep is under way. */
  private async endAndRestart(session: ManagedSession, beforeRestart?: () => Promise<void>, opts: { killTree?: boolean } = {}): Promise<void> {
    const { id } = session;
    // A project linked mid-turn waited for the turn to end: the new run has it.
    session.restartAfterTurn = false;

    // Sends wait for the new queryHandle on this, from before the old agent is
    // killed, which can take seconds. Keep one that's still pending (e.g. a
    // wake's): messages already waiting on it would otherwise never be
    // delivered.
    if (!session.resolveQueryReady) {
      session.queryReady = new Promise<void>((resolve) => {
        session.resolveQueryReady = resolve;
      });
    }

    // `killTree` (Stop with an unread steer, or on an agent that ignores it):
    // end the agent's process tree first. A closed query's process can run on
    // for seconds on Windows, and this one could still read the steer, which
    // Claude Code keeps in its own queue, or carry on with the turn, beside
    // the resumed process. Detached first, as a sleep does, so runQuery takes
    // its exit for a retired run, not an error.
    const stopping = session.queryHandle;
    // Tell runQuery not to emit process_exit / SESSION_STATUS 'stopped'
    if (stopping) this.stoppedRuns.add(stopping);
    const counted = stopping && this.countUnreported(session, stopping);
    if (counted) {
      session.queryHandle = null;
      // A Stop doesn't wait long for it: the agent could read a message the
      // user has just taken back. An answer that comes during the kill still
      // counts.
      if (opts.killTree) await within(counted, STOP_USAGE_WAIT_MS);
      else await counted;
    }
    if (opts.killTree && stopping) {
      session.queryHandle = null;
      await killAgentTree(stopping, id);
    }

    // Close the query *before* aborting so the SDK can
    // clean up gracefully and avoid dangling async operations that reject
    // with "Operation aborted" after the signal fires.
    try { stopping?.close(); } catch { /* may already be closed */ }

    // Now abort — any remaining in-flight SDK operations will be cancelled
    session.abortController.abort();

    // Dev servers are intentionally preserved across stop/continue cycles
    // so the user doesn't lose running servers when pausing the LLM.
    // They are cleaned up on natural query completion and session destroy.

    // Set up fresh abort controller for the next query
    session.abortController = new AbortController();
    session.queryHandle = null;
    // The old run sends nothing more: what it streamed before the stop goes now.
    this.flushStream(session);
    this.keepUnfinishedReply(session);

    const emit = this.createEmitter(session);

    // Resolve any pending permissions as denied — done after emit is rebuilt
    // so the permission_resolved events reach the renderer.
    denyPendingPermissions(session, 'Query stopped by user', emit);
    cancelElicitations(session);
    cancelLimit(session.limits);
    turnStopped(session.limits);
    // The old run's loop can't drop the watch: the handle is no longer its.
    // Nothing is listed: a rewind may be about to put the files back.
    void this.endTurnFiles(session);

    await beforeRestart?.();

    // Re-sync the renderer with the current permission mode so the status bar
    // reflects the correct state after a stop/restart cycle.
    emit({ type: 'mode_sync', mode: session.permissionMode, source: 'session' });

    // Start a new query loop — the session stays in the map so sendMessage works
    this.runQuery(session, emit).catch((err) => this.startFailed(session, emit, 'after stop', err));
  }

  /**
   * Put an idle conversation to sleep to free its agent process. The agent
   * and everything under it (MCP servers) are killed, but the session stays,
   * so the conversation keeps its place, mode, controls and always-allowed
   * tools. The terminal is left alone. It wakes (see wake()) when opened or
   * sent a message. Returns false, leaving it awake, unless the agent is up
   * and not mid-turn, running a background task, or waiting on a permission,
   * an MCP elicitation or a limit question (see sleepRefusal).
   */
  async sleepSession(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session || session.destroying) return false;
    const refusal = sleepRefusal(session);
    if (refusal) {
      // Once per reason: the renderer asks again each time the thread has
      // been idle long enough.
      if (session.sleepRefusal !== refusal) logger.debug(`[sleep] session=${id} stays awake: ${refusal}`);
      session.sleepRefusal = refusal;
      return false;
    }
    session.sleepRefusal = null;
    const handle = session.queryHandle!;

    perfSteps.fail(id, 'put to sleep');
    session.statusBeforeSleep = session.status;
    session.status = 'sleeping';
    // Detach the query first: runQuery treats a run whose handle is no longer
    // the session's as retired, so the agent exiting below is neither an error
    // nor the end of the conversation.
    session.queryHandle = null;
    void this.endTurnFiles(session);
    const abortController = session.abortController;
    session.abortController = new AbortController();
    this.sendStatus(session, 'sleeping');

    const settled = (async () => {
      await this.countUnreported(session, handle);
      // Kill the tree while the agent is still running, as shutDown() does.
      await killAgentTree(handle, id);
      try { handle.close(); } catch { /* may already be closed */ }
      abortController.abort();
    })();
    session.agentEnding = settled;
    await settled;
    if (session.agentEnding === settled) session.agentEnding = null;
    return true;
  }

  /** Wake a sleeping conversation. No-op for any other state. */
  wakeSession(id: string): void {
    const session = this.sessions.get(id);
    if (session?.status === 'sleeping') this.wake(session);
  }

  /** Restart a sleeping session's agent on the same provider transcript.
   *  Messages sent meanwhile wait on queryReady (see awaitQueryHandle). */
  private wake(session: ManagedSession): void {
    const status = session.statusBeforeSleep ?? 'running';
    session.statusBeforeSleep = null;
    this.startAgain(session, status, session.agentEnding);
  }

  /** Start a new agent, on the same provider transcript, for a session whose
   *  agent ended by itself or failed to start. */
  private restartEnded(session: ManagedSession): void {
    const { id, queryHandle: ended, abortController } = session;
    logger.info(`[sendMessage] session=${id} has no agent (${session.status}), starting it again`);
    session.queryHandle = null;
    session.abortController = new AbortController();
    // Nobody waits for these answers any more.
    denyPendingPermissions(session, 'The agent ended', session.emit ?? this.createEmitter(session));
    cancelElicitations(session);
    cancelLimit(session.limits);
    turnStopped(session.limits);
    const gone = (async () => {
      if (!ended) return;
      // What it left running, as a sleep does.
      await killAgentTree(ended, id);
      try { ended.close(); } catch { /* may already be closed */ }
      abortController.abort();
    })();
    this.startAgain(session, 'running', gone);
    // A stop meanwhile waits for the new run to begin, as after a sleep.
    session.agentEnding = gone;
    void gone.then(() => { if (session.agentEnding === gone) session.agentEnding = null; });
  }

  /** Start the agent of a session that has none, once `settled` (its old one
   *  is gone). */
  private startAgain(session: ManagedSession, status: SessionStatus, settled: Promise<void> | null): void {
    const { id } = session;
    session.status = status;
    session.queryReady = new Promise<void>((resolve) => {
      session.resolveQueryReady = resolve;
    });
    this.sendStatus(session, 'running');
    const emit = session.emit ?? this.createEmitter(session);
    perfSteps.begin(id, 'wake');
    (async () => {
      await settled;
      perfSteps.step(id, 'finish sleeping');
      // Closed or deleted while the sleep was still finishing.
      if (session.destroying) { perfSteps.fail(id, 'closed'); return; }
      await this.runQuery(session, emit);
    })().catch((err) => this.startFailed(session, emit, 'on wake', err));
  }

  /**
   * Close a conversation without deleting it: stop the agent process and
   * everything it started (background tasks, dev servers and the ports they
   * hold), and drop the live session. Opening the conversation again resumes
   * it from the provider's transcript, as after an app restart. Checkpoint
   * refs and the worktree are kept.
   */
  /** `cutOff`: Grove Bench is quitting, and why: a turn under way is logged
   *  as cut off (cut-off.ts), so the next start offers to continue it.
   *  `restarting`: its agent has ended and the thread gets another at once, so
   *  a project being added to it goes on, for that one (setLinked). */
  closeSession(id: string, cutOff?: CutOffReason, { restarting = false } = {}): Promise<void> {
    // Closed before it was up: say so, rather than leave the run waiting.
    perfSteps.fail(id, 'closed');
    const session = this.sessions.get(id);
    if (!session) {
      // Still being set up (new worktree, dependency install, resume): close
      // it once it exists, or setup would start an agent after the close.
      const setup = this.pendingSetups.get(id);
      // A project can still be being added to one whose agent didn't start again.
      return setup ? this.closeAfterSetup(id, setup, cutOff) : this.closing.get(id) ?? closeLinking(id);
    }

    // A project being added to it stays, set up as far as it got. A quit has
    // said so already (closeAll).
    const links = restarting ? undefined : closeLinking(id);
    if (!cutOff && !restarting) {
      for (const { threadId, project } of linksUnderway()) {
        if (threadId === id) session.emit?.({ type: 'status', level: 'warning', message: `This thread was closed while ${projectName(project, threadProjects(session))} was being added to it, so that was cut short and its worktree may lack copied files, submodules, dependencies or its setup command's work.` });
      }
    }

    // Out of the map at once so a reopen can't reattach to the dying agent;
    // createSession() waits on `closing` instead.
    this.sessions.delete(id);
    const closed = (async () => {
      try {
        await this.shutDown(session, 'Conversation closed', cutOff);
      } catch (err) {
        logger.warn(`Closing session ${id} failed:`, err);
      } finally {
        await links;
        // Written before the close settles: a resume waits on it, then reads
        // the log back from disk.
        await this.events.closeLog(session);
        this.events.forget(id);
        session.status = 'stopped';
        this.sendStatus(session, 'stopped');
        this.closing.delete(id);
      }
    })();
    this.closing.set(id, closed);
    return closed;
  }

  /** Close a thread once `setup`, and any step that follows it, has ended.
   *  Not one that opens the thread again: that waits for this close. */
  private closeAfterSetup(id: string, setup: Promise<void>, cutOff?: CutOffReason): Promise<void> {
    this.pendingSetupCloses.get(id)?.abort();
    const closed = (async () => {
      for (let step: Promise<void> | undefined = setup; step;) {
        await step;
        const next = this.sessions.has(id) ? undefined : this.setupSteps.get(id);
        step = next !== step ? next : undefined;
      }
      await (this.sessions.has(id) ? this.closeSession(id, cutOff) : closeLinking(id));
    })().finally(() => {
      if (this.closesWaiting.get(id) === closed) this.closesWaiting.delete(id);
    });
    this.closesWaiting.set(id, closed);
    return closed;
  }

  async destroySession(id: string): Promise<void> {
    perfSteps.fail(id, 'deleted');
    // Setup still running (new worktree, dependency install, resume): stop
    // it where it can stop (a deleted conversation needs no install or agent)
    // and wait for it, so it can't start an agent afterwards.
    this.pendingSetupAborts.get(id)?.abort();
    await this.pendingSetups.get(id);
    // Nor does a project being added to it: its worktree goes too.
    await stopLinking(id);
    // A close still shutting the agent down finishes first.
    await this.closesWaiting.get(id);
    await this.closing.get(id);
    const session = this.sessions.get(id);
    // No note is written to Project Memory here. It used to write a short
    // one (first message, turns, cost) to sessions/<branch>.md, which is
    // where auto-save's richer note goes, so deleting a thread replaced that
    // note (another thread's too, on the same branch). For a closed thread
    // it also read and parsed its whole event log on the main process.
    if (!session) {
      // A closed conversation has no live session, but a memory auto-save may
      // still be pending, and its checkpoint refs are still in the repository.
      memoryAutosave.cancelAutoSave(id);
      const worktree = await worktreeManager.getWorktreeOrManifest(id).catch(() => undefined);
      if (worktree && !worktree.noGit) {
        await new CheckpointManager().cleanup(id, worktree.path).catch(err => {
          logger.warn(`Checkpoint cleanup failed for ${id}:`, err);
        });
      }
      this.events.forget(id);
      return;
    }

    await this.shutDown(session, 'Session destroyed');

    // Drop any auto-save, waiting or running. After the shutdown, which can
    // still log a turn's result and so ask for one.
    memoryAutosave.cancelAutoSave(id);

    // Clean up checkpoint refs
    await session.checkpoints.cleanup(id, session.worktreePath).catch(err => {
      logger.warn(`Checkpoint cleanup failed for ${id}:`, err);
    });

    // Wait for Windows file handles to release
    await new Promise((r) => setTimeout(r, this.handleReleaseMs));

    await this.events.closeLog(session);
    this.events.forget(id);
    this.sessions.delete(id);
  }

  /** Before the worktree of a thread the user is deleting goes. Then
   *  deleteConversation, or keepConversation when that failed. */
  beginConversationDelete(id: string, thread?: DeletedThread): void {
    this.deletedConversations.begin(id, thread);
  }

  keepConversation(id: string): void {
    void this.deletedConversations.failed(id);
  }

  /** Delete the saved conversation of a thread the user deleted, with its
   *  attachments and bookmarks, after destroySession and once the thread is
   *  gone from the manifest. In the background: what can't go yet is left to
   *  finishDeletedConversations. */
  deleteConversation(id: string, thread?: DeletedThread): void {
    void this.deletedConversations.delete(id, thread);
  }

  /** Try again to delete those that couldn't be before. */
  finishDeletedConversations(): Promise<void> {
    return this.deletedConversations.finish();
  }

  /**
   * Stop a session's agent for good: kill the agent process and everything
   * under it (background tasks, dev servers, MCP servers), close its query
   * and deny pending permissions.
   */
  private async shutDown(session: ManagedSession, reason: string, cutOff?: CutOffReason): Promise<void> {
    const { id } = session;

    // Must be set before the agent is killed or its query closed: either ends
    // runQuery's event loop, whose tail would otherwise treat this as a normal
    // query end (see runQuery).
    session.destroying = true;
    // Nothing may start in a folder that may be about to go.
    this.promptSuggestions.forget(id);
    // A start waiting for an answer would hold up the wait for it below.
    if (session.askingProjectSettings) denyPendingPermissions(session, reason, session.emit);

    // A sleep or a stop still killing the agent: let it finish, so a reopen right after
    // the close can't start a second agent on the same transcript.
    await session.agentEnding;
    // An agent still starting: runQuery kills it once start() returns (see
    // there). Wait for that, so it isn't running when the worktree goes.
    if (session.isStartingQuery && session.queryReady && !(await within(session.queryReady, this.agentStartWaitMs))) {
      logger.warn(`Agent for ${id} still starting after ${this.agentStartWaitMs} ms: closing without waiting; it is killed once start() returns`);
    }
    await session.abandonedStart;

    const agentsRunning = runningAgents(session).length > 0;
    if (session.queryHandle) await this.countUnreported(session, session.queryHandle);
    if (session.queryHandle) await killAgentTree(session.queryHandle, id);

    // Close the query and input stream before aborting so the SDK tidies up its side
    try {
      session.queryHandle?.close();
    } catch { /* may already be closed */ }
    // Before the worktree can be removed: on Windows a watch holds its folder.
    void this.endTurnFiles(session);

    // Abort any remaining in-flight operations
    session.abortController.abort();
    // The run sends nothing more after the abort: send what it streamed last.
    this.flushStream(session);
    this.keepUnfinishedReply(session);
    // A turn cut off here has no result to save its context figures. Waited
    // for below: the app may quit once this returns.
    const contextSaved = this.saveContextUsage(session);

    // Resolve any pending permissions as denied
    denyPendingPermissions(session, reason, session.emit);
    cancelElicitations(session);
    cancelLimit(session.limits);

    // A result the agent sent before it died may still be on its way into
    // the history (the files its turn made go first). Once it's in, nothing
    // more from the run can be: anything it sends after the abort is dropped.
    await session.resultLogging;

    // The turn under way ends here, and runQuery's tail writes no
    // process_exit for a close or a delete (see there). Without one the
    // history ends mid-turn, as if the turn were still running. Decided only
    // now, with the agent dead: a turn can end or start during the kill (the
    // run's tail leaves the turn as it is for this). Background agents that
    // worked on after a turn are cut off as much. Before the caller flushes
    // the log.
    if ((turnInFlight(session) || agentsRunning) && !session.cutOffLogged) {
      // Grove Bench quitting cut it off: the next start offers to continue it.
      if (cutOff) session.emit?.({ type: 'turn_cut_off', reason: cutOff, at: Date.now() });
      session.emit?.({ type: 'process_exit' });
    }
    // That ends the turn. Sends still on their way give up (see sendMessage).
    session.turnHandle = null;
    session.unsentPrompts?.clear();

    // Clean up completion callback and event listeners
    this.completionCallbacks.delete(id);
    this.eventListeners.delete(id);

    // The worktree may be removed once this returns, and on Windows a watch
    // holds its folder: wait for the turn's watch to stop (ended above, or by
    // the run's tail before), at most UNWATCH_WAIT_MS.
    await session.turnFilesStopped;
    await contextSaved;
  }

  /** App quit: stop every live agent the way closing its conversation does.
   *  Worktrees, branches and checkpoints stay, so the conversations reopen
   *  on the next launch. */
  /** Close every thread, as Grove Bench quits: `cutOff` says why, for the
   *  turns this cuts off. */
  async closeAll(cutOff: CutOffReason = 'quit'): Promise<void> {
    this.quitting = true;
    try {
      // Projects being added to open threads: said in those before they
      // close, as nothing picks the setup up again.
      for (const { threadId, project } of linksUnderway()) {
        const session = this.sessions.get(threadId);
        session?.emit?.({
          type: 'status', level: 'warning',
          message: linkCutOff(projectName(project, threadProjects(session))),
        });
      }
      const links = stopAllLinking().then((cut) => this.tellOfCutLinks(cut));
      const closeSessions = () => { for (const id of [...this.sessions.keys()]) void this.closeSession(id, cutOff); };
      closeSessions();
      // New threads still being set up stop where they can, once their
      // worktree is made: from then on the thread is there at the next start.
      // One step follows another (setupSettled), so until none is left.
      while (this.pendingSetups.size > 0) {
        for (const abort of this.pendingSetupAborts.values()) abort.abort(SETUP_QUIT);
        await Promise.all(this.pendingSetups.values());
      }
      // One whose agent was already starting.
      closeSessions();
      await links;
      await this.waitForCloses();
      // Threads closed earlier too, while their logs were locked.
      await this.events.writeLeft(QUIT_WRITE_MS);
    } finally {
      this.quitting = false;
    }
  }

  /** Have the next agent of each thread a quit stopped a project being added
   *  to told of it: one carrying on a conversation may not get its projects
   *  any other way, nor what this one lacks. */
  private async tellOfCutLinks(cut: { threadId: string; link: LinkedCheckout }[]): Promise<void> {
    for (const { threadId, link } of cut) {
      // As it closes, a thread can still write over what its agent is to be told.
      await this.closing.get(threadId);
      const thread = await worktreeManager.getWorktreeOrManifest(threadId);
      const [linked] = linkedProjectNotes([link], false, thread ? threadProjects(thread) : []);
      await this.tellWithFirstMessage(threadId, linkChangeNote({ linked, warning: linkCutOff(linked.name) }));
    }
  }

  /** Say in a new thread's history that a quit stopped its setup: nothing
   *  picks it up again. Its agent is told with its first message. */
  async noteSetupCutOff(id: string, unlinked: string[] = []): Promise<void> {
    const message = setupCutOff(unlinked);
    // Only added to, so what the log has needn't be read.
    const log = { id, eventHistory: [], eventLogPath: eventLogPath(id), logBuffer: [], logBufferBytes: 0, logFlushTimer: null };
    this.events.append(log, { type: 'status', level: 'warning', message });
    this.events.flushSync(log);
    await this.tellWithFirstMessage(id, setupNote([message]));
  }

  /** The threads working when Windows last asked whether its session can end,
   *  with how long their history was. */
  private workingAtSessionQuery = new Map<string, number>();

  /** Windows asks whether its session can end (query-session-end). It may
   *  end the agents before it tells Grove Bench that it does, so which were
   *  working is noted here. Nothing is logged yet: another app, or the user,
   *  can still call it off. */
  noteWorking(): void {
    this.workingAtSessionQuery = new Map([...this.sessions.values()].filter(working).map((s) => [s.id, s.eventHistory.length]));
  }

  /**
   * Windows is ending its session (session-end), and may kill Grove Bench
   * as soon as this returns: no quit follows to close the threads. Log the
   * turns this cuts off and write what the logs still wait for, all before
   * returning: the working threads first, then the others while there is
   * time. The agents go with the session.
   */
  endWithWindows(): void {
    const started = Date.now();
    const sessions = [...this.sessions.values()].filter((s) => !s.destroying);
    for (const session of sessions) {
      const asked = this.workingAtSessionQuery.get(session.id);
      const endedSince = session.agentEnded && asked !== undefined
        && !session.eventHistory.slice(asked).some((e) => e.type === 'result' && subagentParent(e) === undefined);
      if (session.cutOffLogged || !(working(session) || endedSince)) continue;
      session.cutOffLogged = true;
      this.keepUnfinishedReply(session);
      this.events.append(session, { type: 'turn_cut_off', reason: 'windows', at: started });
      this.events.append(session, { type: 'process_exit' });
      this.events.flushSync(session);
    }
    for (const session of sessions) {
      if (Date.now() - started > SESSION_END_WRITE_MS) break;
      this.events.flushSync(session);
    }
    // And what closed ones' logs lack.
    this.events.writeLeftSync(started + SESSION_END_WRITE_MS);
  }

  /** Dismiss the turn this thread had cut off (cut-off.ts): logged, so it
   *  stays dismissed. Waits for a thread still starting up. False when there
   *  is no thread, or nothing to dismiss. */
  async dismissCutOff(id: string): Promise<boolean> {
    if (!this.sessions.has(id)) await this.pendingSetups.get(id);
    const session = this.sessions.get(id);
    if (!session?.emit || !openCutOff(session.eventHistory)) return false;
    session.emit({ type: 'turn_cut_off_dismissed' });
    return true;
  }

  /** Whether a thread is being closed, by the user or as Grove Bench quits. */
  isClosing(id: string): boolean {
    return this.quitting || this.closing.has(id);
  }

  /** Resolves once every conversation being closed has finished shutting down. */
  async waitForCloses(): Promise<void> {
    await Promise.all(this.closing.values());
  }

  listSessions(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => ({
      id: s.id,
      branch: s.branch,
      worktreePath: s.worktreePath,
      repoPath: s.repoPath,
      status: s.status,
      agentType: s.agentType,
      createdAt: s.createdAt,
      displayName: s.displayName,
    }));
  }

  /** Each thread's agent process while it runs, with its executable when
   *  the adapter knows it, for the health line's memory (process-memory.ts).
   *  Asleep and stopped threads have none. */
  agentProcesses(): { thread: string; pid: number; exe?: string }[] {
    const agents: { thread: string; pid: number; exe?: string }[] = [];
    for (const s of this.sessions.values()) {
      const pid = s.queryHandle?.processId?.();
      if (!pid) continue;
      const exe = s.queryHandle?.processExe?.();
      agents.push({ thread: s.id, pid, ...(exe ? { exe } : {}) });
    }
    return agents;
  }

  getSessionsByRepo(repoPath: string): ManagedSession[] {
    return [...this.sessions.values()].filter((s) => s.repoPath === repoPath);
  }

  getSession(id: string): ManagedSession | undefined {
    return this.sessions.get(id);
  }

  /** What a thread has used over its life, as its agent reported it: its
   *  spend (the figure its spend limit counts, session-limits.ts) and its
   *  tokens. For a thread that isn't loaded, the larger of what was saved
   *  when it last ran and its history added up, as a resume would start from. */
  async threadUsage(id: string): Promise<ThreadUsage> {
    const session = this.sessions.get(id);
    const limits = session?.limits ?? limitsFromHistory(this.events.load(id), await worktreeManager.getThreadLimits(id).catch((e) => {
      logger.warn(`Could not read the saved usage of ${id}:`, e);
      return undefined;
    }));
    return { spendUsd: limits.threadSpendUsd, tokens: { ...limits.threadTokens } };
  }

  /** Usage across every thread since `since` (epoch ms; null for all
   *  time), removed threads included, for the Usage dialog. */
  async usageSummary(since: number | null): Promise<UsageSummary> {
    const [{ records, backfilling }, labels] = await Promise.all([this.usage.read(), this.usageLabels()]);
    return { ...summarize(records, since, labels), backfilling };
  }

  /** Every turn in the ledger, with the threads' names, for the Usage
   *  dialog's export. Waits for older history to be added, so the file has
   *  all of it; when that fails, it's what there is. */
  async usageRecords(): Promise<{ records: readonly UsageRecord[]; labels: ReadonlyMap<string, ThreadLabel> }> {
    await this.usage.settled();
    const [{ records }, labels] = await Promise.all([this.usage.read(), this.usageLabels()]);
    return { records, labels };
  }

  /** What each thread that still exists is called now. */
  private async usageLabels(): Promise<Map<string, ThreadLabel>> {
    const labels = await worktreeManager.threadLabels();
    // A loaded thread's name can be newer than the manifest's.
    for (const s of this.sessions.values()) {
      const label = labels.get(s.id);
      if (label && s.displayName) label.title = s.displayName;
    }
    return labels;
  }

  /** Save a thread's spend and spend allowance, which its history may not
   *  keep (a rewind or /clear rewrites it). */
  private saveThreadLimits(session: ManagedSession): void {
    worktreeManager.saveThreadLimits(session.id, savedThreadLimits(session.limits))
      .catch((e) => logger.warn(`Failed to save the spend of ${session.id}:`, e));
  }

  /** Before turns are cut from the history: save the limit state they count
   *  toward, for a thread that has some (one from before this was saved may
   *  not have been yet). */
  private saveThreadLimitsBeforeCut(session: ManagedSession): void {
    const { threadSpendUsd, threadAllowanceUsd, threadTokens } = session.limits;
    if (threadSpendUsd > 0 || threadAllowanceUsd !== null || threadTokens.input > 0 || threadTokens.output > 0) this.saveThreadLimits(session);
  }

  /**
   * Re-attach a new BrowserWindow to an existing running session.
   * Called after renderer reload so that IPC events flow to the new webContents.
   */
  reattachWindow(id: string, win: BrowserWindow): void {
    const session = this.sessions.get(id);
    if (session) {
      session.window = win;
    }
  }

  /**
   * Close the input stream for a session, signalling no more messages.
   * This causes the agent's event loop to exit naturally, firing
   * the completion callback. Use for single-shot sessions (subtasks,
   * merge agents) where only one instruction is sent.
   */
  closeInputStream(id: string): void {
    const session = this.sessions.get(id);
    if (!session?.queryHandle?.closeInput) return;
    session.queryHandle.closeInput();
  }

  /** Register a one-time callback for when a session's query completes. */
  onComplete(id: string, callback: (result: SessionCompletionResult) => void): void {
    this.completionCallbacks.set(id, callback);
  }

  /** Register a listener for all events on a session. */
  onEvent(id: string, callback: (event: AgentEvent) => void): void {
    const list = this.eventListeners.get(id) ?? [];
    list.push(callback);
    this.eventListeners.set(id, list);
  }

  /** Inject an external event into a session's history and broadcast it to the renderer. */
  injectEvent(id: string, event: AgentEvent): void {
    const session = this.sessions.get(id);
    if (!session) return;
    // After the text streamed before it, as emit does.
    this.flushStream(session);
    this.events.append(session, event);
    this.deliver(session, event, session.eventHistory.length - 1);
  }

  /** Start a search request (see SessionEventStore.beginSearch). Returns a
   *  function that ends it. */
  beginSearch(opts: { sweep?: boolean } = {}): () => void {
    return this.events.beginSearch(opts);
  }

  /** Search a session's history, newest match first (see searchEvents). */
  searchEventHistory(id: string, query: string, limit: number, opts: EventSearchOptions = {}): EventSearchHit[] {
    return this.events.search(id, this.sessions.get(id)?.eventHistory, query, limit, opts);
  }

  /**
   * Hand a conversation to another agent. The thread, worktree and
   * checkpoints stay; the new agent starts a session of its own, on its
   * default model, keeping the conversation's mode where it offers it (Auto:
   * see restoredPermissionMode). One that had the thread before carries on in
   * its own session, on the model it had (sessionToReturnTo). With
   * `transcript`, the next message carries a transcript of what the agent
   * doesn't know (agent-handoff.ts); the user agreed to that in the dialog.
   */
  async switchAgent(id: string, adapterId: string, opts: { transcript: boolean }): Promise<void> {
    const session = this.sessions.get(id);
    if (session?.agentType === adapterId) return;
    const adapter = adapterRegistry.get(adapterId);
    if (!adapter) throw new Error(`Unknown agent: ${adapterId}`);

    // Don't stop a working agent for one that can't run: the same check a
    // draft makes before its first message.
    const ready = await adapter.checkPrerequisites().catch(() => null);
    const keyOk = !!adapter.apiKey && hasApiKey(adapter.id) && !isApiKeyRejected(adapter.id);
    if (!ready || (!ready.available && ready.installRequired)) {
      throw new Error(`${adapter.displayName} isn't installed. Install it (Settings > Agents shows how), then switch.`);
    }
    if (ready.authenticated === false && !keyOk) {
      throw new Error(`${adapter.displayName} isn't signed in. Sign in (Settings > Agents), then switch.`);
    }
    if (!session) return this.switchFromGoneAgent(id, adapter, opts.transcript);

    // Its background agents and shells end with it: the thread says so below.
    const tasks = session.queryHandle && !session.agentEnded ? (session.liveBackgroundTasks ?? []).filter((t) => !t.observerOwned) : [];
    const asked = session.eventHistory.length;
    // The old agent mustn't keep editing while the new one starts.
    if (this.isMidTurn(id)) await this.interruptQuery(id, { keepUnsent: true });

    const previous = session.adapter;
    const swap = async () => {
      // A stopped turn may report no result, and this agent can't any more:
      // the window would show the new one working.
      await this.endStoppedTurn(session);
      const back = this.sessionToReturnTo(session.eventHistory, adapter);
      // Not the session of a rewind still to be made: it has the turns the
      // rewind took out.
      const left = session.providerSessionId && !session.pendingResumeAt && previous.capabilities.resume
        ? { fromSession: session.providerSessionId, ...(session.model && { fromModel: session.model }) }
        : {};
      const appSettings = settings.getSettings();
      const defaults = appSettings.adapterDefaults?.[adapter.id];
      const model = this.modelToReturnTo(adapter, back)
        || appSettings.defaultModels?.[adapter.id] || adapter.getModels()[0]?.id || null;
      session.adapter = adapter;
      session.agentType = adapter.id;
      session.model = model;
      // The linked projects are told about by what the new agent loads itself.
      this.rebuildAppendPrompt(session);
      // A guess the old agent is still writing isn't wanted, and its
      // failures say nothing about the new one.
      this.promptSuggestions.forget(id);
      const defaultMode = savedPermissionMode(appSettings, session.repoPath, adapter.id);
      session.permissionMode = startingPermissionMode(adapter, model, restoredPermissionMode(session.permissionMode, defaultMode), defaultMode);
      this.saveMode(id, session.permissionMode);
      session.controls = initialControls(adapter, model, defaults);
      // Tool names are the old agent's: an "always allow" for its Bash says
      // nothing about the new one's commands.
      session.alwaysAllowedTools.clear();
      session.memorySeen.clear();
      // The session it had belongs to the old agent.
      session.providerSessionId = back?.sessionId ?? null;
      // What its own conversation said of the conventions isn't known now.
      this.toldConventions(session, back ? UNSURE_CONVENTIONS : '');
      session.pendingResumeAt = null;
      session.justCleared = false;
      session.handoffSent = undefined;
      // So do its commands, which say what a message to it is (isSlashCommand).
      this.setSystemInfo(session, NO_SYSTEM_INFO);

      worktreeManager.saveAdapterType(id, adapter.id).catch((e) => logger.warn(`Failed to record agent for ${id}:`, e));
      worktreeManager.saveProviderSessionId(id, back?.sessionId ?? '').catch(() => { /* non-fatal */ });
      // No model yet (an agent never run): clear the old agent's.
      worktreeManager.saveModel(id, model).catch((e) => logger.warn(`Failed to persist model for ${id}:`, e));
      // A worktree of its own may need the new agent's files (Claude Code's
      // local settings); a direct thread's folder is the user's.
      if (session.worktreePath !== session.repoPath) {
        await worktreeManager.writeAgentSettings(session.worktreePath, session.repoPath, adapter.id)
          .catch((e) => logger.warn(`Could not write ${adapter.displayName}'s worktree settings for ${id}:`, e));
      }

      // Not one that ended, and said so, meanwhile.
      const ended = new Set(session.eventHistory.slice(asked).map((e) => (e.type === 'task_notification' ? e.taskId : null)));
      for (const t of tasks) {
        if (!ended.has(t.taskId)) session.emit?.({ type: 'task_notification', taskId: t.taskId, taskStatus: 'stopped', summary: t.description, outputFile: '' });
      }
      for (const e of switchEvents(previous, adapter, opts.transcript, left, !!back)) session.emit?.(e);
      // In the background, on the old agent.
      memoryAutosave.saveAfterSwitch({ ...this.autoSaveOptions(session), adapterType: previous.id });
    };

    // The swap happens once the old agent is closed and its event loop has
    // stopped, so nothing it still sends is taken for the new agent's; then
    // the new agent starts in its place (or on wake, for a sleeping thread).
    await this.stopQuery(id, swap);
  }

  /** Switch a thread whose agent is gone from Settings, so it can't start to
   *  be switched as above. Recorded for its next start, which is on
   *  `adapter`, in the session that one had here before if it can go back. */
  private async switchFromGoneAgent(id: string, adapter: AgentAdapter, transcript: boolean): Promise<void> {
    const from = await worktreeManager.getAdapterType(id);
    const worktree = await worktreeManager.getWorktreeOrManifest(id);
    const [fromSession, fromModel] = [await worktreeManager.getProviderSessionId(id), await worktreeManager.getModel(id)];
    if (!worktree || !from || adapterRegistry.get(from) || this.sessions.has(id)) throw new Error(`Thread ${id} not found`);
    this.events.ensureDir();
    const log = { id, eventHistory: await whenReadable(() => this.events.startLive(id)), eventLogPath: eventLogPath(id), logBuffer: [], logBufferBytes: 0, logFlushTimer: null };
    const back = this.sessionToReturnTo(log.eventHistory, adapter);
    await worktreeManager.saveAdapterType(id, adapter.id);
    await worktreeManager.saveProviderSessionId(id, back?.sessionId ?? '');
    await worktreeManager.saveModel(id, this.modelToReturnTo(adapter, back) ?? null);
    // The context meter's figures were the old agent's.
    await worktreeManager.saveContextUsage(id, null);
    if (worktree.path !== worktree.repoPath) {
      await worktreeManager.writeAgentSettings(worktree.path, worktree.repoPath, adapter.id)
        .catch((e) => logger.warn(`Could not write ${adapter.displayName}'s worktree settings for ${id}:`, e));
    }
    const left = fromSession ? { fromSession, ...(fromModel && { fromModel }) } : {};
    for (const e of switchEvents({ id: from, displayName: goneAgentName(from) }, adapter, transcript, left, !!back)) this.events.append(log, e);
    this.events.flushSync(log);
  }

  /** The session `adapter` can carry on in when the thread is switched to it. */
  private sessionToReturnTo(history: readonly AgentEvent[], adapter: AgentAdapter): ReturnType<typeof sessionToReturnTo> {
    return adapter.capabilities.resume && adapter.reopensSessions?.() !== false ? sessionToReturnTo(history, adapter.id) : null;
  }

  /** The model that session ran on, if `adapter` still has it: the session
   *  may not fit in a smaller model's context. */
  private modelToReturnTo(adapter: AgentAdapter, back: ReturnType<typeof sessionToReturnTo>): string | undefined {
    return adapter.getModels().find((m) => m.id === back?.model)?.id;
  }

  /** Whether switching the thread to this agent carries on in the session it
   *  had here before. One with no session here is read from its log: its agent
   *  may be gone (switchFromGoneAgent). */
  canReturnToAgent(id: string, adapterId: string): boolean {
    const adapter = adapterRegistry.get(adapterId);
    return !!adapter && this.sessionToReturnTo(this.sessions.get(id)?.eventHistory ?? this.events.load(id), adapter) !== null;
  }

  /** Rewind files on disk to their state at a specific user message checkpoint.
   *  When options.conversationOnly is true, only truncate the conversation
   *  without restoring files on disk. When options.filesOnly is true, only
   *  restore the files: the conversation, event history and later checkpoint
   *  refs are untouched (used for checkpoints from before a /clear, whose
   *  messages are gone). */
  async rewindFiles(id: string, userMessageId: string, options?: import('../shared/types.js').RewindOptions): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Thread ${id} not found`);

    // A checkpoint whose message is no longer in the conversation (rewound
    // away earlier, or from before a /clear) can only have its files restored.
    // Without this guard the fork point below would come back null and the
    // "rewind" would silently start a brand-new conversation.
    const inConversation = messageInThread(session, userMessageId);
    const filesOnly = !!options?.filesOnly || !inConversation;
    if (filesOnly && !options?.conversationOnly) refuseWhileAgentsRun(session);

    // A running turn would keep editing files while, and after, they are
    // restored. Stop it first; the query itself is restarted at the end.
    if (this.isMidTurn(id)) await this.interruptQuery(id);

    if (filesOnly) {
      if (options?.conversationOnly) {
        throw new Error('That message is no longer part of the thread, so there is nothing to rewind. Its files can still be restored.');
      }
      const copy = await this.restoreKeeping(session, () => session.checkpoints.restore(id, session.worktreePath, userMessageId));
      session.emit?.({ type: 'rewind', toMessageId: userMessageId, filesOnly: true });
      this.offerCopy(session, 'rewind', copy);
      return;
    }

    // Its background agents would too, and an interrupt leaves them running.
    // Their process goes with them, as it does at the end, so that none of
    // their commands is still writing.
    let background: ReturnType<typeof inBackground> = [];
    const asked = session.eventHistory.length;
    if (runningAgents(session).length > 0) {
      // While they still run: one refused must not have ended their work.
      if (!options?.conversationOnly) await session.checkpoints.checkRestore(id, session.worktreePath, userMessageId);
      background = inBackground(session);
      await this.stopQuery(id, undefined, { killTree: true });
      // The cut below may take out what showed them, and the restart then
      // doesn't tell the window they are gone.
      session.emit?.({ type: 'background_tasks_changed', tasks: [], restarted: true });
    }

    const copy = options?.conversationOnly
      ? null
      : await this.restoreKeeping(session, () => session.checkpoints.restore(id, session.worktreePath, userMessageId)).catch((err: unknown) => {
        this.sayEnded(session, background, asked, `The rewind didn't finish, but it ended what ${session.adapter.displayName} had in the background`);
        throw err;
      });

    // Remove orphaned checkpoint refs for turns after the rewind point
    await session.checkpoints.pruneAfter(id, session.worktreePath, userMessageId);

    // Cancel any pending memory auto-save so notes about the turns being
    // rewound away aren't extracted and persisted after the truncation.
    memoryAutosave.cancelAutoSave(id);

    // Fork point for a truncating resume: the provider uuid of the last
    // assistant event before the rewind target. Must be computed before the
    // event history is truncated below.
    const forkPoint = session.providerSessionId
      ? findRewindForkPoint(session.eventHistory, userMessageId)
      : null;
    // Without a truncating resume the agent would keep the rewound turns in
    // its memory, so it starts over instead (the else branch below).
    const canFork = session.adapter.capabilities.resume && session.adapter.capabilities.rewind === true;

    // Truncate event history to the rewind point so replays after refresh
    // don't resurrect events that occurred after the rewound turn.
    const rewindIdx = session.eventHistory.findLastIndex(
      (e) => e.type === 'user_message' && e.uuid === userMessageId,
    );
    const cutEvents = rewindIdx >= 0 ? session.eventHistory.slice(rewindIdx) : [];
    const removedSwitch = lastAgentChange(cutEvents);
    let keptEvents = session.eventHistory.slice(0, Math.max(rewindIdx, 0));
    if (removedSwitch) keptEvents = withoutCutSessions(keptEvents, cutEvents);
    if (rewindIdx >= 0) {
      // Exclude the rewind target message — it gets placed back into the
      // input. The disk log is rewritten to match, so save what the cut
      // turns cost first.
      this.saveThreadLimitsBeforeCut(session);
      session.unfinishedReply = undefined;
      void this.events.replace(session, keptEvents);
    }

    const rewound: Extract<AgentEvent, { type: 'rewind' }> = { type: 'rewind', toMessageId: userMessageId, ...(options?.conversationOnly && { conversationOnly: true }) };
    const target = cutEvents[0]?.type === 'user_message' ? cutEvents[0] : null;
    this.flushStream(session);
    // They counted the turns just cut. The next reply brings new ones.
    this.resetContextUsage(session);
    this.events.append(session, rewound);
    this.deliver(session, !target ? rewound : {
      ...rewound,
      message: { text: target.text, ...(target.images && { images: target.images }), ...(target.files && { files: target.files }) },
    }, session.eventHistory.length - 1);
    // Rewinding to before a switch takes its marker out of the log, which is
    // what keeps the earlier agent's turns away from this agent's background
    // tasks (agent-handoff.ts): put it back, after the rewind point. Not when
    // the point is in this agent's own turns, from before it was switched away.
    if (removedSwitch && agentAfter(keptEvents, cutEvents) !== session.adapter.id) {
      session.emit?.({ ...withoutSession(removedSwitch), transcript: false });
    }
    // Starting over below turns the agent could fork from: mark where the new
    // conversation begins, so a later rewind can't fork into the old one.
    if (!(forkPoint && canFork) && (lastTurnUuid(session.eventHistory) || removedSwitch?.returned)) {
      session.emit?.({
        type: 'status',
        level: 'warning',
        newConversation: true,
        message: canFork
          ? `${session.adapter.displayName} starts afresh from here. The thread above stays, but the agent won't remember it.`
          : `${session.adapter.displayName} can't forget part of a thread, so it starts afresh from here. The thread above stays, but the agent won't remember it.`,
      });
    }

    // After the cut, so the offer to bring the files back stays in the thread.
    // So do the ones from earlier restores that the cut took out: git still
    // has their copies, and nothing else in the app leads to them.
    for (const e of keptFileOffers(cutEvents)) session.emit?.(e);
    if (copy) this.offerCopy(session, 'rewind', copy);

    if (forkPoint && canFork) {
      // True rewind: resume the same conversation truncated at the last kept
      // chain entry, forked to a new provider session — the agent keeps the
      // turns before the rewind point and genuinely forgets everything after.
      session.pendingResumeAt = forkPoint;
    } else {
      // No provider content to keep (rewind to the first message, or the
      // provider session never initialised) — start a fresh conversation.
      session.providerSessionId = null;
      session.pendingResumeAt = null;
    }

    // The restarted query's system_init, which has the forked session's new
    // id, comes only with the next prompt. Until then, the old id is saved
    // with the point to cut it at, and never alone: a reopened thread would
    // bring the rewound messages back.
    const save = session.providerSessionId && session.pendingResumeAt
      ? worktreeManager.saveRewoundSession(id, { sessionId: session.providerSessionId, at: session.pendingResumeAt })
      : worktreeManager.saveProviderSessionId(id, '');
    save.catch(() => { /* non-fatal */ });

    // Restart the query. stopQuery() tears down the current handle and calls
    // runQuery(), which picks up pendingResumeAt (truncated fork resume) or —
    // with providerSessionId null — starts a fresh conversation.
    await this.stopQuery(id);

    // After the stop, so a tool result from the old query can't save an image
    // after the check. The rewound turns' images and files are no longer
    // shown, but for the message that went back in the box, which may still
    // be reading its own: those stay until the next prune.
    void pruneAttachments(id, target ? [...session.eventHistory, target] : session.eventHistory);
  }

  /** Put back a kept copy of the files (CheckpointManager.restoreKept). The
   *  ones it replaces are kept in turn, so it can be swapped back. */
  async bringBackFiles(id: string, copy: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Thread ${id} not found`);
    refuseWhileAgentsRun(session);
    // A running turn would keep editing the files. An agent only starting
    // (after a rewind) edits nothing, so it isn't stopped and started again.
    if (turnInFlight(session)) await this.interruptQuery(id);
    const kept = await this.restoreKeeping(session, () => session.checkpoints.restoreKept(id, session.worktreePath, copy));
    this.offerCopy(session, 'bring_back', kept);
  }

  /** Offer the copy a restore kept back in the thread. Git's marker for the
   *  restore goes once the offer is in the log: until then, a crash would
   *  leave nothing in the thread that leads to the copy. */
  private offerCopy(session: ManagedSession, reason: 'rewind' | 'bring_back' | 'unfinished', copy: string, at = Date.now()): void {
    session.emit?.({ type: 'files_kept', reason, copy, at });
    void this.events.flush(session).then(() => session.checkpoints.restoreNoted(session.id, session.worktreePath, copy));
  }

  /** Grove Bench quit during the thread's last restore, before it could offer
   *  the files back: offer them now. */
  private async offerUnfinishedRestore(session: ManagedSession): Promise<void> {
    try {
      const left = await session.checkpoints.unfinishedRestore(session.id, session.worktreePath);
      if (!left || session.destroying) return;
      if (session.eventHistory.some((e) => e.type === 'files_kept' && e.copy === left.copy)) {
        await session.checkpoints.restoreNoted(session.id, session.worktreePath, left.copy);
      } else {
        this.offerCopy(session, 'unfinished', left.copy, left.at);
      }
    } catch (err) {
      logger.warn(`Couldn't check ${session.id} for an unfinished restore:`, err);
    }
  }

  /** Run a restore that keeps a copy of the files it replaces. One that fails
   *  partway has changed some files: the thread offers that copy back. */
  private async restoreKeeping(session: ManagedSession, restore: () => Promise<string>): Promise<string> {
    try {
      return await restore();
    } catch (err) {
      const copy = (err as { copy?: unknown }).copy;
      if (typeof copy === 'string') this.offerCopy(session, 'unfinished', copy);
      throw err;
    }
  }

  /** Dry-run rewind to get the diff of what would change. */
  async getCheckpointDiff(id: string, userMessageId: string): Promise<string> {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Thread ${id} not found`);

    return session.checkpoints.diff(id, session.worktreePath, userMessageId);
  }

  /** List all checkpoints for a session, flagging those whose message has
   *  left the thread, so By turn offers what rewindFiles does, and listing
   *  the messages whose snapshot failed. */
  async listCheckpoints(id: string): Promise<import('../shared/types.js').CheckpointListItem[]> {
    const session = this.sessions.get(id);
    if (!session) return [];
    // Read before the list: a message sent meanwhile isn't one whose snapshot
    // failed. A steer joins a turn already running, and gets none.
    const sent = session.eventHistory.flatMap((e) =>
      (e.type === 'user_message' && e.uuid && !e.steer ? [{ uuid: e.uuid, text: userEventText(e), at: e.at }] : []));
    const list = await session.checkpoints.list(id, session.worktreePath, sent);
    return list.map((c) => (messageInThread(session, c.uuid) ? c : { ...c, inThread: false }));
  }

  /** Per-turn diff history (what each turn changed) plus cumulative stats. */
  async getDiffHistory(id: string): Promise<import('../shared/types.js').DiffHistoryResult> {
    const session = this.sessions.get(id);
    if (!session) return { entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 } };
    return session.checkpoints.history(id, session.worktreePath);
  }

  /** Files changed across a checkpoint comparison (for the review panel). */
  async getCheckpointFiles(id: string, uuid: string, scope: import('../shared/types.js').CheckpointDiffScope): Promise<import('../shared/types.js').GitStatusResult> {
    const session = this.sessions.get(id);
    if (!session) return { entries: [], scopeError: 'Thread not found' };
    return session.checkpoints.files(id, session.worktreePath, uuid, scope);
  }

  async getCheckpointFileDiff(id: string, uuid: string, scope: import('../shared/types.js').CheckpointDiffScope, relPath: string, renamedFrom?: string): Promise<import('../shared/types.js').FileDiffResult> {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Thread ${id} not found`);
    return session.checkpoints.fileDiff(id, session.worktreePath, uuid, scope, relPath, renamedFrom);
  }

  async getCheckpointFileLines(id: string, uuid: string, scope: import('../shared/types.js').CheckpointDiffScope, relPath: string): Promise<import('../shared/types.js').FileLinesResult> {
    const session = this.sessions.get(id);
    if (!session) return null;
    return session.checkpoints.fileLines(id, session.worktreePath, uuid, scope, relPath);
  }

  /** Return all buffered events for replay after renderer reload. Falls back to disk log. */
  getEventHistory(id: string): AgentEvent[] {
    const session = this.sessions.get(id);
    if (session) return session.eventHistory;
    return this.events.load(id);
  }

  /** A closed thread's preview (SessionEventStore.preview). */
  storedPreview(id: string): Promise<SessionPreview> {
    return this.events.preview(id);
  }

  /** Return the total number of events for a session. */
  getEventHistoryCount(id: string): number {
    const session = this.sessions.get(id);
    if (session) return session.eventHistory.length;
    return this.events.load(id).length;
  }

  /** Return a page of events from the end of the history.
   *  Returns `limit` events ending before `beforeIndex` (exclusive).
   *  If beforeIndex is undefined, returns the last `limit` events. */
  getEventHistoryPage(id: string, limit: number, beforeIndex?: number): EventHistoryPage {
    const all = this.getEventHistory(id);
    const totalCount = all.length;
    const end = beforeIndex !== undefined ? Math.min(beforeIndex, totalCount) : totalCount;
    const start = Math.max(0, end - limit);
    return {
      events: all.slice(start, end),
      totalCount,
      startIndex: start,
      turn: this.turnState(id),
    };
  }

  /** What a thread's agent has (AgentSystemInfo): a live thread's as main
   *  last learned it, a closed one's from its last report. Null when it has
   *  never said. */
  getSystemInfo(id: string): AgentSystemInfo | null {
    const session = this.sessions.get(id);
    if (session) return session.systemInfo;
    const init = lastSystemInit(eventsSinceAgentChange(this.events.load(id)));
    return init ? systemInfoOf(init) : null;
  }

  /** The agent did a /clear. What it goes on in is a new session, which some
   *  agents name only with the next prompt: until then there is none to
   *  resume, or a restart would bring back what the thread no longer shows. */
  private conversationCleared(session: ManagedSession, handle: AgentQueryHandle, emit: Emit): void {
    const now = handle.getSessionId();
    session.providerSessionId = now && now !== session.providerSessionId ? now : null;
    session.pendingResumeAt = null;
    session.justCleared = true;
    session.memorySeen.clear();
    this.conventionsForgotten(session, 'all');
    worktreeManager.saveProviderSessionId(session.id, session.providerSessionId ?? '').catch((e) => {
      logger.warn(`Failed to persist provider session ID for ${session.id}:`, e);
    });
    // The window empties the thread first: what is kept is sent to it again.
    emit({ type: 'conversation_cleared' });
    this.clearEventHistory(session.id);
    this.sayTakenLinks(session);
  }

  /** Clear event history (in-memory and on disk) for a session.
   *  Called after /clear so replays don't resurrect old messages.
   *  Triggers memory auto-save before wiping so context isn't lost.
   *  The offers to bring files back stay, as in a rewind: git keeps their
   *  copies with the thread, and nothing else in the app leads to them. */
  clearEventHistory(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      // Save memories before wiping history
      if (session.eventHistory.length > 0) {
        memoryAutosave.triggerAutoSave(this.autoSaveOptions(session));
      }
      this.saveThreadLimitsBeforeCut(session);
      const offers = keptFileOffers(session.eventHistory);
      session.unfinishedReply = undefined;
      void this.events.replace(session, clearedHistory(session.eventHistory));
      // Sent again, as the window has emptied the thread by now.
      for (const e of offers) session.emit?.(e);
      // The cleared context is gone: the meter waits for the next reply.
      session.contextUsage = null;
      session.savedContextUsage = null;
      // Keep the checkpoint refs — the user can still restore files to any
      // earlier turn — but capture a clear sentinel so the Checkpoints tab can
      // separate the cleared conversation's turns from the new one's (the
      // post-/clear system_init's resume() re-reads all refs).
      session.checkpoints.markCleared(id, session.worktreePath).catch((err) => {
        logger.warn(`[clearEventHistory] checkpoint clear marker failed for ${id}:`, err);
      });
    } else {
      // Session not running — clear disk log directly
      try {
        const history = this.events.load(id);
        this.events.clearStored(id, [...clearedHistory(history), ...keptFileOffers(history)]);
      } catch (err) {
        // Left whole, with the images and files its messages have.
        logger.warn(`[clearEventHistory] could not clear the log of ${id}:`, err);
        return;
      }
    }
    worktreeManager.saveContextUsage(id, null).catch((e) => {
      logger.warn(`Failed to forget the context usage of ${id}:`, e);
    });
    // No event refers to the thread's images or files any more.
    void removeAttachments(id);
  }

  /** Session ids that were running when the system suspended. Captured on
   *  'suspend' so that on 'resume' we can bring back exactly the tabs that were
   *  live before sleep (their SDK queries usually die during suspend). */
  private runningAtSuspend = new Set<string>();
  /** Start each turn's clock again after the PC slept (whileAsleep). */
  private wakeClocks: (() => void)[] = [];

  /** Snapshot the running sessions at suspend so wake-from-sleep can resume
   *  them, and stop their turns' clocks until then. */
  captureSuspendState(): void {
    // Windows can say it twice.
    this.startClocks();
    const ids = new Set<string>();
    for (const [id, session] of this.sessions) {
      this.wakeClocks.push(whileAsleep(session.limits));
      if (session.status === 'running') ids.add(id);
    }
    this.runningAtSuspend = ids;
  }

  private startClocks(): void {
    for (const wake of this.wakeClocks.splice(0)) wake();
  }

  /**
   * Health-check all sessions after system resume. Detects sessions whose SDK
   * query died silently (e.g. during sleep) and emits process_exit +
   * SESSION_STATUS so the renderer updates. Returns the ids of sessions that
   * were running before sleep but are no longer running — the tabs the renderer
   * should resume so they don't silently close.
   */
  healthCheckAll(): string[] {
    this.startClocks();
    for (const [id, session] of this.sessions) {
      if (session.status !== 'running') continue;

      // A running session should have a queryHandle. If it's null,
      // the query finished/crashed but the status was never updated. Or its
      // agent is only starting (a wake), which says itself how that goes.
      if (!session.queryHandle && !session.resolveQueryReady) {
        logger.warn(`[healthCheck] session ${id} has no queryHandle but status=running — marking stopped`);
        session.status = 'stopped';
        session.emit?.({ type: 'process_exit' });
        this.sendStatus(session, 'stopped');
      }
    }

    // Tabs to bring back: those that were running before sleep but whose query
    // didn't survive it. Sessions that stayed running are left alone.
    const toResume: string[] = [];
    for (const id of this.runningAtSuspend) {
      const session = this.sessions.get(id);
      if (session && session.status !== 'running') toResume.push(id);
    }
    this.runningAtSuspend.clear();
    return toResume;
  }

  get count(): number {
    return this.sessions.size;
  }

  /** Whether the thread has its agent up (or sleeping), or is still
   *  closing: its history's last turn may still be running, or is about to
   *  get its end (shutDown writes it after the thread leaves `sessions`). */
  isLive(id: string): boolean {
    return this.sessions.has(id) || this.closing.has(id);
  }

  /** Conversations still shutting down after closeSession(). */
  get closingCount(): number {
    return this.closing.size;
  }

  /** Whether some thread's log, a closed one's too, still lacks something: a
   *  quit tries to write it (closeAll). */
  get threadsUnsaved(): boolean {
    return this.events.lacksSome;
  }

  /** Setups still in flight: threads about to have an agent. */
  get pendingSetupCount(): number {
    return this.pendingSetups.size;
  }

  /** Threads working now, new ones still being set up and those a project is
   *  being added to too: what closing the
   *  window would stop, and what the tray menu counts. */
  get workingCount(): number {
    const ids = new Set([...this.pendingSetupAborts.keys()].filter((id) => !this.sessions.has(id)));
    for (const session of this.sessions.values()) if (working(session)) ids.add(session.id);
    for (const { threadId } of linksUnderway()) ids.add(threadId);
    return ids.size;
  }
}

export const sessionManager = new AgentSessionManager();
