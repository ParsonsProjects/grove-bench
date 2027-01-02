import { tick } from 'svelte';
import type { AgentEvent, AgentSystemInfo, ControlDescriptor, CutOffReason, FileAttachment, ImageAttachment, MadeFile, McpElicitationRequest, McpElicitationResponse, McpServerInfo, PermissionDecision, PermissionMode, SessionControls, StoredFile, StoredImage, ThreadTurnState } from '../../shared/types.js';
import { CONTROL_IDS, DEFAULT_DENY_MESSAGE, subagentParent } from '../../shared/types.js';
import { attachedFilesFromSent, mergeSent, type SentBlock } from '../../shared/prompt-text.js';
import { userMessageLabel } from '../lib/message-label.js';
import { gitStatusStore } from './gitStatus.svelte.js';
import { errorJustSaid, notifyOs } from '../lib/os-notify.js';
import { nextOpening } from './dock.svelte.js';
import { checkpointStore } from './checkpoints.svelte.js';
import { backgroundTaskStore } from './backgroundTask.svelte.js';
import { threadItemsStore } from './threadItems.svelte.js';
import { promptStash, type Saved } from './promptStash.svelte.js';
import { rateLimitStore } from './rateLimit.svelte.js';
import { usageStore } from './usage.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { previewStore } from './preview.svelte.js';
import { prerequisitesStore } from './prerequisites.svelte.js';
import { attachmentPayload, base64Size, formatFileSize, MAX_TOTAL_SIZE, reattach, type AttachedFile } from '../lib/file-attachments.js';
import { unsentStore, type Unsent } from './unsent.svelte.js';
import { forgetFirstMessage, forgetQueue, loadQueues, saveFirstMessage, saveQueue, type QueueSaved } from '../lib/queue-storage.js';
import { forgetAllTyped, forgetAnswers, forgetTyped } from '../lib/typed-text.js';
import { buildRefTags, composeMessage, extractAtRefs, withRefTags } from '../lib/prompt-file-refs.js';
import { approvalRequest, toolCallSummary } from '../lib/tool-names.js';
import { changesFiles, toolViewOf, type ToolView } from '../../shared/tool-view.js';
import { finishesReply, liveEventsMissingFrom } from '../../shared/live-events.js';
import { CONTINUE_PROMPT } from '../../shared/cut-off.js';
import { isSlashCommand } from '../../shared/slash-command.js';
import { agentCallInput, isAgentCall, isMessageVisible, subagentOf, threadMessages, type MessageViewMode } from '../lib/message-view.js';
import { rawRecord } from '../lib/raw-record.svelte.js';
import { limitName, type LimitKind } from '../../shared/limits.js';
import { formatResetTime } from '../lib/reset-time.js';
import { usageWindowLabel } from '../../shared/usage.js';

// ─── Chat message types ───

export interface ChatTextMessage {
  kind: 'text';
  id: string;
  text: string;
  uuid: string;
  /** Set on a subagent's messages: the Agent call that started it. They show
   *  in that subagent's panel, not the conversation's thread. */
  parentToolUseId?: string;
}

export interface ChatToolCallMessage {
  kind: 'tool_call';
  id: string;
  toolName: string;
  toolInput: unknown;
  toolUseId: string;
  uuid: string;
  result?: string;
  isError?: boolean;
  pending: boolean;
  /** True while a permission_request is pending for this tool — suppresses rendering until approved */
  awaitingPermission?: boolean;
  /** Adapter-agnostic tool category for display logic. */
  toolCategory?: import('../../shared/types.js').ToolCategory;
  /** What the call does, when the adapter described it (see shared/tool-view.ts). */
  toolView?: ToolView;
  /** Images the tool returned (a screenshot, an image file it read). */
  images?: StoredImage[];
  /** See ChatTextMessage.parentToolUseId. */
  parentToolUseId?: string;
}

/** A tool call still running, as the status bar lists it. */
export interface PendingTool {
  toolName: string;
  toolUseId: string;
  summary: string;
  /** The Agent call whose subagent's thread shows this call: the subagent it
   *  runs in, or the one it starts. */
  subagentCall?: string;
  /** The kind of subagent it runs in (Explore, ...), for a subagent's own call. */
  inSubagent?: string;
}

/** An image shown in the thread: inline while the app still has its data
 *  (just sent), a file in the conversation's attachments folder (`file`; with
 *  `path`, the worktree file it was copied from), or one the agent saved in
 *  its worktree (`path` alone), loaded from there. */
export type ThreadImage = { name: string; dataUrl: string } | { name: string; path: string } | (StoredImage & { path?: string });

/** Another file attached to a message (a PDF, audio, ...). `file` is its name
 *  in the attachments folder, once main has saved it. */
export type ThreadFile = Omit<StoredFile, 'file'> & { file?: string };

export interface ChatUserMessage {
  kind: 'user';
  id: string;
  /** What the user typed. Attachments are in `files`, `images` and `attachments`. */
  text: string;
  /** Text files attached to the message, with their content. */
  files?: SentBlock[];
  images?: ThreadImage[];
  /** Other files attached to the message (the event's `files`). */
  attachments?: ThreadFile[];
  /** SDK user message UUID — used as checkpoint ID for /rewind */
  uuid?: string;
  /** When it was sent (epoch ms). Messages from older history have none. */
  sentAt?: number;
  /** Steered into a running turn, and shown where the agent read it. It has
   *  no checkpoint of its own, so it offers no rewind. */
  steer?: boolean;
  /** Sent by Continue on a turn that was cut off (cut-off.ts). */
  continued?: boolean;
}

export interface ChatSystemMessage {
  kind: 'system';
  id: string;
  text: string;
  level?: 'warning';
  /** What auto-save wrote to memory. Not a step of the turn it lands in, so
   *  Summary shows it instead of folding it away. */
  memorySaved?: boolean;
}

export interface ChatErrorMessage {
  kind: 'error';
  id: string;
  text: string;
  /** A sign-in failure: the thread offers a way to fix the credentials. */
  auth?: boolean;
}

/** Git has no name/email for this conversation's checkout. */
export interface ChatGitIdentityMessage {
  kind: 'git_identity_missing';
  id: string;
}

export interface ChatResultMessage {
  kind: 'result';
  id: string;
  subtype: string;
  result?: string;
  totalCostUsd?: number;
  durationMs?: number;
  isError: boolean;
  errors?: string[];
}

export interface ChatPermissionMessage {
  kind: 'permission';
  id: string;
  requestId: string;
  toolName: string;
  toolInput: unknown;
  toolUseId: string;
  resolved: boolean;
  decision?: 'allow' | 'deny';
  /** Denied because nobody answered in time, not by the user. */
  timedOut?: boolean;
  /** Its call failed with no answer logged, so there is none to show. */
  unanswered?: boolean;
  decisionReason?: string;
  suggestions?: unknown[];
  /** Set by the adapter when this permission is for executing a plan. */
  isPlanExecution?: boolean;
  /** Adapter-agnostic tool category for display logic. */
  toolCategory?: import('../../shared/types.js').ToolCategory;
  /** What the call does, when the adapter described it (see shared/tool-view.ts). */
  toolView?: ToolView;
  /** Plan text extracted by the adapter for plan execution permissions. */
  planText?: string;
}

export interface ChatThinkingMessage {
  kind: 'thinking';
  id: string;
  thinking: string;
  /** Some agents give their thinking and their reply one uuid. */
  uuid?: string;
  /** See ChatTextMessage.parentToolUseId. */
  parentToolUseId?: string;
}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface QuestionItem {
  question: string;
  /** The question with nothing left out (ToolQuestion). */
  full?: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface ChatQuestionMessage {
  kind: 'question';
  id: string;
  requestId: string;
  toolUseId: string;
  questions: QuestionItem[];
  /** Only the answers offered will do: no typed one. */
  choicesOnly?: boolean;
  resolved: boolean;
  response?: string;
  /** Exact labels that were selected, for accurate resolved-state rendering */
  selectedLabels?: string[];
  /** Attached to the answer. */
  images?: ThreadImage[];
  attachments?: ThreadFile[];
  /** The agent had stopped waiting, so the answer never reached it. */
  unsent?: boolean;
  /** Closed because nobody answered in time. */
  timedOut?: boolean;
}

/** An MCP server asking the user for input (a form or a page to open). */
export interface ChatElicitationMessage {
  kind: 'elicitation';
  id: string;
  requestId: string;
  request: McpElicitationRequest;
  resolved: boolean;
  /** How it ended, once resolved. */
  action?: McpElicitationResponse['action'];
}

/** The thread paused at a limit (shared/limits.ts) and asks whether to go on. */
export interface ChatLimitMessage {
  kind: 'limit';
  id: string;
  requestId: string;
  limit: LimitKind;
  /** In the limit's units: USD, tool calls or minutes. */
  used: number;
  reachedAt: number;
  resolved: boolean;
  decision?: 'continue' | 'stop';
  /** Stopped because nobody answered in time. */
  timedOut?: boolean;
  /** When it asked. Older logs don't say. */
  askedAt?: number;
  /** How much further Continue let it go, in the limit's units. */
  granted?: number;
}

/** The files the agent made in a turn, listed just before its result
 *  (FilesMadeBlock). `more`: how many others weren't listed. `incomplete`:
 *  there may be others nobody saw. */
export interface ChatFilesMadeMessage {
  kind: 'files_made';
  id: string;
  files: MadeFile[];
  more?: number;
  incomplete?: boolean;
}

/** A restore kept a copy of the files it replaced (FilesKeptBlock): after a
 *  rewind, after bringing a copy back, or when a restore failed partway.
 *  `copy` is the kept commit, which this line brings back, made `at`. */
export interface ChatFilesKeptMessage {
  kind: 'files_kept';
  id: string;
  reason: 'rewind' | 'bring_back' | 'unfinished';
  copy: string;
  at?: number;
}

/** A turn cut off when Grove Bench stopped (turn_cut_off, cut-off.ts). The
 *  latest one offers Continue and Dismiss until a prompt or a dismissal
 *  answers it (openCutOff); then it's a line in the thread. */
export interface ChatCutOffMessage {
  kind: 'cut_off';
  id: string;
  reason: CutOffReason;
  at?: number;
  dismissed?: boolean;
}

export type ChatMessage =
  | ChatCutOffMessage
  | ChatTextMessage
  | ChatToolCallMessage
  | ChatUserMessage
  | ChatSystemMessage
  | ChatErrorMessage
  | ChatGitIdentityMessage
  | ChatResultMessage
  | ChatPermissionMessage
  | ChatThinkingMessage
  | ChatQuestionMessage
  | ChatElicitationMessage
  | ChatLimitMessage
  | ChatFilesMadeMessage
  | ChatFilesKeptMessage;

/** A message to go to in a thread. `searched`: what a search looked for, to
 *  go to that text in the message. */
export interface JumpRequest {
  eventIndex: number | null;
  uuid: string | null;
  bookmarkId: string;
  searched?: string;
}

// ─── Store ───

let msgCounter = 0;
/** How many events a jump far back reads at a time. */
const JUMP_PAGE_EVENTS = 1000;
/** What the message boxes held when Grove Bench last closed. */
const SAVED_UNSENT = unsentStore.loadThreads();
const NO_FILES: AttachedFile[] = [];

/** A prompt the user submitted while the agent was busy (connecting or mid-turn).
 *  Held in the renderer until the session is idle so it can still be removed. */
const NOTHING_PENDING = Object.freeze({ permission: false, question: false });

export interface PromptInsert {
  text: string;
  nonce: number;
  replace?: boolean;
  attachments?: AttachedFile[];
  /** `attachments` take the place of the box's own instead of joining them
   *  (editing a queued message, and putting the draft back afterwards). */
  replaceAttachments?: boolean;
  /** What the box held was put aside for this (replacePrompt), for the box
   *  to say so. */
  putAside?: Saved;
  /** So was a plan that waited for its /clear (returnToPrompt). */
  planAside?: true;
}

/** How long Undo stays offered after a queue change (DraftUndoToast's span). */
export const QUEUE_UNDO_MS = 5_000;
/** How long after a usage limit's reset a queue resumes: the PC's clock may
 *  be ahead, and a message sent early would be refused. */
const RESET_MARGIN_MS = 60_000;
const RESUME_CHECK_MS = 20_000;
/** A longer gap between two checks means the PC slept. A hidden window's
 *  timers can run as little as once a minute. */
const RESUME_SLEPT_MS = 150_000;

export interface QueuedMessage {
  id: string;
  /** Text shown in the thread once sent (includes attachment names). */
  displayText: string;
  /** Prepared outgoing text sent to main (file tags + prompt), or the slash command. */
  outgoing: string;
  images?: ImageAttachment[];
  /** Other files attached (PDFs, audio, ...), sent alongside like images. */
  files?: FileAttachment[];
  /** Slash command — dispatched through sendCommand rather than as a prompt. */
  isCommand?: boolean;
  /** The prompt as typed and attached, so Edit can put it back as it was
   *  (displayText carries the attachment names, outgoing their contents). */
  typed?: { text: string; attachments: AttachedFile[] };
  /** Files it names (@) that aren't read yet, so `outgoing` is without
   *  them: it goes once they are (readRefs). */
  refs?: string[];
  /** A steer the agent hadn't read when the turn stopped: it came back to
   *  the top of the queue (the row says "not read"). */
  notRead?: boolean;
  /** The uuid it was steered with, while notRead: should the agent read it
   *  after all, the message leaves the queue (steer user_message). */
  steerUuid?: string;
  /** The plan's usage limit turned it away before the agent began to answer:
   *  it waits here to go again, in place of the thread's copies (their
   *  uuids), which main's log keeps until then. */
  turnedAway?: string[];
  /** Continue on a cut-off turn put it first in the queue (continueCutOff). */
  continued?: boolean;
  /** For a message the app wrote (submitAbout): what it is about, so the
   *  button that sent it can say how far it has got (aboutState). Kept when
   *  it is edited or merged. */
  about?: string[];
  /** The thread's first message, back from a run that closed before main had
   *  it (queue-storage.ts). It leaves the queue should the history have one
   *  after all. */
  first?: boolean;
  /** Attachments there wasn't room to save, by name: they were gone after a
   *  restart (queue-storage.ts). It doesn't go by itself without them. */
  lost?: string[];
  /** The uuid it went to main with, for one the thread's history didn't have
   *  yet when the window or its agent went. Should main have had it after
   *  all, it leaves the queue (user_message), or isn't sent again. */
  sentAs?: string;
}

/** Whether two messages were typed and attached the same. */
function sameMessage(a: Omit<QueuedMessage, 'id'>, b: Omit<QueuedMessage, 'id'>): boolean {
  const whole = (m: Omit<QueuedMessage, 'id'>) => JSON.stringify([m.displayText, m.typed?.attachments ?? m.outgoing]);
  return whole(a) === whole(b);
}

/** Live events after which the message sent last isn't one the usage limit
 *  turned away unanswered: the agent's reply, its end, or a thread that has
 *  lost the message. */
const ANSWERED = new Set<AgentEvent['type']>([
  'assistant_text', 'partial_text', 'thinking', 'partial_thinking', 'assistant_tool_use', 'process_exit', 'conversation_cleared', 'rewind',
]);

/** A queued message whose files are being read. `then`: send it or steer it
 *  at once, as it was submitted, ahead of a paused queue. Without it, or
 *  after a Stop, it waits its turn as the others do. */
interface Reading {
  then?: 'send' | 'steer';
  /** The files that couldn't be read. */
  unread: Set<string>;
  done: Promise<void>;
}

/** How long a message whose files are being read stays out of the queue on
 *  screen when it is to go at once: they mostly take a few milliseconds. */
const SHOW_READING_MS = 300;

/** The longest what is typed in a queued message waits to be saved for a
 *  restart. */
const SAVE_EDIT_MS = 1000;

/** How long a steer waits before it goes to the agent, so Take back works:
 *  once Claude Code has it, the SDK offers no way to take it back. */
export const TAKE_BACK_MS = 5_000;

/** A message steered into the running turn (agents with
 *  capabilities.steering). Held TAKE_BACK_MS first ('holding'), then sent
 *  ('sent') until the agent reads it, when it joins the thread. */
export interface SteerItem {
  /** Also the uuid main sends it with. */
  id: string;
  displayText: string;
  outgoing: string;
  typed?: { text: string; attachments: AttachedFile[] };
  about?: string[];
  /** It was sent before, and came back unread from a reload or a restart: the
   *  agent may have it still, and read it while it waits. */
  again?: boolean;
  phase: 'holding' | 'sent';
  /** When a holding steer goes to the agent (epoch ms). */
  sendAt: number;
}

/** The queued message being edited in the message box, and what the box
 *  held before, which comes back once the edit is saved or cancelled. */
export interface QueuedEdit {
  id: string;
  stash: { text: string; attachments: AttachedFile[] };
}

/** What a Remove, Clear queue or Merge replaced, for the toast's Undo. */
export interface QueueUndo {
  label: string;
  queue: QueuedMessage[];
  paused: boolean;
  /** When it was to resume by itself (epoch ms). */
  resumeAt: number | null;
}

function nextId(): string {
  return `msg_${++msgCounter}_${Date.now()}`;
}

/** A steer that didn't reach the agent, as a queued message. */
function queuedSteer(s: SteerItem): QueuedMessage {
  return {
    id: nextId(),
    displayText: s.displayText,
    outgoing: s.outgoing,
    ...(s.typed ? { typed: s.typed } : {}),
    ...(s.about ? { about: s.about } : {}),
    ...(s.again ? { notRead: true, steerUuid: s.id } : {}),
  };
}

/** A queued message saved after an edit: `now` in its place. */
function editedItem(was: QueuedMessage, now: Omit<QueuedMessage, 'id'>): QueuedMessage {
  return {
    ...now, id: was.id,
    ...(was.first ? { first: true } : {}),
    ...(was.about && !now.isCommand ? { about: was.about } : {}),
    ...(was.turnedAway && !now.isCommand ? { turnedAway: was.turnedAway } : {}),
  };
}

/** A user message from the text as sent to the agent, plus its images and
 *  other files. */
function userMessage(sent: string, images?: ThreadImage[], attachments?: ThreadFile[], sentAt?: number): ChatUserMessage {
  const { files, typed } = attachedFilesFromSent(sent);
  return {
    kind: 'user',
    id: nextId(),
    text: typed,
    ...(files.length > 0 ? { files } : {}),
    ...(images?.length ? { images } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(sentAt !== undefined ? { sentAt } : {}),
  };
}

/**
 * Settle the prompts in `msgs` that nothing answered, the way one that
 * ended unanswered reads: permission prompts denied, the agent's questions
 * closed, MCP questions cancelled, limit questions stopped. Those `keep`
 * names (by requestId: main still waits on them) stay open, and so do the
 * tool calls waiting on them. Other tool calls stop waiting for a
 * permission, and with `toolCalls` stop running too (their turn is over),
 * except those `spare` names (a background subagent's, which outlive it).
 * Returns `msgs` itself when nothing changed.
 */
export function settlePrompts(
  msgs: ChatMessage[],
  keep: (requestId: string) => boolean = () => false,
  { toolCalls = false, spare }: { toolCalls?: boolean; spare?: (call: ChatToolCallMessage) => boolean } = {},
): ChatMessage[] {
  const stillAwaited = new Set<string>();
  for (const m of msgs) {
    if ((m.kind === 'permission' || m.kind === 'question') && !m.resolved && keep(m.requestId)) stillAwaited.add(m.toolUseId);
  }
  const settled = (m: ChatMessage): ChatMessage => {
    switch (m.kind) {
      case 'permission':
        return m.resolved || keep(m.requestId) ? m : { ...m, resolved: true, decision: 'deny' };
      case 'question':
        return m.resolved || keep(m.requestId) ? m : { ...m, resolved: true };
      case 'elicitation':
        return m.resolved || keep(m.requestId) ? m : { ...m, resolved: true, action: 'cancel' };
      case 'limit':
        return m.resolved || keep(m.requestId) ? m : { ...m, resolved: true, decision: 'stop' };
      case 'tool_call':
        if (stillAwaited.has(m.toolUseId) || !(m.awaitingPermission || (toolCalls && m.pending))) return m;
        if (m.pending && spare?.(m)) return m;
        return { ...m, awaitingPermission: false, ...(toolCalls ? { pending: false } : {}) };
      default:
        return m;
    }
  };
  const updated = msgs.map(settled);
  return updated.some((m, i) => m !== msgs[i]) ? updated : msgs;
}

/**
 * The prompt a thread waits on a reply to, as the chat knows it (see
 * MessageStore.pendingPrompt): `nth` prompts after the one main logged as
 * `after` (null: from the history's start). 0 when it is that one: main
 * has echoed it.
 */
export interface PendingPrompt {
  after: string | null;
  nth: number;
}

/**
 * Whether `events`, a history page read after `prompt` was sent, holds the
 * end of its turn (or of a later prompt's): main had it and finished it
 * before reading the page. A page doesn't start before the history the chat
 * showed, so a logged prompt missing from it is older than all of it.
 */
function promptAnsweredIn(events: readonly AgentEvent[], prompt: PendingPrompt): boolean {
  const isPrompt = (e: AgentEvent) => e.type === 'user_message' && !subagentParent(e);
  let i = prompt.after === null ? 0 : events.findIndex((e) => isPrompt(e) && (e as { uuid?: string }).uuid === prompt.after) + 1;
  for (let left = prompt.nth; left > 0; i++) {
    // Not in the page: main hadn't logged it yet.
    if (i >= events.length) return false;
    if (isPrompt(events[i])) left--;
  }
  let ended = false;
  for (; i < events.length; i++) {
    const e = events[i];
    if (subagentParent(e)) continue;
    if (e.type === 'user_message') ended = false;
    else if ((e.type === 'result' && !e.overtaken) || e.type === 'process_exit') ended = true;
  }
  return ended;
}

/** The latest cut_off in `msgs`, unless a prompt (not a steer) came after it
 *  or it was dismissed (MessageStore.openCutOff). */
function openCutOffIn(msgs: readonly ChatMessage[]): ChatCutOffMessage | null {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.kind === 'user' && !m.steer) return null;
    if (m.kind === 'cut_off') return m.dismissed ? null : m;
  }
  return null;
}

/** A prompt that main hasn't logged yet (its uuid comes with that). */
function isUnsentPrompt(m: ChatMessage): boolean {
  return m.kind === 'user' && !m.uuid;
}

/** An event as it arrives, with its index in the thread's history, or null
 *  when the history doesn't keep it. */
interface LiveEvent { event: AgentEvent; index: number | null }

class MessageStore {
  /** False for the scratch store an older history page is built in (see
   *  loadOlderEvents): it only makes messages, so it must not touch other
   *  stores (background tasks, rate limits, usage, git status, checkpoints,
   *  the Preview tab). This store's own state is the scratch instance's. */
  constructor(private readonly sideEffects = true) {
    // The window closes: a quit, an update, or a reload.
    if (sideEffects) globalThis.addEventListener?.('pagehide', () => this.saveEdits());
  }

  /** All finalized messages per session. A list and its messages are
   *  replaced to change them, never edited in place: that draws nothing. */
  private messageLists = $state.raw(rawRecord<ChatMessage[]>());
  get messagesBySession(): Record<string, ChatMessage[]> { return this.messageLists; }
  set messagesBySession(lists: Record<string, ChatMessage[]>) { this.messageLists = rawRecord(lists); }

  /** Streaming text that hasn't been finalized yet */
  streamingText = $state<Record<string, string>>({});

  /** Streaming thinking text that hasn't been finalized yet */
  streamingThinking = $state<Record<string, string>>({});

  /** Whether the agent is currently processing for a session */
  isRunning = $state<Record<string, boolean>>({});

  /** Current activity per session (what the LLM is doing right now).
   *  `toolUseId`: the call it describes, so a later tool_update to that call
   *  (ACP agents fill a call in as it runs) can refresh the name and summary. */
  activityBySession = $state<Record<string, { activity: 'thinking' | 'tool_starting' | 'generating' | 'idle'; toolName?: string; toolSummary?: string; toolUseId?: string }>>({});

  /** When each running tool call started, by toolUseId, once known (see
   *  getToolSeconds). */
  toolProgressBySession = $state<Record<string, Record<string, { since: number }>>>({});

  /** Whether the session has initialized (received system_init) and can accept messages */
  isReady = $state<Record<string, boolean>>({});
  historyLoaded = $state<Record<string, boolean>>({});

  /** Model name per session */
  modelBySession = $state<Record<string, string>>({});

  /** Current permission mode per session */
  modeBySession = $state<Record<string, PermissionMode>>({});

  /** Adapter-declared controls (descriptors for the current model + recorded
   *  values) per session, fed by controls_sync events and loadControls(). */
  controlsBySession = $state<Record<string, SessionControls>>({});

  /** The context each session's latest reply read (its input, as the
   *  context meter shows it). The thread's output total comes from main
   *  (getThreadUsage): a reply's output count here is a placeholder from
   *  when it began, repeated on each of its messages. `noCacheSplit`: a
   *  count of the whole context (after a compaction), not split by cache. */
  usageBySession = $state<Record<string, { inputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; noCacheSplit?: boolean }>>({});

  /** What each thread's agent has, as main keeps it (AgentSystemInfo):
   *  loaded with the pane, then sent each time it changes, and the MCP part
   *  from each live status. Never taken from replayed reports, which may be
   *  older. */
  systemInfoBySession = $state<Record<string, AgentSystemInfo>>({});

  /** Live MCP status per session (listMcpServers, or a background reconnect
   *  in main), with tools and errors. Absent until fetched. */
  mcpLiveBySession = $state<Record<string, McpServerInfo[]>>({});

  /** Context window size per session (from result's modelUsage, or default 200k) */
  contextWindowBySession = $state<Record<string, number>>({});
  /** The model each thread was on when its window was reported. */
  private windowModelBySession = $state<Record<string, string | undefined>>({});



  /** The agent's guess at each thread's next prompt, shown in the empty
   *  message box until the next prompt goes (prompt_suggestion events). */
  promptSuggestionBySession = $state<Record<string, string>>({});



  /** Active tab per session (survives component remount) */
  activeTabBySession = $state<Record<string, import('../lib/keyboard-shortcuts.js').WorkspaceTab>>({});
  /** When each thread's tab was last opened, for the dock (nextOpening). */
  private tabOpeningBySession = $state<Record<string, number>>({});
  /** Threads whose open tab sits beside the chat (WorkspacePane). */
  private besideBySession = $state<Record<string, boolean>>({});

  /** Activity view mode per session. Unset = the global default
   *  (settings.defaultActivityView). Not persisted across restarts. */
  viewModeBySession = $state<Record<string, import('../lib/message-view.js').MessageViewMode>>({});

  /** Draft input text per session (survives tab switches and component
   *  remounts, and restarts: saveUnsent). */
  draftBySession = $state<Record<string, string>>(
    Object.fromEntries(Object.entries(SAVED_UNSENT).map(([id, m]) => [id, m.text])),
  );
  /** Files attached to the draft, kept for the same reason: the prompt box
   *  unmounts on the Terminal and Checkpoints tabs. */
  attachmentsBySession = $state<Record<string, AttachedFile[]>>(
    Object.fromEntries(Object.entries(SAVED_UNSENT).map(([id, m]) => [id, m.attachments])),
  );

  /** Prompts waiting to be sent, oldest first. Dispatched one per turn once the
   *  session is connected and idle. See submitMessage / flushQueue. Kept in
   *  localStorage too (queue-storage.ts), so a restart doesn't lose them. */
  queuedBySession = $state<Record<string, QueuedMessage[]>>(loadQueues());

  /** Whether each queue will outlast a restart, as it was last saved, for the
   *  queue to say what won't (MessageQueue). */
  queueSavedBySession = $state<Record<string, QueueSaved>>({});

  /** Set when the user intervened (Stop, rewind). Queued prompts stay put until
   *  the user clicks Resume, so a stale follow-up doesn't fire right after a stop.
   *  A queue brought back from the last run starts paused for the same reason. */
  queuePausedBySession = $state<Record<string, boolean>>(
    Object.fromEntries(Object.keys(this.queuedBySession).map((id) => [id, true])),
  );

  /** When a queue held by a usage limit resumes by itself (epoch ms), for
   *  threads where the user asked for that (resumeQueueAtReset). Not kept
   *  over a restart: a queue brought back waits for the user. */
  queueResumeAtBySession = $state<Record<string, number>>({});
  private queueResumeTimer: ReturnType<typeof setInterval> | undefined;
  private queueResumeCheckedAt = 0;

  /** The queued message being edited in the message box, per session. */
  queuedEditBySession = $state<Record<string, QueuedEdit>>({});

