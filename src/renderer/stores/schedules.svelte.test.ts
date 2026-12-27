import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { SkillSchedule } from '../../shared/skill-schedules.js';
import { FOLLOW_UP_ENDED_BEFORE_START, type FollowUp } from '../../shared/follow-ups.js';

const startThreadFor = vi.hoisted(() => vi.fn());
/** The follow-ups you have in hand: a draft open on one, or its thread starting. */
const inHand = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('./draft.svelte.js', () => ({ draftStore: { startThreadFor, followUpsInHand: () => inHand.ids }, THREAD_CLOSED_WHILE_STARTING: 'closed while it started' }));

import { schedulesStore } from './schedules.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { usageStore } from './usage.svelte.js';
import { messageStore } from './messages.svelte.js';
import { followUpsStore } from './followUps.svelte.js';
import { automationGate } from './automationGate.svelte.js';

const schedule = (over: Partial<SkillSchedule> = {}): SkillSchedule => ({
  id: 's1',
  repoPath: '/repo',
  agentId: 'gemini-cli',
  skill: 'work-linear-issue',
  note: 'Take the top agent-ready issue.',
  start: 'new',
  permissionMode: 'plan',
  timing: { kind: 'every', hours: 2 },
  maxOpen: 1,
  paused: false,
  scheduledFrom: 0,
  checkedThrough: 0,
  sessionIds: [],
  ...over,
});

const thread = (id: string, status: 'running' | 'stopped') =>
  ({ id, branch: 'b', repoPath: '/repo', status, createdAt: 0 }) as (typeof sessionStore.sessions)[number];

/** Settings as they load, for each test to start from: CI shuffles them. */
const settings = settingsStore.current;

beforeEach(() => {
  vi.clearAllMocks();
  // Also drops an answer an earlier test queued and never used.
  startThreadFor.mockReset();
  settingsStore.current = settings;
  agentsStore.list = [];
  agentsStore.loaded = false;
  followUpsStore.list = [];
  schedulesStore.stopForTests();
  sessionStore.repos = ['/repo'];
  sessionStore.sessions = [];
  sessionStore.deferredResume = {};
  sessionStore.error = null;
  schedulesStore.list = [];
  schedulesStore.starting = {};
  startThreadFor.mockResolvedValue({ id: 'new1' });
  mockGroveBench.recordSkillScheduleRun.mockImplementation(async (id: string, outcome: object) => ({ ...schedule({ id }), lastOutcome: { at: 1, ...outcome } }));
});

describe('schedulesStore.runSkill', () => {
  it("runs a skill once in a thread that opens, on its agent and model only", async () => {
    expect(await schedulesStore.runSkill({
      repoPath: '/repo', agentId: 'claude-code', model: 'opus', skill: 'triage', note: '', start: 'new', permissionMode: '',
    })).toBe(true);
    expect(startThreadFor).toHaveBeenCalledWith({
      repoPath: '/repo',
      text: 'Use the `triage` skill.',
      agentId: 'claude-code',
      model: 'opus',
      start: { kind: 'new', branchName: '', baseBranch: '' },
      focus: true,
      strictAgent: true,
      quiet: true,
    });
    expect(mockGroveBench.recordSkillScheduleRun).not.toHaveBeenCalled();
  });

  it('says why it did not start, naming the skill', async () => {
    startThreadFor.mockResolvedValue({ error: 'its agent is turned off or was removed' });
    expect(await schedulesStore.runSkill({
      repoPath: '/repo', agentId: 'gone', skill: 'triage', note: '', start: 'folder', permissionMode: '',
    })).toBe(false);
    expect(sessionStore.error).toBe(`Skill "triage" didn't start a thread: its agent is turned off or was removed.`);
  });
});

