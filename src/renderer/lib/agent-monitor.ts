/**
 * The agent monitor's rows (AgentMonitorDialog.svelte): for each thread, what
 * its agent is doing, the subagents it is running and the shells it left
 * running, built from what the main window already keeps for the thread. Pure,
 * so it is tested without the stores; agentMonitor.svelte.ts reads them in.
 *
 * Subagents come from the thread's Agent calls. One whose call is still
 * pending runs in the turn: it stops only with the turn (Claude Code's
 * stopTask stops background tasks). One whose call has returned while its
 * task still runs is in the background, and Stop goes to that task. A running
 * agent task with no Agent call in the loaded messages (a workflow, a remote
 * agent, or a subagent whose call is older than the loaded history) is listed
 * from its task alone, so nothing that keeps the thread working is missing.
 */
import type { ChatMessage, ChatToolCallMessage } from '../stores/messages.svelte.js';
import type { BackgroundTask } from '../stores/backgroundTask.svelte.js';
import { AGENT_TASK_TYPES, type LiveBackgroundTask } from '../../shared/types.js';
import { toolViewOf } from '../../shared/tool-view.js';
import type { AgentSpriteState } from './agent-sprite.js';
import { agentCallInput, isAgentCall } from './message-view.js';
import { sessionSubtitle } from './session-subtitle.js';
import { triageForSprite } from './session-triage.js';
import { toolCallSummary, toolLabel } from './tool-names.js';

/** What a thread or subagent is doing now. */
export type MonitorDoing =
  | { kind: 'tool'; name: string; summary: string; seconds?: number }
  | { kind: 'thinking' }
  | { kind: 'writing' }
  | { kind: 'working' }
  | { kind: 'waiting'; text: string }
  | { kind: 'idle' };

/** A tool call, as the monitor lists it. */
export interface MonitorCall {
  toolUseId: string;
  name: string;
  summary: string;
  isError: boolean;
}

export interface MonitorSubagent {
  /** Its Agent call, or for one listed from its task alone, the task's. */
  toolUseId: string;
  /** Its Agent call is in the loaded messages, so its own thread can open. */
  hasCall: boolean;
  /** Explore, general-purpose, ...; 'subagent' when the call doesn't say;
   *  'workflow' or 'remote agent' for those tasks. */
  type: string;
  description: string;
  prompt: string;
  /** In the background: the turn isn't waiting on it, and Stop works on it alone. */
  background: boolean;
  /** Its task, for a background one: what Stop goes to. */
  taskId?: string;
  stopping: boolean;
  doing: MonitorDoing;
  /** Its finished tool calls, newest first. */
  recent: MonitorCall[];
  toolUses: number;
  /** From its task, when it has one that has reported. */
  tokens?: number;
  durationMs?: number;
  /** It has finished, and its row stays a while (keepFinished). */
  finishedAt?: number;
}

export interface MonitorShell {
  taskId: string;
  /** The Monitor tool's watch, or a background shell (a dev server, a watcher). */
  kind: 'shell' | 'monitor';
  description: string;
  /** What it runs, when the agent said and the description isn't it. */
  command?: string;
  stopping: boolean;
  finishedAt?: number;
}

export interface MonitorThread {
  id: string;
  title: string;
  /** The project's path, which groups the rows: two projects can share a name. */
  repoPath: string;
  project: string;
  branch: string;
  agent: string;
  state: AgentSpriteState;
  /** Its turn is running: Interrupt has something to stop. */
  turnRunning: boolean;
  doing: MonitorDoing;
  /** The thread's own finished tool calls (not its subagents'), newest first. */
  recent: MonitorCall[];
  /** Running subagents only. */
  subagents: MonitorSubagent[];
  shells: MonitorShell[];
  finishedAt?: number;
  /** It runs on but no longer matches the filter, and its row stays a while. */
  leftAt?: number;
}

