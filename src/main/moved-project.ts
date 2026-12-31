import fs from 'node:fs/promises';
import { projectName } from '../shared/follow-ups.js';
import type { LeftBehind } from '../shared/types.js';
import { followUpsOf, listFollowUps, moveFollowUps } from './follow-ups.js';
import { hasMemory, listMemoryFiles, memoryMovingFrom, memoryProjects, moveMemory, samePath, settleMemoryMove } from './memory.js';

/**
 * Memory and follow-ups are kept by a project's path, so a project whose
 * folder was moved starts with neither when it is added again. When one is
 * added, the user is asked whether to bring over those of a project with the
 * same folder name whose folder is gone.
 */

/** Only when the disk says so: a drive that can't be read right now isn't a
 *  folder that is gone. */
async function isGone(dir: string): Promise<boolean> {
  try {
    await fs.stat(dir);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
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
  const projects = halfway ? [halfway] : [...memoryProjects(), ...(listFollowUps() ?? []).map((f) => f.repoPath)];
  let best: (LeftBehind & { changedAt: number }) | null = null;
  const seen: string[] = [];
  for (const from of projects) {
    if (projectName(from).toLowerCase() !== name || [repoPath, ...seen].some((p) => samePath(p, from))) continue;
    seen.push(from);
    const files = listMemoryFiles(from);
    const followUps = followUpsOf(from);
    if (files.length + followUps.length === 0 || !await isGone(from)) continue;
    const changedAt = Math.max(...files.map((f) => Date.parse(f.touchedAt) || 0), ...followUps.map((f) => f.createdAt));
    if (!best || changedAt > best.changedAt) best = { from, notes: files.length, followUps: followUps.length, changedAt };
  }
  return best && { from: best.from, notes: best.notes, followUps: best.followUps };
}

/** Move the memory and follow-ups of `from` to `to`. Never into some that
 *  are there. When it fails half way, doing it again does the rest. */
export async function bringOver(from: string, to: string): Promise<void> {
  if (!await isGone(from)) throw new Error(`${from} is there again, so nothing was moved.`);
  const halfway = memoryMovingFrom(to);
  const moved = halfway !== null && samePath(halfway, from);
  if ((!moved && hasMemory(to)) || followUpsOf(to).length > 0) {
    throw new Error(`${projectName(to)} has memory or follow-ups of its own by now, so nothing was moved.`);
  }
  if (!moved && hasMemory(from)) moveMemory(from, to);
  moveFollowUps(from, to);
  settleMemoryMove(to);
}
