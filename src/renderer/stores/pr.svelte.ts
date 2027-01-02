import type { FailingJob, FailingRun, MergeMethod, PrActionOptions, PrActionResult, PrInfo, PrRef, PrUpdateResult, GitSyncStatus, SyncPr, PrCreateOpts, PrReviewComment, PrReviewSubmit, PrReviewSubmitResult } from '../../shared/types.js';
import { PR_REPLY_UNSURE, PUSH_STOPPED } from '../../shared/types.js';
import type { PublishOpts } from '../../shared/publish.js';
import { CI_RERUN_UNANSWERED, type CiLogTail } from '../../shared/ci-log.js';
import { errorMessage } from '../../shared/error-message.js';
import { NOT_ON_GITHUB } from '../../shared/github-links.js';
import { messageStore } from './messages.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { gitStatusStore } from './gitStatus.svelte.js';
import { linkedStore } from './linked.svelte.js';
import { buildAddressReviewsPrompt, buildCatchUpPrompt, buildConflictsPrompt, buildCreatePrPrompt, buildFixCiPrompt, commentsThatFit, inLinkedProject } from '../lib/pr-prompt.js';
import { resolveBaseBranch } from '../lib/base-branch.js';
import { chosenBaseBranch, projectSettings } from '../../shared/project-settings.js';
import { checkoutId, parseCheckoutId, threadOf } from '../../shared/checkout-id.js';
import { notifyOs } from '../lib/os-notify.js';
import { detectPrEvents, newPrWatchState } from '../lib/pr-watch.js';
import { isTrustedAssociation } from '../../shared/author-association.js';
import type { PrWatchState, PrWatchEvent } from '../lib/pr-watch.js';
import { commentThreads, commentVersion, openThreads, shownComments, threadMarked, threadsToSend, type PrCommentThread } from '../lib/pr-comments.js';
import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
import { isBranchPr, moreWork, shipTrack, type ShipTrack } from '../lib/ship-track.js';
import { markdownPreviewStore } from './markdownPreview.svelte.js';
import { markNews } from '../lib/looking-at.js';
import { settingsStore } from './settings.svelte.js';
import { threadWorking } from '../lib/thread-working.js';

const POLL_MS = 60_000;
/** Conversations the user hasn't looked at for a while are refreshed this
 *  often instead of every sweep. Each refresh is a gh call per branch, and
 *  they all share the account's GitHub rate limit with the agents' own gh. */
const IDLE_POLL_MS = 5 * 60_000;
/** How long after the user last had a conversation on screen it still counts
 *  as recently viewed, and so stays on the full rate. */
const RECENT_VIEW_MS = 10 * 60_000;
const THROTTLE_MS = 5_000;
/** A refresh this slow says the PC (or GitHub) is struggling: on 27 Oct a
 *  busy PC took up to 42 s to start a git process. The next sweep then waits
 *  twice as long as the last, up to MAX_POLL_MS, and one with no slow
 *  refresh goes back to POLL_MS. */
const SLOW_REFRESH_MS = 5_000;
const MAX_POLL_MS = 8 * POLL_MS;
/** The sweep stops waiting on one session's fetch after this long and moves
 *  on. The main-side gh call has its own (shorter) timeout; this is the
 *  backstop so a stuck IPC round-trip can never freeze polling for every
 *  other session. A late result still lands when it eventually resolves. */
const SWEEP_REFRESH_TIMEOUT_MS = 45_000;
/** Auto-fix gives up on a head commit after this many attempts and asks for a human. */
const MAX_AUTO_FIX_ATTEMPTS = 2;
/** A queued auto turn (PendingAuto) goes out on a fresh fetch this long after
 *  the thread was seen free, not on the fetch at the end of its turn: a push
 *  just before the turn ended may not show on GitHub yet, and the PR would
 *  still read as failing on the commit before. */
const AUTO_SETTLE_MS = 10_000;
/** How long "rerun requested" stands without the PR showing the run going
 *  again: past it, a rerun GitHub never started can be asked for again. */
const RERUN_MARK_MS = 3 * 60_000;

/** A rerun asked for: while asking, then when, with the run's failed jobs
 *  then (failedJobsKey), so a new attempt's jobs show it has run. */
type RerunMark = { requesting: true } | { requestedAt: number; jobs: string };

function failedJobsKey(run: FailingRun): string {
  return run.jobs.map((job) => job.id ?? job.name).sort().join(',');
}

const EMPTY_SYNC: GitSyncStatus = { upstream: null, ahead: 0, behind: 0 };

type PrAlertInput =
  | { kind: 'ci_failed'; checks: string[] }
  /** `edited`: how many of them were there before and say something else now. */
  | { kind: 'new_comments'; count: number; edited?: number }
  | { kind: 'needs_human'; reason: string };

/** Alerts belong to the PR they were raised for, so switching the primary
 *  PR hides the other PR's alerts rather than mislabelling them. */
export type PrAlert = PrAlertInput & { id: number; prNumber: number };

export interface PrAutoConfig {
  fixCi: boolean;
  addressReviews: boolean;
}

const AUTO_OFF: PrAutoConfig = { fixCi: false, addressReviews: false };

/** An auto turn that found the thread busy or at a usage limit, sent once the
 *  thread is free (runPendingAuto). Detection raises an event once per head
 *  commit or comment, so without this the turn would be lost. */
interface PendingAuto {
  /** The PR it is for: dropped if another becomes primary or it closes. */
  prNumber: number;
  /** Fix the checks failing on this head commit. Dropped on a new commit or
   *  once they stop failing (a later failure is a new event). */
  fixSha?: string;
  /** Address the PR's review comments. */
  comments?: boolean;
  /** The user's Stops when it was queued (messageStore.userStopCount). A
   *  Stop since means they took over, so it is dropped. */
  stops: number;
  /** Set when the thread is seen free: the turn count then, and whether
   *  AUTO_SETTLE_MS has passed with it unchanged (settleThenRefresh). A turn
   *  started since, even one no fetch saw, starts it over. */
  free?: { turn: number; settled: boolean };
}

/** The Auto toggles are kept per conversation in localStorage, so a restart
 *  keeps them, with the PR followed (the key is dropped when both are off and
 *  none is, or the conversation is deleted). */
const AUTO_STORAGE_PREFIX = 'grove-bench:pr-auto:';

interface SavedAuto {
  auto: PrAutoConfig;
  /** While addressReviews is on: automatic turns are for comments written
   *  from here on. When it was ticked, or later (commentsFromNow). */
  commentsSince?: number;
  /** The PR followed in place of the branch's own. */
  follow?: number;
}

function loadAuto(sessionId: string): SavedAuto {
  try {
    const raw = localStorage.getItem(AUTO_STORAGE_PREFIX + sessionId);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PrAutoConfig & Omit<SavedAuto, 'auto'>>;
      const saved: SavedAuto = { auto: { fixCi: parsed.fixCi === true, addressReviews: parsed.addressReviews === true } };
      if (typeof parsed.follow === 'number') saved.follow = parsed.follow;
      if (saved.auto.addressReviews) {
        // An older version didn't say when it was ticked. Counted from now,
        // so what has piled up by then isn't all sent.
        const known = typeof parsed.commentsSince === 'number';
        saved.commentsSince = known ? parsed.commentsSince : Date.now();
        if (!known) persistAuto(sessionId, saved);
      }
      return saved;
    }
  } catch { /* storage unavailable or corrupt: start with both off */ }
  return { auto: AUTO_OFF };
}

function persistAuto(sessionId: string, { auto, ...rest }: SavedAuto): void {
  try {
    if (!auto.fixCi && !auto.addressReviews && rest.follow === undefined) localStorage.removeItem(AUTO_STORAGE_PREFIX + sessionId);
    else localStorage.setItem(AUTO_STORAGE_PREFIX + sessionId, JSON.stringify({ ...auto, ...rest }));
  } catch { /* best-effort */ }
}

/** What has been done with a PR's comments here: sent to the agent, or
 *  dismissed. Kept per checkout in localStorage, so a restart keeps them. */
interface CommentMarks {
  sent: readonly string[];
  dismissed: readonly string[];
  /** What each said then, by id (commentVersion): one edited since is new
   *  again. Marks from before Grove Bench kept these have none. */
  versions: Readonly<Record<string, string>>;
}
const NO_MARKS: CommentMarks = { sent: [], dismissed: [], versions: {} };
const MARKS_STORAGE_PREFIX = 'grove-bench:pr-comments:';
/** The newest of each kept. */
const MAX_MARKS = 1000;

