import { SvelteSet } from 'svelte/reactivity';
import { CONTROL_IDS } from '../../shared/types.js';
import {
  followUpRunPrompt, followUpsToStart, scheduleTrigger, skillRunPrompt,
  type ScheduleOutcome, type SkillRun, type SkillSchedule, type SkillScheduleInput,
} from '../../shared/skill-schedules.js';
import type { FollowUp } from '../../shared/follow-ups.js';
import { followUpsStore } from './followUps.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { draftStore, type ThreadStart } from './draft.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { automationGate, gateReason } from './automationGate.svelte.js';

/** How often, and how many times, to ask again while app-state.json can't be
 *  read (a passing lock, usually an antivirus scan). */
const LOAD_RETRY_MS = 1000;
const LOAD_ATTEMPTS = 5;
/** How often waiting follow-ups are looked at again, for room that opened
 *  (a thread finished, a window reset, Resume). New ones start at once. */
const FOLLOW_UP_CHECK_MS = 60_000;

/**
 * Skills run in a new thread: once, by hand (Run in the Skills popover), or
 * on a schedule main keeps (main/skill-schedules.ts). By hand, the thread
 * opens; on a schedule it starts without taking the screen, and not at all
 * while the schedule has `maxOpen` threads still open.
 */
class SchedulesStore {
  list = $state<SkillSchedule[]>([]);
  /** Schedules whose run is starting, and who started it: Run now, or the
   *  schedule. Run now can't start two at once. */
  starting = $state<Record<string, 'hand' | 'schedule'>>({});
  private started = false;
  /** Scheduled runs, one after another (init). */
  private dueChain: Promise<void> = Promise.resolve();
  /** Follow-ups a run was started for this session of the app, or failed to
   *  start for: not tried again until Grove restarts, so a failing start
   *  doesn't repeat every minute. */
  // Reactive, so the queue (below) drops one as soon as it is taken.
  private takenFollowUps = new SvelteSet<string>();
  /** Why a follow-up automation's next follow-up waits, by schedule: kept
   *  here, not saved, as it changes every minute. */
  waiting = $state<Record<string, string>>({});
  private followUpTimer: ReturnType<typeof setInterval> | null = null;
  private followUpCheckQueued = false;
  /** The window has its threads back, so the open-thread cap can count them
   *  (markRestored). */
  restored = false;

  init(): void {
    if (this.started) return;
    this.started = true;
    window.groveBench.onSkillSchedulesChanged((list) => {
      this.list = list;
      this.checkFollowUps();
    });
    window.groveBench.onSkillScheduleDue((id) => {
      // One at a time: a run counts against the gate's cap once its thread
      // is listed, so two due in the same minute can't both find room.
      this.dueChain = this.dueChain.then(() => this.runDue(id)).catch((err: unknown) => {
        console.error(`[schedules] ${id} failed to run:`, err);
      });
    });
    // Follow-up triggers: when one is left (after the drawer's store has
    // applied the change), and every minute for room that opened.
    window.groveBench.onFollowUpsChanged(() => this.checkFollowUps());
    this.followUpTimer = setInterval(() => this.checkFollowUps(), FOLLOW_UP_CHECK_MS);
    void this.load();
  }

  async load(retryMs = LOAD_RETRY_MS): Promise<void> {
    for (let attempt = 1; attempt <= LOAD_ATTEMPTS; attempt++) {
      try {
        const list = await window.groveBench.listSkillSchedules();
        if (list) {
          this.list = list;
          // A check before the list was in found no automations.
          this.checkFollowUps();
          return;
        }
      } catch (err) {
        console.warn('[schedules] could not load the schedules:', err);
      }
      if (attempt < LOAD_ATTEMPTS) await new Promise((r) => setTimeout(r, retryMs));
    }
    console.warn('[schedules] app-state.json stayed unreadable; schedules show once one runs');
  }

  forRepo(repoPath: string): SkillSchedule[] {
    return this.list.filter((s) => s.repoPath === repoPath);
  }

  async save(input: SkillScheduleInput): Promise<SkillSchedule> {
    const saved = await window.groveBench.saveSkillSchedule($state.snapshot(input));
    this.put(saved);
    return saved;
  }

