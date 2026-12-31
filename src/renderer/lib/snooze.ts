/** The times the snooze dialog offers, and how a time is written. */
import { dayStart, formatSentTime } from './message-dates.js';

const HOUR_MS = 3_600_000;
const MORNING = 9;
const EVENING = 18;

/** `hour` o'clock, `days` calendar days from `now`. */
function at(now: number, days: number, hour: number): number {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

export interface SnoozeChoice {
  label: string;
  until: number;
}

export function snoozeChoices(now: number): SnoozeChoice[] {
  const toMonday = (8 - new Date(now).getDay()) % 7 || 7;
  const evening = at(now, 0, EVENING);
  return [
    { label: 'In an hour', until: now + HOUR_MS },
    // Not when it is about to be, or has been.
    ...(evening - now > HOUR_MS ? [{ label: 'This evening', until: evening }] : []),
    { label: 'Tomorrow', until: at(now, 1, MORNING) },
    // On a Sunday that is tomorrow.
    ...(toMonday > 1 ? [{ label: 'Next week', until: at(now, toMonday, MORNING) }] : []),
  ];
}

/** When a snooze ends, short enough for a row: the time alone today, with
 *  the weekday in the next six days, else with the date. */
export function formatSnoozeTime(until: number, now: number): string {
  const time = formatSentTime(until);
  if (dayStart(until) <= dayStart(now)) return time;
  const near = until < at(now, 7, 0);
  const day = new Date(until).toLocaleDateString(undefined, near ? { weekday: 'short' } : { day: 'numeric', month: 'short' });
  return `${day} ${time}`;
}

/** A time as a datetime-local input has it: local, to the minute. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
