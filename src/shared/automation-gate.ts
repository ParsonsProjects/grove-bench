import type { ProviderUsage } from './types.js';
import { usageUpdatedAt, windowHasReset } from './usage.js';

/**
 * The gate (docs/inbox-plan.md): asked before Grove starts work by itself,
 * so automatic work can't use up a Claude plan. Two kinds of work ask it:
 * a new thread an automation starts (a scheduled skill), and an automatic
 * turn in a thread that is already open (PR auto mode). Anything you start
 * or answer yourself never asks.
 */

/** Plan figures older than this, with nothing newer coming, are stale. */
export const STALE_USAGE_MS = 15 * 60_000;

export interface GateSettings {
  /** Pause pressed: no automatic work starts. */
  paused: boolean;
  /** Percent of the 5-hour window at which automatic work stops. 0: no limit. */
  fiveHourPercent: number;
  /** The same for the weekly windows (all models, and per model). */
  weeklyPercent: number;
  /** Automation threads running at once, at most. 0: no limit. */
  maxThreads: number;
}

/** The account the work would run on: one per agent, each Claude account
 *  being an agent of its own with its own plan windows. */
export interface GateAccount {
  /** Whether the agent reports plan usage (Claude Code does). */
  reportsPlan: boolean;
  /** Its figures, as last fetched or saved. Null when none are known. */
  usage: ProviderUsage | null;
  /** Automation threads working on it now: in a turn, which fetches fresh
   *  figures. Not one waiting on you, which fetches none until answered. */
  working: number;
}

export interface GateInput {
  work: 'thread' | 'turn';
  settings: GateSettings;
  account: GateAccount;
  /** Automation threads running now, on every account. */
  running: number;
  now: number;
}

export type GateClosed =
  | { open: false; reason: 'paused' }
  | { open: false; reason: 'cap'; running: number; max: number }
  /** `until` is the window's reset, in epoch seconds, when known. */
  | { open: false; reason: 'plan'; window: string; percent: number; limit: number; until?: number }
  /** The figures are stale and a thread already runs on the account: its
   *  first turn brings fresh ones. */
  | { open: false; reason: 'stale' }
  /** The agents or the saved figures aren't read yet (just after a start):
   *  an automatic turn waits for them, as they may say it's over a limit. */
  | { open: false; reason: 'loading' };

export type GateResult = { open: true } | GateClosed;

const OPEN: GateResult = { open: true };

/** The limit, in percent, that applies to a plan window, or 0 for none.
 *  Weekly windows are `seven_day` (all models), `seven_day_opus` and the
 *  like, and the per-model ones Claude names `model:<name>`
 *  (mapClaudeUsage). Extra usage has no limit here. */
export function windowLimit(id: string, settings: Pick<GateSettings, 'fiveHourPercent' | 'weeklyPercent'>): number {
  if (id === 'five_hour') return settings.fiveHourPercent;
  if (id.startsWith('seven_day') || id.startsWith('model:')) return settings.weeklyPercent;
  return 0;
}

/** The plan window that holds work back, if any: of those at or over their
 *  limit, the one that resets last, since the work waits for all of them. */
function planClosed(usage: ProviderUsage, settings: GateSettings, now: number): GateClosed | null {
  let worst: Extract<GateClosed, { reason: 'plan' }> | null = null;
  for (const w of usage.windows) {
    const limit = windowLimit(w.id, settings);
    if (!(limit > 0) || windowHasReset(w, now)) continue;
    const percent = Math.round(w.utilization * 100);
    if (percent < limit) continue;
    if (!worst || (w.resetsAt ?? Infinity) > (worst.until ?? Infinity)) {
      worst = { open: false, reason: 'plan', window: w.label, percent, limit, ...(w.resetsAt ? { until: w.resetsAt } : {}) };
    }
  }
  return worst;
}

/** Whether automatic work may start now, and why not. */
export function checkGate({ work, settings, account, running, now }: GateInput): GateResult {
  if (settings.paused) return { open: false, reason: 'paused' };
  if (work === 'thread' && settings.maxThreads > 0 && running >= settings.maxThreads) {
    return { open: false, reason: 'cap', running, max: settings.maxThreads };
  }
  // No plan to use up: an API key, or an agent with no plan figures.
  if (!account.reportsPlan || account.usage?.available === false) return OPEN;
  const usage = account.usage;
  if (usage) {
    const plan = planClosed(usage, settings, now);
    if (plan) return plan;
  }
  // Stale or unknown figures: one new thread may start on the account, and
  // its first turn fetches fresh ones. A turn in an open thread does that
  // itself, so it goes ahead.
  const stale = !usage || now - usageUpdatedAt(usage) > STALE_USAGE_MS;
  if (work === 'thread' && stale && account.working > 0) return { open: false, reason: 'stale' };
  return OPEN;
}
