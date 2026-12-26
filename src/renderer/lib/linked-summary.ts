import type { LinkedProjectStatus } from '../../shared/types.js';
import { plural } from './ship-track.js';

/** A linked project's branch against origin, in words. */
export function linkedSync(s: LinkedProjectStatus): string {
  if (!s.sync) return "Couldn't read what's pushed";
  if (s.sync.ahead > 0 || s.sync.behind > 0) {
    return [s.sync.ahead > 0 && `${s.sync.ahead} to push`, s.sync.behind > 0 && `${s.sync.behind} to pull`].filter(Boolean).join(' · ');
  }
  return s.sync.upstream ? 'Up to date with origin' : 'Not pushed yet';
}

/** A PR's state in a word. */
export function prStateWord(pr: { state?: string; isDraft?: boolean }): 'merged' | 'closed' | 'draft' | 'open' {
  return pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open';
}

/** What is left to do in a linked project, for the PR button's tooltip;
 *  null when nothing is. */
export function linkedToDo(name: string, s: LinkedProjectStatus): string | null {
  if (s.missing) return `${name}: its worktree is gone`;
  const parts: string[] = [];
  if (s.uncommitted) parts.push(plural(s.uncommitted, 'uncommitted file'));
  if (s.sync && (s.sync.ahead > 0 || s.sync.behind > 0)) parts.push(linkedSync(s));
  return parts.length > 0 ? `${name}: ${parts.join(', ')}` : null;
}
