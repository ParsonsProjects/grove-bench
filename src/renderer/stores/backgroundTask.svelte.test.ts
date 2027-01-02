import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { backgroundTaskStore } from './backgroundTask.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

const SID = 'test-session';

beforeEach(() => {
  vi.useFakeTimers();
  backgroundTaskStore.tasksBySession = {};
  backgroundTaskStore.shellsBySession = {};
  mockGroveBench.stopBackgroundTask.mockClear();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('backgroundTaskStore', () => {
  it('start adds a running task', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research', taskType: 'explore' });
    const tasks = backgroundTaskStore.get(SID);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');
    expect(tasks[0].description).toBe('Research');
  });

  it('progress merges into an existing task', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research' });
    backgroundTaskStore.progress(SID, { type: 'task_progress', taskId: 't1', description: 'Research', summary: 'Reading docs', totalTokens: 500, toolUses: 2, durationMs: 1000 });
    const t = backgroundTaskStore.get(SID)[0];
    expect(t.summary).toBe('Reading docs');
    expect(t.totalTokens).toBe(500);
    expect(t.status).toBe('running');
    // When it said so, for what counts on from its time (agent-monitor.ts).
    expect(t.reportedAt).toBe(Date.now());
  });

  it('progress keeps the name it started with, and its step apart', () => {
    const at = (description: string) => backgroundTaskStore.progress(SID, { type: 'task_progress', taskId: 't1', description, totalTokens: 1, toolUses: 1, durationMs: 1 });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research', taskType: 'local_agent' });
    at('Running npm test');
    expect(backgroundTaskStore.get(SID)[0]).toMatchObject({ description: 'Research', step: 'Running npm test' });
    expect(backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'failed', summary: '', outputFile: '' }).text).toBe('Research');

    // Its start isn't in the loaded history: the agent's list has its name.
    backgroundTaskStore.clear(SID);
    at('Reading api.ts');
    expect(backgroundTaskStore.get(SID)[0]).toMatchObject({ description: '', step: 'Reading api.ts' });
    backgroundTaskStore.setLive(SID, [{ taskId: 't1', taskType: 'local_agent', description: 'Research' }]);
    expect(backgroundTaskStore.runningAgents(SID)[0]).toMatchObject({ description: 'Research', step: 'Reading api.ts' });
  });

  it('notify sets terminal status and returns the message label/text', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research' });
    const info = backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'completed', summary: 'Found 3 endpoints', outputFile: '' });
    expect(info).toEqual({ label: 'completed', text: 'Found 3 endpoints' });
    expect(backgroundTaskStore.get(SID)[0].status).toBe('completed');
  });

  it('notify falls back to prior description when the summary is empty', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research API' });
    const info = backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'failed', summary: '', outputFile: '' });
    expect(info).toEqual({ label: 'failed', text: 'Research API' });
  });

  it('notify auto-removes the finished task after the delay', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'Research' });
    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'completed', summary: 'done', outputFile: '' });
    expect(backgroundTaskStore.get(SID)).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(backgroundTaskStore.get(SID)).toHaveLength(0);
  });

  it('keeps a task resumed before its removal, and removes it after it ends again', () => {
    const start = { type: 'task_started', taskId: 't1', description: 'Research', taskType: 'local_agent' } as const;
    const end = { type: 'task_notification', taskId: 't1', taskStatus: 'completed', summary: 'done', outputFile: '' } as const;
    backgroundTaskStore.start(SID, start);
    backgroundTaskStore.notify(SID, end);
    vi.advanceTimersByTime(2000);
    backgroundTaskStore.start(SID, start);
    vi.advanceTimersByTime(5000);
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(true);

    backgroundTaskStore.notify(SID, end);
    vi.advanceTimersByTime(3000);
    expect(backgroundTaskStore.get(SID)).toHaveLength(0);
  });

  it('resolveStale drops running tasks once the agent is gone, keeps finished ones', () => {
    backgroundTaskStore.tasksBySession[SID] = {
      t1: { taskId: 't1', description: 'a', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 },
      t2: { taskId: 't2', description: 'b', status: 'completed', totalTokens: 10, toolUses: 1, durationMs: 5 },
    };
    backgroundTaskStore.resolveStale(SID, false);
    const tasks = backgroundTaskStore.get(SID);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].taskId).toBe('t2');
  });

  it('resolveStale is a no-op while the agent is live, between turns too', () => {
    backgroundTaskStore.tasksBySession[SID] = {
      t1: { taskId: 't1', description: 'a', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 },
    };
    backgroundTaskStore.resolveStale(SID, true);
    expect(backgroundTaskStore.get(SID)).toHaveLength(1);
  });

  it('reconcile drops running tasks the SDK no longer lists and adds unknown ones', () => {
    backgroundTaskStore.tasksBySession[SID] = {
      gone: { taskId: 'gone', description: 'killed', status: 'running', totalTokens: 0, toolUses: 0, durationMs: 0 },
      kept: { taskId: 'kept', description: 'still going', status: 'running', totalTokens: 3, toolUses: 1, durationMs: 9 },
      done: { taskId: 'done', description: 'finished', status: 'completed', totalTokens: 10, toolUses: 1, durationMs: 5 },
    };
    backgroundTaskStore.reconcile(SID, {
      type: 'background_tasks_changed',
      tasks: [
        { taskId: 'kept', description: 'still going', taskType: 'subagent' },
        { taskId: 'new', description: 'started elsewhere', taskType: 'shell' },
      ],
    });
    const ids = backgroundTaskStore.get(SID).map((t) => t.taskId).sort();
    expect(ids).toEqual(['done', 'kept', 'new']);
    const kept = backgroundTaskStore.get(SID).find((t) => t.taskId === 'kept')!;
    expect(kept.totalTokens).toBe(3); // existing progress preserved
    const added = backgroundTaskStore.get(SID).find((t) => t.taskId === 'new')!;
    expect(added.status).toBe('running');
    expect(added.taskType).toBe('shell');
  });

  it('runningAgents lists running subagents and workflows, not shells', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'agent', description: 'Explore', taskType: 'local_agent' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'flow', description: 'Spec', taskType: 'local_workflow' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'remote', description: 'Remote spec', taskType: 'remote_agent' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'shell', description: 'npm run dev', taskType: 'local_bash' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'untyped', description: 'old CLI' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'done', description: 'Review', taskType: 'local_agent' });
    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 'done', taskStatus: 'completed', summary: '', outputFile: '' });
    expect(backgroundTaskStore.runningAgents(SID).map((t) => t.taskId).sort()).toEqual(['agent', 'flow', 'remote']);
    expect(backgroundTaskStore.runningAgents('other')).toEqual([]);
  });

  it('hasRunningAgent follows the running agents, not other tasks', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'shell', description: 'npm run dev', taskType: 'local_bash' });
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(false);
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'agent', description: 'Explore', taskType: 'local_agent' });
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(true);
    expect(backgroundTaskStore.hasRunningAgent('other')).toBe(false);
    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 'agent', taskStatus: 'completed', summary: '', outputFile: '' });
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(false);
    // An empty live list, as main sends when the agent's process starts again.
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'agent2', description: 'Review', taskType: 'local_agent' });
    backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [] });
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(false);
  });

  it('keeps a task type the live list gave when task_started has none', () => {
    backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [{ taskId: 't1', description: 'Explore', taskType: 'local_agent' }] });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', toolUseId: 'tu1', description: 'Explore' });
    expect(backgroundTaskStore.get(SID)[0]).toMatchObject({ taskType: 'local_agent', toolUseId: 'tu1' });

    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't2', description: 'Review' });
    backgroundTaskStore.progress(SID, { type: 'task_progress', taskId: 't2', description: 'Review', totalTokens: 7, toolUses: 1, durationMs: 1 });
    backgroundTaskStore.reconcile(SID, {
      type: 'background_tasks_changed',
      tasks: [{ taskId: 't1', description: 'Explore', taskType: 'local_agent' }, { taskId: 't2', description: 'Review', taskType: 'local_agent' }],
    });
    expect(backgroundTaskStore.get(SID).find((t) => t.taskId === 't2')).toMatchObject({ taskType: 'local_agent', totalTokens: 7 });
  });

  it('setLive adds the tasks the loaded history never started, and keeps one the turn waits on', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'fg', description: 'npm test', taskType: 'local_bash' });
    backgroundTaskStore.progress(SID, { type: 'task_progress', taskId: 'a1', toolUseId: 'tu1', description: 'Explore', totalTokens: 7, toolUses: 1, durationMs: 1 });
    backgroundTaskStore.setLive(SID, [
      { taskId: 'a1', taskType: 'local_agent', description: 'Explore' },
      { taskId: 'a2', taskType: 'local_agent', description: 'Review' },
    ]);
    expect(backgroundTaskStore.runningAgents(SID)).toEqual([
      expect.objectContaining({ taskId: 'a1', toolUseId: 'tu1', totalTokens: 7 }),
      expect.objectContaining({ taskId: 'a2', description: 'Review', status: 'running' }),
    ]);
    expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(true);
    expect(backgroundTaskStore.get(SID).find((t) => t.taskId === 'fg')?.status).toBe('running');
  });

  it('reconcile with an empty list clears every running task', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'a' });
    backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [] });
    expect(backgroundTaskStore.get(SID)).toHaveLength(0);
  });

  it('runningShells lists the shells and monitors in the live list, not agents', () => {
    backgroundTaskStore.reconcile(SID, {
      type: 'background_tasks_changed',
      tasks: [
        { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' },
        { taskId: 'm1', taskType: 'local_bash', description: 'tail -f app.log', shellKind: 'monitor' },
        { taskId: 'm2', taskType: 'monitor_mcp', description: 'Watch deploys' },
        { taskId: 'a1', taskType: 'local_agent', description: 'Explore' },
        { taskId: 'x1', description: 'No type given' },
        // Started by one of the agent's observers, not by the agent.
        { taskId: 'o1', taskType: 'local_bash', description: 'observer watch', observerOwned: true },
      ],
    });
    expect(backgroundTaskStore.runningShells(SID).map((t) => t.taskId)).toEqual(['b1', 'm1', 'm2']);

    // The next list replaces it.
    backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [{ taskId: 'm2', taskType: 'monitor_mcp', description: 'Watch deploys' }] });
    expect(backgroundTaskStore.runningShells(SID).map((t) => t.taskId)).toEqual(['m2']);
  });

  it("runningShells leaves out a shell only task_started reported (a foreground one the turn waits on)", () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'b1', description: 'npm test', taskType: 'local_bash' });
    expect(backgroundTaskStore.runningShells(SID)).toEqual([]);
  });

  it('setLive takes main\'s copy of the list, and an empty one leaves other sessions alone', () => {
    backgroundTaskStore.setLive(SID, [{ taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' }]);
    expect(backgroundTaskStore.runningShells(SID).map((t) => t.taskId)).toEqual(['b1']);
    backgroundTaskStore.setLive(SID, []);
    expect(backgroundTaskStore.runningShells(SID)).toEqual([]);

    // Nothing to drop: the record isn't replaced, so rows reading another
    // session's shells don't run again.
    backgroundTaskStore.setLive('other', [{ taskId: 'b2', taskType: 'local_bash', description: 'npm run dev' }]);
    const record = backgroundTaskStore.shellsBySession;
    backgroundTaskStore.setLive(SID, []);
    backgroundTaskStore.clear(SID);
    expect(backgroundTaskStore.shellsBySession).toBe(record);
    backgroundTaskStore.clear('other');
  });

  it("listed leaves out a subagent the turn waits on until the agent's list holds it", () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'a1', toolUseId: 'tu1', description: 'Explore', taskType: 'local_agent', foreground: true });
    expect(backgroundTaskStore.listed(SID)).toEqual([]);
    expect(backgroundTaskStore.isRunningFor(SID, 'tu1')).toBe(true);
    backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [{ taskId: 'a1', taskType: 'local_agent', description: 'Explore' }] });
    expect(backgroundTaskStore.listed(SID).map((t) => t.taskId)).toEqual(['a1']);
  });

  describe('a subagent the turn waits on', () => {
    const start = (taskId = 'a1', toolUseId = 'tu1') =>
      backgroundTaskStore.start(SID, { type: 'task_started', taskId, toolUseId, description: 'Explore', taskType: 'local_agent', foreground: true });
    const at = (description: string, taskId = 'a1') =>
      backgroundTaskStore.progress(SID, { type: 'task_progress', taskId, toolUseId: 'tu1', description, totalTokens: 1, toolUses: 1, durationMs: 1 });
    const shell = { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' };

    it('keeps its name, and out of the background tasks, as another task starts and ends', () => {
      start();
      for (const tasks of [[shell], []]) {
        backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks });
        at('Reading api.ts');
        expect(backgroundTaskStore.get(SID).find((t) => t.taskId === 'a1')).toMatchObject({ description: 'Explore', step: 'Reading api.ts', foreground: true });
        expect(backgroundTaskStore.listed(SID).map((t) => t.taskId)).toEqual(tasks.map((t) => t.taskId));
      }
      // A new agent process has none of the last one's.
      backgroundTaskStore.reconcile(SID, { type: 'background_tasks_changed', tasks: [], restarted: true });
      expect(backgroundTaskStore.get(SID)).toEqual([]);
    });

    it('is no background agent', () => {
      start();
      expect(backgroundTaskStore.runningAgents(SID)).toEqual([]);
      expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(false);
      backgroundTaskStore.setLive(SID, [{ taskId: 'a1', taskType: 'local_agent', description: 'Explore' }]);
      expect(backgroundTaskStore.hasRunningAgent(SID)).toBe(true);
    });

    it('ends with the turn without a word of its own, and what comes late brings it back nowhere', () => {
      start();
      start('a2', 'tu2');
      backgroundTaskStore.endForeground(SID, (t) => t.toolUseId === 'tu2');
      expect(backgroundTaskStore.get(SID).map((t) => t.taskId)).toEqual(['a2']);
      expect(backgroundTaskStore.isRunningFor(SID, 'tu1')).toBe(false);
      at('Reading api.ts');
      backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 'a1', toolUseId: 'tu1', taskStatus: 'stopped', summary: '', outputFile: '' });
      expect(backgroundTaskStore.get(SID).map((t) => t.taskId)).toEqual(['a2']);
      // Resumed, it runs again.
      start();
      expect(backgroundTaskStore.isRunningFor(SID, 'tu1')).toBe(true);
    });

    it("is what reports progress with neither a start nor a place in the agent's list", () => {
      at('Reading api.ts');
      expect(backgroundTaskStore.listed(SID)).toEqual([]);
      backgroundTaskStore.setLive(SID, [{ taskId: 'a1', taskType: 'local_agent', description: 'Explore' }]);
      expect(backgroundTaskStore.listed(SID)).toMatchObject([{ taskId: 'a1', description: 'Explore' }]);
    });
  });

  it('listed leaves out a running shell the live list doesn\'t hold, as the sidebar does', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'fg', description: 'npm test', taskType: 'local_bash' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'bg', description: 'npm run dev', taskType: 'local_bash' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'x1', description: 'No type given' });
    backgroundTaskStore.reconcile(SID, {
      type: 'background_tasks_changed',
      tasks: [{ taskId: 'bg', taskType: 'local_bash', description: 'npm run dev' }, { taskId: 'a1', taskType: 'local_agent', description: 'Explore' }],
    });
    // reconcile drops fg and x1 (running, not listed); started again, as a
    // foreground task's progress would add it back.
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'fg', description: 'npm test', taskType: 'local_bash' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'x1', description: 'No type given' });
    expect(backgroundTaskStore.listed(SID).map((t) => t.taskId).sort()).toEqual(['a1', 'bg', 'x1']);

    // Finished, it shows (until it's removed) whatever the list says.
    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 'fg', taskStatus: 'completed', summary: '', outputFile: '' });
    expect(backgroundTaskStore.listed(SID).map((t) => t.taskId).sort()).toEqual(['a1', 'bg', 'fg', 'x1']);
  });

  it('drops the live list when the agent is gone or the session is cleared', () => {
    const live = { type: 'background_tasks_changed' as const, tasks: [{ taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' }] };
    backgroundTaskStore.reconcile(SID, live);
    backgroundTaskStore.resolveStale(SID, true);
    expect(backgroundTaskStore.runningShells(SID)).toHaveLength(1);
    backgroundTaskStore.resolveStale(SID, false);
    expect(backgroundTaskStore.runningShells(SID)).toEqual([]);

    backgroundTaskStore.reconcile(SID, live);
    backgroundTaskStore.clear(SID);
    expect(backgroundTaskStore.runningShells(SID)).toEqual([]);
  });

  it('stop calls the bridge and marks the task as stopping until the notification lands', async () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'a' });
    await backgroundTaskStore.stop(SID, 't1');
    expect(mockGroveBench.stopBackgroundTask).toHaveBeenCalledWith(SID, 't1');
    let t = backgroundTaskStore.get(SID)[0];
    expect(t.status).toBe('running');
    expect(t.stopping).toBe(true);

    // A second click while stopping is a no-op.
    await backgroundTaskStore.stop(SID, 't1');
    expect(mockGroveBench.stopBackgroundTask).toHaveBeenCalledTimes(1);

    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'stopped', summary: '', outputFile: '' });
    t = backgroundTaskStore.get(SID)[0];
    expect(t.status).toBe('stopped');
    expect(t.stopping).toBe(false);
  });

  it('stop ignores tasks that are not running', async () => {
    backgroundTaskStore.tasksBySession[SID] = {
      t1: { taskId: 't1', description: 'a', status: 'completed', totalTokens: 0, toolUses: 0, durationMs: 0 },
    };
    await backgroundTaskStore.stop(SID, 't1');
    await backgroundTaskStore.stop(SID, 'missing');
    expect(mockGroveBench.stopBackgroundTask).not.toHaveBeenCalled();
  });

  it('stop clears the stopping flag and rethrows when the bridge fails', async () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'a' });
    mockGroveBench.stopBackgroundTask.mockRejectedValueOnce(new Error('no handle'));
    await expect(backgroundTaskStore.stop(SID, 't1')).rejects.toThrow('no handle');
    const t = backgroundTaskStore.get(SID)[0];
    expect(t.status).toBe('running');
    expect(t.stopping).toBe(false);
  });

  describe('how a subagent ended', () => {
    type Event = Parameters<typeof backgroundTaskStore.addOlder>[1][number];
    const start = (toolUseId?: string): Event => ({ type: 'task_started', taskId: 'a1', toolUseId, description: 'Research', taskType: 'local_agent' });
    const end = (taskStatus: 'completed' | 'failed' | 'stopped', toolUseId?: string): Event =>
      ({ type: 'task_notification', taskId: 'a1', toolUseId, taskStatus, summary: '', outputFile: '' });
    const listed = (at: number | undefined, ...ids: string[]): Event =>
      ({ type: 'background_tasks_changed', tasks: ids.map((taskId) => ({ taskId, taskType: 'local_agent', description: 'Research' })), ...(at ? { at } : {}) });
    const exit: Event = { type: 'process_exit' };
    const live = (...events: Event[]) => {
      for (const e of events) {
        if (e.type === 'task_started') backgroundTaskStore.start(SID, e);
        else if (e.type === 'task_notification') backgroundTaskStore.notify(SID, e);
        else if (e.type === 'background_tasks_changed') backgroundTaskStore.reconcile(SID, e);
        else if (e.type === 'process_exit') backgroundTaskStore.resolveStale(SID, false);
      }
    };
    /** Its call returned at once, as a background one's does. */
    const ended = () => backgroundTaskStore.endOf(SID, 'tu-1', true);
    const running = () => backgroundTaskStore.isRunningFor(SID, 'tu-1');

    afterEach(() => backgroundTaskStore.destroy(SID));

    it.each([['failed', 'failed'], ['stopped', 'stopped'], ['completed', undefined]] as const)('%s: says so after its task is gone from the list', (status, shown) => {
      live(start('tu-1'), listed(1, 'a1'));
      expect(ended()).toBeUndefined();
      // Main's own, on a switch of agent, names no call.
      live(end(status));
      vi.advanceTimersByTime(5000);
      expect(ended()).toBe(shown);
    });

    it('counts one that went with its agent as stopped', () => {
      live(start('tu-1'), listed(1, 'a1'), exit);
      expect(ended()).toBe('stopped');
    });

    it('counts one as stopped when the app went without a word and the agent started again', () => {
      live(start('tu-1'), listed(1, 'a1'), { type: 'background_tasks_changed', tasks: [], restarted: true });
      expect(ended()).toBe('stopped');
    });

    it("doesn't take an empty list an older version saved, with no time, for the agent starting again", () => {
      live(start('tu-1'), listed(undefined, 'a1'), listed(undefined));
      expect(ended()).toBeUndefined();
      expect(running()).toBe(false);
    });

    it("doesn't guess for one that left the list without a word while the agent went on", () => {
      live(start('tu-1'), listed(1, 'a1'), listed(2), exit);
      expect(ended()).toBeUndefined();
    });

    it('leaves a foreground one that returned as it is when the agent exits later', () => {
      live(start('tu-1'), exit);
      expect(ended()).toBeUndefined();
      // Its call never returned.
      expect(backgroundTaskStore.endOf(SID, 'tu-1', false)).toBe('stopped');
    });

    it('runs again when resumed, also from another call, and then says how that ended', () => {
      live(start('tu-1'), listed(1, 'a1'), end('failed', 'tu-1'), listed(2));
      // The list and the start come in either order.
      live(listed(3, 'a1'), start('tu-2'));
      expect(running()).toBe(true);
      expect(ended()).toBeUndefined();
      live(end('stopped', 'tu-2'), listed(4));
      expect(running()).toBe(false);
      expect(ended()).toBe('stopped');
    });

    it('puts an older page of history before what came after it', () => {
      live(end('failed'));
      backgroundTaskStore.addOlder(SID, [start('tu-1'), listed(1, 'a1')]);
      expect(ended()).toBe('failed');

      backgroundTaskStore.destroy(SID);
      live(start('tu-2'), end('completed'));
      backgroundTaskStore.addOlder(SID, [start('tu-1'), listed(1, 'a1'), end('failed'), listed(2)]);
      expect(ended()).toBeUndefined();

      backgroundTaskStore.destroy(SID);
      live(exit);
      backgroundTaskStore.addOlder(SID, [listed(1, 'a1')]);
      backgroundTaskStore.addOlder(SID, [start('tu-1')]);
      expect(ended()).toBe('stopped');
    });

    it('knows one main says is live is running, though its start is in an older page', () => {
      backgroundTaskStore.setLive(SID, [{ taskId: 'a1', taskType: 'local_agent', description: 'Research' }]);
      backgroundTaskStore.addOlder(SID, [start('tu-1'), listed(1, 'a1')]);
      expect(running()).toBe(true);
      live(end('failed'));
      expect(running()).toBe(false);
      expect(ended()).toBe('failed');
    });

    it('knows nothing of a call that started no task', () => {
      live(exit);
      expect(backgroundTaskStore.endOf(SID, 'acp-call', false)).toBeUndefined();
    });
  });

  it('remove deletes a single task', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'a' });
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't2', description: 'b' });
    backgroundTaskStore.remove(SID, 't1');
    expect(backgroundTaskStore.get(SID).map((t) => t.taskId)).toEqual(['t2']);
  });

  it('destroy cancels pending auto-remove timers and clears state', () => {
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'a' });
    backgroundTaskStore.notify(SID, { type: 'task_notification', taskId: 't1', taskStatus: 'completed', summary: 'done', outputFile: '' });
    backgroundTaskStore.destroy(SID);
    expect(backgroundTaskStore.get(SID)).toEqual([]);
    expect(backgroundTaskStore.tasksBySession[SID]).toBeUndefined();
    // A leaked timer would remove a new task that reuses the id.
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 't1', description: 'again' });
    vi.advanceTimersByTime(3000);
    expect(backgroundTaskStore.get(SID).map((t) => t.description)).toEqual(['again']);
  });
});