  /** Messages being steered into the running turn, oldest first. */
  steersBySession = $state<Record<string, SteerItem[]>>({});
  /** A holding steer's hand-over timer, by steer id. */
  private steerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Steers handed to main and not answered yet, by session. */
  private steersInFlight = new Map<string, number>();
  /** Threads being rewound, or switched to another agent mid-turn, with how
   *  many of those each has under way. Main stops the running turn first, and
   *  its result comes before the rewind or switch does: a prompt sent on that
   *  result would go to an agent about to be restarted, and be cut from the
   *  thread with the turns rewound, or go to the new agent unasked.
   *  `turn`: one was running. `stopped`: main has stopped it (its mode_sync
   *  says so). */
  private rewinding = new Map<string, { count: number; turn: boolean; stopped: boolean }>();
  /** Live context figures (usage, result) and resets seen, by session: a
   *  count loadContextUsage compares, so main's answer doesn't replace
   *  figures that came while it was asked. */
  private contextChanges = new Map<string, number>();

  /** The last Remove, Clear queue or Merge, while its Undo is offered. */
  queueUndoBySession = $state<Record<string, QueueUndo>>({});
  private queueUndoTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Ids of messages the change made (a merge's), which Undo takes out. */
  private queueUndoAdded = new Map<string, Set<string>>();

  /** Preserved edit history after conversation-only rewind (keyed by session) */
  preservedEditHistory = $state<Record<string, { filePath: string; toolName: string; toolInput: unknown; edits: ChatToolCallMessage[] }[]>>({});

  /** Message to send once a /clear is done (clearAndSend): at the end of the
   *  turn in which the agent said it did it (`cleared`). `waited`: the turn
   *  the /clear was sent in is over, so the next one is its own. */
  private messageAfterClear: Record<string, { text: string; cleared?: true; waited?: true }> = {};

  /** Set after markSessionStopped — suppresses late permission_request events
   *  from the dying query until the next system_init re-initializes the session.
   *  Holds the Agent calls of the background subagents that outlive the stop
   *  (an interrupt): theirs still show. `agentsWorkOn`: there are any, whether
   *  or not their calls are loaded. */
  private stoppingSession: Record<string, { agents: ReadonlySet<string>; agentsWorkOn: boolean }> = {};
  /** Messages gone to main that the thread's history doesn't have yet: main
   *  waits for the agent first, which can take a while. Saved with the queue
   *  until then (saveWaiting). */
  private notLogged: Record<string, QueuedMessage[]> = {};
  /** The message sent last, while the agent hasn't begun to answer it, and
   *  the steers it has read since. */
  private unanswered: Record<string, { sent: Omit<QueuedMessage, 'id'>; steers: QueuedMessage[] }> = {};
  /** The queued message (its id) that the next steer to come back goes
   *  behind: the one the usage limit turned away, or a steer that came back
   *  before. Until another message is sent. */
  private steersGoBehind: Record<string, string> = {};
  /** Threads whose turn the user stopped, until its result comes or main has
   *  the next message. A result before that isn't of that message's turn:
   *  main sent it before it had the message. After that, main says when a
   *  result is of the turn before (`overtaken`). */
  private stoppedTurns: Record<string, true> = {};
  /** Questions that came during a stop background subagents outlive, and
   *  that don't say who asks (MCP and limit questions, a call the thread
   *  doesn't show). They wait for its end: the ones still open then are shown
   *  (see onModeSync). */
  private askedWhileStopping: Record<string, LiveEvent[]> = {};

  /** The running tasks the turn waits on, by task id: not background ones,
   *  so the thread doesn't announce them. */
  private foregroundTasks: Record<string, Set<string>> = {};

  /** Threads whose agent ended in the middle of a turn, or with a background
   *  agent at work. App reads it once main says the agent has gone. */
  private endedAtWork: Record<string, boolean> = {};

  /** Threads whose last turn finished by itself, until it has been said
   *  (sayFinished) or the thread works, stops or fails. */
  private finishedTurns = $state<Record<string, boolean>>({});

  /** Of those, the ones whose agent is about to go on by itself: a background
   *  agent ended, which it reports on in a turn of its own, or that turn has
   *  begun and it hasn't said anything yet. */
  private goesOn = $state<Record<string, boolean>>({});
  private goesOnTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** How long that is waited for, as main does (reportWaitMs). */
  goesOnMs = 30_000;

  /** The reply that shows in part, as something else came while it streamed
   *  or its turn ended: its messages and their text (see showReply). `index`:
   *  main kept it in the history, there. */
  private shownReply: Record<string, { ids: string[]; text: string; index?: number }> = {};

  /** Set when a user message has been submitted but the agent hasn't responded
   *  yet. Lets onSystemInit know not to clear isRunning — otherwise a query that
   *  (re)initializes *after* the user sent a message (e.g. the respawn following
   *  a Stop) would flip the optimistic "working" indicator back off until the
   *  first token streams. Cleared on result / process_exit / error / stop. */
  private awaitingResponse: Record<string, boolean> = {};

  /** Set when the user explicitly changes mode via UI (cycleMode / setMode).
   *  Prevents stale SDK mode_sync events from overwriting the user's choice.
   *  Cleared on system_init (new query) or authoritative session mode_sync. */
  private userExplicitMode: Record<string, boolean> = {};
  /** Modes a switch to was refused, on `model`, since the agent last started
   *  (Auto, for a model or account without it): cycleMode skips them. */
  private refusedModes: Record<string, { model: string; modes: Set<PermissionMode> }> = {};

  private cleanups = new Map<string, () => void>();

  /** When true, pushMessage appends to a temporary array instead of triggering reactive updates. */
  private _replayBuffer: ChatMessage[] | null = null;
  /** Events that fill in, answer or settle a call or prompt which was not
   *  loaded (it sits in an older history page). Applied when that page is
   *  loaded; cleared once the whole history is. */
  private orphanReplayEvents = new Map<string, AgentEvent[]>();
  private _replaySessionId: string | null = null;

  /** Absolute (prelaunch-prefixed) index of the event being ingested, or null
   *  for one the history doesn't keep. Used to stamp messages so full-history
   *  search hits can be mapped back to the message they produced. */
  private _currentEventIndex: number | null = null;

  /** Per-session map of messageId → source event index. Lets click-to-jump
   *  locate the message for a search hit's eventIndex. Stale entries (after
   *  rewind/clear) are harmless since ids are unique and we only ever look up
   *  ids of currently-present messages: a rewind keeps the events before its
   *  point where they were, and /clear leaves no message from before it. */
  private sourceIndexBySession = new Map<string, Map<string, number>>();

  /** Pagination state per session — tracks how far back we've loaded from the event log. */
  paginationBySession = $state<Record<string, { totalCount: number; loadedFromIndex: number; loading: boolean }>>({});

  /** Whether there are older events that haven't been loaded yet. */
  hasOlderEvents(sessionId: string): boolean {
    const p = this.paginationBySession[sessionId];
    return p ? p.loadedFromIndex > 0 : false;
  }

  /** How many older events remain unloaded. */
  olderEventCount(sessionId: string): number {
    const p = this.paginationBySession[sessionId];
    return p ? p.loadedFromIndex : 0;
  }

  /** Whether older events are currently being loaded. */
  isLoadingOlder(sessionId: string): boolean {
    return this.paginationBySession[sessionId]?.loading ?? false;
  }

  /** Set pagination state after initial page load. */
  setPagination(sessionId: string, totalCount: number, loadedFromIndex: number) {
    this.paginationBySession[sessionId] = { totalCount, loadedFromIndex, loading: false };
  }

  /** The older page each conversation is loading (see loadOlderEvents). */
  private olderLoads = new Map<string, Promise<void>>();

  /**
   * Load an older page of events and prepend its messages. The page is
   * replayed in a scratch store, so only its messages come back: replaying
   * old events here would set this conversation's running state, mode, model,
   * usage and background tasks back to what they were then. Tool results and
   * answers from newer events whose calls are in this page are applied to it.
   * Called while a page loads, it waits for that one: a caller paging on
   * (loadOlderUntil, for a jump) would otherwise see nothing load and stop.
   * `until`: read on to the event with this index.
   */
  async loadOlderEvents(sessionId: string, pageSize = 200, until?: number): Promise<void> {
    const p = this.paginationBySession[sessionId];
    if (p?.loading) return this.olderLoads.get(sessionId);
    if (!p || p.loadedFromIndex <= 0) return;
    const load = this.loadOlderPage(sessionId, p, pageSize, until);
    this.olderLoads.set(sessionId, load);
    try {
      await load;
    } finally {
      // Not a newer load's (the history was replaced meanwhile).
      if (this.olderLoads.get(sessionId) === load) this.olderLoads.delete(sessionId);
    }
  }

  /** Page older events until the thread shows something in `mode` (its own
   *  messages, not a subagent's), reading at most `maxEvents`. The newest
   *  page can hold nothing a view shows (Focus over a long run of tool calls
   *  or a subagent's work), and the thread would open on just the "Load
   *  older" row, with its last reply in the page before. */
  async loadOlderUntilShown(sessionId: string, mode: MessageViewMode, maxEvents: number) {
    const from = this.olderEventCount(sessionId);
    const shows = () => threadMessages(this.getMessages(sessionId)).some((m) => isMessageVisible(m, mode));
    while (!shows() && this.hasOlderEvents(sessionId) && from - this.olderEventCount(sessionId) < maxEvents) {
      const before = this.olderEventCount(sessionId);
      await this.loadOlderEvents(sessionId);
      if (this.olderEventCount(sessionId) >= before) break; // no progress: stop
    }
  }

  /** Pages on until the event at `until` is loaded (one page, without it).
   *  Its messages join the thread together: each page that joined alone
   *  would draw the thread anew, seconds of it over a long history. */
  private async loadOlderPage(sessionId: string, p: { totalCount: number; loadedFromIndex: number; loading: boolean }, pageSize: number, until = Infinity) {
    this.paginationBySession[sessionId] = { ...p, loading: true };
    let older: ChatMessage[] = [];
    let from = p.loadedFromIndex;
    // Cleared (/clear, delete, a fresh replay) while this loaded: the page
    // no longer fits. (State reads come back as proxies, so compare fields.)
    const fits = () => {
      const now = this.paginationBySession[sessionId];
      return !!now?.loading && now.loadedFromIndex === p.loadedFromIndex;
    };
    try {
      const skipDuringReplay = new Set([
        'partial_text', 'activity', 'tool_progress', 'usage',
      ]);
      do {
        const page = await window.groveBench.getEventHistoryPage(sessionId, Math.max(pageSize, Math.min(from - until, JUMP_PAGE_EVENTS)), from);
        if (!fits()) return;
        older = this.answerOrphans(sessionId, older);

        const scratch = new MessageStore(false);
        scratch._replayBuffer = [];
        scratch._replaySessionId = sessionId;
        for (let i = 0; i < page.events.length; i++) {
          const event = page.events[i];
          if (skipDuringReplay.has(event.type)) continue;
          scratch._currentEventIndex = page.startIndex + i;
          scratch.ingestEvent(sessionId, event);
        }
        scratch._currentEventIndex = null;
        // Newer results and answers, in order, after this page's own events.
        for (const event of this.orphanReplayEvents.get(sessionId) ?? []) {
          scratch.ingestEvent(sessionId, event);
        }
        backgroundTaskStore.addOlder(sessionId, page.events);

        // What still has no match waits for the next page.
        const stillOrphaned = page.startIndex > 0 ? scratch.orphanReplayEvents.get(sessionId) : undefined;
        if (stillOrphaned?.length) this.orphanReplayEvents.set(sessionId, stillOrphaned);
        else this.orphanReplayEvents.delete(sessionId);

        const stamps = scratch.sourceIndexBySession.get(sessionId);
        if (stamps) {
          let own = this.sourceIndexBySession.get(sessionId);
          if (!own) { own = new Map(); this.sourceIndexBySession.set(sessionId, own); }
          for (const [id, index] of stamps) own.set(id, index);
        }

        // Main's prompts still waiting, as of this page (none from a main
        // that doesn't say: then all of them are settled, as before).
        const pending = new Set(page.turn?.pendingPromptIds ?? []);
        older = [...this.settleOlderPage(sessionId, scratch._replayBuffer, [...older, ...this.getMessages(sessionId)], pending), ...older];
        if (page.startIndex >= from) break; // no progress: stop
        from = page.startIndex;
      } while (from > until);
    } finally {
      // Ensure loading is cleared even on error, keeping the pages read
      // before it.
      if (fits()) {
        older = this.answerOrphans(sessionId, older);
        if (older.length > 0) this.messagesBySession[sessionId] = [...older, ...this.getMessages(sessionId)];
        this.paginationBySession[sessionId] = { totalCount: p.totalCount, loadedFromIndex: from, loading: false };
      }
    }
  }

  /** Results and answers that came while a jump read on, for the messages it
   *  had read by then: those aren't in the thread yet, where they were looked
   *  for. The rest wait for the next page. */
  private answerOrphans(sessionId: string, older: ChatMessage[]): ChatMessage[] {
    const orphans = this.orphanReplayEvents.get(sessionId);
    if (!orphans || older.length === 0) return older;
    const scratch = new MessageStore(false);
    scratch._replayBuffer = older;
    scratch._replaySessionId = sessionId;
    for (const event of orphans) scratch.ingestEvent(sessionId, event);
    const rest = scratch.orphanReplayEvents.get(sessionId);
    if (rest) this.orphanReplayEvents.set(sessionId, rest);
    else this.orphanReplayEvents.delete(sessionId);
    return scratch._replayBuffer;
  }

  /**
   * Tool calls, prompts and questions in an older page that nothing answered
   * are over: they were stopped, timed out or cut off, except the prompts
   * main still waits on (`stillPending`, by requestId). The exception is a
   * page that may hold the start of a turn that is still running, which is
   * when no user message has been loaded after it yet.
   */
  private settleOlderPage(sessionId: string, older: ChatMessage[], newer: ChatMessage[], stillPending: ReadonlySet<string>): ChatMessage[] {
    const liveTurnMayBeHere = this.getIsRunning(sessionId) && !newer.some((m) => m.kind === 'user');
    if (liveTurnMayBeHere) return older;
    return settlePrompts(older, (id) => stillPending.has(id), { toolCalls: true });
  }

  /** Replace the loaded messages with the last page of the history as main
   *  now has it, keeping this conversation's live state (see loadOlderEvents). */
  private async reloadHistoryTail(sessionId: string) {
    try {
      const { totalCount } = await window.groveBench.getEventHistoryPage(sessionId, 1);
      // Cleared only now: events that arrived live until this point are in
      // the history below the count, so the page brings them back once;
      // later ones stay after it.
      this.messagesBySession[sessionId] = [];
      this.sourceIndexBySession.delete(sessionId);
      this.orphanReplayEvents.delete(sessionId);
      this.setPagination(sessionId, totalCount, totalCount);
      await this.loadOlderEvents(sessionId);
    } catch { /* keeps what it shows until the conversation is reopened */ }
  }

  /** Remember a result, update or answer that matched nothing loaded: one
   *  replayed, or a live one while older pages are left to load. */
  private noteOrphan(sessionId: string, event: AgentEvent) {
    if (this._replayBuffer === null && !this.hasOlderEvents(sessionId)) return;
    const list = this.orphanReplayEvents.get(sessionId);
    const last = list?.at(-1);
    if (!list) this.orphanReplayEvents.set(sessionId, [event]);
    // A call can send an update for each line of its output: keep one.
    else if (event.type === 'tool_update' && last?.type === 'tool_update' && last.toolUseId === event.toolUseId) list[list.length - 1] = { ...last, ...event };
    else list.push(event);
  }

  /** Page older events until the given absolute event index is loaded into the
   *  store. Used by click-to-jump from a search result — loads only as deep as
   *  the chosen match, not the whole history. */
  async loadOlderUntil(sessionId: string, eventIndex: number) {
    let guard = 0;
    // olderEventCount() === loadedFromIndex; load until it's at/below the target.
    while (this.olderEventCount(sessionId) > eventIndex && guard < 1000) {
      const before = this.olderEventCount(sessionId);
      await this.loadOlderEvents(sessionId, undefined, eventIndex);
      if (this.olderEventCount(sessionId) >= before) break; // no progress — stop
      guard++;
    }
  }

  getMessages(sessionId: string): ChatMessage[] {
    return this.messagesBySession[sessionId] ?? [];
  }

  /** The result that ended the thread's latest turn, or null before one. */
  lastResult(sessionId: string): ChatResultMessage | null {
    const msgs = this.getMessages(sessionId);
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].kind === 'result') return msgs[i] as ChatResultMessage;
    }
    return null;
  }

  getStreamingText(sessionId: string): string {
    return this.streamingText[sessionId] ?? '';
  }

  getStreamingThinking(sessionId: string): string {
    return this.streamingThinking[sessionId] ?? '';
  }

  getIsRunning(sessionId: string): boolean {
    return this.isRunning[sessionId] ?? false;
  }

  /** The user sent a prompt that has had no reply yet (see awaitingResponse). */
  isAwaitingResponse(sessionId: string): boolean {
    return !!this.awaitingResponse[sessionId];
  }

  /** The prompt waiting on a reply, or null when none is, as the chat
   *  shows it: the last prompt, counted from the last one main echoed (by
   *  its uuid). Read before a pane reloads the history, which clears the
   *  chat (see stillAwaitingResponse). */
  pendingPrompt(sessionId: string): PendingPrompt | null {
    if (!this.awaitingResponse[sessionId]) return null;
    const msgs = this.messagesBySession[sessionId] ?? [];
    let nth = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.kind !== 'user') continue;
      if (m.uuid) return { after: m.uuid, nth };
      nth++;
    }
    return nth > 0 ? { after: null, nth } : null;
  }

  /**
   * Whether the thread still waits on a reply to a prompt, given the history
   * page a pane loaded (before it is replayed, whose results clear the
   * flag). `before` is pendingPrompt() from before the chat was cleared for
   * the page. Main may have had that prompt and finished its turn before it
   * read the page: then the page holds the end, and nothing waits. One sent
   * while the page loaded (it shows in the cleared chat) waits: main read
   * the page before it got it.
   */
  stillAwaitingResponse(sessionId: string, before: PendingPrompt | null, page: readonly AgentEvent[]): boolean {
    if (!this.awaitingResponse[sessionId]) return false;
    if ((this.messagesBySession[sessionId] ?? []).some((m) => m.kind === 'user')) return true;
    return !before || !promptAnsweredIn(page, before);
  }

  /** The thread's pane closed for good: the thread was closed or deleted,
   *  or its agent stopped, so a prompt sent to it gets no reply. The events
   *  that would say so (main's close) come after the pane stopped
   *  listening, and a prompt left waiting would show the thread working
   *  when it is opened again. */
  dropAwaitingResponse(sessionId: string) {
    delete this.awaitingResponse[sessionId];
  }

  /** Set isRunning for a session using full object reassignment so Svelte 5
   *  reliably notifies all $derived subscribers (key-level mutations on
   *  $state<Record> proxies can silently fail to propagate). */
  setIsRunning(sessionId: string, value: boolean) {
    // Called on every streamed delta; an unchanged value must not reassign the
    // record, or every derived reading isRunning (in every mounted pane, the
    // sidebar, the session finder) re-runs per token.
    if (this.isRunning[sessionId] === value) return;
    this.isRunning = { ...this.isRunning, [sessionId]: value };
    // A turn starting moves the thread on from the suggestion, however it
    // starts: a prompt, or the agent on its own (a background task ended).
    if (value) {
      delete this.endedAtWork[sessionId];
      delete this.finishedTurns[sessionId];
      this.expectNoMore(sessionId);
      this.turnsStarted.set(sessionId, this.turnCount(sessionId) + 1);
      this.clearPromptSuggestion(sessionId);
    }
  }

  /** Whether the thread's turn finished and nothing queued is about to go
   *  after it: one waiting for the user (paused, or open in the box) isn't. */
  finishedTurn(sessionId: string): boolean {
    if (!this.finishedTurns[sessionId] || this.goesOn[sessionId]) return false;
    const next = this.getQueue(sessionId)[0];
    return !next || this.isQueuePaused(sessionId) || this.queuedEditBySession[sessionId]?.id === next.id;
  }

  /** The agent is about to go on after a turn that finished: that isn't said
   *  until it has, or doesn't after all. */
  private expectMore(sessionId: string) {
    if (this._replayBuffer !== null || !this.finishedTurns[sessionId]) return;
    this.goesOn[sessionId] = true;
    clearTimeout(this.goesOnTimers.get(sessionId));
    this.goesOnTimers.set(sessionId, setTimeout(() => this.expectNoMore(sessionId), this.goesOnMs));
  }

  private expectNoMore(sessionId: string) {
    clearTimeout(this.goesOnTimers.get(sessionId));
    this.goesOnTimers.delete(sessionId);
    delete this.goesOn[sessionId];
  }

  /** Say on the desktop that it finished (App, once nothing follows). */
  sayFinished(sessionId: string) {
    if (!this.finishedTurns[sessionId]) return;
    delete this.finishedTurns[sessionId];
    notifyOs('turn_complete', sessionId, 'Agent finished a turn');
  }

  /** Turns started and Stops the user asked for, per session. Read, not
   *  watched, by prStore: whether a thread stayed free between two looks (no
   *  turn ran in between, however short), and whether the user took over. */
  private turnsStarted = new Map<string, number>();
  private userStops = new Map<string, number>();

  turnCount(sessionId: string): number {
    return this.turnsStarted.get(sessionId) ?? 0;
  }

  userStopCount(sessionId: string): number {
    return this.userStops.get(sessionId) ?? 0;
  }

  // ─── Streaming delta coalescing ───
  //
  // Main sends a thread's partial_text / partial_thinking merged, up to
  // ~30 a second (session-stream.ts), so one event may carry many tokens.
  // Appending each one to streamingText would still re-render the whole
  // markdown block that often. Deltas are buffered here and applied at most
  // once per STREAM_FLUSH_MS; any non-streaming event settles the buffer
  // first so ordering relative to finalized messages is preserved.
  private static readonly STREAM_FLUSH_MS = 80;
  private streamBuf = new Map<string, { text: string; thinking: string }>();
  private streamFlushTimer: ReturnType<typeof setTimeout> | null = null;

  private bufferStreamDelta(sessionId: string, kind: 'text' | 'thinking', delta: string) {
    let buf = this.streamBuf.get(sessionId);
    if (!buf) {
      buf = { text: '', thinking: '' };
      this.streamBuf.set(sessionId, buf);
    }
    if (kind === 'text') {
      // Text starting means any pending thinking preview is obsolete.
      buf.thinking = '';
      buf.text += delta;
    } else {
      buf.thinking += delta;
    }
    if (!this.streamFlushTimer) {
      this.streamFlushTimer = setTimeout(() => this.flushStreamBuffers(), MessageStore.STREAM_FLUSH_MS);
    }
  }

  /** Apply all buffered deltas to the reactive streaming fields. */
  flushStreamBuffers() {
    if (this.streamFlushTimer) {
      clearTimeout(this.streamFlushTimer);
      this.streamFlushTimer = null;
    }
    if (this.streamBuf.size === 0) return;
    for (const [sessionId, buf] of this.streamBuf) {
      if (buf.text) {
        this.streamingText[sessionId] = (this.streamingText[sessionId] ?? '') + buf.text;
      }
      if (buf.thinking) {
        this.streamingThinking[sessionId] = (this.streamingThinking[sessionId] ?? '') + buf.thinking;
      }
    }
    this.streamBuf.clear();
  }

  /** Called before a non-streaming event is processed. Deltas that the event
   *  itself supersedes (a finalized text/thinking block) are dropped instead
   *  of rendered once more; everything else is applied first. A subagent's
   *  events (null) supersede nothing: the stream is the main agent's. */
  private settleStreamBuffer(sessionId: string, eventType: AgentEvent['type'] | null) {
    const buf = this.streamBuf.get(sessionId);
    if (!buf) return;
    if (eventType === 'assistant_text') buf.text = '';
    else if (eventType === 'thinking') buf.thinking = '';
    if (!buf.text && !buf.thinking) {
      this.streamBuf.delete(sessionId);
      return;
    }
    if (buf.text) {
      this.streamingText[sessionId] = (this.streamingText[sessionId] ?? '') + buf.text;
    }
    if (buf.thinking) {
      this.streamingThinking[sessionId] = (this.streamingThinking[sessionId] ?? '') + buf.thinking;
    }
    this.streamBuf.delete(sessionId);
  }

  getIsReady(sessionId: string): boolean {
    return this.isReady[sessionId] ?? false;
  }

  /** Set isReady for a session using full object reassignment so Svelte 5
   *  reliably notifies all $derived subscribers (key-level mutations on
   *  $state<Record> proxies can silently fail to propagate). */
  setIsReady(sessionId: string, value: boolean) {
    if (this.isReady[sessionId] === value) return;
    this.isReady = { ...this.isReady, [sessionId]: value };
    // Continue on a cut-off turn waited for the agent to come up
    // (continueCutOff). After the current replay, if any: flushQueue never
    // sends from one.
    if (value && this.sideEffects && this.hasQueuedContinue(sessionId)) {
      queueMicrotask(() => this.flushQueue(sessionId));
    }
  }

  /** Whether the conversation's chat has loaded its history since it last
   *  mounted. Until then it is empty because it is loading, not because
   *  nothing has been said. */
  isHistoryLoaded(sessionId: string): boolean {
    return this.historyLoaded[sessionId] ?? false;
  }

  setHistoryLoaded(sessionId: string, value: boolean) {
    if (this.historyLoaded[sessionId] === value) return;
    this.historyLoaded = { ...this.historyLoaded, [sessionId]: value };
  }

  /** What a message list is waiting on, per list. A list is replaced on
   *  every change, never edited in place, so each is scanned once however
   *  often it's asked: the taskbar badge and the sidebar ask for every
   *  conversation each time any of them gets a message. */
  private pendingInputByList = new WeakMap<ChatMessage[], { permission: boolean; question: boolean }>();

  private pendingInput(sessionId: string): { permission: boolean; question: boolean } {
    const msgs = this.messagesBySession[sessionId];
    if (!msgs) return NOTHING_PENDING;
    let pending = this.pendingInputByList.get(msgs);
    if (!pending) {
      pending = { permission: false, question: false };
      for (const m of msgs) {
        if (m.kind === 'permission') {
          if (!m.resolved) pending.permission = true;
        } else if (m.kind === 'question' || m.kind === 'elicitation' || m.kind === 'limit') {
          if (!m.resolved) pending.question = true;
        }
        if (pending.permission && pending.question) break;
      }
      this.pendingInputByList.set(msgs, pending);
    }
    return pending;
  }

  /** Whether a session has any unresolved permission requests */
  hasPendingPermission(sessionId: string): boolean {
    return this.pendingInput(sessionId).permission;
  }

  /** Whether the agent is blocked on an unanswered question, MCP elicitation
   *  or limit */
  hasPendingQuestion(sessionId: string): boolean {
    return this.pendingInput(sessionId).question;
  }

  /** Whether the session is waiting on the user for anything (permission or question) */
  needsInput(sessionId: string): boolean {
    return this.hasPendingPermission(sessionId) || this.hasPendingQuestion(sessionId);
  }

  getModel(sessionId: string): string {
    return this.modelBySession[sessionId] ?? '';
  }

  setModelOverride(sessionId: string, model: string): void {
    this.modelBySession[sessionId] = model;
  }

  getMode(sessionId: string): PermissionMode {
    return this.modeBySession[sessionId] ?? 'default';
  }

  getControlDescriptors(sessionId: string): ControlDescriptor[] {
    return this.controlsBySession[sessionId]?.descriptors ?? [];
  }

  /** Current value of a control. permissionMode reads the mode store (kept
   *  in sync by mode_sync); anything else reads the last controls_sync value
   *  or the descriptor default. */
  getControlValue(sessionId: string, controlId: string): string {
    if (controlId === CONTROL_IDS.permissionMode) return this.getMode(sessionId);
    const controls = this.controlsBySession[sessionId];
    return controls?.values[controlId]
      ?? controls?.descriptors.find((d) => d.id === controlId)?.default
      ?? '';
  }

  async setControl(sessionId: string, controlId: string, value: string) {
    if (controlId === CONTROL_IDS.permissionMode) {
      await this.setMode(sessionId, value as PermissionMode);
      return;
    }
    const controls = this.controlsBySession[sessionId];
    if (!controls) return;
    const previous = controls.values[controlId];
    // Reflect the choice immediately; main's controls_sync confirms it, and
    // the catch below rolls back if the adapter rejected it.
    this.controlsBySession[sessionId] = { ...controls, values: { ...controls.values, [controlId]: value } };
    try {
      await window.groveBench.setControl(sessionId, controlId, value);
    } catch (e) {
      console.warn(`[setControl] ${controlId} failed, rolling back:`, e);
      const current = this.controlsBySession[sessionId];
      if (!current) return;
      const values = { ...current.values };
      if (previous === undefined) delete values[controlId];
      else values[controlId] = previous;
      this.controlsBySession[sessionId] = { ...current, values };
    }
  }

  /** Advance a control to its next declared option (status-bar badge /
   *  Alt+M, Alt+T). Falls back to the built-in mode cycle when no descriptors
   *  have arrived yet so the shortcut never goes dead. */
  cycleControl(sessionId: string, controlId: string) {
    const descriptors = this.getControlDescriptors(sessionId);
    // A control may stand in for a well-known one (an ACP agent's effort).
    const descriptor = descriptors.find((d) => d.id === controlId) ?? descriptors.find((d) => d.role === controlId);
    if (descriptor && descriptor.id !== controlId) controlId = descriptor.id;
    if (!descriptor || descriptor.options.length === 0) {
      if (controlId === CONTROL_IDS.permissionMode) this.cycleMode(sessionId);
      return;
    }
    const current = this.getControlValue(sessionId, controlId);
    const idx = descriptor.options.findIndex((o) => o.value === current);
    const next = descriptor.options[(idx + 1) % descriptor.options.length].value;
    this.setControl(sessionId, controlId, next).catch((e) => console.error(`Failed to set ${controlId}:`, e));
  }

  /** Fetch descriptors for a session that hasn't reported controls_sync yet
   *  (e.g. restored but idle). A sync that lands mid-fetch wins. */
  async loadControls(sessionId: string) {
    if (this.controlsBySession[sessionId]) return;
    try {
      const controls = await window.groveBench.getControls(sessionId);
      if (!this.controlsBySession[sessionId]) this.controlsBySession[sessionId] = controls;
    } catch (e) {
      console.warn('[loadControls] failed:', e);
    }
  }

  getUsage(sessionId: string) {
    return this.usageBySession[sessionId] ?? { inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  }

  getSystemInfo(sessionId: string) {
    return this.systemInfoBySession[sessionId] ?? { tools: [], agents: [], skills: [], slashCommands: [], mcpServers: [] };
  }

  /** What the thread's agent has, as main sent it. */
  setSystemInfo(sessionId: string, info: AgentSystemInfo) {
    this.systemInfoBySession[sessionId] = info;
  }

  /** Ask main what the thread's agent has: as a pane opens, whatever its
   *  history page holds. */
  async loadSystemInfo(sessionId: string) {
    try {
      const info = await window.groveBench.getSystemInfo(sessionId);
      if (info) this.setSystemInfo(sessionId, info);
    } catch (e) {
      console.warn('[loadSystemInfo] failed:', e);
    }
  }

  /** Show how full the context is, as main has it: an open thread's latest
   *  figures, else those saved with it. Usage events aren't kept in the
   *  history, so a thread opened again (after a restart too) would show no
   *  meter until its next reply, and a pane mounted again would keep what it
   *  saw last. Figures that arrived while main was asked are newer, and
   *  stay. */
  async loadContextUsage(sessionId: string) {
    const changes = this.contextChanges.get(sessionId) ?? 0;
    try {
      const saved = await window.groveBench.getContextUsage(sessionId);
      if (!saved || (this.contextChanges.get(sessionId) ?? 0) !== changes) return;
      this.usageBySession[sessionId] = {
        inputTokens: saved.inputTokens,
        cacheReadTokens: saved.cacheReadTokens,
        cacheCreationTokens: saved.cacheCreationTokens,
        ...(saved.noCacheSplit ? { noCacheSplit: true } : {}),
      };
      if (saved.contextWindow) {
        this.contextWindowBySession[sessionId] = saved.contextWindow;
        this.windowModelBySession[sessionId] = saved.windowModel;
      }
    } catch (e) {
      console.warn('[loadContextUsage] failed:', e);
    }
  }

  /** Replace the MCP server list with a live status snapshot (from listMcpServers). */
  updateMcpServers(sessionId: string, servers: McpServerInfo[]) {
    // An agent that doesn't report its servers at startup has no entry yet.
    const info = this.getSystemInfo(sessionId);
    this.systemInfoBySession[sessionId] = {
      ...info,
      mcpServers: servers.map((s) => ({ name: s.name, status: s.status })),
    };
    this.mcpLiveBySession[sessionId] = servers;
  }

  /** The last live MCP status, or empty when there is none. */
  getLiveMcpServers(sessionId: string): McpServerInfo[] {
    return this.mcpLiveBySession[sessionId] ?? [];
  }

  /** Forget the live status (the agent stopped), leaving the last known one. */
  clearLiveMcpServers(sessionId: string) {
    delete this.mcpLiveBySession[sessionId];
  }

  getContextWindow(sessionId: string): number {
    return this.contextWindowBySession[sessionId] ?? 200_000;
  }

  /** The window the thread's latest result named, and for which model. */
  reportedWindow(sessionId: string): { size: number; model?: string } | undefined {
    const size = this.contextWindowBySession[sessionId];
    return size ? { size, model: this.windowModelBySession[sessionId] } : undefined;
  }

  /** How long a tool call has run, in whole seconds: 0 when it isn't known.
   *  The agent says so only now and then (Claude Code after 30 seconds), so it
   *  is counted here in between. */
  getToolSeconds(sessionId: string, toolUseId: string | undefined, now = Date.now()): number {
    const since = toolUseId ? this.toolProgressBySession[sessionId]?.[toolUseId]?.since : undefined;
    return since === undefined ? 0 : Math.max(0, Math.round((now - since) / 1000));
  }

  private countToolFrom(sessionId: string, toolUseId: string, since: number) {
    this.toolProgressBySession[sessionId] = { ...this.toolProgressBySession[sessionId], [toolUseId]: { since } };
  }

  /** A tool call came in live: it is running, unless it may have to wait for
   *  another one. Call before it is in the list. */
  private countNewCall(sessionId: string, toolUseId: string, parentToolUseId?: string) {
    if (this._replayBuffer !== null) return;
    const waits = this.getMessagesForMutation(sessionId).some((m) => m.kind === 'tool_call' && m.pending && m.parentToolUseId === parentToolUseId);
    if (!waits) this.countToolFrom(sessionId, toolUseId, Date.now());
  }

  private stopCountingTool(sessionId: string, toolUseId: string) {
    const counts = this.toolProgressBySession[sessionId];
    if (!counts?.[toolUseId]) return;
    const { [toolUseId]: _done, ...rest } = counts;
    this.toolProgressBySession[sessionId] = rest;
  }

  getActivity(sessionId: string) {
    return this.activityBySession[sessionId] ?? { activity: 'idle' as const };
  }

  getActiveTab(sessionId: string): import('../lib/keyboard-shortcuts.js').WorkspaceTab {
    return this.activeTabBySession[sessionId] ?? 'activity';
  }

  setActiveTab(sessionId: string, tab: import('../lib/keyboard-shortcuts.js').WorkspaceTab) {
    this.activeTabBySession[sessionId] = tab;
    // Over the dock's other panels, as whatever was opened last is.
    if (tab !== 'activity') this.tabOpeningBySession[sessionId] = nextOpening();
  }

  /** The opening its tab last had in the dock (nextOpening). */
  getTabOpening(sessionId: string): number {
    return this.tabOpeningBySession[sessionId] ?? 0;
  }

  /** WorkspacePane says whether the open tab sits beside the chat, or in its
   *  place because there's no room for both. */
  setBeside(sessionId: string, beside: boolean) {
    if ((this.besideBySession[sessionId] ?? false) !== beside) this.besideBySession[sessionId] = beside;
  }

  /** Whether the chat is in view: no tab is open, or it's beside the chat. */
  isThreadShown(sessionId: string): boolean {
    return this.getActiveTab(sessionId) === 'activity' || (this.besideBySession[sessionId] ?? false);
  }

  /** Bring the chat into view. A tab beside it stays open; one covering it closes. */
  showThread(sessionId: string) {
    if (!this.isThreadShown(sessionId)) this.setActiveTab(sessionId, 'activity');
  }

  getViewMode(sessionId: string): import('../lib/message-view.js').MessageViewMode {
    return this.viewModeBySession[sessionId] ?? settingsStore.current.defaultActivityView ?? 'summary';
  }

  setViewMode(sessionId: string, mode: import('../lib/message-view.js').MessageViewMode) {
    this.viewModeBySession[sessionId] = mode;
  }

  getDraft(sessionId: string): string {
    return this.draftBySession[sessionId] ?? '';
  }

  setDraft(sessionId: string, text: string) {
    this.draftBySession[sessionId] = text;
    this.saveUnsent(sessionId);
  }

  /** Keep what the message box holds for a restart. While a queued message
   *  is open in it, that is what the box held before: the queue is saved with
   *  the message as changed (saveWaiting). */
  private saveUnsent(sessionId: string) {
    if (!this.sideEffects) return;
    if (this.queuedEditBySession[sessionId]) {
      this.editsToSave.add(sessionId);
      this.saveEditsTimer ??= setTimeout(() => this.saveEdits(), SAVE_EDIT_MS);
    }
    unsentStore.save(sessionId, () => this.queuedEditBySession[sessionId]?.stash
      ?? { text: this.getDraft(sessionId), attachments: this.attachmentsBySession[sessionId] ?? NO_FILES });
  }

  private editsToSave = new Set<string>();
  private saveEditsTimer: ReturnType<typeof setTimeout> | undefined;
  private saveEdits() {
    clearTimeout(this.saveEditsTimer);
    this.saveEditsTimer = undefined;
    const threads = [...this.editsToSave];
    this.editsToSave.clear();
    for (const id of threads) if (this.queuedEditBySession[id]) this.saveWaiting(id);
  }

  getAttachments(sessionId: string): AttachedFile[] {
    return this.attachmentsBySession[sessionId] ?? [];
  }

  setAttachments(sessionId: string, files: AttachedFile[]) {
    if (files.length > 0) this.attachmentsBySession[sessionId] = files;
    else delete this.attachmentsBySession[sessionId];
    this.saveUnsent(sessionId);
  }

  getPromptSuggestion(sessionId: string): string | null {
    return this.promptSuggestionBySession[sessionId] ?? null;
  }

  clearPromptSuggestion(sessionId: string) {
    delete this.promptSuggestionBySession[sessionId];
  }

  /** Everything the user wrote in a thread that hasn't gone, oldest first:
   *  what is queued or being steered, then the message box. */
  unsentMessages(sessionId: string): Unsent[] {
    const edit = this.queuedEditBySession[sessionId];
    const box: Unsent = { text: this.getDraft(sessionId), attachments: this.getAttachments(sessionId) };
    const waiting = [...this.getSteers(sessionId), ...this.getQueue(sessionId).filter((m) => !m.continued)]
      .map((m): Unsent => (m.id === edit?.id ? box : m.typed ?? { text: m.displayText, attachments: [] }));
    return $state.snapshot<Unsent[]>([...waiting, edit?.stash ?? box])
      .filter((m) => !!m.text.trim() || m.attachments.length > 0);
  }

  // ── Outgoing message queue ───────────────────────────────────────────────
  // The input never locks. A prompt submitted while the agent is busy —
  // still connecting after the first send, mid-turn, or waiting on a
  // permission — is parked here and sent when the turn finishes. The first
  // prompt of a fresh session is never queued: the SDK only reports
  // system_init once it has something to process, so holding it would
  // deadlock the "connecting" state.

  getQueue(sessionId: string): QueuedMessage[] {
    return this.queuedBySession[sessionId] ?? [];
  }

  /** The queue as it shows: without a message that is on its way, but for the
   *  files it names, for the moment that takes. */
  getShownQueue(sessionId: string): QueuedMessage[] {
    const queue = this.getQueue(sessionId);
    return queue.some((m) => this.justSubmitted.has(m.id)) ? queue.filter((m) => !this.justSubmitted.has(m.id)) : queue;
  }
  private justSubmitted = $state.raw<ReadonlySet<string>>(new Set());

  /** Every change to a queue goes through here, so it is saved for the next
   *  run (queue-storage.ts). An empty queue has nothing left to pause. */
  private setQueue(sessionId: string, items: QueuedMessage[]) {
    // Saved with the queue from here on.
    if (this.getQueue(sessionId).some((m) => m.first)) forgetFirstMessage(sessionId);
    this.queuedBySession = { ...this.queuedBySession, [sessionId]: items };
    if (items.length === 0) this.unpauseQueue(sessionId);
    this.saveWaiting(sessionId);
  }

  /** Put messages in at the front of the queue, or at place `at`. Undo keeps
   *  them there: one it brings back goes behind them, as before the change. */
  private putAhead(sessionId: string, items: QueuedMessage[], at = 0) {
    const queue = this.getQueue(sessionId);
    const undo = this.queueUndoBySession[sessionId];
    if (undo) {
      const undoAt = at === 0 ? 0 : undo.queue.findIndex((m) => m.id === queue[at - 1].id) + 1;
      this.queueUndoBySession = { ...this.queueUndoBySession, [sessionId]: { ...undo, queue: undo.queue.toSpliced(undoAt, 0, ...items) } };
    }
    this.setQueue(sessionId, queue.toSpliced(at, 0, ...items));
  }

  /** Save the queue, behind what the thread's history may never get: messages
   *  main hasn't logged yet, one that waits for its /clear, and steers the
   *  agent hasn't read. The message open in the box is saved as it is there. */
  private saveWaiting(sessionId: string) {
    const afterClear = this.messageAfterClear[sessionId]?.text;
    const sent = [
      ...(this.notLogged[sessionId] ?? []),
      ...(afterClear !== undefined ? [{ id: nextId(), displayText: afterClear, outgoing: afterClear }] : []),
      ...this.getSteers(sessionId).map((s): QueuedMessage => ({ ...queuedSteer(s), ...(s.phase === 'sent' ? { notRead: true, steerUuid: s.id } : {}) })),
    ];
    const editing = this.queuedEditBySession[sessionId]?.id;
    const queue = this.getQueue(sessionId).map((m) => (m.id === editing ? this.asEdited(sessionId, m) ?? m : m));
    const saved = saveQueue(sessionId, $state.snapshot<QueuedMessage[]>([...sent, ...queue]));
    this.queueSavedBySession[sessionId] = saved;
    // Saved in both places, it would come back twice.
    if (saved !== 'none' && queue.some((m) => m.first)) forgetFirstMessage(sessionId);
  }

  /** A message goes to main: keep it until the history has it. Returns the
   *  uuid it goes with. */
  private keepUntilLogged(sessionId: string, item: Omit<QueuedMessage, 'id'>): string {
    const sentAs = item.sentAs ?? crypto.randomUUID();
    this.notLogged[sessionId] = [...(this.notLogged[sessionId] ?? []), { ...item, id: nextId(), sentAs }];
    this.saveWaiting(sessionId);
    return sentAs;
  }

  /** The history has a message, or main refused it: it isn't kept longer. */
  private forgetNotLogged(sessionId: string, uuid: string) {
    const kept = this.notLogged[sessionId];
    if (!kept?.some((m) => m.sentAs === uuid)) return;
    this.notLogged[sessionId] = kept.filter((m) => m.sentAs !== uuid);
    this.saveWaiting(sessionId);
  }

  /** The agent has gone: what main hadn't logged by then waits in the paused
   *  queue, not in the thread. */
  private queueNotLogged(sessionId: string) {
    const kept = this.notLogged[sessionId];
    if (!kept?.length) return;
    delete this.notLogged[sessionId];
    const texts = new Set(kept.map((m) => attachedFilesFromSent(m.outgoing).typed));
    this.messagesBySession[sessionId] = this.getMessages(sessionId).filter((m) => !(isUnsentPrompt(m) && texts.has((m as ChatUserMessage).text)));
    this.putAhead(sessionId, kept);
    this.pauseQueue(sessionId);
  }

  isQueuePaused(sessionId: string): boolean {
    return this.queuePausedBySession[sessionId] ?? false;
  }

  /** Whether nothing may go now, though the agent may be idle: a rewind or a
   *  switch is under way (`rewinding`), or a message waits for its /clear, which would
   *  wipe out what went before it (clearAndSend). */
  private isHeld(sessionId: string): boolean {
    return this.rewinding.has(sessionId) || sessionId in this.messageAfterClear;
  }

  /** Whether a submission right now would be sent immediately (vs queued).
   *  Idle with nothing queued: send. Idle with a paused queue: the user is
   *  intervening, so their new prompt goes ahead of the held items. Idle with
   *  an unpaused, non-empty queue (transient, e.g. the next one is open in the
   *  box), or a message that goes once its files are read: queue behind to
   *  keep order. */
  canSendNow(sessionId: string): boolean {
    if (this.getIsRunning(sessionId) || this.isHeld(sessionId)) return false;
    const queue = this.getQueue(sessionId);
    return queue.length === 0 || (this.isQueuePaused(sessionId) && !queue.some((m) => this.reading.get(m.id)?.then === 'send'));
  }

  /** Submit a prompt: send it now if the agent is idle, otherwise queue it. */
  submitMessage(sessionId: string, msg: Pick<QueuedMessage, 'displayText' | 'outgoing' | 'images' | 'files' | 'typed' | 'refs'>): 'sent' | 'queued' {
    return this.submitOrQueue(sessionId, { ...msg, isCommand: false });
  }

  /** Queued messages whose files are being read, by message id. */
  private reading = new Map<string, Reading>();

  /** Read the files a queued message names. It keeps its place meanwhile,
   *  and can be edited or removed. One from the last run comes here once it
   *  is next (flushQueue). */
  private readRefs(sessionId: string, id: string, then?: Reading['then']) {
    const now = this.reading.get(id);
    if (now) {
      now.then = then ?? now.then;
      return;
    }
    const queue = this.getQueue(sessionId);
    const item = queue.find((m) => m.id === id);
    if (!item) return;
    const refs = Array.isArray(item.refs) ? item.refs.filter((r) => typeof r === 'string') : [];
    // Steers go in the order they were written.
    const before = then === 'steer' ? this.reading.get(queue[this.steersAhead(sessionId) - 1]?.id)?.done : undefined;
    const unread = new Set<string>();
    const reading: Reading = {
      then,
      unread,
      done: Promise.all([buildRefTags(refs, (ref) => window.groveBench.readFile(sessionId, ref), (ref) => unread.add(ref)).catch(() => []), before])
        .then(([tags]) => this.refsRead(sessionId, id, reading, tags)),
    };
    this.reading.set(id, reading);
  }

  /** How many messages at the front of the queue are steers whose files are
   *  being read. */
  private steersAhead(sessionId: string): number {
    return this.getQueue(sessionId).findLastIndex((m) => this.reading.get(m.id)?.then === 'steer') + 1;
  }

  /** A queued message has the files it names: it can go. */
  private refsRead(sessionId: string, id: string, reading: Reading, tags: string[]) {
    // Saved again since.
    if (this.reading.get(id) !== reading) return;
    this.reading.delete(id);
    const read = (m: QueuedMessage) => (m.id === id ? withRefTags(m, tags) : m);
    const undo = this.queueUndoBySession[sessionId];
    if (undo) this.queueUndoBySession = { ...this.queueUndoBySession, [sessionId]: { ...undo, queue: undo.queue.map(read) } };
    // Removed, or its thread is gone.
    if (!this.getQueue(sessionId).some((m) => m.id === id)) return;
    if (reading.unread.size > 0) {
      const one = reading.unread.size === 1;
      unsentStore.say(sessionId, `Couldn't read ${[...reading.unread].join(', ')}. The agent gets ${one ? 'its name' : 'their names'}, but not what is in ${one ? 'it' : 'them'}.`, true, true);
    }
    this.setQueue(sessionId, this.getQueue(sessionId).map(read));
    if (reading.then === 'steer' && this.getIsRunning(sessionId)) this.steerQueued(sessionId, id);
    else if (reading.then === 'send') this.sendQueuedNow(sessionId, id);
    this.flushQueue(sessionId);
  }

  /** Queue a message to go at once, but for the files it names. */
  private queueToRead(sessionId: string, item: Omit<QueuedMessage, 'id'>, then: 'send' | 'steer') {
    const id = nextId();
    this.justSubmitted = new Set([...this.justSubmitted, id]);
    setTimeout(() => (this.justSubmitted = new Set([...this.justSubmitted].filter((s) => s !== id))), SHOW_READING_MS);
    const at = then === 'steer' ? this.steersAhead(sessionId) : 0;
    this.putAhead(sessionId, [{ ...item, id }], at);
    this.readRefs(sessionId, id, then);
  }

  /** Send or queue a message the app wrote for the user (the PR tab's, say),
   *  by the same rule as one they typed. `about` names what it is for. One
   *  open in the box to edit is left as it is. */
  submitAbout(sessionId: string, text: string, about: string[]): 'sent' | 'queued' {
    const item: Omit<QueuedMessage, 'id'> = { displayText: text, outgoing: text, isCommand: false, about };
    if (this.canSendNow(sessionId)) {
      this.dispatch(sessionId, item);
      return 'sent';
    }
    this.setQueue(sessionId, [...this.getQueue(sessionId), { ...item, id: nextId() }]);
    return 'queued';
  }

  /** Replies (submitReply) that go even from a paused queue, by message id. */
  private replies = new Set<string>();

  /** Send what the user typed with their no to a request, for an agent that
   *  can't be told it with the no: as their next message, ahead of the queue
   *  and behind an earlier reply. Typed while the agent waits on them, it
   *  goes as one typed to an idle agent would: a paused queue stays paused
   *  for the rest. */
  submitReply(sessionId: string, text: string) {
    const item: Omit<QueuedMessage, 'id'> = { displayText: text, outgoing: text, isCommand: false };
    if (this.canSendNow(sessionId)) {
      this.dispatch(sessionId, item);
      return;
    }
    const id = nextId();
    const at = this.getQueue(sessionId).findLastIndex((m) => this.replies.has(m.id)) + 1;
    this.replies.add(id);
    this.putAhead(sessionId, [{ ...item, id }], at);
  }

  /** What the running turn is about, from the messages it was given. */
  private workingOnBySession = $state<Record<string, readonly string[]>>({});
  /** Told what a message was about once it is sent, and again if it turns
   *  out never to have reached the agent. One listener: the PR store, which
   *  can't be imported here (it imports this one). */
  private onAbout: ((about: readonly string[], how: 'sent' | 'undelivered') => void) | null = null;
  setAboutListener(listener: (about: readonly string[], how: 'sent' | 'undelivered') => void) {
    this.onAbout = listener;
  }

  /** How far a message about this has got: waiting in the queue, what the
   *  agent is working on now, or neither. */
  aboutState(sessionId: string, about: string): 'queued' | 'working' | null {
    const waiting = [...this.getQueue(sessionId), ...this.getSteers(sessionId)];
    if (waiting.some((m) => m.about?.includes(about))) return 'queued';
    return this.getIsRunning(sessionId) && this.workingOnBySession[sessionId]?.includes(about) ? 'working' : null;
  }

  /** All of `done` was dealt with another way: take the messages the app
   *  queued about nothing else out, with Undo. One edited since, or open in
   *  the box, holds the user's own words and stays. */
  removeQueuedAbout(sessionId: string, done: ReadonlySet<string>) {
    const queue = this.getQueue(sessionId);
    const open = this.queuedEditBySession[sessionId]?.id;
    const left = queue.filter((m) => !m.about?.length || !!m.typed || m.id === open || !m.about.every((a) => done.has(a)));
    if (left.length === queue.length) return;
    this.offerQueueUndo(sessionId, 'Message about the resolved comment removed.');
    this.setQueue(sessionId, left);
    this.flushQueue(sessionId);
  }

  /** Submit a slash command. /rewind is client-side and always immediate;
   *  everything else follows the same send-or-queue rule as prompts. */
  submitCommand(sessionId: string, command: string): 'sent' | 'queued' {
    const trimmed = command.trim();
    if (trimmed === '/rewind') {
      this.openRewindDialog(sessionId);
      return 'sent';
    }
    if (this.switchModeCommand(sessionId, trimmed)) {
      // Typed over a queued message open in the box: that one stays as it was.
      this.cancelQueuedEdit(sessionId);
      return 'sent';
    }
    return this.submitOrQueue(sessionId, { displayText: trimmed, outgoing: trimmed, isCommand: true });
  }

  /** /plan and /code switch the mode, as the message box's own picker does,
   *  for an agent with Plan mode (Claude Code's, which doesn't take either
   *  command from Grove). To another agent they are only text. Before its
   *  controls have loaded the agent is taken to have it; main refuses a mode
   *  it doesn't offer. */
  private switchModeCommand(sessionId: string, command: string): boolean {
    const mode = command === '/plan' ? 'plan' : command === '/code' ? 'default' : null;
    if (!mode) return false;
    const modeControl = this.getControlDescriptors(sessionId).find((d) => d.id === CONTROL_IDS.permissionMode);
    if (modeControl && !modeControl.options.some((o) => o.value === 'plan')) return false;
    void this.setMode(sessionId, mode);
    return true;
  }

  private submitOrQueue(sessionId: string, item: Omit<QueuedMessage, 'id'>): 'sent' | 'queued' {
    // A queued message open in the box: Enter saves it in its place.
    const edit = this.queuedEditBySession[sessionId];
    if (edit) {
      const queue = this.getQueue(sessionId);
      if (queue.some((m) => m.id === edit.id)) {
        this.saveInPlace(sessionId, edit.id, item);
        this.closeQueuedEdit(sessionId);
        this.flushQueue(sessionId);
        return 'queued';
      }
      // It went meanwhile (sent or removed): this is a message of its own.
      delete this.queuedEditBySession[sessionId];
    }
    if (this.canSendNow(sessionId)) {
      if (item.refs?.length) {
        this.queueToRead(sessionId, item, 'send');
        return 'queued';
      }
      // A paused queue stays paused: the held items only go out on Resume.
      this.dispatch(sessionId, item);
      return 'sent';
    }
    const id = nextId();
    this.setQueue(sessionId, [...this.getQueue(sessionId), { ...item, id }]);
    if (item.refs?.length) this.readRefs(sessionId, id);
    return 'queued';
  }

  /** Save an edited message in its place in the queue. It only goes once the
   *  files it names are read (flushQueue). */
  private saveInPlace(sessionId: string, id: string, item: Omit<QueuedMessage, 'id'>) {
    this.setQueue(sessionId, this.getQueue(sessionId).map((m) => (m.id === id ? editedItem(m, item) : m)));
    this.reading.delete(id);
    if (item.refs?.length) this.readRefs(sessionId, id);
  }

  /** The queued message open in the box, as it is there: `item` itself when it
   *  wasn't changed. Null for something that can't wait in the queue: a shell
   *  command, /rewind, or a command with files. */
  private asEdited(sessionId: string, item: QueuedMessage): QueuedMessage | null {
    if (!this.isEditChanged(sessionId, item)) return item;
    const text = this.getDraft(sessionId).trim();
    const files = $state.snapshot<AttachedFile[]>(this.getAttachments(sessionId));
    const command = isSlashCommand(text, this.getSystemInfo(sessionId).slashCommands);
    if (text.startsWith('!') || text === '/rewind' || (command && files.length > 0)) return null;
    return editedItem(item, command
      ? { displayText: text, outgoing: text, isCommand: true }
      : { ...composeMessage(text, files, extractAtRefs(text)), isCommand: false });
  }

  /** Something else is done with the queue while a message is open in the box:
   *  save what was changed there, as Enter does. What can't be saved is put
   *  aside. */
  private saveQueuedEdit(sessionId: string): Pick<PromptInsert, 'putAside'> {
    const id = this.queuedEditBySession[sessionId]?.id;
    const item = this.getQueue(sessionId).find((m) => m.id === id);
    if (!item) return {};
    const edited = this.asEdited(sessionId, item);
    if (!edited) return { putAside: this.putEditAside(sessionId) };
    if (edited !== item) this.saveInPlace(sessionId, item.id, edited);
    return {};
  }

  private putEditAside(sessionId: string): Saved {
    return promptStash.add(sessionId, this.getDraft(sessionId), $state.snapshot<AttachedFile[]>(this.getAttachments(sessionId)));
  }

  /** Remove one queued message. Undo brings it back for a few seconds. */
  removeQueuedMessage(sessionId: string, id: string) {
    if (!this.getQueue(sessionId).some((m) => m.id === id)) return;
    const editing = this.queuedEditBySession[sessionId]?.id === id;
    // Undo brings it back as it was changed.
    const aside = editing ? this.saveQueuedEdit(sessionId) : {};
    this.offerQueueUndo(sessionId, 'Message removed.');
    this.setQueue(sessionId, this.getQueue(sessionId).filter((m) => m.id !== id));
    if (editing) this.closeQueuedEdit(sessionId, aside);
    // It may have been holding the queue (see flushQueue).
    this.flushQueue(sessionId);
  }

  /** Remove every queued message. Undo brings them back for a few seconds. */
  clearQueue(sessionId: string) {
    if (this.getQueue(sessionId).length === 0) return;
    const aside = this.saveQueuedEdit(sessionId);
    this.offerQueueUndo(sessionId, 'Queue cleared.');
    this.setQueue(sessionId, []);
    this.closeQueuedEdit(sessionId, aside);
  }

  /** Open a queued message in the message box to edit it. It keeps its
   *  place: Enter saves it there (see submitOrQueue), as do Edit on another,
   *  Send and Merge, and Cancel or Esc leaves it as it was. Whatever the box
   *  held comes back afterwards. Returns false for nothing to edit. */
  editQueuedMessage(sessionId: string, id: string): boolean {
    const item = this.getQueue(sessionId).find((m) => m.id === id);
    if (!item) return false;
    if (this.queuedEditBySession[sessionId]?.id === id) {
      // Already open, maybe changed: only back to the box.
      this.requestPromptInsert(sessionId, '');
      return true;
    }
    const aside = this.saveQueuedEdit(sessionId);
    // Moving from one queued message to another keeps the first one's stash:
    // the box held the other message, not the user's draft.
    const stash = this.queuedEditBySession[sessionId]?.stash
      ?? { text: this.getDraft(sessionId), attachments: [...this.getAttachments(sessionId)] };
    this.queuedEditBySession = { ...this.queuedEditBySession, [sessionId]: { id, stash } };
    // It no longer goes by itself once its files are read.
    delete this.reading.get(id)?.then;
    this.putInPrompt(sessionId, item.typed?.text ?? item.displayText, item.typed?.attachments ?? [], aside);
    // Moving the edit off the next message lets that one go.
    this.flushQueue(sessionId);
    return true;
  }

  /** Leave the queued message being edited as it was. */
  cancelQueuedEdit(sessionId: string) {
    if (!this.queuedEditBySession[sessionId]) return;
    this.closeQueuedEdit(sessionId);
    // It was held while it was open (see flushQueue).
    this.flushQueue(sessionId);
  }

  /** The queued message open in the box, with its place in the queue
   *  (1 = next), or null. */
  getQueuedEdit(sessionId: string): { id: string; position: number } | null {
    const edit = this.queuedEditBySession[sessionId];
    if (!edit) return null;
    const index = this.getQueue(sessionId).findIndex((m) => m.id === edit.id);
    return index < 0 ? null : { id: edit.id, position: index + 1 };
  }

  /** End an edit and put back what the box held before it. */
  private closeQueuedEdit(sessionId: string, aside: Pick<PromptInsert, 'putAside'> = {}) {
    const edit = this.queuedEditBySession[sessionId];
    if (!edit) return;
    delete this.queuedEditBySession[sessionId];
    this.putInPrompt(sessionId, edit.stash.text, edit.stash.attachments, aside);
    // It may have been saved with changes that were dropped.
    if (this.sideEffects) this.saveWaiting(sessionId);
  }

  /** Whether the queued message open in the box was changed there. Emptying
   *  the box doesn't count: that isn't a message to keep. */
  private isEditChanged(sessionId: string, item: QueuedMessage): boolean {
    const text = this.getDraft(sessionId).trim();
    const files = this.getAttachments(sessionId);
    if (!text && files.length === 0) return false;
    return text !== (item.typed?.text ?? item.displayText).trim()
      || JSON.stringify(files) !== JSON.stringify(item.typed?.attachments ?? []);
  }

  /** Take queued messages out that the agent has after all, or that aren't
   *  needed any more. Undo doesn't bring them back. One open in the box
   *  closes; if it was changed there, that never went, so it is put aside. */
  private leaveQueue(sessionId: string, gone: (m: QueuedMessage) => boolean) {
    const items = this.getQueue(sessionId).filter(gone);
    if (items.length === 0) return;
    this.setQueue(sessionId, this.getQueue(sessionId).filter((m) => !gone(m)));
    for (const m of items) this.forgetInQueueUndo(sessionId, m.id);
    const open = items.find((m) => m.id === this.queuedEditBySession[sessionId]?.id);
    if (!open) return;
    this.closeQueuedEdit(sessionId, this.isEditChanged(sessionId, open) ? { putAside: this.putEditAside(sessionId) } : {});
  }

  /** Make the box hold exactly `text` and `attachments`, mounted or not. */
  private putInPrompt(sessionId: string, text: string, attachments: AttachedFile[], aside: Pick<PromptInsert, 'putAside' | 'planAside'> = {}) {
    this.setDraft(sessionId, text);
    this.setAttachments(sessionId, attachments);
    this.requestPromptInsert(sessionId, text, { replace: true, attachments, replaceAttachments: true, ...aside });
  }

  /** Move a queued message one place earlier (-1) or later (1). */
  moveQueuedMessage(sessionId: string, id: string, delta: -1 | 1) {
    const queue = [...this.getQueue(sessionId)];
    const from = queue.findIndex((m) => m.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= queue.length) return;
    [queue[from], queue[to]] = [queue[to], queue[from]];
    this.setQueue(sessionId, queue);
    // The message being edited may no longer be next (see flushQueue).
    this.flushQueue(sessionId);
  }

  /** Why the queue can't be merged into one message, or null when it can. */
  queueMergeBlocker(sessionId: string): string | null {
    const queue = this.getQueue(sessionId);
    if (queue.length < 2) return 'There is only one message';
    if (queue.some((m) => m.isCommand)) return "Commands can't be merged with other messages";
    const size = queue.reduce((n, m) => n + m.outgoing.length
      + (m.images ?? []).reduce((k, img) => k + base64Size(img.data), 0)
      + (m.files ?? []).reduce((k, f) => k + base64Size(f.data), 0), 0);
    if (size > MAX_TOTAL_SIZE) return `Together they are over ${formatFileSize(MAX_TOTAL_SIZE)}, the most one message can take`;
    return null;
  }

  /** Merge the queued messages into one, so they go in a single turn, in
   *  queue order with a blank line between them. Undo splits them again. */
  mergeQueue(sessionId: string): boolean {
    if (this.queueMergeBlocker(sessionId) !== null) return false;
    const aside = this.saveQueuedEdit(sessionId);
    // Changed into a command, or too big now.
    if (this.queueMergeBlocker(sessionId) !== null) {
      this.closeQueuedEdit(sessionId, aside);
      return false;
    }
    const queue = this.getQueue(sessionId);
    const join = (parts: string[]) => parts.filter((p) => p.trim()).join('\n\n');
    const images = queue.flatMap((m) => m.images ?? []);
    const files = queue.flatMap((m) => m.files ?? []);
    const about = [...new Set(queue.flatMap((m) => m.about ?? []))];
    const turnedAway = queue.flatMap((m) => m.turnedAway ?? []);
    const lost = queue.flatMap((m) => m.lost ?? []);
    const refs = queue.flatMap((m) => m.refs ?? []);
    const merged: QueuedMessage = {
      id: nextId(),
      displayText: join(queue.map((m) => m.displayText)),
      outgoing: mergeSent(queue.map((m) => m.outgoing), queue.map((m) => m.typed?.text)),
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
      typed: {
        text: join(queue.map((m) => m.typed?.text ?? m.displayText)),
        attachments: queue.flatMap((m) => m.typed?.attachments ?? []),
      },
      ...(refs.length > 0 ? { refs } : {}),
      ...(queue.some((m) => m.first) ? { first: true } : {}),
      ...(queue.some((m) => m.notRead) ? { notRead: true } : {}),
      ...(about.length > 0 ? { about } : {}),
      ...(turnedAway.length > 0 ? { turnedAway } : {}),
      ...(lost.length > 0 ? { lost } : {}),
    };
    this.offerQueueUndo(sessionId, `${queue.length} messages merged into one.`, [merged.id]);
    this.closeQueuedEdit(sessionId, aside);
    this.setQueue(sessionId, [merged]);
    if (merged.refs) this.readRefs(sessionId, merged.id);
    this.flushQueue(sessionId);
    return true;
  }

  /** Send one queued message now, ahead of the others. With the agent idle
   *  it starts the next turn; a paused queue stays paused for the rest. One
   *  whose files are still being read goes once they are.
   *  Returns false when it doesn't go now (the agent is working, or see isHeld). */
  sendQueuedNow(sessionId: string, id: string): boolean {
    if (this.getIsRunning(sessionId) || this.isHeld(sessionId)) return false;
    if (this.queuedEditBySession[sessionId]?.id === id) this.closeQueuedEdit(sessionId, this.saveQueuedEdit(sessionId));
    const queue = this.getQueue(sessionId);
    const item = queue.find((m) => m.id === id);
    if (!item) return false;
    if (item.refs) {
      this.readRefs(sessionId, id, 'send');
      return false;
    }
    this.setQueue(sessionId, queue.filter((m) => m.id !== id));
    this.forgetInQueueUndo(sessionId, id);
    this.dispatch(sessionId, item);
    return true;
  }

  getQueueUndo(sessionId: string): QueueUndo | null {
    return this.queueUndoBySession[sessionId] ?? null;
  }

  /** Remember the queue before a change, for Undo. `added`: ids of messages
   *  the change made (a merge's), which Undo takes out again. */
  private offerQueueUndo(sessionId: string, label: string, added: string[] = []) {
    this.queueUndoBySession = {
      ...this.queueUndoBySession,
      [sessionId]: {
        label,
        queue: this.getQueue(sessionId),
        paused: this.isQueuePaused(sessionId),
        resumeAt: this.getQueueResumeAt(sessionId),
      },
    };
    this.queueUndoAdded.set(sessionId, new Set(added));
    clearTimeout(this.queueUndoTimers.get(sessionId));
    this.queueUndoTimers.set(sessionId, setTimeout(() => this.dismissQueueUndo(sessionId), QUEUE_UNDO_MS));
  }

  dismissQueueUndo(sessionId: string) {
    clearTimeout(this.queueUndoTimers.get(sessionId));
    this.queueUndoTimers.delete(sessionId);
    this.queueUndoAdded.delete(sessionId);
    delete this.queueUndoBySession[sessionId];
  }

  /** A message that has gone to the agent isn't brought back by Undo. One
   *  the change made (a merge's) carries the others with it: undoing would
   *  send them again, so Undo is withdrawn. */
  private forgetInQueueUndo(sessionId: string, id: string) {
    if (this.queueUndoAdded.get(sessionId)?.has(id)) {
      this.dismissQueueUndo(sessionId);
      return;
    }
    const undo = this.queueUndoBySession[sessionId];
    if (!undo || !undo.queue.some((m) => m.id === id)) return;
    this.queueUndoBySession = { ...this.queueUndoBySession, [sessionId]: { ...undo, queue: undo.queue.filter((m) => m.id !== id) } };
  }

  /** Bring back what the last Remove, Clear queue or Merge took out of the
   *  queue, each after the message it followed. The others stay as they are
   *  now, edited or moved since, and paused if a stop or a failed turn paused
   *  it meanwhile. */
  undoQueueChange(sessionId: string) {
    const undo = this.queueUndoBySession[sessionId];
    if (!undo) return;
    const added = this.queueUndoAdded.get(sessionId) ?? new Set<string>();
    this.dismissQueueUndo(sessionId);
    // An edit of a message Undo takes out (a merge's) has nothing to save to.
    const edit = this.queuedEditBySession[sessionId];
    const merged = this.getQueue(sessionId).find((m) => m.id === edit?.id && added.has(m.id));
    if (merged) this.closeQueuedEdit(sessionId, this.isEditChanged(sessionId, merged) ? { putAside: this.putEditAside(sessionId) } : {});
    const queue = this.getQueue(sessionId).filter((m) => !added.has(m.id));
    undo.queue.forEach((m, i) => {
      if (queue.some((q) => q.id === m.id)) return;
      queue.splice(i === 0 ? 0 : queue.findIndex((q) => q.id === undo.queue[i - 1].id) + 1, 0, m);
    });
    this.setQueue(sessionId, queue);
    if (undo.paused && undo.queue.length > 0) {
      this.queuePausedBySession = { ...this.queuePausedBySession, [sessionId]: true };
      if (undo.resumeAt !== null && this.getQueueResumeAt(sessionId) === null) this.resumeQueueAt(sessionId, undo.resumeAt);
    }
    this.flushQueue(sessionId);
  }

  getSteers(sessionId: string): SteerItem[] {
    return this.steersBySession[sessionId] ?? [];
  }

  private setSteers(sessionId: string, steers: SteerItem[]) {
    this.steersBySession = { ...this.steersBySession, [sessionId]: steers };
    this.saveWaiting(sessionId);
  }

  /** Steer a message into the running turn. It waits TAKE_BACK_MS, which
   *  Take back can use, then goes to the agent (handOverSteer). With no turn
   *  running or one about to be cleared or rewound (isHeld), or a queued
   *  message open in the box, it is an ordinary message.
   *  The caller checks the agent can steer and that it is text only. */
  submitSteer(sessionId: string, msg: Pick<QueuedMessage, 'displayText' | 'outgoing' | 'typed' | 'about' | 'refs'>): 'steering' | 'sent' | 'queued' {
    if (this.queuedEditBySession[sessionId] || !this.getIsRunning(sessionId) || this.isHeld(sessionId)) {
      return this.submitMessage(sessionId, msg);
    }
    if (!msg.refs?.length && this.steersAhead(sessionId) === 0) return this.holdSteer(sessionId, msg);
    // The turn may end while its files are read: then it goes next, as a
    // steer in its hold does.
    this.queueToRead(sessionId, { ...msg, isCommand: false }, 'steer');
    return 'queued';
  }

  private holdSteer(sessionId: string, msg: Pick<QueuedMessage, 'displayText' | 'outgoing' | 'typed' | 'about' | 'steerUuid'>): 'steering' {
    // One kept over a reload may still be with the agent: main knows it by
    // its uuid. One given back goes under a new one, as the agent can pass
    // over a uuid it has had.
    const before = msg.steerUuid && !this.givenBack.has(msg.steerUuid) ? msg.steerUuid : undefined;
    const id = before ?? crypto.randomUUID();
    const steer: SteerItem = {
      id,
      displayText: msg.displayText,
      outgoing: msg.outgoing,
      ...(msg.typed ? { typed: msg.typed } : {}),
      ...(msg.about ? { about: msg.about } : {}),
      ...(before ? { again: true } : {}),
      phase: 'holding',
      sendAt: Date.now() + TAKE_BACK_MS,
    };
    this.setSteers(sessionId, [...this.getSteers(sessionId), steer]);
    this.steerTimers.set(id, setTimeout(() => void this.handOverSteer(sessionId, id), TAKE_BACK_MS));
    return 'steering';
  }

  /** Whether a queued message could be steered (Send now while the agent
   *  works): text only, not a command, and not one that takes the place of
   *  its first try. */
  canSteerQueued(item: QueuedMessage): boolean {
    return !item.isCommand && !item.images?.length && !item.files?.length && !item.turnedAway;
  }

  /** Send now on a queued message while the agent works: steer it into
   *  this turn instead of waiting for the next. */
  steerQueued(sessionId: string, id: string): boolean {
    if (!this.getIsRunning(sessionId) || this.isHeld(sessionId)) return this.sendQueuedNow(sessionId, id);
    if (this.queuedEditBySession[sessionId]?.id === id) this.closeQueuedEdit(sessionId, this.saveQueuedEdit(sessionId));
    const queue = this.getQueue(sessionId);
    const item = queue.find((m) => m.id === id);
    if (!item || !this.canSteerQueued(item)) return false;
    if (item.refs) {
      this.readRefs(sessionId, id, 'steer');
      return false;
    }
    this.setQueue(sessionId, queue.filter((m) => m.id !== id));
    this.forgetInQueueUndo(sessionId, id);
    this.holdSteer(sessionId, item);
    return true;
  }

  /** Take a steer back into the message box before it goes to the agent. */
  takeBackSteer(sessionId: string, id: string): boolean {
    const steer = this.getSteers(sessionId).find((s) => s.id === id && s.phase === 'holding');
    if (!steer) return false;
    clearTimeout(this.steerTimers.get(id));
    this.steerTimers.delete(id);
    this.setSteers(sessionId, this.getSteers(sessionId).filter((s) => s.id !== id));
    this.appendToPrompt(sessionId, steer.typed?.text ?? steer.displayText, steer.typed?.attachments);
    return true;
  }

  /** The hold is over: send the steer to the agent. One that can't go (the
   *  turn ended meanwhile) is queued to go next instead. */
  private async handOverSteer(sessionId: string, id: string) {
    this.steerTimers.delete(id);
    const steer = this.getSteers(sessionId).find((s) => s.id === id && s.phase === 'holding');
    if (!steer) return;
    // Sent from here on: Take back can no longer work.
    this.setSteers(sessionId, this.getSteers(sessionId).map((s) => (s.id === id ? { ...s, phase: 'sent' as const } : s)));
    // Until main answers, the queue waits (flushQueue): should the turn end
    // meanwhile, this steer goes next, ahead of the queued messages.
    this.steersInFlight.set(sessionId, (this.steersInFlight.get(sessionId) ?? 0) + 1);
    let outcome: 'steered' | 'not-running' | 'unsupported';
    try {
      outcome = await window.groveBench.steerMessage(sessionId, steer.outgoing, id);
    } catch (e) {
      console.warn(`[steer] couldn't steer a message into ${sessionId}, so it is queued instead:`, e);
      outcome = 'not-running';
    } finally {
      const left = (this.steersInFlight.get(sessionId) ?? 1) - 1;
      if (left > 0) this.steersInFlight.set(sessionId, left);
      else this.steersInFlight.delete(sessionId);
    }
    // It may be in the queue already, if its agent went meanwhile.
    const waiting = this.getSteers(sessionId).some((s) => s.id === id);
    if (outcome !== 'steered' && waiting) this.steersToQueue(sessionId, [steer], { notRead: false });
    else this.flushQueue(sessionId);
  }

  /** Steers that didn't reach the agent, or that it never read, go to the
   *  front of the queue in their order, one that comes later behind them.
   *  `pause`: hold the queue (a stop). `held`: they were in their hold, so
   *  any sent before that still comes back goes ahead of them. */
  private steersToQueue(sessionId: string, steers: SteerItem[], opts: { notRead: boolean; pause?: boolean; held?: boolean }) {
    if (steers.length === 0) return;
    const ids = new Set(steers.map((s) => s.id));
    for (const id of ids) {
      clearTimeout(this.steerTimers.get(id));
      this.steerTimers.delete(id);
      if (opts.notRead) this.givenBack.add(id);
    }
    this.setSteers(sessionId, this.getSteers(sessionId).filter((s) => !ids.has(s.id)));
    const items = steers.map((s): QueuedMessage => ({ ...queuedSteer(s), ...(opts.notRead ? { notRead: true, steerUuid: s.id } : {}) }));
    const at = this.getQueue(sessionId).findIndex((m) => m.id === this.steersGoBehind[sessionId]) + 1;
    this.putAhead(sessionId, items, at);
    if (!opts.held) this.steersGoBehind[sessionId] = items[items.length - 1].id;
    if (opts.pause) this.pauseQueue(sessionId);
    this.flushQueue(sessionId);
  }

  /** The turn ended (or stopped) before a held steer went: queue it. */
  private queueHeldSteers(sessionId: string, opts: { pause?: boolean } = {}) {
    this.steersToQueue(sessionId, this.getSteers(sessionId).filter((s) => s.phase === 'holding'), { notRead: false, held: true, ...opts });
  }

  /** The agent read a steer: it leaves the waiting rows (and the queue, for
   *  one given back unread before). */
  private steerRead(sessionId: string, uuid: string, text: string) {
    const steers = this.getSteers(sessionId);
    const steer = steers.find((s) => s.id === uuid);
    const queued = this.getQueue(sessionId).find((m) => m.steerUuid === uuid);
    const undone = this.getQueueUndo(sessionId)?.queue.find((m) => m.steerUuid === uuid);
    // Should the usage limit turn the turn away, it goes again too.
    const { notRead: _notRead, steerUuid: _steerUuid, ...again } = steer ? queuedSteer(steer) : queued ?? undone ?? { id: nextId(), displayText: text, outgoing: text };
    this.unanswered[sessionId]?.steers.push({ ...again, turnedAway: [uuid] });
    const about = steer?.about ?? queued?.about;
    // It joins the turn, so what that is about already still stands.
    if (about) this.startedOn(sessionId, [...(this.workingOnBySession[sessionId] ?? []), ...about], about);
    if (steer) this.setSteers(sessionId, steers.filter((s) => s.id !== uuid));
    this.leaveQueue(sessionId, (m) => m.steerUuid === uuid);
    if (undone) this.forgetInQueueUndo(sessionId, undone.id);
  }

  /** The steers the agent let go in this run, by uuid. */
  private givenBack = new Set<string>();

  /** Main gave back steers the agent never read (steer_returned). */
  private onSteersReturned(sessionId: string, event: Extract<AgentEvent, { type: 'steer_returned' }>) {
    for (const { uuid } of event.steers) this.givenBack.add(uuid);
    const steers = this.getSteers(sessionId);
    // One saved as sent is in the queue already, after a reload.
    const back = event.steers.filter((r) => !this.getQueue(sessionId).some((m) => m.steerUuid === r.uuid)).map((r): SteerItem =>
      steers.find((s) => s.id === r.uuid) ?? { id: r.uuid, displayText: r.text, outgoing: r.text, phase: 'sent', sendAt: 0 });
    this.steersToQueue(sessionId, back, { notRead: true, pause: event.stopped === true });
  }

  /** The thread's cut-off turn still waiting for Continue or Dismiss
   *  (cut-off.ts): its latest cut_off message, unless a prompt came after it
   *  or it was dismissed. From the loaded messages; a thread whose history
   *  isn't loaded has its preview's (sessionPreviews). */
  openCutOff(sessionId: string): ChatCutOffMessage | null {
    return openCutOffIn(this.messagesBySession[sessionId] ?? []);
  }

  /** Whether Continue has put its prompt in the queue, not sent yet. */
  hasQueuedContinue(sessionId: string): boolean {
    return this.getQueue(sessionId).some((m) => m.continued);
  }

  /** Whether that prompt is on its way: queued, the queue not paused (a
   *  restored queue starts paused, as one does after Stop or a rewind), and
   *  the thread's agent up or starting. Until then the cut-off turn still
   *  waits on the user, and its notice still offers Continue. */
  isContinuePending(sessionId: string): boolean {
    if (!this.hasQueuedContinue(sessionId) || this.isQueuePaused(sessionId)) return false;
    const status = sessionStore.sessions.find((s) => s.id === sessionId)?.status;
    return status !== undefined && status !== 'stopped';
  }

  /**
   * Continue a turn Grove Bench cut off: CONTINUE_PROMPT goes first, ahead of
   * anything queued, which follows one turn at a time, as Resume would send
   * it. It goes now if the agent is ready; else once it is (flushQueue after
   * system_init), so it also works for a thread whose agent is only starting
   * again (Continue all at launch).
   */
  continueCutOff(sessionId: string) {
    if (!this.hasQueuedContinue(sessionId)) {
      const item: QueuedMessage = { id: nextId(), displayText: CONTINUE_PROMPT, outgoing: CONTINUE_PROMPT, continued: true };
      this.putAhead(sessionId, [item]);
    }
    this.unpauseQueue(sessionId);
    if (this.getIsReady(sessionId)) this.flushQueue(sessionId, { resumed: true });
  }

  /** Dismiss the thread's cut-off turn: it stays as it is, and a Continue
   *  still waiting in the queue goes. Main logs it, so it stays dismissed. */
  dismissCutOff(sessionId: string) {
    this.leaveQueue(sessionId, (m) => m.continued === true);
    this.markCutOffDismissed(sessionId);
    void window.groveBench.dismissCutOff(sessionId).catch(() => {});
  }

  /** Live, or as its event is replayed, when the notice is still in the
   *  replay's buffer. */
  private markCutOffDismissed(sessionId: string) {
    const msgs = this.getMessagesForMutation(sessionId);
    const open = openCutOffIn(msgs);
    if (!open) return;
    this.setMessagesForMutation(sessionId, msgs.map((m) => (m === open ? { ...open, dismissed: true } : m)));
  }

  /** Lift a pause (Stop, a rewind, a usage limit, a failed turn or an agent
   *  that ended or didn't start) and send the next
   *  queued item if idle. The user's call: it goes out even while limited. */
  resumeQueue(sessionId: string) {
    this.unpauseQueue(sessionId);
    this.pauseQueueUndo(sessionId, false);
    this.flushQueue(sessionId, { resumed: true });
  }

  private unpauseQueue(sessionId: string) {
    delete this.queuePausedBySession[sessionId];
    delete this.queueResumeAtBySession[sessionId];
  }

  /** When the usage limit holding a paused queue resets (epoch seconds), or
   *  null when it isn't a limit that holds it. */
  queueLimitReset(sessionId: string): number | null {
    if (!this.isQueuePaused(sessionId) || !this.isRateLimited(sessionId)) return null;
    return rateLimitStore.get(sessionId)?.resetsAt ?? null;
  }

  /** When the paused queue resumes by itself (epoch ms), or null. */
  getQueueResumeAt(sessionId: string): number | null {
    return this.queueResumeAtBySession[sessionId] ?? null;
  }

  /** Resume the queue by itself once the usage limit holding it resets. */
  resumeQueueAtReset(sessionId: string) {
    const reset = this.queueLimitReset(sessionId);
    if (reset !== null) this.resumeQueueAt(sessionId, reset * 1000 + RESET_MARGIN_MS);
    // The limit reset while the button was still on screen.
    else if (this.isQueuePaused(sessionId)) this.resumeQueue(sessionId);
  }

  /** Take that back: the queue waits for Resume, also one Undo brings back. */
  keepQueuePaused(sessionId: string) {
    delete this.queueResumeAtBySession[sessionId];
    const undo = this.queueUndoBySession[sessionId];
    if (undo) this.queueUndoBySession = { ...this.queueUndoBySession, [sessionId]: { ...undo, resumeAt: null } };
  }

  private resumeQueueAt(sessionId: string, at: number) {
    this.queueResumeAtBySession = { ...this.queueResumeAtBySession, [sessionId]: at };
    if (this.queueResumeTimer !== undefined) return;
    // By the clock, not one long timer: that would stand still while the PC
    // sleeps.
    this.queueResumeCheckedAt = Date.now();
    this.queueResumeTimer = setInterval(() => this.resumeDueQueues(), RESUME_CHECK_MS);
  }

  private resumeDueQueues() {
    const now = Date.now();
    const slept = now - this.queueResumeCheckedAt > RESUME_SLEPT_MS;
    this.queueResumeCheckedAt = now;
    // The PC was asleep: give the network, and threads whose agent didn't
    // survive it (App.svelte, onPowerResume), until the next check.
    if (slept) return;
    for (const [sessionId, at] of Object.entries(this.queueResumeAtBySession)) {
      if (at > now) continue;
      // One without its agent (it didn't survive the PC's sleep, say) takes
      // it on a later check, once it is back. A message wakes a sleeping
      // agent, and starts one that failed again.
      const status = sessionStore.sessions.find((s) => s.id === sessionId)?.status;
      if (status !== 'running' && status !== 'sleeping' && status !== 'error') continue;
      // The history would land after the message.
      if (this.historyLoaded[sessionId] === false) continue;
      this.unpauseQueue(sessionId);
      this.flushQueue(sessionId);
    }
    if (Object.keys(this.queueResumeAtBySession).length > 0) return;
    clearInterval(this.queueResumeTimer);
    this.queueResumeTimer = undefined;
  }

  /** Whether the thread's plan usage limit is reached and its reset still
   *  ahead, with no extra usage to go on. Only with a reset time: one
   *  without could stand forever, from replayed history. The SDK reports a
   *  limit only when it changes, so later turns that hit it say nothing. */
  isRateLimited(sessionId: string): boolean {
    const limit = rateLimitStore.get(sessionId);
    return limit?.status === 'rejected' && !!limit.resetsAt && !limit.extraUsage;
  }

  /** Send the oldest queued item if the session is idle and not paused.
   *  Only one is sent per call — the next goes out when its turn's result
   *  arrives, so each queued prompt gets its own turn. While the thread is
   *  at a usage limit the queue pauses instead, unless the user resumed it. */
  flushQueue(sessionId: string, opts?: { resumed?: boolean }) {
    // Never fire from replayed history: those results are old news.
    if (this._replayBuffer !== null) return;
    if (this.getIsRunning(sessionId)) return;
    if (this.isQueuePaused(sessionId) && !this.replies.has(this.getQueue(sessionId)[0]?.id)) return;
    // A steer on its way to main may come back to go first (handOverSteer).
    if (this.steersInFlight.has(sessionId)) return;
    if (this.isHeld(sessionId)) return;
    const queue = this.getQueue(sessionId);
    if (queue.length === 0) return;
    if (!opts?.resumed && this.isRateLimited(sessionId)) {
      this.pauseQueue(sessionId);
      return;
    }
    const [next, ...rest] = queue;
    // The message open in the box waits until it is saved or cancelled, and
    // the ones behind it wait too, so the order holds.
    if (this.queuedEditBySession[sessionId]?.id === next.id) return;
    // Its attachments were lost in a restart: the user says whether it goes
    // without them.
    if (next.lost && !opts?.resumed) {
      this.pauseQueue(sessionId);
      return;
    }
    // So does one until the files it names are read.
    if (next.refs) {
      this.readRefs(sessionId, next.id, opts?.resumed ? 'send' : undefined);
      return;
    }
    if (this.reading.has(next.id)) return;
    this.replies.delete(next.id);
    this.setQueue(sessionId, rest);
    this.forgetInQueueUndo(sessionId, next.id);
    this.dispatch(sessionId, next);
  }

  /** Hold what is queued until the user resumes it, and what Undo would bring
   *  back to the queue. */
  pauseQueue(sessionId: string) {
    for (const m of [...this.getQueue(sessionId), ...(this.getQueueUndo(sessionId)?.queue ?? [])]) {
      delete this.reading.get(m.id)?.then;
      this.replies.delete(m.id);
    }
    this.pauseQueueUndo(sessionId, true);
    if (this.getQueue(sessionId).length === 0) return;
    this.queuePausedBySession = { ...this.queuePausedBySession, [sessionId]: true };
  }

  private pauseQueueUndo(sessionId: string, paused: boolean) {
    const undo = this.queueUndoBySession[sessionId];
    if (undo && undo.paused !== paused) this.queueUndoBySession = { ...this.queueUndoBySession, [sessionId]: { ...undo, paused } };
  }

  /** The agent has a message: the turn is about `all`, `added` just now. */
  private startedOn(sessionId: string, all: readonly string[], added: readonly string[] = all) {
    this.workingOnBySession[sessionId] = all;
    if (added.length > 0) this.onAbout?.(added, 'sent');
  }

  private dispatch(sessionId: string, item: Omit<QueuedMessage, 'id'>) {
    if (item.isCommand && this.switchModeCommand(sessionId, item.outgoing)) {
      // No turn follows whose end would send the next one.
      this.flushQueue(sessionId);
      return;
    }
    // Sent again by hand while its first try waits for the reset: that one
    // would send it a second time.
    const queue = this.getQueue(sessionId);
    const tries = queue.filter((m) => m.turnedAway && sameMessage(m, item));
    if (tries.length > 0) {
      this.leaveQueue(sessionId, (m) => tries.includes(m));
      item = { ...item, turnedAway: [...(item.turnedAway ?? []), ...tries.flatMap((t) => t.turnedAway ?? [])] };
    }
    this.startedOn(sessionId, item.about ?? []);
    if (item.isCommand) {
      this.sendCommand(sessionId, item.outgoing, item.sentAs);
      return;
    }
    this.addSentMessage(sessionId, item);
    window.groveBench.sendMessage(
      sessionId,
      item.outgoing,
      item.images?.length ? item.images : undefined,
      item.files?.length ? item.files : undefined,
      {
        uuid: this.keepUntilLogged(sessionId, item),
        ...(item.continued ? { continued: true } : {}),
        ...(item.turnedAway?.length ? { replaces: $state.snapshot(item.turnedAway) } : {}),
      },
    );
    sessionStore.updateLastActive(sessionId);
  }

  /** The usage limit turned `item`, the message sent last, away before the
   *  agent began to answer: put it back at the front of the queue, out of
   *  the thread, and the `steers` read meanwhile after it. The queue pauses
   *  with it (onResult). */
  private returnTurnedAway(sessionId: string, item: Omit<QueuedMessage, 'id'>, steers: QueuedMessage[]) {
    const msgs = this.getMessages(sessionId);
    const at = msgs.findLastIndex((m) => m.kind === 'user' && !m.steer);
    const uuid = (msgs[at] as ChatUserMessage | undefined)?.uuid;
    const read = new Set(steers.flatMap((s) => s.turnedAway ?? []));
    this.messagesBySession[sessionId] = msgs.filter((m, i) => i !== at && !(m.kind === 'user' && m.uuid && read.has(m.uuid)));
    // A steer the agent never read that went as a message is an ordinary one.
    const { notRead: _notRead, steerUuid: _steerUuid, first: _first, sentAs: _sentAs, ...rest } = item;
    const back: QueuedMessage[] = [{ ...rest, id: nextId(), turnedAway: uuid ? [uuid] : item.turnedAway ?? [] }, ...steers];
    // A steer that came back before the turn ended is behind them already.
    if (!this.getQueue(sessionId).some((m) => m.id === this.steersGoBehind[sessionId])) this.steersGoBehind[sessionId] = back[back.length - 1].id;
    this.putAhead(sessionId, back);
  }

  /** Get all currently pending tool calls with their progress info. */
  getPendingTools(sessionId: string): PendingTool[] {
    const msgs = this.messagesBySession[sessionId] ?? [];
    const pending: PendingTool[] = [];
    for (const m of msgs) {
      if (m.kind === 'tool_call' && m.pending) {
        pending.push({
          toolName: m.toolName,
          toolUseId: m.toolUseId,
          summary: toolCallSummary(m),
          ...this.subagentOfPendingTool(msgs, m),
        });
      }
    }
    return pending;
  }

  /** The subagent a pending call opens: the one it runs in, or the one it
   *  starts (an Agent call). */
  private subagentOfPendingTool(msgs: ChatMessage[], call: ChatToolCallMessage): Pick<PendingTool, 'subagentCall' | 'inSubagent'> {
    const parent = call.parentToolUseId;
    if (parent) {
      const agentCall = msgs.find((m) => m.kind === 'tool_call' && m.toolUseId === parent) as ChatToolCallMessage | undefined;
      return { subagentCall: parent, inSubagent: agentCallInput(agentCall).agentType ?? 'subagent' };
    }
    return isAgentCall(call) ? { subagentCall: call.toolUseId } : {};
  }

  /**
   * Get all file changes across the entire thread, grouped by file path.
   * Each file keeps only the edits from its most recent turn (the last turn
   * that touched it), so changes persist across conversation continuations
   * until the file is updated by newer edits.
   */
  getLastTurnFileChanges(sessionId: string): { filePath: string; toolName: string; toolInput: unknown; edits: ChatToolCallMessage[] }[] {
    // During replay the messages are in the replay buffer, not the store.
    const msgs = this.getMessagesForMutation(sessionId);
    if (msgs.length === 0) return [];

    // Must have at least one completed turn (result message)
    const hasResult = msgs.some(m => m.kind === 'result');
    if (!hasResult) return [];

    // Split messages into turns (user → result boundaries)
    // Each turn's edits for a file supersede earlier turns' edits for the same file
    const byFile = new Map<string, { edits: ChatToolCallMessage[]; turnIndex: number }>();
    let turnIndex = 0;
    let inTurn = false;

    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];

      if (m.kind === 'user') {
        turnIndex++;
        inTurn = true;
        continue;
      }

      if (m.kind === 'result') {
        inTurn = false;
        continue;
      }

      if (inTurn && m.kind === 'tool_call' && !m.isError) {
        // Edits Grove can show as a diff: replacements or a whole-file write.
        const view = toolViewOf(m);
        if (view.kind !== 'edit' || (!view.edits?.length && view.write === undefined)) continue;
        const fp = view.path ?? '';
        if (!fp) continue;

        const existing = byFile.get(fp);
        if (existing && existing.turnIndex === turnIndex) {
          // Same turn — accumulate edits
          existing.edits.push(m);
        } else {
          // New turn for this file — replace previous edits
          byFile.set(fp, { edits: [m], turnIndex });
        }
      }
    }

    const fromMessages = [...byFile.entries()].map(([filePath, { edits }]) => ({
      filePath,
      toolName: edits[edits.length - 1].toolName,
      toolInput: edits[edits.length - 1].toolInput,
      edits,
    }));

    // Merge in preserved edit history from conversation-only rewinds
    const preserved = this.preservedEditHistory[sessionId];
    if (!preserved || preserved.length === 0) return fromMessages;

    // Current message-derived changes take precedence over preserved ones
    const seenPaths = new Set(fromMessages.map(fc => fc.filePath));
    const merged = [...fromMessages];
    for (const p of preserved) {
      if (!seenPaths.has(p.filePath)) {
        merged.push(p);
      }
    }
    return merged;
  }

  async setMode(sessionId: string, mode: PermissionMode) {
    const previousMode = this.modeBySession[sessionId] ?? 'default';
    const model = this.modelBySession[sessionId] ?? '';
    this.modeBySession[sessionId] = mode;
    // Mark as user-explicit so stale SDK mode_sync events don't overwrite it
    this.userExplicitMode[sessionId] = true;
    try {
      await window.groveBench.setMode(sessionId, mode);
      this.refusedModes[sessionId]?.modes.delete(mode);
    } catch (e) {
      // Roll back to previous mode if the IPC failed
      console.warn('[setMode] IPC failed, rolling back:', e);
      this.refusedModes[sessionId] = { model, modes: new Set([...this.refusedOn(sessionId, model), mode]) };
      // Unless another was picked meanwhile.
      if (this.modeBySession[sessionId] !== mode) return;
      this.modeBySession[sessionId] = previousMode;
      delete this.userExplicitMode[sessionId];
      this.pushMessage(sessionId, { kind: 'system', id: nextId(), level: 'warning', text: "Couldn't switch the mode. The thread is still in the one it was in." });
    }
  }

  private refusedOn(sessionId: string, model: string): ReadonlySet<PermissionMode> {
    const refused = this.refusedModes[sessionId];
    return refused?.model === model ? refused.modes : new Set();
  }

  cycleMode(sessionId: string) {
    const current = this.getMode(sessionId);
    // Cycle through the modes the adapter declared for this session. Before
    // they arrive, only the modes every agent offers: Plan and Auto are
    // Claude Code's, and an ACP agent would take them as Ask.
    const declared = this.getControlDescriptors(sessionId)
      .find((d) => d.id === CONTROL_IDS.permissionMode)
      ?.options.map((o) => o.value as PermissionMode);
    const offered: readonly PermissionMode[] = declared && declared.length > 0
      ? declared
      : ['default', 'acceptEdits', 'readSafe'];
    // One just refused would be again, and stop the cycle there. Picking it
    // from the list still tries.
    const refused = this.refusedOn(sessionId, this.modelBySession[sessionId] ?? '');
    const modes = offered.filter((m) => m === current || !refused.has(m));
    const idx = modes.indexOf(current);
    const next = modes[(idx + 1) % modes.length];
    if (next && next !== current) void this.setMode(sessionId, next);
  }

  /** Note that the event being ingested made this message, so search hits
   *  map to it. */
  private stampSource(sessionId: string, messageId: string) {
    if (this._currentEventIndex == null) return;
    let idx = this.sourceIndexBySession.get(sessionId);
    if (!idx) { idx = new Map(); this.sourceIndexBySession.set(sessionId, idx); }
    if (!idx.has(messageId)) idx.set(messageId, this._currentEventIndex);
  }

  /** `ofEvent`: whether the event being ingested made it. */
  private pushMessage(sessionId: string, msg: ChatMessage, ofEvent = true) {
    if (ofEvent) this.stampSource(sessionId, msg.id);
    // During batch replay, append to the buffer without triggering reactivity
    if (this._replayBuffer && this._replaySessionId === sessionId) {
      this._replayBuffer.push(msg);
      return;
    }
    const current = this.messagesBySession[sessionId] ?? [];
    this.messagesBySession[sessionId] = [...current, msg];
  }

  /** Find the message a search hit's event index maps to: the message with the
   *  largest stamped source index ≤ eventIndex (handles events that update an
   *  existing message rather than creating one, e.g. tool_result → tool_call).
   *  Only the conversation's own: a subagent's are not in its thread. */
  findMessageIdForEventIndex(sessionId: string, eventIndex: number): string | null {
    const idx = this.sourceIndexBySession.get(sessionId);
    if (!idx) return null;
    const msgs = this.messagesBySession[sessionId] ?? [];
    let bestId: string | null = null;
    let bestIdx = -1;
    for (const m of msgs) {
      if (subagentOf(m)) continue;
      const ei = idx.get(m.id);
      if (ei != null && ei <= eventIndex && ei > bestIdx) {
        bestIdx = ei;
        bestId = m.id;
      }
    }
    return bestId;
  }

  /**
   * The message a search hit, bookmark or task points at, or null when the
   * thread has none for it. Most events made a message, which carries their
   * index. For one that didn't (a tool's result, say) the event is read and
   * matched by its tool use id or uuid (see rowOfCall). A subagent's leads to
   * the call that started it. One with neither is where the message before
   * it is. Throws when the history can't be read.
   */
  async findMessageForEvent(sessionId: string, eventIndex: number): Promise<string | null> {
    const idx = this.sourceIndexBySession.get(sessionId);
    const made = this.getMessages(sessionId).find((m) => !subagentOf(m) && idx?.get(m.id) === eventIndex);
    if (made) return this.drawnFor(sessionId, made);
    const page = await window.groveBench.getEventHistoryPage(sessionId, 1, eventIndex + 1);
    const event = page.startIndex === eventIndex ? page.events[0] : undefined;
    if (!event) return null;
    const call = subagentParent(event) ?? ('toolUseId' in event ? event.toolUseId : undefined);
    if (call) return this.rowOfCall(sessionId, call, eventIndex);
    const uuid = 'uuid' in event ? event.uuid : undefined;
    if (!uuid) return this.findMessageIdForEventIndex(sessionId, eventIndex);
    return this.getMessages(sessionId).findLast((m) => 'uuid' in m && m.uuid === uuid && !subagentOf(m))?.id ?? null;
  }

  /**
   * The row that shows a call made before the event at `before`, paging back
   * to one in an older page. Not a later call: an agent that restarts can use
   * an id again. A subagent's calls aren't in the thread, so for one of those
   * it is the row of the call that started the subagent.
   */
  private async rowOfCall(sessionId: string, toolUseId: string, before: number): Promise<string | null> {
    const madeAt = (m: ChatMessage) => this.sourceIndexBySession.get(sessionId)?.get(m.id) ?? Infinity;
    // Newest first.
    const rows = () => this.getMessages(sessionId)
      .filter((m) => 'toolUseId' in m && m.toolUseId === toolUseId && madeAt(m) < before)
      .reverse();
    while (rows().length === 0 && this.hasOlderEvents(sessionId)) {
      const unloaded = this.olderEventCount(sessionId);
      await this.loadOlderEvents(sessionId);
      if (this.olderEventCount(sessionId) >= unloaded) break; // no progress: stop
    }
    const found = rows();
    const own = found.filter((m) => !subagentOf(m));
    const row = own.find((m) => m.kind === 'question')
      ?? own.find((m) => m.kind === 'tool_call')
      ?? own[0];
    if (row) return this.drawnFor(sessionId, row);
    const parent = found[0] && subagentOf(found[0]);
    return parent ? this.rowOfCall(sessionId, parent, madeAt(found[0])) : null;
  }

  /** The message drawn for `m`: a call waiting for you isn't (see
   *  isMessageVisible), its question or permission prompt is. */
  private drawnFor(sessionId: string, m: ChatMessage): string {
    if (m.kind !== 'tool_call' || !m.awaitingPermission) return m.id;
    const asks = this.getMessages(sessionId).findLast((a) => (a.kind === 'question' || a.kind === 'permission') && a.toolUseId === m.toolUseId);
    return asks?.id ?? m.id;
  }

  /** Inverse of findMessageIdForEventIndex: the stable source event index a
   *  message was stamped with, or null for one no event made yet (a prompt
   *  main hasn't logged). Lets bookmark capture anchor a selection to
   *  a durable eventIndex. */
  getEventIndexForMessageId(sessionId: string, messageId: string): number | null {
    const idx = this.sourceIndexBySession.get(sessionId);
    const ei = idx?.get(messageId);
    return ei ?? null;
  }

  /** Cross-session bookmark jump requests, consumed by the active OutputPanel's
   *  $effect. Keyed by sessionId; the panel resolves the anchor (cached
   *  eventIndex → uuid re-resolution → text fallback) and then clears the entry. */
  pendingJumpBySession = $state<Record<string, JumpRequest>>({});

  requestJump(sessionId: string, req: JumpRequest) {
    this.pendingJumpBySession = { ...this.pendingJumpBySession, [sessionId]: req };
  }

  clearJump(sessionId: string) {
    if (!(sessionId in this.pendingJumpBySession)) return;
    const next = { ...this.pendingJumpBySession };
    delete next[sessionId];
    this.pendingJumpBySession = next;
  }

  /** One-shot "insert this text into the prompt" requests (e.g. the activity
   *  thread's "copy selection to prompt" action). The mounted PromptEditor
   *  appends `text` to its input whenever `nonce` increments, or puts it in
   *  place of the input when `replace` is set. `attachments` join the
   *  editor's own. */
  promptInsertBySession = $state<Record<string, PromptInsert>>({});

  requestPromptInsert(sessionId: string, text: string, opts: Omit<PromptInsert, 'text' | 'nonce'> = {}) {
    const prev = this.promptInsertBySession[sessionId]?.nonce ?? 0;
    this.promptInsertBySession = {
      ...this.promptInsertBySession,
      [sessionId]: { text, nonce: prev + 1, ...opts },
    };
  }

  /** Append `text` to the session's prompt whether or not a PromptEditor is
   *  mounted right now (it is not on the Terminal / Checkpoints tabs). The
   *  draft is updated for an editor that mounts later, and an insert request
   *  is raised for one that is already showing; the mounted editor's own
   *  draft sync then writes the same combined text back, so the two paths
   *  never double up. */
  appendToPrompt(sessionId: string, text: string, attachments?: AttachedFile[]) {
    // The box holds a queued message being edited: this is for the draft
    // put aside meanwhile, which comes back when the edit ends.
    const edit = this.queuedEditBySession[sessionId];
    if (edit) {
      const stashed = edit.stash.text;
      this.queuedEditBySession = { ...this.queuedEditBySession, [sessionId]: { ...edit, stash: {
        text: stashed && text ? `${stashed}\n${text}` : stashed || text,
        attachments: [...edit.stash.attachments, ...(attachments ?? [])],
      } } };
      this.saveUnsent(sessionId);
      return;
    }
    const draft = this.getDraft(sessionId);
    // No text (a queued image-only prompt) adds no new line.
    this.setDraft(sessionId, draft && text ? `${draft}\n${text}` : draft || text);
    // A mounted editor has its own list of attachments, and writes it here.
    if (attachments?.length) this.setAttachments(sessionId, [...this.getAttachments(sessionId), ...attachments]);
    this.requestPromptInsert(sessionId, text, attachments?.length ? { attachments } : {});
  }

  /** Like appendToPrompt, but `text` and `attachments` take the place of
   *  what the prompt holds. That is put aside, as Alt+S does: the user hasn't
   *  sent it. */
  replacePrompt(sessionId: string, text: string, attachments: AttachedFile[] = [], planAside?: Saved) {
    // As appendToPrompt: during an edit, it replaces the draft put aside.
    const edit = this.queuedEditBySession[sessionId];
    const held = edit?.stash ?? { text: this.getDraft(sessionId), attachments: this.getAttachments(sessionId) };
    const putAside = held.text.trim() || held.attachments.length > 0
      ? promptStash.add(sessionId, held.text, $state.snapshot<AttachedFile[]>(held.attachments))
      : planAside;
    const aside = putAside ? { putAside, ...(planAside ? { planAside: true as const } : {}) } : {};
    for (const read of this.reattaching[sessionId] ?? []) read.replaced = true;
    if (edit) {
      this.queuedEditBySession = { ...this.queuedEditBySession, [sessionId]: { ...edit, stash: { text, attachments } } };
      this.saveUnsent(sessionId);
      if (putAside) this.requestPromptInsert(sessionId, '', aside);
      return;
    }
    this.putInPrompt(sessionId, text, attachments, aside);
  }

  private flushStreamingText(sessionId: string) {
    const text = this.streamingText[sessionId];
    if (text) {
      const id = nextId();
      this.pushMessage(sessionId, {
        kind: 'text',
        id,
        text,
        uuid: '',
      }, false);
      this.streamingText[sessionId] = '';
      const shown = this.shownReply[sessionId];
      this.shownReply[sessionId] = shown && shown.index === undefined
        ? { ids: [...shown.ids, id], text: shown.text + text }
        : { ids: [id], text };
    }
  }

  /** Add a text the main agent sent. When part of it shows already, that
   *  message becomes it and keeps its id, so scroll, bookmarks and comments
   *  stay with it. It goes where the thread has it when opened again: last, or
   *  where main kept the unfinished one. */
  private showReply(sessionId: string, event: Extract<AgentEvent, { type: 'assistant_text' }>) {
    const shown = this.shownReply[sessionId];
    const index = this._currentEventIndex;
    const kept = shown?.index !== undefined;
    // Only its end shows when the window loaded part way through it.
    const continues = !!shown && (kept ? shown.index === index
      : finishesReply(event.text, shown.text) || event.text.trimEnd().endsWith(shown.text.trim()));
    // One main kept, or that ends such a one, is of a turn that is over.
    if (!event.unfinished && !(kept && continues)) this.setIsRunning(sessionId, true);
    this.streamingText[sessionId] = '';
    const msgs = continues ? this.getMessagesForMutation(sessionId) : [];
    const at = continues ? msgs.findIndex((m) => m.id === shown.ids[0]) : -1;
    const msg: ChatTextMessage = { kind: 'text', id: at >= 0 ? msgs[at].id : nextId(), text: event.text, uuid: event.uuid };
    if (at < 0) {
      this.pushMessage(sessionId, msg);
    } else {
      this.stampSource(sessionId, msg.id);
      const rest = msgs.filter((m) => !shown.ids.includes(m.id));
      let to = kept ? at : rest.length;
      // Main has yet to get these, so they come after it.
      while (!kept && to > 0 && isUnsentPrompt(rest[to - 1])) to--;
      this.setMessagesForMutation(sessionId, rest.toSpliced(to, 0, msg));
    }
    if (event.unfinished && index !== null) this.shownReply[sessionId] = { ids: [msg.id], text: event.text, index };
    else delete this.shownReply[sessionId];
  }

  /**
   * Return the current messages for a session, including the replay buffer
   * if a batch replay is active.  During replay the reactive store hasn't
   * been flushed yet, so callers inside ingestEvent need to see both.
   */
  private getMessagesForMutation(sessionId: string): ChatMessage[] {
    if (this._replayBuffer && this._replaySessionId === sessionId) {
      return this._replayBuffer;
    }
    return this.messagesBySession[sessionId] ?? [];
  }

  /**
   * Replace the full message array for a session.  During replay this
   * replaces the buffer; outside replay it triggers reactivity.
   */
  private setMessagesForMutation(sessionId: string, msgs: ChatMessage[]) {
    if (this._replayBuffer && this._replaySessionId === sessionId) {
      this._replayBuffer = msgs;
      return;
    }
    this.messagesBySession[sessionId] = msgs;
  }

  /**
   * Batch-ingest a list of events without triggering per-event reactive
   * updates.  All messages are accumulated in a plain array and flushed to
   * the reactive store in a single assignment at the end.
   *
   * This turns the O(n²) replay (pushMessage spreads on every event) into
   * O(n) and avoids hundreds of intermediate Svelte re-renders.
   */
  replayEvents(sessionId: string, events: AgentEvent[], skipSet?: Set<string>, baseIndex = 0) {
    // Start batch mode
    this._replayBuffer = [];
    this._replaySessionId = sessionId;

    try {
      for (let i = 0; i < events.length; i++) {
        const event = events[i];
        if (skipSet && skipSet.has(event.type)) continue;
        // Absolute event index = page base + position (every event counts,
        // including skipped ones, so indices stay aligned with the backend).
        this._currentEventIndex = baseIndex + i;
        this.ingestEvent(sessionId, event);
      }
    } finally {
      this._currentEventIndex = null;
      // Flush the accumulated messages in one reactive assignment
      const buffer = this._replayBuffer;
      this._replayBuffer = null;
      this._replaySessionId = null;
      if (buffer && buffer.length > 0) {
        const existing = this.messagesBySession[sessionId] ?? [];
        this.messagesBySession[sessionId] = existing.length > 0
          ? [...existing, ...buffer]
          : buffer;
      }
      const at = this.activityBySession[sessionId]?.toolUseId;
      if (at && this.findToolCall(sessionId, at)?.pending === false) this.leaveCall(sessionId, at);
    }
  }

  /** Reset running state for a session (e.g. after stop is clicked). byUser:
   *  the user stopped it (Stop, or stopping at a limit), not its process
   *  ending. keepBackground: only the turn stopped and the agent is still up
   *  (an interrupt), so background subagents work on, and the calls they are
   *  running stay running, as settleReplayedToolCalls leaves them. agentGone:
   *  its agent has ended, so nothing late comes from it, and what asks next
   *  is the one that starts in its place. */
  markSessionStopped(sessionId: string, opts?: { byUser?: boolean; keepBackground?: boolean; agentGone?: boolean }) {
    if (opts?.byUser) {
      if (this.getIsRunning(sessionId)) this.stoppedTurns[sessionId] = true;
      this.userStops.set(sessionId, this.userStopCount(sessionId) + 1);
      this.keepQueuePaused(sessionId);
    }
    // Apply deltas still waiting on the stream timer first, or they would
    // show up after the stop as a new fragment of the stopped reply.
    this.settleStreamBuffer(sessionId, 'process_exit');
    this.flushStreamingText(sessionId);
    this.streamingThinking[sessionId] = '';
    this.setIsRunning(sessionId, false);
    delete this.finishedTurns[sessionId];
    this.expectNoMore(sessionId);
    delete this.workingOnBySession[sessionId];
    delete this.awaitingResponse[sessionId];
    delete this.unanswered[sessionId];
    this.activityBySession[sessionId] = { activity: 'idle' };

    // Stop is an intervention: hold queued follow-ups until the user resumes,
    // rather than firing the next one into the restarted query.
    this.pauseQueue(sessionId);
    // A steer still in its hold never went: it waits in the queue too. Sent
    // ones come back from main (steer_returned), which a closed thread no
    // longer hears: once its agent has gone, they aren't waited for.
    this.queueHeldSteers(sessionId, { pause: true });
    if (opts?.agentGone) this.steersToQueue(sessionId, this.getSteers(sessionId), { notRead: true, pause: true });
    this.returnMessageAfterClear(sessionId);
    if (opts?.agentGone) this.queueNotLogged(sessionId);

    // Resolve any pending tool calls and prompts so spinners/buttons don't linger
    const msgs = this.messagesBySession[sessionId] ?? [];

    // The subagents that work on, by their Agent calls. None when the agent
    // itself goes.
    const agents = opts?.keepBackground ? this.backgroundCalls(sessionId, msgs) : new Set<string>();
    // Whether any does: the start of one, and so its call, may not be loaded.
    const agentsWorkOn = agents.size > 0 || (!!opts?.keepBackground && backgroundTaskStore.hasRunningAgent(sessionId));

    // Suppress late permission_request events from the dying query.
    // Cleared on the next system_init when the new query connects.
    if (opts?.agentGone) delete this.stoppingSession[sessionId];
    else this.stoppingSession[sessionId] = { agents, agentsWorkOn };

    // What one of them asked stays open. So does what may be theirs, until
    // main says it went with the turn: MCP and limit questions don't say who
    // asks, and a workflow's calls aren't shown.
    const open = new Set(msgs.flatMap((m) => {
      if (!agentsWorkOn || !('requestId' in m)) return [];
      const turns = (m.kind === 'permission' || m.kind === 'question') && !this.isCallUnder(sessionId, m.toolUseId, agents, { orUnknown: true });
      return turns ? [] : [m.requestId];
    }));
    const updated = settlePrompts(msgs, (id) => open.has(id), { toolCalls: true, spare: (call) => this.isCallUnder(sessionId, call.toolUseId, agents) });
    if (updated !== msgs) {
      this.messagesBySession[sessionId] = updated;
    }
    this.endTurnWork(sessionId, agents);
  }

  /** The turn ended, and the subagents and commands it waited on with it.
   *  Background subagents work on, with what they wait for (`agents`: their
   *  Agent calls). */
  private endTurnWork(sessionId: string, agents?: ReadonlySet<string>) {
    // Looked up only when needed: this runs for every turn replayed.
    const goesOn = (toolUseId: string) => {
      agents ??= this.backgroundCalls(sessionId, this.getMessagesForMutation(sessionId));
      return this.isCallUnder(sessionId, toolUseId, agents);
    };
    this.toolProgressBySession[sessionId] = Object.fromEntries(Object.entries(this.toolProgressBySession[sessionId] ?? {}).filter(([id]) => goesOn(id)));
    if (!this.sideEffects) return;
    // Replayed, one with no start in the page may be in the background: the
    // agent's list says once the page is in (applyTurnState).
    backgroundTaskStore.endForeground(sessionId, (t) =>
      (this._replayBuffer !== null && !t.description) || (!!t.toolUseId && goesOn(t.toolUseId)));
  }

  /** Whether main's saying the agent has gone ('stopped') cut work off: a
   *  turn, or a background agent. Asked once for each end. */
  takeEndedAtWork(sessionId: string): boolean {
    const cut = this.endedAtWork[sessionId] ?? false;
    delete this.endedAtWork[sessionId];
    return cut;
  }

  /** The Agent calls in `msgs` whose subagents work in the background: the
   *  call has returned (or isn't loaded) and its task still runs. One the turn
   *  waits on stops with the turn. */
  private backgroundCalls(sessionId: string, msgs: readonly ChatMessage[]): Set<string> {
    const calls = msgs.filter((m) => m.kind === 'tool_call');
    const pending = new Set(calls.flatMap((c) => (c.pending ? [c.toolUseId] : [])));
    const ids = new Set(calls.flatMap((c) => (c.parentToolUseId ? [c.toolUseId, c.parentToolUseId] : [c.toolUseId])));
    // One the turn waits on can have a call that isn't loaded. Replayed, which
    // those are is only known once the page is in (applyTurnState).
    const turns = new Set(this._replayBuffer ? [] : backgroundTaskStore.get(sessionId).flatMap((t) => (t.foreground ? [t.toolUseId] : [])));
    return new Set([...ids].filter((id) => !pending.has(id) && !turns.has(id) && backgroundTaskStore.isRunningFor(sessionId, id)));
  }

  /** Whether a call belongs to one of these subagents (their Agent calls),
   *  or to one they started. `orUnknown`: or may do, as it or a call it is
   *  under isn't loaded. */
  private isCallUnder(sessionId: string, toolUseId: string, agents: ReadonlySet<string>, { orUnknown = false } = {}): boolean {
    let id: string | undefined = toolUseId;
    for (const seen = new Set<string>(); id && !seen.has(id);) {
      seen.add(id);
      const call = this.findToolCall(sessionId, id);
      if (!call) return orUnknown;
      const parent: string | undefined = call.parentToolUseId;
      if (parent && agents.has(parent)) return true;
      id = parent;
    }
    return false;
  }

  /** Whether to leave out a question that came during a stop and doesn't say
   *  who asks: the stopped turn's goes, and one that may be a background
   *  subagent's waits for the stop's end. Main says of each one that went
   *  with the turn (dropHeldQuestion). */
  private holdWhileStopping(sessionId: string, event: AgentEvent): boolean {
    const stopping = this.stoppingSession[sessionId];
    if (!stopping) return false;
    if (stopping.agentsWorkOn) (this.askedWhileStopping[sessionId] ??= []).push({ event, index: this._currentEventIndex });
    return true;
  }

  /** A question held during a stop was settled before the stop's end. */
  private dropHeldQuestion(sessionId: string, requestId: string) {
    const held = this.askedWhileStopping[sessionId];
    if (held) this.askedWhileStopping[sessionId] = held.filter(({ event: e }) => !('requestId' in e) || e.requestId !== requestId);
  }

  /** Add a prompt to the display as it goes to main, with its images and
   *  other files. */
  addSentMessage(sessionId: string, msg: Omit<QueuedMessage, 'id'>) {
    this.unanswered[sessionId] = { sent: msg, steers: [] };
    delete this.steersGoBehind[sessionId];
    this.addUserMessage(
      sessionId,
      msg.outgoing,
      msg.images?.map((img) => ({ name: img.name, dataUrl: `data:${img.mediaType};base64,${img.data}` })),
      // Shown by name until main has saved them.
      msg.files?.map((f) => ({ name: f.name, mediaType: f.mediaType, size: base64Size(f.data) })),
      ...(msg.continued ? [{ continued: true }] : []),
    );
  }

  /** The thread was closed before its first message went to main: it waits in
   *  the paused queue, ahead of anything else there. */
  queueFirstMessage(sessionId: string, msg: Omit<QueuedMessage, 'id' | 'first'>) {
    this.markSessionStopped(sessionId, { agentGone: true });
    this.messagesBySession[sessionId] = this.getMessages(sessionId).filter((m) => m.kind !== 'user');
    this.setQueue(sessionId, [{ ...msg, id: `first-${sessionId}`, first: true }, ...this.getQueue(sessionId)]);
    // The queue's copy is the one now.
    forgetFirstMessage(sessionId);
    this.pauseQueue(sessionId);
  }

  /** A new thread is made, and its first message goes to main: it is kept with
   *  what main hasn't logged from here on, no longer apart, so that closing
   *  the thread puts it in the queue as it does any other. */
  keepFirstUntilLogged(sessionId: string, msg: Omit<QueuedMessage, 'id' | 'first'>) {
    // First, so there is room for the other copy.
    forgetFirstMessage(sessionId);
    this.keepUntilLogged(sessionId, { ...msg, first: true });
  }

  /** The threads whose first message waits in the queue. */
  threadsWithFirstMessage(): string[] {
    return Object.keys(this.queuedBySession).filter((id) => this.getQueue(id).some((m) => m.first));
  }

  /** Take a thread's first message out of its queue. */
  takeFirstMessage(sessionId: string): QueuedMessage | undefined {
    const queue = this.getQueue(sessionId);
    const first = queue.find((m) => m.first);
    if (first) this.setQueue(sessionId, queue.filter((m) => m !== first));
    return first && $state.snapshot<QueuedMessage>(first);
  }

  /** Add a user message to the display. `sent` is the text as sent to the
   *  agent: attached files' content blocks come off it and show as chips. */
  addUserMessage(sessionId: string, sent: string, images?: ThreadImage[], attachments?: ThreadFile[], flags?: { continued?: boolean }) {
    this.pushMessage(sessionId, { ...userMessage(sent, images, attachments, Date.now()), ...(flags?.continued ? { continued: true } : {}) }, false);
    this.setIsRunning(sessionId, true);
    this.awaitingResponse[sessionId] = true;
    this.activityBySession[sessionId] = { activity: 'generating' };
    // The suggestion was for the turn before this one.
    this.clearPromptSuggestion(sessionId);
  }

  /** Ingest an event as it arrives, with its place in the history. */
  private ingestLive(sessionId: string, { event, index }: LiveEvent) {
    const outer = this._currentEventIndex;
    this._currentEventIndex = index;
    try {
      this.ingestEvent(sessionId, event);
    } finally {
      this._currentEventIndex = outer;
    }
  }

  /** Ingest a raw AgentEvent from the main process */
  ingestEvent(sessionId: string, event: AgentEvent) {
    // Main holds the whole history the tasks and files are built
    // from: a live event may change them; a replayed one is already in.
    if (this.sideEffects && this._replayBuffer === null) threadItemsStore.noteEvent(sessionId, event);
    const parentToolUseId = subagentParent(event);
    if (event.type !== 'partial_text' && event.type !== 'partial_thinking') {
      this.settleStreamBuffer(sessionId, parentToolUseId ? null : event.type);
    }
    // A subagent's result settles its call like any other (onToolResult).
    if (parentToolUseId && event.type !== 'tool_result') {
      this.onSubagentEvent(sessionId, parentToolUseId, event);
      return;
    }
    if (this._replayBuffer === null && ANSWERED.has(event.type) && !(event.type === 'assistant_text' && event.limitNotice)) delete this.unanswered[sessionId];
    switch (event.type) {
      case 'system_init':
        this.onSystemInit(sessionId, event);
        break;

      case 'conversation_cleared':
        this.onConversationCleared(sessionId);
        break;

      case 'assistant_text':
        // assistant_text is the finalized version of what partial_text was streaming.
        // Clear streaming text (it was a preview) and show the finalized message.
        this.showReply(sessionId, event);
        // The agent often says where the server it started is.
        if (this.sideEffects) previewStore.noteText(sessionId, event.text);
        break;

      case 'partial_text':
        this.setIsRunning(sessionId, true);
        if (this.streamingThinking[sessionId]) this.streamingThinking[sessionId] = '';
        this.bufferStreamDelta(sessionId, 'text', event.text);
        break;

      case 'partial_thinking':
        this.setIsRunning(sessionId, true);
        if (this.activityBySession[sessionId]?.activity !== 'thinking') {
          this.activityBySession[sessionId] = { activity: 'thinking' };
        }
        this.bufferStreamDelta(sessionId, 'thinking', event.text);
        break;

      case 'assistant_tool_use':
        this.setIsRunning(sessionId, true);
        this.streamingThinking[sessionId] = '';
        // If partial text was streaming but no assistant_text arrived to finalize it
        // (e.g., the assistant switched from text to tool_use mid-message), flush it.
        // Guard: only flush if there IS accumulated streaming text.
        if (this.streamingText[sessionId]) {
          this.flushStreamingText(sessionId);
        }
        // Mode syncing is handled by mode_sync events from the adapter,
        // not by detecting specific tool names (which would be adapter-specific).
        this.activityBySession[sessionId] = {
          activity: 'tool_starting',
          toolName: event.toolName,
          toolSummary: toolCallSummary(event),
          toolUseId: event.toolUseId,
        };
        this.countNewCall(sessionId, event.toolUseId);
        this.pushMessage(sessionId, {
          kind: 'tool_call',
          id: nextId(),
          toolName: event.toolName,
          toolInput: event.toolInput,
          toolUseId: event.toolUseId,
          uuid: event.uuid,
          pending: true,
          toolCategory: event.toolCategory,
          ...(event.toolView ? { toolView: event.toolView } : {}),
        });
        break;

      case 'tool_update':
        this.onToolUpdate(sessionId, event);
        break;

      case 'tool_result':
        this.onToolResult(sessionId, event);
        // Dev servers print their URL; offer it in the Preview tab.
        if (this.sideEffects) previewStore.noteText(sessionId, event.content);
        break;

      case 'permission_request':
        this.onPermissionRequest(sessionId, event);
        break;

      case 'permission_resolved':
        this.onPermissionResolved(sessionId, event);
        break;

      case 'thinking':
        this.setIsRunning(sessionId, true);
        this.streamingThinking[sessionId] = '';
        // Thinking the API returned without text (display 'omitted', e.g.
        // conversations recorded before we asked for summaries) has nothing
        // to show.
        if (!event.thinking.trim()) break;
        this.pushMessage(sessionId, {
          kind: 'thinking',
          id: nextId(),
          thinking: event.thinking,
          ...(event.uuid ? { uuid: event.uuid } : {}),
        });
        break;

      case 'turn_cut_off':
        // Its process_exit follows, and ends the turn.
        this.flushStreamingText(sessionId);
        this.pushMessage(sessionId, { kind: 'cut_off', id: nextId(), reason: event.reason, ...(event.at !== undefined ? { at: event.at } : {}) });
        break;

      case 'turn_cut_off_dismissed':
        // Neither one nor a prompt after it loaded: it is in an older page.
        if (this.getMessagesForMutation(sessionId).some((m) => m.kind === 'cut_off' || (m.kind === 'user' && !m.steer))) this.markCutOffDismissed(sessionId);
        else this.noteOrphan(sessionId, event);
        break;

      case 'files_kept':
        this.flushStreamingText(sessionId);
        this.pushMessage(sessionId, { kind: 'files_kept', id: nextId(), reason: event.reason, copy: event.copy, ...(event.at !== undefined ? { at: event.at } : {}) });
        // A rewind's own event refreshes these; bringing files back (or a
        // restore that failed partway) changed them too.
        if (event.reason !== 'rewind' && this._replayBuffer === null && this.sideEffects) {
          void gitStatusStore.refresh(sessionId);
          checkpointStore.scheduleRefresh(sessionId);
        }
        break;

      case 'files_made':
        this.flushStreamingText(sessionId);
        this.pushMessage(sessionId, {
          kind: 'files_made',
          id: nextId(),
          files: event.files,
          ...(event.more ? { more: event.more } : {}),
          ...(event.incomplete ? { incomplete: true } : {}),
        });
        break;

      case 'result':
        if (this._replayBuffer === null) this.noteContextChange(sessionId);
        this.settleReplayedToolCalls(sessionId, false);
        this.onResult(sessionId, event);
        // A finished turn is the cheapest moment to learn what it cost the
        // plan; the store throttles so back-to-back turns don't spam the SDK.
        if (this.sideEffects && this._replayBuffer === null) usageStore.refresh(sessionId).catch(() => {});
        break;

      case 'error':
        this.flushStreamingText(sessionId);
        this.pushMessage(sessionId, {
          kind: 'error',
          id: nextId(),
          text: event.message,
          ...(event.auth ? { auth: true } : {}),
        });
        if (event.undelivered && this._replayBuffer === null) {
          // The thread may never have been set up: its first message is then
          // what a restart brings back (draftStore.recoverUnstarted).
          const first = this.notLogged[sessionId]?.find((m) => m.first && m.sentAs === event.uuid);
          if (event.uuid) this.forgetNotLogged(sessionId, event.uuid);
          if (first) saveFirstMessage(sessionId, first);
          const about = this.workingOnBySession[sessionId] ?? [];
          delete this.workingOnBySession[sessionId];
          if (about.length > 0) this.onAbout?.(about, 'undelivered');
        }
        // Main has flagged a refused key, or the agent turned the sign-in
        // down: re-check so a new conversation asks for credentials instead
        // of failing the same way. Live only, not when an old failure is
        // replayed.
        if ((event.keyRejected || event.auth) && this.sideEffects && this._replayBuffer === null) void prerequisitesStore.refresh();
        // If the session never initialized (system_init never arrived),
        // unlock the input so the user can see the error and retry.
        if (!this.getIsReady(sessionId)) {
          // Before it says the turn is over: the agent may be about to go.
          if (this._replayBuffer === null && this.getIsRunning(sessionId)) this.endedAtWork[sessionId] = true;
          this.setIsReady(sessionId, true);
          this.setIsRunning(sessionId, false);
          delete this.awaitingResponse[sessionId];
        }
        break;

      case 'status':
        this.pushMessage(sessionId, {
          kind: 'system',
          id: nextId(),
          text: event.message,
          ...(event.level ? { level: event.level } : {}),
        });
        // The agent starts a new conversation, with an empty context: the
        // meter waits for its first reply. Live only: a replayed one is old,
        // and the figures loaded from main are newer than it.
        if (event.newConversation && this._replayBuffer === null) {
          this.noteContextChange(sessionId);
          delete this.usageBySession[sessionId];
          delete this.contextWindowBySession[sessionId];
        }
        break;

      case 'memory_autosave':
        // Only what was written: a save that starts or finds nothing says nothing.
        if (event.status === 'completed' && event.filesWritten?.length) {
          this.pushMessage(sessionId, {
            kind: 'system',
            id: nextId(),
            text: `Saved to memory: ${event.filesWritten.join(', ')}`,
            memorySaved: true,
          });
        }
        break;

      case 'git_identity_missing':
        this.pushMessage(sessionId, { kind: 'git_identity_missing', id: nextId() });
        break;

      case 'usage': {
        if (this._replayBuffer === null) this.noteContextChange(sessionId);
        this.usageBySession[sessionId] = {
          // input_tokens = current context window usage (latest value, not cumulative)
          inputTokens: event.inputTokens,
          cacheReadTokens: event.cacheReadTokens ?? 0,
          cacheCreationTokens: event.cacheCreationTokens ?? 0,
          ...(event.noCacheSplit ? { noCacheSplit: true } : {}),
        };
        break;
      }

      case 'compact_boundary':
        this.pushMessage(sessionId, {
          kind: 'system',
          id: nextId(),
          text: `Context compacted (${event.trigger}) — was ${Math.round(event.preTokens / 1000)}k tokens`,
        });
        break;

      case 'tool_progress': {
        // The summary of the call this progress is for: the one the activity
        // already shows, or another still running (parallel calls).
        const prev = this.activityBySession[sessionId];
        const call = prev?.toolUseId === event.toolUseId ? undefined : this.findToolCall(sessionId, event.toolUseId);
        this.countToolFrom(sessionId, event.toolUseId, Date.now() - event.elapsedSeconds * 1000);
        // What the thread itself is at stays: a subagent runs this one.
        if (call?.parentToolUseId) break;
        this.activityBySession[sessionId] = {
          activity: 'tool_starting',
          toolName: event.toolName,
          toolSummary: call ? toolCallSummary(call) : prev?.toolUseId === event.toolUseId ? prev.toolSummary : undefined,
          toolUseId: event.toolUseId,
        };
        break;
      }

      case 'activity':
        if (event.activity !== 'idle') {
          this.setIsRunning(sessionId, true);
        }
        this.activityBySession[sessionId] = {
          activity: event.activity,
          toolName: event.toolName,
        };
        break;

      case 'user_message':
        this.onUserMessage(sessionId, event);
        break;

      case 'steer_returned':
        this.onSteersReturned(sessionId, event);
        break;

      case 'process_exit':
        if (this._replayBuffer === null) {
          if (this.getIsRunning(sessionId) || backgroundTaskStore.hasRunningAgent(sessionId)) this.endedAtWork[sessionId] = true;
          // Nothing sends the queue now, and a new message goes ahead of it:
          // it starts the agent again.
          this.pauseQueue(sessionId);
        }
        if (this._replayBuffer === null) delete this.stoppedTurns[sessionId];
        this.settleReplayedToolCalls(sessionId, true);
        this.flushStreamingText(sessionId);
        this.streamingThinking[sessionId] = '';
        // A rewind or a switch does that itself (release).
        if (!this.rewinding.has(sessionId)) this.returnMessageAfterClear(sessionId);
        this.setIsRunning(sessionId, false);
        delete this.awaitingResponse[sessionId];
        // If the agent exited before system_init, unlock the input
        if (!this.getIsReady(sessionId)) {
          this.setIsReady(sessionId, true);
        }
        this.activityBySession[sessionId] = { activity: 'idle' };
        if (this.sideEffects) {
          backgroundTaskStore.resolveStale(sessionId, false);
          gitStatusStore.scheduleRefresh(sessionId, 100);
        }
        break;

      case 'rate_limit':
        if (this.sideEffects) {
          rateLimitStore.set(sessionId, {
            status: event.status,
            resetsAt: event.resetsAt,
            utilization: event.utilization,
            rateLimitType: event.rateLimitType,
            ...(event.extraUsage ? { extraUsage: true } : {}),
          });
          // Live only: a replayed one is from whenever that turn ran.
          if (this._replayBuffer === null) usageStore.applyRateLimitEvent(sessionId, event);
        }
        if (event.status === 'rejected') {
          this.pushMessage(sessionId, {
            kind: 'system',
            id: nextId(),
            // In a thread opened again the reset may be long past: give its date.
            text: `Rate limited${event.rateLimitType ? ` (${usageWindowLabel(event.rateLimitType)})` : ''}${event.resetsAt ? `, resets ${formatResetTime(event.resetsAt, this._replayBuffer === null ? Date.now() : 0)}` : ''}`,
          });
          // Hold queued follow-ups: each would go out when this turn's result
          // arrives and hit the same limit (flushQueue also checks, for ones
          // queued after this). Not when extra usage lets turns go on. Live
          // only: a replayed one is from whenever that turn ran.
          if (this._replayBuffer === null && !event.extraUsage) {
            this.pauseQueue(sessionId);
            // A message sent meanwhile hit another limit, which resets later
            // (the weekly one, say).
            const at = this.getQueueResumeAt(sessionId);
            if (at !== null && event.resetsAt && event.resetsAt * 1000 > at) this.resumeQueueAtReset(sessionId);
          }
        }
        break;

      case 'prompt_suggestion': {
        // At most one per turn, after its result: the newest replaces the
        // last. One that arrives once the next turn is running is stale.
        // Never one the box would run as a shell or slash command: the model
        // writes it from the agent's reply, which can quote anything, and
        // Tab, Enter would send it.
        const suggestion = event.suggestion.trim();
        if (suggestion && !/^[!/]/.test(suggestion) && !this.isRunning[sessionId]) {
          this.promptSuggestionBySession[sessionId] = suggestion;
        }
        break;
      }

      case 'task_started':
        if (this.sideEffects) backgroundTaskStore.start(sessionId, event);
        // A call that waited for another one is running now.
        if (event.toolUseId && this._replayBuffer === null && !this.toolProgressBySession[sessionId]?.[event.toolUseId]
          && this.findToolCall(sessionId, event.toolUseId)?.pending) this.countToolFrom(sessionId, event.toolUseId, Date.now());
        if (event.foreground) {
          (this.foregroundTasks[sessionId] ??= new Set()).add(event.taskId);
        } else {
          this.foregroundTasks[sessionId]?.delete(event.taskId);
          this.sayTaskStarted(sessionId, event);
        }
        break;

      case 'task_progress':
        if (this.sideEffects) backgroundTaskStore.progress(sessionId, event);
        break;

      case 'background_tasks_changed':
        if (this.sideEffects) backgroundTaskStore.reconcile(sessionId, event);
        // The turn no longer waits on these.
        for (const t of event.tasks) if (this.foregroundTasks[sessionId]?.delete(t.taskId)) this.sayTaskStarted(sessionId, t);
        break;

      case 'task_notification':
        this.onTaskNotification(sessionId, event);
        break;

      case 'auth_status':
        if (event.authError) {
          this.pushMessage(sessionId, {
            kind: 'error',
            id: nextId(),
            text: `Authentication error: ${event.authError}`,
          });
        } else if (event.isAuthenticating) {
          this.pushMessage(sessionId, {
            kind: 'system',
            id: nextId(),
            text: event.output.length > 0 ? event.output.join('\n') : 'Authenticating...',
          });
        }
        break;

      case 'tool_use_summary':
        if (event.summary) {
          this.pushMessage(sessionId, {
            kind: 'text',
            id: nextId(),
            text: event.summary,
            uuid: '',
          });
        }
        break;

      case 'hook_event':
        // Only show hook responses with errors or meaningful output
        if (event.subtype === 'response' && event.outcome === 'error') {
          this.pushMessage(sessionId, {
            kind: 'system',
            id: nextId(),
            text: `Hook "${event.hookName}" (${event.hookEvent}) failed${event.exitCode !== undefined ? ` (exit ${event.exitCode})` : ''}${event.output ? `: ${event.output}` : ''}`,
          });
        }
        break;

      case 'elicitation_request':
        this.onElicitationRequest(sessionId, event);
        break;

      case 'limit_request':
        this.onLimitRequest(sessionId, event);
        break;

      case 'limit_resolved':
        this.onLimitResolved(sessionId, event);
        break;

      case 'elicitation_resolved':
        if (!this.markElicitationResolved(sessionId, event.requestId, event.action)) this.noteOrphan(sessionId, event);
        break;

      case 'elicitation_complete':
        // Informational — log to system messages
        this.pushMessage(sessionId, {
          kind: 'system',
          id: nextId(),
          text: `MCP server "${event.serverName}" elicitation complete`,
        });
        break;

      case 'files_persisted':
        // Only show if there were failures
        if (event.failed.length > 0) {
          this.pushMessage(sessionId, {
            kind: 'system',
            id: nextId(),
            text: `Failed to persist: ${event.failed.map((f) => `${f.filename} (${f.error})`).join(', ')}`,
          });
        }
        break;

      case 'agent_changed': {
        // The conversation runs on another agent from here. The last switch
        // in the log wins, so a replay ends on the right one too.
        // Not one in an older page: this thread may have switched since.
        const entry = this.sideEffects && sessionStore.sessions.find((s) => s.id === sessionId);
        if (entry) entry.agentType = event.to;
        // Its turn, if it was in one, was stopped for this.
        delete this.endedAtWork[sessionId];
        // The old agent's usage limit says nothing about this one's plan.
        if (this.sideEffects) rateLimitStore.destroy(sessionId);
        if (this._replayBuffer === null) {
          // The old agent's model and controls no longer apply; the new
          // agent's arrive with its controls_sync.
          delete this.controlsBySession[sessionId];
          delete this.modelBySession[sessionId];
          // A queue that waited for that limit's reset waits for Resume.
          this.keepQueuePaused(sessionId);
          // So does its context, until this one replies.
          if (event.returned) {
            this.noteContextChange(sessionId);
            delete this.usageBySession[sessionId];
            delete this.contextWindowBySession[sessionId];
          }
        }
        break;
      }

      case 'controls_sync':
        this.controlsBySession[sessionId] = { descriptors: event.descriptors, values: event.values };
        if (event.model) this.modelBySession[sessionId] = event.model;
        break;
      case 'mode_sync':
        this.onModeSync(sessionId, event);
        break;

      case 'rewind':
        this.onRewind(sessionId, event);
        break;
    }
  }

  private noteContextChange(sessionId: string) {
    this.contextChanges.set(sessionId, (this.contextChanges.get(sessionId) ?? 0) + 1);
  }

  // ── Per-event handlers (dispatched from ingestEvent) ─────────────────────
  // The trivial event cases stay inline in ingestEvent; the multi-branch ones
  // live here as named methods so each is readable and testable in isolation.

  private onSystemInit(sessionId: string, event: Extract<AgentEvent, { type: 'system_init' }>) {
    this.setIsReady(sessionId, true);
    // Don't clear isRunning if the user already submitted a message that this
    // (re)initialized query is about to process — otherwise the "working"
    // indicator flickers off between system_init and the first streamed token.
    if (!this.awaitingResponse[sessionId]) {
      this.setIsRunning(sessionId, false);
    }
    this.expectMore(sessionId);
    // The next turn begins once the stop is done (onModeSync), so the stopped
    // one can't report any more.
    if (!this.stoppingSession[sessionId]) delete this.stoppedTurns[sessionId];
    delete this.stoppingSession[sessionId];
    delete this.userExplicitMode[sessionId];
    this.modelBySession[sessionId] = event.model;
    this.pushMessage(sessionId, {
      kind: 'system',
      id: nextId(),
      text: `Connected to ${event.model}`,
    });

    // Connected and idle (e.g. after a stop/restart or /clear) — send the
    // next queued prompt. No-op while a turn is already pending or paused.
    this.flushQueue(sessionId);
  }

  /** The agent did a /clear (see the conversation_cleared event). */
  private onConversationCleared(sessionId: string) {
    this.noteContextChange(sessionId);
    this.setMessagesForMutation(sessionId, []);
    this.streamingText[sessionId] = '';
    delete this.shownReply[sessionId];
    delete this.usageBySession[sessionId];
    delete this.paginationBySession[sessionId];
    this.orphanReplayEvents.delete(sessionId);
    this.pushMessage(sessionId, { kind: 'system', id: nextId(), text: 'Thread cleared' });
    const next = this.messageAfterClear[sessionId];
    if (next) next.cleared = true;
    // Drop the checkpoint selection (its message is gone) but keep the
    // list: main keeps the git refs and flags earlier turns as
    // beforeClear so their files stay restorable.
    checkpointStore.clearSelection(sessionId);
    checkpointStore.scheduleRefresh(sessionId);
  }

  /** Fill in a tool call the agent reported earlier (see the tool_update event). */
  private onToolUpdate(sessionId: string, event: Extract<AgentEvent, { type: 'tool_update' }>) {
    const msgs = this.getMessagesForMutation(sessionId);
    const patch = {
      ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
      ...(event.toolInput !== undefined ? { toolInput: event.toolInput } : {}),
      ...(event.toolCategory !== undefined ? { toolCategory: event.toolCategory } : {}),
      ...(event.toolView !== undefined ? { toolView: event.toolView } : {}),
    };
    let call: ChatToolCallMessage | undefined;
    const found = this.rowsOfToolCall(msgs, event.toolUseId);
    if (found.length > 0) {
      const updated = [...msgs];
      for (const i of found) {
        const m = msgs[i];
        // The permission prompt for the call shows the same details.
        if (m.kind === 'tool_call') updated[i] = call = { ...m, ...patch };
        else if (m.kind === 'permission') updated[i] = { ...m, ...patch };
      }
      this.setMessagesForMutation(sessionId, updated);
    }
    if (!call) this.noteOrphan(sessionId, event);
    // The sidebar and status bar read the activity, which was set from the
    // call as first reported: often just its kind ("execute") for ACP agents.
    // ACP sends an update for each change to what the call shows (its
    // output too), so only a new name or summary is worth a redraw.
    const activity = this.activityBySession[sessionId];
    if (call && activity?.activity === 'tool_starting' && activity.toolUseId === event.toolUseId) {
      const toolSummary = toolCallSummary(call);
      if (call.toolName !== activity.toolName || toolSummary !== activity.toolSummary) {
        this.activityBySession[sessionId] = { ...activity, toolName: call.toolName, toolSummary };
      }
    }
  }

  /** Where the newest tool call with this id is in `msgs`, and the prompts for
   *  it. An agent that restarts can use an id again: an earlier call with it,
   *  and that one's prompts, are left out. */
  private rowsOfToolCall(msgs: readonly ChatMessage[], toolUseId: string): number[] {
    const found: number[] = [];
    let call = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if ((m.kind !== 'tool_call' && m.kind !== 'permission' && m.kind !== 'question') || m.toolUseId !== toolUseId) continue;
      if (m.kind !== 'tool_call') {
        // Before its call: open, or it was the earlier call's.
        if (!call || !m.resolved) found.push(i);
      } else if (call) break;
      else {
        call = true;
        found.push(i);
      }
    }
    return found;
  }

  /** A tool call in the thread by its id, searched from the newest. */
  private findToolCall(sessionId: string, toolUseId: string): ChatToolCallMessage | undefined {
    const msgs = this.getMessagesForMutation(sessionId);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.kind === 'tool_call' && m.toolUseId === toolUseId) return m;
    }
    return undefined;
  }

  /**
   * A subagent's text, thinking or tool call, kept under the Agent call that
   * started it for that subagent's panel. The conversation's own turn is left
   * alone: no streaming flush, running state or activity, as a background
   * subagent works on after the turn ends.
   */
  private onSubagentEvent(sessionId: string, parentToolUseId: string, event: AgentEvent) {
    switch (event.type) {
      case 'assistant_text':
        this.pushMessage(sessionId, { kind: 'text', id: nextId(), text: event.text, uuid: event.uuid, parentToolUseId });
        break;
      case 'thinking':
        if (!event.thinking.trim()) break;
        this.pushMessage(sessionId, { kind: 'thinking', id: nextId(), thinking: event.thinking, ...(event.uuid ? { uuid: event.uuid } : {}), parentToolUseId });
        break;
      case 'assistant_tool_use':
        this.countNewCall(sessionId, event.toolUseId, parentToolUseId);
        this.pushMessage(sessionId, {
          kind: 'tool_call',
          id: nextId(),
          toolName: event.toolName,
          toolInput: event.toolInput,
          toolUseId: event.toolUseId,
          uuid: event.uuid,
          pending: true,
          toolCategory: event.toolCategory,
          ...(event.toolView ? { toolView: event.toolView } : {}),
          parentToolUseId,
        });
        break;
    }
  }

  private onToolResult(sessionId: string, event: Extract<AgentEvent, { type: 'tool_result' }>) {
    // Build a single updated array that handles both the tool_call result
    // and any matching permission/question resolution in one pass.
    const msgs = this.getMessagesForMutation(sessionId);
    let matchedCall: ChatToolCallMessage | undefined;
    const found = this.rowsOfToolCall(msgs, event.toolUseId);
    if (found.length > 0) {
      const updated = [...msgs];
      for (const i of found) {
        const m = msgs[i];
        // Update the matching tool_call (also clear awaitingPermission)
        if (m.kind === 'tool_call') {
          matchedCall = m;
          updated[i] = {
            ...m, result: event.content, isError: event.isError, pending: false, awaitingPermission: false,
            ...(event.images?.length ? { images: event.images } : {}),
          };
        }
        // Fallback: if the call worked, the tool ran, so the permission
        // was allowed. permission_resolved is the primary path but this catches
        // cases where that event is lost or from pre-refactor history. One that
        // failed may never have run (the turn was stopped, say), so it says
        // only that nobody answered.
        if (m.kind === 'permission' && !m.resolved) {
          updated[i] = event.isError
            ? { ...m, resolved: true as const, decision: 'deny' as const, unanswered: true }
            : { ...m, resolved: true as const, decision: 'allow' as const };
        }
        if (m.kind === 'question' && !m.resolved) updated[i] = { ...m, resolved: true as const };
      }
      this.setMessagesForMutation(sessionId, updated);
    }
    if (!matchedCall) this.noteOrphan(sessionId, event);
    // It runs no more, so nothing is left to count.
    this.stopCountingTool(sessionId, event.toolUseId);
    // Once, at the end of a replay (replayEvents): each time looks through the turn.
    if (this._replayBuffer === null) this.leaveCall(sessionId, event.toolUseId);
    // Refresh git status after file-modifying tool calls
    if (this.sideEffects && matchedCall && changesFiles(toolViewOf(matchedCall), matchedCall.toolCategory)) {
      gitStatusStore.filesChanged(sessionId);
    }
  }

  /** A call the thread was shown to be at has finished: it is at another of
   *  this turn's still running, the first one, as calls that wait for each
   *  other run in order. With none left it is working, until the agent says
   *  on what. */
  private leaveCall(sessionId: string, toolUseId: string) {
    const activity = this.activityBySession[sessionId];
    if (activity?.activity !== 'tool_starting' || activity.toolUseId !== toolUseId) return;
    const msgs = this.getMessagesForMutation(sessionId);
    let next: ChatToolCallMessage | undefined;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.kind === 'result') break;
      // One that waits for your answer isn't running: only when no other is.
      if (m.kind === 'tool_call' && m.pending && !m.parentToolUseId && (!m.awaitingPermission || !next || next.awaitingPermission)) next = m;
    }
    this.activityBySession[sessionId] = next
      ? { activity: 'tool_starting', toolName: next.toolName, toolSummary: toolCallSummary(next), toolUseId: next.toolUseId }
      : { activity: 'idle' };
  }

  private onPermissionRequest(sessionId: string, event: Extract<AgentEvent, { type: 'permission_request' }>) {
    // Drop stale permission requests from a dying query after the user
    // clicked Stop. The new query will re-request if needed. A background
    // subagent works on through the stop, and waits for its answer.
    const outliving = this.stoppingSession[sessionId]?.agents;
    if (outliving && !this.isCallUnder(sessionId, event.toolUseId, outliving)) {
      if (this.isCallUnder(sessionId, event.toolUseId, outliving, { orUnknown: true })) this.holdWhileStopping(sessionId, event);
      return;
    }

    // Desktop notification for live requests only — replayed history must not
    // re-notify. Main gates on window focus and settings.
    if (this._replayBuffer === null) {
      notifyOs('permission_request', sessionId, permissionNotificationBody(event));
    }

    this.flushStreamingText(sessionId);
    this.stopCountingTool(sessionId, event.toolUseId);
    // Mark the matching tool_call as awaiting permission so it doesn't
    // render before the user has approved/denied.
    const permMsgs = this.getMessagesForMutation(sessionId);
    const toolIdx = permMsgs.findLastIndex(
      (m) => m.kind === 'tool_call' && m.toolUseId === event.toolUseId,
    );
    if (toolIdx >= 0) {
      const updated = { ...(permMsgs[toolIdx] as ChatToolCallMessage), awaitingPermission: true };
      this.setMessagesForMutation(sessionId, [
        ...permMsgs.slice(0, toolIdx),
        updated,
        ...permMsgs.slice(toolIdx + 1),
      ]);
    }
    // Detect question tools: render as an interactive question, not a permission gate.
    // The answer goes back as a deny carrying it (resolveQuestion), which is
    // how an adapter hands it to its agent.
    if (event.toolCategory === 'question') {
      const questions: QuestionItem[] = (toolViewOf(event).questions ?? []).map((q) => ({
        question: q.question,
        ...(q.full ? { full: q.full } : {}),
        header: q.header ?? '',
        options: q.options.map((o) => ({ label: o.label, description: o.description ?? '' })),
        multiSelect: q.multiSelect === true,
      }));
      this.pushMessage(sessionId, {
        kind: 'question',
        id: nextId(),
        requestId: event.requestId,
        toolUseId: event.toolUseId,
        questions,
        ...(toolViewOf(event).choicesOnly ? { choicesOnly: true } : {}),
        resolved: false,
      });
    } else {
      this.pushMessage(sessionId, {
        kind: 'permission',
        id: nextId(),
        requestId: event.requestId,
        toolName: event.toolName,
        toolInput: event.toolInput,
        toolUseId: event.toolUseId,
        resolved: false,
        decisionReason: event.decisionReason,
        suggestions: event.suggestions,
        isPlanExecution: event.isPlanExecution,
        toolCategory: event.toolCategory,
        ...(event.toolView ? { toolView: event.toolView } : {}),
        planText: event.planText,
      });
    }
  }

  private onElicitationRequest(sessionId: string, event: Extract<AgentEvent, { type: 'elicitation_request' }>) {
    if (this.holdWhileStopping(sessionId, event)) return;
    if (this._replayBuffer === null) {
      notifyOs('permission_request', sessionId, `${event.request.serverName} needs your input`);
    }
    this.flushStreamingText(sessionId);
    this.pushMessage(sessionId, {
      kind: 'elicitation',
      id: nextId(),
      requestId: event.requestId,
      request: event.request,
      resolved: false,
    });
  }

  /** False when the question isn't loaded. */
  private markElicitationResolved(sessionId: string, requestId: string, action: McpElicitationResponse['action']): boolean {
    this.dropHeldQuestion(sessionId, requestId);
    const msgs = this.getMessagesForMutation(sessionId);
    const idx = msgs.findIndex((m) => m.kind === 'elicitation' && m.requestId === requestId && !m.resolved);
    if (idx < 0) return msgs.some((m) => m.kind === 'elicitation' && m.requestId === requestId);
    this.setMessagesForMutation(sessionId, [
      ...msgs.slice(0, idx),
      { ...(msgs[idx] as ChatElicitationMessage), resolved: true, action },
      ...msgs.slice(idx + 1),
    ]);
    return true;
  }

  /** Answer an MCP elicitation. Main confirms with elicitation_resolved; when
   *  it already ended (stopped or timed out) the block is closed here. */
  async respondToElicitation(sessionId: string, requestId: string, response: McpElicitationResponse) {
    let accepted = false;
    try {
      accepted = await window.groveBench.respondToElicitation(sessionId, requestId, response);
    } catch { /* treated as already resolved */ }
    if (!accepted) this.markElicitationResolved(sessionId, requestId, 'cancel');
  }

  private onLimitRequest(sessionId: string, event: Extract<AgentEvent, { type: 'limit_request' }>) {
    if (this.holdWhileStopping(sessionId, event)) return;
    if (this._replayBuffer === null) {
      notifyOs('permission_request', sessionId, `Paused at your ${limitName(event.limit)}`);
    }
    this.flushStreamingText(sessionId);
    this.pushMessage(sessionId, {
      kind: 'limit',
      id: nextId(),
      requestId: event.requestId,
      limit: event.limit,
      used: event.used,
      reachedAt: event.reachedAt,
      resolved: false,
      ...(event.at !== undefined ? { askedAt: event.at } : {}),
    });
  }

  private markLimitResolved(sessionId: string, requestId: string, decision: 'continue' | 'stop', event?: Extract<AgentEvent, { type: 'limit_resolved' }>): boolean {
    this.dropHeldQuestion(sessionId, requestId);
    const msgs = this.getMessagesForMutation(sessionId);
    const idx = msgs.findIndex((m) => m.kind === 'limit' && m.requestId === requestId && !m.resolved);
    if (idx < 0) return false;
    const msg = msgs[idx] as ChatLimitMessage;
    // Older logs have only the new point to stop at, counted from `used`.
    const granted = event?.setting ?? (event?.allowance !== undefined ? event.allowance - msg.used : undefined);
    this.setMessagesForMutation(sessionId, [
      ...msgs.slice(0, idx),
      { ...msg, resolved: true, decision, ...(event?.reason === 'timeout' ? { timedOut: true } : {}), ...(granted !== undefined ? { granted } : {}) },
      ...msgs.slice(idx + 1),
    ]);
    return true;
  }

  private onLimitResolved(sessionId: string, event: Extract<AgentEvent, { type: 'limit_resolved' }>) {
    const changed = this.markLimitResolved(sessionId, event.requestId, event.decision, event);
    if (!changed) this.noteOrphan(sessionId, event);
    // Stopping at a limit is a stop like the Stop button's: hold queued
    // prompts until the user resumes. Main is stopping the turn already. Not
    // one withdrawn with the subagent that hit it: the thread goes on.
    if (changed && event.decision === 'stop' && event.reason !== 'withdrawn' && this._replayBuffer === null && this.sideEffects) {
      // A question that timed out stopped without the user.
      this.markSessionStopped(sessionId, { byUser: event.reason !== 'timeout' });
    }
  }

  /** Continue past a limit or stop the turn. Main confirms with
   *  limit_resolved; when the question already ended it is closed here. */
  async respondToLimit(sessionId: string, requestId: string, decision: 'continue' | 'stop') {
    let accepted = false;
    try {
      accepted = await window.groveBench.respondToLimit(sessionId, requestId, decision);
    } catch { /* treated as already resolved */ }
    if (!accepted) this.markLimitResolved(sessionId, requestId, 'stop');
  }

  private onPermissionResolved(sessionId: string, event: Extract<AgentEvent, { type: 'permission_resolved' }>) {
    this.dropHeldQuestion(sessionId, event.requestId);
    forgetTyped(sessionId, event.requestId);
    if (event.decision === 'allow' && this._replayBuffer === null) this.countToolFrom(sessionId, event.toolUseId, Date.now());
    const msgs = this.getMessagesForMutation(sessionId);
    let changed = false;
    let asked = false;
    const updated = msgs.map((m) => {
      if ((m.kind === 'permission' || m.kind === 'question') && m.requestId === event.requestId) asked = true;
      if (m.kind === 'permission' && m.requestId === event.requestId && !m.resolved) {
        changed = true;
        return { ...m, resolved: true as const, decision: event.decision, ...(event.reason === 'timeout' ? { timedOut: true } : {}) };
      }
      if (m.kind === 'question' && m.requestId === event.requestId && !m.resolved) {
        changed = true;
        // On replay the optimistic resolveQuestion() update never ran, so the
        // reply only exists on the event.
        return {
          ...m,
          resolved: true as const,
          ...(event.reason === 'timeout' ? { timedOut: true } : { response: m.response ?? event.message }),
          ...(event.images ? { images: event.images } : {}),
          ...(event.files ? { attachments: event.files } : {}),
        };
      }
      // Answered here: show the files main saved, and let go of their data.
      // One it couldn't save, or that came too late, wasn't sent.
      if (m.kind === 'question' && m.requestId === event.requestId && m.toolUseId === event.toolUseId && (m.images || m.attachments)) {
        changed = true;
        return { ...m, images: event.images, attachments: event.files };
      }
      if (m.kind === 'tool_call' && m.toolUseId === event.toolUseId && m.awaitingPermission) {
        changed = true;
        return { ...m, awaitingPermission: false };
      }
      return m;
    });
    if (changed) this.setMessagesForMutation(sessionId, updated);
    if (!asked) this.noteOrphan(sessionId, event);
  }

  private onResult(sessionId: string, event: Extract<AgentEvent, { type: 'result' }>) {
    // The turn before's (a stopped one's, say), with the next message already
    // on its way: that one's turn is only starting.
    const stopped = this.stoppedTurns[sessionId];
    if (this._replayBuffer === null) {
      delete this.stoppedTurns[sessionId];
      if (stopped && this.awaitingResponse[sessionId]) return;
    }
    // In a replay too: the line would end the wrong turn. Its cost counts all
    // the same, in main (usage-ledger.ts, countUsage).
    if (event.overtaken) return;
    // Desktop notification anchored to the SDK's authoritative end-of-turn
    // event (live only) — a crashed or stopped session never produces one, so
    // it can't claim a turn "finished" that actually died. Main gates on
    // window focus and settings. One that finished is said once the agent has
    // nothing left to do (sayFinished).
    if (this._replayBuffer === null && event.isError) {
      notifyOs(
        'turn_complete',
        sessionId,
        'Agent turn ended with an error',
        // The error read out says more, unless the agent went on after it.
        { said: errorJustSaid(sessionId) && this.getMessages(sessionId).at(-1)?.kind === 'error' },
      );
    }

    this.flushStreamingText(sessionId);
    this.setIsRunning(sessionId, false);
    if (this._replayBuffer === null) {
      // One that was stopped ends without an error too, and didn't finish.
      if (event.isError || stopped || this.stoppingSession[sessionId]) delete this.finishedTurns[sessionId];
      else this.finishedTurns[sessionId] = true;
      this.expectNoMore(sessionId);
    }
    delete this.endedAtWork[sessionId];
    // The agent may start the next turn itself, about something else.
    if (this._replayBuffer === null) delete this.workingOnBySession[sessionId];
    delete this.awaitingResponse[sessionId];
    this.activityBySession[sessionId] = { activity: 'idle' };
    this.endTurnWork(sessionId);
    if (event.contextWindow) {
      this.contextWindowBySession[sessionId] = event.contextWindow;
      this.windowModelBySession[sessionId] = this.modelBySession[sessionId];
    }
    this.pushMessage(sessionId, {
      kind: 'result',
      id: nextId(),
      subtype: event.subtype,
      result: event.result,
      totalCostUsd: event.totalCostUsd,
      durationMs: event.durationMs,
      isError: event.isError,
      errors: event.errors,
    });
    // Background tasks are not resolved here: they outlive the turn (and an
    // interrupt), and the SDK reports their end via task_notification /
    // background_tasks_changed. Only process_exit drops them as stale.
    if (this.sideEffects) gitStatusStore.scheduleRefresh(sessionId, 100);
    // The age on its row counts from here, as main now saves (live only:
    // an old turn played back from history isn't new activity).
    if (this.sideEffects && this._replayBuffer === null) sessionStore.updateLastActive(sessionId);

    // Turn finished — the agent is free for the next queued prompt. A steer
    // still in its hold missed the turn, so it goes next. Not for a result
    // replayed from history: the steer belongs to the turn running now.
    // A turn that failed (a sign-in that expired, the service down) would
    // likely fail for each one queued, until none are left. Not one the user
    // stopped: that paused the queue, and they may have resumed it since.
    const failed = event.isError && !this.stoppingSession[sessionId];
    if (this._replayBuffer === null) {
      const unanswered = this.unanswered[sessionId];
      delete this.unanswered[sessionId];
      this.queueHeldSteers(sessionId, { pause: failed });
      if (failed && unanswered && this.isRateLimited(sessionId)) this.returnTurnedAway(sessionId, unanswered.sent, unanswered.steers);
      this.sendMessageAfterClear(sessionId, event.isError);
      if (failed) this.pauseQueue(sessionId);
    }
    this.flushQueue(sessionId);
  }

  /** The thread's history has a message (`text`, as sent), live or replayed.
   *  If it is the first one, main has it: it isn't kept, or offered from the
   *  queue, any longer. Another one can go ahead of a first message that is
   *  back in the paused queue, which then still waits. */
  private firstMessageSent(sessionId: string, text: string) {
    if (!this.sideEffects) return;
    const queue = this.getQueue(sessionId);
    if (!queue.some((m) => m.first)) forgetFirstMessage(sessionId);
    else if (queue.some((m) => m.first && m.outgoing === text)) this.leaveQueue(sessionId, (m) => m.first === true);
  }

  private onUserMessage(sessionId: string, event: Extract<AgentEvent, { type: 'user_message' }>) {
    // A steer the agent read: it leaves the waiting rows and joins the
    // thread here, where it was read. Never stamped onto a sent prompt.
    // Unless the usage limit turned it away, and it waits in the queue to go
    // again.
    const waits = event.uuid && this.getQueue(sessionId).some((m) => m.turnedAway?.includes(event.uuid!));
    if (event.steer) {
      if (waits) return;
      if (event.uuid) this.steerRead(sessionId, event.uuid, event.text);
      this.pushMessage(sessionId, { ...userMessage(event.text, event.images, event.files, event.at), uuid: event.uuid, steer: true });
      return;
    }
    this.firstMessageSent(sessionId, event.text);
    if (event.uuid && this.sideEffects) {
      this.forgetNotLogged(sessionId, event.uuid);
      this.leaveQueue(sessionId, (m) => m.sentAs === event.uuid);
    }
    if (this._replayBuffer === null) delete this.stoppedTurns[sessionId];
    if (waits) return;
    // Main says what it logged, with the UUID, which goes onto the message
    // added when it was sent. Two can wait for theirs (one sent, stopped and
    // another sent before main had the first), so it is the one that reads
    // the same. When none does, the most recent one without a UUID.
    if (event.uuid) {
      const msgs = this.getMessagesForMutation(sessionId);
      let existingIdx = msgs.findLastIndex((m) => m.kind === 'user' && !m.uuid);
      if (existingIdx >= 0) {
        const { typed } = attachedFilesFromSent(event.text);
        const same = msgs.findLastIndex((m) => m.kind === 'user' && !m.uuid && m.text === typed);
        if (same >= 0) existingIdx = same;
      }
      if (existingIdx >= 0) {
        const updated = [...msgs];
        const msg = updated[existingIdx] as ChatUserMessage;
        // Main has saved the images: show them from disk and let go of the
        // inline data. Only when every one was saved, so the two lists line up.
        const saved = event.images?.length && event.images.length === msg.images?.length ? { images: event.images } : {};
        // Files show what main saved, so one it couldn't save drops off.
        const savedFiles = msg.attachments?.length ? { attachments: event.files ?? [] } : {};
        // The time main logged, which the thread shows when reopened.
        const sentAt = event.at !== undefined ? { sentAt: event.at } : {};
        updated[existingIdx] = { ...msg, uuid: event.uuid, ...saved, ...savedFiles, ...sentAt };
        this.setMessagesForMutation(sessionId, updated);
        this.stampSource(sessionId, msg.id);
        // Schedule checkpoint refresh so the Checkpoints tab picks up the new checkpoint
        if (this.sideEffects) checkpointStore.scheduleRefresh(sessionId);
        return;
      }
    }
    // Replayed from history: the event holds the text as sent (file content
    // blocks first), so rebuild what the chat showed when it was sent.
    this.pushMessage(sessionId, { ...userMessage(event.text, event.images, event.files, event.at), uuid: event.uuid, ...(event.continued ? { continued: true } : {}) });
    // Schedule checkpoint list refresh so the Checkpoints tab updates
    if (event.uuid && this.sideEffects) {
      checkpointStore.scheduleRefresh(sessionId);
    }
  }

  private sayTaskStarted(sessionId: string, { description, taskType }: { description: string; taskType?: string }) {
    this.pushMessage(sessionId, {
      kind: 'system',
      id: nextId(),
      text: `Background task started: ${description}${taskType ? ` (${taskType})` : ''}`,
    });
  }

  private onTaskNotification(sessionId: string, event: Extract<AgentEvent, { type: 'task_notification' }>) {
    // Live only: a replayed page may not reach back to what said it runs in
    // the background.
    const foreground = this.sideEffects && this._replayBuffer === null && backgroundTaskStore.isForeground(sessionId, event.taskId);
    // The scratch store for an older page only needs the wording, not to
    // mark a long-finished task done again.
    const { label, text } = this.sideEffects
      ? backgroundTaskStore.notify(sessionId, event)
      : { label: event.taskStatus === 'completed' ? 'completed' : event.taskStatus === 'failed' ? 'failed' : 'stopped', text: event.summary };
    // Its tool call's line says how one the turn waited on went.
    if (this.foregroundTasks[sessionId]?.delete(event.taskId) || foreground) return;
    this.expectMore(sessionId);
    const call = event.toolUseId ? this.findToolCall(sessionId, event.toolUseId) : undefined;
    const name = text || (call && toolViewOf(call).summary);
    this.pushMessage(sessionId, {
      kind: 'system',
      id: nextId(),
      text: `Background task ${label}${name ? `: ${name}` : ''}`,
    });
  }

  private onModeSync(sessionId: string, event: Extract<AgentEvent, { type: 'mode_sync' }>) {
    // Session-sourced mode_sync (from stopQuery) is authoritative — always apply.
    // SDK-sourced mode_sync may be stale (e.g. the SDK was in 'default' while
    // the app showed 'acceptEdits', and emitted a stale 'default' after the
    // user already cycled to 'plan').  Only apply SDK mode_sync when the user
    // hasn't explicitly set a different mode since the last query start.
    if (event.source === 'session') {
      const held = this.rewinding.get(sessionId);
      if (held?.turn) held.stopped = true;
      this.modeBySession[sessionId] = event.mode;
      delete this.userExplicitMode[sessionId];
      delete this.refusedModes[sessionId];
    } else if (!this.userExplicitMode[sessionId]) {
      this.modeBySession[sessionId] = event.mode;
    }
    // mode_sync is emitted by stopQuery after all old pending permissions
    // have been resolved and before the new query loop starts.  Clear the
    // stoppingSession flag here so permission_request events from the new
    // query are not suppressed.  (system_init also clears it, but it
    // arrives later — after the SDK initialises — leaving a window where
    // early permission requests from the new query would be silently
    // dropped, causing the agent to hang.)
    if (this.stoppingSession[sessionId]) {
      delete this.stoppingSession[sessionId];
    }
    const held = this.askedWhileStopping[sessionId];
    delete this.askedWhileStopping[sessionId];
    for (const question of held ?? []) this.ingestLive(sessionId, question);
  }

  private onRewind(sessionId: string, event: Extract<AgentEvent, { type: 'rewind' }>) {
    // Files-only restore (a checkpoint from before /clear): the conversation
    // is untouched, only the working tree moved.
    if (event.filesOnly) {
      if (this.sideEffects) {
        void gitStatusStore.refresh(sessionId);
        checkpointStore.scheduleRefresh(sessionId);
      }
      return;
    }
    // The suggestion followed a turn the rewind takes away.
    this.clearPromptSuggestion(sessionId);
    // Snapshot edit history before truncation if conversation-only rewind
    if (event.conversationOnly) {
      this.preservedEditHistory[sessionId] = this.getLastTurnFileChanges(sessionId);
    } else {
      // Full rewind restores files — clear any preserved history
      delete this.preservedEditHistory[sessionId];
    }

    // Truncate messages after the rewind point.
    // Use getMessagesForMutation/setMessagesForMutation so this works
    // during replay (when messages are in _replayBuffer, not messagesBySession).
    const msgs = this.getMessagesForMutation(sessionId);
    const rewindIdx = msgs.findLastIndex(
      (m) => m.kind === 'user' && m.uuid === event.toMessageId,
    );
    // The context meter's figures counted the turns taken back.
    if (this._replayBuffer === null) {
      this.noteContextChange(sessionId);
      delete this.usageBySession[sessionId];
    }
    // Only a live one puts the message back in the box: a replayed rewind is
    // old news, and what it put back then was saved (unsentStore) or has gone.
    const live = this._replayBuffer === null && this.sideEffects;
    if (rewindIdx >= 0) {
      const rewindMsg = msgs[rewindIdx] as ChatUserMessage;
      this.setMessagesForMutation(sessionId, msgs.slice(0, rewindIdx));
      if (live) this.returnToPrompt(sessionId, rewindMsg);
      this.showThread(sessionId);
    } else if (live) {
      // A live rewind to a message in a history page not loaded yet: every
      // loaded message comes after it, and main has cut them all. Show the
      // now shorter history from its end instead.
      if (event.message) this.returnToPrompt(sessionId, userMessage(event.message.text, event.message.images, event.message.files));
      this.showThread(sessionId);
      void this.reloadHistoryTail(sessionId);
    }
    this.isRunning[sessionId] = false;
    this.streamingText[sessionId] = '';
    delete this.shownReply[sessionId];
    this.streamingThinking[sessionId] = '';
    // A rewind rewrites history; queued follow-ups may no longer make sense.
    this.pauseQueue(sessionId);
    if (this._replayBuffer === null) this.keepQueuePaused(sessionId);
    // Refresh git status since files may have changed on disk
    if (this.sideEffects) void gitStatusStore.refresh(sessionId);
  }

  /** Put a message the thread was rewound to back in the prompt, and its
   *  attachments with it once the saved ones are read back. A plan that waited
   *  for its /clear is put aside: the rewind stopped the turn it was to
   *  follow. */
  private returnToPrompt(sessionId: string, msg: ChatUserMessage) {
    const plan = this.messageAfterClear[sessionId];
    this.dropMessageAfterClear(sessionId);
    this.replacePrompt(sessionId, msg.text, [], plan && promptStash.add(sessionId, plan.text, []));
    // The box has the only copy now.
    unsentStore.flush();
    if (msg.files?.length || msg.images?.length || msg.attachments?.length) void this.reattachToPrompt(sessionId, msg);
  }

  /** Rewound messages whose attachments are being read, by thread. `replaced`:
   *  another message has taken their place in the prompt since. */
  private reattaching: Record<string, { replaced?: true }[]> = {};

  /** Whether the message in the prompt still waits for its attachments. */
  isReattaching(sessionId: string): boolean {
    return this.reattaching[sessionId]?.some((r) => !r.replaced) ?? false;
  }

  private async reattachToPrompt(sessionId: string, msg: ChatUserMessage) {
    const read: { replaced?: true } = {};
    this.reattaching[sessionId] = [...(this.reattaching[sessionId] ?? []), read];
    const files = await reattach(msg, (file) => window.groveBench.readAttachedFile(sessionId, file))
      .catch((): AttachedFile[] => []);
    // A showing prompt takes the text first.
    await tick();
    const rest = this.reattaching[sessionId];
    // The thread was deleted.
    if (!rest?.includes(read)) return;
    if (rest.length > 1) this.reattaching[sessionId] = rest.filter((r) => r !== read);
    else delete this.reattaching[sessionId];
    if (files.length === 0) return;
    if (read.replaced) promptStash.add(sessionId, '', files);
    else this.appendToPrompt(sessionId, '', files);
  }

  /** Send a slash command (e.g. /compact, /clear, /rewind) */
  sendCommand(sessionId: string, command: string, sentAs?: string) {
    const trimmed = command.trim();
    // /rewind is handled client-side — open the dialog instead of sending to SDK
    if (trimmed === '/rewind') {
      this.openRewindDialog(sessionId);
      return;
    }
    if (this.switchModeCommand(sessionId, trimmed)) return;
    // Like a prompt, a command moves the thread on from the suggestion.
    this.clearPromptSuggestion(sessionId);
    delete this.unanswered[sessionId];
    this.pushMessage(sessionId, {
      kind: 'user',
      id: nextId(),
      text: command,
      sentAt: Date.now(),
    });
    this.setIsRunning(sessionId, true);
    this.awaitingResponse[sessionId] = true;
    const uuid = this.keepUntilLogged(sessionId, { displayText: command, outgoing: command, isCommand: true, sentAs });
    window.groveBench.sendMessage(sessionId, command, undefined, undefined, { uuid });
  }

  /** A turn ended: send the message that waited for its /clear. When a turn
   *  failed first, or the /clear's own cleared nothing, the message goes back
   *  to the prompt. */
  private sendMessageAfterClear(sessionId: string, failed: boolean) {
    const next = this.messageAfterClear[sessionId];
    if (!next?.cleared) {
      if (failed || next?.waited) this.returnMessageAfterClear(sessionId);
      else if (next) {
        next.waited = true;
        // The agent is on the /clear now. Nothing goes until it is done, and
        // Stop is the way out if it never says so.
        this.setIsRunning(sessionId, true);
        this.awaitingResponse[sessionId] = true;
      }
      return;
    }
    // Not to an agent about to be restarted (release).
    if (this.rewinding.has(sessionId)) return;
    delete this.messageAfterClear[sessionId];
    this.dispatch(sessionId, { displayText: next.text, outgoing: next.text });
  }

  /** The /clear a message waited for failed, was stopped, or never reached the
   *  agent, or the agent ended: put the message back in the prompt. What was
   *  queued to follow it waits for the user. */
  private returnMessageAfterClear(sessionId: string) {
    const next = this.messageAfterClear[sessionId];
    if (!next) return;
    this.appendToPrompt(sessionId, next.text);
    this.dropMessageAfterClear(sessionId);
    this.pauseQueue(sessionId);
  }

  /** The message that waited for its /clear is elsewhere now: not saved with
   *  the queue any longer. */
  private dropMessageAfterClear(sessionId: string) {
    if (!(sessionId in this.messageAfterClear)) return;
    delete this.messageAfterClear[sessionId];
    this.saveWaiting(sessionId);
  }

  /** Clear the conversation and send a message once the new session is ready.
   *  A steer still in its hold follows it, ahead of the queue: the agent
   *  would forget it with the rest. */
  clearAndSend(sessionId: string, message: string) {
    this.messageAfterClear[sessionId] = { text: message };
    this.queueHeldSteers(sessionId);
    this.sendCommand(sessionId, '/clear');
  }

  /** Resolve a question (AskUserQuestion) by sending the answer as a deny message.
   *  We use 'deny' because the permission system feeds the message text back to the agent as
   *  tool error output, which is how it receives the user's answer. */
  resolveQuestion(sessionId: string, requestId: string, response: string, selectedLabels?: string[], attached: AttachedFile[] = []) {
    forgetTyped(sessionId, requestId);
    const { images, files } = attachmentPayload(attached);
    const msgs = this.messagesBySession[sessionId] ?? [];
    // The open one: older history can hold an answered question with the
    // same id (ids once restarted with the conversation's process).
    const idx = msgs.findLastIndex(
      (m) => m.kind === 'question' && m.requestId === requestId && !m.resolved,
    );
    if (idx >= 0) {
      const updated = { ...(msgs[idx] as ChatQuestionMessage) };
      updated.resolved = true;
      updated.response = response;
      updated.selectedLabels = selectedLabels;
      if (images.length > 0) updated.images = attached.filter((f) => f.type === 'image').map(({ name, dataUrl }) => ({ name, dataUrl }));
      if (files.length > 0) updated.attachments = attached.filter((f) => f.type === 'file').map(({ name, mediaType, size }) => ({ name, mediaType, size }));
      this.messagesBySession[sessionId] = [
        ...msgs.slice(0, idx),
        updated,
        ...msgs.slice(idx + 1),
      ];
    }

    // Send the answer back through the permission system — "deny" with the answer as message
    // so the agent receives the user's response as tool feedback
    const permDecision: PermissionDecision = {
      requestId,
      behavior: 'deny',
      message: response,
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
    };
    void window.groveBench.respondToPermission(sessionId, permDecision).catch((err) => {
      console.warn('[question] could not send the answer:', err);
      return false;
    }).then((sent) => { if (sent === false) this.markUnsent(sessionId, requestId); });
  }

  /** An answer shown as given didn't get there (Stop came first, say). */
  private markUnsent(sessionId: string, requestId: string) {
    const msgs = this.messagesBySession[sessionId] ?? [];
    const idx = msgs.findLastIndex((m) => m.kind === 'question' && m.requestId === requestId);
    if (idx < 0) return;
    this.messagesBySession[sessionId] = msgs.with(idx, { ...(msgs[idx] as ChatQuestionMessage), unsent: true });
  }

  /** Resolve a permission request by forwarding the decision to main.
   *  The UI update is driven by the permission_resolved event from main,
   *  not by optimistic local mutation.
   *  Returns false if the main process rejected (already resolved/timed out). */
  async resolvePermission(
    sessionId: string,
    requestId: string,
    decision: 'allow' | 'deny' | 'allowAlways',
    opts?: { message?: string; updatedPermissions?: unknown[] },
  ): Promise<boolean> {
    forgetTyped(sessionId, requestId);
    const resolvedDecision: 'allow' | 'deny' = decision === 'deny' ? 'deny' : 'allow';

    // Optimistically update the store so the UI responds instantly.
    // Scan the full message array to find and resolve the permission +
    // clear awaitingPermission on its matching tool_call in a single pass.
    const msgs = this.messagesBySession[sessionId] ?? [];
    let foundToolCategory: import('../../shared/types.js').ToolCategory | undefined;
    let foundToolUseId: string | undefined;
    let foundIsPlanExecution = false;
    let changed = false;
    // Resolve the LAST unresolved permission with this requestId.
    // Skip already-resolved ones (stale duplicates from prior query loops).
    const updated = msgs.map((m) => {
      if (m.kind === 'permission') {
        const pm = m;
        if (pm.requestId === requestId && !pm.resolved) {
          foundToolCategory = pm.toolCategory;
          foundToolUseId = pm.toolUseId;
          foundIsPlanExecution = !!pm.isPlanExecution;
          changed = true;
          return { ...m, resolved: true as const, decision: resolvedDecision };
        }
      }
      return m;
    });

    if (!changed) return false;

    // Second pass: clear awaitingPermission on the matching tool_call
    if (changed && foundToolUseId) {
      for (let i = 0; i < updated.length; i++) {
        const m = updated[i];
        if (m.kind === 'tool_call' && m.toolUseId === foundToolUseId && m.awaitingPermission) {
          updated[i] = { ...m, awaitingPermission: false };
          break;
        }
      }
      this.messagesBySession[sessionId] = updated;
    }

    // When "Always Allow" is used on edit tools, switch to
    // acceptEdits mode immediately — don't wait for the IPC result.
    // The user's intent is clear regardless of whether main confirms.
    if (decision === 'allowAlways' && foundToolCategory === 'edit') {
      this.setMode(sessionId, 'acceptEdits').catch((e) => {
        console.warn('[resolvePermission] setMode to acceptEdits failed:', e);
      });
    }

    // When a plan execution (ExitPlanMode) is approved, switch to acceptEdits
    // so the plan's edits don't each require individual permission prompts.
    if (foundIsPlanExecution && resolvedDecision === 'allow') {
      this.setMode(sessionId, 'acceptEdits').catch((e) => {
        console.warn('[resolvePermission] setMode to acceptEdits for plan execution failed:', e);
      });
    }

    const permDecision: PermissionDecision = {
      requestId,
      behavior: decision,
      message: decision === 'deny' ? (opts?.message || DEFAULT_DENY_MESSAGE) : undefined,
      updatedPermissions: opts?.updatedPermissions,
    };

    // Ask main process — it will emit permission_resolved to confirm
    let accepted: boolean;
    try {
      accepted = await window.groveBench.respondToPermission(sessionId, permDecision);
    } catch (e) {
      console.error('[resolvePermission] IPC call failed:', e);
      accepted = false;
    }

    // If main rejected (stale/timed-out), override to denied
    if (!accepted) {
      const current = this.messagesBySession[sessionId] ?? [];
      let rollbackChanged = false;
      const rollback = current.map((m) => {
        if (m.kind === 'permission' && m.requestId === requestId && m.resolved && m.decision !== 'deny') {
          rollbackChanged = true;
          return { ...m, decision: 'deny' as const };
        }
        return m;
      });
      if (rollbackChanged) this.messagesBySession[sessionId] = rollback;
      return false;
    }

    return true;
  }

  /** Whether the rewind dialog is open for a session */
  rewindDialogOpen = $state<Record<string, boolean>>({});
  /** Message the rewind dialog should open preselected on (set when the
   *  dialog is opened from a message in the Activity thread). */
  rewindDialogTarget = $state<Record<string, string | null>>({});

  /** Get available rewind points (user messages with UUIDs) for a session */
  getRewindPoints(sessionId: string): { uuid: string; text: string; index: number; sentAt?: number }[] {
    const msgs = this.messagesBySession[sessionId] ?? [];
    const points: ReturnType<typeof this.getRewindPoints> = [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      // A steer has no checkpoint to rewind to.
      if (m.kind === 'user' && m.uuid && !m.steer) {
        points.push({
          uuid: m.uuid,
          text: userMessageLabel(m),
          index: i,
          sentAt: m.sentAt,
        });
      }
    }
    // Most recent first
    return points.reverse();
  }

  /** Put back a kept copy of the files; main keeps the ones it replaces and
   *  adds a line saying so. */
  async bringBackFiles(sessionId: string, copy: string): Promise<void> {
    await window.groveBench.bringBackFiles(sessionId, copy);
  }

  /** Hand the thread to another agent. Mid-turn it stops the turn, so the
   *  queue waits for Resume, as after Stop. */
  async switchAgent(sessionId: string, adapterId: string, transcript: boolean): Promise<void> {
    if (!this.getIsRunning(sessionId)) return window.groveBench.switchAgent(sessionId, adapterId, transcript);
    this.hold(sessionId);
    let switched = false;
    try {
      await window.groveBench.switchAgent(sessionId, adapterId, transcript);
      switched = true;
    } finally {
      this.release(sessionId, switched);
    }
  }

  private hold(sessionId: string) {
    const held = this.rewinding.get(sessionId);
    if (held) held.count++;
    else this.rewinding.set(sessionId, { count: 1, turn: this.getIsRunning(sessionId), stopped: false });
  }

  /** A rewind or a switch is over, whether or not it worked. If the running
   *  turn was `stopped` for it, the queue waits for Resume, as after Stop, and
   *  a plan that waited for its /clear goes back to the prompt. Else what was
   *  sent meanwhile goes now. */
  private release(sessionId: string, stopped: boolean) {
    const held = this.rewinding.get(sessionId);
    if (!held) return;
    held.stopped ||= stopped;
    if (--held.count > 0) return;
    this.rewinding.delete(sessionId);
    if (held.stopped) {
      this.setIsRunning(sessionId, false);
      delete this.awaitingResponse[sessionId];
      this.queueHeldSteers(sessionId, { pause: true });
      this.pauseQueue(sessionId);
      this.returnMessageAfterClear(sessionId);
    } else if (!this.getIsRunning(sessionId) && this.messageAfterClear[sessionId]) {
      // Its /clear ended meanwhile, or the agent did.
      if (this.messageAfterClear[sessionId].cleared) this.sendMessageAfterClear(sessionId, false);
      else this.returnMessageAfterClear(sessionId);
    }
    this.flushQueue(sessionId);
  }

  /** Execute a rewind to a specific user message checkpoint.
   *  When conversationOnly is true, only truncate messages without restoring files. */
  async executeRewind(sessionId: string, userMessageId: string, options?: import('../../shared/types.js').RewindOptions): Promise<void> {
    const wasRunning = this.getIsRunning(sessionId);
    this.hold(sessionId);
    try {
      await window.groveBench.rewindSession(sessionId, userMessageId, options);
      // The rewind event from main will handle message truncation
    } finally {
      this.release(sessionId, wasRunning);
    }
  }

  /** Open the rewind dialog for a session, optionally preselecting the
   *  checkpoint of one user message (its uuid). */
  openRewindDialog(sessionId: string, targetUuid?: string) {
    this.rewindDialogTarget[sessionId] = targetUuid ?? null;
    this.rewindDialogOpen[sessionId] = true;
  }

  /** Close the rewind dialog for a session */
  closeRewindDialog(sessionId: string) {
    this.rewindDialogOpen[sessionId] = false;
    this.rewindDialogTarget[sessionId] = null;
  }

  /** The message the rewind dialog was opened on, if any. */
  getRewindDialogTarget(sessionId: string): string | null {
    return this.rewindDialogTarget[sessionId] ?? null;
  }

  /** Clear all in-memory state for a session so history can be replayed cleanly.
   *  Also unsubscribes any existing listener to avoid duplicate subscriptions.
   *  NOTE: isReady is NOT reset here — it is driven by system_init events and
   *  SESSION_STATUS updates. Resetting it here races with the SESSION_STATUS
   *  handler in App.svelte that sets isReady=true when the session transitions
   *  to 'running'. The caller's post-replay check handles the state correctly. */
  clearSession(sessionId: string) {
    this.unsubscribe(sessionId);
    this.messagesBySession[sessionId] = [];
    this.streamingText[sessionId] = '';
    this.streamingThinking[sessionId] = '';
    this.activityBySession[sessionId] = { activity: 'idle' };
    this.toolProgressBySession[sessionId] = {};
    backgroundTaskStore.clear(sessionId);
    this.sourceIndexBySession.delete(sessionId);
    this.orphanReplayEvents.delete(sessionId);
    // The replay that follows sets it again; an older page still loading
    // for the old history sees it gone and is dropped.
    delete this.paginationBySession[sessionId];
    delete this.stoppingSession[sessionId];
    delete this.stoppedTurns[sessionId];
    delete this.askedWhileStopping[sessionId];
    delete this.shownReply[sessionId];
    delete this.userExplicitMode[sessionId];
    this.streamBuf.delete(sessionId);
    // Preserve isRunning and isReady — caller controls these based on main's
    // turn state and the session's status (applyTurnState). And
    // awaitingResponse: a prompt sent before the history loads (a new
    // thread's first) still waits for its reply, unless the page ends its
    // turn (stillAwaitingResponse). A pane closing with its thread drops it
    // (dropAwaitingResponse).
  }

  /** The thread was closed: let go of its messages, which opening it again
   *  reads from its history. What isn't there stays: its queue, its draft,
   *  and all of it while a message sent hasn't got to main. */
  freeMessages(sessionId: string) {
    if (this.getMessages(sessionId).some(isUnsentPrompt)) return;
    delete this.messagesBySession[sessionId];
    delete this.paginationBySession[sessionId];
    this.sourceIndexBySession.delete(sessionId);
    this.orphanReplayEvents.delete(sessionId);
  }

  /** Tear down ALL state for a session that is being permanently destroyed.
   *  Unlike clearSession (which clears history for replay but keeps the session
   *  alive), this unsubscribes the IPC listener, cancels pending timers, and
   *  deletes every per-session entry so nothing leaks for the app's lifetime. */
  destroySession(sessionId: string) {
    this.unsubscribe(sessionId);
    clearTimeout(this.queueUndoTimers.get(sessionId));
    for (const steer of this.getSteers(sessionId)) {
      clearTimeout(this.steerTimers.get(steer.id));
      this.steerTimers.delete(steer.id);
    }
    forgetQueue(sessionId);

    // Delete every per-session entry. Reassign each $state record so Svelte
    // reliably drops derived subscriptions referencing this session.
    clearTimeout(this.goesOnTimers.get(sessionId));
    for (const record of this.perSessionRecords()) delete record[sessionId];
    for (const map of this.perSessionMaps()) map.delete(sessionId);
    unsentStore.forget(sessionId);
    forgetAllTyped(sessionId);

    // Extracted stores own their own per-session teardown.
    backgroundTaskStore.destroy(sessionId);
    rateLimitStore.destroy(sessionId);
    threadItemsStore.destroy(sessionId);
  }

  /** destroySession for every conversation the store holds anything for.
   *  Tests share this one store, so each starts from a clean one. */
  destroyAllSessions() {
    const ids = new Set<string>();
    for (const record of this.perSessionRecords()) for (const id of Object.keys(record)) ids.add(id);
    for (const map of this.perSessionMaps()) for (const id of map.keys()) ids.add(id);
    for (const id of this.cleanups.keys()) ids.add(id);
    for (const record of [backgroundTaskStore.tasksBySession, backgroundTaskStore.shellsBySession]) for (const id of Object.keys(record)) ids.add(id);
    for (const id of ids) this.destroySession(id);
  }

  /** Every record keyed by session id, reactive and plain. */
  private perSessionRecords(): Record<string, unknown>[] {
    return [
      this.messagesBySession, this.streamingText, this.streamingThinking,
      this.isRunning, this.activityBySession,
      this.toolProgressBySession, this.isReady, this.historyLoaded, this.modelBySession,
      this.modeBySession, this.controlsBySession, this.usageBySession,
      this.systemInfoBySession, this.mcpLiveBySession, this.contextWindowBySession, this.windowModelBySession,
      this.promptSuggestionBySession,
      this.activeTabBySession, this.viewModeBySession,
      this.draftBySession, this.attachmentsBySession, this.preservedEditHistory, this.paginationBySession,
      this.rewindDialogOpen, this.rewindDialogTarget, this.pendingJumpBySession, this.promptInsertBySession,
      this.queuedBySession, this.queueSavedBySession, this.queuePausedBySession, this.queueResumeAtBySession, this.queuedEditBySession, this.queueUndoBySession, this.steersBySession, this.workingOnBySession,
      // Plain (non-reactive) bookkeeping
      this.messageAfterClear, this.notLogged, this.unanswered, this.steersGoBehind, this.stoppingSession, this.stoppedTurns, this.askedWhileStopping, this.foregroundTasks, this.shownReply, this.endedAtWork, this.finishedTurns, this.goesOn, this.awaitingResponse, this.reattaching, this.userExplicitMode, this.refusedModes,
    ] as Record<string, unknown>[];
  }

  private perSessionMaps(): Map<string, unknown>[] {
    return [this.sourceIndexBySession, this.orphanReplayEvents, this.olderLoads, this.streamBuf, this.turnsStarted, this.userStops, this.queueUndoTimers, this.queueUndoAdded, this.goesOnTimers, this.steersInFlight, this.rewinding, this.contextChanges];
  }

  /** Live events that arrived while a pane was loading the history page,
   *  by session (see holdLiveEvents). */
  private heldLive = new Map<string, LiveEvent[]>();

  /** Subscribe to events from the main process for a session */
  subscribe(sessionId: string) {
    if (this.cleanups.has(sessionId)) {
      return;
    }
    // Pre-initialize isReady via full-object reassignment so Svelte 5
    // reliably tracks it from the start.
    if (!this.getIsReady(sessionId)) {
      this.setIsReady(sessionId, false);
    }
    const cleanup = window.groveBench.onAgentEvent(sessionId, (event, index) => {
      const live = { event, index: index ?? null };
      const held = this.heldLive.get(sessionId);
      if (held) held.push(live);
      else this.ingestLive(sessionId, live);
    });
    this.cleanups.set(sessionId, cleanup);
  }

  /** Hold this session's live events instead of showing them, while its
   *  history page loads. Shown straight away they would come first, and then
   *  again when the page (which has them too) is replayed. */
  holdLiveEvents(sessionId: string) {
    this.heldLive.set(sessionId, []);
  }

  /** Stop holding and show the held events the replayed page doesn't have.
   *  Without a page (it failed to load), show them all. */
  releaseLiveEvents(sessionId: string, page: readonly AgentEvent[] | null) {
    const from = this.olderEventCount(sessionId);
    // A whole reply goes in an unfinished one's place in the history, so the
    // page can have either out of the order they came in.
    const inPage = ({ event, index }: LiveEvent) => {
      const there = event.type === 'assistant_text' && index !== null ? page?.[index - from] : undefined;
      return there?.type === 'assistant_text' && event.type === 'assistant_text'
        && (event.unfinished ? finishesReply(there.text, event.text) : there.uuid === event.uuid && there.text === event.text);
    };
    const live = this.heldLive.get(sessionId)?.filter((e) => !inPage(e));
    this.heldLive.delete(sessionId);
    if (!live?.length) return;
    const held = live.map(({ event }) => event);
    const indexOf = new Map(live.map(({ event, index }) => [event, index]));
    // A turn that finished while the page loaded is in the page, so its
    // result was replayed (not counted as activity) and its live copy is
    // dropped here. It did finish just now: count it, or the idle loop goes
    // by the lastActiveAt from before the turn and sleeps the thread at once.
    if (this.sideEffects && held.some((e) => e.type === 'result')) sessionStore.updateLastActive(sessionId);
    for (const event of page ? liveEventsMissingFrom(page, held) : held) {
      this.ingestLive(sessionId, { event, index: indexOf.get(event) ?? null });
    }
    // Dropped above as stale like other live-only events, but a suggestion
    // stands until the next turn (ingesting it checks that) and the page
    // never has it.
    const suggestion = page && held.findLast((e) => e.type === 'prompt_suggestion');
    if (suggestion) this.ingestEvent(sessionId, suggestion);
    // So are steers main gave back: they are queued nowhere else.
    if (page) for (const e of held) if (e.type === 'steer_returned') this.ingestEvent(sessionId, e);
  }

  /** Unsubscribe from session events */
  unsubscribe(sessionId: string) {
    this.heldLive.delete(sessionId);
    const cleanup = this.cleanups.get(sessionId);
    if (cleanup) {
      cleanup();
      this.cleanups.delete(sessionId);
    }
    window.groveBench.offAgentEvent(sessionId);
  }

  /** A replayed turn's end (its result, or the agent's exit): the tool
   *  calls before it that nothing answered were cut off then, whatever main
   *  says of the turn under way now (applyTurnState). Not those of a
   *  subagent working on in the background, which outlives the turn, unless
   *  the agent exited (`exited`). */
  private settleReplayedToolCalls(sessionId: string, exited: boolean) {
    const buffer = this._replayBuffer;
    if (!buffer || this._replaySessionId !== sessionId) return;
    // Looked up only for a subagent's call: this runs for every turn replayed.
    let agents: ReadonlySet<string> | undefined;
    for (let i = 0; i < buffer.length; i++) {
      const m = buffer[i];
      if (m.kind !== 'tool_call' || !m.pending) continue;
      if (!exited && m.parentToolUseId) {
        agents ??= this.backgroundCalls(sessionId, buffer);
        if (this.isCallUnder(sessionId, m.toolUseId, agents)) continue;
      }
      buffer[i] = { ...m, pending: false };
    }
  }

  /** After replaying event history, mark any tool_calls still pending as resolved.
   *  During replay the tool_result handler should match, but if events arrive
   *  out of order or the session is idle, we clean up so spinners don't linger.
   *  A background subagent's own calls run on between turns. */
  resolveStaleToolCalls(sessionId: string) {
    if (this.getIsRunning(sessionId)) return; // genuinely in-flight
    const msgs = this.messagesBySession[sessionId] ?? [];
    const agents = this.backgroundCalls(sessionId, msgs);
    let changed = false;
    const updated = msgs.map((m) => {
      if (m.kind === 'tool_call' && m.pending && !this.isCallUnder(sessionId, m.toolUseId, agents)) {
        changed = true;
        return { ...m, pending: false };
      }
      return m;
    });
    if (changed) {
      this.messagesBySession[sessionId] = updated;
    }
  }


  /**
   * After the pane replays the newest history page: set the turn state from
   * main (`turn`, read with the page) rather than from how the page ends. A
   * history cut off mid-turn (the app quit or was killed then) ends just
   * like a turn still running, and left the thread working and its prompts
   * open until its next turn. Live events held while the page loaded are
   * shown after this (releaseLiveEvents), so a turn or a prompt that came
   * after main answered still shows.
   *
   * `promptSent`: the user sent a prompt whose turn the page doesn't end
   * (stillAwaitingResponse): main didn't have it when it answered (a new
   * thread's first, sent once main has the thread, after the pane asked for
   * the page; or one sent while the page loaded), or is still on it. The
   * thread is working on that one. Replayed tool calls a turn's end cut off
   * are settled during the replay (settleReplayedToolCalls), whatever this
   * says.
   */
  applyTurnState(sessionId: string, turn: ThreadTurnState, promptSent: boolean) {
    const running = turn.midTurn || promptSent;
    this.setIsRunning(sessionId, running);
    // Replayed results and exits clear it, but they are older than its turn.
    if (promptSent) this.awaitingResponse[sessionId] = true;
    // Background tasks (a dev server) run on between turns while the agent's
    // process is up, so they go only once it is gone. While it is up, main's
    // copy of its live list says which are running: the page may not reach
    // back to the event that listed a long-running one. Before the calls are
    // settled, which leaves those of a background subagent.
    backgroundTaskStore.resolveStale(sessionId, turn.agentLive);
    if (turn.agentLive) backgroundTaskStore.setLive(sessionId, turn.backgroundTasks ?? []);
    if (!running) {
      this.activityBySession[sessionId] = { activity: 'idle' };
      this.endTurnWork(sessionId);
    }
    this.resolveStaleToolCalls(sessionId);
    this.resolveReplayedPermissions(sessionId, new Set(turn.pendingPromptIds));
  }

  /** After replaying event history, settle the permission prompts,
   *  questions, MCP questions and limit questions it left unanswered, except
   *  those main still waits on (`stillPending`, by requestId). The rest
   *  ended without an answer in the log: the agent stopped, the thread was
   *  closed, or the app quit or was killed, while they waited. */
  resolveReplayedPermissions(sessionId: string, stillPending: ReadonlySet<string>) {
    forgetAnswers(sessionId, stillPending);
    const msgs = this.messagesBySession[sessionId] ?? [];
    const updated = settlePrompts(msgs, (id) => stillPending.has(id));
    if (updated !== msgs) {
      this.messagesBySession[sessionId] = updated;
    }
  }

}

/** User-facing body for a blocked-agent notification — plan approvals and
 *  questions get plain language instead of internal tool names. */
function permissionNotificationBody(event: Extract<AgentEvent, { type: 'permission_request' }>): string {
  if (event.isPlanExecution) return 'A plan is ready for review';
  if (event.toolCategory === 'question') return 'Agent is waiting for an answer';
  return `The agent ${approvalRequest(event.toolName, toolViewOf(event))}`;
}

export const messageStore = new MessageStore();
