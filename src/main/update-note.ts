/**
 * A note that an installer is at work, for a copy of the app opened
 * meanwhile. The installer stops every program in the install folder and
 * takes that folder away, so that copy would bring threads back only to have
 * them cut off, or keep files open that the installer has to replace.
 */
import { app, Notification } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

/** An install takes well under a minute on most PCs. However wrong the rest
 *  goes, a note older than this never keeps the app from starting. */
const NOTE_LASTS_MS = 3 * 60_000;
/** Long enough for Windows to show the notification, and no longer: while
 *  it waits, this copy holds the files being replaced. */
const TELL_MS = 2_500;

const notePath = () => path.join(app.getPath('userData'), 'updating.json');

/** Right before an installer starts. */
export function noteUpdateStarting(version: string, installer: string): void {
  try {
    fs.writeFileSync(notePath(), JSON.stringify({ version, installer, startedAt: Date.now() }));
  } catch (err) {
    logger.warn('Could not note that an update is being installed:', err);
  }
}

/** Windows opens no running program for writing. */
function isRunning(program: string): boolean {
  try {
    fs.closeSync(fs.openSync(program, 'r+'));
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** The version being installed right now, or null: then the app can start,
 *  and the note, if any, is removed. `current` is this copy's version. The
 *  installer opens the new one itself, before it has ended. */
export function updateUnderway(current: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(notePath(), 'utf8');
  } catch {
    return null;
  }
  try {
    const { version, installer, startedAt } = JSON.parse(text) as Record<string, unknown>;
    const age = typeof startedAt === 'number' ? Date.now() - startedAt : -1;
    if (typeof version === 'string' && typeof installer === 'string' && version !== current
      && age >= 0 && age < NOTE_LASTS_MS && isRunning(installer)) return version;
  } catch { /* cut short: as good as none */ }
  try {
    fs.rmSync(notePath(), { force: true });
  } catch (err) {
    logger.warn('Could not remove the note of an update:', err);
  }
  return null;
}

/** Say so, and resolve once this copy can close. A notification, as it stays
 *  when the app has gone: a message box would keep the app's files open. */
export async function tellUpdateUnderway(version: string): Promise<void> {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: 'Grove Bench is updating',
    body: `Version ${version} is being installed. Open Grove Bench again in a minute.`,
  });
  notification.on('failed', (_event, error) => logger.warn('Could not say that an update is being installed:', error));
  notification.show();
  await new Promise((resolve) => setTimeout(resolve, TELL_MS));
}
