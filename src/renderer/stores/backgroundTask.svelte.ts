import { AGENT_TASK_TYPES, type AgentEvent, type LiveBackgroundTask } from '../../shared/types.js';

export interface BackgroundTask {
  taskId: string;
  /** The tool call that started it (for a subagent, its Agent call). */
  toolUseId?: string;
  /** What it is, as it started. Empty when only its progress is known. */
  description: string;
  /** What it is at now, from its latest progress. */
  step?: string;
  taskType?: string;
  summary?: string;
  lastToolName?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  /** The turn waits on it, or did until it ended. */
  foreground?: true;
  /** A stop request is in flight; cleared when the task ends or the request fails. */
  stopping?: boolean;
  totalTokens: number;
  toolUses: number;
  durationMs: number;
  /** When its progress last said so: it says nothing during a long tool call. */
  reportedAt?: number;
}

/** Auto-remove delay for finished tasks (ms). */
const AUTO_REMOVE_MS = 3000;

/** Task types that are a command left running: a background shell (a dev
 *  server, a watcher) or a monitor. The Monitor tool's watch command is a
 *  local_bash task too; monitor_mcp and monitor_ws watch an MCP server or a
 *  socket. */
const SHELL_TASK_TYPES = new Set(['local_bash', 'monitor_mcp', 'monitor_ws']);

const isShellType = (taskType: string | undefined): boolean => !!taskType && SHELL_TASK_TYPES.has(taskType);

/** No shells: one shared empty list, so a thread without any keeps the same one. */
export const NO_SHELLS: readonly LiveBackgroundTask[] = Object.freeze([]);

/** What an event says of how tasks stand. `cut`: the turn that waited on them
 *  ended. `gone`: the agent's process ended, and its tasks with it. */
type TaskNote =
  | { kind: 'start'; id: string; call?: string }
  | { kind: 'end'; id: string; call?: string; status: 'completed' | 'failed' | 'stopped' }
  | { kind: 'live'; ids: string[] }
  | { kind: 'cut'; ids: string[] }
  | { kind: 'gone' };

/** `left`: gone from the agent's list without a word of how it ended. `cut`:
 *  one the turn waited on, which went with it or with its agent. */
type TaskState = 'running' | 'completed' | 'failed' | 'stopped' | 'left' | 'cut';

interface TaskStates {
  /** The task each tool call started, or resumed. */
  taskOf: Record<string, string>;
  byTask: Record<string, TaskState>;
  /** The agent's latest list of its background tasks. */
  live: string[];
}

function taskNote(event: AgentEvent): TaskNote | null {
  switch (event.type) {
    case 'task_started':
      return { kind: 'start', id: event.taskId, call: event.toolUseId };
    case 'task_notification':
      return { kind: 'end', id: event.taskId, call: event.toolUseId, status: event.taskStatus };
    case 'background_tasks_changed':
      return event.restarted ? { kind: 'gone' } : { kind: 'live', ids: event.tasks.map((t) => t.taskId) };
    case 'process_exit':
      return { kind: 'gone' };
    default:
      return null;
  }
}

function applyNote(s: TaskStates, note: TaskNote): void {
  switch (note.kind) {
    case 'start':
    case 'end':
      if (note.call) s.taskOf[note.call] = note.id;
      s.byTask[note.id] = note.kind === 'start' ? 'running' : note.status;
      break;
    case 'live':
      for (const id of s.live) if (s.byTask[id] === 'running' && !note.ids.includes(id)) s.byTask[id] = 'left';
      // Not one that ended: the list can be from just before.
      for (const id of note.ids) if (!s.byTask[id] || s.byTask[id] === 'left') s.byTask[id] = 'running';
      s.live = note.ids;
      break;
    case 'cut':
      for (const id of note.ids) s.byTask[id] = 'cut';
      break;
    case 'gone':
      for (const [id, state] of Object.entries(s.byTask)) if (state === 'running') s.byTask[id] = s.live.includes(id) ? 'stopped' : 'cut';
      s.live = [];
  }
}

