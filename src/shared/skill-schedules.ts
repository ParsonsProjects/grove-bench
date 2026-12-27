import type { PermissionMode } from './types.js';
import { skillLine } from './skill-line.js';
import {
  byFollowUpPriority, followUpPriority, followUpPriorityRank, followUpPrompt, isFollowUpOpen,
  type FollowUp, type FollowUpPriority,
} from './follow-ups.js';

/**
 * Scheduled skills: an agent's skill run in a new thread of a project on a
 * schedule (every N hours, or daily at a time). The skill says how to do a
 * job; its schedule says when, and how the thread starts. Main keeps them
 * (main/skill-schedules.ts) and says when one is due; the renderer starts
 * the thread, as it does every other (stores/schedules.svelte.ts). Running a
 * skill once, by hand, needs no schedule.
 */

/** When a schedule runs. Times are the computer's local time. */
export type ScheduleTiming =
  /** Every `hours` hours, counted from when the schedule was set. */
  | { kind: 'every'; hours: number }
  /** Each day at `time` (HH:MM, 24-hour), or Monday to Friday only. */
  | { kind: 'daily'; time: string; weekdaysOnly: boolean };

/** What starts an automation's runs (docs/inbox-plan.md). Saved before
 *  there were triggers, a schedule has none: its timing. */
export type AutomationTrigger =
  /** Its timing. */
  | { kind: 'timing' }
  /** A follow-up left in its project, of `priority` or higher, after the
   *  trigger was set. Each starts one run, with the follow-up as its task,
   *  as the gate and `maxOpen` leave room. */
  | { kind: 'followUp'; priority: FollowUpPriority }
  /** An open issue in the project's GitHub repository given `label` after
   *  the trigger was set, by someone who can triage there. Main finds them
   *  (main/github-label-trigger.ts) and adds each as a follow-up of this
   *  automation, which only it starts. */
  | { kind: 'githubLabel'; label: string };

/** What a scheduled run did. */
export interface ScheduleOutcome {
  at: number;
  /** The thread it started. */
  sessionId?: string;
  /** Why it didn't start one (the cap, or a time missed while Grove was closed). */
  skipped?: string;
  /** Why the thread couldn't start. */
  error?: string;
}

/** A skill run in a new thread: by hand once, or each time a schedule comes due. */
export interface SkillRun {
  repoPath: string;
  /** The agent whose skill it is. Never swapped for another: the skill and
   *  the tools it needs may only be set up for this one. */
  agentId: string;
  /** The skill's name, as the agent lists it. */
  skill: string;
  /** Sent after the skill's name: what this run should work on, say. */
  note: string;
  /** A new branch in its own worktree, or the project folder itself. */
  start: 'new' | 'folder';
  /** Mode to start in; '' for the agent's saved default. */
  permissionMode: PermissionMode | '';
}

/** What the user sets for a schedule. */
export interface SkillScheduleFields extends SkillRun {
  /** Unset: its timing. With another trigger the timing is kept, unused. */
  trigger?: AutomationTrigger;
  timing: ScheduleTiming;
  /** No run starts while this many threads the schedule started are still
   *  open (not closed or deleted). */
  maxOpen: number;
  paused: boolean;
}

export interface SkillSchedule extends SkillScheduleFields {
  id: string;
  /** When the timing was last set or resumed. An `every` timing counts from
   *  here, and no time before it runs. */
  scheduledFrom: number;
  /** Scheduled times up to here have been run or skipped. */
  checkedThrough: number;
  lastOutcome?: ScheduleOutcome;
  /** For a GitHub label trigger: the issues (owner/repo#number) it has added
   *  as follow-ups, newest last (the last MAX_IMPORTED_ISSUES), so an issue
   *  whose follow-up is done and gone isn't added again. */
  importedIssues?: string[];
  /** Threads its runs started, oldest first (the last MAX_SCHEDULE_SESSIONS). */
  sessionIds: string[];
}

/** New schedules have no id yet. */
export type SkillScheduleInput = SkillScheduleFields & { id?: string };

export const MAX_SCHEDULE_SESSIONS = 20;
export const MAX_IMPORTED_ISSUES = 500;
export const MAX_OPEN_LIMIT = 10;
export const MAX_NOTE_LENGTH = 2_000;
export const MAX_LABEL_LENGTH = 100;
/** How often main asks GitHub for newly labelled issues. */
export const GITHUB_POLL_MS = 5 * 60_000;
/** A scheduled time found this late (Grove was closed, the computer was
 *  asleep) is skipped rather than run. */
export const MISSED_AFTER_MS = 15 * 60_000;

const HOUR_MS = 3_600_000;

/** Hours and minutes of an HH:MM time, or null when it isn't one. */
export function parseTime(time: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? { hours, minutes } : null;
}

/**
 * The first scheduled time strictly after `after`, or null for a timing it
 * can't read. `anchor` is when an `every` timing was set; daily times follow
 * the clock. Built from local dates, so a clock change moves a daily run with
 * the clock rather than by an hour.
 */
export function nextRunAt(timing: ScheduleTiming, anchor: number, after: number): number | null {
  switch (timing.kind) {
    case 'every': {
      const step = timing.hours * HOUR_MS;
      if (!(step > 0)) return null;
      const steps = Math.max(1, Math.floor((after - anchor) / step) + 1);
      return anchor + steps * step;
    }
    case 'daily': {
      const time = parseTime(timing.time);
      if (!time) return null;
      const from = new Date(after);
      // A week and a day covers any weekday from a Friday evening.
      for (let day = 0; day <= 8; day++) {
        const slot = new Date(from.getFullYear(), from.getMonth(), from.getDate() + day, time.hours, time.minutes);
        if (slot.getTime() <= after) continue;
        const weekday = slot.getDay();
        if (timing.weekdaysOnly && (weekday === 0 || weekday === 6)) continue;
        return slot.getTime();
      }
      return null;
    }
  }
}