/** Everything about one thread the monitor reads, gathered from the stores. */
export interface MonitorSource {
  id: string;
  title: string;
  repoPath: string;
  project: string;
  branch: string;
  agent: string;
  state: AgentSpriteState;
  isRunning: boolean;
  activity: { activity: 'thinking' | 'tool_starting' | 'generating' | 'idle'; toolName?: string; toolSummary?: string; elapsedSeconds?: number };
  /** What it waits for you on (the sidebar's line), when it does. */
  waiting: string | null;
  messages: readonly ChatMessage[];
  /** How long a tool call has run, in seconds (0: not known). */
  toolSeconds: (toolUseId: string) => number;
  tasks: readonly BackgroundTask[];
  /** The agent's live shells and monitors (backgroundTaskStore.runningShells). */
  shells: readonly LiveBackgroundTask[];
}

/** Finished calls kept per thread or subagent. */
export const RECENT_CALLS = 6;

const isToolCall = (m: ChatMessage): m is ChatToolCallMessage => m.kind === 'tool_call';

/** A thread's tool calls and Agent calls, by message list. The store replaces
 *  a thread's list whenever it changes (as its pendingInputByList cache
 *  relies on), so a thread that hasn't changed since the last refresh isn't
 *  walked again. */
const scans = new WeakMap<readonly ChatMessage[], { calls: ChatToolCallMessage[]; agentCalls: ChatToolCallMessage[] }>();

function scan(messages: readonly ChatMessage[]): { calls: ChatToolCallMessage[]; agentCalls: ChatToolCallMessage[] } {
  let scanned = scans.get(messages);
  if (!scanned) {
    const calls = messages.filter(isToolCall);
    scanned = { calls, agentCalls: calls.filter(isAgentCall) };
    scans.set(messages, scanned);
  }
  return scanned;
}

/** The kind of a running agent task with no Agent call to say it. */
const TASK_AGENT_TYPES: Record<string, string> = { local_workflow: 'workflow', remote_agent: 'remote agent' };

function asCall(m: ChatToolCallMessage): MonitorCall {
  return { toolUseId: m.toolUseId, name: toolLabel(m.toolName), summary: toolCallSummary(m), isError: !!m.isError };
}

/** The last finished calls under `parent` (undefined: the thread's own). */
function recentCalls(calls: readonly ChatToolCallMessage[], parent: string | undefined): MonitorCall[] {
  const out: MonitorCall[] = [];
  for (let i = calls.length - 1; i >= 0 && out.length < RECENT_CALLS; i--) {
    const c = calls[i];
    if (!c.pending && c.parentToolUseId === parent) out.push(asCall(c));
  }
  return out;
}

function threadDoing(src: MonitorSource): MonitorDoing {
  if (src.waiting) return { kind: 'waiting', text: src.waiting };
  if (!src.isRunning) return { kind: 'idle' };
  const { activity, toolName, toolSummary, elapsedSeconds } = src.activity;
  if (activity === 'tool_starting' && toolName) {
    return { kind: 'tool', name: toolLabel(toolName), summary: toolSummary ?? '', ...(elapsedSeconds ? { seconds: elapsedSeconds } : {}) };
  }
  if (activity === 'thinking') return { kind: 'thinking' };
  if (activity === 'generating') return { kind: 'writing' };
  return { kind: 'working' };
}

/** How long a task has run: what it last said, and the time since. */
function ranFor(task: BackgroundTask | undefined): { durationMs?: number } {
  if (!task?.durationMs) return {};
  return { durationMs: task.durationMs + (task.reportedAt ? Math.max(0, Date.now() - task.reportedAt) : 0) };
}

/** What a subagent's call waits for your answer on, in the thread's words. */
function askOf(call: ChatToolCallMessage): string {
  const ask = call.toolCategory === 'question'
    ? { pendingTool: 'question' }
    : { pendingTool: call.toolName, pendingToolView: call.toolView, pendingAsk: toolCallSummary(call) };
  return sessionSubtitle({ isRunning: true, activity: { activity: 'idle' }, lastText: null, firstPrompt: null, ...ask })?.text ?? 'Waiting for you';
}

