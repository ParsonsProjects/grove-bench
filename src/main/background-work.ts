/**
 * Background work: the git and gh calls the app makes on its own to keep
 * what it shows current (git status, a branch's sync and PR status, which
 * branch a thread is on), rather than because someone clicked something.
 * The IPC handlers that do it run inside `inBackground`, and every command
 * they start is marked for runProcess and runInAgentHost, however deep in
 * git.ts it is started: such a command never runs in the main process
 * while its host is down. It waits for the host, or is skipped, and its
 * caller keeps what it showed last. On 27 Oct, with the host down on a
 * busy PC, each git launch in the main process froze the window, for up
 * to 42 s.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** What background work is for, which says when its git may run
 *  (MAX_BACKGROUND_IN_HOST, process-host.ts). */
export interface BackgroundFor {
  /** The project it reads, whichever of its worktrees: one that doesn't
   *  answer then holds up its own reads, not every project's. */
  repo?: string;
  /** Someone waits on it (Changes just opened, the delete dialogs): it
   *  doesn't wait behind what the app reads on its own. */
  awaited?: boolean;
}

const background = new AsyncLocalStorage<BackgroundFor>();

/** Run `work` as background work: the commands it starts are marked. */
export function inBackground<T>(work: () => Promise<T>, what: BackgroundFor = {}): Promise<T> {
  return background.run(what, work);
}

/** What the background work running now is for; undefined when it isn't any. */
export function backgroundFor(): BackgroundFor | undefined {
  return background.getStore();
}

/** Whether the code running now is background work. */
export function isBackground(): boolean {
  return background.getStore() !== undefined;
}
