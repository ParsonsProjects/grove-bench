import type { AgentEvent, ProviderUsage, UsageWindow } from './types.js';

type RateLimitEvent = Extract<AgentEvent, { type: 'rate_limit' }>;

/** Labels for the plan windows Claude reports, shared by full fetches and the
 *  rate-limit events in between so a window reads the same either way. */
const WINDOW_LABELS: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
  seven_day_overage_included: 'Weekly · some models',
  extra_usage: 'Extra usage',
  overage: 'Extra usage',
};

export function usageWindowLabel(id: string): string {
  return WINDOW_LABELS[id] ?? id.replace(/_/g, ' ');
}

/** The window a rate-limit event is about, by the id a full fetch gives it:
 *  the events have their own names for extra usage and for the weekly limit
 *  of single models, which a fetch names after the model. */
function windowIdOf(rateLimitType: string, windows: readonly UsageWindow[]): string {
  if (rateLimitType === 'overage') return 'extra_usage';
  if (rateLimitType === 'seven_day_overage_included') {
    const models = windows.filter((w) => w.id.startsWith('model:'));
    // With several, the event doesn't say which.
    if (models.length === 1) return models[0].id;
  }
  return rateLimitType;
}

/**
 * Fold a rate-limit event into a provider's usage snapshot: updates the
 * matching window (or adds one) and stamps `updatedAt`, leaving `fetchedAt`
 * alone so the next full fetch still happens. Returns `current` unchanged when
 * the event carries no utilization or window.
 */
export function applyRateLimit(current: ProviderUsage | null, event: RateLimitEvent, now = Date.now()): ProviderUsage | null {
  if (event.utilization === undefined || !event.rateLimitType) return current;
  const incoming: UsageWindow = {
    id: windowIdOf(event.rateLimitType, current?.windows ?? []),
    label: usageWindowLabel(event.rateLimitType),
    utilization: Math.max(0, Math.min(1, event.utilization)),
    ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}),
  };
  if (!current) return { available: true, windows: [incoming], fetchedAt: 0, updatedAt: now };
  const known = current.windows.some((w) => w.id === incoming.id);
  const windows = known
    ? current.windows.map((w) => w.id === incoming.id
      ? { ...w, utilization: incoming.utilization, resetsAt: incoming.resetsAt ?? w.resetsAt }
      : w)
    : [...current.windows, incoming];
  return { ...current, available: true, windows, updatedAt: now };
}

/** When the snapshot last changed, by a full fetch or a rate-limit event. */
export function usageUpdatedAt(usage: ProviderUsage): number {
  return Math.max(usage.fetchedAt, usage.updatedAt ?? 0);
}

/** True once a window's reset time has passed: its figure is from before
 *  the reset, so it no longer says how much is used. */
export function windowHasReset(window: UsageWindow, now = Date.now()): boolean {
  return window.resetsAt !== undefined && window.resetsAt * 1000 <= now;
}

/**
 * The windows of `next` that reached `percent` since `prev`: at or over it
 * now, and under it before, reset since, or not reported then. Empty when
 * the alert is off (0). For the plan usage alert.
 */
export function windowsReaching(prev: ProviderUsage | null, next: ProviderUsage, percent: number, now = Date.now()): UsageWindow[] {
  if (!(percent > 0) || !next.available) return [];
  const level = percent / 100;
  return next.windows.filter((w) => {
    if (windowHasReset(w, now) || w.utilization < level) return false;
    const before = prev?.windows.find((p) => p.id === w.id);
    return !before || windowHasReset(before, now) || before.utilization < level;
  });
}
