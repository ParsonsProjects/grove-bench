/**
 * Threads that manage other threads (shared/managed-threads.ts).
 *
 * - Which thread started which, saved in managed-threads.json under
 *   userData so it outlasts a restart. SESSION_CREATE records it, from the
 *   `startedBy` the window passes for a thread an agent started.
 * - What a thread is doing (threadState), from the session manager.
 * - A thread's view of the others, as its agent's grove-threads tools use
 *   it (threadOperationsFor). Reading and waiting work on any thread;
 *   changes only on the threads the asking thread started, and they run in
 *   the window (requestThreadAction), through the code the sidebar and the
 *   composer use, so the Threads list and the thread show them as they
 *   would your own.
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { app, type BrowserWindow } from 'electron';
import { IPC, subagentParent, type AgentEvent, type ThreadTurnState } from '../shared/types.js';
import { MANAGED_THREAD_LIMITS, managerNote, type ManagedThreadState, type ThreadAction, type ThreadActionResult } from '../shared/managed-threads.js';
import { changesFiles, toolViewOf } from '../shared/tool-view.js';
import { userEventText } from '../shared/prompt-text.js';
import { readJsonFile, writeFileAtomicSync } from './json-file.js';
import { resolveProject } from './follow-ups.js';
import { logger } from './logger.js';
import type { ManagedSession } from './session-types.js';
import type { ManagedThreadInfo, ManagedThreadReading, ThreadOperations } from './adapters/types.js';

// ─── Who started which thread ───

interface Started {
  managerId: string;
  at: number;
}

/** Child id → who started it. Null until first read. */
let ledger: Map<string, Started> | null = null;
/** Whether `ledger` holds the file's entries, not only this run's: a file
 *  that couldn't be read (a passing lock) is read again before a save, so
 *  a save never drops what it holds. */
let ledgerLoaded = false;

function ledgerPath(): string {
  return path.join(app.getPath('userData'), 'managed-threads.json');
}

function entriesOf(value: unknown): Map<string, Started> {
  const map = new Map<string, Started>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return map;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const e = raw as Partial<Started> | null;
    if (e && typeof e.managerId === 'string' && typeof e.at === 'number') map.set(id, { managerId: e.managerId, at: e.at });
  }
  return map;
}

function loadLedger(): Map<string, Started> {
  if (ledger && ledgerLoaded) return ledger;
  const read = readJsonFile(ledgerPath());
  if (read.kind === 'unreadable') {
    ledger ??= new Map();
    return ledger;
  }
  const fromFile = read.kind === 'ok' ? entriesOf(read.value) : new Map<string, Started>();
  // What this run recorded while the file couldn't be read goes on top.
  for (const [id, e] of ledger ?? []) fromFile.set(id, e);
  ledger = fromFile;
  ledgerLoaded = true;
  return ledger;
}

function saveLedger(): void {
  const map = loadLedger();
  if (!ledgerLoaded) {
    logger.warn('[managed-threads] managed-threads.json couldn\'t be read, so who started which thread is kept until Grove Bench restarts');
    return;
  }
  try {
    writeFileAtomicSync(ledgerPath(), JSON.stringify(Object.fromEntries(map), null, 2));
  } catch (err) {
    logger.warn('[managed-threads] couldn\'t save managed-threads.json:', err);
  }
}

/** The thread that started `id`, or null when none did. */
export function managerOf(id: string): string | null {
  return loadLedger().get(id)?.managerId ?? null;
}

/** The threads `managerId` started, oldest first. */
export function threadsStartedBy(managerId: string): string[] {
  return [...loadLedger()].filter(([, e]) => e.managerId === managerId).sort((a, b) => a[1].at - b[1].at).map(([id]) => id);
}

export function recordStartedBy(childId: string, managerId: string, at = Date.now()): void {
  loadLedger().set(childId, { managerId, at });
  saveLedger();
}

/** Forget a deleted thread: as a thread started by another, and as the
 *  one that started others. */
