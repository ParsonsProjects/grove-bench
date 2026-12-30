import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const run = vi.hoisted(() => vi.fn());
vi.mock('./process-host-run.js', () => ({ runInAgentHost: run }));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

import { refreshWindowsPath, withSavedPath } from './windows-path.js';

describe('withSavedPath', () => {
  it('adds the folders PATH does not have, after its own, whatever their case or last slash', () => {
    const saved = 'C:\\Windows\\;c:\\tools\r\nC:\\Users\\José\\AppData\\Local\\agy\\bin;"C:\\Windows"\r\n';
    expect(withSavedPath('C:\\Tools;C:\\Windows;', saved)).toBe('C:\\Tools;C:\\Windows;C:\\Users\\José\\AppData\\Local\\agy\\bin');
  });

  it('leaves PATH as it is when there is nothing new', () => {
    expect(withSavedPath('C:\\Tools;;C:\\Windows;', 'C:\\tools\r\n\r\n')).toBe('C:\\Tools;;C:\\Windows;');
  });
});

describe('refreshWindowsPath', () => {
  const platform = process.platform;
  const saved = process.env.PATH;
  beforeEach(() => {
    run.mockReset();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env.PATH = 'C:\\Windows';
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    process.env.PATH = saved;
  });

  it('takes new folders into the PATH programs are started with, in one read for agents checked together', async () => {
    run.mockResolvedValue({ stdout: 'C:\\Windows\r\nC:\\new\r\n' });
    expect(await Promise.all([refreshWindowsPath(), refreshWindowsPath()])).toEqual([true, true]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(process.env.PATH).toBe('C:\\Windows;C:\\new');
    expect(await refreshWindowsPath()).toBe(false);
  });

  it('leaves PATH alone when it cannot be read, or off Windows', async () => {
    run.mockRejectedValue(new Error('timed out'));
    expect(await refreshWindowsPath()).toBe(false);
    expect(process.env.PATH).toBe('C:\\Windows');
    run.mockClear();
    Object.defineProperty(process, 'platform', { value: 'linux' });
    expect(await refreshWindowsPath()).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
