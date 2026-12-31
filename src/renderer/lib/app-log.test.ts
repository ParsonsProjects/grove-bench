import { describe, expect, it } from 'vitest';
import { filterAppLog, parseAppLog } from './app-log.js';

const LOG = [
  '    at the end of a stack whose start was cut off',
  '[2026-10-21T09:00:00.000Z] [INFO] Grove Bench started',
  '[2026-10-21T09:00:01.500Z] [ERROR] Could not read settings: Error: EBUSY',
  '    at read (main.js:1:2)',
  '[2026-10-21T09:00:02.000Z] [DEBUG] [idle] s1: awake',
  '[2026-10-21T09:00:03.000Z] [WARN] ',
  '',
].join('\n');

describe('parseAppLog', () => {
  it('keeps an error\'s stack with it, and drops lines with no start', () => {
    const entries = parseAppLog(LOG);
    expect(entries.map((e) => e.level)).toEqual(['info', 'error', 'debug', 'warn']);
    expect(entries[1]).toMatchObject({ at: Date.UTC(2026, 9, 21, 9, 0, 1, 500), message: 'Could not read settings: Error: EBUSY\n    at read (main.js:1:2)' });
    expect(entries.map((e) => e.raw).join('\n')).toBe(LOG.split('\n').slice(1, -1).join('\n'));
  });

  it('keeps an entry with a bare carriage return in it, as programs print progress', () => {
    const progress = '[2026-10-21T09:00:04.000Z] [WARN] The hook failed: 10%\r100%\u2028done';
    expect(parseAppLog(`${LOG}${progress}\n`).at(-1)).toMatchObject({ level: 'warn', message: 'The hook failed: 10%\r100%\u2028done', raw: progress });
  });

  it('reads Windows line ends, and nothing from an empty log', () => {
    expect(parseAppLog(LOG.replaceAll('\n', '\r\n'))).toEqual(parseAppLog(LOG));
    expect(parseAppLog('')).toEqual([]);
  });
});

describe('filterAppLog', () => {
  const entries = parseAppLog(LOG);
  it('goes newest first, from a level up', () => {
    expect(filterAppLog(entries, 'debug', '').map((e) => e.id)).toEqual([3, 2, 1, 0]);
    expect(filterAppLog(entries, 'warn', '').map((e) => e.level)).toEqual(['warn', 'error']);
  });
  it('finds every word, in the stack too', () => {
    expect(filterAppLog(entries, 'debug', ' MAIN.js  ebusy ').map((e) => e.id)).toEqual([1]);
    expect(filterAppLog(entries, 'debug', 'ebusy idle')).toEqual([]);
  });
});