  /** Pause or resume a schedule, keeping everything else about it. */
  async setPaused(schedule: SkillSchedule, paused: boolean): Promise<SkillSchedule> {
    return this.save({ ...scheduleFields(schedule), paused });
  }

  /**
   * What automations have waiting to start: each one's follow-ups (left in
   * Grove, or issues it found on GitHub) in the order it would start them,
   * with why they wait. The Automatic work popover at the foot of the sidebar
   * lists it (SidebarAutomations).
   * "starting soon" until the next check has looked at it.
   */
  get queue(): QueuedFollowUp[] {
    const queued: QueuedFollowUp[] = [];
    for (const schedule of this.list) {
      if (scheduleTrigger(schedule).kind === 'timing') continue;
      const reason = schedule.paused ? 'its automation is paused'
        : !sessionStore.repos.includes(schedule.repoPath) ? 'its project was removed'
        : this.turnedOff(schedule) ? 'its skill is turned off'
        : this.waiting[schedule.id] ?? 'starting soon';
      for (const followUp of followUpsToStart(schedule, followUpsStore.list, this.takenFollowUps)) {
        queued.push({ schedule, followUp, reason });
      }
    }
    return queued;
  }

  /** The schedule that started `sessionId`, if one did (among the threads
   *  each remembers, its last MAX_SCHEDULE_SESSIONS). */
  startedBy(sessionId: string): SkillSchedule | undefined {
    return this.list.find((s) => s.sessionIds.includes(sessionId));
  }

  async remove(id: string): Promise<void> {
    await window.groveBench.deleteSkillSchedule(id);
    this.list = this.list.filter((s) => s.id !== id);
  }

  /** The schedule's threads still in the Threads list: not closed or
   *  deleted. Threads waiting to reconnect after a restart or a wake count. */
  openThreads(schedule: SkillSchedule): number {
    const ids = new Set(schedule.sessionIds);
    return sessionStore.sessions.filter((s) => ids.has(s.id) && sessionStore.isOpenTab(s)).length;
  }

  /** Every thread a schedule started: the automation threads the gate
   *  counts against its cap (automationGate). */
  get threadIds(): Set<string> {
    return new Set(this.list.flatMap((s) => s.sessionIds));
  }

  /** Whether the schedule's skill is one Grove turned off for its agent
   *  (Claude Code), so a thread started for it couldn't use it. A skill
   *  that's gone is told in the thread it starts: only the agent's own list
   *  knows its plugin skills. */
  turnedOff(schedule: Pick<SkillSchedule, 'agentId' | 'skill'>): boolean {
    return agentsStore.loaded && agentsStore.supports(schedule.agentId, 'skills')
      && (settingsStore.current.disabledSkills ?? []).includes(schedule.skill);
  }