/** How a thread's tasks ended, by the history loaded so far. Kept after they
 *  leave the list of tasks, for the lines of the calls that started them. */
class TaskLog {
  private notes: TaskNote[] = [];
  states = $state<TaskStates>({ taskOf: {}, byTask: {}, live: [] });

  add(note: TaskNote): void {
    this.notes.push(note);
    applyNote(this.states, note);
  }

  /** Notes from before all the others: what came later still counts. */
  prepend(older: TaskNote[]): void {
    if (older.length === 0) return;
    this.notes = [...older, ...this.notes];
    const states: TaskStates = { taskOf: {}, byTask: {}, live: [] };
    for (const note of this.notes) applyNote(states, note);
    this.states = states;
  }
}

/**
 * Tracks Task-tool background work per session. Owns only task state; the
 * system messages announcing task lifecycle are pushed by MessageStore, which
 * is the single owner of the message list.
 */
class BackgroundTaskStore {
  tasksBySession = $state<Record<string, Record<string, BackgroundTask>>>({});

  /** The shells and monitors in the agent's latest list of its live
   *  background tasks, per session (background_tasks_changed, or main's copy
   *  after a replay: setLive). Unlike tasksBySession it holds no foreground
   *  task (one the turn waits on), nor one an observer of the agent's
   *  started. Each list is set only when the agent's set changes, so a row
   *  that reads it runs again only then, not on every progress update. */
  shellsBySession = $state<Record<string, readonly LiveBackgroundTask[]>>({});

  private logs = $state<Record<string, TaskLog>>({});

  /** Pending auto-remove timers per session, by task, so they can be
   *  cancelled on destroy, and when a finished task is resumed. */
  private timers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();

  /** The threads with a background agent running, as one string: each
   *  progress update replaces a thread's tasks, and this way what reads
   *  hasRunningAgent (the sidebar's counts) only runs again when the set
   *  itself changes. */
  private agentThreadKey = $derived.by(() =>
    Object.keys(this.tasksBySession).filter((id) => this.runningAgents(id).length > 0).sort().join('\n'));
  private agentThreads = $derived(new Set(this.agentThreadKey ? this.agentThreadKey.split('\n') : []));

  get(sessionId: string): BackgroundTask[] {
    return Object.values(this.tasksBySession[sessionId] ?? {});
  }

  /** Whether the task a tool call started is still running: a background
   *  subagent works on after its Agent call has returned, and again when
   *  another call resumes it. */
  isRunningFor(sessionId: string, toolUseId: string): boolean {
    if (this.get(sessionId).some((t) => t.toolUseId === toolUseId && t.status === 'running')) return true;
    const states = this.logs[sessionId]?.states;
    const id = states?.taskOf[toolUseId];
    if (!states || !id) return false;
    return this.tasksBySession[sessionId]?.[id]?.status === 'running' || (states.byTask[id] === 'running' && states.live.includes(id));
  }

  /** How the task a tool call started ended, unless it finished as it should
   *  or nothing says. One that went with its agent was stopped. `returned`:
   *  the call has its result, so a task the turn waited on had finished. */
  endOf(sessionId: string, toolUseId: string, returned: boolean): 'failed' | 'stopped' | undefined {
    const states = this.logs[sessionId]?.states;
    const state = states?.byTask[states.taskOf[toolUseId] ?? ''];
    if (state === 'cut') return returned ? undefined : 'stopped';
    return state === 'failed' || state === 'stopped' ? state : undefined;
  }

  /** Take in an older page of history: which calls started which tasks,
   *  and how those ended, unless a later event already said. */
  addOlder(sessionId: string, events: readonly AgentEvent[]): void {
    this.log(sessionId).prepend(events.flatMap((e) => taskNote(e) ?? []));
  }

  private log(sessionId: string): TaskLog {
    return this.logs[sessionId] ??= new TaskLog();
  }

  private note(sessionId: string, event: AgentEvent): void {
    const note = taskNote(event);
    if (note) this.log(sessionId).add(note);
  }