export function forgetManagedThread(id: string): void {
  const map = loadLedger();
  let changed = map.delete(id);
  for (const [child, e] of map) {
    if (e.managerId === id) {
      map.delete(child);
      changed = true;
    }
  }
  if (changed) saveLedger();
}

// ─── Asking the window ───

let windowOf: () => BrowserWindow | null = () => null;
const answers = new Map<string, (result: ThreadActionResult) => void>();

/** The window thread actions run in (set once it exists, in index.ts). */
export function setThreadActionWindow(get: () => BrowserWindow | null): void {
  windowOf = get;
}

/** Ask the window to do `action`, and wait for what it did. A window that
 *  doesn't answer in time (reloading, say) is reported as such: the action
 *  may still happen. */
export function requestThreadAction(action: ThreadAction, timeoutMs: number = MANAGED_THREAD_LIMITS.actionTimeoutMs): Promise<ThreadActionResult> {
  const win = windowOf();
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, error: 'Grove Bench has no window open to do it in.' });
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      answers.delete(requestId);
      resolve({ ok: false, error: `Grove Bench's window didn't answer within ${Math.round(timeoutMs / 1000)} seconds, so it may still happen. Check with thread_list.` });
    }, timeoutMs);
    answers.set(requestId, (result) => {
      clearTimeout(timer);
      answers.delete(requestId);
      resolve(result);
    });
    win.webContents.send(IPC.THREAD_ACTION, requestId, action);
  });
}

/** The window's answer to a requestThreadAction (IPC.THREAD_ACTION_DONE). */
export function settleThreadAction(requestId: unknown, result: unknown): void {
  if (typeof requestId !== 'string') return;
  answers.get(requestId)?.(toResult(result));
}

function toResult(value: unknown): ThreadActionResult {
  const r = value as { ok?: unknown; id?: unknown; error?: unknown } | null;
  if (r?.ok === true) return { ok: true, ...(typeof r.id === 'string' ? { id: r.id } : {}) };
  return { ok: false, error: typeof r?.error === 'string' && r.error ? r.error : 'The window didn\'t say why.' };
}

// ─── What a thread is doing ───

type SessionView = Pick<ManagedSession, 'status' | 'displayName' | 'branch' | 'repoPath' | 'agentType' | 'eventHistory' | 'pendingPermissions' | 'pendingElicitations'>;

/** The session manager, as far as these tools read it. */
export interface ThreadSource {
  getSession(id: string): SessionView | undefined;
  turnState(id: string): Pick<ThreadTurnState, 'midTurn' | 'pendingPromptIds'>;
  hasPendingSetup(id: string): boolean;
  getEventHistory(id: string): readonly AgentEvent[];
  listSessions(): ReadonlyArray<{ id: string }>;
}

/** Messages a thread sent another that haven't reached its history yet:
 *  when sent, and when last seen still being set up. Until the message is
 *  in, the thread counts as working, as the window already shows it. */
const sent = new Map<string, { at: number; busyAt: number }>();
/** A message not in after this long with the thread set up, didn't go
 *  (the thread was closed as it went, say): it stops counting. */
const LANDING_GRACE_MS = 120_000;

function noteSent(id: string, at: number): void {
  sent.set(id, { at, busyAt: at });
}

/** Whether the latest prompt in `events` was sent at or after `since`. */
function landed(events: readonly AgentEvent[], since: number): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'user_message' && !e.steer) return (e.at ?? 0) >= since;
  }
  return false;
}

function waitingOn(s: SessionView): string {
  const tools = [...new Set([...s.pendingPermissions.values()].map((p) => p.toolName))];
  if (tools.some((t) => /AskUserQuestion/.test(t))) return 'an answer to a question it asked';
  if (tools.some((t) => /ExitPlanMode/.test(t))) return 'approval of its plan';
  if (tools.length > 0) return `permission to use ${tools.join(', ')}`;
  if (s.pendingElicitations.size > 0) return 'an answer to a question from an MCP server';
  return 'a decision on a limit it reached';
}