describe('schedulesStore.run', () => {
  it('runs now in a thread that opens, with its mode and note, and notes it', async () => {
    expect(await schedulesStore.run(schedule())).toBe(true);
    expect(startThreadFor).toHaveBeenCalledWith({
      repoPath: '/repo',
      text: 'Use the `work-linear-issue` skill for this task.\n\nTake the top agent-ready issue.',
      agentId: 'gemini-cli',
      start: { kind: 'new', branchName: '', baseBranch: '' },
      controls: { permissionMode: 'plan' },
      focus: true,
      strictAgent: true,
      quiet: true,
    });
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { sessionId: 'new1' });
  });

  it('starts a scheduled run without taking the screen', async () => {
    await schedulesStore.run(schedule({ start: 'folder', permissionMode: '' }), { scheduled: true });
    const setup = startThreadFor.mock.calls[0][0];
    expect(setup).toMatchObject({ start: { kind: 'folder' }, focus: false });
    expect(setup).not.toHaveProperty('controls');
  });

  it('skips a scheduled run while its threads are still open, but not Run now', async () => {
    sessionStore.sessions = [thread('old', 'running')];
    const capped = schedule({ sessionIds: ['old'] });
    expect(await schedulesStore.run(capped, { scheduled: true })).toBe(false);
    expect(startThreadFor).not.toHaveBeenCalled();
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: '1 thread from it is still open' });
    expect(sessionStore.error).toBeNull();

    expect(await schedulesStore.run(capped)).toBe(true);
  });

  it("skips a removed project's scheduled run quietly", async () => {
    sessionStore.repos = [];
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(startThreadFor).not.toHaveBeenCalled();
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'its project was removed' });
    expect(sessionStore.error).toBeNull();
  });

  it('counts a thread waiting to reconnect after a restart or wake, not a closed one', async () => {
    sessionStore.sessions = [thread('waiting', 'stopped'), thread('closed', 'stopped')];
    sessionStore.deferResume('waiting');
    expect(schedulesStore.openThreads(schedule({ sessionIds: ['waiting', 'closed'] }))).toBe(1);
    expect(await schedulesStore.run(schedule({ sessionIds: ['waiting'] }), { scheduled: true })).toBe(false);
    expect(await schedulesStore.run(schedule({ sessionIds: ['closed'] }), { scheduled: true })).toBe(true);
  });

  it('notes why a thread did not start, and says so with the skill named', async () => {
    startThreadFor.mockResolvedValue({ error: "Branch 'x' already exists." });
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { error: "Branch 'x' already exists." });
    expect(sessionStore.error).toBe(`Scheduled skill "work-linear-issue" didn't start a thread: Branch 'x' already exists.`);
  });

  it('notes a start that threw rather than lose the run', async () => {
    startThreadFor.mockRejectedValue(new Error('IPC gone'));
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { error: 'IPC gone' });
    expect(schedulesStore.starting).toEqual({});
  });

  it('notes a scheduled run that came while Run now was starting', async () => {
    schedulesStore.starting = { s1: 'hand' };
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'a run by hand was starting' });
    mockGroveBench.recordSkillScheduleRun.mockClear();
    expect(await schedulesStore.run(schedule())).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).not.toHaveBeenCalled();
  });

  it('says so when the last scheduled run is still starting, not that one was run by hand', async () => {
    schedulesStore.starting = { s1: 'schedule' };
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'the last run was still starting' });
  });

  it('marks who started a run while it starts', async () => {
    let finish!: (r: { id: string }) => void;
    startThreadFor.mockReturnValue(new Promise((r) => { finish = r; }));
    const running = schedulesStore.run(schedule(), { scheduled: true });
    await vi.waitFor(() => expect(schedulesStore.starting).toEqual({ s1: 'schedule' }));
    finish({ id: 'new1' });
    await running;
    expect(schedulesStore.starting).toEqual({});
  });
});