  /** Whether the turn waits on this task, or did until it ended. So it does
   *  on one nothing was said of: its start is older than the loaded history,
   *  and it isn't in the agent's list. */
  isForeground(sessionId: string, taskId: string): boolean {
    const state = this.logs[sessionId]?.states.byTask[taskId];
    return state === undefined || state === 'cut' || !!this.tasksBySession[sessionId]?.[taskId]?.foreground;
  }

  /** The background agents still running: subagents and workflows that work
   *  on after the turn that started them ended, not those the turn waits on. The thread counts as working
   *  while there are any and its agent is up (see thread-working.ts). */
  runningAgents(sessionId: string): BackgroundTask[] {
    return this.get(sessionId).filter((t) => t.status === 'running' && !t.foreground && !!t.taskType && AGENT_TASK_TYPES.has(t.taskType));
  }

  /** Whether the thread has a background agent running (see runningAgents). */
  hasRunningAgent(sessionId: string): boolean {
    return this.agentThreads.has(sessionId);
  }

  /** The background shells and monitors the agent says are running (see
   *  shellsBySession). The sidebar reads them through backgroundShells
   *  (lib/background-shells.ts), which counts them only while the agent is up. */
  runningShells(sessionId: string): readonly LiveBackgroundTask[] {
    return this.shellsBySession[sessionId] ?? NO_SHELLS;
  }

  /** The tasks the status bar lists as background tasks: every one but those
   *  the turn waits on, and a running shell or monitor the agent's live list
   *  doesn't hold, which is a foreground one too (or an observer's), so it
   *  agrees with the sidebar. */
  listed(sessionId: string): BackgroundTask[] {
    const shells = this.runningShells(sessionId);
    return this.get(sessionId).filter((t) => !t.foreground && (
      t.status !== 'running' || !isShellType(t.taskType) || shells.some((s) => s.taskId === t.taskId)));
  }

  /** Take the agent's live list of its background tasks (replace semantics):
   *  from background_tasks_changed, or the copy main sends with a history
   *  page, which may not reach back to the event that listed them. */
  setLive(sessionId: string, tasks: readonly LiveBackgroundTask[]): void {
    this.log(sessionId).add({ kind: 'live', ids: tasks.map((t) => t.taskId) });
    if (tasks.length > 0) this.tasksBySession[sessionId] = this.withLive(this.tasksBySession[sessionId] ?? {}, tasks);
    this.setShells(sessionId, tasks);
  }

  /** `tasks` with the ones in the agent's live list that it doesn't have yet,
   *  and the names and types only that list gives. None of them is one the
   *  turn waits on (any more). */
  private withLive(tasks: Record<string, BackgroundTask>, live: readonly LiveBackgroundTask[]): Record<string, BackgroundTask> {
    const next = { ...tasks };
    for (const { taskId, description, taskType } of live) {
      const task = next[taskId];
      if (!task) next[taskId] = { taskId, description, taskType, status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 };
      else if (!task.taskType || !task.description || task.foreground) next[taskId] = { ...task, foreground: undefined, taskType: task.taskType ?? taskType, description: task.description || description };
    }
    return next;
  }

  private setShells(sessionId: string, tasks: readonly LiveBackgroundTask[]): void {
    const shells = tasks.filter((t) => isShellType(t.taskType) && !t.observerOwned);
    if (shells.length === 0) this.dropShells(sessionId);
    else this.shellsBySession[sessionId] = shells;
  }

  /** Forget the session's shells, replacing the record only when it has some,
   *  so every other row that reads it doesn't run again for nothing. */
  private dropShells(sessionId: string): void {
    if (!(sessionId in this.shellsBySession)) return;
    const { [sessionId]: _gone, ...rest } = this.shellsBySession;
    this.shellsBySession = rest;
  }

  /** Remove a completed/failed/stopped background task from the list */
  remove(sessionId: string, taskId: string): void {
    const tasks = this.tasksBySession[sessionId];
    if (!tasks?.[taskId]) return;
    const { [taskId]: _, ...rest } = tasks;
    this.tasksBySession[sessionId] = rest;
  }