export function threadState(id: string, src: ThreadSource, now: number): { state: ManagedThreadState; waitingOn?: string } {
  const s = src.getSession(id);
  if (!s) return { state: src.hasPendingSetup(id) ? 'starting' : 'closed' };
  if (s.status === 'error') return { state: 'failed' };
  if (s.status === 'stopped') return { state: 'closed' };
  const turn = src.turnState(id);
  if (turn.pendingPromptIds.length > 0) return { state: 'needs-you', waitingOn: waitingOn(s) };
  if (turn.midTurn) return { state: 'working' };
  let message = sent.get(id);
  if (message && landed(s.eventHistory, message.at)) {
    sent.delete(id);
    message = undefined;
  }
  // Main says 'starting' until the agent first reports, which for some
  // agents is only once a prompt reaches them: without a message on its
  // way, a thread that says it is starting is idle.
  if (src.hasPendingSetup(id) || (message && s.status === 'starting')) {
    if (message) message.busyAt = now;
    return { state: 'starting' };
  }
  if (message) {
    if (now - message.busyAt < LANDING_GRACE_MS) return { state: 'working' };
    sent.delete(id);
  }
  return { state: s.status === 'sleeping' ? 'asleep' : 'idle' };
}

const BUSY: ReadonlySet<ManagedThreadState> = new Set(['starting', 'working']);
const ENDED: ReadonlySet<ManagedThreadState> = new Set(['closed', 'failed']);

// ─── What a thread reads of another ───

