/**
 * Waiting for my review: open PRs in each project that ask the signed-in
 * GitHub user, or one of their teams, for a review
 * (`review-requested:@me`). Listed under the sidebar's views, each with a
 * Review button that opens the New thread draft on the PR's branch with a
 * review prompt (draftStore.openReview). Once a thread is on that branch,
 * the PR is listed as that thread instead (lib/review-requests.ts).
 *
 * Polled in the background, one project at a time, every POLL_MS: it is a
 * GitHub search per project and shares the account's rate limit with the
 * PR status polling and the agents' own gh. Paused like the PR status
 * polling while the window is hidden (checksPaused).
 */
import type { OpenPrSummary } from '../../shared/types.js';
import { store as sessionStore } from './sessions.svelte.js';
import { checksPaused } from './pr.svelte.js';

const POLL_MS = 5 * 60_000;
/** The first look waits this long after launch, so it doesn't add to the
 *  git and gh calls a restore makes. */
const FIRST_POLL_MS = 15_000;
const FOLDED_KEY = 'grove-review-requests-folded';

function loadFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === '1';
  } catch {
    return false;
  }
}

class ReviewRequestsStore {
  /** Each project's review requests, as last listed. A project gh couldn't
   *  list this time keeps what it had. */
  byRepo = $state<Record<string, OpenPrSummary[]>>({});
  /** The section is folded to its heading. Kept for next time. */
  folded = $state(loadFolded());

  /** A look is under way. */
  busy = $state(false);

  private getRepos: (() => string[]) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSweep = 0;

  /** Start polling the projects `getRepos` returns. Once, from App. */
  start(getRepos: () => string[]): void {
    if (this.getRepos) return;
    this.getRepos = getRepos;
    this.timer = setTimeout(() => void this.sweep(), FIRST_POLL_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** Stop polling (tests, teardown). */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.getRepos = null;
    this.lastSweep = 0;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** Look again now, as the heading's Refresh asks. */
  refresh(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.sweep();
  }

  toggleFold(): void {
    this.folded = !this.folded;
    try {
      localStorage.setItem(FOLDED_KEY, this.folded ? '1' : '0');
    } catch {
      // Not kept: it folds for this run only.
    }
  }

  /** Shown again after a while hidden: a look that is due runs now. */
  private onVisibilityChange = (): void => {
    if (document.hidden || !this.getRepos) return;
    if (Date.now() - this.lastSweep >= POLL_MS) void this.refresh();
  };

  private async sweep(): Promise<void> {
    if (this.busy || !this.getRepos) return;
    this.busy = true;
    try {
      if (!checksPaused()) {
        this.lastSweep = Date.now();
        // Folder projects have no git, so no GitHub remote to ask.
        const repos = this.getRepos().filter((r) => !sessionStore.isFolderProject(r));
        const next: Record<string, OpenPrSummary[]> = {};
        for (const repo of repos) {
          try {
            next[repo] = await window.groveBench.listReviewRequests(repo);
          } catch {
            // Offline, rate limited, not a GitHub project, or gh not
            // signed in: keep what was listed before.
            if (this.byRepo[repo]) next[repo] = this.byRepo[repo];
          }
        }
        // A project removed meanwhile is dropped with the rest.
        this.byRepo = next;
      }
    } finally {
      this.busy = false;
      // stop() may have run meanwhile.
      if (this.getRepos !== null) {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.sweep(), POLL_MS);
      }
    }
  }
}

export const reviewRequestsStore = new ReviewRequestsStore();