function subagentOf(src: MonitorSource, calls: readonly ChatToolCallMessage[], call: ChatToolCallMessage): MonitorSubagent | null {
  const task = src.tasks.find((t) => t.toolUseId === call.toolUseId);
  const taskRunning = task?.status === 'running';
  if (!call.pending && !taskRunning) return null;
  const own = calls.filter((c) => c.parentToolUseId === call.toolUseId);
  const asks = own.find((c) => c.pending && c.awaitingPermission);
  const current = own.findLast((c) => c.pending);
  const seconds = current ? src.toolSeconds(current.toolUseId) : 0;
  const { agentType, prompt } = agentCallInput(call);
  const background = !call.pending && taskRunning;
  return {
    toolUseId: call.toolUseId,
    hasCall: true,
    type: agentType ?? 'subagent',
    description: toolViewOf(call).summary || task?.description || 'Subagent',
    prompt: prompt ?? '',
    background,
    ...(background && task ? { taskId: task.taskId } : {}),
    stopping: !!task?.stopping,
    doing: asks ? { kind: 'waiting', text: askOf(asks) } : current
      ? { kind: 'tool', name: toolLabel(current.toolName), summary: toolCallSummary(current), ...(seconds ? { seconds } : {}) }
      : { kind: 'working' },
    recent: recentCalls(own, call.toolUseId),
    toolUses: Math.max(own.length, task?.toolUses ?? 0),
    ...(task?.totalTokens ? { tokens: task.totalTokens } : {}),
    ...ranFor(task),
  };
}

/** A running agent task with no Agent call in the loaded messages, from what
 *  its task reports. Always in the background: the turn isn't waiting on it. */
function subagentFromTask(task: BackgroundTask): MonitorSubagent {
  return {
    toolUseId: task.toolUseId ?? `task:${task.taskId}`,
    hasCall: false,
    type: (task.taskType && TASK_AGENT_TYPES[task.taskType]) || 'subagent',
    description: task.description || 'Background agent',
    prompt: '',
    background: true,
    taskId: task.taskId,
    stopping: !!task.stopping,
    doing: task.lastToolName ? { kind: 'tool', name: toolLabel(task.lastToolName), summary: '' } : { kind: 'working' },
    recent: [],
    toolUses: task.toolUses,
    ...(task.totalTokens ? { tokens: task.totalTokens } : {}),
    ...ranFor(task),
  };
}

const MONITOR_TASK_TYPES = new Set(['monitor_mcp', 'monitor_ws']);

export function monitorThread(src: MonitorSource): MonitorThread {
  const { calls, agentCalls } = scan(src.messages);
  const subagents: MonitorSubagent[] = [];
  // One row per id, so a call listed twice can't give the list a duplicate key.
  const listed = new Set<string>();
  for (const call of agentCalls) {
    if (listed.has(call.toolUseId)) continue;
    const a = subagentOf(src, calls, call);
    if (!a) continue;
    listed.add(a.toolUseId);
    subagents.push(a);
  }
  for (const task of src.tasks) {
    if (task.status !== 'running' || !task.taskType || !AGENT_TASK_TYPES.has(task.taskType)) continue;
    // Its Agent call is loaded: listed above while it runs, finished otherwise.
    if (task.toolUseId && agentCalls.some((c) => c.toolUseId === task.toolUseId)) continue;
    const a = subagentFromTask(task);
    if (listed.has(a.toolUseId)) continue;
    listed.add(a.toolUseId);
    subagents.push(a);
  }
  return {
    id: src.id,
    title: src.title,
    repoPath: src.repoPath,
    project: src.project,
    branch: src.branch,
    agent: src.agent,
    state: src.state,
    turnRunning: src.isRunning,
    doing: threadDoing(src),
    recent: recentCalls(calls, undefined),
    subagents,
    shells: src.shells.map((sh) => ({
      taskId: sh.taskId,
      kind: sh.shellKind === 'monitor' || (!!sh.taskType && MONITOR_TASK_TYPES.has(sh.taskType)) ? 'monitor' : 'shell',
      description: sh.description,
      ...(sh.command && sh.command !== sh.description ? { command: sh.command } : {}),
      stopping: !!src.tasks.find((t) => t.taskId === sh.taskId)?.stopping,
    })),
  };
}