/** Characters kept of one message, and of a whole transcript (newest kept). */
const MESSAGE_CHARS = 4_000;
const TRANSCRIPT_CHARS = 24_000;

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)} […]` : t;
}

/** A thread's latest `messages` messages (prompts, the agent's replies, and
 *  how turns failed), oldest first, and the files its agent changed. No
 *  tool output, no thinking, nothing from subagents. */
export function threadTranscript(events: readonly AgentEvent[], messages: number): { transcript: string; filesChanged: string[] } {
  const lines: string[] = [];
  const files: string[] = [];
  let reply = '';
  const flush = () => {
    if (reply.trim()) lines.push(`Reply: ${clip(reply, MESSAGE_CHARS)}`);
    reply = '';
  };
  for (const e of events) {
    if (subagentParent(e)) continue;
    if (e.type === 'user_message') {
      flush();
      lines.push(`Prompt: ${clip(userEventText(e), MESSAGE_CHARS)}`);
    } else if (e.type === 'assistant_text') {
      reply += (reply ? '\n' : '') + e.text;
    } else if (e.type === 'assistant_tool_use') {
      const view = toolViewOf(e);
      if (view.path && changesFiles(view, e.toolCategory)) {
        const at = files.indexOf(view.path);
        if (at >= 0) files.splice(at, 1);
        files.push(view.path);
      }
    } else if (e.type === 'result' && e.isError) {
      flush();
      lines.push(`(The turn ended with an error${e.errors?.length ? `: ${clip(e.errors.join('; '), 500)}` : '.'})`);
    } else if (e.type === 'error') {
      flush();
      lines.push(`(Error: ${clip(e.message, 500)})`);
    }
  }
  flush();
  const wanted = lines.slice(-Math.max(1, messages));
  const kept: string[] = [];
  let size = 0;
  for (let i = wanted.length - 1; i >= 0; i--) {
    if (size + wanted[i].length > TRANSCRIPT_CHARS && kept.length > 0) break;
    kept.unshift(wanted[i]);
    size += wanted[i].length + 2;
  }
  const left = lines.length - kept.length;
  if (left > 0) kept.unshift(`[${left} earlier ${left === 1 ? 'message' : 'messages'} not shown]`);
  return { transcript: kept.length > 0 ? kept.join('\n\n') : '(no messages yet)', filesChanged: files };
}

// ─── A thread's view of the others ───

/** A thread that isn't open, as the manifest has it. */
export interface StoredThread {
  repoPath: string;
  branch: string;
  displayName?: string | null;
  agentType?: string;
  lastActiveAt?: number;
}

export interface ManagedThreadsDeps {
  sessions: ThreadSource;
  /** A thread's saved details (worktreeManager.getWorktreeOrManifest). */
  stored(id: string): Promise<StoredThread | undefined>;
  /** Grove Bench's projects, for naming one. */
  projects(): Promise<readonly string[]>;
  /** Every agent, for naming one. */
  agents(): ReadonlyArray<{ id: string; displayName: string }>;
  act(action: ThreadAction): Promise<ThreadActionResult>;
  now?: () => number;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The asking thread: read at each call, for its name as it is then. */
type Manager = Readonly<{ id: string; repoPath: string; branch: string; displayName?: string | null; agentType: string }>;

const WAIT_POLL_MS = 1_000;

/** Starts each thread has under way: an agent can call thread_start several
 *  times at once, and each must count the others against the cap. */
const startsUnderWay = new Map<string, number>();

function stopped(): Error {
  return new Error('Stopped before any of them finished.');
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(stopped());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(stopped());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function nameOf(thread: { displayName?: string | null; branch?: string }, id: string): string {
  return thread.displayName?.trim() || thread.branch?.trim() || id;
}

export function threadOperationsFor(manager: Manager, deps: ManagedThreadsDeps): ThreadOperations {
  const now = deps.now ?? Date.now;
  const wait = deps.pause ?? pause;
  const src = deps.sessions;

  const agentName = (id: string | undefined) =>
    (id && deps.agents().find((a) => a.id === id)?.displayName) || id || 'Unknown agent';

  /** `id` as the tools show it, or null when there is no such thread. */
  const infoOf = async (id: string, fallback?: Partial<StoredThread>): Promise<ManagedThreadInfo | null> => {
    const s = src.getSession(id);
    const stored = await deps.stored(id).catch(() => undefined);
    const details = s ?? stored ?? (src.hasPendingSetup(id) || fallback ? { repoPath: '', branch: '', ...fallback } : null);
    if (!details) return null;
    const { state, waitingOn: on } = threadState(id, src, now());
    const startedBy = managerOf(id);
    const lastActiveAt = stored?.lastActiveAt;
    return {
      id,
      name: nameOf(details, id),
      repoPath: details.repoPath,
      branch: details.branch,
      agent: agentName(s?.agentType ?? details.agentType),
      state,
      ...(on ? { waitingOn: on } : {}),
      mine: startedBy === manager.id,
      ...(startedBy ? { startedBy } : {}),
      ...(lastActiveAt !== undefined ? { lastActiveAt } : {}),
    };
  };

  const mustExist = async (id: string): Promise<ManagedThreadInfo> => {
    const info = await infoOf(id.trim());
    if (!info) throw new Error(`There is no thread ${id.trim()}. thread_list shows the threads.`);
    return info;
  };

  /** One of this thread's own, which it may change. */
  const own = async (id: string, verb: string): Promise<ManagedThreadInfo> => {
    const info = await mustExist(id);
    if (info.id === manager.id) throw new Error(`A thread can't ${verb} itself with these tools.`);
    if (!info.mine) {
      throw new Error(`Thread ${info.id} ("${info.name}") wasn't started by this thread, so it can't ${verb} it. `
        + 'A thread can only change threads it started; the user can do it in Grove Bench.');
    }
    return info;
  };

  const run = async (action: ThreadAction): Promise<string | undefined> => {
    const result = await deps.act(action);
    if (!result.ok) throw new Error(result.error);
    return result.id;
  };

  const me = () => ({ id: manager.id, name: nameOf(manager, manager.id) });

  return {
    list: async ({ project, includeClosed, mine }) => {
      const repoPath = project?.trim() ? resolveProject(project, await deps.projects()) : null;
      const ids = new Set<string>();
      if (!mine) for (const s of src.listSessions()) ids.add(s.id);
      for (const id of threadsStartedBy(manager.id)) ids.add(id);
      ids.delete(manager.id);
      const listed: ManagedThreadInfo[] = [];
      for (const id of ids) {
        const info = await infoOf(id);
        if (!info) continue;
        if (repoPath && info.repoPath !== repoPath) continue;
        if (ENDED.has(info.state) && !(includeClosed && info.mine)) continue;
        listed.push(info);
      }
      // This thread's first, open before closed, then the most recently active.
      return listed.sort((a, b) => Number(b.mine) - Number(a.mine)
        || Number(ENDED.has(a.state)) - Number(ENDED.has(b.state))
        || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
    },

    read: async (id, { messages }) => {
      const thread = await mustExist(id);
      const count = Math.min(MANAGED_THREAD_LIMITS.readMessagesMax, Math.max(1, messages ?? MANAGED_THREAD_LIMITS.readMessagesDefault));
      const { transcript, filesChanged } = threadTranscript(src.getEventHistory(thread.id), count);
      return { thread, transcript, filesChanged } satisfies ManagedThreadReading;
    },

    wait: async (ids, { all, timeoutMs, signal }) => {
      const named = ids?.map((i) => i.trim()).filter(Boolean) ?? [];
      let targets: string[];
      if (named.length > 0) {
        for (const id of named) await mustExist(id);
        targets = [...new Set(named)];
      } else {
        const mineNow = await Promise.all(threadsStartedBy(manager.id).map((id) => infoOf(id)));
        targets = mineNow.filter((t): t is ManagedThreadInfo => !!t && BUSY.has(t.state)).map((t) => t.id);
        if (targets.length === 0) {
          return { threads: mineNow.filter((t): t is ManagedThreadInfo => !!t && !ENDED.has(t.state)), timedOut: false };
        }
      }
      const deadline = now() + timeoutMs;
      for (;;) {
        const threads = (await Promise.all(targets.map((id) => infoOf(id)))).filter((t): t is ManagedThreadInfo => !!t);
        const busy = threads.filter((t) => BUSY.has(t.state));
        // One needing the user ends the wait whatever `all` says: only the user can answer it.
        const settled = threads.some((t) => t.state === 'needs-you') || (all ? busy.length === 0 : busy.length < threads.length);
        if (settled || threads.length === 0) return { threads, timedOut: false };
        if (now() >= deadline) return { threads, timedOut: true };
        await wait(Math.min(WAIT_POLL_MS, Math.max(0, deadline - now())), signal);
      }
    },

    start: async ({ message, project, agent, model, mode, branch, projectFolder }) => {
      if (managerOf(manager.id)) {
        throw new Error('This thread was started by another thread, so it can\'t start threads of its own. Tell the thread that started it what you need instead.');
      }
      const text = message.trim();
      if (!text) throw new Error('Give the new thread a message to start on.');
      if (text.length > MANAGED_THREAD_LIMITS.messageChars) {
        throw new Error(`The message is ${text.length} characters; ${MANAGED_THREAD_LIMITS.messageChars} is the most. Put the details in a file in the project and point to it.`);
      }
      const repoPath = project?.trim() ? resolveProject(project, await deps.projects()) : manager.repoPath;
      const agents = deps.agents();
      let agentId = manager.agentType;
      if (agent?.trim()) {
        const key = agent.trim().toLowerCase();
        const found = agents.find((a) => a.id.toLowerCase() === key) ?? agents.find((a) => a.displayName.toLowerCase() === key);
        if (!found) throw new Error(`There is no agent "${agent.trim()}". The agents are: ${agents.map((a) => `${a.displayName} (${a.id})`).join(', ')}.`);
        agentId = found.id;
      }
      const open = (await Promise.all(threadsStartedBy(manager.id).map((id) => infoOf(id))))
        .filter((t): t is ManagedThreadInfo => !!t && !ENDED.has(t.state));
      // Counted and claimed with no await between, so starts made at once
      // can't all pass. (One whose thread main has just recorded may count
      // twice for a moment: that only refuses early, at the cap.)
      const underWay = startsUnderWay.get(manager.id) ?? 0;
      if (open.length + underWay >= MANAGED_THREAD_LIMITS.openPerManager) {
        throw new Error(`This thread already has ${open.length + underWay} open threads it started${underWay > 0 ? ' or is starting' : ''}, `
          + 'the most it may have at once. Close one first (thread_close).');
      }
      startsUnderWay.set(manager.id, underWay + 1);
      const sentAt = now();
      let id: string | undefined;
      try {
        id = await run({
          kind: 'start',
          managerId: manager.id,
          repoPath,
          text: `${managerNote(me(), true)}\n\n${text}`,
          agentId,
          ...(model?.trim() ? { model: model.trim() } : {}),
          ...(mode?.trim() ? { mode: mode.trim() } : {}),
          start: projectFolder ? { kind: 'folder' } : { kind: 'new', ...(branch?.trim() ? { branchName: branch.trim() } : {}) },
        });
      } finally {
        const left = (startsUnderWay.get(manager.id) ?? 1) - 1;
        if (left > 0) startsUnderWay.set(manager.id, left);
        else startsUnderWay.delete(manager.id);
      }
      if (!id) throw new Error('The window started a thread but didn\'t say which. Check with thread_list.');
      // SESSION_CREATE has recorded it already; this covers a window that didn't pass startedBy.
      if (managerOf(id) !== manager.id) recordStartedBy(id, manager.id);
      noteSent(id, sentAt);
      const info = await infoOf(id, { repoPath, branch: branch?.trim() ?? '', agentType: agentId });
      if (!info) throw new Error(`Thread ${id} started, but Grove Bench can't find it now.`);
      return info;
    },

    message: async (id, text) => {
      const thread = await own(id, 'message');
      const body = text.trim();
      if (!body) throw new Error('The message is empty.');
      if (body.length > MANAGED_THREAD_LIMITS.messageChars) {
        throw new Error(`The message is ${body.length} characters; ${MANAGED_THREAD_LIMITS.messageChars} is the most. Put the details in a file in the project and point to it.`);
      }
      if (BUSY.has(thread.state)) throw new Error(`Thread ${thread.id} is ${thread.state} on a turn. Wait for it (thread_wait), or stop the turn (thread_stop), then send.`);
      if (thread.state === 'needs-you') throw new Error(`Thread ${thread.id} is waiting on the user for ${thread.waitingOn}. The user has to answer it in Grove Bench first.`);
      if (ENDED.has(thread.state)) throw new Error(`Thread ${thread.id} is ${thread.state}, so it can't take a message. The user can open it again in Grove Bench.`);
      const sentAt = now();
      await run({ kind: 'message', id: thread.id, text: `${managerNote(me(), false)}\n\n${body}` });
      noteSent(thread.id, sentAt);
      return (await infoOf(thread.id)) ?? thread;
    },

    stop: async (id) => {
      const thread = await own(id, 'stop');
      if (!BUSY.has(thread.state)) throw new Error(`Thread ${thread.id} isn't running a turn (it is ${thread.state}).`);
      await run({ kind: 'stop', id: thread.id });
      sent.delete(thread.id);
      return (await infoOf(thread.id)) ?? thread;
    },

    close: async (id) => {
      const thread = await own(id, 'close');
      if (ENDED.has(thread.state)) throw new Error(`Thread ${thread.id} is already ${thread.state}.`);
      await run({ kind: 'close', id: thread.id });
      sent.delete(thread.id);
      return { ...((await infoOf(thread.id)) ?? thread), state: 'closed' };
    },

    sleep: async (id) => {
      const thread = await own(id, 'put to sleep');
      if (thread.state === 'asleep') throw new Error(`Thread ${thread.id} is already asleep.`);
      if (thread.state !== 'idle') throw new Error(`Only an idle thread can be put to sleep, and thread ${thread.id} is ${thread.state}.`);
      await run({ kind: 'sleep', id: thread.id });
      return (await infoOf(thread.id)) ?? thread;
    },

    delete: async (id) => {
      const thread = await own(id, 'delete');
      await run({ kind: 'delete', id: thread.id });
      sent.delete(thread.id);
      forgetManagedThread(thread.id);
    },
  };
}

/** Test hook: forget the cached list, the windows' answers and the sent
 *  messages, as at app start. */
export function resetManagedThreadsForTest(): void {
  ledger = null;
  ledgerLoaded = false;
  answers.clear();
  sent.clear();
  startsUnderWay.clear();
  windowOf = () => null;
}
