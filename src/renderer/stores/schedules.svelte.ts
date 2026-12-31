import { CONTROL_IDS } from '../../shared/types.js';
import { MAX_FAILED_OPEN, skillMissingReason, skillRunPrompt, type ScheduleRunReport, type SkillMissing, type SkillRun, type SkillRunTarget, type SkillSchedule, type SkillScheduleInput } from '../../shared/skill-schedules.js';
import { store as sessionStore } from './sessions.svelte.js';
import { draftStore, type ThreadStart } from './draft.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { notifyScheduleFailed } from '../lib/os-notify.js';
import { threadFailed } from '../lib/session-sprite-state.js';

/** How often, and how many times, to ask again while app-state.json can't be
 *  read (a passing lock, usually an antivirus scan). */
const LOAD_RETRY_MS = 1000;
const LOAD_ATTEMPTS = 5;

/**
 * Skills run in a new thread: once, by hand (Run in the Skills popover), or
 * on a schedule main keeps (main/skill-schedules.ts). By hand, the thread
 * opens; on a schedule it starts without taking the screen, and not at all
 * while the schedule has `maxOpen` threads still open, or MAX_FAILED_OPEN
 * failed ones.
 */
class SchedulesStore {
  list = $state<SkillSchedule[]>([]);
  /** Whether `list` is what main has: not until it has loaded, or when it
   *  couldn't be read, so an empty one isn't taken for "none". */
  listState = $state<'loading' | 'loaded' | 'failed'>('loading');
  /** Schedules whose run is starting, and who started it: Run now, or the
   *  schedule. Run now can't start two at once. */
  starting = $state<Record<string, 'hand' | 'schedule'>>({});
  /** Skills being run once, by hand (skillRunKey), so a second click on Run
   *  doesn't start, and pay for, another thread. */
  startingSkills = $state<string[]>([]);
  private started = false;
  /** The window has its threads back, so the open-thread cap can count them
   *  (markRestored). */
  restored = false;

  init(): void {
    if (this.started) return;
    this.started = true;
    window.groveBench.onSkillSchedulesChanged((list) => this.setList(list));
    window.groveBench.onSkillScheduleDue((id) => void this.runDue(id));
    void this.load();
  }

  private setList(list: SkillSchedule[]): void {
    this.list = list;
    this.listState = 'loaded';
  }

  async load(retryMs = LOAD_RETRY_MS): Promise<void> {
    if (this.listState === 'failed') this.listState = 'loading';
    for (let attempt = 1; attempt <= LOAD_ATTEMPTS; attempt++) {
      try {
        const list = await window.groveBench.listSkillSchedules();
        if (list) {
          this.setList(list);
          return;
        }
      } catch (err) {
        console.warn('[schedules] could not load the schedules:', err);
      }
      if (attempt < LOAD_ATTEMPTS) await new Promise((r) => setTimeout(r, retryMs));
    }
    console.warn('[schedules] app-state.json stayed unreadable');
    if (this.listState === 'loading') this.listState = 'failed';
  }

  forRepo(repoPath: string): SkillSchedule[] {
    return this.list.filter((s) => s.repoPath === repoPath);
  }

  async save(input: SkillScheduleInput): Promise<SkillSchedule> {
    const saved = await window.groveBench.saveSkillSchedule($state.snapshot(input));
    this.put(saved);
    return saved;
  }

  async remove(id: string): Promise<void> {
    await window.groveBench.deleteSkillSchedule(id);
    this.list = this.list.filter((s) => s.id !== id);
  }

  /** The schedule's threads still in the Threads list: not closed or
   *  deleted. Threads waiting to reconnect after a restart or a wake count.
   *  `failed`: how many of them show as failed (red): the agent couldn't
   *  start, or the last turn ended with an error or a crash. */
  private openOnes(schedule: SkillSchedule): { open: string[]; failed: number } {
    const ids = new Set(schedule.sessionIds);
    const open = sessionStore.sessions.filter((s) => ids.has(s.id) && sessionStore.isOpenTab(s));
    return { open: open.map((s) => s.id), failed: open.filter((s) => s.status === 'error' || threadFailed(s)).length };
  }

  openThreads(schedule: SkillSchedule): number {
    return this.openOnes(schedule).open.length;
  }

  /** Tell a user in another app that a scheduled run started no thread. Once
   *  for the same reason in a row: an hourly schedule would say it all night. */
  private notifyNoStart(schedule: SkillSchedule, reason: string, opts?: { said: boolean }): void {
    if (reason === (schedule.lastOutcome?.error ?? schedule.lastOutcome?.skipped)) return;
    notifyScheduleFailed(`Scheduled skill "${schedule.skill}"`, `Didn't start a thread: ${sentence(reason)}`, opts);
  }

  /** Whether the schedule's skill is one Grove turned off for its agent
   *  (Claude Code), so a thread started for it couldn't use it. */
  turnedOff(schedule: Pick<SkillSchedule, 'agentId' | 'skill'>): boolean {
    return agentsStore.loaded && agentsStore.supports(schedule.agentId, 'skills')
      && (settingsStore.current.disabledSkills ?? []).includes(schedule.skill);
  }

