import { store } from '../stores/sessions.svelte.js';
import { threadLabel } from './thread-label.js';

/** The names of the other threads that work in a thread's folder: ones run
 *  in the same project folder, or on the same worktree. None when that can't
 *  be read: main still refuses while one of them is working. */
export async function otherThreadsHere(sessionId: string): Promise<string[]> {
  const ids = await window.groveBench.getCheckoutSharers(sessionId).catch((): string[] => []);
  return store.sessions.filter((s) => s.id !== sessionId && ids.includes(s.id)).map(threadLabel);
}
