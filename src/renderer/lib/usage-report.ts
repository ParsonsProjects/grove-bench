import type { UsageSummary } from '../../shared/types.js';
import { localDay } from '../../shared/limits.js';

/** The ranges the Usage dialog offers, in order. */
export const USAGE_RANGES = [
  { id: 'today', label: 'Today', days: 1 },
  { id: 'week', label: '7 days', days: 7 },
  { id: 'month', label: '30 days', days: 30 },
  { id: 'all', label: 'All time', days: null },
] as const;

export type UsageRange = (typeof USAGE_RANGES)[number]['id'];

/** Where a range starts (epoch ms): local midnight, `days - 1` days back,
 *  so "7 days" is today and the six before it. Null for all time. */
export function rangeSince(range: UsageRange, now = Date.now()): number | null {
  const days = USAGE_RANGES.find((r) => r.id === range)?.days ?? null;
  if (days === null) return null;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

/** Agent time as "3h 12m", "12m", "42s" or "0s". */
export function formatAgentTime(ms: number): string {
  const seconds = Math.round(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/** One bar of the chart: a day, or a week or month of them. */
export interface UsageBar {
  /** Its first and last day (YYYY-MM-DD). The range can cut a week or month short. */
  from: string;
  to: string;
  usd: number;
  input: number;
  output: number;
  turns: number;
}

export type UsageBarUnit = 'day' | 'week' | 'month';

/** Past this many bars, a longer unit is used: at 300px wide each is 5px. */
const MAX_BARS = 60;

/** A YYYY-MM-DD day as a date. Noon, as some places skip midnight when the
 *  clocks change. */
function dayDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

/** The bar a day goes in: itself, its week's Monday, or its month. */
function barKey(day: string, unit: UsageBarUnit): string {
  if (unit === 'day') return day;
  if (unit === 'month') return day.slice(0, 7);
  const date = dayDate(day);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return localDay(date.getTime());
}

/** Bars from `since` (or the first day with a turn, for all time) to today,
 *  zero where nothing ran, in the shortest unit that keeps them few enough. */
export function usageBars(days: UsageSummary['byDay'], since: number | null, now = Date.now()): { unit: UsageBarUnit; bars: UsageBar[] } {
  const first = since !== null ? localDay(since) : days[0]?.day;
  if (!first) return { unit: 'day', bars: [] };

  // Steps through the calendar, not by 24 hours, which would skip or repeat
  // a day when the clocks change
  const today = localDay(now);
  const calendar: string[] = [];
  for (const date = dayDate(first); localDay(date.getTime()) <= today; date.setDate(date.getDate() + 1)) {
    calendar.push(localDay(date.getTime()));
  }

  const unit: UsageBarUnit = calendar.length <= MAX_BARS ? 'day' : calendar.length <= MAX_BARS * 7 ? 'week' : 'month';
  const used = new Map(days.map((d) => [d.day, d]));
  const bars = new Map<string, UsageBar>();
  for (const day of calendar) {
    const key = barKey(day, unit);
    let bar = bars.get(key);
    if (!bar) bars.set(key, bar = { from: day, to: day, usd: 0, input: 0, output: 0, turns: 0 });
    bar.to = day;
    const d = used.get(day);
    if (!d) continue;
    bar.usd += d.usd;
    bar.input += d.input;
    bar.output += d.output;
    bar.turns += d.turns;
  }
  return { unit, bars: [...bars.values()] };
}

/** What the bars show: cost, or tokens when no agent reported a cost. Null
 *  when there is nothing to compare: fewer than two bars with a turn. */
export function usageMeasure(bars: UsageBar[]): 'cost' | 'tokens' | null {
  if (bars.filter((b) => b.turns > 0).length < 2) return null;
  if (bars.some((b) => b.usd > 0)) return 'cost';
  return bars.some((b) => b.input + b.output > 0) ? 'tokens' : null;
}

/** A day as "3 Nov", with the year when it isn't this one. */
export function dayLabel(day: string, now = Date.now(), weekday = false): string {
  const date = dayDate(day);
  return date.toLocaleDateString(undefined, {
    weekday: weekday ? 'short' : undefined,
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric',
  });
}

/** The days a bar covers: "Tue 3 Nov", "2 Nov to 8 Nov" or "November 2026". */
export function barLabel(bar: UsageBar, unit: UsageBarUnit, now = Date.now()): string {
  if (unit === 'month') return dayDate(bar.from).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  if (bar.from === bar.to) return dayLabel(bar.from, now, true);
  return `${dayLabel(bar.from, now)} to ${dayLabel(bar.to, now)}`;
}
