import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { app, Notification } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noteUpdateStarting, tellUpdateUnderway, updateUnderway } from './update-note.js';

vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const MINUTE = 60_000;
const getPath = app.getPath as unknown as ReturnType<typeof vi.fn>;
const openSync = fs.openSync;

let dir: string;
let installer: string;
let note: string;

/** As Windows answers for a program that is running. */
function installerRuns() {
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...rest) => {
    if (file === installer) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return openSync(file, ...rest);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-01T10:00:00Z') });
  dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'grove-update-note-'));
  installer = path.join(dir, 'setup.exe');
  note = path.join(dir, 'updating.json');
  fs.writeFileSync(installer, '');
  getPath.mockImplementation(() => dir);
  vi.mocked(Notification).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  getPath.mockImplementation((name: string) => `/mock/${name}`);
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('updateUnderway', () => {
  it('is the version being installed while its installer runs', () => {
    expect(updateUnderway('1.1.0')).toBeNull();
    noteUpdateStarting('1.2.0', installer);
    installerRuns();
    expect(updateUnderway('1.1.0')).toBe('1.2.0');
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    expect(updateUnderway('1.1.0')).toBe('1.2.0');
  });

  it('lets the new version start, which the installer opens before it has ended', () => {
    noteUpdateStarting('1.2.0', installer);
    installerRuns();
    expect(updateUnderway('1.2.0')).toBeNull();
    expect(fs.existsSync(note)).toBe(false);
  });

  it('lets the app start when the installer has ended or gone', () => {
    noteUpdateStarting('1.2.0', installer);
    expect(updateUnderway('1.1.0')).toBeNull();
    expect(fs.existsSync(note)).toBe(false);

    noteUpdateStarting('1.2.0', installer);
    fs.rmSync(installer);
    expect(updateUnderway('1.1.0')).toBeNull();
  });

  it('never keeps the app from starting for longer than three minutes, or for a note it can\'t read', () => {
    installerRuns();
    const start = Date.now();
    for (const now of [start + 3 * MINUTE, start - MINUTE]) {
      vi.setSystemTime(start);
      noteUpdateStarting('1.2.0', installer);
      vi.setSystemTime(now);
      expect(updateUnderway('1.1.0')).toBeNull();
      expect(fs.existsSync(note)).toBe(false);
    }
    for (const text of ['', '{"version":', 'null', '{"version":"1.2.0"}']) {
      fs.writeFileSync(note, text);
      expect(updateUnderway('1.1.0'), text).toBeNull();
      expect(fs.existsSync(note)).toBe(false);
    }
  });

  it('lets an install go on when the note can\'t be written', () => {
    fs.mkdirSync(note);
    expect(() => noteUpdateStarting('1.2.0', installer)).not.toThrow();
    expect(updateUnderway('1.1.0')).toBeNull();
  });
});

describe('tellUpdateUnderway', () => {
  it('says which version is being installed and when to come back, then is done', async () => {
    const done = vi.fn();
    void tellUpdateUnderway('1.2.0').then(done);
    expect(Notification).toHaveBeenCalledExactlyOnceWith({
      title: 'Grove Bench is updating',
      body: 'Version 1.2.0 is being installed. Open Grove Bench again in a minute.',
    });
    expect(vi.mocked(Notification).mock.instances[0].show).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(done).toHaveBeenCalledOnce();
  });

  it('is done when Windows shows no notifications', async () => {
    vi.mocked(Notification.isSupported).mockReturnValueOnce(false);
    await tellUpdateUnderway('1.2.0');
    expect(Notification).not.toHaveBeenCalled();
  });
});