describe('the automation gate', () => {
  const onPlan = (utilization: number) => ({
    available: true, fetchedAt: Date.now(), windows: [{ id: 'five_hour', label: '5-hour', utilization, resetsAt: Math.floor(Date.now() / 1000) + 3600 }],
  });

  beforeEach(() => {
    agentsStore.list = [
      { id: 'claude-code', displayName: 'Claude Code', capabilities: { usage: true }, isDefault: true },
      { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} },
    ] as typeof agentsStore.list;
    agentsStore.loaded = true;
    usageStore.reset();
    settingsStore.current = { ...settingsStore.current, automationsPaused: false, maxAutomationThreads: 2, automationFiveHourPercent: 60 };
  });

  it('holds a scheduled run while paused, noting why, but not Run now', async () => {
    settingsStore.current = { ...settingsStore.current, automationsPaused: true };
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(false);
    expect(startThreadFor).not.toHaveBeenCalled();
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'automations are paused' });
    expect(sessionStore.error).toBeNull();
    expect(await schedulesStore.run(schedule())).toBe(true);
  });

  it("counts every schedule's running threads against the cap, not finished or closed ones", async () => {
    sessionStore.sessions = [thread('a', 'running'), thread('b', 'running'), thread('c', 'stopped')];
    messageStore.isRunning = { a: true, b: true };
    schedulesStore.list = [schedule({ id: 'x', sessionIds: ['a'] }), schedule({ id: 'y', sessionIds: ['b', 'c'] })];
    expect(await schedulesStore.run(schedule({ id: 'z', maxOpen: 5 }), { scheduled: true })).toBe(false);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('z', { skipped: '2 automation threads are running, the most at once' });

    messageStore.isRunning = { a: true };
    expect(await schedulesStore.run(schedule({ id: 'z', maxOpen: 5 }), { scheduled: true })).toBe(true);
    messageStore.isRunning = {};
  });

  it("holds a run on an account near its plan limit, and only that account's", async () => {
    usageStore.byProvider = { 'claude-code': onPlan(0.65) };
    expect(await schedulesStore.run(schedule({ agentId: 'claude-code' }), { scheduled: true })).toBe(false);
    const skipped = (mockGroveBench.recordSkillScheduleRun.mock.calls[0][1] as { skipped: string }).skipped;
    expect(skipped).toMatch(/^the 5-hour plan window is at 65%, and automatic work stops at 60% \(it resets /);
    // Gemini reports no plan: nothing to hold it for.
    expect(await schedulesStore.run(schedule({ agentId: 'gemini-cli' }), { scheduled: true })).toBe(true);
  });

  it("doesn't wait for fresh figures from a thread that waits on you, which brings none", async () => {
    const stale = { ...onPlan(0.1), fetchedAt: Date.now() - 60 * 60_000 };
    usageStore.byProvider = { 'claude-code': stale };
    const asking = { ...thread('a', 'running'), agentType: 'claude-code' };
    sessionStore.sessions = [asking];
    mockGroveBench.recordSkillScheduleRun.mockResolvedValue(schedule({ agentId: 'claude-code', sessionIds: ['a'] }));
    const first = schedule({ id: 'x', agentId: 'claude-code', sessionIds: ['a'], maxOpen: 5 });
    schedulesStore.list = [first];
    // a is in a turn: the next waits for the fresh figures it brings.
    messageStore.isRunning = { a: true };
    expect(await schedulesStore.run(first, { scheduled: true })).toBe(false);
    // a waits on you: no turn, no figures, so one more may start.
    messageStore.isRunning = {};
    messageStore.messagesBySession = { a: [{ kind: 'permission', id: 'p', requestId: 'r', toolName: 'Bash', toolInput: {}, toolUseId: 't', resolved: false }] as never };
    expect(await schedulesStore.run(first, { scheduled: true })).toBe(true);
    messageStore.messagesBySession = {};
  });

  it('reads the saved figures when none are here yet', async () => {
    mockGroveBench.getCachedUsage.mockResolvedValueOnce(onPlan(0.9));
    expect(await schedulesStore.run(schedule({ agentId: 'claude-code' }), { scheduled: true })).toBe(false);
    expect(mockGroveBench.getCachedUsage).toHaveBeenCalledWith('claude-code');
  });
});

