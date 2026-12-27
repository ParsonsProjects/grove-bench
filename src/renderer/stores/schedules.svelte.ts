import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { CONTROL_IDS } from '../../shared/types.js';
import {
  allowsAutoMode, followUpRunPrompt, followUpsToStart, scheduleTrigger, skillRunPrompt,
  type AutomationTrigger, type ScheduleOutcome, type SkillRun, type SkillSchedule, type SkillScheduleInput,
} from '../../shared/skill-schedules.js';
import { FOLLOW_UP_ENDED_BEFORE_START, type FollowUp } from '../../shared/follow-ups.js';
import { followUpsStore } from './followUps.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { draftStore, THREAD_CLOSED_WHILE_STARTING, type ThreadStart } from './draft.svelte.js';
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
  /** Follow-up checks, one after another (checkFollowUps). */
  private followUpChain: Promise<void> = Promise.resolve();
  /** Each start's checks and the note that it is starting, one start at a
   *  time (decide), so two can't both find the last room. Only that: the
   *  launch itself (a worktree, an install) runs outside it, as a slow or
   *  stuck one must not hold up every later run. */
  private deciding: Promise<unknown> = Promise.resolve();
  /** Schedules whose thread is launching and not listed yet (pendingAgents). */
  private launching = new Set<string>();
  /** Follow-ups a run was started for this session of the app. */
  // Reactive, so the queue (below) drops one as soon as it is taken.
  private takenFollowUps = new SvelteSet<string>();
  /** Automations whose last start failed, with why and how they stood then
   *  (failedStamp). Held until edited, Run now starts one, or Grove
   *  restarts: the cause (an agent removed, a broken project) usually
   *  lasts, so trying the next follow-up would fail too, and a failing
   *  start doesn't repeat every minute. Its follow-ups stay waiting. */
  private failed = new SvelteMap<string, { stamp: string; error: string }>();
  /** Threads each schedule started since the window opened. Its own
   *  sessionIds have them too once main has saved the run, which can fail or
   *  wait (a locked file): the limits must count them meanwhile. */
  private startedHere = new SvelteMap<string, readonly string[]>();
  /** Why a follow-up automation's next follow-up waits, by schedule: kept
   *  here, not saved, as it changes every minute. */
  waiting = $state<Record<string, string>>({});
  private followUpTimer: ReturnType<typeof setInterval> | null = null;
  /** The check asked for and not begun yet (checkFollowUps). */
  private followUpCheck: ReturnType<typeof setTimeout> | null = null;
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
      // Each on its own: decide keeps two from taking the same room.
      this.runDue(id).catch((err: unknown) => {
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
   * with why they wait. The Automatic work popover in the title bar lists it
   * (TitleBarAutomations).
   * "starting soon" until the next check has looked at it.
   */
  get queue(): QueuedFollowUp[] {
    const queued: QueuedFollowUp[] = [];
    for (const schedule of this.list) {
      if (scheduleTrigger(schedule).kind === 'timing') continue;
      const reason = schedule.paused ? 'its automation is paused'
        : !sessionStore.repos.includes(schedule.repoPath) ? 'its project was removed'
        : this.turnedOff(schedule) ? 'its skill is turned off'
        : this.failedReason(schedule) ?? this.waiting[schedule.id] ?? 'starting soon';
      for (const followUp of followUpsToStart(schedule, followUpsStore.list, this.unavailable, this.chainedThreadIds)) {
        queued.push({ schedule, followUp, reason });
      }
    }
    return queued;
  }

  /** The schedule that started `sessionId`, if one did (among the threads
   *  each remembers, its last MAX_SCHEDULE_SESSIONS). */
  startedBy(sessionId: string): SkillSchedule | undefined {
    return this.list.find((s) => this.idsOf(s).includes(sessionId));
  }

  /** The threads the schedule started, as far as is known. */
  private idsOf(schedule: SkillSchedule): string[] {
    return [...schedule.sessionIds, ...(this.startedHere.get(schedule.id) ?? [])];
  }

  /** Count a thread the schedule started, and note the run in main. */
  private recordStarted(scheduleId: string, sessionId: string): Promise<void> {
    this.startedHere.set(scheduleId, [...(this.startedHere.get(scheduleId) ?? []), sessionId]);
    return this.record(scheduleId, { sessionId });
  }

  async remove(id: string): Promise<void> {
    await window.groveBench.deleteSkillSchedule(id);
    this.list = this.list.filter((s) => s.id !== id);
  }

  /** The schedule's threads still in the Threads list: not closed or
   *  deleted. Threads waiting to reconnect after a restart or a wake count. */
  openThreads(schedule: SkillSchedule): number {
    const ids = new Set(this.idsOf(schedule));
    return sessionStore.sessions.filter((s) => ids.has(s.id) && sessionStore.isOpenTab(s)).length;
  }

  /** Every thread a schedule started: the automation threads the gate
   *  counts against its cap (automationGate). */
  get threadIds(): Set<string> {
    return new Set(this.list.flatMap((s) => this.idsOf(s)));
  }

  /** The threads automations started from a follow-up or an issue: the
   *  follow-ups they leave wait for a person, so automations can't keep
   *  starting each other (followUpsToStart). A timed run's follow-ups can
   *  still start one: the clock, not a chain, starts those runs. */
  get chainedThreadIds(): Set<string> {
    return new Set(this.list.filter((s) => scheduleTrigger(s).kind !== 'timing').flatMap((s) => this.idsOf(s)));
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
  private async startRun(run: SkillRun & { model?: string; followUpId?: string; trigger?: AutomationTrigger }, focus: boolean, text = skillRunPrompt(run)): Promise<ThreadStart> {
    // The agent's own default may be Auto too.
    const mode = run.permissionMode || settingsStore.current.adapterDefaults?.[run.agentId]?.[CONTROL_IDS.permissionMode];
    const permissionMode = mode === 'auto' && !allowsAutoMode(run) ? 'default' : run.permissionMode;
    try {
      return await draftStore.startThreadFor({
        repoPath: run.repoPath,
        text,
        ...(run.followUpId ? { followUpId: run.followUpId, byAutomation: true } : {}),
        ...(allowsAutoMode(run) ? {} : { askFirst: true }),
        agentId: run.agentId,
        ...(run.model ? { model: run.model } : {}),
        start: run.start === 'folder' ? { kind: 'folder' } : { kind: 'new', branchName: '', baseBranch: '' },
        ...(permissionMode ? { controls: { [CONTROL_IDS.permissionMode]: permissionMode } } : {}),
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
    void automationGate.warm();
    this.checkFollowUps();
  }

  /** Start what follow-up triggers have waiting, soon and once however
   *  often it's asked, after any scheduled run still starting. */
  checkFollowUps(): void {
    if (this.followUpCheck) return;
    this.followUpCheck = setTimeout(() => {
      this.followUpCheck = null;
      this.followUpChain = this.followUpChain.then(() => this.runFollowUps()).catch((err: unknown) => {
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
    for (const { id } of automations) {
      // Looked up afresh for each start, which can take a while: meanwhile
      // you may have paused, changed or deleted the automation, or closed or
      // started one of its follow-ups yourself.
      for (let next = this.nextFor(id); next; next = this.nextFor(id)) {
        const first = next;
        const step = await this.decide(async () => {
          const reason = await this.roomFor(first.schedule);
          // Run now may have started a run while the gate was asked, and its
          // run is still starting (one at a time).
          if (this.starting[id]) return 'stop';
          const now = this.nextFor(id);
          if (now?.schedule !== first.schedule || now.followUp.id !== first.followUp.id) return 'again';
          if (reason) {
            waiting[id] = reason;
            return 'stop';
          }
          this.takenFollowUps.add(now.followUp.id);
          this.starting = { ...this.starting, [id]: 'schedule' };
          this.launching.add(id);
          return now;
        });
        if (step === 'stop') break;
        if (step === 'again') continue;
        if (!await this.startFollowUp(step.schedule, step.followUp)) break;
      }
    }
    this.waiting = waiting;
  }

  /** The automation as it is now with the follow-up it starts next, or null
   *  when it starts none: nothing waits, or it is paused, deleted or can't
   *  run. */
  private nextFor(id: string): { schedule: SkillSchedule; followUp: FollowUp } | null {
    const schedule = this.list.find((s) => s.id === id);
    if (!schedule || schedule.paused || !sessionStore.repos.includes(schedule.repoPath) || this.turnedOff(schedule)) return null;
    if (this.heldAfterFailure(schedule)) return null;
    const followUp = followUpsToStart(schedule, followUpsStore.list, this.unavailable, this.chainedThreadIds)[0];
    return followUp ? { schedule, followUp } : null;
  }

  /** What a start depends on: a change to any of these may fix a failure. */
  private failedStamp(schedule: SkillSchedule): string {
    const { agentId, repoPath, skill, start, permissionMode, note, trigger } = schedule;
    return JSON.stringify({ agentId, repoPath, skill, start, permissionMode, note, trigger });
  }

  /** Why the automation's last start failed, while it is held for it. */
  private heldAfterFailure(schedule: SkillSchedule): string | null {
    const failed = this.failed.get(schedule.id);
    return failed && failed.stamp === this.failedStamp(schedule) ? failed.error : null;
  }

  private failedReason(schedule: SkillSchedule): string | null {
    const error = this.heldAfterFailure(schedule);
    return error === null ? null : `its last start failed: ${sentence(error)} Edit it or use Run now to try again`;
  }

  /** Why the schedule can't start another thread now, or null. */
  private async roomFor(schedule: SkillSchedule): Promise<string | null> {
    const open = this.openThreads(schedule);
    if (open >= schedule.maxOpen) return open === 1 ? '1 thread from it is still open' : `${open} threads from it are still open`;
    const gate = await automationGate.checkThread(schedule.agentId, this.threadIds, this.pendingAgents);
    return gate.open ? null : gateReason(gate);
  }

  /** Follow-ups no automation takes now: started or failed this run, or in
   *  your hands (a draft open on one, or its thread starting). */
  private get unavailable(): Set<string> {
    return new Set([...this.takenFollowUps, ...draftStore.followUpsInHand()]);
  }

  /** Run `fn` once the checks before it are done, and no other with it. */
  private decide<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.deciding.then(fn);
    this.deciding = run.catch(() => undefined);
    return run;
  }

  /** The agent of each run still starting: its thread isn't counted yet,
   *  so the gate counts it from these. */
  private get pendingAgents(): string[] {
    return [...this.launching].flatMap((id) => {
      const schedule = this.list.find((s) => s.id === id);
      return schedule ? [schedule.agentId] : [];
    });
  }

  /** Start a thread for the follow-up, already noted as starting (decide).
   *  False when it failed: the automation is then held (failed) and the
   *  follow-up waits again. */
  private async startFollowUp(schedule: SkillSchedule, f: FollowUp): Promise<boolean> {
    try {
      const result = await this.startRun({ ...schedule, followUpId: f.id }, false, followUpRunPrompt(schedule, f));
      // Listed now, or never: counted from here as any other thread.
      this.launching.delete(schedule.id);
      // Closed or done meanwhile (its issue lost the label, say): nothing
      // was made, and nothing failed.
      if ('error' in result && result.error.includes(FOLLOW_UP_ENDED_BEFORE_START)) {
        this.takenFollowUps.delete(f.id);
        return false;
      }
      // You closed its thread as it started: not a failure, and it stays
      // taken, so it isn't started again until Grove restarts.
      if ('error' in result && result.error === THREAD_CLOSED_WHILE_STARTING) return false;
      if ('error' in result) {
        const what = f.source ? `issue #${f.source.number}` : `the follow-up "${f.title}"`;
        sessionStore.setError(`Automation "${schedule.skill}" didn't start a thread for ${what}: ${sentence(result.error)}`);
        this.failed.set(schedule.id, { stamp: this.failedStamp(schedule), error: result.error });
        this.takenFollowUps.delete(f.id);
        await this.record(schedule.id, { error: result.error });
        return false;
      }
      this.failed.delete(schedule.id);
      await this.recordStarted(schedule.id, result.id);
      return true;
    } finally {
      this.launching.delete(schedule.id);
      const { [schedule.id]: _, ...rest } = this.starting;
      this.starting = rest;
    }
  }

  /** Stop the follow-up timers and forget what was started (tests). */
  stopForTests(): void {
    if (this.followUpTimer) clearInterval(this.followUpTimer);
    this.followUpTimer = null;
    if (this.followUpCheck) clearTimeout(this.followUpCheck);
    this.followUpCheck = null;
    this.takenFollowUps.clear();
    this.failed.clear();
    this.deciding = Promise.resolve();
    this.launching.clear();
    this.followUpChain = Promise.resolve();
    this.startedHere.clear();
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
    // The checks, and noting the run as starting, one start at a time, Run
    // now too: else it could pick a follow-up while a check that already
    // picked one is asking the gate, and both would start.
    const go = await this.decide(() => this.mayRun(schedule, scheduled));
    if (!go) return false;
    const { followUp } = go;
    try {
      const result = followUp
        ? await this.startRun({ ...schedule, followUpId: followUp.id }, !scheduled, followUpRunPrompt(schedule, followUp))
        : await this.startRun(schedule, !scheduled);
      this.launching.delete(schedule.id);
      // You closed its thread as it started: nothing failed.
      if ('error' in result && result.error === THREAD_CLOSED_WHILE_STARTING) return false;
      if ('error' in result) {
        sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: ${sentence(result.error)}`);
        // The follow-up waits again, for when the cause is fixed.
        if (followUp) this.takenFollowUps.delete(followUp.id);
        await this.record(schedule.id, { error: result.error });
        return false;
      }
      // It started, so whatever failed before is fixed.
      this.failed.delete(schedule.id);
      await this.recordStarted(schedule.id, result.id);
      return true;
    } finally {
      this.launching.delete(schedule.id);
      const { [schedule.id]: _, ...rest } = this.starting;
      this.starting = rest;
    }
  }

  /** Whether the run may start, saying why not; when it may, it is noted
   *  as starting, with the follow-up it starts, if any. */
  private async mayRun(schedule: SkillSchedule, scheduled: boolean): Promise<{ followUp: FollowUp | undefined } | null> {
    const already = this.starting[schedule.id];
    if (already) {
      // Run now twice: the second click does nothing. Due while a run still
      // starts: that run stands in for it.
      if (scheduled) await this.record(schedule.id, { skipped: already === 'hand' ? 'a run by hand was starting' : 'the last run was still starting' });
      return null;
    }
    if (scheduled && !sessionStore.repos.includes(schedule.repoPath)) {
      // Kept until deleted in the Scheduled tab, and runs again if the
      // project comes back: noted each time, no toast.
      await this.record(schedule.id, { skipped: 'its project was removed' });
      return null;
    }
    await agentsStore.load();
    if (this.turnedOff(schedule)) {
      if (scheduled) await this.record(schedule.id, { skipped: `the "${schedule.skill}" skill is turned off` });
      else sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: it's turned off. Turn it back on in Skills to run it.`);
      return null;
    }
    if (scheduled) {
      const open = this.openThreads(schedule);
      if (open >= schedule.maxOpen) {
        // The cap working as set: noted, no toast.
        await this.record(schedule.id, { skipped: open === 1 ? '1 thread from it is still open' : `${open} threads from it are still open` });
        return null;
      }
      // Paused, the plan close to its limit, or enough automation threads
      // running (docs/inbox-plan.md): noted, no toast. Run now isn't held.
      const gate = await automationGate.checkThread(schedule.agentId, this.threadIds, this.pendingAgents);
      if (!gate.open) {
        await this.record(schedule.id, { skipped: gateReason(gate) });
        return null;
      }
    }
    // Run now on an automation that takes follow-ups (left in Grove, or
    // issues it found on GitHub): its next one, gate or not.
    const kind = scheduleTrigger(schedule).kind;
    const followUp = kind !== 'timing'
      ? followUpsToStart(schedule, followUpsStore.list, this.unavailable, this.chainedThreadIds)[0]
      : undefined;
    if (kind !== 'timing' && !followUp) {
      sessionStore.setError(kind === 'githubLabel'
        ? `Automation "${schedule.skill}" has no labelled issue waiting to start. Grove checks GitHub every 5 minutes.`
        : `Automation "${schedule.skill}" has no follow-up waiting to start.`);
      return null;
    }
    if (followUp) this.takenFollowUps.add(followUp.id);
    this.starting = { ...this.starting, [schedule.id]: scheduled ? 'schedule' : 'hand' };
    this.launching.add(schedule.id);
    return { followUp };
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
