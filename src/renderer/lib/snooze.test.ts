import { describe, it, expect } from 'vitest';
import { formatSentTime } from './message-dates.js';
import { formatSnoozeTime, snoozeChoices, toLocalInput } from './snooze.js';

/** Local times, so the tests hold in any time zone. 2026-03-04 is a Wednesday. */
const on = (day: number, hour: number, minute = 0) => new Date(2026, 2, day, hour, minute).getTime();
const choices = (now: number) => Object.fromEntries(snoozeChoices(now).map((c) => [c.label, c.until]));

describe('snoozeChoices', () => {
  it('offers an hour, the evening, tomorrow and Monday', () => {
    expect(choices(on(4, 10, 20))).toEqual({
      'In an hour': on(4, 11, 20),
      'This evening': on(4, 18),
      Tomorrow: on(5, 9),
      'Next week': on(9, 9),
    });
  });

  it('leaves out the evening once it is an hour away or less', () => {
    expect(choices(on(4, 16, 59))).toHaveProperty('This evening');
    expect(choices(on(4, 17))).not.toHaveProperty('This evening');
    expect(choices(on(4, 22))).not.toHaveProperty('This evening');
  });

  it('goes a whole week on from a Monday, and leaves next week out on a Sunday, when it is tomorrow', () => {
    expect(choices(on(2, 10))['Next week']).toBe(on(9, 9));
    expect(choices(on(8, 10))).not.toHaveProperty('Next week');
    expect(choices(on(8, 10)).Tomorrow).toBe(on(9, 9));
  });
});

describe('formatSnoozeTime', () => {
  const now = on(4, 10);

  it('gives the time alone today, a weekday this week, and a date after', () => {
    expect(formatSnoozeTime(on(4, 18), now)).toBe(formatSentTime(on(4, 18)));
    const weekday = (d: number) => new Date(d).toLocaleDateString(undefined, { weekday: 'short' });
    expect(formatSnoozeTime(on(10, 9), now)).toBe(`${weekday(on(10, 9))} ${formatSentTime(on(10, 9))}`);
    // The same weekday a week on would read as today's.
    expect(formatSnoozeTime(on(11, 9), now)).not.toContain(weekday(on(11, 9)));
  });
});

describe('toLocalInput', () => {
  it('is what a datetime-local input reads back as the same minute', () => {
    expect(toLocalInput(on(4, 9, 5))).toBe('2026-03-04T09:05');
    expect(new Date(toLocalInput(on(4, 9, 5))).getTime()).toBe(on(4, 9, 5));
  });
});
