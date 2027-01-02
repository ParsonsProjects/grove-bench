import { nameList } from './name-list.js';

/** How a rewind is described wherever it asks first (the rewind dialog, the
 *  Checkpoints tab), so the warnings say the same thing. */

/** What a restore does to the files: the whole worktree goes back (git
 *  restore, then git clean), after a copy of it is kept, which the thread
 *  offers back (CheckpointManager.restoreKept, FilesKeptBlock). */
export const FILES_REPLACED = 'your own changes go too, and new files are removed, but the thread keeps a copy of them as they are now, so you can bring them back';

/** Other threads work in the same folder, by name: their changes go too. */
export function othersGoToo(names: readonly string[]): string {
  return `${nameList(names)} ${names.length === 1 ? 'works' : 'work'} in this folder too, so what ${names.length === 1 ? 'it' : 'they'} changed goes back as well.`;
}

/** The thread's linked projects, by name: a restore leaves their files. */
export function linkedStay(names: readonly string[]): string {
  return `Only this project's files go back. Changes in ${names.join(', ')} stay as they are.`;
}

/** The thread's background agents end with a rewind of the thread. */
export const AGENTS_STOP = "This thread's background agents are still working, and the rewind stops them.";

/** Why files alone can't be put back while they work. */
export const AGENTS_FIRST = "Waits for the thread's background agents to finish";

/** An agent that can't fork its conversation at a point starts over. */
export function startsAfresh(agentName: string): string {
  return `${agentName} can't forget part of a thread, so it starts afresh from there: it won't remember the earlier turns either.`;
}
