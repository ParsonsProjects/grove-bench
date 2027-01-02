import { describe, it, expect, vi } from 'vitest';
import type { UsageRecord } from '../shared/types.js';
import { summarize, type ThreadLabel } from './usage-ledger.js';

const run = vi.hoisted(() => vi.fn());
vi.mock('./process-host.js', () => ({ runProcess: run }));
vi.mock('electron', () => ({ app: { getSystemLocale: () => 'de-DE' } }));

import { csvMarksIn, readCsvMarks, usageCsv, usageFileName, type CsvMarks } from './usage-csv.js';

const COMMAS: CsvMarks = { separator: ',', decimal: '.' };
const SEMICOLONS: CsvMarks = { separator: ';', decimal: ',' };

const rec = (extra: Partial<UsageRecord> = {}): UsageRecord => ({
  thread: 't1', agent: 'claude-code', usd: 1, tokens: { input: 100, output: 10 }, ms: 1500, ...extra,
});
const at = (day: number, hours = 0, minutes = 0, seconds = 0) => new Date(2026, 5, day, hours, minutes, seconds).getTime();
const labels = new Map<string, ThreadLabel>([['t1', { title: 'Now named', repoPath: 'C:\\repo', agent: 'claude-code' }]]);

/** A CSV file's rows of cells, header first (RFC 4180). */
function parse(text: string): string[][] {
  const rows: string[][] = [[]];
  for (const [, quoted, bare, end] of text.replace(/^\uFEFF/, '').matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/g)) {
    rows.at(-1)!.push(quoted !== undefined ? quoted.replace(/""/g, '"') : bare);
    if (end === '\r\n') rows.push([]);
  }
  return rows.slice(0, -1);
}
const rowsOf = (records: UsageRecord[], since: number | null = null, named = labels) => parse(usageCsv(records, since, named, COMMAS).text).slice(1);

