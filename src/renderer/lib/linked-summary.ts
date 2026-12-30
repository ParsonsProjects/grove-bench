import type { GitSyncStatus } from '../../shared/types.js';
import { plural } from './ship-track.js';

/** What isn't committed and pushed in one of a thread's projects, in words.
 *  Null or undefined: it couldn't be read. */
export function projectFacts(uncommitted: number | null | undefined, sync: GitSyncStatus | null | undefined): string[] {
  const changes = uncommitted == null ? "couldn't read its changes" : uncommitted > 0 ? `${plural(uncommitted, 'file')} not committed` : null;
  const pushed = !sync ? "couldn't read what's pushed"
    : sync.ahead > 0 || sync.behind > 0 || sync.unfetched
      ? [sync.ahead > 0 && `${sync.ahead} to push`, sync.unfetched ? 'more on GitHub to pull' : sync.behind > 0 && `${sync.behind} to pull`].filter(Boolean).join(' · ')
      : sync.upstream ? null : 'not pushed yet';
  const facts = [changes, pushed].filter((f) => f !== null);
  return facts.length > 0 ? facts : ['all pushed'];
}

/** A PR's state in a word. */
export function prStateWord(pr: { state?: string; isDraft?: boolean }): 'merged' | 'closed' | 'draft' | 'open' {
  return pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open';
}
