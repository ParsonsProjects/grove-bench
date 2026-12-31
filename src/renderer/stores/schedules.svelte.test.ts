import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { SkillSchedule } from '../../shared/skill-schedules.js';

const startThreadFor = vi.hoisted(() => vi.fn());
vi.mock('./draft.svelte.js', () => ({ draftStore: { startThreadFor } }));

import { schedulesStore } from './schedules.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { messageStore } from './messages.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { settingsStore } from './settings.svelte.js';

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

const thread = (id: string, status: 'running' | 'stopped' | 'error') =>
  ({ id, branch: 'b', repoPath: '/repo', status, createdAt: 0 }) as (typeof sessionStore.sessions)[number];

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.repos = ['/repo'];
  sessionStore.sessions = [];
  sessionStore.deferredResume = {};
  sessionStore.error = null;
  schedulesStore.list = [];
  schedulesStore.starting = {};
  startThreadFor.mockResolvedValue({ id: 'new1' });
  mockGroveBench.skillMissing.mockResolvedValue(null);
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

  it('starts one thread for two clicks, and another skill meanwhile', async () => {
    const run = (skill: string) => schedulesStore.runSkill({ repoPath: '/repo', agentId: 'claude-code', skill, note: '', start: 'new', permissionMode: '' });
    expect(await Promise.all([run('triage'), run('triage'), run('deploy')])).toEqual([true, false, true]);
    expect(startThreadFor).toHaveBeenCalledTimes(2);
    expect(schedulesStore.startingSkills).toEqual([]);
    expect(await run('triage')).toBe(true);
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

  it("goes on past a failed thread, but stops at three, saying so once", async () => {
    sessionStore.sessions = [thread('f1', 'error'), thread('f2', 'error')];
    expect(await schedulesStore.run(schedule({ sessionIds: ['f1', 'f2', 'f3'] }), { scheduled: true })).toBe(true);

    sessionStore.sessions = [thread('f1', 'error'), thread('f2', 'error'), thread('f3', 'error')];
    const failing = schedule({ sessionIds: ['f1', 'f2', 'f3'] });
    expect(await schedulesStore.run(failing, { scheduled: true })).toBe(false);
    const skipped = '3 threads from it failed and are still open';
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenLastCalledWith('s1', { skipped });
    expect(await schedulesStore.run({ ...failing, lastOutcome: { at: 1, skipped } }, { scheduled: true })).toBe(false);
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.notify).toHaveBeenCalledExactlyOnceWith({
      kind: 'schedule_failed', title: 'Scheduled skill "work-linear-issue"', body: `Didn't start a thread: ${skipped}.`,
    });
  });

  it('counts a thread whose agent crashed as failed, though its row waits to reconnect', async () => {
    sessionStore.sessions = [thread('crashed', 'stopped')];
    sessionStore.deferResume('crashed');
    messageStore.ingestEvent('crashed', { type: 'user_message', text: 'go', uuid: 'u1' });
    messageStore.ingestEvent('crashed', { type: 'error', message: 'The agent stopped before it finished.' });
    messageStore.ingestEvent('crashed', { type: 'process_exit' });
    expect(await schedulesStore.run(schedule({ sessionIds: ['crashed'] }), { scheduled: true })).toBe(true);
    messageStore.clearSession('crashed');
  });

  it("notifies when a scheduled run can't start, once for the same reason, and never for Run now", async () => {
    startThreadFor.mockResolvedValue({ error: 'its agent is turned off or was removed' });
    await schedulesStore.run(schedule());
    expect(mockGroveBench.notify).not.toHaveBeenCalled();
    await schedulesStore.run(schedule(), { scheduled: true });
    await schedulesStore.run(schedule({ lastOutcome: { at: 1, error: 'its agent is turned off or was removed' } }), { scheduled: true });
    expect(mockGroveBench.notify).toHaveBeenCalledExactlyOnceWith({
      kind: 'schedule_failed', title: 'Scheduled skill "work-linear-issue"', body: "Didn't start a thread: its agent is turned off or was removed.",
    });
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

  it('notes which earlier threads are still open with the one it started', async () => {
    sessionStore.sessions = [thread('open', 'running'), thread('closed', 'stopped')];
    await schedulesStore.run(schedule({ sessionIds: ['open', 'closed', 'deleted'], maxOpen: 2 }), { scheduled: true });
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenCalledWith('s1', { sessionId: 'new1', open: ['open'] });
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

  it("skips a due run whose skill a new thread wouldn't have, noting it and telling once", async () => {
    mockGroveBench.skillMissing.mockResolvedValue({ why: 'base', base: 'main' });
    const skipped = "the skill isn't on main, which new branches start from. Commit it and merge it there first";
    const due = schedule({ fromFile: true });
    expect(await schedulesStore.run(due, { scheduled: true })).toBe(false);
    expect(await schedulesStore.run({ ...due, lastOutcome: { at: 1, skipped } }, { scheduled: true })).toBe(false);
    expect(mockGroveBench.skillMissing).toHaveBeenCalledWith({ repoPath: due.repoPath, agentId: due.agentId, skill: due.skill, start: due.start, fromFile: true });
    expect(mockGroveBench.recordSkillScheduleRun).toHaveBeenLastCalledWith(due.id, { skipped });
    expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);
    expect(sessionStore.error).toBeNull();

    // Pressed by hand, it says so there and then.
    expect(await schedulesStore.run(due)).toBe(false);
    expect(sessionStore.error).toContain("didn't start a thread: the skill isn't on main");
    expect(await schedulesStore.runSkill({ ...due, note: '' })).toBe(false);
    expect(startThreadFor).not.toHaveBeenCalled();
  });

  it("runs a skill that couldn't be checked, as its thread warns if it's missing", async () => {
    mockGroveBench.skillMissing.mockRejectedValue(new Error('git is busy'));
    expect(await schedulesStore.run(schedule(), { scheduled: true })).toBe(true);
    expect(startThreadFor).toHaveBeenCalledTimes(1);
  });

  it('starts one thread for two clicks on Run now, also while the agents still load', async () => {
    const load = vi.spyOn(agentsStore, 'load').mockResolvedValue(undefined);
    const both = [schedulesStore.run(schedule()), schedulesStore.run(schedule())];
    expect(await Promise.all(both)).toEqual([true, false]);
    expect(startThreadFor).toHaveBeenCalledTimes(1);
    load.mockRestore();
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

describe('a list that could not be read', () => {
  it('says so once it stops asking, and until it can be read', async () => {
    schedulesStore.listState = 'loading';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockGroveBench.listSkillSchedules.mockResolvedValue(null);
    const loading = schedulesStore.load(0);
    expect(schedulesStore.listState).toBe('loading');
    await loading;
    expect(schedulesStore.listState).toBe('failed');
    mockGroveBench.listSkillSchedules.mockResolvedValue([schedule()]);
    await schedulesStore.load(0);
    expect(schedulesStore.listState).toBe('loaded');
    // Read once, a later failure leaves the list as it was.
    mockGroveBench.listSkillSchedules.mockResolvedValue(null);
    await schedulesStore.load(0);
    expect(schedulesStore.listState).toBe('loaded');
    expect(schedulesStore.list).toHaveLength(1);
    warn.mockRestore();
    mockGroveBench.listSkillSchedules.mockResolvedValue([]);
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

  it('fetches the list when the schedule is missing from it, then runs', async () => {
    schedulesStore.markRestored();
    schedulesStore.list = [];
    mockGroveBench.listSkillSchedules.mockResolvedValue([schedule({ id: 'late' })]);
    due('late');
    await vi.waitFor(() => expect(startThreadFor).toHaveBeenCalled());
    expect(startThreadFor.mock.calls[0][0]).toMatchObject({ focus: false });
  });
});