describe('follow-up automations', () => {
  const onFollowUps = (over: Partial<SkillSchedule> = {}) =>
    schedule({ id: 'auto', trigger: { kind: 'followUp', priority: 'normal' }, scheduledFrom: 100, maxOpen: 2, ...over });
  const followUp = (id: string, over: Partial<FollowUp> = {}): FollowUp =>
    ({ id, repoPath: '/repo', title: `Fix ${id}`, details: '', createdAt: 200, ...over });

  beforeEach(() => {
    agentsStore.list = [{ id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} }] as typeof agentsStore.list;
    agentsStore.loaded = true;
    settingsStore.current = { ...settingsStore.current, automationsPaused: false, maxAutomationThreads: 0 };
    schedulesStore.stopForTests();
    schedulesStore.restored = true;
    followUpsStore.ready = true;
    let n = 0;
    startThreadFor.mockImplementation(async () => ({ id: `t${++n}` }));
    mockGroveBench.recordSkillScheduleRun.mockImplementation(async (id: string, outcome: { sessionId?: string }) => {
      const s = schedulesStore.list.find((x) => x.id === id)!;
      return { ...s, sessionIds: outcome.sessionId ? [...s.sessionIds, outcome.sessionId] : s.sessionIds };
    });
  });

  afterEach(() => {
    followUpsStore.list = [];
    sessionStore.sessions = [];
    settingsStore.current = { ...settingsStore.current, automationsPaused: false, maxAutomationThreads: 2 };
    schedulesStore.stopForTests();
  });

  it('starts each waiting follow-up as its own run, with the follow-up as the task, up to its open-thread cap', async () => {
    schedulesStore.list = [onFollowUps()];
    followUpsStore.list = [followUp('a'), followUp('b', { priority: 'high' }), followUp('c')];
    // The threads it starts are open, so they count against maxOpen.
    startThreadFor.mockImplementation(async () => {
      const id = `t${sessionStore.sessions.length + 1}`;
      sessionStore.sessions = [...sessionStore.sessions, thread(id, 'running')];
      return { id };
    });
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(2);
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ followUpId: 'b', byAutomation: true, focus: false, agentId: 'gemini-cli' });
    expect(startThreadFor.mock.calls[0][0].text).toContain('Fix b');
    expect(startThreadFor.mock.calls[1][0]).toMatchObject({ followUpId: 'a' });
    expect(schedulesStore.waiting).toEqual({ auto: '2 threads from it are still open' });
  });

  it("isn't held, and doesn't start it again, when you close its thread as it starts", async () => {
    const setError = vi.spyOn(sessionStore, 'setError');
    schedulesStore.list = [onFollowUps({ maxOpen: 10 })];
    followUpsStore.list = [followUp('a'), followUp('b')];
    startThreadFor.mockResolvedValueOnce({ error: 'closed while it started' }).mockResolvedValue({ id: 't1' });
    await schedulesStore.runFollowUps();
    expect(setError).not.toHaveBeenCalled();
    // Not held: the next check starts the next one, and the closed one
    // isn't tried again.
    await schedulesStore.runFollowUps();
    expect(startThreadFor.mock.calls.map(([setup]) => setup.followUpId)).toEqual(['a', 'b']);
    await schedulesStore.runFollowUps();
    expect(startThreadFor.mock.calls.filter(([setup]) => setup.followUpId === 'a')).toHaveLength(1);
  });

  it("isn't held as failed when main says its follow-up ended before the thread started", async () => {
    const setError = vi.spyOn(sessionStore, 'setError');
    schedulesStore.list = [onFollowUps({ maxOpen: 10 })];
    followUpsStore.list = [followUp('a')];
    startThreadFor.mockResolvedValue({ error: `Error invoking remote method: Error: ${FOLLOW_UP_ENDED_BEFORE_START}` });
    await schedulesStore.runFollowUps();
    expect(setError).not.toHaveBeenCalled();
    // Not held: the next check tries it, or the next follow-up.
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(2);
  });

  it("doesn't try again after a failed start until it is edited, and leaves the rest waiting", async () => {
    const setError = vi.spyOn(sessionStore, 'setError');
    sessionStore.repos = ['/repo'];
    schedulesStore.list = [onFollowUps({ maxOpen: 10 })];
    followUpsStore.list = [followUp('a'), followUp('b'), followUp('c')];
    startThreadFor.mockResolvedValue({ error: 'its agent was removed' });
    await schedulesStore.runFollowUps();
    await schedulesStore.runFollowUps();
    // One try, one toast: not one for each follow-up waiting.
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('auto', { error: 'its agent was removed' });
    expect(schedulesStore.queue.map((q) => q.followUp.id)).toEqual(['a', 'b', 'c']);
    expect(schedulesStore.queue[0].reason).toBe('its last start failed: its agent was removed. Edit it or use Run now to try again');
    // Fixed by an edit: all three start.
    startThreadFor.mockImplementation(async () => ({ id: `t${startThreadFor.mock.calls.length}` }));
    schedulesStore.list = [onFollowUps({ maxOpen: 10, agentId: 'gemini-cli', note: 'changed' })];
    await schedulesStore.runFollowUps();
    expect(startThreadFor.mock.calls.slice(1).map(([setup]) => (setup as { followUpId: string }).followUpId)).toEqual(['a', 'b', 'c']);
    sessionStore.repos = [];
  });

  it("doesn't start a follow-up twice", async () => {
    schedulesStore.list = [onFollowUps()];
    followUpsStore.list = [followUp('a')];
    await schedulesStore.runFollowUps();
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(1);
  });

  describe('while it works through what waits', () => {
    beforeEach(() => {
      schedulesStore.list = [onFollowUps({ maxOpen: 10 })];
      followUpsStore.list = [followUp('a'), followUp('b'), followUp('c')];
    });
    const startedFor = () => startThreadFor.mock.calls.map(([setup]) => (setup as { followUpId: string }).followUpId);
    /** Do this while the first thread starts. */
    const meanwhile = (act: () => void) => startThreadFor.mockImplementationOnce(async () => { act(); return { id: 'first' }; });

    it('stops once the automation is paused', async () => {
      meanwhile(() => { schedulesStore.list = schedulesStore.list.map((s) => ({ ...s, paused: true })); });
      await schedulesStore.runFollowUps();
      expect(startedFor()).toEqual(['a']);
    });

    it('stops once the automation is deleted', async () => {
      mockGroveBench.recordSkillScheduleRun.mockResolvedValue(null);
      meanwhile(() => { schedulesStore.list = []; });
      await schedulesStore.runFollowUps();
      expect(startedFor()).toEqual(['a']);
    });

    it('leaves one you closed or started meanwhile, and starts the rest', async () => {
      meanwhile(() => {
        followUpsStore.list = [followUp('a'), followUp('b', { closedAt: 300 }), followUp('c', { startedSessionIds: ['mine'] }), followUp('d')];
      });
      await schedulesStore.runFollowUps();
      expect(startedFor()).toEqual(['a', 'd']);
    });

    it('uses the automation as it is now', async () => {
      meanwhile(() => { schedulesStore.list = schedulesStore.list.map((s) => ({ ...s, skill: 'other-skill' })); });
      await schedulesStore.runFollowUps();
      expect(startThreadFor.mock.calls.map(([setup]) => (setup as { text: string }).text.includes('other-skill'))).toEqual([false, true, true]);
    });

    it("doesn't start one you closed while the gate was asked", async () => {
      const gate = vi.spyOn(automationGate, 'checkThread').mockImplementationOnce(async () => {
        followUpsStore.list = followUpsStore.list.filter((f) => f.id !== 'a');
        return { open: true };
      });
      await schedulesStore.runFollowUps();
      expect(startedFor()).toEqual(['b', 'c']);
      gate.mockRestore();
    });

    it('counts a thread whose run main could not save against both limits', async () => {
      mockGroveBench.recordSkillScheduleRun.mockResolvedValue(null);
      startThreadFor.mockImplementation(async () => {
        const id = `t${sessionStore.sessions.length + 1}`;
        sessionStore.sessions = [...sessionStore.sessions, thread(id, 'running')];
        return { id };
      });
      schedulesStore.list = [onFollowUps({ maxOpen: 1 })];
      await schedulesStore.runFollowUps();
      expect(startedFor()).toEqual(['a']);
      expect(schedulesStore.waiting).toEqual({ auto: '1 thread from it is still open' });
      expect(schedulesStore.threadIds).toEqual(new Set(['t1']));
      expect(schedulesStore.startedBy('t1')?.id).toBe('auto');
    });
  });

  it("leaves you a follow-up a thread from a follow-up or issue automation left, so they can't feed each other", async () => {
    schedulesStore.list = [onFollowUps({ sessionIds: ['run1'] }), schedule({ id: 'timed', sessionIds: ['daily1'] })];
    followUpsStore.list = [followUp('chain', { fromSessionId: 'run1' }), followUp('fromClock', { fromSessionId: 'daily1' })];
    await schedulesStore.runFollowUps();
    // A timed run's follow-up can still start one.
    expect(startThreadFor.mock.calls.map(([setup]) => (setup as { followUpId: string }).followUpId)).toEqual(['fromClock']);
  });

  it("never starts an issue's thread in Auto mode, picked or the agent's default", async () => {
    const source = (n: number) => ({ kind: 'github' as const, key: `acme/app#${n}`, url: `https://github.com/acme/app/issues/${n}`, number: n, author: 'o', labelledBy: 'm', automationId: 'gh' });
    const run = async (permissionMode: SkillSchedule['permissionMode'], id: string) => {
      schedulesStore.list = [onFollowUps({ id: 'gh', trigger: { kind: 'githubLabel', label: 'go' }, permissionMode })];
      followUpsStore.list = [followUp(id, { source: source(1) })];
      await schedulesStore.runFollowUps();
      return (startThreadFor.mock.lastCall![0] as { controls?: Record<string, string> }).controls;
    };
    const before = settingsStore.current;
    settingsStore.current = { ...before, adapterDefaults: { 'gemini-cli': { permissionMode: 'auto' } } };
    expect(await run('auto', 'a')).toEqual({ permissionMode: 'default' });
    expect(await run('', 'b')).toEqual({ permissionMode: 'default' });
    expect(await run('plan', 'c')).toEqual({ permissionMode: 'plan' });
    settingsStore.current = { ...settingsStore.current, adapterDefaults: {} };
    expect(await run('', 'd')).toBeUndefined();
    // Other automations keep the mode you picked.
    schedulesStore.list = [onFollowUps({ permissionMode: 'auto' })];
    followUpsStore.list = [followUp('e')];
    await schedulesStore.runFollowUps();
    expect(startThreadFor.mock.lastCall![0]).toMatchObject({ controls: { permissionMode: 'auto' } });
    settingsStore.current = before;
  });

  it('waits while the gate is closed, saying why, and starts once it opens', async () => {
    schedulesStore.list = [onFollowUps()];
    followUpsStore.list = [followUp('a')];
    settingsStore.current = { ...settingsStore.current, automationsPaused: true };
    await schedulesStore.runFollowUps();
    expect(startThreadFor).not.toHaveBeenCalled();
    expect(schedulesStore.waiting).toEqual({ auto: 'automations are paused' });
    // Not noted in the schedule each minute.
    expect(mockGroveBench.recordSkillScheduleRun).not.toHaveBeenCalled();

    settingsStore.current = { ...settingsStore.current, automationsPaused: false };
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    expect(schedulesStore.waiting).toEqual({});
  });

  it('leaves paused automations, timed ones and follow-ups left before the trigger alone', async () => {
    schedulesStore.list = [onFollowUps({ id: 'p', paused: true }), schedule({ id: 'timed' }), onFollowUps({ id: 'late', scheduledFrom: 500 })];
    followUpsStore.list = [followUp('a')];
    await schedulesStore.runFollowUps();
    expect(startThreadFor).not.toHaveBeenCalled();
  });

  it('starts the issues a GitHub label automation found, and leaves them to it', async () => {
    const onLabel = onFollowUps({ id: 'gh', trigger: { kind: 'githubLabel', label: 'agent-ready' } });
    schedulesStore.list = [onLabel, onFollowUps({ id: 'any', trigger: { kind: 'followUp', priority: 'low' } })];
    const source = { kind: 'github' as const, key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12', number: 12, author: 'o', labelledBy: 'm', automationId: 'gh' };
    followUpsStore.list = [followUp('issue', { source })];
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ followUpId: 'issue', askFirst: true });
    expect(startThreadFor.mock.calls[0][0].text).toContain('This is GitHub issue #12');
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('gh', { sessionId: 't1' });

    // Run now with nothing found says how often GitHub is checked.
    expect(await schedulesStore.run(onLabel)).toBe(false);
    expect(sessionStore.error).toBe('Automation "work-linear-issue" has no labelled issue waiting to start. Grove checks GitHub every 5 minutes.');
  });

  it('looks for follow-ups to start once its schedules are in, whichever arrives last', async () => {
    // Restored and the follow-ups in, but the schedules not yet: a check now finds nothing.
    schedulesStore.list = [];
    followUpsStore.list = [followUp('a')];
    mockGroveBench.listSkillSchedules.mockResolvedValueOnce([onFollowUps()]);
    await schedulesStore.load();
    await vi.waitFor(() => expect(startThreadFor).toHaveBeenCalledTimes(1));
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ followUpId: 'a' });
  });

  it('lists what waits to start, with why, and drops one once it starts', async () => {
    sessionStore.repos = ['/repo'];
    schedulesStore.list = [onFollowUps(), onFollowUps({ id: 'p', paused: true, trigger: { kind: 'followUp', priority: 'high' } })];
    followUpsStore.list = [followUp('a'), followUp('b', { priority: 'high' })];
    expect(schedulesStore.queue.map((q) => [q.schedule.id, q.followUp.id, q.reason])).toEqual([
      ['auto', 'b', 'starting soon'], ['auto', 'a', 'starting soon'], ['p', 'b', 'its automation is paused'],
    ]);
    settingsStore.current = { ...settingsStore.current, automationsPaused: true };
    await schedulesStore.runFollowUps();
    expect(schedulesStore.queue[0].reason).toBe('automations are paused');
    settingsStore.current = { ...settingsStore.current, automationsPaused: false };
    await schedulesStore.runFollowUps();
    // Both started: neither waits for this automation.
    expect(schedulesStore.queue.filter((q) => q.schedule.id === 'auto')).toEqual([]);
    sessionStore.repos = [];
  });

  it("leaves a follow-up you have a draft open on, or whose thread you're starting", async () => {
    const auto = onFollowUps();
    schedulesStore.list = [auto];
    followUpsStore.list = [followUp('a')];
    inHand.ids = new Set(['a']);
    try {
      await schedulesStore.runFollowUps();
      expect(startThreadFor).not.toHaveBeenCalled();
      expect(schedulesStore.queue).toEqual([]);
    } finally {
      inHand.ids = new Set();
    }
    await schedulesStore.runFollowUps();
    expect(startThreadFor).toHaveBeenCalledTimes(1);
  });

  it("doesn't let Run now take a follow-up a check picked while it asked the gate", async () => {
    const auto = onFollowUps();
    schedulesStore.list = [auto];
    followUpsStore.list = [followUp('a')];
    let openGate!: () => void;
    const gate = vi.spyOn(automationGate, 'checkThread').mockImplementationOnce(
      () => new Promise((resolve) => { openGate = () => resolve({ open: true }); }),
    );
    const check = schedulesStore.runFollowUps();
    await vi.waitFor(() => expect(gate).toHaveBeenCalled());
    // Run now waits for the check to pick, then finds its run starting.
    const byHand = schedulesStore.run(auto);
    openGate();
    await check;
    expect(await byHand).toBe(false);
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    gate.mockRestore();
  });

  it('runs the next follow-up on Run now, gate or not, and says so when none waits', async () => {
    settingsStore.current = { ...settingsStore.current, automationsPaused: true };
    const auto = onFollowUps();
    schedulesStore.list = [auto];
    expect(await schedulesStore.run(auto)).toBe(false);
    expect(sessionStore.error).toBe('Automation "work-linear-issue" has no follow-up waiting to start.');

    followUpsStore.list = [followUp('a')];
    expect(await schedulesStore.run(auto)).toBe(true);
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ followUpId: 'a', focus: true });
  });
});

