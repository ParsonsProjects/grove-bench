/**
 * Whether there is room to install a downloaded update. The installer takes
 * the old version away before it has put the new one in place, so one that
 * runs out of space part way leaves no app at all.
 */
import fs from 'node:fs';
import path from 'node:path';
import { measure } from './disk-usage-walk.js';
import { formatBytes } from './freeze-log.js';

export interface DriveSpace {
  /** The same for two folders on one drive. */
  id: number | string;
  /** As the user knows it: C:\ */
  name: string;
  free: number;
}

function driveSpace(dir: string): DriveSpace {
  const { bavail, bsize } = fs.statfsSync(dir);
  return { id: fs.statSync(dir).dev, name: path.parse(dir).root, free: bavail * bsize };
}

/** What the folder takes, app.asar included: Electron shows that file as a
 *  folder unless told not to. */
function sizeOnDisk(dir: string): number {
  const electron = process as { noAsar?: boolean };
  const before = electron.noAsar;
  electron.noAsar = true;
  try {
    return measure({ root: dir, folders: [] }).bytes;
  } finally {
    electron.noAsar = before;
  }
}

/**
 * Why the update can't be installed, for the user, or null when it can, or
 * when that can't be told. The installer takes the old version away first,
 * then unpacks the new one in the temp folder and copies it to the app's own.
 * The new one is taken to be a tenth larger.
 */
export function noRoomToInstall(
  { tempDir, installDir, installer }: { tempDir: string; installDir: string; installer: string },
  space: (dir: string) => DriveSpace = driveSpace,
): string | null {
  try {
    const old = sizeOnDisk(installDir);
    if (old === 0) return null;
    const app = old * 1.1;
    const temp = { ...space(tempDir), needed: fs.statSync(installer).size + app };
    const install = { ...space(installDir), needed: app - old };
    const drives = temp.id === install.id ? [{ ...temp, needed: temp.needed + install.needed }] : [temp, install];
    const short = drives.find((drive) => drive.free < drive.needed);
    return short
      ? `There isn't enough free space on ${short.name} to install it: that takes about ${formatBytes(short.needed)}, and ${formatBytes(short.free)} is free.`
      : null;
  } catch {
    return null;
  }
}
