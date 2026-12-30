import { describe, it, expect } from 'vitest';
import { barLabel, formatAgentTime, rangeSince, usageBars, usageMeasure } from './usage-report.js';

/** Runs `fn` in the time zone `tz`, then puts back the one before: by name
 *  first, as Windows Node keeps the zone when TZ is only deleted. */
function inTimeZone(tz: string, fn: () => void) {
  const env = process.env.TZ;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = tz;
  try {
    fn();
  } finally {
    process.env.TZ = env ?? zone;
    if (env === undefined) delete process.env.TZ;
  }
}

describe('rangeSince', () => {
  const now = new Date(2026, 10, 17, 15, 30).getTime();

  it('starts today at local midnight', () => {
    expect(rangeSince('today', now)).toBe(new Date(2026, 10, 17).getTime());
  });

  it('counts today among the days of a longer range', () => {
    expect(rangeSince('week', now)).toBe(new Date(2026, 10, 11).getTime());
    expect(rangeSince('month', now)).toBe(new Date(2026, 9, 19).getTime());
  });

  it('has no start for all time', () => {
    expect(rangeSince('all', now)).toBeNull();
  });
});

describe('formatAgentTime', () => {
  it('reads as seconds, minutes, or hours and minutes', () => {
    expect(formatAgentTime(0)).toBe('0s');
    expect(formatAgentTime(42_400)).toBe('42s');
    expect(formatAgentTime(12 * 60_000 + 20_000)).toBe('12m');
    expect(formatAgentTime(3 * 3_600_000 + 12 * 60_000)).toBe('3h 12m');
    expect(formatAgentTime(-5)).toBe('0s');
  });
});

describe('usageBars', () => {
  const now = new Date(2026, 10, 17, 15, 30).getTime();
  const used = (day: string, usd = 1, turns = 2) => ({ day, usd, input: 1000, output: 100, ms: 5000, turns });

  it('fills days with no turns with zero, from the start of the range to today', () => {
    const { unit, bars } = usageBars([used('2026-11-12', 1.5), used('2026-11-15')], rangeSince('week', now), now);
    expect(unit).toBe('day');
    expect(bars.map((b) => b.from)).toEqual(['2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
    expect(bars.map((b) => b.usd)).toEqual([0, 1.5, 0, 0, 1, 0, 0]);
    expect(bars[1]).toMatchObject({ input: 1000, output: 100, turns: 2 });
  });

  it('starts all time at the first day with a turn', () => {
    expect(usageBars([used('2026-11-14')], null, now).bars.map((b) => b.from)).toEqual(['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
    expect(usageBars([], null, now).bars).toEqual([]);
  });

  // New York's clocks go forward on 8 March and back on 1 November; Santiago
  // skips midnight on 6 September
  it.each([
    ['America/New_York', new Date(2026, 2, 12, 12)],
    ['America/New_York', new Date(2026, 10, 5, 12)],
    ['America/Santiago', new Date(2026, 8, 10, 12)],
  ])('has each day once when the clocks change in %s', (zone, date) => {
    const [y, m, d] = [date.getFullYear(), date.getMonth(), date.getDate()];
    inTimeZone(zone, () => {
      const local = new Date(y, m, d, 0, 30).getTime();
      const days = usageBars([], rangeSince('week', local), local).bars.map((b) => Number(b.from.slice(8)));
      expect(days).toHaveLength(7);
      expect(new Set(days).size).toBe(7);
      expect(days.at(-1)).toBe(d);
    });
  });

  it('groups a long range into weeks from Monday, keeping the totals', () => {
    // 1 June and 17 November 2026 are a Monday and a Tuesday
    const { unit, bars } = usageBars([used('2026-06-03'), used('2026-06-07'), used('2026-06-08'), used('2026-11-17')], null, now);
    expect(unit).toBe('week');
    expect(bars).toHaveLength(25);
    expect(bars[0]).toMatchObject({ from: '2026-06-03', to: '2026-06-07', usd: 2, input: 2000, turns: 4 });
    expect(bars[1]).toMatchObject({ from: '2026-06-08', to: '2026-06-14', usd: 1 });
    expect(bars.at(-1)).toMatchObject({ from: '2026-11-16', to: '2026-11-17', usd: 1 });
  });

  it('groups years into months', () => {
    const { unit, bars } = usageBars([used('2025-01-20'), used('2026-11-02')], null, now);
    expect(unit).toBe('month');
    expect(bars).toHaveLength(23);
    expect(bars[0]).toMatchObject({ from: '2025-01-20', to: '2025-01-31', usd: 1 });
    expect(barLabel(bars[0], unit, now)).toMatch(/January.*2025/);
  });

  it('measures cost, or tokens when nothing cost anything, and nothing with one bar in use', () => {
    const bars = (...days: ReturnType<typeof used>[]) => usageBars(days, rangeSince('week', now), now).bars;
    expect(usageMeasure(bars(used('2026-11-12'), used('2026-11-15', 0)))).toBe('cost');
    expect(usageMeasure(bars(used('2026-11-12', 0), used('2026-11-15', 0)))).toBe('tokens');
    expect(usageMeasure(bars(used('2026-11-12')))).toBeNull();
    expect(usageMeasure(bars({ ...used('2026-11-12', 0), input: 0, output: 0 }, { ...used('2026-11-13', 0), input: 0, output: 0 }))).toBeNull();
    expect(usageMeasure([])).toBeNull();
  });
});
