import { store } from '../stores/sessions.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { followUpEndedAt, type FollowUp } from '../../shared/follow-ups.js';
import { ipcErrorText } from './mcp-errors.js';

/** The follow-ups a thread's agent marked done or closed since a message, for
 *  a rewind to before it that puts the files back: that work goes with them.
 *  Only its own project's, as linked projects' files stay. */
export function endedSince(sessionId: string, since: number | undefined): FollowUp[] {
  const repoPath = store.sessions.find((s) => s.id === sessionId)?.repoPath;
  if (since === undefined || !repoPath) return [];
  return followUpsStore.list.filter((f) => f.repoPath === repoPath
    && (f.doneBySessionId === sessionId || f.closedBySessionId === sessionId)
    && (followUpEndedAt(f) ?? 0) >= since);
}

/** Open these again once the rewind is done, but not one that has changed
 *  since it was listed. A failure goes in a toast: the rewind did work. */
export async function reopenFollowUps(listed: readonly FollowUp[]): Promise<void> {
  for (const f of listed) {
    const now = followUpsStore.get(f.id);
    if (!now || followUpEndedAt(now) !== followUpEndedAt(f)) continue;
    try {
      await followUpsStore.setDone(f.id, false);
    } catch (e) {
      store.setError(`Rewound, but the follow-up "${f.title}" couldn't be reopened: ${ipcErrorText(e, 'no reason given')}`);
      return;
    }
  }
}
