/**
 * The git and gh commands under way for something the user did (a commit, a
 * push, a rebase, a merge on GitHub), which quitting waits for: the process
 * hosts go last, and take what still runs in them along. What the app reads
 * by itself isn't counted (background-work.ts), nor what only asks a remote,
 * which can take long and leaves nothing half done.
 */
import { isBackground } from './background-work.js';

/** An action runs several commands: it is over once none came for this long. */
const QUIET_MS = 200;
const ONLY_ASKS_REMOTE = new Set(['fetch', 'ls-remote']);

const underway = new Set<Promise<unknown>>();
let lastEnded = -Infinity;

/** Count `run`, the command `file args`, until it settles. Returns `run`. */
export function trackGit<T>(file: string, args: readonly string[], run: Promise<T>): Promise<T> {
  if ((file !== 'git' && file !== 'gh') || isBackground() || ONLY_ASKS_REMOTE.has(args[0])) return run;
  underway.add(run);
  const ended = () => {
    underway.delete(run);
    lastEnded = performance.now();
  };
  run.then(ended, ended);
  return run;
}

export function gitUnderway(): boolean {
  return underway.size > 0 || performance.now() - lastEnded < QUIET_MS;
}

/** Resolves once what is under way is over, with what it runs next. The
 *  caller bounds the wait (quit-cleanup.ts). */
export async function gitSettled(): Promise<void> {
  while (gitUnderway()) {
    await Promise.allSettled(underway);
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
  }
}
