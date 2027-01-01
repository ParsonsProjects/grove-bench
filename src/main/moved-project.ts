import fs from 'node:fs/promises';
import path from 'node:path';
import { projectName } from '../shared/follow-ups.js';
import { samePath } from '../shared/project-path.js';
import { projectSettings } from '../shared/project-settings.js';
import type { LeftBehind } from '../shared/types.js';
import { getSettings, moveProjectSettings } from './settings.js';
import { followUpsOf, listFollowUps, moveFollowUps } from './follow-ups.js';
import { within } from './within.js';
import { hasMemory, listMemoryFiles, memoryMovingFrom, memoryProjects, moveMemory, settleMemoryMove } from './memory.js';

/**
 * Memory, follow-ups and a project's own settings are kept by its path, so a
 * project whose folder was moved starts with none of them when it is added again. When one is
 * added, the user is asked whether to bring over those of a project with the
 * same folder name whose folder is gone.
 */

/** How long to wait for one: a share that is offline can take tens of
 *  seconds to say so. */
const CHECK_MS = 2000;

/** Gone only when the disk says so and its drive is there: for a drive that
 *  isn't connected Windows gives the same error as for a deleted folder. */
async function whereIs(dir: string): Promise<'there' | 'gone' | 'unknown'> {
  let found: 'there' | 'gone' | 'unknown' = 'unknown';
  const check = async () => {
    try {
      await fs.stat(dir);
      found = 'there';
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return;
      await fs.stat(path.parse(dir).root);
      found = 'gone';
    }
  };
  await within(check().catch(() => { /* its drive isn't there */ }), CHECK_MS);
  return found;
}

/** What a project just added can bring over, or null: it has memory or
 *  follow-ups itself, or no other fits. The one changed last when several
 *  do. */
export async function leftBehind(repoPath: string): Promise<LeftBehind | null> {
  if (followUpsOf(repoPath).length > 0) return null;
  // One that stopped half way: the memory is here, the follow-ups aren't.
  const halfway = memoryMovingFrom(repoPath);
  if (!halfway && hasMemory(repoPath)) return null;

  const name = projectName(repoPath).toLowerCase();
  const settings = getSettings();
  const own = (repo: string) => Object.keys(projectSettings(settings, repo)).length > 0;
  const projects = halfway ? [halfway] : [...memoryProjects(), ...(listFollowUps() ?? []).map((f) => f.repoPath), ...Object.keys(settings.projectSettings)];
  let best: (LeftBehind & { changedAt: number }) | null = null;
  const seen: string[] = [];
  for (const from of projects) {
    if (projectName(from).toLowerCase() !== name || [repoPath, ...seen].some((p) => samePath(p, from))) continue;
    seen.push(from);
    const files = listMemoryFiles(from);
    const followUps = followUpsOf(from);
    const hasSettings = !own(repoPath) && own(from);
    if ((files.length + followUps.length === 0 && !hasSettings) || await whereIs(from) !== 'gone') continue;
    const changedAt = Math.max(0, ...files.map((f) => Date.parse(f.touchedAt) || 0), ...followUps.map((f) => f.createdAt));
    if (!best || changedAt > best.changedAt) best = { from, notes: files.length, followUps: followUps.length, settings: hasSettings, changedAt };
  }
  return best && { from: best.from, notes: best.notes, followUps: best.followUps, settings: best.settings };
}

/** Move the memory, follow-ups and own settings of `from` to `to`. Never into
 *  some that are there. When it fails half way, doing it again does the rest. */
export async function bringOver(from: string, to: string): Promise<void> {
  const where = await whereIs(from);
  if (where === 'there') throw new Error(`${from} is there again, so nothing was moved.`);
  if (where === 'unknown') throw new Error(`${from} can't be checked just now, as its drive may not be connected, so nothing was moved.`);
  const halfway = memoryMovingFrom(to);
  const moved = halfway !== null && samePath(halfway, from);
  if ((!moved && hasMemory(to)) || followUpsOf(to).length > 0) {
    throw new Error(`${projectName(to)} has memory or follow-ups of its own by now, so nothing was moved.`);
  }
  if (!moved && hasMemory(from)) moveMemory(from, to);
  // Before the follow-ups, which stop a second try once they are there.
  moveProjectSettings(from, to);
  moveFollowUps(from, to);
  settleMemoryMove(to);
}