  start(sessionId: string, event: Extract<AgentEvent, { type: 'task_started' }>): void {
    // A resumed task keeps its id: the removal its last end set isn't for it.
    this.cancelRemoval(sessionId, event.taskId);
    this.note(sessionId, event);
    const tasks = this.tasksBySession[sessionId] ?? {};
    tasks[event.taskId] = {
      taskId: event.taskId,
      toolUseId: event.toolUseId,
      description: event.description,
      // The live list can come first, and may be the one that has the type.
      taskType: event.taskType ?? tasks[event.taskId]?.taskType,
      status: 'running',
      ...(event.foreground ? { foreground: true } : {}),
      totalTokens: 0,
      toolUses: 0,
      durationMs: 0,
    };
    this.tasksBySession[sessionId] = { ...tasks };
  }

  /**
   * Ask the main process to stop one running task. The task stays listed as
   * running (with `stopping` set) until the SDK's task_notification arrives.
   * Rethrows so the caller can surface the failure.
   */
  async stop(sessionId: string, taskId: string): Promise<void> {
    const task = this.tasksBySession[sessionId]?.[taskId];
    if (!task || task.status !== 'running' || task.stopping) return;
    this.setStopping(sessionId, taskId, true);
    try {
      await window.groveBench.stopBackgroundTask(sessionId, taskId);
    } catch (err) {
      this.setStopping(sessionId, taskId, false);
      throw err;
    }
  }

  private setStopping(sessionId: string, taskId: string, stopping: boolean): void {
    const tasks = this.tasksBySession[sessionId];
    const task = tasks?.[taskId];
    if (!task) return;
    this.tasksBySession[sessionId] = { ...tasks, [taskId]: { ...task, stopping } };
  }

  /**
   * Apply the SDK's authoritative live-task list (replace semantics): running
   * tasks it no longer lists are dropped, unknown ones it lists are added.
   * It never lists those the turn waits on: they end with it (endForeground).
   * Finished tasks are left alone; their auto-remove timer handles them.
   */
  reconcile(sessionId: string, event: Extract<AgentEvent, { type: 'background_tasks_changed' }>): void {
    const tasks = this.tasksBySession[sessionId] ?? {};
    const live = new Set(event.tasks.map((t) => t.taskId));
    const kept = Object.fromEntries(Object.entries(tasks).filter(([id, task]) => task.status !== 'running' || live.has(id) || (task.foreground && !event.restarted)));
    this.tasksBySession[sessionId] = this.withLive(kept, event.tasks);
    this.note(sessionId, event);
    this.setShells(sessionId, event.tasks);
  }

  /** The turn ended, and the tasks it waited on with it, whether or not the
   *  agent says so. `spare`: those a background subagent waits on, which
   *  works on after the turn. */
  endForeground(sessionId: string, spare: (task: BackgroundTask) => boolean): void {
    const tasks = this.tasksBySession[sessionId] ?? {};
    const ended = Object.values(tasks).filter((t) => t.foreground && t.status === 'running' && !spare(t));
    if (ended.length === 0) return;
    const ids = ended.map((t) => t.taskId);
    this.log(sessionId).add({ kind: 'cut', ids });
    this.tasksBySession[sessionId] = Object.fromEntries(Object.entries(tasks).filter(([id]) => !ids.includes(id)));
  }

