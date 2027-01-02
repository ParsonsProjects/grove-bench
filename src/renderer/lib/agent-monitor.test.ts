import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatToolCallMessage } from '../stores/messages.svelte.js';
import type { BackgroundTask } from '../stores/backgroundTask.svelte.js';
import { FINISHED_KEEP_MS, isActive, keepFinished, monitorThread, RECENT_CALLS, searchText, type MonitorSource, type MonitorThread } from './agent-monitor.js';

afterEach(() => { vi.useRealTimers(); });

let n = 0;
function call(toolName: string, toolInput: unknown, extra: Partial<ChatToolCallMessage> = {}): ChatToolCallMessage {
  n++;
  return { kind: 'tool_call', id: `m${n}`, uuid: `u${n}`, toolUseId: `t${n}`, toolName, toolInput, pending: false, ...extra };
}

function agentCall(toolUseId: string, pending: boolean, input = { subagent_type: 'Explore', description: 'Find the callers', prompt: 'Find every caller of setActiveTab.' }) {
  return call('Agent', input, { toolUseId, pending });
}

function task(extra: Partial<BackgroundTask>): BackgroundTask {
  return { taskId: 'task-1', description: '', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0, ...extra };
}

function source(extra: Partial<MonitorSource> = {}): MonitorSource {
  return {
    id: 's1', title: 'Sidebar revamp', repoPath: 'C:/dev/grove-bench', project: 'grove-bench', branch: 'claude/sidebar', agent: 'Claude Agent',
    state: 'working', isRunning: true, activity: { activity: 'idle' }, waiting: null,
    messages: [], toolSeconds: () => 0, tasks: [], shells: [],
    ...extra,
  };
}

