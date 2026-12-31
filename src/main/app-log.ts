import fs from 'node:fs/promises';
import type { AppLogPart } from '../shared/types.js';
import { appLogPath } from './logger.js';

/** The most of the log the viewer gets, in bytes: some 8,000 lines. The files
 *  hold up to 50 MB. */
export const APP_LOG_BYTES = 1024 * 1024;

const NEWLINE = 10;

/** The last `max` bytes of a file, from the start of a line, and whether
 *  that is all of it. Null for a file that isn't there. */
async function readEnd(file: string, max: number): Promise<{ text: string; whole: boolean } | null> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, 'r');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - max);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const read = buffer.subarray(0, bytesRead);
    // Cut in the middle of a line, or of a character: from the next line on.
    return { text: (start > 0 ? read.subarray(read.indexOf(NEWLINE) + 1) : read).toString('utf8'), whole: start === 0 };
  } finally {
    await handle.close();
  }
}

/** The newest part of the app log. Just after the file has rotated there is
 *  little in it, so the one before fills it up. */
export async function readAppLog(max = APP_LOG_BYTES): Promise<AppLogPart> {
  const file = appLogPath();
  const now = await readEnd(file, max);
  if (now && !now.whole) return { text: now.text, more: true };
  const left = max - Buffer.byteLength(now?.text ?? '');
  const before = left > 0 ? await readEnd(`${file}.1`, left) : null;
  if (!before) return { text: now?.text ?? '', more: false };
  const more = !before.whole || await fs.access(`${file}.2`).then(() => true, () => false);
  return { text: before.text + (now?.text ?? ''), more };
}
