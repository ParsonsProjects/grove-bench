import { HIDDEN_MARK } from '../../shared/comment-signature.js';
import type { PrInfo } from '../../shared/types.js';

/** Per-session detection state for PR watching. Mutated by detectPrEvents. */
export interface PrWatchState {
  /** First poll seeds the baseline silently — no alerts for pre-existing feedback. */
  seeded: boolean;
  /** PR the state was seeded for — a different number means a new PR whose
   *  pre-existing feedback must not read as fresh events. */
  prNumber?: number;
  /** Head SHA we last alerted a CI failure for (one alert per pushed commit). */
  alertedFailureSha?: string;
  /** Comments and reviews already seen, as commentSignature gives them. */
  seenComments: Set<string>;
}

export function newPrWatchState(): PrWatchState {
  return { seeded: false, seenComments: new Set() };
}

export type PrWatchEvent =
  | { kind: 'ci_failed'; checks: string[] }
  /** `edited`: how many of them were there before and say something else now. */
  | { kind: 'new_comments'; count: number; edited: number };

/** The comment a commentSignature entry is of, without the mark of its text. */
const commentOf = (entry: string) => entry.split('#')[0];

/**
 * Diff a fresh PR snapshot against the watch state, returning newly-detected
 * events and updating the state. Only open PRs produce events.
 */
export function detectPrEvents(state: PrWatchState, pr: PrInfo | null): PrWatchEvent[] {
  if (!pr || pr.state !== 'OPEN') return [];

  // A different PR on the same branch (old one closed, new one opened) starts
  // from a fresh baseline — its existing comments and checks are not news.
  if (state.prNumber !== pr.number) {
    state.prNumber = pr.number;
    state.seeded = false;
    state.seenComments = new Set();
    state.alertedFailureSha = undefined;
  }

  const all = pr.commentSignature ?? [];
  const hidden = new Set(all.filter((id) => id.endsWith(HIDDEN_MARK)).map(commentOf));
  const sig = all.filter((id) => !hidden.has(commentOf(id)));
  // Shown again later, one is new, also if it was seen before it was hidden.
  if (hidden.size > 0) state.seenComments = new Set([...state.seenComments].filter((id) => !hidden.has(commentOf(id))));
  const failed = (pr.checks?.failed ?? 0) > 0;

  if (!state.seeded) {
    state.seeded = true;
    for (const id of sig) state.seenComments.add(id);
    // A failure that predates the app session isn't "news" — badge shows it anyway.
    if (failed && pr.headSha) state.alertedFailureSha = pr.headSha;
    return [];
  }

  const events: PrWatchEvent[] = [];

  if (failed && pr.headSha && state.alertedFailureSha !== pr.headSha) {
    state.alertedFailureSha = pr.headSha;
    events.push({ kind: 'ci_failed', checks: pr.failingChecks ?? [] });
  }
  // Checks recovered on this SHA, or are running again on it (a rerun, from
  // here or GitHub) → allow alerting again if they fail later on it
  if (!failed && state.alertedFailureSha === pr.headSha) {
    state.alertedFailureSha = undefined;
  }

  const fresh = sig.filter((id) => !state.seenComments.has(id));
  if (fresh.length > 0) {
    const known = new Set([...state.seenComments].map(commentOf));
    for (const id of fresh) state.seenComments.add(id);
    events.push({ kind: 'new_comments', count: fresh.length, edited: fresh.filter((id) => known.has(commentOf(id))).length });
  }

  return events;
}