describe('a skill turned off', () => {
  beforeEach(() => {
    agentsStore.list = [
      { id: 'claude-code', displayName: 'Claude Code', capabilities: { skills: true }, isDefault: true },
      { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: { skills: false } },
    ] as typeof agentsStore.list;
    agentsStore.loaded = true;
    settingsStore.current = { ...settingsStore.current, disabledSkills: ['work-linear-issue'] };
  });

  it("skips a due run of a Claude Code skill that's turned off, and says why", async () => {
    const off = schedule({ agentId: 'claude-code' });
    schedulesStore.list = [off];
    expect(schedulesStore.turnedOff(off)).toBe(true);
    expect(await schedulesStore.run(off, { scheduled: true })).toBe(false);
    expect(startThreadFor).not.toHaveBeenCalled();
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'the "work-linear-issue" skill is turned off' });

    // By hand: a toast instead.
    expect(await schedulesStore.run(off)).toBe(false);
    expect(sessionStore.error).toMatch(/it's turned off/);
  });

  it("runs another agent's skill of the same name, which Grove doesn't turn off", async () => {
    const other = schedule({ agentId: 'gemini-cli' });
    expect(schedulesStore.turnedOff(other)).toBe(false);
    expect(await schedulesStore.run(other, { scheduled: true })).toBe(true);
  });
});

