import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noRoomToInstall, type DriveSpace } from './update-space.js';

const MB = 1024 * 1024;

let dir: string;
let where: { tempDir: string; installDir: string; installer: string };

/** A file that says it is this big, without taking the room. */
function file(name: string, size: number): string {
  const full = path.join(dir, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, '');
  fs.truncateSync(full, size);
  return full;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'grove-update-space-'));
  file('app/Grove Bench.exe', 300 * MB);
  file('app/resources/app.asar', 200 * MB);
  where = { tempDir: path.join(dir, 'temp'), installDir: path.join(dir, 'app'), installer: file('setup.exe', 100 * MB) };
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Free space on C: (temp) and on the app's drive. */
const drives = (temp: number, install: number, installDrive = 'D:\\') => (folder: string): DriveSpace =>
  folder === where.tempDir ? { id: 'C:\\', name: 'C:\\', free: temp * MB } : { id: installDrive, name: installDrive, free: install * MB };

describe('noRoomToInstall', () => {
  it('asks for the installer and two copies of the app, less the old one, when both folders are on one drive', () => {
    // 100 MB and twice 550 MB, a tenth larger than the 500 MB installed.
    expect(noRoomToInstall(where, drives(710, 710, 'C:\\'))).toBeNull();
    expect(noRoomToInstall(where, drives(690, 690, 'C:\\')))
      .toBe('There isn\'t enough free space on C:\\ to install it: that takes about 700 MB, and 690 MB is free.');
  });

  it('asks each drive for its own part', () => {
    expect(noRoomToInstall(where, drives(660, 60))).toBeNull();
    expect(noRoomToInstall(where, drives(640, 5000))).toContain('on C:\\ to install it: that takes about 650 MB, and 640 MB is free');
    expect(noRoomToInstall(where, drives(5000, 40))).toContain('on D:\\ to install it: that takes about 50 MB, and 40 MB is free');
  });

  it('lets the install go on when the sizes or the free space can\'t be read', () => {
    expect(noRoomToInstall(where, () => { throw new Error('EPERM'); })).toBeNull();
    expect(noRoomToInstall({ ...where, installer: path.join(dir, 'gone.exe') }, drives(0, 0))).toBeNull();
    expect(noRoomToInstall({ ...where, installDir: path.join(dir, 'gone') }, drives(0, 0))).toBeNull();
  });

  it('reads the free space of the drive a folder is on', () => {
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 10, bsize: MB } as fs.StatsFs);
    fs.mkdirSync(where.tempDir);
    expect(noRoomToInstall(where)).toContain('and 10 MB is free');
  });
});