  /** Start a thread that runs the skill, on its own agent only. A refusal
   *  comes back with its reason rather than as a toast, and so does a start
   *  that threw. */
  private async startRun(run: SkillRun & { model?: string; followUpId?: string }, focus: boolean, text = skillRunPrompt(run)): Promise<ThreadStart> {
    try {
      return await draftStore.startThreadFor({
        repoPath: run.repoPath,
        text,
        ...(run.followUpId ? { followUpId: run.followUpId } : {}),
        agentId: run.agentId,
        ...(run.model ? { model: run.model } : {}),
        start: run.start === 'folder' ? { kind: 'folder' } : { kind: 'new', branchName: '', baseBranch: '' },
        ...(run.permissionMode ? { controls: { [CONTROL_IDS.permissionMode]: run.permissionMode } } : {}),
        focus,
        strictAgent: true,
        quiet: true,
      });
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Run a skill once, by hand: its thread opens. Returns whether it started. */
  async runSkill(run: SkillRun & { model?: string }): Promise<boolean> {
    const result = await this.startRun(run, true);
    if ('error' in result) sessionStore.setError(`Skill "${run.skill}" didn't start a thread: ${sentence(result.error)}`);
    return 'id' in result;
  }

  /** Called once the window has restored its threads (App.svelte). The
   *  follow-up check needs that, the follow-ups and the schedules, which
   *  arrive in any order, so each asks for one when it is in. */
  markRestored(): void {
    this.restored = true;
    this.checkFollowUps();
  }

  /** Start what follow-up triggers have waiting, soon and once however
   *  often it's asked, after any scheduled run still starting. */
  checkFollowUps(): void {
    if (this.followUpCheckQueued) return;
    this.followUpCheckQueued = true;
    setTimeout(() => {
      this.followUpCheckQueued = false;
      this.dueChain = this.dueChain.then(() => this.runFollowUps()).catch((err: unknown) => {
        console.error('[schedules] follow-up triggers failed:', err);
      });
    }, 0);
  }

  /** For each follow-up automation, start its waiting follow-ups one by one
   *  while its open-thread cap and the gate leave room. */
  async runFollowUps(): Promise<void> {
    if (!this.restored || !followUpsStore.ready) return;
    const automations = this.list.filter((s) => !s.paused && scheduleTrigger(s).kind !== 'timing');
    if (automations.length === 0) return;
    await agentsStore.load();
    const waiting: Record<string, string> = {};
    for (const schedule of automations) {
      if (!sessionStore.repos.includes(schedule.repoPath) || this.turnedOff(schedule)) continue;
      for (const f of followUpsToStart(schedule, followUpsStore.list, this.takenFollowUps)) {
        const reason = await this.roomFor(this.list.find((s) => s.id === schedule.id) ?? schedule);
        if (reason) {
          waiting[schedule.id] = reason;
          break;
        }
        // Run now may have started a run while the gate was asked: it took
        // this follow-up, or its run is still starting (one at a time).
        if (this.starting[schedule.id]) break;
        if (this.takenFollowUps.has(f.id)) continue;
        this.takenFollowUps.add(f.id);
        await this.startFollowUp(schedule, f);
      }
    }
    this.waiting = waiting;
  }

  /** Why the schedule can't start another thread now, or null. */
  private async roomFor(schedule: SkillSchedule): Promise<string | null> {
    const open = this.openThreads(schedule);
    if (open >= schedule.maxOpen) return open === 1 ? '1 thread from it is still open' : `${open} threads from it are still open`;
    const gate = await automationGate.checkThread(schedule.agentId, this.threadIds);
    return gate.open ? null : gateReason(gate);
  }

  private async startFollowUp(schedule: SkillSchedule, f: FollowUp): Promise<void> {
    this.starting = { ...this.starting, [schedule.id]: 'schedule' };
    try {
      const result = await this.startRun({ ...schedule, followUpId: f.id }, false, followUpRunPrompt(schedule, f));
      if ('error' in result) {
        const what = f.source ? `issue #${f.source.number}` : `the follow-up "${f.title}"`;
        sessionStore.setError(`Automation "${schedule.skill}" didn't start a thread for ${what}: ${sentence(result.error)}`);
        await this.record(schedule.id, { error: result.error });
        return;
      }
      await this.record(schedule.id, { sessionId: result.id });
    } finally {
      const { [schedule.id]: _, ...rest } = this.starting;
      this.starting = rest;
    }
  }

  /** Stop the follow-up timer (tests). */
  stopForTests(): void {
    if (this.followUpTimer) clearInterval(this.followUpTimer);
    this.followUpTimer = null;
    this.takenFollowUps.clear();
    this.waiting = {};
  }

  /** A run main says is due. Skipped until the window has its threads back;
   *  one for a schedule this window doesn't have yet (the list failed to
   *  load) fetches the list first. */
  private async runDue(id: string): Promise<void> {
    // Main's fallback can start the scheduler before the restore is done
    // (or when it failed): the cap would count none of the threads yet.
    if (!this.restored) {
      await this.record(id, { skipped: 'Grove was still restoring its threads' });
      return;
    }
    let schedule = this.list.find((s) => s.id === id);
    if (!schedule) {
      await this.load(0);
      schedule = this.list.find((s) => s.id === id);
    }
    if (schedule) await this.run(schedule, { scheduled: true });
    else console.warn(`[schedules] ${id} is due but isn't in the list (deleted meanwhile?)`);
  }

  /** Run a schedule now (Run now) or because it is due, and note what
   *  happened. Returns whether a thread started. */
  async run(schedule: SkillSchedule, { scheduled = false } = {}): Promise<boolean> {
    const already = this.starting[schedule.id];
    if (already) {
      // Run now twice: the second click does nothing. Due while a run still
      // starts: that run stands in for it.
      if (scheduled) await this.record(schedule.id, { skipped: already === 'hand' ? 'a run by hand was starting' : 'the last run was still starting' });
      return false;
    }
    if (scheduled && !sessionStore.repos.includes(schedule.repoPath)) {
      // Kept until deleted in the Scheduled tab, and runs again if the
      // project comes back: noted each time, no toast.
      await this.record(schedule.id, { skipped: 'its project was removed' });
      return false;
    }
    await agentsStore.load();
    if (this.turnedOff(schedule)) {
      if (scheduled) await this.record(schedule.id, { skipped: `the "${schedule.skill}" skill is turned off` });
      else sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: it's turned off. Turn it back on in Skills to run it.`);
      return false;
    }
    if (scheduled) {
      const open = this.openThreads(schedule);
      if (open >= schedule.maxOpen) {
        // The cap working as set: noted, no toast.
        await this.record(schedule.id, { skipped: open === 1 ? '1 thread from it is still open' : `${open} threads from it are still open` });
        return false;
      }
      // Paused, the plan close to its limit, or enough automation threads
      // running (docs/inbox-plan.md): noted, no toast. Run now isn't held.
      const gate = await automationGate.checkThread(schedule.agentId, this.threadIds);
      if (!gate.open) {
        await this.record(schedule.id, { skipped: gateReason(gate) });
        return false;
      }
    }
    // Run now on an automation that takes follow-ups (left in Grove, or
    // issues it found on GitHub): its next one, gate or not.
    const kind = scheduleTrigger(schedule).kind;
    const followUp = kind !== 'timing'
      ? followUpsToStart(schedule, followUpsStore.list, this.takenFollowUps)[0]
      : undefined;
    if (kind !== 'timing' && !followUp) {
      sessionStore.setError(kind === 'githubLabel'
        ? `Automation "${schedule.skill}" has no labelled issue waiting to start. Grove checks GitHub every 5 minutes.`
        : `Automation "${schedule.skill}" has no follow-up waiting to start.`);
      return false;
    }
    if (followUp) this.takenFollowUps.add(followUp.id);
    this.starting = { ...this.starting, [schedule.id]: scheduled ? 'schedule' : 'hand' };
    try {
      const result = followUp
        ? await this.startRun({ ...schedule, followUpId: followUp.id }, !scheduled, followUpRunPrompt(schedule, followUp))
        : await this.startRun(schedule, !scheduled);
      if ('error' in result) {
        sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: ${sentence(result.error)}`);
        await this.record(schedule.id, { error: result.error });
        return false;
      }
      await this.record(schedule.id, { sessionId: result.id });
      return true;
    } finally {
      const { [schedule.id]: _, ...rest } = this.starting;
      this.starting = rest;
    }
  }

  private async record(id: string, outcome: Omit<ScheduleOutcome, 'at'>): Promise<void> {
    try {
      const saved = await window.groveBench.recordSkillScheduleRun(id, outcome);
      if (saved) this.put(saved);
    } catch (err) {
      console.error('Failed to note a scheduled run:', err);
    }
  }

  private put(schedule: SkillSchedule): void {
    const i = this.list.findIndex((s) => s.id === schedule.id);
    this.list = i === -1 ? [...this.list, schedule] : this.list.map((s) => (s.id === schedule.id ? schedule : s));
  }
}

/** A reason as the end of a sentence: one full stop, whatever main sent. */
function sentence(reason: string): string {
  return `${reason.replace(/\.+$/, '')}.`;
}

/** A follow-up an automation will start once there is room. */
export interface QueuedFollowUp {
  schedule: SkillSchedule;
  followUp: FollowUp;
  reason: string;
}

/** What the schedule form edits: the schedule without what main keeps
 *  about its runs. A plain copy, safe to send over IPC. */
export function scheduleFields(schedule: SkillSchedule): SkillScheduleInput {
  const { scheduledFrom: _f, checkedThrough: _c, lastOutcome: _o, sessionIds: _s, importedIssues: _i, ...fields } = $state.snapshot(schedule);
  return fields;
}

export const schedulesStore = new SchedulesStore();