/** Something is running or waiting on the user: what the Running filter
 *  keeps. A thread the sidebar's chips count as working or needing you
 *  (starting up, installing, a background agent at work, failed) always is, so the
 *  list never leaves out one the title bar counts. */
export function isActive(t: MonitorThread): boolean {
  const triage = triageForSprite(t.state);
  return triage === 'working' || triage === 'needs-you'
    || t.turnRunning || t.doing.kind === 'waiting' || t.subagents.length > 0 || t.shells.length > 0;
}

/** How long a row that has finished, or left the filter, stays at most. */
export const FINISHED_KEEP_MS = 10_000;

/** `now` with the ones of `before` that have gone since, each after the one
 *  it came after. `last`: such a row as it is now, gone since `at`. */
function withGone<T extends { finishedAt?: number; leftAt?: number }>(before: readonly T[], now: readonly T[], key: (row: T) => string, at: number, last: (row: T, at: number) => T): T[] {
  const out = [...now];
  let place = -1;
  for (const row of before) {
    const here = out.findIndex((r) => key(r) === key(row));
    const goneAt = row.finishedAt ?? row.leftAt ?? at;
    if (here >= 0) place = here;
    else if (at - goneAt < FINISHED_KEEP_MS) out.splice(++place, 0, last(row, goneAt));
  }
  return out;
}

/**
 * The rows to draw while you are at the list: `shown`, and for a while the
 * ones of `before` (what was drawn last) that have finished or left the
 * filter, so the rest don't move up as you go to press one. `all` has each
 * thread as it is now, shown or not: one that runs on can still be stopped.
 */
export function keepFinished(before: readonly MonitorThread[], shown: readonly MonitorThread[], all: readonly MonitorThread[], at: number): MonitorThread[] {
  const drawn = new Map(before.map((t) => [t.id, t]));
  const gone = (t: MonitorThread, goneAt: number): MonitorThread => {
    const is = all.find((x) => x.id === t.id);
    if (is && isActive(is)) return { ...is, leftAt: goneAt };
    return { ...(is ?? { ...t, state: 'stopped', turnRunning: false, doing: { kind: 'idle' }, subagents: [], shells: [] }), finishedAt: goneAt };
  };
  return withGone(before, shown, (t) => t.id, at, gone).map((t) => {
    const was = drawn.get(t.id);
    if (!was) return t;
    const subagents = withGone(was.subagents, t.subagents, (a) => a.toolUseId, at, (a, finishedAt): MonitorSubagent => ({ ...a, doing: { kind: 'idle' }, finishedAt }));
    const shells = withGone(was.shells, t.shells, (sh) => sh.taskId, at, (sh, finishedAt) => ({ ...sh, finishedAt }));
    return subagents.length === t.subagents.length && shells.length === t.shells.length ? t : { ...t, subagents, shells };
  });
}

/** The text the filter box searches: names, tools, files, subagents, shells. */
export function searchText(t: MonitorThread): string {
  const doing = (d: MonitorDoing) => (d.kind === 'tool' ? `${d.name} ${d.summary}` : d.kind === 'waiting' ? d.text : '');
  return [
    t.title, t.project, t.branch, t.agent, doing(t.doing),
    ...t.subagents.flatMap((a) => [a.type, a.description, doing(a.doing)]),
    ...t.shells.map((sh) => `${sh.description} ${sh.command ?? ''}`),
  ].join('\n').toLowerCase();
}