  progress(sessionId: string, event: Extract<AgentEvent, { type: 'task_progress' }>): void {
    const tasks = this.tasksBySession[sessionId] ?? {};
    const existing = tasks[event.taskId];
    // Late, from one that went with its turn.
    if (!existing && this.logs[sessionId]?.states.byTask[event.taskId] === 'cut') return;
    tasks[event.taskId] = {
      // Its start isn't in the loaded history. One in the background is in
      // the agent's list, which has its name: the turn waits on any other.
      ...(existing ?? { taskId: event.taskId, status: 'running', foreground: true }),
      toolUseId: event.toolUseId ?? existing?.toolUseId,
      // Its progress says what it is at, not what it is.
      description: existing?.description ?? '',
      step: event.description === existing?.description ? undefined : event.description,
      summary: event.summary,
      lastToolName: event.lastToolName,
      totalTokens: event.totalTokens,
      toolUses: event.toolUses,
      durationMs: event.durationMs,
      reportedAt: Date.now(),
    };
    this.tasksBySession[sessionId] = { ...tasks };
  }

  /**
   * Apply a terminal notification and schedule the finished task's auto-removal.
   * Returns the label + text for the system message MessageStore should push
   * (no text when nothing names the task).
   */
  notify(
    sessionId: string,
    event: Extract<AgentEvent, { type: 'task_notification' }>,
  ): { label: 'completed' | 'failed' | 'stopped'; text: string } {
    this.note(sessionId, event);
    const tasks = this.tasksBySession[sessionId] ?? {};
    const prev = tasks[event.taskId];
    const label = event.taskStatus === 'completed' ? 'completed' : event.taskStatus === 'failed' ? 'failed' : 'stopped';
    const text = event.summary || prev?.description || '';
    // It has left the list already, or was never in it.
    if (!prev) return { label, text };
    tasks[event.taskId] = {
      ...prev,
      status: event.taskStatus,
      stopping: false,
      summary: event.summary,
      totalTokens: event.totalTokens ?? prev.totalTokens,
      toolUses: event.toolUses ?? prev.toolUses,
      durationMs: event.durationMs ?? prev.durationMs,
    };
    this.tasksBySession[sessionId] = { ...tasks };

    // Auto-remove finished tasks after a short delay
    const taskId = event.taskId;
    this.cancelRemoval(sessionId, taskId);
    let timers = this.timers.get(sessionId);
    if (!timers) { timers = new Map(); this.timers.set(sessionId, timers); }
    timers.set(taskId, setTimeout(() => {
      timers.delete(taskId);
      this.remove(sessionId, taskId);
    }, AUTO_REMOVE_MS));

    return { label, text };
  }

  private cancelRemoval(sessionId: string, taskId: string): void {
    const timers = this.timers.get(sessionId);
    clearTimeout(timers?.get(taskId));
    timers?.delete(taskId);
  }

  /**
   * Remove tasks still marked 'running' once the agent process is gone (exit
   * or history replay of a dead session): `agentLive` false. Not called on a
   * plain turn result: background tasks legitimately outlive the turn that
   * started them, and an interrupt spares them (perTaskStopAffordance), so
   * they must stay listed while the agent is up.
   */
  resolveStale(sessionId: string, agentLive: boolean): void {
    if (agentLive) return;
    this.log(sessionId).add({ kind: 'gone' });
    this.dropShells(sessionId);
    const tasks = this.tasksBySession[sessionId];
    if (!tasks) return;
    const remaining: Record<string, BackgroundTask> = {};
    let changed = false;
    for (const [id, task] of Object.entries(tasks)) {
      if (task.status === 'running') {
        changed = true; // drop stale running tasks
      } else {
        remaining[id] = task;
      }
    }
    if (changed) {
      this.tasksBySession[sessionId] = Object.keys(remaining).length > 0 ? remaining : {};
    }
  }

  /** Clear task state for a session that stays alive (e.g. history replay). */
  clear(sessionId: string): void {
    const { [sessionId]: _drop, ...rest } = this.tasksBySession;
    this.tasksBySession = rest;
    delete this.logs[sessionId];
    this.dropShells(sessionId);
  }

  /** Cancel pending timers and drop all state for a destroyed session. */
  destroy(sessionId: string): void {
    const timers = this.timers.get(sessionId);
    if (timers) {
      for (const t of timers.values()) clearTimeout(t);
      this.timers.delete(sessionId);
    }
    this.clear(sessionId);
  }
}

export const backgroundTaskStore = new BackgroundTaskStore();
