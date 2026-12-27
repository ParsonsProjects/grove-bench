import { describe, it, expect } from 'vitest';
import {
  describeTiming, describeTrigger, followUpRunPrompt, followUpsToStart, nextRunAt, parseTime, scheduleDueAt, scheduleNextRun, skillRunPrompt,
  type SkillSchedule,
} from './skill-schedules.js';
import type { FollowUp } from './follow-ups.js';

const HOUR = 3_600_000;
/** Local time, so the daily cases hold in any time zone. */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

const schedule = (over: Partial<SkillSchedule> = {}): SkillSchedule => ({
  id: 's1', repoPath: '/repo', agentId: 'claude-code', skill: 'triage', note: '', start: 'new', permissionMode: '',
  timing: { kind: 'every', hours: 2 }, maxOpen: 1, paused: false,
  scheduledFrom: 0, checkedThrough: 0, sessionIds: [], ...over,
});

describe('parseTime', () => {
  it('reads HH:MM and refuses anything else', () => {
    expect(parseTime('09:30')).toEqual({ hours: 9, minutes: 30 });
    expect(parseTime('7:05')).toEqual({ hours: 7, minutes: 5 });
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('12:60')).toBeNull();
    expect(parseTime('noon')).toBeNull();
  });
});

describe('nextRunAt', () => {
  it('counts an every timing from its anchor, strictly after the given time', () => {
    const anchor = at(2026, 10, 22, 9);
    const every = { kind: 'every', hours: 2 } as const;
    expect(nextRunAt(every, anchor, anchor)).toBe(anchor + 2 * HOUR);
    expect(nextRunAt(every, anchor, anchor + 2 * HOUR)).toBe(anchor + 4 * HOUR);
    expect(nextRunAt(every, anchor, anchor + 5 * HOUR)).toBe(anchor + 6 * HOUR);
    // Before the anchor: the first time is still one step after it.
    expect(nextRunAt(every, anchor, anchor - 10 * HOUR)).toBe(anchor + 2 * HOUR);
    expect(nextRunAt({ kind: 'every', hours: 0 }, anchor, anchor)).toBeNull();
  });

  it('runs a daily timing at the next matching clock time', () => {
    const daily = { kind: 'daily', time: '09:00', weekdaysOnly: false } as const;
    expect(nextRunAt(daily, 0, at(2026, 10, 22, 8))).toBe(at(2026, 10, 22, 9));
    expect(nextRunAt(daily, 0, at(2026, 10, 22, 9))).toBe(at(2026, 10, 23, 9));
    expect(nextRunAt(daily, 0, at(2026, 10, 22, 10))).toBe(at(2026, 10, 23, 9));
  });

  it('skips Saturday and Sunday for weekdays only', () => {
    const weekdays = { kind: 'daily', time: '09:00', weekdaysOnly: true } as const;
    const friday = at(2026, 10, 23, 10);
    expect(new Date(friday).getDay()).toBe(5);
    const next = nextRunAt(weekdays, 0, friday)!;
    expect(new Date(next).getDay()).toBe(1);
    expect(next).toBe(at(2026, 10, 26, 9));
  });

  it('gives up on a time it cannot read', () => {
    expect(nextRunAt({ kind: 'daily', time: 'later', weekdaysOnly: false }, 0, 0)).toBeNull();
  });
});

describe('scheduleNextRun', () => {
  it('counts from the last time checked', () => {
    expect(scheduleNextRun(schedule({ checkedThrough: 90 * 60_000 }))).toBe(2 * HOUR);
  });

  it('has no next run while paused', () => {
    expect(scheduleNextRun(schedule({ paused: true }))).toBeNull();
  });
});

describe('scheduleDueAt', () => {
  it('gives the latest time since the last check, not the first', () => {
    expect(scheduleDueAt(schedule(), 7 * HOUR)).toBe(6 * HOUR);
    expect(scheduleDueAt(schedule(), 6 * HOUR)).toBe(6 * HOUR);
  });

  it('walks daily times day by day', () => {
    const daily = schedule({ timing: { kind: 'daily', time: '09:00', weekdaysOnly: true }, checkedThrough: at(2026, 10, 22, 10) });
    // Thursday 10:00 to Tuesday 12:00: Friday, Monday and Tuesday at 09:00 came; Tuesday is the latest.
    expect(scheduleDueAt(daily, at(2026, 10, 27, 12))).toBe(at(2026, 10, 27, 9));
  });

  it('is null before any time has come, and while paused', () => {
    expect(scheduleDueAt(schedule(), 2 * HOUR - 1)).toBeNull();
    expect(scheduleDueAt(schedule({ paused: true }), 10 * HOUR)).toBeNull();
  });
});

describe('describeTiming', () => {
  it('says the timing in a few words', () => {
    expect(describeTiming({ kind: 'every', hours: 1 })).toBe('Every hour');
    expect(describeTiming({ kind: 'every', hours: 4 })).toBe('Every 4 hours');
    expect(describeTiming({ kind: 'daily', time: '09:00', weekdaysOnly: true })).toBe('Weekdays at 09:00');
    expect(describeTiming({ kind: 'daily', time: '18:30', weekdaysOnly: false })).toBe('Daily at 18:30');
  });
});