describe('usageCsv', () => {
  it('writes a row per turn, oldest first, as a file Excel reads as UTF-8', () => {
    const { text, rows } = usageCsv([
      rec({ at: at(10, 15, 4, 5), title: 'Old name', models: [{ model: 'opus', input: 100, output: 10, costUsd: 1 }] }),
      rec({ at: at(9), usd: 0.25 }),
    ], null, labels, COMMAS);
    expect(text).toBe('\uFEFF' + [
      'Date,Time,Thread,Thread ID,Project,Agent,Model,Cost (USD),Tokens in,Tokens out,Seconds,Turns',
      '2026-06-09,00:00:00,Now named,t1,C:\\repo,claude-code,,0.25,100,10,1.5,1',
      '2026-06-10,15:04:05,Now named,t1,C:\\repo,claude-code,opus,1,100,10,1.5,1',
      '',
    ].join('\r\n'));
    expect(rows).toBe(2);
  });

  it('gives each model its share, and the turn and its time to the first', () => {
    const rows = rowsOf([rec({ at: at(9), models: [
      { model: 'opus', input: 80, output: 8, costUsd: 0.9 },
      { model: 'haiku', input: 20, output: 2, costUsd: 0.1 },
    ] })]);
    expect(rows.map((r) => r.slice(6))).toEqual([
      ['opus', '0.9', '80', '8', '1.5', '1'],
      ['haiku', '0.1', '20', '2', '0', '0'],
    ]);
  });

  it('adds up to the dialog\'s totals, whatever a split says', () => {
    const records = [
      rec({ at: at(9), usd: 0.3, models: [{ model: 'opus', input: 70, output: 7, costUsd: 0.1 }, { model: 'haiku', input: 30, output: 3, costUsd: 0.2 }] }),
      // A model left out of the split, a split with no costs, and one with too much.
      rec({ at: at(10), models: [{ model: 'opus', input: 50, output: 5, costUsd: 0.5 }] }),
      rec({ at: at(10), models: [{ model: 'opus', input: 60, output: 5 }, { model: 'haiku', input: 40, output: 5 }] }),
      rec({ at: at(11), models: [{ model: 'opus', input: 10, output: 1, costUsd: 0.1 }, { model: 'haiku', input: 110, output: 11, costUsd: 1.1 }] }),
      rec({ usd: 0.123456 }),
    ];
    for (const since of [null, at(10)]) {
      const rows = rowsOf(records, since);
      const sum = (column: number) => rows.reduce((total, r) => total + Number(r[column]), 0);
      const { total } = summarize(records, since, labels);
      expect(sum(7)).toBeCloseTo(total.usd, 9);
      expect([sum(8), sum(9), sum(10), sum(11)]).toEqual([total.input, total.output, total.ms / 1000, total.turns]);
    }
  });

  it('counts what an agent used between turns as no turn, as the dialog does', () => {
    const records = [rec({ at: at(9) }), rec({ at: at(9, 1), betweenTurns: true })];
    expect(rowsOf(records).map((row) => row.at(-1))).toEqual(['1', '0']);
    expect(summarize(records, null, labels).total.turns).toBe(1);
    // A range with nothing else still has its line.
    expect(rowsOf(records.slice(1), at(9)).map((row) => [row[7], row.at(-1)])).toEqual([[String(records[1].usd), '0']]);
  });

  it('puts undated turns last with no date, and only in all time', () => {
    const records = [rec({ usd: 3 }), rec({ at: at(9), usd: 1 }), rec({ usd: 4 }), rec({ at: at(8), usd: 2 })];
    expect(rowsOf(records).map((r) => [r[0], r[1], r[7]])).toEqual([
      ['2026-06-08', '00:00:00', '2'], ['2026-06-09', '00:00:00', '1'], ['', '', '3'], ['', '', '4'],
    ]);
    expect(rowsOf(records, at(9)).map((r) => r[0])).toEqual(['2026-06-09']);
  });

  it('leaves out of a range what the dialog does: a turn dated later than now', () => {
    const records = [rec({ at: at(9), usd: 1 }), rec({ at: at(20), usd: 2 })];
    expect(usageCsv(records, at(8), labels, COMMAS, at(10)).rows).toBe(1);
    expect(usageCsv(records, null, labels, COMMAS, at(10)).rows).toBe(2);
  });

  it('names a removed thread by its latest title on every row', () => {
    const rows = rowsOf([
      rec({ thread: 'gone', at: at(9), title: 'Latest', repoPath: '/new' }),
      rec({ thread: 'gone', at: at(8), title: 'Older', repoPath: '/old' }),
    ]);
    expect(rows.map((r) => r.slice(2, 5))).toEqual([['Latest', 'gone', '/new'], ['Latest', 'gone', '/new']]);
  });

  it('quotes commas, quotes and line breaks', () => {
    const title = 'Fix "login", then\r\nlogout';
    const { text } = usageCsv([rec({ thread: 'gone', at: at(9), title })], null, labels, COMMAS);
    expect(text).toContain(',"Fix ""login"", then\r\nlogout",gone,');
    expect(parse(text)[1][2]).toBe(title);
  });

  it('keeps a title or model from running as a formula, and leaves figures alone', () => {
    const titles = ['=HYPERLINK("http://x","y")', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1'];
    const rows = rowsOf(titles.map((title, i) => rec({ thread: `gone${i}`, at: at(9, i), title, usd: 0.0000004, models: [{ model: '=m', input: 100, output: 10 }] })));
    expect(rows.map((r) => r[2])).toEqual(titles.map((t) => `'${t}`));
    expect(rows[0].slice(6)).toEqual(["'=m", '4e-7', '100', '10', '1.5', '1']);
    expect(rowsOf([rec({ thread: 'gone', title: 'a = b' })])[0][2]).toBe('a = b');
  });

  // Where the list separator is a semicolon, Excel splits an unquoted line
  // there, and quotes that open mid-cell don't hold one together.
  it('keeps a formula after a semicolon, tab or line break in a title from running', () => {
    const cell = (title: string) => rowsOf([rec({ thread: 'gone', title })])[0][2];
    expect(cell('Fix login;=1+1')).toBe("Fix login;'=1+1");
    expect(cell('Fix;; "@SUM(A1)"')).toBe("Fix;;' \"@SUM(A1)\"");
    expect(cell('Fix\n+1')).toBe("Fix\n'+1");
    expect(cell('Fix\t-1')).toBe("Fix\t'-1");
    expect(cell('Fix a; then b - c')).toBe('Fix a; then b - c');
  });

  it('writes the separator and decimal mark it is given, quoting a title with that separator', () => {
    const csv = (title: string) => usageCsv([rec({ thread: 'gone', title, usd: 0.25 })], null, labels, SEMICOLONS).text.split('\r\n');
    expect(csv('a, b')[0]).toBe('\uFEFFDate;Time;Thread;Thread ID;Project;Agent;Model;Cost (USD);Tokens in;Tokens out;Seconds;Turns');
    expect(csv('a, b')[1]).toBe(';;a, b;gone;;claude-code;;0,25;100;10;1,5;1');
    expect(csv('a; b')[1]).toBe(';;"a; b";gone;;claude-code;;0,25;100;10;1,5;1');
    // Opened where the list separator is a comma, it would be split there.
    expect(csv('Fix,=1+1')[1]).toContain(";Fix,'=1+1;");
    expect(csv('=1+1')[1]).toContain(";'=1+1;");
  });

  it('is only the header when nothing ran', () => {
    expect(usageCsv([], null, labels, COMMAS).rows).toBe(0);
    expect(rowsOf([])).toEqual([]);
  });
});

describe('csvMarksIn', () => {
  /** What reg.exe prints of the regional format. */
  const printed = (values: Record<string, string>) => ['', 'HKEY_CURRENT_USER\\Control Panel\\International', ...Object.entries(values).map(([k, v]) => `    ${k}    REG_SZ    ${v}`), '', ''].join('\r\n');

  it("takes the regional format's own list separator and decimal symbol", () => {
    expect(csvMarksIn(printed({ sDecimal: ',', sList: ';', sMonDecimalSep: '.' }), 'en-US')).toEqual(SEMICOLONS);
    expect(csvMarksIn(printed({ sDecimal: '.', sList: ',', sMonDecimalSep: ',' }), 'de-DE')).toEqual(COMMAS);
    // Swiss German has both.
    expect(csvMarksIn(printed({ sDecimal: '.', sList: ';' }), 'en-US')).toEqual({ separator: ';', decimal: '.' });
  });

  it('never uses the decimal mark between cells, or a separator it does not know', () => {
    expect(csvMarksIn(printed({ sDecimal: ',', sList: ',' }), 'en-US')).toEqual(SEMICOLONS);
    expect(csvMarksIn(printed({ sDecimal: '.', sList: '?' }), 'en-US')).toEqual(COMMAS);
  });

  it('goes by the locale without them', () => {
    expect(csvMarksIn('', 'de-DE')).toEqual(SEMICOLONS);
    expect(csvMarksIn('', 'en-GB')).toEqual(COMMAS);
  });
});

describe('readCsvMarks', () => {
  it("asks reg.exe, and goes by Windows' locale when it can't", async () => {
    run.mockResolvedValueOnce({ stdout: '    sDecimal    REG_SZ    .\r\n    sList    REG_SZ    ,\r\n' });
    expect(await readCsvMarks()).toEqual(COMMAS);
    expect(run).toHaveBeenLastCalledWith(expect.stringMatching(/\\System32\\reg\.exe$/), ['query', 'HKCU\\Control Panel\\International'], expect.anything());
    run.mockRejectedValueOnce(new Error('Registry editing has been disabled by your administrator'));
    expect(await readCsvMarks()).toEqual(SEMICOLONS);
  });
});

describe('usageFileName', () => {
  it('says which days the file covers', () => {
    const now = at(10, 15);
    expect(usageFileName(at(10), now)).toBe('grove-usage-2026-06-10.csv');
    expect(usageFileName(at(4), now)).toBe('grove-usage-2026-06-04-to-2026-06-10.csv');
    expect(usageFileName(null, now)).toBe('grove-usage-all-time-to-2026-06-10.csv');
  });
});