function loadMarks(id: string): CommentMarks {
  try {
    const saved = JSON.parse(localStorage.getItem(MARKS_STORAGE_PREFIX + id) ?? 'null') as Partial<Record<keyof CommentMarks, unknown>> | null;
    const ids = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
    const versions = Object.entries(saved?.versions ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    return saved ? { sent: ids(saved.sent), dismissed: ids(saved.dismissed), versions: Object.fromEntries(versions) } : NO_MARKS;
  } catch {
    return NO_MARKS;
  }
}

function persistMarks(id: string, marks: CommentMarks): void {
  try {
    if (marks.sent.length + marks.dismissed.length === 0) localStorage.removeItem(MARKS_STORAGE_PREFIX + id);
    else localStorage.setItem(MARKS_STORAGE_PREFIX + id, JSON.stringify(marks));
  } catch { /* best-effort */ }
}

/** The turns the PR tab asks the agent for. A PR's name its number, as a
 *  checkout can have several. */
export type AgentAsk = 'create-pr' | 'catch-up' | `fix-ci:${number}` | `conflicts:${number}` | `comment:${string}`;

/** An ask as the queue carries it (QueuedMessage.about). */
const aboutTag = (id: string, ask: AgentAsk) => `${id}\n${ask}`;

/** A failed push, and the branch it was pushing. The error only applies
 *  while the conversation is still on that branch. */
interface PushError {
  message: string;
  branch: string;
  /** The last sync fetch started before it failed (see syncFetches), so
   *  that fetch landing late can't clear it with a count from before. */
  afterFetch: number;
  /** The project itself had yet to be pushed, so it's over once it was. */
  unpublished: boolean;
}

type PrActionFrom = 'next' | 'menu';

/** A PR action of the PR tab (PrStore.runPrAction). */
interface PrActionState {
  /** Where it was started, and so where it says how it went: the next step
   *  at the tab's foot, or the ⋯ menu. */
  from: PrActionFrom;
  busy: { label: string; doing: string } | null;
  error: string | null;
  /** What a finished action wants said (a branch kept, a copy not pulled). */
  note: string | null;
}

/** The review comments of a session's PR (PrStore.loadComments). */
interface PrCommentsState {
  prNumber: number;
  /** What the PR stood at when they were read (commentsKey). */
  key: string;
  readAt: number;
  loading: boolean;
  /** Null until they have been read once. */
  list: PrReviewComment[] | null;
  /** GitHub may have more than it gave. */
  more: boolean;
  /** How many it left out as hidden on GitHub. Null when it couldn't say, so
   *  some in the list may be. */
  hidden: number | null;
  /** The last read failed: list may be old. */
  failed: boolean;
}

/** What you are doing with one comment thread in the PR tab. */
export interface ThreadWork {
  /** The reply being written; undefined while its box is closed. */
  draft?: string;
  busy?: 'reply' | 'resolve';
  /** Why GitHub didn't take the last one. */
  error?: string;
}

/** Changes when there may be other comments to read, or lines they no
 *  longer point at. */
function commentsKey(pr: PrInfo): string {
  return [pr.number, pr.headSha, ...(pr.commentSignature ?? [])].join(':');
}

/** Comments read this recently aren't read again as the PR tab opens. A
 *  thread resolved on GitHub changes nothing in the PR's own data, so they
 *  are after that. */
const COMMENTS_FRESH_MS = 30_000;

/** What the branch's icon shows and says (PrStore.branchShip). */
export interface BranchShip {
  track: ShipTrack;
  /** The steps in one line, or '' until the branch's status has come in. */
  summary: string;
  /** The last GitHub fetch failed, so the PR part may be out of date. */
  stale: boolean;
  /** PR activity you haven't looked at yet. */
  alert: boolean;
}

/** PR + branch-sync state per checkout: a thread's own project under the
 *  thread's id, and each project linked to it under a checkout id
 *  (shared/checkout-id.ts). What belongs to the thread (its agent, queue and
 *  notifications) goes by threadOf(id).
 *
 *  Polls all sessions once App starts the
 *  global sweep; detects new CI failures / review feedback and either surfaces
 *  an alert or (when auto mode is on) sends a fix turn to the session's agent,
 *  then or, if the agent is busy, once it is free (PendingAuto). A turn you
 *  ask for in the PR tab goes through the thread's queue like a message.
 *
 *  A session can have several PRs: one replaced by another on the same
 *  branch, stacked PRs from one branch into different bases, or a PR the
 *  agent opened from a second branch. All are listed, but only the *primary*
 *  PR is watched — alerts, auto-fix, and the agent actions target it. The
 *  primary is the first entry of the (main-sorted) list: open before
 *  merged/closed, newest first — unless the user picks another one. */
/** Whether the window is minimised, where what is only shown waits for it to
 *  come back. Not when the user keeps Grove Bench running in the tray
 *  (close-to-tray.ts): there it stays hidden for hours, and PR alerts and
 *  auto turns go on as ever. */
export function checksPaused(): boolean {
  return typeof document !== 'undefined' && document.hidden && settingsStore.current.closeWindow !== 'tray';
}

/** What to show when a PR action fails: GitHub's reason, without
 *  Electron's "Error invoking remote method" wrapper. */
export function prActionError(e: unknown, label: string): string {
  return stripIpcErrorPrefix(errorMessage(e, '')) || `${label} failed`;
}

/** What to say after Update branch, when the thread's copy wasn't brought
 *  up to date with GitHub's; null when it was. */
export function updateBranchNote(result: PrUpdateResult): string | null {
  if (result.pulled) return null;
  if (result.pullError) return `Updated on GitHub. The thread's copy wasn't: ${result.pullError}`;
  switch (result.skipped) {
    case 'busy': return 'Updated on GitHub. An agent is working in the thread, so pull it in when it\'s done.';
    case 'other-branch': return 'Updated on GitHub. The thread is on another branch, so its copy was left as it was.';
    case 'diverged': return 'Updated on GitHub. The thread\'s copy doesn\'t match what GitHub had (commits not pushed or not pulled), so it was left as it was.';
    case 'not-yet': return 'Asked GitHub to update it. It hadn\'t finished when we looked, so pull it into the thread once it has.';
    default: return 'Updated on GitHub.';
  }
}

/** The PR a PR action is for: its URL names the repository and host. */
function prRef(pr: PrInfo): PrRef {
  return { number: pr.number, url: pr.url };
}

/** The PR state GitHub's action answers depend on (PrActionOptions). */
function actionKey(pr: PrInfo): string {
  return [pr.number, pr.headSha, pr.state, pr.mergeState, pr.autoMerge, pr.isDraft, pr.reviewDecision].join(':');
}

const MERGE_METHOD_KEY = 'grove-bench:merge-method:';

/** The merge method last used in a project (localStorage), if any. */
function readMergeMethod(repoPath: string): MergeMethod | null {
  try {
    const saved = localStorage.getItem(MERGE_METHOD_KEY + repoPath);
    return saved === 'squash' || saved === 'merge' || saved === 'rebase' ? saved : null;
  } catch {
    return null;
  }
}

function writeMergeMethod(repoPath: string, method: MergeMethod): void {
  try {
    localStorage.setItem(MERGE_METHOD_KEY + repoPath, method);
  } catch { /* remembered for this run only */ }
}

class PrStore {
  prsBySession = $state<Record<string, PrInfo[]>>({});
  /** User-chosen primary PR number per session, once chosen in this run
   *  (chosenPr); falls back to the list head when unset or no longer in the
   *  list. */
  primaryBySession = $state<Record<string, number>>({});
  syncBySession = $state<Record<string, GitSyncStatus>>({});
  alertsBySession = $state<Record<string, PrAlert[]>>({});
  autoBySession = $state<Record<string, PrAutoConfig>>({});
  /** True after the gh fetch fails — the displayed PR data may be stale. A
   *  local sync failure doesn't count: the PR data didn't come from it. */
  fetchFailedBySession = $state<Record<string, boolean>>({});
  /** Checkouts of projects whose remotes are on no GitHub host gh knows: no
   *  PRs to list or open there. */
  offGithubBySession = $state<Record<string, true>>({});
  /** The last failed push per session, whichever button started it (the
   *  status bar's ↑N or the Changes tab's "& Push"), so both agree. */
  pushErrorBySession = $state<Record<string, PushError>>({});
  /** Runs whose failed jobs the user asked GitHub to rerun, per session, by
   *  run id: while asking, then until the PR shows the run going again, its
   *  failed jobs replaced by new ones, or no longer failing (or
   *  RERUN_MARK_MS has passed). */
  rerunsBySession = $state<Record<string, Record<string, RerunMark>>>({});
  /** The PR tab's review comments per session, as last read: for which PR,
   *  and at what point (commentsKey). */
  private commentsBySession = $state<Record<string, PrCommentsState>>({});
  /** Comments sent or dismissed, once changed or read (marksOf). */
  private marksBySession = $state<Record<string, CommentMarks>>({});
  /** Those read from storage but not changed since: like loadedAuto. */
  private loadedMarks = new Map<string, CommentMarks>();
  private rerunTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** What is saved in storage of the auto toggles and the PR followed. Kept
   *  outside the reactive records so a read from inside a $derived never
   *  mutates state. */
  private loadedAuto = new Map<string, SavedAuto>();
  /** Each project's default branch, by its folder, once looked up. Null when
   *  the repository doesn't say. */
  private defaultBranches = $state<Record<string, string | null>>({});
  /** Sync fetches started so far, across sessions (see PushError.afterFetch). */
  private syncFetches = 0;
  /** Per checkout, the last fetch whose PRs, whose branch position and whose
   *  failure or success were taken. A refresh can end after one started
   *  later: what it read is older. */
  private taken = new Map<string, { prs: number; sync: number; outcome: number }>();
  private lastFetch = new Map<string, number>();
  /** When the user last had each session on screen (see setViewing). */
  private lastViewed = new Map<string, number>();
  private viewingId: string | null = null;
  /** Watch state per session, per PR number. Kept per PR so switching the
   *  primary back and forth doesn't replay a PR's old feedback as new. */
  private watchStates = new Map<string, Map<number, PrWatchState>>();
  /** Auto-fix attempts on the primary PR since its CI was last green, per
   *  session. Counted per PR, not per commit: each fix the agent pushes is a
   *  new commit, so a per-commit count would never reach the limit. */
  private autoFixAttempts = new Map<string, { prNumber: number; attempts: number }>();
  /** Auto turns waiting for the thread to be free, per session. */
  private pendingAuto = new Map<string, PendingAuto>();
  private settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Review comment fetches in flight per session (addressReviewsWithAgent,
   *  by hand or auto): while one is, auto mode leaves the comments to it
   *  rather than fetch again and send a second turn. A count, as two can
   *  overlap. */
  private reviewFetches = new Map<string, number>();
  private globalTimer: ReturnType<typeof setTimeout> | null = null;
  private sweeping = false;
  /** The wait before the next sweep: POLL_MS, longer after slow refreshes. */
  private pollMs = POLL_MS;
  private getPolledSessionIds: (() => string[]) | null = null;
  private nextAlertId = 1;
  private boardShowing = false;

  constructor() {
    messageStore.setAboutListener((about, how) => {
      for (const tag of about) {
        const [id, ask] = tag.split('\n') as [string, AgentAsk];
        if (how === 'sent') this.onAsked(id, ask);
        else this.onUndelivered(id, ask);
      }
    });
  }

  /** The thread's checkouts: its own project's, then its linked ones'. */
  checkouts(threadId: string): string[] {
    const linked = sessionStore.sessions.find((s) => s.id === threadId)?.linkedRepos ?? [];
    return [threadId, ...linked.map((repo) => checkoutId(threadId, repo))];
  }

  /** The branch checked out there; '' while that isn't known. */
  branchOf(id: string): string {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    if (linkedRepo === null) return sessionStore.sessions.find((s) => s.id === threadId)?.branch ?? '';
    return this.linkedStatus(id)?.branch ?? '';
  }

  /** The project's folder. */
  repoOf(id: string): string {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    return linkedRepo ?? sessionStore.sessions.find((s) => s.id === threadId)?.repoPath ?? '';
  }

  /** Files changed there and not committed. Null while that isn't known. */
  uncommittedIn(id: string): number | null {
    if (parseCheckoutId(id).linkedRepo !== null) return this.linkedStatus(id)?.uncommitted ?? null;
    const status = gitStatusStore.getStatus(id);
    return status.error ? null : status.uncommitted ?? null;
  }

  private linkedStatus(id: string) {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    return linkedStore.get(threadId).find((l) => l.repoPath === linkedRepo);
  }

  /** The files there changed on disk, so what shows them reads them again. */
  private filesChanged(id: string): void {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    if (linkedRepo === null) gitStatusStore.scheduleRefresh(threadId, 0);
    else void linkedStore.refresh(threadId);
  }

  /** The PR Changes compares the thread's own branch with has another base. */
  private prBaseChanged(id: string): void {
    if (parseCheckoutId(id).linkedRepo === null) gitStatusStore.prBaseChanged(id);
  }

  /** Every PR tied to the session, primary first. */
  getPrs(sessionId: string): PrInfo[] {
    return this.prsBySession[sessionId] ?? [];
  }

  /** The primary PR — the one alerts and automation act on: the one you
   *  follow, else the branch's own. One from another branch the thread used
   *  isn't this one's, so it is only followed when picked. But back on the
   *  base branch, with none open, the thread's last one is still its PR. */
  getPr(sessionId: string): PrInfo | null {
    const prs = this.getPrs(sessionId);
    const chosen = this.chosenPr(sessionId);
    if (chosen !== undefined) {
      const match = prs.find((pr) => pr.number === chosen);
      if (match) return match;
    }
    const branch = this.branchOf(sessionId);
    const own = prs.find((pr) => isBranchPr(pr, branch));
    if (own) return own;
    const ended = prs.every((pr) => pr.state === 'MERGED' || pr.state === 'CLOSED');
    return ended && this.onBaseBranch(sessionId) ? prs[0] ?? null : null;
  }

  /** The PR picked to follow, now or before a restart, in the list or not. */
  private chosenPr(sessionId: string): number | undefined {
    return this.primaryBySession[sessionId] ?? this.savedAuto(sessionId).follow;
  }

  /** The PR shown was picked, rather than being the branch's own. */
  isFollowing(sessionId: string): boolean {
    const chosen = this.chosenPr(sessionId);
    return chosen !== undefined && this.getPr(sessionId)?.number === chosen;
  }

  /** The branch checked out is one that others are merged into: the base set
   *  for the project (a linked one goes by its own, as in gitStatusStore), or
   *  its default branch. */
  private onBaseBranch(id: string): boolean {
    const branch = this.branchOf(id);
    const repo = this.repoOf(id);
    const base = parseCheckoutId(id).linkedRepo === null
      ? chosenBaseBranch(settingsStore.current, repo)
      : projectSettings(settingsStore.current, repo).baseBranch?.trim();
    return !!branch && (branch === base || branch === this.defaultBranches[repo]);
  }

  /** Looked up once for each project: the same for all its threads. */
  private async findDefaultBranch(repo: string): Promise<void> {
    if (!repo || repo in this.defaultBranches) return;
    const found = await window.groveBench.getKnownDefaultBranch(repo);
    this.defaultBranches = { ...this.defaultBranches, [repo]: found };
  }

  /** The open PR whose head is the branch checked out now: the one the
   *  Changes tab's Branch view shows, and so the one it can review. A PR from
   *  another branch the thread used isn't. The primary wins when it fits. */
  reviewablePr(sessionId: string): PrInfo | null {
    const branch = this.branchOf(sessionId);
    // PR data from before headRefName was read can't be checked: allow it.
    const fits = (pr: PrInfo) => pr.state === 'OPEN' && (!pr.headRefName || pr.headRefName === branch);
    const primary = this.getPr(sessionId);
    if (primary && fits(primary)) return primary;
    return this.getPrs(sessionId).find(fits) ?? null;
  }

  /** Make one of the session's PRs the primary. Ignored for unknown numbers. */
  setPrimary(sessionId: string, prNumber: number): void {
    if (!this.getPrs(sessionId).some((pr) => pr.number === prNumber)) return;
    // What its reviewers said before you turned to it isn't news.
    if (this.getPr(sessionId)?.number !== prNumber) this.commentsFromNow(sessionId);
    this.primaryBySession = { ...this.primaryBySession, [sessionId]: prNumber };
    this.saveAuto(sessionId, { follow: prNumber });
    // The newly primary PR seeds its own baseline on the next fetch; run
    // detection now so a PR already fetched doesn't wait a poll interval.
    this.handleDetection(sessionId);
  }

  /** Go back to the branch's own PR, after following another. */
  followBranch(sessionId: string): void {
    const { [sessionId]: _chosen, ...rest } = this.primaryBySession;
    this.primaryBySession = rest;
    this.saveAuto(sessionId, { follow: undefined });
    this.handleDetection(sessionId);
  }

  getSync(sessionId: string): GitSyncStatus {
    return this.syncBySession[sessionId] ?? EMPTY_SYNC;
  }

  /** Commits on the branch checked out there that GitHub doesn't have. 0 when
   *  there are none, or that isn't known (a branch never pushed). */
  unpushedCount(id: string): number {
    return this.getSync(id).ahead;
  }

  /** The thread's own PR ended, and its branch (or the base branch it is back
   *  on) has work from since: the PR being merged isn't the end of it. As the
   *  Branch tab's next step says. */
  moreSinceEnded(id: string): boolean {
    const pr = this.getPr(id);
    return (pr?.state === 'MERGED' || pr?.state === 'CLOSED') && (isBranchPr(pr, this.branchOf(id)) || !this.isFollowing(id)) && moreWork(this.getSync(id));
  }

  /** Of these PRs, the one from the branch checked out there, which says
   *  where GitHub has the branch. */
  private branchPr(id: string, prs: PrInfo[]): SyncPr | undefined {
    const branch = this.branchOf(id);
    const own = prs.filter((pr) => pr.headSha && branch && pr.headRefName === branch);
    const pr = own.find((p) => p.number === this.chosenPr(id)) ?? own[0];
    return pr && {
      headSha: pr.headSha!,
      headRefName: branch,
      ...(pr.state === 'MERGED' || pr.state === 'CLOSED' ? { over: true as const } : {}),
      ...(pr.state === 'MERGED' && pr.baseRefName ? { mergedInto: pr.baseRefName } : {}),
      ...(pr.closedAt ? { endedAt: pr.closedAt } : {}),
      ...(pr.headRepo ? { fork: true as const } : {}),
    };
  }

  /** The project has no remote, and gh is there to put it on GitHub. */
  canPublish(id: string): boolean {
    return this.getSync(id).unpublished === 'no-remote' && sessionStore.prerequisites?.gh?.available === true;
  }

  /** A PR can be created from here: gh is installed, the project is on
   *  GitHub, the thread is on a branch, and that has no open PR (none yet, or the last one was
   *  merged or closed, so more work on the branch needs a new one). One open
   *  from another branch of the thread is no reason against it. Never from
   *  the branch PRs go into. */
  canCreatePr(sessionId: string): boolean {
    const branch = this.branchOf(sessionId);
    const noOpenPr = !this.getPrs(sessionId).some((p) => (p.state === 'OPEN' || !p.state) && isBranchPr(p, branch));
    return noOpenPr && !this.onBaseBranch(sessionId) && !this.offGithubBySession[sessionId] && !!branch && !this.getSync(sessionId).unpublished && sessionStore.prerequisites?.gh?.available === true;
  }

  /** The branch's icon and its words, for the header's PR button
   *  and the sidebar's thread rows: worked out here once, so the two agree. */
  branchShip(sessionId: string): BranchShip {
    const pr = this.getPr(sessionId);
    const track = shipTrack({
      sync: this.getSync(sessionId),
      pr,
      pushFailed: !!this.getPushError(sessionId),
      canCreatePr: this.canCreatePr(sessionId),
      canPublish: this.canPublish(sessionId),
      branch: this.branchOf(sessionId),
      openComments: this.openCommentCount(sessionId),
    });
    // Before the sync status comes in, getSync's empty default would read
    // as "not pushed yet". A PR's own push step doesn't lean on it.
    const known = this.syncBySession[sessionId] !== undefined || !!pr;
    return {
      track,
      summary: known ? track.summary : '',
      stale: this.fetchFailedBySession[sessionId] ?? false,
      alert: this.getAlerts(sessionId).length > 0,
    };
  }

  /** Alerts for the session's primary PR. */
  getAlerts(sessionId: string): PrAlert[] {
    const primary = this.getPr(sessionId)?.number;
    if (primary === undefined) return [];
    return (this.alertsBySession[sessionId] ?? []).filter((a) => a.prNumber === primary);
  }

  getAuto(sessionId: string): PrAutoConfig {
    const live = this.autoBySession[sessionId];
    if (live) return live;
    return this.savedAuto(sessionId).auto;
  }

  private savedAuto(sessionId: string): SavedAuto {
    let saved = this.loadedAuto.get(sessionId);
    if (!saved) {
      saved = loadAuto(sessionId);
      this.loadedAuto.set(sessionId, saved);
    }
    return saved;
  }

  private saveAuto(sessionId: string, patch: Partial<SavedAuto>): void {
    const next = { ...this.savedAuto(sessionId), ...patch };
    this.loadedAuto.set(sessionId, next);
    persistAuto(sessionId, next);
  }

  /** Comments there are now are no longer for an automatic turn: only those
   *  still to come. */
  private commentsFromNow(sessionId: string): void {
    if (this.getAuto(sessionId).addressReviews) this.saveAuto(sessionId, { commentsSince: Date.now() });
  }

  setAuto(sessionId: string, patch: Partial<PrAutoConfig>): void {
    const before = this.getAuto(sessionId);
    const next = { ...before, ...patch };
    this.autoBySession = { ...this.autoBySession, [sessionId]: next };
    this.saveAuto(sessionId, { auto: next, ...(next.addressReviews ? {} : { commentsSince: undefined }) });
    if (!before.addressReviews) this.commentsFromNow(sessionId);
    if (!next.fixCi) this.dropPending(sessionId, 'fix');
    if (!next.addressReviews) this.dropPending(sessionId, 'comments');
    if (next.fixCi && !before.fixCi) {
      // Ticking it again, after auto-fix gave up, is asking it to try
      // again: 2 more tries, and the note asking for you goes.
      this.autoFixAttempts.delete(sessionId);
      this.clearAlerts(sessionId, 'needs_human');
      this.fixExistingFailure(sessionId);
    }
  }

  /** "Fix automatically" ticked while the primary PR's checks already fail:
   *  the fix turn now, or once the thread can take it (busy, or not running
   *  yet). Detection counts a failure from before it first looked as old
   *  news, so on its own it would wait for the next commit to fail. Comments
   *  aren't treated the same way: the other box is for new ones. */
  private fixExistingFailure(sessionId: string): void {
    const pr = this.getPr(sessionId);
    if (!pr || pr.state !== 'OPEN' || !pr.headSha || (pr.checks?.failed ?? 0) === 0) return;
    // Handled from here, so a later poll can't raise it again as new.
    this.markFailureHandled(sessionId, pr);
    if (!this.isLive(sessionId) || this.autoFixCi(sessionId, pr.number) === 'wait') {
      this.queueAuto(sessionId, pr.number, { fixSha: pr.headSha });
    }
  }

  /** Tell the PR's watch state its failure on the current head is dealt
   *  with, as detection does when it raises one. One not looked at yet needs
   *  nothing: its first look takes a failure as seen. */
  private markFailureHandled(sessionId: string, pr: PrInfo): void {
    const state = this.watchStates.get(sessionId)?.get(pr.number);
    if (state?.seeded && state.prNumber === pr.number) state.alertedFailureSha = pr.headSha;
  }

  /** The last push error, while the conversation is still on the branch it
   *  was pushing; '' when there is none. */
  getPushError(sessionId: string): string {
    const err = this.pushErrorBySession[sessionId];
    if (!err) return '';
    const branch = this.branchOf(sessionId);
    return err.branch === branch ? err.message : '';
  }

  dismissPushError(sessionId: string): void {
    if (!(sessionId in this.pushErrorBySession)) return;
    const { [sessionId]: _drop, ...rest } = this.pushErrorBySession;
    this.pushErrorBySession = rest;
  }

  dismissAlert(sessionId: string, id: number): void {
    this.alertsBySession = {
      ...this.alertsBySession,
      [sessionId]: (this.alertsBySession[sessionId] ?? []).filter((a) => a.id !== id),
    };
  }

  /** The user has looked at the primary PR's alerts (closed its popover), so
   *  CI failures and new comments are no longer "new". A needs-human note
   *  stays until dismissed: it asks the user to act, not just to look. */
  markAlertsSeen(sessionId: string): void {
    this.clearAlerts(sessionId, 'ci_failed');
    this.clearAlerts(sessionId, 'new_comments');
  }

  /** The PRs, none for a project that isn't on GitHub. */
  private async listPrs(id: string): Promise<{ prs: PrInfo[]; offGithub?: true }> {
    try {
      return { prs: await window.groveBench.getPrs(id) };
    } catch (e) {
      if (errorMessage(e) !== NOT_ON_GITHUB) throw e;
      return { prs: [], offGithub: true };
    }
  }

  async refresh(sessionId: string, force = false): Promise<void> {
    const now = Date.now();
    const last = this.lastFetch.get(sessionId) ?? 0;
    if (!force && now - last < THROTTLE_MS) return;
    this.lastFetch.set(sessionId, now);

    // The poll also catches a branch switch made outside the app while no
    // agent turn was running (e.g. in a terminal).
    if (sessionId === threadOf(sessionId)) void sessionStore.syncBranch(sessionId);

    // The two fetches are independent: a gh failure (offline, auth, timeout)
    // must not discard a fresh local sync count, and vice versa. Whatever
    // succeeded is stored; a failure keeps the previous snapshot and flags
    // it stale rather than showing "no PR" for a branch that has one.
    const fetchNo = ++this.syncFetches;
    const against = this.branchPr(sessionId, this.getPrs(sessionId));
    const [pr, firstSync] = await Promise.allSettled([
      this.listPrs(sessionId),
      window.groveBench.getGitSyncStatus(sessionId, against),
      this.findDefaultBranch(this.repoOf(sessionId)),
    ]);
    // The PR was made, pushed to or merged since the last refresh: counted
    // against where it is now, before either is shown.
    const moved = pr.status === 'fulfilled' ? this.branchPr(sessionId, pr.value.prs) : against;
    const again = fetchNo > this.takenOf(sessionId).prs && JSON.stringify(moved) !== JSON.stringify(against);
    const syncNo = again ? ++this.syncFetches : fetchNo;
    const [sync] = again ? await Promise.allSettled([window.groveBench.getGitSyncStatus(sessionId, moved)]) : [firstSync];
    if (sync.status === 'fulfilled') this.takeSync(sessionId, sync.value, syncNo);
    const taken = this.takenOf(sessionId);
    const newPrs = pr.status === 'fulfilled' && fetchNo > taken.prs;
    const newOutcome = fetchNo > taken.outcome;
    this.taken.set(sessionId, { ...taken, prs: newPrs ? fetchNo : taken.prs, outcome: Math.max(fetchNo, taken.outcome) });
    if (newPrs) {
      const baseBefore = this.reviewablePr(sessionId)?.baseRefName;
      this.prsBySession = { ...this.prsBySession, [sessionId]: pr.value.prs };
      const { [sessionId]: _was, ...others } = this.offGithubBySession;
      this.offGithubBySession = pr.value.offGithub ? { ...others, [sessionId]: true } : others;
      this.pruneReruns(sessionId);
      if (this.reviewablePr(sessionId)?.baseRefName !== baseBefore) this.prBaseChanged(sessionId);
    }
    const failed = pr.status === 'rejected';
    if (newOutcome && failed !== (this.fetchFailedBySession[sessionId] ?? false)) {
      this.fetchFailedBySession = { ...this.fetchFailedBySession, [sessionId]: failed };
    }
    if (pr.status === 'rejected') console.error('Failed to fetch PR status:', pr.reason);
    if (sync.status === 'rejected') console.error('Failed to fetch branch sync status:', sync.reason);
    if (newPrs) this.handleDetection(sessionId);
  }

  private takenOf(id: string): { prs: number; sync: number; outcome: number } {
    return this.taken.get(id) ?? { prs: 0, sync: 0, outcome: 0 };
  }

  /** Where the branch stands, as read `fetchNo` found it, unless a later one
   *  has said. */
  private takeSync(id: string, sync: GitSyncStatus, fetchNo: number): void {
    const taken = this.takenOf(id);
    if (fetchNo <= taken.sync) return;
    this.taken.set(id, { ...taken, sync: fetchNo });
    this.syncBySession = { ...this.syncBySession, [id]: sync };
    // Nothing left to push (the agent or a terminal pushed it), so an
    // earlier failure no longer applies. Needs an upstream: a branch that
    // was never pushed also reports ahead 0. Only a failure from before
    // this fetch started: one that landed during it is newer than the count.
    const pushErr = this.pushErrorBySession[id];
    const over = pushErr?.unpublished ? !sync.unpublished : sync.upstream && sync.ahead === 0;
    if (pushErr && pushErr.afterFetch < fetchNo && over) this.dismissPushError(id);
  }

  /** Read again where the branch stands: git here only, not GitHub. False
   *  when it couldn't be read. */
  async readPosition(id: string): Promise<boolean> {
    const fetchNo = ++this.syncFetches;
    try {
      this.takeSync(id, await window.groveBench.getGitSyncStatus(id, this.branchPr(id, this.getPrs(id))), fetchNo);
      return true;
    } catch (e) {
      console.error('Failed to read where the branch stands:', e);
      return false;
    }
  }

  /** Read again what is here that a merge would leave out: where the branch
   *  stands, and the files not committed. Says which could be read: of
   *  one that couldn't, the stores still have what was read before. */
  async readHere(id: string): Promise<{ commits: boolean; files: boolean }> {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const [commits, files] = await Promise.all([
      this.readPosition(id),
      linkedRepo === null ? gitStatusStore.reload(threadId).then((status) => status !== null) : linkedStore.refresh(threadId),
    ]);
    return { commits, files };
  }

  /** The conversation the user now has on screen (null for none). It is
   *  polled every sweep, and fetched straight away when its data is older
   *  than one poll, since it may have been on the idle cadence. The one being
   *  left counts as viewed until now. */
  setViewing(sessionId: string | null): void {
    const now = Date.now();
    if (this.viewingId) this.lastViewed.set(this.viewingId, now);
    this.viewingId = sessionId;
    if (!sessionId) return;
    this.lastViewed.set(sessionId, now);
    for (const id of this.checkouts(sessionId)) {
      if (now - (this.lastFetch.get(id) ?? 0) >= POLL_MS) void this.refresh(id, true);
    }
  }

  /** Whether a checkout's refresh is due. Minimised, nothing is looked at: it
   *  is checked every IDLE_POLL_MS for a desktop notification or an automatic
   *  turn, and not at all when neither can come of it. */
  private isDue(id: string, now: number): boolean {
    const idleDue = now - (this.lastFetch.get(id) ?? 0) >= IDLE_POLL_MS;
    if (!checksPaused()) return idleDue || this.pollsEverySweep(id, now);
    const auto = this.getAuto(id);
    return idleDue && (settingsStore.current.notifyOnPrAlert || auto.fixCi || auto.addressReviews);
  }

  /** Refreshed on every sweep: the conversation on screen, one viewed
   *  recently, or one with PR automation on (it acts on CI and reviews as
   *  they land). The rest wait for IDLE_POLL_MS between refreshes. */
  private pollsEverySweep(sessionId: string, now: number): boolean {
    const threadId = threadOf(sessionId);
    if (threadId === this.viewingId) return true;
    // The board shows every thread's PR, and its Review and Done columns
    // follow them; threads without one have nothing to move them.
    if (this.boardShowing && this.getPrs(sessionId).length > 0) return true;
    const auto = this.getAuto(sessionId);
    if (auto.fixCi || auto.addressReviews) return true;
    const viewed = this.lastViewed.get(threadId);
    return viewed !== undefined && now - viewed < RECENT_VIEW_MS;
  }

  /** Poll every open session (focused or not; idle ones less often, see
   *  pollsEverySweep) — started once from App.
   *  Self-scheduling so a slow sweep never overlaps the next one, and spaced
   *  out while refreshes are slow (SLOW_REFRESH_MS). A minimised window
   *  checks less, or not at all (isDue), and a sweep runs as soon as it is
   *  shown again, so it doesn't come back to minutes-old checks. */
  startGlobalPolling(getSessionIds: () => string[]): void {
    if (this.getPolledSessionIds) return;
    this.getPolledSessionIds = getSessionIds;
    this.globalTimer = setTimeout(() => void this.sweep(), POLL_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  /** Stop the global sweep (tests, teardown), and the queued auto turns'
   *  fetches with it. */
  stopGlobalPolling(): void {
    if (this.globalTimer) clearTimeout(this.globalTimer);
    this.globalTimer = null;
    this.boardShowing = false;
    for (const id of [...this.settleTimers.keys()]) this.clearSettleTimer(id);
    this.getPolledSessionIds = null;
    this.pollMs = POLL_MS;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private onVisibilityChange = (): void => {
    if (document.hidden) return;
    this.sweepNow();
  };

  /** Run the next sweep now rather than when its timer is due. */
  private sweepNow(): void {
    if (this.sweeping || !this.getPolledSessionIds) return;
    if (this.globalTimer) clearTimeout(this.globalTimer);
    this.globalTimer = null;
    void this.sweep();
  }

  /** The board (alpha) is on screen, or no longer is. While it is, threads
   *  with a PR refresh every sweep (pollsEverySweep), and one sweep runs as it
   *  opens, so a PR merged meanwhile moves its card to Done within a minute,
   *  not the idle five. Still one thread at a time, as every sweep is. */
  setBoardShowing(showing: boolean): void {
    if (showing === this.boardShowing) return;
    this.boardShowing = showing;
    if (showing) this.sweepNow();
  }

  /** One pass over every polled session. Sequential to avoid a burst of
   *  parallel gh processes, but bounded per session so a stuck fetch can't
   *  stall the rest. Always re-arms the next sweep, whatever happened. */
  private async sweep(): Promise<void> {
    if (this.sweeping || !this.getPolledSessionIds) return;
    this.sweeping = true;
    try {
      // Each refresh is a `gh` network call plus two git processes per
      // session: only those due.
      let refreshed = false;
      let slow = false;
      for (const id of this.getPolledSessionIds().flatMap((threadId) => this.checkouts(threadId))) {
        const now = Date.now();
        if (!this.isDue(id, now)) continue;
        await withTimeout(this.refresh(id, true), SWEEP_REFRESH_TIMEOUT_MS);
        refreshed = true;
        if (Date.now() - now >= SLOW_REFRESH_MS) slow = true;
      }
      // A sweep with nothing due says nothing about how busy the PC is.
      if (refreshed) this.pollMs = slow ? Math.min(this.pollMs * 2, MAX_POLL_MS) : POLL_MS;
    } catch (e) {
      console.error('PR status sweep failed:', e);
    } finally {
      this.sweeping = false;
      if (this.getPolledSessionIds !== null) this.globalTimer = setTimeout(() => void this.sweep(), this.pollMs);
    }
  }

  /** Refresh every checkout of a thread. Throttled unless forced, so rapid
   *  tab switching doesn't spawn a gh process per switch. */
  refreshThread(threadId: string, force = false): void {
    for (const id of this.checkouts(threadId)) void this.refresh(id, force);
  }

  /** The checkout whose Create PR dialog is open. Here, and drawn by the
   *  thread's pane, so leaving the Branch tab keeps what is typed in it. */
  creatingPrFor = $state<string | null>(null);

  /** The same for its Publish to GitHub dialog. */
  publishingFor = $state<string | null>(null);

  /** What the Branch tab started and is waiting for, by checkout: a push, the
   *  making of a PR (a push too, until the PR is there), or an ask to the
   *  agent whose comments or base branch are being read. Here,
   *  not in the tab, which can close and open again meanwhile. */
  private underWay = $state<Record<string, true>>({});

  isUnderWay(id: string, what: 'push' | 'ask' | 'create'): boolean {
    return !!this.underWay[`${what} ${id}`];
  }

  /** Run one of those, unless the same one is under way: then undefined. */
  async runOnce<T>(id: string, what: 'push' | 'ask' | 'create', run: () => Promise<T>): Promise<T | undefined> {
    if (this.isUnderWay(id, what)) return undefined;
    this.underWay[`${what} ${id}`] = true;
    try {
      return await run();
    } finally {
      delete this.underWay[`${what} ${id}`];
      if (what === 'push') delete this.pushStops[id];
    }
  }

  /** The pushes under way asked to stop, by checkout. `late`: the push was
   *  done by then. */
  private pushStops = $state<Record<string, 'asked' | 'late'>>({});

  pushStop(id: string): 'asked' | 'late' | undefined {
    return this.pushStops[id];
  }

  /** Stop the push under way there, which ends once it has. */
  async stopPush(id: string): Promise<void> {
    if (!this.isUnderWay(id, 'push') || this.pushStops[id]) return;
    this.pushStops[id] = 'asked';
    const stopped = await window.groveBench.stopPush(id).catch(() => false);
    if (!stopped && this.pushStops[id]) this.pushStops[id] = 'late';
  }

  /** Push the session branch to origin (sets upstream on first push). A
   *  failure is kept for the status bar (see getPushError) and rethrown. One
   *  the user stopped is no failure. */
  async push(sessionId: string): Promise<void> {
    await this.pushing(sessionId, () => window.groveBench.push(sessionId));
    await this.refresh(sessionId, true);
  }

  private async pushing(sessionId: string, run: () => Promise<void>, what?: string): Promise<void> {
    const branch = this.branchOf(sessionId);
    this.dismissPushError(sessionId);
    try {
      await run();
    } catch (e) {
      const message = stripIpcErrorPrefix(e instanceof Error ? e.message : String(e ?? '')) || 'Push failed';
      // It may have got there first: every caller reads where it stands now.
      if (message === PUSH_STOPPED) return;
      // The project itself may have been pushed on the way to this failure,
      // and a refused push fetched what origin has.
      await this.readPosition(sessionId);
      const unpublished = !!this.getSync(sessionId).unpublished;
      this.pushErrorBySession = { ...this.pushErrorBySession, [sessionId]: { message, branch, afterFetch: this.syncFetches, unpublished } };
      // The Branch tab shows it only under the branch it was pushed from. The
      // end says the most: what a hook said can be long.
      if (this.branchOf(sessionId) !== branch) {
        sessionStore.setError(`Pushing ${what ?? branch} failed: ${message.length > 300 ? `…${message.slice(-300)}` : message}`);
      }
      throw e;
    }
  }

  /** Push the project's base branch to an origin with nothing on it. */
  async pushBase(id: string): Promise<void> {
    await this.pushing(id, () => window.groveBench.pushBaseBranch(id), 'the base branch');
    await this.refreshProject(id);
  }

  /** Put the project on GitHub. Done once it has its repository: the base
   *  branch goes on being pushed as any push does, and one that fails is
   *  kept as a failed push. */
  async publish(id: string, opts: PublishOpts): Promise<void> {
    await window.groveBench.publishProject(id, opts);
    this.dismissPushError(id);
    await this.readPosition(id);
    void this.runOnce(id, 'push', () => this.pushBase(id)).catch(() => {});
  }

  /** Read every thread of the same project again: it has a remote now, or a
   *  base branch there. */
  private async refreshProject(id: string): Promise<void> {
    const repo = this.repoOf(id);
    const others = Object.keys(this.syncBySession).filter((other) => other !== id && this.repoOf(other) === repo);
    await Promise.all([this.refresh(id, true), ...others.map((other) => this.readPosition(other))]);
  }

  // ─── PR actions (pr-actions.ts in main) ───

  /** What the PR tab may offer for each thread's PR, and the PR state
   *  it was asked for (actionKey): GitHub's answers change with it, as
   *  auto-merge can't be turned on for a PR that can already merge. */
  actionOptionsBySession = $state<Record<string, { key: string; options: PrActionOptions }>>({});
  /** The PR number whose branch the PR tab deleted, until a fetch says so. */
  branchDeletedBySession = $state<Record<string, number>>({});

  /** The PR tab's action under way in each thread, and what the last one
   *  came to. Here, not in the PR tab, which can close (or show another
   *  step) before GitHub answers. */
  prActionBySession = $state<Record<string, PrActionState>>({});

  /** Run a PR action for the PR tab, one at a time per checkout. `label`
   *  names it in an error; `doing` is what the tab says meanwhile. `left`
   *  says whether the tab was left by the time it ends: a failure is then
   *  said in the app, and is still in the tab when it opens again. */
  async runPrAction(
    sessionId: string,
    { from, label, doing, left }: { from: PrActionFrom; label: string; doing: string; left: () => boolean },
    run: () => Promise<string | null | undefined | void>,
  ): Promise<boolean> {
    if (this.prActionBySession[sessionId]?.busy) return false;
    const number = this.getPr(sessionId)?.number;
    const settle = (state: PrActionState) => { this.prActionBySession = { ...this.prActionBySession, [sessionId]: state }; };
    settle({ from, busy: { label, doing }, error: null, note: null });
    try {
      const note = (await run()) ?? null;
      settle({ from, busy: null, error: null, note });
      return true;
    } catch (e) {
      const error = prActionError(e, label);
      settle({ from, busy: null, error, note: null });
      // Why it was refused may be news here, and one that got no answer in
      // time may have gone through.
      void this.refresh(sessionId, true);
      if (left()) sessionStore.setError(`#${number}: ${error}`);
      return false;
    }
  }

  /** Drop what the last PR action started there came to, once it has been
   *  read. */
  clearPrAction(sessionId: string, from: PrActionFrom): void {
    const last = this.prActionBySession[sessionId];
    if (!last || last.busy || last.from !== from) return;
    const { [sessionId]: _drop, ...rest } = this.prActionBySession;
    this.prActionBySession = rest;
  }

  /** What the PR tab may offer for the thread's PR, once asked for
   *  (loadActionOptions); null before, or for a PR in another state. */
  getActionOptions(sessionId: string): PrActionOptions | null {
    const pr = this.getPr(sessionId);
    const entry = this.actionOptionsBySession[sessionId];
    return pr && entry?.key === actionKey(pr) ? entry.options : null;
  }

  /** Ask GitHub what the PR tab may offer for the thread's PR, unless it
   *  already said for this state of it. Quietly gives up: the PR tab then
   *  offers only what needs no answer. */
  async loadActionOptions(sessionId: string): Promise<void> {
    const pr = this.getPr(sessionId);
    if (!pr?.headRefName || (pr.state !== 'OPEN' && pr.state !== 'MERGED')) return;
    const key = actionKey(pr);
    // Asked once: the PR tab's header and its next step both ask as it opens.
    if (this.actionOptionsBySession[sessionId]?.key === key || this.optionsAsked.get(sessionId) === key) return;
    this.optionsAsked.set(sessionId, key);
    try {
      const options = await window.groveBench.getPrActionOptions(sessionId, prRef(pr), pr.headRefName);
      this.actionOptionsBySession = { ...this.actionOptionsBySession, [sessionId]: { key, options } };
    } catch { /* offered without */ } finally {
      if (this.optionsAsked.get(sessionId) === key) this.optionsAsked.delete(sessionId);
    }
  }
  private optionsAsked = new Map<string, string>();

  /** The merge method for the thread's project: the one last used there,
   *  if the repository still allows it, else the first it allows. */
  mergeMethod(sessionId: string, allowed?: readonly MergeMethod[]): MergeMethod {
    const saved = readMergeMethod(this.repoOf(sessionId));
    if (saved && (!allowed || allowed.includes(saved))) return saved;
    return allowed?.[0] ?? 'squash';
  }

  /** Merge the thread's PR, as the PR tab's confirm said: `headSha` is the
   *  commit the confirm showed, so GitHub refuses if the branch has moved
   *  since. Then refetch. Throws GitHub's reason when it refuses. */
  async mergePr(sessionId: string, opts: { method: MergeMethod; headSha: string; admin?: boolean; deleteBranch?: boolean }): Promise<PrActionResult> {
    const pr = this.requirePr(sessionId);
    const result = await window.groveBench.mergePr(sessionId, {
      ...prRef(pr), method: opts.method, headSha: opts.headSha,
      ...(opts.admin ? { admin: true } : {}),
      ...(opts.deleteBranch ? { deleteBranch: true } : {}),
    }, pr.headRefName);
    writeMergeMethod(this.repoOf(sessionId), opts.method);
    if (result.branchDeleted) this.branchDeletedBySession = { ...this.branchDeletedBySession, [sessionId]: pr.number };
    await this.refresh(sessionId, true);
    return result;
  }

  /** Delete the merged PR's branch on GitHub, if nothing still needs it. */
  async deletePrBranch(sessionId: string): Promise<PrActionResult> {
    const pr = this.requirePr(sessionId);
    if (!pr.headRefName) throw new Error('The PR\'s branch isn\'t known');
    const result = await window.groveBench.deletePrBranch(sessionId, prRef(pr), pr.headRefName);
    if (result.branchDeleted) this.branchDeletedBySession = { ...this.branchDeletedBySession, [sessionId]: pr.number };
    return result;
  }

  /** Whether the PR tab deleted the PR's branch (its options may say it can
   *  still be deleted until GitHub's next answer). */
  branchDeleted(sessionId: string): boolean {
    const pr = this.getPr(sessionId);
    return !!pr && this.branchDeletedBySession[sessionId] === pr.number;
  }

  async setAutoMerge(sessionId: string, on: boolean, method?: MergeMethod): Promise<void> {
    const pr = this.requirePr(sessionId);
    await window.groveBench.setPrAutoMerge(sessionId, prRef(pr), on, method);
    if (on && method) writeMergeMethod(this.repoOf(sessionId), method);
    await this.refresh(sessionId, true);
  }

  async setDraft(sessionId: string, draft: boolean): Promise<void> {
    await window.groveBench.setPrDraft(sessionId, prRef(this.requirePr(sessionId)), draft);
    await this.refresh(sessionId, true);
  }

  async setOpen(sessionId: string, open: boolean): Promise<void> {
    await window.groveBench.setPrOpen(sessionId, prRef(this.requirePr(sessionId)), open);
    await this.refresh(sessionId, true);
  }

  /** Update the PR's branch from its base on GitHub, then the thread's
   *  copy. Main decides about the copy when GitHub is done, so it names the
   *  threads working now (background agents included), and checks for a
   *  turn itself then. Says what became of the copy. */
  async updateBranch(sessionId: string, rebase: boolean): Promise<PrUpdateResult> {
    const pr = this.requirePr(sessionId);
    if (!pr.headRefName) throw new Error('The PR\'s branch isn\'t known');
    const busy = sessionStore.sessions.filter((s) => threadWorking(s.id)).map((s) => s.id);
    const result = await window.groveBench.updatePrBranch(sessionId, prRef(pr), rebase, pr.headRefName, busy);
    if (result.pulled) this.filesChanged(sessionId);
    await this.refresh(sessionId, true);
    return result;
  }

  private requirePr(sessionId: string): PrInfo {
    const pr = this.getPr(sessionId);
    if (!pr) throw new Error('This thread has no PR');
    return pr;
  }

  /** What was typed for a PR that wasn't made once its dialog was closed, by
   *  checkout, for the dialog to open with again. */
  readonly unmadePrs = new Map<string, { branch: string; opts: PrCreateOpts; error: string }>();

  /** Push the branch and open a PR via the gh CLI (manual dialog path). Null
   *  when the user stopped the push. */
  async createPr(sessionId: string, opts: PrCreateOpts): Promise<PrInfo | null> {
    let pr: PrInfo | undefined;
    try {
      pr = await this.runOnce(sessionId, 'push', () => this.runOnce(sessionId, 'create', () => window.groveBench.createPr(sessionId, opts)));
    } catch (e) {
      // The push may have gone through, and the PR may have been made.
      void this.refresh(sessionId, true);
      if (stripIpcErrorPrefix(errorMessage(e, '')) === PUSH_STOPPED) return null;
      throw e;
    }
    if (!pr) throw new Error('This branch is being pushed already. Wait for that to end, or stop it in the Branch tab.');
    // The new PR becomes primary: it goes to the head of the list and any
    // user override is dropped in its favour.
    const rest = this.getPrs(sessionId).filter((p) => p.number !== pr.number);
    this.prsBySession = { ...this.prsBySession, [sessionId]: [pr, ...rest] };
    // A list asked for before this may not have it.
    this.taken.set(sessionId, { ...this.takenOf(sessionId), prs: this.syncFetches });
    const { [sessionId]: _chosen, ...restPrimary } = this.primaryBySession;
    this.primaryBySession = restPrimary;
    this.saveAuto(sessionId, { follow: undefined });
    this.prBaseChanged(sessionId);
    void this.refresh(sessionId, true);
    return pr;
  }

  /** Post a review on one of the session's PRs, then refetch so the review
   *  decision shows. Throws GitHub's reason when it refuses. */
  async submitReview(sessionId: string, review: PrReviewSubmit): Promise<PrReviewSubmitResult> {
    let result: PrReviewSubmitResult;
    try {
      result = await window.groveBench.submitPrReview(sessionId, review);
    } catch (e) {
      throw new Error(stripIpcErrorPrefix(e instanceof Error ? e.message : String(e ?? '')) || 'Review failed', { cause: e });
    }
    void this.refresh(sessionId, true);
    return result;
  }

  // ── Failed CI jobs: their logs, and reruns ──

  /** Show the end of a failed job's log in the Focus panel, at its last
   *  error. Throws a readable error. */
  async openJobLog(sessionId: string, run: FailingRun, job: FailingJob): Promise<void> {
    if (!job.id) throw new Error('This check names no job, so there is no log to read here');
    let log: CiLogTail;
    try {
      log = await window.groveBench.getPrJobLog(sessionId, run.repo, job.id);
    } catch (e) {
      throw new Error(stripIpcErrorPrefix(errorMessage(e, '')) || 'Could not read the log', { cause: e });
    }
    // Ends in words, so a job named like a file ("lint.ts") isn't
    // highlighted as that kind of code.
    const title = `${run.workflow ? `${run.workflow} / ` : ''}${job.name}: end of log`;
    markdownPreviewStore.showCode(log.text || '(The log is empty)', title, threadOf(sessionId), log.errorLine ? { start: log.errorLine, end: log.errorLine } : undefined);
  }

  /** Where a rerun of the run's failed jobs stands, as far as this app knows. */
  getRerun(sessionId: string, runId: string): 'requesting' | 'requested' | undefined {
    const mark = this.rerunsBySession[sessionId]?.[runId];
    return mark ? ('requestedAt' in mark ? 'requested' : 'requesting') : undefined;
  }

  /** Ask GitHub to rerun a run's failed jobs. Throws a readable error. */
  async rerunFailedJobs(sessionId: string, run: FailingRun): Promise<void> {
    if (this.getRerun(sessionId, run.runId)) return;
    this.setRerunMark(sessionId, run.runId, { requesting: true });
    try {
      await window.groveBench.rerunPrFailedJobs(sessionId, run.repo, run.runId);
    } catch (e) {
      const message = stripIpcErrorPrefix(errorMessage(e, '')) || 'Rerun failed';
      // No answer in time: it may have started, so it isn't offered again
      // straight away (the mark expires if it never shows).
      if (message === CI_RERUN_UNANSWERED) this.markRequested(sessionId, run);
      else this.setRerunMark(sessionId, run.runId, undefined);
      throw new Error(message, { cause: e });
    }
    this.markRequested(sessionId, run);
    void this.refresh(sessionId, true);
  }

  private markRequested(sessionId: string, run: FailingRun): void {
    const requestedAt = Date.now();
    this.setRerunMark(sessionId, run.runId, { requestedAt, jobs: failedJobsKey(run) });
    const timerKey = `${sessionId}\0${run.runId}`;
    this.rerunTimers.set(timerKey, setTimeout(() => {
      this.rerunTimers.delete(timerKey);
      const mark = this.rerunsBySession[sessionId]?.[run.runId];
      if (mark && 'requestedAt' in mark && mark.requestedAt === requestedAt) this.setRerunMark(sessionId, run.runId, undefined);
    }, RERUN_MARK_MS));
  }

  private setRerunMark(sessionId: string, runId: string, mark: RerunMark | undefined): void {
    if (!mark) {
      const timerKey = `${sessionId}\0${runId}`;
      clearTimeout(this.rerunTimers.get(timerKey));
      this.rerunTimers.delete(timerKey);
    }
    const { [runId]: _old, ...rest } = this.rerunsBySession[sessionId] ?? {};
    this.rerunsBySession = { ...this.rerunsBySession, [sessionId]: mark ? { ...rest, [runId]: mark } : rest };
  }

  /** Drop the rerun marks the PR data has caught up with: the run going
   *  again, its failed jobs replaced by a new attempt's, or no longer
   *  failing. */
  private pruneReruns(sessionId: string): void {
    const marks = this.rerunsBySession[sessionId];
    if (!marks) return;
    const runs = (this.prsBySession[sessionId] ?? []).flatMap((pr) => pr.failingRuns ?? []);
    for (const [runId, mark] of Object.entries(marks)) {
      if (!('requestedAt' in mark)) continue;
      const run = runs.find((r) => r.runId === runId);
      if (!run || run.pending || failedJobsKey(run) !== mark.jobs) this.setRerunMark(sessionId, runId, undefined);
    }
  }

  // ── Agent actions ──

  // Each is a message in the thread: sent now, or queued while the agent
  // works. False when it isn't running, so can't be asked anything.

  /** Whether the agent can be asked: now, or once its turn ends. */
  canAsk(id: string): boolean {
    const status = sessionStore.sessions.find((s) => s.id === threadOf(id))?.status;
    return status === 'running' || status === 'sleeping' || status === 'starting';
  }

  /** How far an ask has got: queued, being worked on, or neither. */
  askState(id: string, ask: AgentAsk): 'queued' | 'working' | null {
    return messageStore.aboutState(threadOf(id), aboutTag(id, ask));
  }

  private ask(id: string, prompt: string, asks: AgentAsk[]): 'sent' | 'queued' | false {
    if (!this.canAsk(id)) return false;
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const text = linkedRepo === null ? prompt : inLinkedProject(prompt, sessionStore.nameInThread(threadId, linkedRepo), this.linkedStatus(id)?.path);
    return messageStore.submitAbout(threadId, text, asks.map((a) => aboutTag(id, a)));
  }

  /** The agent has an ask (messageStore.setAboutListener). */
  private onAsked(id: string, ask: AgentAsk): void {
    if (ask.startsWith('comment:')) {
      const marks = this.marksOf(id);
      this.setMarks(id, { ...marks, sent: [...marks.sent, ask.slice('comment:'.length)] });
    } else if (ask === `fix-ci:${this.getPr(id)?.number}`) {
      this.clearAlerts(id, 'ci_failed');
      // Asked for now, by hand or by auto mode: a waiting one would repeat it.
      this.dropPending(id, 'fix');
    }
  }

  /** The agent never got an ask: its comments are there to send again. */
  private onUndelivered(id: string, ask: AgentAsk): void {
    if (!ask.startsWith('comment:')) return;
    const marks = this.marksOf(id);
    this.setMarks(id, { ...marks, sent: marks.sent.filter((c) => c !== ask.slice('comment:'.length)) });
  }

  /** Ask the agent to fix the PR's failing checks. */
  fixCiWithAgent(sessionId: string): 'sent' | 'queued' | false {
    const pr = this.getPr(sessionId);
    return !!pr && this.ask(sessionId, buildFixCiPrompt(pr, this.branchOfPr(sessionId, pr)), [`fix-ci:${pr.number}`]);
  }

  /** Ask the agent to merge the PR's base branch in and sort out the
   *  conflicts. */
  resolveConflictsWithAgent(id: string): 'sent' | 'queued' | false {
    const pr = this.getPr(id);
    return !!pr && this.ask(id, buildConflictsPrompt(pr, this.branchOfPr(id, pr)), [`conflicts:${pr.number}`]);
  }

  /** Ask the agent to bring in what origin's copy of the branch has and this
   *  one lacks, so it can be pushed. */
  catchUpWithAgent(id: string): 'sent' | 'queued' | false {
    const branch = this.branchOf(id);
    const pr = this.getPr(id);
    return this.ask(id, buildCatchUpPrompt(branch, this.getSync(id), pr && isBranchPr(pr, branch) ? pr.headRepo : undefined), ['catch-up']);
  }

  /** Ask the agent to commit, push and open a PR. */
  async createPrWithAgent(id: string): Promise<'sent' | 'queued' | false> {
    const base = await resolveBaseBranch(this.repoOf(id));
    const branch = this.branchOf(id);
    const last = this.getPr(id);
    const ended = last && last.headRefName === branch && (last.state === 'MERGED' || last.state === 'CLOSED') ? last : undefined;
    return this.ask(id, buildCreatePrPrompt(branch, base, ended), ['create-pr']);
  }

  /** The primary PR's review comments, as last read. */
  getComments(sessionId: string): PrCommentsState | null {
    const state = this.commentsBySession[sessionId];
    return state && state.prNumber === this.getPr(sessionId)?.number ? state : null;
  }

  /** How many comments are left to answer, as the tab counts them. Undefined
   *  while that isn't known: they aren't all read, or there may be new ones. */
  private openCommentCount(id: string): number | undefined {
    const pr = this.getPr(id);
    const read = this.getComments(id);
    if (!pr || !read?.list || read.key !== commentsKey(pr) || read.failed || read.more) return undefined;
    return openThreads(read.list, new Set(this.getDismissedComments(id))).length;
  }

  /** Read the primary PR's review comments for the PR tab, unless what is
   *  there is fresh. A failure keeps the last ones. */
  async loadComments(sessionId: string, force = false): Promise<void> {
    const pr = this.getPr(sessionId);
    if (!pr) return;
    const key = commentsKey(pr);
    const had = this.getComments(sessionId);
    if (!force && had?.key === key && (had.loading || Date.now() - had.readAt < COMMENTS_FRESH_MS)) return;
    const readAt = Date.now();
    const state = { prNumber: pr.number, key, readAt, list: had?.list ?? null, more: had?.more ?? false, hidden: had ? had.hidden : 0 };
    this.commentsBySession = { ...this.commentsBySession, [sessionId]: { ...state, loading: true, failed: false } };
    const settle = (next: Pick<PrCommentsState, 'list' | 'more' | 'hidden' | 'failed'>) => {
      // A newer read, or another PR's, or the thread is gone.
      const now = this.commentsBySession[sessionId];
      if (now?.readAt !== readAt || now.key !== key) return;
      this.commentsBySession = { ...this.commentsBySession, [sessionId]: { ...state, ...next, loading: false } };
    };
    try {
      const { list, more, hidden } = await window.groveBench.getPrReviewComments(sessionId, pr.number);
      settle({ list: this.takeComments(sessionId, list), more, hidden: hidden === undefined ? 0 : hidden, failed: false });
    } catch {
      settle({ list: state.list, more: state.more, hidden: state.hidden, failed: true });
    }
  }

  /** Replies being written and threads being resolved, by checkout and then
   *  thread. Here, as the tab can close meanwhile. */
  private threadWorkBySession = $state<Record<string, Record<string, ThreadWork>>>({});

  getThreadWork(id: string, threadId: string): ThreadWork {
    return this.threadWorkBySession[id]?.[threadId] ?? {};
  }

  private setThreadWork(id: string, threadId: string, work: ThreadWork): void {
    this.threadWorkBySession = { ...this.threadWorkBySession, [id]: { ...this.threadWorkBySession[id], [threadId]: work } };
  }

  /** What is typed in a thread's reply box, or undefined to close it. */
  setReplyDraft(id: string, threadId: string, draft: string | undefined): void {
    this.setThreadWork(id, threadId, { ...this.getThreadWork(id, threadId), draft, error: undefined });
  }

  /** Post the reply written to a thread. Whether GitHub took it. */
  postReply(id: string, thread: PrCommentThread): Promise<boolean> {
    const body = this.getThreadWork(id, thread.id).draft?.trim();
    if (!body) return Promise.resolve(false);
    const known = new Set(this.getComments(id)?.list?.map((c) => c.id));
    return this.changeThread(id, thread, 'reply', async (pr) => {
      let reply: PrReviewComment | null;
      try {
        reply = await window.groveBench.replyToPrComment(id, pr, thread.id, body);
      } catch (e) {
        if (!errorMessage(e, '').includes(PR_REPLY_UNSURE)) throw e;
        await this.loadComments(id, true);
        const posted = this.getComments(id)?.list?.some((c) => c.mine && c.replyTo === thread.id && !known.has(c.id) && c.body.replace(/\r\n/g, '\n').trim() === body);
        if (!posted) throw e;
        return (list) => list;
      }
      // Without what GitHub made of it, the comments are read again.
      return reply && ((list) => [...list.filter((c) => c.id !== reply.id), { ...reply, ...(thread.resolved ? { resolved: true as const } : {}) }]);
    });
  }

  /** Mark a thread resolved on GitHub, or open it again. Whether it did. */
  async setThreadResolved(id: string, thread: PrCommentThread, resolved: boolean): Promise<boolean> {
    const done = await this.changeThread(id, thread, 'resolve', async (pr) => {
      if (!thread.github) throw new Error("GitHub didn't say which thread this is");
      await window.groveBench.setPrThreadResolved(id, pr, thread.github.id, resolved);
      return (list) => list.map((c) => ((c.replyTo ?? c.id) === thread.id ? { ...c, resolved: resolved ? true as const : undefined } : c));
    });
    if (!done) return false;
    if (resolved) messageStore.removeQueuedAbout(threadOf(id), new Set(thread.comments.map((c) => aboutTag(id, `comment:${c.id}`))));
    // A merge can wait for every conversation to be resolved.
    void this.refresh(id, true);
    return true;
  }

  /** Change a thread on GitHub, then the comments here in the same way, so
   *  it shows at once. */
  private async changeThread(
    id: string, thread: PrCommentThread, busy: 'reply' | 'resolve',
    change: (pr: PrRef) => Promise<((list: PrReviewComment[]) => PrReviewComment[]) | null>,
  ): Promise<boolean> {
    const pr = this.getPr(id);
    const before = this.getThreadWork(id, thread.id);
    if (!pr || before.busy) return false;
    this.setThreadWork(id, thread.id, { ...before, busy, error: undefined });
    try {
      const apply = await change({ number: pr.number, url: pr.url });
      const draft = busy === 'reply' ? undefined : this.getThreadWork(id, thread.id).draft;
      this.setThreadWork(id, thread.id, { draft });
      const now = this.getComments(id);
      if (now?.prNumber !== pr.number) return true;
      if (apply && now.list) this.commentsBySession = { ...this.commentsBySession, [id]: { ...now, list: apply(now.list) } };
      // A read under way may have been answered before this.
      if (!apply || now.loading) void this.loadComments(id, true);
      return true;
    } catch (e) {
      const { draft } = this.getThreadWork(id, thread.id);
      this.setThreadWork(id, thread.id, { draft, error: prActionError(e, busy === 'reply' ? 'Reply' : 'Resolve') });
      return false;
    }
  }

  private marksOf(id: string): CommentMarks {
    const live = this.marksBySession[id];
    if (live) return live;
    let saved = this.loadedMarks.get(id);
    if (!saved) {
      saved = loadMarks(id);
      this.loadedMarks.set(id, saved);
    }
    return saved;
  }

  private setMarks(id: string, marks: CommentMarks): void {
    const newest = (ids: readonly string[]) => [...new Set(ids)].slice(-MAX_MARKS);
    const next = { sent: newest(marks.sent), dismissed: newest(marks.dismissed), versions: Object.fromEntries(Object.entries(marks.versions).slice(-2 * MAX_MARKS)) };
    this.marksBySession = { ...this.marksBySession, [id]: next };
    persistMarks(id, next);
  }

  /** These comments' versions as they are now, with those there already. */
  private versionsWith(id: string, comments: readonly PrReviewComment[]): Record<string, string> {
    return { ...this.marksOf(id).versions, ...Object.fromEntries(comments.map((c) => [c.id, commentVersion(c)])) };
  }

  /** Comments just read, without those that show nothing. One edited since
   *  it was sent or dismissed is there to answer again. */
  private takeComments(id: string, read: PrReviewComment[]): PrReviewComment[] {
    const list = shownComments(read);
    const { sent, dismissed, versions } = this.marksOf(id);
    const marked = new Set([...sent, ...dismissed]);
    const changed = list.filter((c) => marked.has(c.id) && versions[c.id] !== commentVersion(c));
    if (changed.length > 0) {
      // One with no version yet isn't known to be edited: it is kept from now.
      const edited = new Set(changed.filter((c) => versions[c.id] !== undefined).map((c) => c.id));
      const left = (ids: readonly string[]) => ids.filter((c) => !edited.has(c));
      this.setMarks(id, { sent: left(sent), dismissed: left(dismissed), versions: this.versionsWith(id, changed) });
    }
    return list;
  }

  /** Comments the agent has been sent, by id. */
  getSentComments(sessionId: string): readonly string[] {
    return this.marksOf(sessionId).sent;
  }

  /** Comments you dismissed, by id: GitHub can only resolve those on a line
   *  of code. Only Grove knows. */
  getDismissedComments(id: string): readonly string[] {
    return this.marksOf(id).dismissed;
  }

  setDismissed(id: string, commentIds: readonly string[], dismissed: boolean): void {
    const marks = this.marksOf(id);
    const others = marks.dismissed.filter((c) => !commentIds.includes(c));
    const now = (this.getComments(id)?.list ?? []).filter((c) => commentIds.includes(c.id));
    this.setMarks(id, { ...marks, dismissed: dismissed ? [...others, ...commentIds] : others, versions: this.versionsWith(id, now) });
  }

  /** What a turn is for, lowest first: a comment the agent never had, one
   *  edited since, and then one it has (or will, once its turn comes) or your
   *  own. */
  private commentRank(id: string, comments: readonly PrReviewComment[]): (c: PrReviewComment) => number {
    const handled = this.handledComments(id, comments);
    const { versions } = this.marksOf(id);
    return (c) => (c.mine || handled.has(c.id) ? 2 : c.id in versions ? 1 : 0);
  }

  /** commentRank for an automatic turn, which is for what came since the box
   *  was ticked. What was there before stays for you to send, and goes with a
   *  new reply to it only so the agent can follow that, as does what you
   *  dismissed. */
  private autoRank(id: string, comments: readonly PrReviewComment[]): (c: PrReviewComment) => number {
    const rank = this.commentRank(id, comments);
    const dismissed = new Set(this.getDismissedComments(id));
    const since = this.savedAuto(id).commentsSince ?? 0;
    // GitHub's times are in whole seconds, rounded down.
    const before = (c: PrReviewComment) => !!c.createdAt && Date.parse(c.createdAt) + 1000 <= since;
    return (c) => (dismissed.has(c.id) || (rank(c) === 0 && before(c)) ? 2 : rank(c));
  }

  /** Ask the agent to address these comments, as many as one turn holds: the
   *  others stay to send. `someHidden`: some may be
   *  hidden on GitHub, as when the tab's own couldn't be checked. */
  sendComments(
    sessionId: string, comments: PrReviewComment[], pr = this.getPr(sessionId), someHidden = this.getComments(sessionId)?.hidden === null,
    rank = this.commentRank(sessionId, comments),
  ): 'sent' | 'queued' | false {
    if (!pr || comments.length === 0) return false;
    const held = commentsThatFit(comments, rank);
    const later = comments.filter((c) => rank(c) < 2 && !held.includes(c)).length;
    const went = this.ask(sessionId, buildAddressReviewsPrompt(pr.number, this.branchOfPr(sessionId, pr), held, { someHidden, later }), held.map((c) => `comment:${c.id}` as const));
    // Marked as sent once the agent has them (onAsked), as they are here.
    if (went) this.setMarks(sessionId, { ...this.marksOf(sessionId), versions: this.versionsWith(sessionId, held) });
    return went;
  }

  /** Fetch the PR's review feedback and send a turn asking the agent to address it.
   *  Threads resolved on GitHub or dismissed are left out, and by hand so are
   *  those sent or queued already, while there are others.
   *  auto (auto mode) drops comments from non-collaborators, and sends only
   *  while the agent is idle: it waits on its own terms (PendingAuto). It
   *  sends the threads with a comment that is new since the box was ticked
   *  (autoRank), and with them those edited since the agent had them, but
   *  nothing when there is only the latter.
   *  Returns why nothing was sent so callers can surface it instead of failing silently. */
  async addressReviewsWithAgent(sessionId: string, opts: { auto?: boolean } = {}): Promise<'sent' | 'queued' | 'empty' | 'busy'> {
    const pr = this.getPr(sessionId);
    const canGo = () => (opts.auto ? this.sessionIdle(sessionId) : this.canAsk(sessionId));
    if (!pr || !canGo()) return 'busy';
    this.reviewFetches.set(sessionId, (this.reviewFetches.get(sessionId) ?? 0) + 1);
    let all: PrReviewComment[];
    let someHidden: boolean;
    try {
      const read = await window.groveBench.getPrReviewComments(sessionId, pr.number);
      all = this.takeComments(sessionId, read.list);
      someHidden = read.hidden === null;
    } finally {
      const left = (this.reviewFetches.get(sessionId) ?? 0) - 1;
      if (left > 0) this.reviewFetches.set(sessionId, left);
      else this.reviewFetches.delete(sessionId);
    }
    const dismissed = new Set(this.getDismissedComments(sessionId));
    const trusted = all.filter((c) => !c.resolved && isTrustedAssociation(c.authorAssociation));
    const rank = opts.auto ? this.autoRank(sessionId, trusted) : this.commentRank(sessionId, all);
    const comments = opts.auto
      ? commentThreads(trusted).filter((t) => t.comments.some((c) => rank(c) < 2)).flatMap((t) => t.comments)
      : threadsToSend(all, this.handledComments(sessionId, all), dismissed).flatMap((t) => t.comments);
    if (comments.length === 0) return 'empty';
    const isNews = (c: PrReviewComment) => rank(c) === 0;
    if (opts.auto && !comments.some(isNews)) return 'empty';
    const held = new Set(commentsThatFit(comments, rank));
    // May have changed during the fetch.
    const went = canGo() && this.sendComments(sessionId, comments, pr, someHidden, rank);
    if (!went) return 'busy';
    this.clearAlerts(sessionId, 'new_comments');
    // Each turn leaves fewer that are news, so this ends.
    if (!comments.some((c) => isNews(c) && !held.has(c))) this.dropPending(sessionId, 'comments');
    else if (opts.auto) this.queueAuto(sessionId, pr.number, { comments: true });
    return went;
  }

  /** How far the comments as a whole have got, once none is left to send:
   *  waiting, being answered, or neither. */
  commentsAskState(id: string): 'queued' | 'working' | null {
    const list = this.getComments(id)?.list ?? [];
    const threads = openThreads(list, new Set(this.getDismissedComments(id)));
    const handled = this.handledComments(id, list);
    if (threads.some((t) => !threadMarked(t, handled))) return null;
    const states = threads.flatMap((t) => t.comments.map((c) => this.askState(id, `comment:${c.id}`)));
    return states.includes('queued') ? 'queued' : states.includes('working') ? 'working' : null;
  }

  /** Of these comments, those the agent has been sent or has queued. */
  handledComments(id: string, comments: readonly PrReviewComment[]): Set<string> {
    const sent = new Set(this.getSentComments(id));
    return new Set(comments.filter((c) => sent.has(c.id) || this.askState(id, `comment:${c.id}`) === 'queued').map((c) => c.id));
  }

  // ── Detection + auto policy ──

  private handleDetection(sessionId: string): void {
    // Alerts are only raised for open threads — a closed one counts as dealt
    // with. One whose agent isn't there (not opened since the launch, or it
    // couldn't start) alerts too: a pull request is often left waiting over a restart. Its
    // automatic turns wait until it is opened (sessionIdle). Detection is skipped entirely (not
    // run-and-suppressed) so the watch state doesn't advance: feedback that
    // arrives while a session is closed still flags the next time the
    // session is running.
    const thread = sessionStore.sessions.find((s) => s.id === threadOf(sessionId));
    if (!this.isLive(sessionId) && !((thread?.status === 'stopped' || thread?.status === 'error') && sessionStore.isOpenTab(thread))) return;

    // Only the primary PR is watched. Each PR keeps its own state so that
    // becoming primary later seeds from its current feedback, not from
    // whatever the previous primary had seen.
    const pr = this.getPr(sessionId);
    if (!pr) return;
    // CI green again: auto-fix gets its full set of attempts back.
    const checks = pr.checks;
    if (checks && checks.failed === 0 && checks.pending === 0 && this.autoFixAttempts.get(sessionId)?.prNumber === pr.number) {
      this.autoFixAttempts.delete(sessionId);
    }
    let states = this.watchStates.get(sessionId);
    if (!states) {
      states = new Map();
      this.watchStates.set(sessionId, states);
    }
    let state = states.get(pr.number);
    if (!state) {
      state = newPrWatchState();
      states.set(pr.number, state);
    }
    const firstLook = !state.seeded;
    for (const event of detectPrEvents(state, pr)) {
      this.handleEvent(sessionId, pr, event);
    }
    // The first look takes what is there as seen, but some of it can be from
    // after the box was ticked: the app was closed, or the PR only found now.
    if (firstLook && state.seeded && state.seenComments.size > 0 && this.getAuto(sessionId).addressReviews) {
      this.queueAuto(sessionId, pr.number, { comments: true });
    }
    this.runPendingAuto(sessionId, pr);
  }

  /** pr is the PR the event was detected on; alerts are pinned to it even
   *  if the primary changes while an auto action is in flight. */
  private handleEvent(sessionId: string, pr: PrInfo, event: PrWatchEvent): void {
    const auto = this.getAuto(sessionId);

    if (event.kind === 'ci_failed') {
      if (auto.fixCi) {
        const result = this.autoFixCi(sessionId, pr.number);
        if (result !== 'wait') return;
        // Busy or at a usage limit: it goes out once the thread is free.
        // The alert shows meanwhile.
        if (pr.headSha) this.queueAuto(sessionId, pr.number, { fixSha: pr.headSha });
      }
      this.addAlert(sessionId, pr.number, { kind: 'ci_failed', checks: event.checks });
      return;
    }

    if (event.kind === 'new_comments') {
      // One only edited is for you to look at: whoever rewrites a comment on
      // every push would keep the agent going.
      if (auto.addressReviews && event.count > event.edited) {
        this.autoAddressReviews(sessionId, pr.number, () => this.addAlert(sessionId, pr.number, { kind: 'new_comments', count: event.count, edited: event.edited }));
        return;
      }
      this.addAlert(sessionId, pr.number, { kind: 'new_comments', count: event.count, edited: event.edited });
    }
  }

  /** The automatic fix turn for the primary PR's failing checks. 'wait' when
   *  the thread is busy or at a usage limit, where an automatic turn would
   *  fail at once and use up an attempt. 'gave_up' after
   *  MAX_AUTO_FIX_ATTEMPTS, with a note asking for you. */
  private autoFixCi(sessionId: string, prNumber: number): 'sent' | 'wait' | 'gave_up' {
    const prev = this.autoFixAttempts.get(sessionId);
    const attempts = prev?.prNumber === prNumber ? prev.attempts : 0;
    if (attempts >= MAX_AUTO_FIX_ATTEMPTS) {
      this.dropPending(sessionId, 'fix');
      this.addAlert(sessionId, prNumber, {
        kind: 'needs_human',
        reason: `Auto-fix tried ${attempts} times on this PR and CI is still failing. Take a look`,
      });
      return 'gave_up';
    }
    // One you queued goes first; should it not help, this has another go.
    if (messageStore.isRateLimited(threadOf(sessionId)) || !this.sessionIdle(sessionId) || this.askState(sessionId, `fix-ci:${prNumber}`)) return 'wait';
    if (!this.fixCiWithAgent(sessionId)) return 'wait';
    this.autoFixAttempts.set(sessionId, { prNumber, attempts: attempts + 1 });
    return 'sent';
  }

  /** Fetch the review comments and send the automatic turn, collaborators'
   *  comments only. Busy or at a usage limit, it waits for the thread to be
   *  free; so it does while another fetch of them is in flight, as that one's
   *  turn covers them (sending drops the queued one). notSent runs when
   *  nothing went out now: waiting, none from a collaborator, or the fetch
   *  failed. */
  private autoAddressReviews(sessionId: string, prNumber: number, notSent?: () => void): void {
    if (messageStore.isRateLimited(threadOf(sessionId)) || this.reviewFetches.has(sessionId)) {
      this.queueAuto(sessionId, prNumber, { comments: true });
      notSent?.();
      return;
    }
    // Deleted or unlinked while the comments were fetched (the store is
    // cleared then): nothing to queue or alert for.
    const gone = () => !sessionStore.sessions.some((s) => s.id === threadOf(sessionId)) || !this.checkouts(threadOf(sessionId)).includes(sessionId);
    this.addressReviewsWithAgent(sessionId, { auto: true }).then((result) => {
      if (gone()) return;
      if (result === 'busy') this.queueAuto(sessionId, prNumber, { comments: true });
      else if (result === 'empty') this.dropPending(sessionId, 'comments');
      if (result === 'busy' || result === 'empty') notSent?.();
    }).catch(() => {
      if (gone()) return;
      // Left to the alert: retrying each poll would call gh for nothing
      // while it keeps failing (auth, network).
      this.dropPending(sessionId, 'comments');
      notSent?.();
    });
  }

  // ── Auto turns waiting for the thread to be free ──

  private queueAuto(sessionId: string, prNumber: number, part: { fixSha: string } | { comments: true }): void {
    const stops = messageStore.userStopCount(threadOf(sessionId));
    const prev = this.pendingAuto.get(sessionId);
    // Another PR's, or from before a Stop: replaced, not added to.
    const kept = prev?.prNumber === prNumber && prev.stops === stops ? prev : { prNumber, stops };
    // Queued because the thread can't take a turn now: its free time starts over.
    this.pendingAuto.set(sessionId, { ...kept, ...part, free: undefined });
    this.clearSettleTimer(sessionId);
  }

  /** Drop one queued turn, or all of them. */
  private dropPending(sessionId: string, part?: 'fix' | 'comments'): void {
    const pending = this.pendingAuto.get(sessionId);
    if (!pending) return;
    if (part === 'fix') pending.fixSha = undefined;
    if (part === 'comments') pending.comments = undefined;
    if (part && (pending.fixSha || pending.comments)) return;
    this.pendingAuto.delete(sessionId);
    this.clearSettleTimer(sessionId);
  }

  /** Send a queued auto turn once the thread has been free for
   *  AUTO_SETTLE_MS with no turn in between, on fresh PR data, one turn per
   *  free spell (the CI fix first). Called after each detection. Unticking a
   *  box drops its part (setAuto). */
  private runPendingAuto(sessionId: string, pr: PrInfo): void {
    const pending = this.pendingAuto.get(sessionId);
    if (!pending) return;
    // The user pressed Stop since: they took over, and ask again if they want it.
    const stopped = pending.stops !== messageStore.userStopCount(threadOf(sessionId));
    if (stopped || pr.number !== pending.prNumber || pr.state !== 'OPEN') {
      // Nor does a restart bring back the comments it was for.
      if (stopped && pending.comments) this.commentsFromNow(sessionId);
      this.dropPending(sessionId);
      return;
    }
    // A new commit, or checks no longer failing (green, or running again):
    // the failure it was for is gone. A later one is a new event.
    if (pending.fixSha && (pr.headSha !== pending.fixSha || (pr.checks?.failed ?? 0) === 0)) {
      this.dropPending(sessionId, 'fix');
    }

    const left = this.pendingAuto.get(sessionId);
    if (!left || this.reviewFetches.has(sessionId)) return;
    if (!this.sessionIdle(sessionId) || messageStore.isRateLimited(threadOf(sessionId))) {
      left.free = undefined;
      this.clearSettleTimer(sessionId);
      return;
    }
    const turn = messageStore.turnCount(threadOf(sessionId));
    if (left.free?.turn !== turn) {
      // Seen free for the first time, or again after a turn no fetch saw.
      left.free = { turn, settled: false };
      this.clearSettleTimer(sessionId);
    }
    if (!left.free.settled) {
      this.settleThenRefresh(sessionId);
      return;
    }
    left.free = undefined;
    if (left.fixSha) this.autoFixCi(sessionId, pr.number);
    else this.autoAddressReviews(sessionId, pr.number);
  }

  /** AUTO_SETTLE_MS from now, mark the queued turn settled if no turn
   *  started meanwhile, then fetch: that fetch's detection sends it, with the
   *  window hidden too. */
  private settleThenRefresh(sessionId: string): void {
    if (this.settleTimers.has(sessionId)) return;
    this.settleTimers.set(sessionId, setTimeout(() => {
      this.settleTimers.delete(sessionId);
      const free = this.pendingAuto.get(sessionId)?.free;
      if (!free) return;
      if (free.turn === messageStore.turnCount(threadOf(sessionId))) free.settled = true;
      void this.refresh(sessionId, true);
    }, AUTO_SETTLE_MS));
  }

  private clearSettleTimer(sessionId: string): void {
    clearTimeout(this.settleTimers.get(sessionId));
    this.settleTimers.delete(sessionId);
  }

  private addAlert(sessionId: string, prNumber: number, alert: PrAlertInput): void {
    // Replace any existing alert of the same kind on this PR rather than stacking duplicates
    const rest = (this.alertsBySession[sessionId] ?? []).filter((a) => a.kind !== alert.kind || a.prNumber !== prNumber);
    this.alertsBySession = {
      ...this.alertsBySession,
      [sessionId]: [...rest, { ...alert, id: this.nextAlertId++, prNumber }],
    };
    // Surface beyond the status-bar chip: flash the sidebar row of a
    // thread you can't see, and raise a desktop notification while the window is unfocused.
    const { threadId, linkedRepo } = parseCheckoutId(sessionId);
    markNews(threadId);
    notifyOs('pr_alert', threadId, `${linkedRepo === null ? '' : `${sessionStore.nameInThread(threadId, linkedRepo)}: `}${prAlertBody(alert)}`);
  }

  /** Drop alerts of one kind on the primary PR (the one just acted on). */
  private clearAlerts(sessionId: string, kind: PrAlert['kind']): void {
    const prNumber = this.getPr(sessionId)?.number;
    this.alertsBySession = {
      ...this.alertsBySession,
      [sessionId]: (this.alertsBySession[sessionId] ?? []).filter((a) => a.kind !== kind || a.prNumber !== prNumber),
    };
  }

  /** Running, or asleep (a message wakes it): its PR is watched, and it can
   *  take a turn once idle. */
  private isLive(sessionId: string): boolean {
    const status = sessionStore.sessions.find((s) => s.id === threadOf(sessionId))?.status;
    return status === 'running' || status === 'sleeping';
  }

  /** Idle and able to take a turn. A sleeping session qualifies: the auto
   *  turn's message wakes it. */
  private sessionIdle(sessionId: string): boolean {
    return !messageStore.getIsRunning(threadOf(sessionId)) && this.isLive(sessionId);
  }

  /** The PR's own head branch — it may not be the session's recorded branch
   *  when the agent opened the PR from another branch — falling back to the
   *  session branch for PR data that predates headRefName. */
  private branchOfPr(sessionId: string, pr: PrInfo): string {
    return pr.headRefName || this.branchOf(sessionId);
  }

  /** Drop what is kept for a deleted thread, its linked projects included. */
  clear(threadId: string): void {
    const known = [...this.lastFetch.keys(), ...this.loadedAuto.keys(), ...this.loadedMarks.keys(), ...Object.keys(this.marksBySession), ...savedCheckouts()];
    for (const id of new Set([threadId, ...known.filter((k) => threadOf(k) === threadId)])) this.clearCheckout(id);
  }

  /** Drop what is kept for one checkout: a project no longer linked. */
  clearCheckout(sessionId: string): void {
    if (this.creatingPrFor === sessionId) this.creatingPrFor = null;
    if (this.publishingFor === sessionId) this.publishingFor = null;
    this.lastFetch.delete(sessionId);
    this.taken.set(sessionId, { prs: this.syncFetches, sync: this.syncFetches, outcome: this.syncFetches });
    this.lastViewed.delete(sessionId);
    this.watchStates.delete(sessionId);
    this.autoFixAttempts.delete(sessionId);
    // A review fetch in flight takes its own count back (reviewFetches),
    // and finds its thread gone (autoAddressReviews).
    this.dropPending(sessionId);
    const { [sessionId]: _cm, ...restComments } = this.commentsBySession;
    this.commentsBySession = restComments;
    const { [sessionId]: _tw, ...restWork } = this.threadWorkBySession;
    this.threadWorkBySession = restWork;
    const { [sessionId]: _m, ...restMarks } = this.marksBySession;
    this.marksBySession = restMarks;
    this.loadedMarks.delete(sessionId);
    persistMarks(sessionId, NO_MARKS);
    const { [sessionId]: _p, ...restPrs } = this.prsBySession;
    this.prsBySession = restPrs;
    const { [sessionId]: _pri, ...restPrimary } = this.primaryBySession;
    this.primaryBySession = restPrimary;
    const { [sessionId]: _s, ...restSync } = this.syncBySession;
    this.syncBySession = restSync;
    const { [sessionId]: _a, ...restAlerts } = this.alertsBySession;
    this.alertsBySession = restAlerts;
    const { [sessionId]: _c, ...restAuto } = this.autoBySession;
    this.autoBySession = restAuto;
    this.loadedAuto.delete(sessionId);
    persistAuto(sessionId, { auto: AUTO_OFF }); // drops what is saved
    const { [sessionId]: _f, ...restFailed } = this.fetchFailedBySession;
    this.fetchFailedBySession = restFailed;
    const { [sessionId]: _og, ...restOffGithub } = this.offGithubBySession;
    this.offGithubBySession = restOffGithub;
    const { [sessionId]: _o, ...restOptions } = this.actionOptionsBySession;
    this.actionOptionsBySession = restOptions;
    const { [sessionId]: _ac, ...restActions } = this.prActionBySession;
    this.prActionBySession = restActions;
    const { [sessionId]: _d, ...restDeleted } = this.branchDeletedBySession;
    this.branchDeletedBySession = restDeleted;
    for (const runId of Object.keys(this.rerunsBySession[sessionId] ?? {})) this.setRerunMark(sessionId, runId, undefined);
    const { [sessionId]: _r, ...restReruns } = this.rerunsBySession;
    this.rerunsBySession = restReruns;
    this.dismissPushError(sessionId);
  }
}

/** The checkouts something is saved for in localStorage, seen this run or
 *  not. */
function savedCheckouts(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').flatMap((key) =>
      [AUTO_STORAGE_PREFIX, MARKS_STORAGE_PREFIX].filter((prefix) => key.startsWith(prefix)).map((prefix) => key.slice(prefix.length)));
  } catch {
    return [];
  }
}

/** Resolve when `p` settles or after `ms`, whichever comes first. The
 *  promise is not cancelled — a late result still applies. */
function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    p.then(() => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); resolve(); });
  });
}

function commentsAlertBody(count: number, edited: number): string {
  const fresh = count - edited;
  if (fresh === 0) return edited === 1 ? '1 review comment on the PR was edited' : `${edited} review comments on the PR were edited`;
  return `${fresh} new review comment${fresh === 1 ? '' : 's'} on the PR${edited > 0 ? `, and ${edited} edited` : ''}`;
}

function prAlertBody(alert: PrAlertInput): string {
  switch (alert.kind) {
    case 'ci_failed':
      return alert.checks.length > 0 ? `CI failing: ${alert.checks.join(', ')}` : 'CI checks are failing';
    case 'new_comments':
      return commentsAlertBody(alert.count, alert.edited ?? 0);
    case 'needs_human':
      return alert.reason;
  }
}

export const prStore = new PrStore();

// The Changes tab's default Branch view compares against the open PR's base.
gitStatusStore.setPrBaseSource((sessionId) => prStore.reviewablePr(sessionId)?.baseRefName);
