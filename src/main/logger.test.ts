import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { describe, it, expect, afterAll, afterEach, beforeAll, vi } from 'vitest';
import { appLogPath, formatMessage, logger, setLogLevel } from './logger.js';

describe('formatMessage', () => {
  it('keeps an error\'s message, stack and code', () => {
    const err = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    const line = formatMessage('WARN', 'Could not read settings:', err);
    expect(line).toContain('Error: EBUSY: resource busy or locked');
    expect(line).toContain('logger.test.ts');
    expect(line).toContain('[code EBUSY]');
    expect(line).not.toContain('{}');
  });

  it('writes other values as JSON', () => {
    expect(formatMessage('INFO', 'state', { a: 1 }, 'x', 2)).toMatch(/\] state \{"a":1\} "x" 2\n$/);
  });

  it('never throws on values JSON can\'t take', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(formatMessage('INFO', 'odd', loop, 10n, undefined)).toMatch(/odd \[object Object\] 10 undefined\n$/);
  });
});

describe('setLogLevel', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-logger-'));
    vi.mocked(app.getPath).mockReturnValue(dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setLogLevel('debug');
  });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  /** What each level writes once `level` is set. */
  async function written(level: 'debug' | 'info' | 'warn'): Promise<string[]> {
    await logger.close();
    fs.rmSync(appLogPath(), { force: true });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setLogLevel(level);
    logger.debug('a debug line');
    logger.info('an info line');
    logger.warn('a warning');
    logger.error('an error');
    await logger.close();
    vi.restoreAllMocks();
    vi.mocked(app.getPath).mockReturnValue(dir);
    return ['a debug line', 'an info line', 'a warning', 'an error'].filter((m) => fs.readFileSync(appLogPath(), 'utf8').includes(m));
  }

  it('heads the file with the version of the app', async () => {
    vi.mocked(app.getVersion).mockReturnValueOnce('9.8.7');
    await written('debug');
    expect(fs.readFileSync(appLogPath(), 'utf8').split('\n')[0]).toMatch(/Grove Bench 9\.8\.7$/);
  });

  it('writes that level and worse from then on', async () => {
    expect(await written('debug')).toHaveLength(4);
    expect(await written('info')).toEqual(['an info line', 'a warning', 'an error']);
    expect(await written('warn')).toEqual(['a warning', 'an error']);
  });

  it('goes by GROVE_LOG_LEVEL first, when that names a level', async () => {
    vi.stubEnv('GROVE_LOG_LEVEL', 'error');
    expect(await written('debug')).toEqual(['an error']);
    vi.stubEnv('GROVE_LOG_LEVEL', 'toString');
    expect(await written('warn')).toEqual(['a warning', 'an error']);
  });
});