describe('schedulesStore.load', () => {
  it('asks again while the file is locked', async () => {
    mockGroveBench.listSkillSchedules.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('ipc')).mockResolvedValueOnce([schedule()]);
    await schedulesStore.load(0);
    expect(mockGroveBench.listSkillSchedules).toHaveBeenCalledTimes(3);
    expect(schedulesStore.list.map((s) => s.id)).toEqual(['s1']);
  });
});

describe('a due run', () => {
  // init() subscribes once for the whole file (hooks aren't shuffled).
  let due: (id: string) => void = () => {};
  beforeAll(() => {
    mockGroveBench.onSkillScheduleDue.mockImplementation((cb: (id: string) => void) => { due = cb; return () => {}; });
    schedulesStore.init();
  });

  it("is skipped and noted until the window has restored its threads, which the cap counts", async () => {
    schedulesStore.restored = false;
    schedulesStore.list = [schedule()];
    due('s1');
    await vi.waitFor(() => expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { skipped: 'Grove was still restoring its threads' }));
    expect(startThreadFor).not.toHaveBeenCalled();
  });

  it("isn't held up by another run's thread that is slow to start", async () => {
    schedulesStore.markRestored();
    schedulesStore.list = [schedule({ id: 'slow' }), schedule({ id: 'next' })];
    // The first launch never finishes (a stuck worktree, say).
    startThreadFor.mockImplementationOnce(() => new Promise(() => {}));
    due('slow');
    await vi.waitFor(() => expect(startThreadFor).toHaveBeenCalledTimes(1));
    due('next');
    await vi.waitFor(() => expect(startThreadFor).toHaveBeenCalledTimes(2));
  });

  it("counts a run still starting against the cap, so two due at once can't both take the last room", async () => {
    schedulesStore.markRestored();
    settingsStore.current = { ...settingsStore.current, automationsPaused: false, maxAutomationThreads: 1 };
    schedulesStore.list = [schedule({ id: 'one' }), schedule({ id: 'two' })];
    startThreadFor.mockImplementation(() => new Promise(() => {}));
    due('one');
    due('two');
    await vi.waitFor(() => expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('two', { skipped: '1 automation thread is running, the most at once' }));
    expect(startThreadFor).toHaveBeenCalledTimes(1);
  });

  it('fetches the list when the schedule is missing from it, then runs', async () => {
    schedulesStore.markRestored();
    schedulesStore.list = [];
    mockGroveBench.listSkillSchedules.mockResolvedValue([schedule({ id: 'late' })]);
    due('late');
    await vi.waitFor(() => expect(startThreadFor).toHaveBeenCalled());
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ focus: false });
  });
});
