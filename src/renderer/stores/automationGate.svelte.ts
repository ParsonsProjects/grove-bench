import { checkGate, type GateAccount, type GateResult, type GateSettings } from '../../shared/automation-gate.js';
import { formatResetTime } from '../lib/reset-time.js';
import { store as sessionStore } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { usageStore } from './usage.svelte.js';
import { messageStore } from './messages.svelte.js';
import { triageForSprite } from '../lib/session-triage.js';
import { sessionSpriteState } from '../lib/session-sprite-state.js';

/**
 * The gate's inputs from the app (docs/inbox-plan.md, shared/automation-gate.ts):
 * the settings, each account's plan figures, and which automation threads
 * are running. Callers say which threads automations started (schedules
 * store), so this store needs nothing from them.
 */
class AutomationGateStore {
  get settings(): GateSettings {
    const s = settingsStore.current;
    return {
      paused: s.automationsPaused ?? false,
      fiveHourPercent: s.automationFiveHourPercent ?? 60,
      weeklyPercent: s.automationWeeklyPercent ?? 70,
      maxThreads: s.maxAutomationThreads ?? 2,
    };
  }

  get paused(): boolean {
    return this.settings.paused;
  }

  /** Pause or resume automatic work, saved at once. */
  setPaused(paused: boolean): Promise<void> {
    return settingsStore.updateNow({ automationsPaused: paused });
  }

  /** The automation threads that are running: working, or waiting on your
   *  answer to a permission or question (they go back to work once
   *  answered). Not one that failed or was cut off: it goes nowhere until
   *  you look, so it doesn't hold up the rest. On one account, if given. */
  running(threadIds: ReadonlySet<string>, accountId?: string): string[] {
    return sessionStore.sessions
      .filter((s) => threadIds.has(s.id) && (accountId === undefined || this.accountOf(s.agentType) === accountId))
      .filter((s) => {
        const state = sessionSpriteState(s);
        if (triageForSprite(state) === 'working') return true;
        // A prompt to answer, not a failure or a turn cut off by a restart.
        return (state === 'permission' || state === 'asking') && messageStore.needsInput(s.id);
      })
      .map((s) => s.id);
  }

  /** The automation threads in a turn now (not waiting on you), on one
   *  account: what brings that account fresh plan figures. */
  private working(threadIds: ReadonlySet<string>, accountId: string): number {
    return sessionStore.sessions.filter((s) => threadIds.has(s.id) && this.accountOf(s.agentType) === accountId
      && triageForSprite(sessionSpriteState(s)) === 'working').length;
  }

  /** The account an agent id runs on: the id itself, or the default agent's
   *  for none. */
  accountOf(agentId: string | null | undefined): string {
    return agentId || agentsStore.defaultId || '';
  }

  /** `pending`: the agent of each automation run still starting, whose
   *  thread isn't listed yet; it will be working once it is. */
  private account(accountId: string, threadIds: ReadonlySet<string>, pending: readonly string[] = []): GateAccount {
    return {
      reportsPlan: agentsStore.declares(accountId, 'usage'),
      usage: usageStore.get(accountId),
      working: this.working(threadIds, accountId) + pending.filter((a) => this.accountOf(a) === accountId).length,
    };
  }

  /** May an automation start a new thread on this agent now? Reads the
   *  account's saved figures first when none are here yet. `pending`, the
   *  agent of each run still starting, counts as running. */
  async checkThread(agentId: string, threadIds: ReadonlySet<string>, pending: readonly string[] = [], now = Date.now()): Promise<GateResult> {
    const accountId = this.accountOf(agentId);
    await usageStore.loadCached(accountId);
    return checkGate({
      work: 'thread', settings: this.settings, account: this.account(accountId, threadIds, pending),
      running: this.running(threadIds).length + pending.length, now,
    });
  }

  /** Read the agents and each one's saved figures, so an automatic turn
   *  doesn't wait for them after a start (checkTurn). */
  async warm(): Promise<void> {
    await agentsStore.load();
    await Promise.all(agentsStore.list.map((a) => usageStore.loadCached(this.accountOf(a.id))));
  }

  /** May Grove send an automatic turn into this open thread now? Not while
   *  the agents or the account's saved figures are still being read: they
   *  may say it is over a limit. */
  checkTurn(sessionId: string, now = Date.now()): GateResult {
    // As the rest of the gate counts it: no agent type is the default agent.
    const accountId = this.accountOf(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType);
    if (!agentsStore.loaded || !usageStore.known(accountId)) {
      // Read them for next time: the turn waits and goes out on a later
      // check (prStore's runPendingAuto).
      void agentsStore.load();
      void usageStore.loadCached(accountId);
      return this.settings.paused ? { open: false, reason: 'paused' } : { open: false, reason: 'loading' };
    }
    return checkGate({ work: 'turn', settings: this.settings, account: this.account(accountId, new Set()), running: 0, now });
  }
}

/** Why the gate holds work back, as the end of "didn't start: …". */
export function gateReason(result: GateResult, now = Date.now()): string {
  if (result.open) return '';
  switch (result.reason) {
    case 'paused':
      return 'automations are paused';
    case 'cap':
      return result.running === 1 ? '1 automation thread is running, the most at once' : `${result.running} automation threads are running, the most at once`;
    case 'plan':
      return `the ${result.window} plan window is at ${result.percent}%, and automatic work stops at ${result.limit}%`
        + (result.until ? ` (it resets ${formatResetTime(result.until, now)})` : '');
    case 'loading':
      return 'Grove Bench is still reading the plan figures';
    case 'stale':
      return 'the plan figures are out of date, and a thread from an automation is already working, which brings fresh ones';
  }
}

export const automationGate = new AutomationGateStore();