/** Whether a trigger's runs may start in Auto mode. Not a GitHub label's:
 *  an issue's words can come from anyone, and Auto mode asks you nothing. */
export function allowsAutoMode(schedule: Pick<SkillScheduleFields, 'trigger'>): boolean {
  return scheduleTrigger(schedule).kind !== 'githubLabel';
}

/** What starts the schedule's runs. */
export function scheduleTrigger(schedule: Pick<SkillScheduleFields, 'trigger'>): AutomationTrigger {
  return schedule.trigger ?? { kind: 'timing' };
}

/** When the schedule runs next, or null while paused or started by
 *  something other than its timing. */
export function scheduleNextRun(schedule: SkillSchedule): number | null {
  if (schedule.paused || scheduleTrigger(schedule).kind !== 'timing') return null;
  return nextRunAt(schedule.timing, schedule.scheduledFrom, schedule.checkedThrough);
}

/**
 * The latest scheduled time that has come since the schedule was last
 * checked (after `checkedThrough`, at or before `now`), or null when none
 * has. The latest rather than the first: after a long sleep, the time that
 * matters is the one just gone, not one from hours ago.
 */
export function scheduleDueAt(schedule: SkillSchedule, now: number): number | null {
  let due = scheduleNextRun(schedule);
  if (due === null || due > now) return null;
  const { timing, scheduledFrom } = schedule;
  if (timing.kind === 'every') {
    const step = timing.hours * HOUR_MS;
    return scheduledFrom + Math.floor((now - scheduledFrom) / step) * step;
  }
  // Daily: one step a day, so even a year away is a few hundred.
  for (;;) {
    const next = nextRunAt(timing, scheduledFrom, due);
    if (next === null || next > now) return due;
    due = next;
  }
}

/** The timing in a few words, for the schedule list. */
export function describeTiming(timing: ScheduleTiming): string {
  switch (timing.kind) {
    case 'every':
      return timing.hours === 1 ? 'Every hour' : `Every ${timing.hours} hours`;
    case 'daily':
      return `${timing.weekdaysOnly ? 'Weekdays' : 'Daily'} at ${timing.time}`;
  }
}

const PRIORITY_WORDS: Record<FollowUpPriority, string> = {
  high: 'high priority',
  normal: 'normal or high priority',
  low: 'any priority',
};

/** What starts it, in a few words, for the schedule list. */
export function describeTrigger(schedule: Pick<SkillScheduleFields, 'trigger' | 'timing'>): string {
  const trigger = scheduleTrigger(schedule);
  switch (trigger.kind) {
    case 'followUp': return `When a follow-up is left (${PRIORITY_WORDS[trigger.priority]})`;
    case 'githubLabel': return `When an issue gets the label "${trigger.label}"`;
    case 'timing': return describeTiming(schedule.timing);
  }
}

/**
 * The follow-ups an automation would start, first to start first (highest
 * priority, then oldest): open ones in its project, with no thread started
 * from them yet and not in `taken` (started this run, or failed to). A
 * follow-up trigger takes those added since the trigger was set, of its
 * priority or higher, that no automation found outside Grove, that no agent
 * left while working on such an issue, and that no thread an automation
 * started left (`fromAutomation`, or from `chained`, for those saved before
 * that mark), so one run's follow-up never starts the next by itself: a
 * person starts it. A GitHub label trigger takes the issues it found itself,
 * whenever: each was labelled after the trigger was set, by someone who can
 * triage, and a change of label since would leave them waiting for good,
 * as it never brings one in twice. Empty for a timing.
 */
export function followUpsToStart(
  schedule: SkillSchedule,
  followUps: readonly FollowUp[],
  taken: ReadonlySet<string>,
  chained: ReadonlySet<string> = new Set(),
): FollowUp[] {
  const trigger = scheduleTrigger(schedule);
  if (trigger.kind === 'timing') return [];
  const ours = trigger.kind === 'followUp'
    ? (f: FollowUp) => f.createdAt >= schedule.scheduledFrom
      && !f.source && !f.fromIssue && !f.fromAutomation && !(f.fromSessionId && chained.has(f.fromSessionId))
      && followUpPriorityRank(followUpPriority(f)) <= followUpPriorityRank(trigger.priority)
    : (f: FollowUp) => f.source?.automationId === schedule.id;
  return byFollowUpPriority(followUps.filter((f) => f.repoPath === schedule.repoPath
    && isFollowUpOpen(f)
    && !f.startedSessionIds?.length
    && !taken.has(f.id)
    && ours(f)));
}

/** The first message of a run a follow-up started: the skill and note, then
 *  the follow-up as followUpPrompt gives it (so the agent marks it done). */
export function followUpRunPrompt(run: Pick<SkillRun, 'skill' | 'note'>, f: FollowUp): string {
  return `${skillRunPrompt(run)}\n\n${followUpPrompt(f)}`;
}

/** The thread's first message. Agent-neutral: it names the skill in plain
 *  words, which every agent with Agent Skills acts on, rather than one
 *  agent's command syntax. */
export function skillRunPrompt(run: Pick<SkillRun, 'skill' | 'note'>): string {
  const note = run.note.trim();
  return note ? `${skillLine(run.skill)}\n\n${note}` : `Use the \`${run.skill}\` skill.`;
}