describe('monitorThread: what the thread is doing', () => {
  it('names the running tool, its target and how long it has run', () => {
    const t = monitorThread(source({ activity: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test', elapsedSeconds: 14 } }));
    expect(t.doing).toEqual({ kind: 'tool', name: 'Bash', summary: 'npm test', seconds: 14 });
  });

  it('says what it waits for you on before anything else', () => {
    const t = monitorThread(source({ waiting: 'Wants to run a command', activity: { activity: 'thinking' } }));
    expect(t.doing).toEqual({ kind: 'waiting', text: 'Wants to run a command' });
  });

  it('is thinking, writing or working while the turn runs, idle once it ends', () => {
    expect(monitorThread(source({ activity: { activity: 'thinking' } })).doing.kind).toBe('thinking');
    expect(monitorThread(source({ activity: { activity: 'generating' } })).doing.kind).toBe('writing');
    expect(monitorThread(source({ activity: { activity: 'idle' } })).doing.kind).toBe('working');
    expect(monitorThread(source({ isRunning: false, state: 'ready' })).doing.kind).toBe('idle');
  });

  it("keeps the thread's own finished calls, newest first, not its subagents'", () => {
    const own = Array.from({ length: RECENT_CALLS + 2 }, (_, i) => call('Read', { file_path: `/repo/f${i}.ts` }));
    const sub = call('Grep', { pattern: 'x' }, { parentToolUseId: 'agent-1' });
    const running = call('Bash', { command: 'npm test' }, { pending: true });
    const t = monitorThread(source({ messages: [...own, sub, running] }));
    expect(t.recent).toHaveLength(RECENT_CALLS);
    expect(t.recent[0].toolUseId).toBe(own.at(-1)!.toolUseId);
    expect(t.recent.map((c) => c.toolUseId)).not.toContain(sub.toolUseId);
    expect(t.recent.map((c) => c.toolUseId)).not.toContain(running.toolUseId);
  });
});

describe('monitorThread: subagents', () => {
  it('lists a subagent the turn waits on, with the tool it is running', () => {
    const agent = agentCall('agent-1', true);
    const done = call('Glob', { pattern: '**/*.svelte' }, { parentToolUseId: 'agent-1' });
    const grep = call('Grep', { pattern: 'setActiveTab' }, { parentToolUseId: 'agent-1', pending: true });
    const t = monitorThread(source({ messages: [agent, done, grep], toolSeconds: (id) => (id === grep.toolUseId ? 3 : 0) }));
    expect(t.subagents).toHaveLength(1);
    const [a] = t.subagents;
    expect(a).toMatchObject({ toolUseId: 'agent-1', hasCall: true, type: 'Explore', description: 'Find the callers', background: false, toolUses: 2 });
    expect(a.prompt).toBe('Find every caller of setActiveTab.');
    expect(a.taskId).toBeUndefined();
    expect(a.doing).toEqual({ kind: 'tool', name: 'Grep', summary: expect.stringContaining('setActiveTab'), seconds: 3 });
    expect(a.recent.map((c) => c.toolUseId)).toEqual([done.toolUseId]);
  });

  it('marks one whose call returned while its task runs as background, with the task to stop', () => {
    const agent = agentCall('agent-2', false);
    const t = monitorThread(source({
      messages: [agent],
      tasks: [task({ taskId: 'bg-1', taskType: 'local_agent', toolUseId: 'agent-2', toolUses: 4, totalTokens: 9100, durationMs: 120_000 })],
    }));
    // Once, from its call: the task is the same subagent.
    expect(t.subagents).toHaveLength(1);
    expect(t.subagents[0]).toMatchObject({ background: true, hasCall: true, taskId: 'bg-1', toolUses: 4, tokens: 9100, durationMs: 120_000, stopping: false });
  });

  it('treats a pending call with a task as in the turn: Stop would not reach it', () => {
    const agent = agentCall('agent-3', true);
    const t = monitorThread(source({ messages: [agent], tasks: [task({ toolUseId: 'agent-3' })] }));
    expect(t.subagents[0].background).toBe(false);
    expect(t.subagents[0].taskId).toBeUndefined();
  });

  it('counts on from the time its task last said, through a long tool call', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const reported = { durationMs: 20_000, reportedAt: 1_000_000 };
    const src = source({
      messages: [agentCall('agent-2', false)],
      tasks: [task({ taskId: 'bg-1', toolUseId: 'agent-2', ...reported }), task({ taskId: 'wf', taskType: 'local_workflow', ...reported })],
    });
    expect(monitorThread(src).subagents.map((a) => a.durationMs)).toEqual([20_000, 20_000]);
    vi.advanceTimersByTime(600_000);
    expect(monitorThread(src).subagents.map((a) => a.durationMs)).toEqual([620_000, 620_000]);
  });

  it('says what a subagent waits for you on, whatever else it runs', () => {
    const asks = (extra: Partial<ChatToolCallMessage>) => monitorThread(source({
      waiting: 'Wants to run a command: npm run e2e',
      messages: [
        agentCall('agent-1', true), agentCall('agent-2', true),
        call('Bash', { command: 'npm run e2e' }, { parentToolUseId: 'agent-1', pending: true, awaitingPermission: true, ...extra }),
        call('Grep', { pattern: 'x' }, { parentToolUseId: 'agent-1', pending: true }),
        call('Read', { file_path: '/repo/a.ts' }, { parentToolUseId: 'agent-2', pending: true }),
      ],
    })).subagents.map((a) => a.doing);
    expect(asks({})).toEqual([{ kind: 'waiting', text: 'Wants to run a command: npm run e2e' }, expect.objectContaining({ kind: 'tool', name: 'Read' })]);
    expect(asks({ toolCategory: 'question', toolName: 'AskUserQuestion', toolInput: { questions: [] } })[0]).toEqual({ kind: 'waiting', text: 'Waiting for your answer' });
  });

  it('leaves out finished subagents', () => {
    const agent = agentCall('agent-4', false);
    const t = monitorThread(source({ messages: [agent], tasks: [task({ toolUseId: 'agent-4', status: 'completed' })] }));
    expect(t.subagents).toEqual([]);
  });

  it('lists a running workflow or remote agent from its task, with no thread of its own to open', () => {
    const t = monitorThread(source({
      isRunning: false,
      tasks: [
        task({ taskId: 'wf', taskType: 'local_workflow', description: 'Release checklist', lastToolName: 'Bash', toolUses: 3 }),
        task({ taskId: 'ra', taskType: 'remote_agent', description: 'Remote review' }),
        task({ taskId: 'sh', taskType: 'local_bash', description: 'npm start' }),
        task({ taskId: 'done', taskType: 'local_workflow', description: 'Finished', status: 'completed' }),
      ],
    }));
    expect(t.subagents.map((a) => [a.type, a.description, a.hasCall, a.taskId, a.background])).toEqual([
      ['workflow', 'Release checklist', false, 'wf', true],
      ['remote agent', 'Remote review', false, 'ra', true],
    ]);
    expect(t.subagents[0].doing).toEqual({ kind: 'tool', name: 'Bash', summary: '' });
    expect(isActive(t)).toBe(true);
  });

  it('lists a background subagent whose Agent call is older than the loaded history from its task', () => {
    const t = monitorThread(source({ tasks: [task({ taskId: 'old', taskType: 'local_agent', toolUseId: 'not-loaded', description: 'An older ask' })] }));
    expect(t.subagents).toHaveLength(1);
    expect(t.subagents[0]).toMatchObject({ toolUseId: 'not-loaded', hasCall: false, type: 'subagent', description: 'An older ask', taskId: 'old' });
  });

  it('lists an Agent call seen twice once', () => {
    const t = monitorThread(source({ messages: [agentCall('dup', true), agentCall('dup', true)] }));
    expect(t.subagents).toHaveLength(1);
  });

  it('shows a stop in flight', () => {
    const agent = agentCall('agent-5', false);
    const t = monitorThread(source({ messages: [agent], tasks: [task({ toolUseId: 'agent-5', stopping: true })] }));
    expect(t.subagents[0].stopping).toBe(true);
  });
});

describe('monitorThread: shells and monitors', () => {
  it("tells the Monitor tool's watch from a background shell", () => {
    const t = monitorThread(source({
      shells: [
        { taskId: 'b1', taskType: 'local_bash', description: 'npm start' },
        { taskId: 'b2', taskType: 'local_bash', shellKind: 'monitor', description: 'Watch CI', command: 'gh run watch' },
        { taskId: 'b3', taskType: 'monitor_ws', description: 'Watch the socket' },
      ],
      tasks: [task({ taskId: 'b1', stopping: true })],
    }));
    expect(t.shells).toEqual([
      { taskId: 'b1', kind: 'shell', description: 'npm start', stopping: true },
      { taskId: 'b2', kind: 'monitor', description: 'Watch CI', command: 'gh run watch', stopping: false },
      { taskId: 'b3', kind: 'monitor', description: 'Watch the socket', stopping: false },
    ]);
  });
});

describe('keepFinished', () => {
  const thread = (id: string, extra: Partial<MonitorSource> = {}) => monitorThread(source({ id, title: id, ...extra }));
  const shell = (taskId: string) => ({ taskId, description: taskId });
  const ids = (threads: MonitorThread[]) => threads.map((t) => `${t.id}${t.finishedAt ? ' finished' : ''}`);

  it('keeps a finished thread in its place, as it is now, for a while', () => {
    const before = [thread('a'), thread('b'), thread('c')];
    const now = [before[0], before[2]];
    const ready = thread('b', { isRunning: false, state: 'ready' });
    const kept = keepFinished(before, now, [...now, ready], 1000);
    expect(ids(kept)).toEqual(['a', 'b finished', 'c']);
    expect(kept[1]).toMatchObject({ state: 'ready', turnRunning: false });
    expect(ids(keepFinished(kept, now, now, 1000 + FINISHED_KEEP_MS - 1))).toEqual(['a', 'b finished', 'c']);
    expect(ids(keepFinished(kept, now, now, 1000 + FINISHED_KEEP_MS))).toEqual(['a', 'c']);
  });

  it('has one that runs again as running', () => {
    const before = [thread('a'), thread('b')];
    const ready = thread('b', { isRunning: false, state: 'ready' });
    const kept = keepFinished(before, [before[0]], [before[0], ready], 1000);
    expect(ids(kept)).toEqual(['a', 'b finished']);
    expect(ids(keepFinished(kept, before, before, 2000))).toEqual(['a', 'b']);
  });

  it('keeps one that only left the filter as running, until it finishes', () => {
    const before = [thread('a'), thread('b')];
    const kept = keepFinished(before, [before[0]], before, 1000);
    expect(ids(kept)).toEqual(['a', 'b']);
    expect(kept[1]).toMatchObject({ turnRunning: true, leftAt: 1000 });
    const ready = thread('b', { isRunning: false, state: 'ready' });
    expect(ids(keepFinished(kept, [before[0]], [before[0], ready], 2000))).toEqual(['a', 'b finished']);
    expect(ids(keepFinished(kept, [before[0]], before, 1000 + FINISHED_KEEP_MS))).toEqual(['a']);
    expect(keepFinished(kept, before, before, 2000)[1].leftAt).toBeUndefined();
  });

  it('shows one that was closed as closed, with nothing left to stop', () => {
    const before = [thread('a', { shells: [shell('sh')] }), thread('b')];
    const [a] = keepFinished(before, [before[1]], [before[1]], 1000);
    expect(a).toMatchObject({ id: 'a', state: 'stopped', turnRunning: false, doing: { kind: 'idle' }, finishedAt: 1000 });
    expect(a.shells).toEqual([expect.objectContaining({ taskId: 'sh', finishedAt: 1000 })]);
  });

  it("keeps a thread's finished subagents and shells among the ones still running", () => {
    const agents = (...pending: boolean[]) => pending.map((p, i) => agentCall(`agent-${i}`, p));
    const before = [thread('a', { messages: agents(true, true), shells: [shell('s1'), shell('s2')] })];
    const now = [thread('a', { messages: agents(false, true), shells: [shell('s2')] })];
    const [a] = keepFinished(before, now, now, 1000);
    expect(a.finishedAt).toBeUndefined();
    expect(a.subagents.map((s) => [s.toolUseId, s.finishedAt, s.doing.kind])).toEqual([['agent-0', 1000, 'idle'], ['agent-1', undefined, 'working']]);
    expect(a.shells.map((s) => [s.taskId, s.finishedAt])).toEqual([['s1', 1000], ['s2', undefined]]);
  });

  it('gives back the same rows when none has finished', () => {
    const now = [thread('a')];
    expect(keepFinished([thread('a')], now, now, 1000)[0]).toBe(now[0]);
  });
});

describe('isActive and searchText', () => {
  it('counts a thread as active whenever the title bar counts it: starting up, installing and failed too', () => {
    for (const state of ['starting', 'installing', 'working', 'permission', 'error'] as const) {
      expect(isActive(monitorThread(source({ isRunning: false, state })))).toBe(true);
    }
    for (const state of ['ready', 'sleeping', 'unread'] as const) {
      expect(isActive(monitorThread(source({ isRunning: false, state })))).toBe(false);
    }
  });

  it('counts a thread as active while its turn runs, it waits on you, or anything runs in it', () => {
    const idle = source({ isRunning: false, state: 'ready' });
    expect(isActive(monitorThread(idle))).toBe(false);
    expect(isActive(monitorThread(source()))).toBe(true);
    expect(isActive(monitorThread({ ...idle, waiting: 'Waiting for your answer' }))).toBe(true);
    expect(isActive(monitorThread({ ...idle, shells: [{ taskId: 'b1', description: 'npm start' }] }))).toBe(true);
    const bg = agentCall('agent-6', false);
    expect(isActive(monitorThread({ ...idle, messages: [bg], tasks: [task({ toolUseId: 'agent-6' })] }))).toBe(true);
  });

  it('searches names, the running tool, subagents and shells', () => {
    const agent = agentCall('agent-7', true);
    const text = searchText(monitorThread(source({
      messages: [agent] as ChatMessage[],
      activity: { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' },
      shells: [{ taskId: 'b1', description: 'npm start' }],
    })));
    for (const word of ['sidebar revamp', 'grove-bench', 'claude agent', 'npm test', 'explore', 'find the callers', 'npm start']) {
      expect(text).toContain(word);
    }
  });
});