describe('skillRunPrompt', () => {
  it('names the skill, with the note after it', () => {
    expect(skillRunPrompt({ skill: 'work-linear-issue', note: ' Take the top agent-ready issue. ' }))
      .toBe('Use the `work-linear-issue` skill for this task.\n\nTake the top agent-ready issue.');
  });

  it('sends the skill alone without a note', () => {
    expect(skillRunPrompt({ skill: 'triage', note: '  ' })).toBe('Use the `triage` skill.');
  });
});

describe('follow-up triggers', () => {
  const onFollowUps = (priority: 'high' | 'normal' | 'low' = 'normal') =>
    schedule({ trigger: { kind: 'followUp', priority }, scheduledFrom: 100 });
  const followUp = (over: Partial<FollowUp> = {}): FollowUp => ({
    id: 'f1', repoPath: '/repo', title: 'Add the missing test', details: 'In parser.ts.', createdAt: 200, ...over,
  });

  it('never come due by the clock', () => {
    expect(scheduleNextRun(onFollowUps())).toBeNull();
    expect(scheduleDueAt(onFollowUps(), Date.now() + 10 * 86_400_000)).toBeNull();
  });

  it('read as what starts them', () => {
    expect(describeTrigger(onFollowUps('high'))).toBe('When a follow-up is left (high priority)');
    expect(describeTrigger(onFollowUps('low'))).toBe('When a follow-up is left (any priority)');
    expect(describeTrigger(schedule())).toBe(describeTiming(schedule().timing));
  });

  it('start open follow-ups of the project, left since, of the priority or higher, highest first', () => {
    const list = [
      followUp({ id: 'old', createdAt: 50 }),
      followUp({ id: 'other', repoPath: '/elsewhere' }),
      followUp({ id: 'low', priority: 'low' }),
      followUp({ id: 'normal' }),
      followUp({ id: 'high', priority: 'high', createdAt: 300 }),
      followUp({ id: 'started', startedSessionIds: ['t'] }),
      followUp({ id: 'done', doneAt: 400 }),
      followUp({ id: 'closed', closedAt: 400 }),
      followUp({ id: 'taken' }),
    ];
    expect(followUpsToStart(onFollowUps(), list, new Set(['taken'])).map((f) => f.id)).toEqual(['high', 'normal']);
    expect(followUpsToStart(onFollowUps('low'), list, new Set()).map((f) => f.id)).toEqual(['high', 'normal', 'taken', 'low']);
    expect(followUpsToStart(schedule(), list, new Set())).toEqual([]);
  });

  it("leave issues a GitHub label automation found to that automation", () => {
    const source = (automationId: string) => ({ kind: 'github' as const, key: `acme/app#${automationId}`, url: 'u', number: 1, author: 'a', labelledBy: 'm', automationId });
    const onLabel = schedule({ id: 'gh', trigger: { kind: 'githubLabel', label: 'agent-ready' }, scheduledFrom: 100 });
    const list = [
      followUp({ id: 'plain' }),
      followUp({ id: 'mine', source: source('gh') }),
      followUp({ id: 'theirs', source: source('other') }),
    ];
    expect(followUpsToStart(onFollowUps('low'), list, new Set()).map((f) => f.id)).toEqual(['plain']);
    expect(followUpsToStart(onLabel, list, new Set()).map((f) => f.id)).toEqual(['mine']);
    expect(describeTrigger(onLabel)).toBe('When an issue gets the label "agent-ready"');
    expect(scheduleNextRun(onLabel)).toBeNull();
  });

  it("leave a follow-up that a chained automation's thread left for a person", () => {
    const list = [followUp({ id: 'mine', fromSessionId: 'person' }), followUp({ id: 'chain', fromSessionId: 'auto-run' })];
    expect(followUpsToStart(onFollowUps(), list, new Set(), new Set(['auto-run'])).map((f) => f.id)).toEqual(['mine']);
    // The saved mark, which a restart or the 21st thread doesn't forget.
    expect(followUpsToStart(onFollowUps(), [...list, followUp({ id: 'marked', fromSessionId: 'long-gone', fromAutomation: true })], new Set())
      .map((f) => f.id)).toEqual(['mine', 'chain']);
  });

  it("start a label automation's issues brought in before its label was changed", () => {
    const source = { kind: 'github' as const, key: 'acme/app#1', url: 'u', number: 1, author: 'a', labelledBy: 'm', automationId: 'gh' };
    // The label was edited at 500: scheduledFrom moved past the import.
    const onLabel = schedule({ id: 'gh', trigger: { kind: 'githubLabel', label: 'new-label' }, scheduledFrom: 500 });
    expect(followUpsToStart(onLabel, [followUp({ id: 'before', createdAt: 200, source })], new Set()).map((f) => f.id)).toEqual(['before']);
  });

  it("leave you a withdrawn issue's follow-up you reopened", () => {
    const source = { kind: 'github' as const, key: 'acme/app#1', url: 'u', number: 1, author: 'a', labelledBy: 'm', automationId: 'gh' };
    const onLabel = schedule({ id: 'gh', trigger: { kind: 'githubLabel', label: 'go' } });
    expect(followUpsToStart(onLabel, [followUp({ source, byHand: true })], new Set())).toEqual([]);
  });

  it('send the skill, the note, then the follow-up', () => {
    const text = followUpRunPrompt({ skill: 'fix-it', note: 'Keep it small.' }, followUp());
    expect(text.startsWith(`${skillRunPrompt({ skill: 'fix-it', note: 'Keep it small.' })}\n\nAdd the missing test\n\nIn parser.ts.`)).toBe(true);
    expect(text).toContain('This is follow-up f1.');
  });
});
