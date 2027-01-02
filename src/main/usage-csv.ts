/**
 * The Usage dialog's figures as a CSV file for a spreadsheet: a row per
 * turn, or per model where a turn's cost and tokens are split between
 * several. Adding up a column gives the dialog's total for the range.
 */
import path from 'node:path';
import { app } from 'electron';
import type { ModelTurnUsage, UsageRecord } from '../shared/types.js';
import { localDay, nonNegative } from '../shared/limits.js';
import { runProcess } from './process-host.js';
import { inRange, modelShares, summarize, type ThreadLabel } from './usage-ledger.js';

const COLUMNS = ['Date', 'Time', 'Thread', 'Thread ID', 'Project', 'Agent', 'Model', 'Cost (USD)', 'Tokens in', 'Tokens out', 'Seconds', 'Turns'];

/** Excel reads a CSV file as UTF-8 only when it starts with this. */
const BOM = '\uFEFF';

/** What goes between cells, and the decimal mark in figures. */
export interface CsvMarks {
  separator: ',' | ';' | '|';
  decimal: '.' | ',';
}

/** The marks Excel opens a CSV file with by double-click: the list separator
 *  and decimal symbol of Windows' regional format, from what reg.exe
 *  `printed` of it. Without them, `locale`'s decimal mark and the separator
 *  that goes with it. */
export function csvMarksIn(printed: string, locale: string): CsvMarks {
  const value = (name: string) => new RegExp(`^ +${name} +REG_SZ +(\\S+) *\\r?$`, 'm').exec(printed)?.[1];
  const symbol = value('sDecimal') ?? new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value;
  const decimal = symbol === ',' ? ',' : '.';
  const list = value('sList');
  // Excel takes a semicolon when both are commas.
  const separator = (list === ',' && decimal === '.') || list === ';' || list === '|' ? list : decimal === ',' ? ';' : ',';
  return { separator, decimal };
}

/** The marks for this PC, read each time: the user can change them. */
export async function readCsvMarks(): Promise<CsvMarks> {
  let printed = '';
  try {
    const reg = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    printed = (await runProcess(reg, ['query', 'HKCU\\Control Panel\\International'], { timeout: 5000 })).stdout;
  } catch { /* an administrator can turn reg.exe off: go by the locale */ }
  return csvMarksIn(printed, app.getSystemLocale());
}

/** `text` as a cell. Titles come from prompts and agents, and a spreadsheet
 *  runs a cell that starts like a formula: an apostrophe in front makes it
 *  text. After a line break, a tab or another separator than the file's too:
 *  on a PC whose list separator that is, Excel starts a new cell there,
 *  whatever the quotes say. */
function textCell(text: string, separator: CsvMarks['separator']): string {
  const safe = text.replace(/(^|[,;|\t\r\n])(?=["\s]*[=+\-@])|^(?=[\t\r\n])/g, (_, before: string | undefined) => (before === separator ? before : `${before ?? ''}'`));
  return /["\r\n]/.test(safe) || safe.includes(separator) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A figure without the noise adding up fractions leaves (0.30000000000000004). */
const numberCell = (n: number, decimal: CsvMarks['decimal']): string => String(Number(n.toFixed(9))).replace('.', decimal);

/** The local time of day, as HH:MM:SS. */
function localTime(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** A turn's shares, which add up to the turn: whatever the split leaves out
 *  (or has too much of) goes to the first, the main model. Splits are made
 *  to add up, so this only matters for one that was damaged. */
function wholeShares(r: UsageRecord): Required<ModelTurnUsage>[] {
  const shares = modelShares(r).map((s) => ({
    model: s.model, input: nonNegative(s.input), output: nonNegative(s.output), costUsd: nonNegative(s.costUsd),
  }));
  const [first, ...rest] = shares;
  first.input = rest.reduce((left, s) => left - s.input, r.tokens.input);
  first.output = rest.reduce((left, s) => left - s.output, r.tokens.output);
  first.costUsd = rest.reduce((left, s) => left - s.costUsd, r.usd);
  return shares;
}

/** The turns of `records` from `since` (epoch ms; null for all time) as
 *  CSV with `marks`, oldest first and those with no date last, and how many
 *  rows that is. Threads are named as the dialog names them. */
export function usageCsv(
  records: readonly UsageRecord[],
  since: number | null,
  labels: ReadonlyMap<string, ThreadLabel>,
  { separator, decimal }: CsvMarks,
  now = Date.now(),
): { text: string; rows: number } {
  const threads = new Map(summarize(records, since, labels, now).byThread.map((t) => [t.thread, t]));
  const turns = records.filter((r) => inRange(r, since, now))
    .sort((a, b) => (a.at === undefined || b.at === undefined ? Number(a.at === undefined) - Number(b.at === undefined) : a.at - b.at));

  const lines = [COLUMNS.join(separator)];
  for (const r of turns) {
    const thread = threads.get(r.thread);
    const about = [
      r.at === undefined ? '' : localDay(r.at),
      r.at === undefined ? '' : localTime(r.at),
      ...[thread?.title ?? '', r.thread, thread?.repoPath ?? '', r.agent].map((text) => textCell(text, separator)),
    ];
    wholeShares(r).forEach((share, i) => {
      // The turn and its time count once, on its main model, as in the dialog.
      const figures = [share.costUsd, share.input, share.output, i === 0 ? r.ms / 1000 : 0, i === 0 && !r.betweenTurns ? 1 : 0];
      lines.push([...about, textCell(share.model, separator), ...figures.map((n) => numberCell(n, decimal))].join(separator));
    });
  }
  return { text: BOM + lines.join('\r\n') + '\r\n', rows: lines.length - 1 };
}

/** The file name to suggest: the days it covers, up to today. */
export function usageFileName(since: number | null, now = Date.now()): string {
  const today = localDay(now);
  const from = since === null ? 'all-time' : localDay(since);
  return `grove-usage-${from === today ? today : `${from}-to-${today}`}.csv`;
}