  /** Why a new thread wouldn't have a run's skill. Null when it would, or
   *  when that can't be told: the run then goes ahead, and its thread warns
   *  if the agent has no such skill. */
  async missing({ repoPath, agentId, skill, start, fromFile }: SkillRunTarget): Promise<SkillMissing | null> {
    try {
      return await window.groveBench.skillMissing({ repoPath, agentId, skill, start, ...(fromFile ? { fromFile } : {}) });
    } catch (err) {
      console.warn(`[schedules] couldn't check the skill "${skill}":`, err);
      return null;
    }
  }

  /** Start a thread that runs the skill, on its own agent only. A refusal
   *  comes back with its reason rather than as a toast, and so does a start
   *  that threw. */
  private async startRun(run: SkillRun & { model?: string }, focus: boolean): Promise<ThreadStart> {
    try {
      return await draftStore.startThreadFor({
        repoPath: run.repoPath,
        text: skillRunPrompt(run),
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

  /** Whether a run of the skill by hand is starting. */
  startingSkill(run: Pick<SkillRun, 'repoPath' | 'agentId' | 'skill'>): boolean {
    return this.startingSkills.includes(skillRunKey(run));
  }

  /** Run a skill once, by hand: its thread opens. Returns whether it
   *  started; pressed again meanwhile, nothing more does. */
  async runSkill(run: SkillRun & { model?: string }): Promise<boolean> {
    if (this.startingSkill(run)) return false;
    const key = skillRunKey(run);
    this.startingSkills = [...this.startingSkills, key];
    try {
      const missing = await this.missing(run);
      const result = missing ? { error: skillMissingReason(missing) } : await this.startRun(run, true);
      if ('error' in result) sessionStore.setError(`Skill "${run.skill}" didn't start a thread: ${sentence(result.error)}`);
      return 'id' in result;
    } finally {
      this.startingSkills = this.startingSkills.filter((k) => k !== key);
    }
  }

  /** Called once the window has restored its threads (App.svelte). */
  markRestored(): void {
    this.restored = true;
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
    // Before anything is waited for, or a second click gets in meanwhile.
    this.starting = { ...this.starting, [schedule.id]: scheduled ? 'schedule' : 'hand' };
    try {
      return await this.start(schedule, scheduled);
    } finally {
      const { [schedule.id]: _, ...rest } = this.starting;
      this.starting = rest;
    }
  }

  /** What run does once no other run of the schedule is starting. */
  private async start(schedule: SkillSchedule, scheduled: boolean): Promise<boolean> {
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
      const { open: all, failed } = this.openOnes(schedule);
      const open = all.length - failed;
      if (open >= schedule.maxOpen) {
        // The cap working as set: noted, no toast.
        await this.record(schedule.id, { skipped: open === 1 ? '1 thread from it is still open' : `${open} threads from it are still open` });
        return false;
      }
      if (failed >= MAX_FAILED_OPEN) {
        const skipped = `${failed} threads from it failed and are still open`;
        this.notifyNoStart(schedule, skipped);
        await this.record(schedule.id, { skipped });
        return false;
      }
    }
    const missing = await this.missing(schedule);
    if (missing) {
      const skipped = skillMissingReason(missing);
      if (scheduled) {
        this.notifyNoStart(schedule, skipped);
        await this.record(schedule.id, { skipped });
      } else {
        sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: ${sentence(skipped)}`);
      }
      return false;
    }
    const result = await this.startRun(schedule, !scheduled);
    if ('error' in result) {
      sessionStore.setError(`Scheduled skill "${schedule.skill}" didn't start a thread: ${sentence(result.error)}`);
      if (scheduled) this.notifyNoStart(schedule, result.error, { said: true });
      await this.record(schedule.id, { error: result.error });
      return false;
    }
    const { open } = this.openOnes(this.list.find((s) => s.id === schedule.id) ?? schedule);
    await this.record(schedule.id, { sessionId: result.id, ...(open.length > 0 ? { open } : {}) });
    return true;
  }

  private async record(id: string, outcome: ScheduleRunReport): Promise<void> {
    try {
      const saved = await window.groveBench.recordSkillScheduleRun(id, outcome);
      if (saved) this.put(saved);
    } catch (err) {
      console.error('Failed to note a scheduled run:', err);
    }
  }

  private put(schedule: SkillSchedule): void {
    // It can be read again: the rest of the list, too.
    if (this.listState === 'failed') void this.load();
    const i = this.list.findIndex((s) => s.id === schedule.id);
    this.list = i === -1 ? [...this.list, schedule] : this.list.map((s) => (s.id === schedule.id ? schedule : s));
  }
}

const skillRunKey = (run: Pick<SkillRun, 'repoPath' | 'agentId' | 'skill'>) => [run.repoPath, run.agentId, run.skill].join('\n');

/** A reason as the end of a sentence: one full stop, whatever main sent. */
function sentence(reason: string): string {
  return `${reason.replace(/\.+$/, '')}.`;
}

export const schedulesStore = new SchedulesStore();
