import type { LogLevel } from '../../shared/types.js';

/** One entry of the app log, with the lines under it (an error's stack). */
export interface LogEntry {
  /** Its place in the log, oldest first. */
  id: number;
  at: number;
  level: LogLevel | 'error';
  message: string;
  /** As it is in the file. */
  raw: string;
}

/** `[^]`, not `.`: a program's output can have a bare \r in it. */
const ENTRY = /^\[(\d{4}-\d\d-\d\dT[\d:.]+Z)\] \[(DEBUG|INFO|WARN|ERROR)\] ?([^]*)$/;

/** The log's text (logger.ts, formatMessage) as entries, oldest first. */
export function parseAppLog(text: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ENTRY.exec(line);
    if (m) {
      entries.push({ id: entries.length, at: Date.parse(m[1]), level: m[2].toLowerCase() as LogEntry['level'], message: m[3], raw: line });
    } else if (line && entries.length > 0) {
      const last = entries[entries.length - 1];
      last.message += `\n${line}`;
      last.raw += `\n${line}`;
    }
  }
  return entries;
}

const RANK: Record<LogEntry['level'], number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** The entries at `least` or worse with every word of the query in them,
 *  newest first. */
export function filterAppLog(entries: readonly LogEntry[], least: LogEntry['level'], query: string): LogEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (RANK[e.level] < RANK[least]) return false;
    if (words.length === 0) return true;
    const text = e.raw.toLowerCase();
    return words.every((w) => text.includes(w));
  }).reverse();
}
