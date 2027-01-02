import { createHash } from 'node:crypto';
import { isReadOnly } from './process-host.js';
import { runInAgentHost } from './process-host-run.js';
import type { FailingRun, OpenPrSummary, PrChecksSummary, PrCreateOpts, PrDetails, PrInfo, PrMergeState, PrPassedCheck, PrReviewComment, PrReviewComments, PrReviewer, PrReviewEvent } from '../shared/types.js';
import { PR_MADE_UNREAD } from '../shared/types.js';
import { isRecord } from './persisted-state.js';
import { ghRepoArg, parseActionsLink, parsePrUrl, parseRepoArg, sameRepo } from '../shared/github-links.js';
import { ownPrs, remoteHost, withoutEarlierPrs } from './pr-heads.js';
import { HIDDEN_MARK } from '../shared/comment-signature.js';
import { isTrustedAssociation } from '../shared/author-association.js';
import { CI_RERUN_UNANSWERED, tailCiLog, type CiLogTail } from '../shared/ci-log.js';

/** obj.a.b... in JSON of unknown shape: undefined where a step isn't an
 *  object, as `?.` would give. */
function at(obj: unknown, ...path: string[]): unknown {
  let value = obj;
  for (const key of path) value = isRecord(value) ? value[key] : undefined;
  return value;
}

/** gh can sit forever on a stalled connection or an interactive prompt. The
 *  renderer polls PR status for every session in sequence, so one hung call
 *  would freeze the sweep for all of them; a bounded call fails instead and
 *  the next sweep retries. */
export const GH_TIMEOUT_MS = 30_000;

/**
 * Run gh. `input` goes to its stdin (for `gh api --input -`).
 *
 * In the agent host (runInAgentHost), not the git host with git: gh waits
 * on the network, and on Windows a timeout that kills gh alone can leave a
 * process it started holding the pipes, so the answer never comes. In the
 * git host that got the host restarted for not answering, which stopped
 * other threads' git work with it (23 Oct: a hung `gh pr` failed two
 * checkpoints). There, the timeout kills gh's whole tree and fails the call
 * as timed out, and nothing is restarted. gh is found on PATH as execa found
 * it (findCommand). Calls that only read (isReadOnly) run once more if the
 * agent host dies under them, as they did in the git host.
 */
export async function gh(args: string[], cwd?: string, input?: string, opts?: { timeout?: number; keepLastChars?: number }): Promise<string> {
  const result = await runInAgentHost('gh', args, {
    ...(cwd ? { cwd } : {}),
    timeout: opts?.timeout ?? GH_TIMEOUT_MS,
    findCommand: true,
    ...(input !== undefined ? { input } : {}),
    ...(isReadOnly('gh', args) ? { idempotent: true } : {}),
    ...(opts?.keepLastChars ? { keepLastChars: opts.keepLastChars } : {}),
  });
  return result.stdout;
}

/** How long GitHub is treated as unreachable after a call fails for network
 *  reasons. Without it, an offline machine pays GH_TIMEOUT_MS per branch per
 *  session on every sweep: a handful of sessions is minutes of hung gh
 *  processes for a connection already known to be down. */
export const GH_OFFLINE_COOLDOWN_MS = 60_000;

/** Thrown while the cooldown holds. Deliberately short: Electron logs the
 *  text of every rejected IPC handler, so a full gh command echo per session
 *  per sweep is what fills the log when the network drops. */
export const GH_OFFLINE_MESSAGE = 'GitHub is unreachable, retrying shortly';

/** The host gh asks when nothing says which. */
const GITHUB = 'github.com';

/** What holds calls to one host back. Apart, as an Enterprise host behind a
 *  VPN that is off says nothing about github.com. */
interface Resting { offlineUntil: number; rateLimitedUntil: number; /** Rate-limit hits in a row, for the doubling. */ strikes: number }
/** By host. A success takes a host out. */
const resting = new Map<string, Resting>();

/** The host each project's PRs are on, as their own addresses say. */
const prHosts = new Map<string, string>();

function notePrHost(repoPath: string, prUrl: unknown): string | undefined {
  const host = typeof prUrl === 'string' ? parsePrUrl(prUrl)?.host.toLowerCase() : undefined;
  if (host) prHosts.set(repoPath, host);
  return host;
}

/** For `gh api`, which fills in {owner}/{repo} from the folder but asks
 *  github.com whatever host they are on, once gh is signed in to several. */
function hostArgs(repoPath: string): string[] {
  const host = prHosts.get(repoPath);
  return host ? ['--hostname', host] : [];
}

/** The host a gh call goes to. */
async function hostOfCall(args: string[], cwd?: string): Promise<string> {
  const named = args.indexOf('--hostname');
  if (named >= 0) return args[named + 1].toLowerCase();
  return (cwd && (prHosts.get(cwd) ?? await remoteHost(cwd))) || GITHUB;
}

/** First back-off after GitHub rate-limits us. gh does not say when the limit
 *  resets, so each further hit doubles the wait, up to the max. Without it,
 *  the sweep keeps spending the same quota the agents' own gh calls need. */
export const GH_RATE_LIMIT_COOLDOWN_MS = 2 * 60_000;
export const GH_RATE_LIMIT_MAX_COOLDOWN_MS = 30 * 60_000;

/** Thrown while the rate-limit back-off holds. Short for the same reason as
 *  GH_OFFLINE_MESSAGE. */
export const GH_RATE_LIMITED_MESSAGE = 'GitHub rate limit reached, retrying later';

/** gh failing because it could not reach GitHub (DNS, connection, TLS, or our
 *  own timeout), as opposed to an auth, no-PR, or bad-argument failure. Only
 *  the former is worth backing off from; the rest stay broken until something
 *  changes, so they must not trip the cooldown. */
export function isNetworkError(e: unknown): boolean {
  const err = e as { stderr?: unknown; message?: unknown; code?: unknown; timedOut?: unknown } | null;
  if (err?.timedOut === true) return true;
  // The message also holds the command line, and so what the user wrote: a
  // repository's description may well mention a connection that timed out.
  const said = typeof err?.stderr === 'string' && err.stderr.trim() ? err.stderr : err?.message;
  const parts = [said, err?.code].filter((v) => typeof v === 'string');
  // GH_OFFLINE_MESSAGE is in the list so a short-circuited call still reads as
  // a network failure once a caller has wrapped it in its own message.
  return /error connecting to|timed out|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|dial tcp|connection refused|TLS handshake|network is unreachable|GitHub is unreachable/i.test(parts.join('\n'));
}

/** gh failing because GitHub rate-limited the account (primary or secondary
 *  limit). Only stderr is read when there is one: execa's message also holds
 *  the command line, and a PR title passed to `gh pr create` may well
 *  mention rate limits. */
export function isRateLimitError(e: unknown): boolean {
  const err = e as { stderr?: unknown; message?: unknown } | null;
  const text = typeof err?.stderr === 'string' ? err.stderr : typeof err?.message === 'string' ? err.message : '';
  // GH_RATE_LIMITED_MESSAGE matches too, so a short-circuited call still
  // reads as rate-limited once a caller has wrapped it in its own message.
  return /rate limit|HTTP 429/i.test(text);
}

/** True while a recent network failure's cooldown still holds. */
export function ghOffline(host = GITHUB): boolean {
  return Date.now() < (resting.get(host)?.offlineUntil ?? 0);
}

/** True while the back-off after a rate-limit hit still holds. */
export function ghRateLimited(host = GITHUB): boolean {
  return Date.now() < (resting.get(host)?.rateLimitedUntil ?? 0);
}

export function resetGhOfflineCooldownForTests(): void {
  resting.clear();
  prHosts.clear();
}

/** gh for calls that need GitHub itself. Fails in microseconds while the
 *  cooldown holds instead of waiting out another timeout, and the first
 *  success reopens it, so recovery costs one call rather than a restart.
 *  bypassCooldown is for user-initiated calls: someone clicking a button has
 *  usually just noticed (and maybe fixed) the connection, so they always get
 *  a real attempt. */
async function ghOnline(args: string[], cwd?: string, opts?: { bypassCooldown?: boolean; input?: string }): Promise<string> {
  // Which host it is only matters, and is only looked up, while one rests.
  if (!opts?.bypassCooldown && resting.size > 0) {
    const host = await hostOfCall(args, cwd);
    if (ghOffline(host)) throw new Error(GH_OFFLINE_MESSAGE);
    if (ghRateLimited(host)) throw new Error(GH_RATE_LIMITED_MESSAGE);
  }
  try {
    const out = await gh(args, cwd, opts?.input);
    if (resting.size > 0) resting.delete(await hostOfCall(args, cwd));
    return out;
  } catch (e) {
    const rateLimited = isRateLimitError(e);
    if (rateLimited || isNetworkError(e)) {
      const host = await hostOfCall(args, cwd);
      const rest = resting.get(host) ?? { offlineUntil: 0, rateLimitedUntil: 0, strikes: 0 };
      if (rateLimited) {
        rest.strikes++;
        rest.rateLimitedUntil = Date.now() + Math.min(GH_RATE_LIMIT_COOLDOWN_MS * 2 ** (rest.strikes - 1), GH_RATE_LIMIT_MAX_COOLDOWN_MS);
      } else {
        rest.offlineUntil = Date.now() + GH_OFFLINE_COOLDOWN_MS;
      }
      resting.set(host, rest);
    }
    throw e;
  }
}

/** gh's "there is no PR for this branch" failure, as opposed to a network,
 *  auth, or timeout failure. */
export function isNoPrError(e: unknown): boolean {
  const err = e as { stderr?: unknown; message?: unknown } | null;
  const text = `${typeof err?.stderr === 'string' ? err.stderr : ''}\n${typeof err?.message === 'string' ? err.message : ''}`;
  return /no pull requests found|could not resolve to a PullRequest/i.test(text);
}

export async function ghVersion(): Promise<string | null> {
  try {
    const out = await gh(['--version']);
    const match = out.match(/gh version (\S+)/);
    return match ? match[1] : out.split('\n')[0].trim() || null;
  } catch {
    return null;
  }
}

export async function ghAuthenticated(): Promise<boolean> {
  try {
    await gh(['auth', 'status']);
    return true;
  } catch {
    return false;
  }
}

/** How long an account is taken as the one gh uses: `gh auth switch` in a
 *  terminal changes it. */
export const GH_LOGIN_FRESH_MS = 5 * 60_000;

/** The account gh uses on each host ('' for the one it picks itself). */
const logins = new Map<string, { login: string; readAt: number }>();
/** Every account gh was seen to use on each host. What the agent wrote as the
 *  one before a switch is still no news. The same name on another host can be
 *  somebody else. */
const ownLogins = new Map<string, Set<string>>();

/** The gh-authenticated user's login on a host, kept for GH_LOGIN_FRESH_MS.
 *  When it can't be read, the last one known, or null, and the next call
 *  asks again. */
export async function ghLogin(host?: string): Promise<string | null> {
  const key = host?.toLowerCase() ?? '';
  const known = logins.get(key);
  if (known && Date.now() - known.readAt < GH_LOGIN_FRESH_MS) return known.login;
  try {
    const login = at(JSON.parse(await ghOnline(['api', ...(host ? ['--hostname', host] : []), 'user'])), 'login');
    if (typeof login !== 'string' || !login) return known?.login ?? null;
    logins.set(key, { login, readAt: Date.now() });
    const own = key || GITHUB;
    ownLogins.set(own, (ownLogins.get(own) ?? new Set()).add(login));
    return login;
  } catch {
    return known?.login ?? null;
  }
}

/** Ask for the account again when it is next needed: the user is back in the
 *  window, perhaps from switching it in a terminal. */
export function recheckGhLogin(): void {
  for (const known of logins.values()) known.readAt = 0;
}

export function resetGhLoginCacheForTests(): void {
  logins.clear();
  ownLogins.clear();
}

/** The gh account: its login, or how to ask for it once the PRs say which
 *  host they are on (ghLogin). */
export type SelfLogin = string | null | undefined | ((host?: string) => Promise<string | null>);

const loginOn = async (self: SelfLogin, host: string | undefined): Promise<string | null | undefined> =>
  typeof self === 'function' ? self(host) : self;

const PR_BASE_FIELDS = 'number,url,state,isDraft,title,reviewDecision,statusCheckRollup,headRefOid,comments,reviews,headRefName,baseRefName,author,closedAt';
/** What the PR tab shows of merging and reviewing, and which repository the
 *  PR's branch is in. Fields a gh too old to know them would refuse the
 *  whole call over ("Unknown JSON field"), so prFields drops them once one
 *  has. */
const PR_MERGE_FIELDS = 'mergeStateStatus,autoMergeRequest,reviewRequests,isCrossRepository,headRepository,headRepositoryOwner';
let mergeFieldsUnknown = false;

function prFields(): string {
  return mergeFieldsUnknown ? PR_BASE_FIELDS : `${PR_BASE_FIELDS},${PR_MERGE_FIELDS}`;
}

/** Run a `gh pr view/list --json` call, once more without the merge fields
 *  if this gh doesn't know them. */
async function ghPrJson(args: string[], repoPath: string): Promise<string> {
  try {
    return await ghOnline([...args, '--json', prFields()], repoPath);
  } catch (e) {
    const stderr = (e as { stderr?: unknown } | null)?.stderr;
    if (mergeFieldsUnknown || typeof stderr !== 'string' || !/Unknown JSON field/i.test(stderr)) throw e;
    mergeFieldsUnknown = true;
    return ghOnline([...args, '--json', prFields()], repoPath);
  }
}

export function resetPrFieldsForTests(): void {
  mergeFieldsUnknown = false;
}
/** Upper bound on PRs read per head branch. A branch rarely has more than a
 *  handful (GitHub allows one open PR per head+base pair); the rest are history. */
const PR_LIST_LIMIT = 20;

const PASSED_VERDICTS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const FAILED_VERDICTS = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

function checkVerdict(item: Record<string, unknown>): string {
  return String(item.conclusion || item.state || '').toUpperCase();
}

type CheckRow = Record<string, unknown>;

/** Still queued or running: a check run whose status isn't COMPLETED, or a
 *  pending status. A completed run whose conclusion is neither a pass nor a
 *  failure (STALE, after 14 days unfinished) isn't. */
function inProgress(item: CheckRow): boolean {
  if (typeof item.status === 'string') return item.status.toUpperCase() !== 'COMPLETED';
  return checkVerdict(item) === 'PENDING';
}

/** The Actions run a check belongs to. */
function runIdOf(item: CheckRow): string | undefined {
  return parseActionsLink(typeof item.detailsUrl === 'string' ? item.detailsUrl : '')?.runId;
}

/** One of gh's times in ms, NaN when GitHub gave none (0001-01-01). */
function timeOf(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return ms > 0 ? ms : NaN;
}

const isFailed = (item: CheckRow) => FAILED_VERDICTS.has(checkVerdict(item));
const isCancelled = (item: CheckRow) => checkVerdict(item) === 'CANCELLED';
const isSkippedCheck = (item: CheckRow) => checkVerdict(item) === 'SKIPPED';

/** `a` is a later attempt than `b`. One still in progress is the latest:
 *  GitHub reruns only finished jobs, and gh gives a queued one no start time. */
function isNewer(a: CheckRow, b: CheckRow): boolean {
  return inProgress(a) !== inProgress(b) ? inProgress(a) : String(a.startedAt ?? '') > String(b.startedAt ?? '');
}

/** `other` makes up for a check that failed: a rerun of it, or another run
 *  that started once it was over. One that ran beside it (on push and on
 *  pull_request) or was skipped says nothing of the failure. */
function replacesFailed(other: CheckRow, failed: CheckRow): boolean {
  const run = runIdOf(failed);
  const otherRun = runIdOf(other);
  if (run && otherRun === run) return isNewer(other, failed);
  // A cancelled run failed nothing: any later one makes up for it, even one
  // that skipped the check. By their ids, as both can start in one second.
  if (isCancelled(failed)) return run && otherRun ? Number(otherRun) > Number(run) : isNewer(other, failed);
  if (isSkippedCheck(other)) return false;
  // Without a run there is only its time.
  if (inProgress(other) && !otherRun) return isNewer(other, failed);
  const over = timeOf(failed.completedAt);
  return timeOf(other.startedAt) > timeOf(failed.startedAt) && !(timeOf(other.startedAt) < over);
}

/**
 * Each check in a statusCheckRollup array once: its newest attempt, and any
 * failed one that isn't made up for (replacesFailed). A cancelled one that is
 * made up for never counts. gh passes on every
 * attempt of a job that was rerun, and every run of a workflow started again
 * on the same commit (marked ready for review, reopened). Counting them all
 * would keep a PR red after a rerun passed, or after a cancelled run was
 * followed by a passing one. gh's own `pr checks` keeps the newest by start
 * time per name, workflow and event; the JSON has no event, so here a check
 * is one name in one workflow (or one name, for other apps' checks), and a
 * status is one context. Rows with nothing to match them by are kept.
 *
 * `unstable`: GitHub says a check hasn't passed. When none of those kept is
 * the reason, a failed one of an earlier run is, so those are kept as well.
 */
export function latestChecks(rollup: unknown, unstable = false): CheckRow[] {
  if (!Array.isArray(rollup)) return [];
  const keyOf = (item: CheckRow): string | null => {
    if (typeof item.context === 'string' && item.context) return `status\0${item.context}`;
    if (typeof item.name !== 'string' || !item.name) return null;
    return `check\0${item.name}\0${typeof item.workflowName === 'string' ? item.workflowName : ''}`;
  };
  const attempts: CheckRow[][] = [];
  const byKey = new Map<string, CheckRow[]>();
  for (const item of rollup.filter(isRecord)) {
    const key = keyOf(item);
    const same = key === null ? undefined : byKey.get(key);
    if (same) { same.push(item); continue; }
    const first = [item];
    if (key !== null) byKey.set(key, first);
    attempts.push(first);
  }
  const keep = (all: CheckRow[], replaced: (failed: CheckRow, other: CheckRow) => boolean): CheckRow[] => {
    const stand = all.filter((row) => !isCancelled(row) || !all.some((other) => replacesFailed(other, row)));
    const rows = stand.length > 0 ? stand : all;
    // One that ran says more than one that was skipped.
    const newest = rows.reduce((best, row) => (isSkippedCheck(row) !== isSkippedCheck(best) ? isSkippedCheck(best) : isNewer(row, best)) ? row : best);
    return rows.filter((row) => row === newest || (isFailed(row) && !rows.some((other) => replaced(row, other))));
  };
  const kept = attempts.flatMap((rows) => keep(rows, (failed, other) => replacesFailed(other, failed)));
  if (!unstable || kept.some((item) => isFailed(item) || inProgress(item))) return kept;
  return attempts.flatMap((rows) => keep(rows, (failed, other) => runIdOf(failed) === runIdOf(other) && replacesFailed(other, failed)));
}

/** Whole seconds from one of gh's times to another, if both are real:
 *  gh writes a time GitHub didn't give as 0001-01-01. */
function secondsBetween(from: unknown, to: unknown): number | undefined {
  const start = timeOf(from);
  const end = timeOf(to);
  if (!(end >= start)) return undefined;
  return Math.round((end - start) / 1000);
}

function checkName(item: CheckRow): string {
  return String(item.name || item.context || 'check');
}

/** Names of the failing checks in a statusCheckRollup array. */
export function failingCheckNames(rollup: unknown): string[] {
  return latestChecks(rollup).filter((item) => FAILED_VERDICTS.has(checkVerdict(item))).map(checkName);
}

/**
 * The failing checks (latestChecks'), split into the GitHub Actions runs
 * behind them, once each with their failed jobs, and the names of the rest.
 * Only check runs linking to an Actions run in the PR's own repository go
 * in runs: status contexts and other CI services' checks keep their logs
 * elsewhere, and a check from any app may link anywhere.
 */
function splitFailing(checks: CheckRow[], prUrl: string): { runs: FailingRun[]; others: string[] } {
  const pr = parsePrUrl(prUrl);
  const rows = checks.map((item) => {
    const link = pr ? parseActionsLink(typeof item.detailsUrl === 'string' ? item.detailsUrl : '') : null;
    return { item, link: link && pr && sameRepo(link, pr) ? link : null };
  });
  const runs: FailingRun[] = [];
  const others: string[] = [];
  for (const { item, link } of rows) {
    if (!FAILED_VERDICTS.has(checkVerdict(item))) continue;
    if (!link) {
      others.push(checkName(item));
      continue;
    }
    let run = runs.find((r) => r.runId === link.runId);
    if (!run) {
      const workflow = typeof item.workflowName === 'string' && item.workflowName ? item.workflowName : undefined;
      run = { repo: ghRepoArg(link), runId: link.runId, ...(workflow ? { workflow } : {}), jobs: [] };
      runs.push(run);
    }
    const { jobId } = link;
    const name = typeof item.name === 'string' && item.name ? item.name : jobId ? `job ${jobId}` : 'job';
    if (jobId ? !run.jobs.some((j) => j.id === jobId) : !run.jobs.some((j) => !j.id && j.name === name)) {
      const seconds = secondsBetween(item.startedAt, item.completedAt);
      run.jobs.push({ ...(jobId ? { id: jobId } : {}), name, ...(seconds !== undefined ? { seconds } : {}) });
    }
  }
  // A check of the same run still queued or running.
  for (const { item, link } of rows) {
    if (!link || !inProgress(item)) continue;
    const run = runs.find((r) => r.runId === link.runId);
    if (run) run.pending = true;
  }
  return { runs, others };
}

/** The GitHub Actions runs behind the failing checks in a statusCheckRollup
 *  array (see splitFailing). */
export function failingActionsRuns(rollup: unknown, prUrl: string): FailingRun[] {
  return splitFailing(latestChecks(rollup), prUrl).runs;
}

/** Changes with the text of a comment by someone in the repository, so an
 *  edit of theirs is news. Not for anyone else's: a bot rewrites its one
 *  comment on every push. */
function editMark(comment: unknown): string {
  const body = at(comment, 'body');
  if (typeof body !== 'string' || !body || !isTrustedAssociation(String(at(comment, 'authorAssociation')))) return '';
  return `#${createHash('sha1').update(body).digest('hex').slice(0, 12)}`;
}

const isOwn = (login: unknown, selfLogin: string | null | undefined, host = GITHUB) =>
  typeof login === 'string' && ((!!selfLogin && login === selfLogin) || !!ownLogins.get(host)?.has(login));

/** Ids for conversation comments + submitted reviews, for new-feedback
 *  detection, each with its editMark after a `#`, or HIDDEN_MARK for a comment
 *  hidden on GitHub, which the PR tab doesn't show. gh doesn't say it of a
 *  review.
 *  ignoreLogin drops entries authored by that user (the gh-authenticated account):
 *  the agent replying on the PR must not read as new feedback, or auto
 *  address-reviews mode would answer its own replies in a loop. */
export function commentSignature(comments: unknown, reviews: unknown, ignoreLogin?: string | null, host?: string): string[] {
  const sig: string[] = [];
  if (Array.isArray(comments)) {
    for (const c of comments as unknown[]) {
      const author = at(c, 'author', 'login');
      if (isOwn(author, ignoreLogin, host)) continue;
      sig.push(`c:${String(at(c, 'id') ?? `${author}@${at(c, 'createdAt')}`)}${at(c, 'isMinimized') === true ? HIDDEN_MARK : editMark(c)}`);
    }
  }
  if (Array.isArray(reviews)) {
    for (const r of reviews as unknown[]) {
      if (String(at(r, 'state')).toUpperCase() === 'PENDING') continue;
      const author = at(r, 'author', 'login');
      if (isOwn(author, ignoreLogin, host)) continue;
      sig.push(`r:${String(at(r, 'id') ?? `${author}@${at(r, 'submittedAt')}`)}${editMark(r)}`);
    }
  }
  return sig;
}

/** Fold gh's statusCheckRollup array into pass/fail/pending/skipped counts. */
export function summarizeChecks(rollup: unknown): PrChecksSummary | null {
  return summarize(latestChecks(rollup));
}

function summarize(checks: CheckRow[]): PrChecksSummary | null {
  if (checks.length === 0) return null;
  const summary: PrChecksSummary = { total: checks.length, passed: 0, failed: 0, pending: 0 };
  for (const item of checks) {
    // CheckRun rows carry status/conclusion; StatusContext rows carry state.
    const verdict = String(item.conclusion || item.state || '').toUpperCase();
    if (verdict === 'SKIPPED') summary.skipped = (summary.skipped ?? 0) + 1;
    else if (PASSED_VERDICTS.has(verdict)) summary.passed++;
    else if (FAILED_VERDICTS.has(verdict)) summary.failed++;
    else summary.pending++;
  }
  return summary;
}

/** The fields of gh's PR JSON (prFields) that parsePr reads. gh's own
 *  output, so trusted to have these types where they are there at all. */
interface GhPrJson {
  number?: number;
  url?: string;
  state?: PrInfo['state'];
  isDraft?: boolean;
  title?: string;
  reviewDecision?: string;
  headRefOid?: string;
  closedAt?: string | null;
  headRefName?: string;
  baseRefName?: string;
  statusCheckRollup?: unknown;
  comments?: unknown;
  reviews?: unknown;
  author?: { login?: string };
  mergeStateStatus?: string;
  autoMergeRequest?: unknown;
  reviewRequests?: unknown;
  isCrossRepository?: boolean;
  headRepository?: { name?: string } | null;
  headRepositoryOwner?: { login?: string } | null;
}

/** The repository the PR's branch is in, OWNER/NAME; '' when that was a fork
 *  deleted since, undefined when gh doesn't say. */
function headRepoOf({ isCrossRepository, headRepository, headRepositoryOwner }: GhPrJson): string | undefined {
  if (headRepository?.name && headRepositoryOwner?.login) return `${headRepositoryOwner.login}/${headRepository.name}`;
  return isCrossRepository === true ? '' : undefined;
}

const MERGE_STATES = new Set<PrMergeState>(['clean', 'behind', 'blocked', 'dirty', 'unstable', 'has_hooks', 'draft', 'unknown']);

function mergeStateOf(status: unknown): PrMergeState | undefined {
  const state = typeof status === 'string' ? status.toLowerCase() : '';
  return MERGE_STATES.has(state as PrMergeState) ? (state as PrMergeState) : undefined;
}

/**
 * Each reviewer's standing review, from all the PR's reviews in order: their
 * last approval or request for changes (a dismissed one no longer counts),
 * else that they commented. A comment after a request for changes doesn't
 * take it back, as GitHub's reviewDecision doesn't. The PR's author and the
 * gh account are left out: the agent answers reviews as the gh account,
 * which reads as a comment review, as commentSignature also allows for.
 */
function reviewersOf(reviews: unknown, leaveOut: (string | null | undefined)[]): PrReviewer[] {
  if (!Array.isArray(reviews)) return [];
  const skip = new Set(leaveOut.filter((login): login is string => !!login));
  const byLogin = new Map<string, { opinion?: 'approved' | 'changes_requested'; commented?: boolean }>();
  for (const review of reviews) {
    const login = at(review, 'author', 'login');
    if (typeof login !== 'string' || !login || skip.has(login)) continue;
    const entry = byLogin.get(login) ?? {};
    const state = String(at(review, 'state') ?? '').toUpperCase();
    if (state === 'APPROVED') entry.opinion = 'approved';
    else if (state === 'CHANGES_REQUESTED') entry.opinion = 'changes_requested';
    else if (state === 'DISMISSED') entry.opinion = undefined;
    else if (state === 'COMMENTED') entry.commented = true;
    else continue;
    byLogin.set(login, entry);
  }
  const reviewers: PrReviewer[] = [];
  for (const [login, entry] of byLogin) {
    const state = entry.opinion ?? (entry.commented ? 'commented' : undefined);
    if (state) reviewers.push({ login, state });
  }
  return reviewers;
}

/** Whom a review is asked of (reviewRequests): a user's login, a team's name. */
function requestedReviewersOf(reviewRequests: unknown): string[] {
  if (!Array.isArray(reviewRequests)) return [];
  return reviewRequests
    .map((request) => at(request, 'login') ?? at(request, 'name') ?? at(request, 'slug'))
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

/** Shape one gh PR JSON object into PrInfo; null when it isn't a PR. */
function parsePr(json: unknown, selfLogin?: string | null): PrInfo | null {
  if (!isRecord(json)) return null;
  const data = json as GhPrJson;
  if (!data.number || !data.url) return null;
  const mergeState = mergeStateOf(data.mergeStateStatus);
  // Each check once, worked out once for all three.
  const checks = latestChecks(data.statusCheckRollup, mergeState === 'unstable');
  const { runs: failingRuns, others: otherFailingChecks } = splitFailing(checks, data.url);
  // The checks summarize counts as pending: neither passed nor failed.
  const runningChecks = checks.filter((item) => { const v = checkVerdict(item); return !PASSED_VERDICTS.has(v) && !FAILED_VERDICTS.has(v); }).map(checkName);
  const passedChecks = passedChecksOf(checks);
  const reviewers = reviewersOf(data.reviews, [data.author?.login, selfLogin]);
  const requestedReviewers = requestedReviewersOf(data.reviewRequests);
  const headRepo = headRepoOf(data);
  return {
    number: data.number,
    url: data.url,
    state: data.state,
    isDraft: data.isDraft === true,
    title: data.title,
    // GitHub's API docs say only that the decision may be null, and it goes by
    // the base branch's rules: a reviewer's own request for changes stands
    // whatever they say. Whether the PR can merge is mergeState's to say.
    reviewDecision: reviewers.some((r) => r.state === 'changes_requested') ? 'CHANGES_REQUESTED' : (data.reviewDecision ?? ''),
    checks: summarize(checks),
    headSha: data.headRefOid,
    ...(typeof data.closedAt === 'string' && data.closedAt ? { closedAt: data.closedAt } : {}),
    failingChecks: checks.filter((item) => FAILED_VERDICTS.has(checkVerdict(item))).map(checkName),
    ...(failingRuns.length > 0 ? { failingRuns } : {}),
    ...(failingRuns.length > 0 && otherFailingChecks.length > 0 ? { otherFailingChecks } : {}),
    commentSignature: commentSignature(data.comments, data.reviews, selfLogin, parsePrUrl(data.url)?.host.toLowerCase()),
    ...(typeof data.headRefName === 'string' && data.headRefName ? { headRefName: data.headRefName } : {}),
    ...(typeof data.baseRefName === 'string' && data.baseRefName ? { baseRefName: data.baseRefName } : {}),
    ...(headRepo !== undefined ? { headRepo } : {}),
    // Only when both logins are known: an unknown answer must not hide the
    // review options for a PR someone else opened.
    ...(selfLogin && typeof data.author?.login === 'string' ? { viewerIsAuthor: data.author.login === selfLogin } : {}),
    ...(mergeState ? { mergeState } : {}),
    ...(isRecord(data.autoMergeRequest) ? { autoMerge: true } : {}),
    ...(reviewers.length > 0 ? { reviewers } : {}),
    ...(requestedReviewers.length > 0 ? { requestedReviewers } : {}),
    ...(runningChecks.length > 0 ? { runningChecks } : {}),
    ...(passedChecks.length > 0 ? { passedChecks } : {}),
  };
}

/** PR state for a branch; null when no PR exists. Any other gh failure
 *  (offline, auth, timeout) throws so the caller can keep its last good
 *  snapshot and flag it stale, rather than showing "no PR" for a branch
 *  that has one.
 *  When the branch has several PRs, gh picks one for us: open ones first,
 *  then newest created. Use prsForBranches to see them all.
 *  selfLogin (when known) excludes that user's own comments/reviews from the
 *  new-feedback signature — see commentSignature. */
export async function prStatus(repoPath: string, branch: string, selfLogin?: string | null): Promise<PrInfo | null> {
  let stdout: string;
  try {
    stdout = await ghPrJson(['pr', 'view', branch], repoPath);
  } catch (e) {
    if (isNoPrError(e)) return null;
    const err = e as { stderr?: string; message?: string };
    throw new Error(`gh pr view failed: ${err.stderr?.trim() || err.message || String(e)}`, { cause: e });
  }
  try {
    return parsePr(JSON.parse(stdout), selfLogin);
  } catch {
    return null;
  }
}

/** Every PR (open, merged, or closed) whose head is `branch`. Empty when
 *  none exist; throws on any gh failure, like prStatus. */
export async function prList(repoPath: string, branch: string, self?: SelfLogin): Promise<PrInfo[]> {
  let stdout: string;
  try {
    stdout = await ghPrJson(['pr', 'list', '--head', branch, '--state', 'all', '--limit', String(PR_LIST_LIMIT)], repoPath);
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    throw new Error(`gh pr list failed: ${err.stderr?.trim() || err.message || String(e)}`, { cause: e });
  }
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(data) || data.length === 0) return [];
  const host = notePrHost(repoPath, at(data[0], 'url'));
  const selfLogin = await loginOn(self, host);
  const prs: (PrInfo | null)[] = [];
  for (const item of data as unknown[]) prs.push(parsePr(await wholePr(repoPath, item), selfLogin));
  return prs.filter((pr): pr is PrInfo => pr !== null);
}

/** The most `gh pr list` gives of a PR's checks, comments and reviews each.
 *  `gh pr view` reads them all. */
const LISTED_OF_EACH = 100;

/** An open PR as listed, read by itself when the list may have cut it short:
 *  a check that failed, a review or the newest comments can be past that. */
async function wholePr(repoPath: string, listed: unknown): Promise<unknown> {
  if (!isRecord(listed) || listed.state !== 'OPEN' || typeof listed.number !== 'number') return listed;
  const full = [listed.statusCheckRollup, listed.comments, listed.reviews].some((list) => Array.isArray(list) && list.length >= LISTED_OF_EACH);
  if (!full) return listed;
  // A failure throws, as the list's own does: comments missing from one
  // answer would be news in the next.
  return JSON.parse(await ghPrJson(['pr', 'view', String(listed.number)], repoPath)) as unknown;
}

/** One PR by its number, or null when the repo has none by it (an issue's
 *  number, say). Asked for by the user, so it skips the offline cooldown. */
export async function prDetails(repoPath: string, prNumber: number): Promise<PrDetails | null> {
  let stdout: string;
  try {
    stdout = await ghOnline(
      ['pr', 'view', String(prNumber), '--json', 'number,title,body,author,state,isDraft,url,baseRefName,headRefName,additions,deletions,changedFiles,files'],
      repoPath,
      { bypassCooldown: true },
    );
  } catch (e) {
    if (isNoPrError(e)) return null;
    throw e;
  }
  const pr = JSON.parse(stdout) as Omit<PrDetails, 'author' | 'files'> & { author?: { login?: string } | null; files?: PrDetails['files'] | null };
  notePrHost(repoPath, pr.url);
  return { ...pr, author: pr.author?.login ?? '', files: pr.files ?? [] };
}

const OPEN_PR_FIELDS = 'number,title,headRefName,author,isDraft,isCrossRepository,url';
const OPEN_PR_LIMIT = 50;

/** Parse `gh pr list --json OPEN_PR_FIELDS` output, skipping malformed entries. */
export function parseOpenPrs(stdout: string): OpenPrSummary[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const result: OpenPrSummary[] = [];
  for (const item of data as unknown[]) {
    if (!isRecord(item) || typeof item.number !== 'number' || typeof item.headRefName !== 'string' || !item.headRefName) continue;
    const author = at(item, 'author', 'login');
    result.push({
      number: item.number,
      title: typeof item.title === 'string' ? item.title : '',
      headRefName: item.headRefName,
      author: typeof author === 'string' ? author : '',
      isDraft: item.isDraft === true,
      isCrossRepository: item.isCrossRepository === true,
      url: typeof item.url === 'string' ? item.url : '',
    });
  }
  return result;
}

/** Open PRs in the repo, newest first (gh's default order). Throws on any gh
 *  failure. Called when someone opens the picker, so it skips the offline
 *  cooldown like other user-initiated calls. */
export async function openPrs(repoPath: string): Promise<OpenPrSummary[]> {
  const stdout = await ghOnline(
    ['pr', 'list', '--state', 'open', '--limit', String(OPEN_PR_LIMIT), '--json', OPEN_PR_FIELDS],
    repoPath,
    { bypassCooldown: true },
  );
  return parseOpenPrs(stdout);
}

/** Open PRs in the repo that ask the gh user for a review, directly or
 *  through a team they're on (GitHub's `review-requested:@me`), newest
 *  first. Polled in the background, so it keeps the offline and rate-limit
 *  cooldowns. */
export async function reviewRequestedPrs(repoPath: string): Promise<OpenPrSummary[]> {
  const stdout = await ghOnline(
    ['pr', 'list', '--state', 'open', '--search', 'review-requested:@me', '--limit', String(OPEN_PR_LIMIT), '--json', OPEN_PR_FIELDS],
    repoPath,
  );
  return parseOpenPrs(stdout);
}

/** Order PRs primary-first: open before merged/closed, newest (highest
 *  number) first within each group. Mirrors how gh itself picks a PR for a
 *  branch, so the first entry is what `gh pr view <branch>` would show. */
export function sortPrs(prs: PrInfo[]): PrInfo[] {
  return [...prs].sort((a, b) => {
    const aOpen = a.state === 'OPEN' ? 0 : 1;
    const bOpen = b.state === 'OPEN' ? 0 : 1;
    return aOpen - bOpen || b.number - a.number;
  });
}

/** A repository's name now, from GitHub, which answers to its old ones too;
 *  null when it has none by this one, or won't say. */
async function repoFullName(repoPath: string, host: string, repo: string): Promise<string | null> {
  try {
    const name = at(JSON.parse(await ghOnline(['api', '--hostname', host, `repos/${repo}`], repoPath)), 'full_name');
    return typeof name === 'string' ? name : null;
  } catch (e) {
    if (isNetworkError(e) || isRateLimitError(e)) throw e;
    return null;
  }
}

/** All PRs for a set of head branches (deduplicated by number), those from
 *  other people's forks left out (ownPrs), and with `since`, when the thread
 *  was made, those from before it (withoutEarlierPrs), sorted with sortPrs. One gh call per branch, in sequence, so a session with a few
 *  branches doesn't fan out into parallel gh processes. */
export async function prsForBranches(repoPath: string, branches: string[], self?: SelfLogin, since?: number): Promise<PrInfo[]> {
  const byNumber = new Map<number, PrInfo>();
  for (const branch of [...new Set(branches.filter(Boolean))]) {
    const listed = await prList(repoPath, branch, self);
    const own = await ownPrs(repoPath, branch, listed, (host, repo) => repoFullName(repoPath, host, repo));
    for (const pr of since === undefined ? own : await withoutEarlierPrs(repoPath, branch, own, since)) {
      if (!byNumber.has(pr.number)) byNumber.set(pr.number, pr);
    }
  }
  return sortPrs([...byNumber.values()]);
}

/** The checks that passed, or were skipped, in latestChecks' order. */
function passedChecksOf(checks: CheckRow[]): PrPassedCheck[] {
  return checks.filter((item) => PASSED_VERDICTS.has(checkVerdict(item))).map((item) => {
    const seconds = secondsBetween(item.startedAt, item.completedAt);
    return {
      name: checkName(item),
      ...(checkVerdict(item) === 'SKIPPED' ? { skipped: true as const } : seconds !== undefined ? { seconds } : {}),
    };
  });
}

/** The fields of a GitHub REST review, review comment or issue comment that
 *  prReviewComments reads. GitHub's own JSON, so trusted to have these types. */
interface GhApiComment {
  id?: number;
  body?: string | null;
  state?: string;
  user?: { login?: string } | null;
  author_association?: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  in_reply_to_id?: number;
  start_line?: number | null;
  original_start_line?: number | null;
  diff_hunk?: string;
  html_url?: string;
  created_at?: string;
  /** A review's, in place of created_at. */
  submitted_at?: string;
  /** The review a comment on a line came with. */
  pull_request_review_id?: number | null;
}

/** The code a comment is on, from the diff GitHub sends with it, which ends
 *  at the comment's line: that line and a few before it. */
const HUNK_LINES = 4;
const MAX_HUNK_LINES = 12;
function hunkOf(c: GhApiComment): string | undefined {
  if (!c.diff_hunk) return undefined;
  const start = c.start_line ?? c.original_start_line;
  const end = c.start_line ? c.line : c.original_line;
  const covers = start && end ? end - start + 1 : 1;
  const lines = c.diff_hunk.split('\n').filter((l) => !l.startsWith('@@'));
  return lines.slice(-Math.min(Math.max(covers, HUNK_LINES), MAX_HUNK_LINES)).join('\n') || undefined;
}

/** 100 of each kind a page, GitHub's most. */
const MAX_STATE_PAGES = 10;
const PAGE_AND_IDS = 'totalCount pageInfo { hasNextPage endCursor } nodes { fullDatabaseId isMinimized }';
const COMMENT_STATES_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $threads: String, $reviews: String, $comments: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $threads) { pageInfo { hasNextPage endCursor } nodes { id isResolved viewerCanReply viewerCanResolve viewerCanUnresolve comments(first: 100) { nodes { fullDatabaseId isMinimized } } } }
      reviews(first: 100, after: $reviews) { ${PAGE_AND_IDS} }
      comments(first: 100, after: $comments) { ${PAGE_AND_IDS} }
    }
  }
}`;

const nodesOf = (list: unknown): unknown[] => {
  const nodes = at(list, 'nodes');
  return Array.isArray(nodes) ? (nodes as unknown[]) : [];
};

interface CommentStates {
  resolved: Set<string>;
  threads: Map<string, NonNullable<PrReviewComment['thread']>>;
  hidden: Set<string>;
  read: boolean;
  /** How many reviews and comments on the PR as a whole there are. */
  totals: { reviews?: number; comments?: number };
}

/** What REST doesn't say of a PR's comments: those of review threads marked
 *  resolved, the thread each is in with what this account may do to it, and
 *  those hidden on GitHub (as spam, off-topic,
 *  outdated, resolved and so on), by the ids PrReviewComment has. `read` is
 *  false when GitHub didn't answer for all of them: what it left out shows as
 *  open, as losing a comment would be worse. */
async function commentStates(repoPath: string, prNumber: number): Promise<CommentStates> {
  const states: CommentStates = { resolved: new Set<string>(), threads: new Map(), hidden: new Set<string>(), read: false, totals: {} };
  const noteHidden = (kind: string, nodes: unknown[]) => {
    for (const n of nodes) if (at(n, 'isMinimized') === true) states.hidden.add(`${kind}-${String(at(n, 'fullDatabaseId'))}`);
  };
  const after: Record<string, string> = {};
  try {
    for (let page = 0; page < MAX_STATE_PAGES; page++) {
      const answer: unknown = JSON.parse(await ghOnline([
        'api', 'graphql', ...hostArgs(repoPath), '-F', 'owner={owner}', '-F', 'repo={repo}', '-F', `number=${prNumber}`,
        ...Object.entries(after).flatMap(([list, cursor]) => ['-f', `${list}=${cursor}`]), '-f', `query=${COMMENT_STATES_QUERY}`,
      ], repoPath));
      const pr = at(answer, 'data', 'repository', 'pullRequest');
      if (!isRecord(pr)) break;
      for (const thread of nodesOf(pr.reviewThreads)) {
        const comments = nodesOf(at(thread, 'comments'));
        const resolved = at(thread, 'isResolved') === true;
        const id = at(thread, 'id');
        for (const c of comments) {
          const comment = `comment-${String(at(c, 'fullDatabaseId'))}`;
          if (resolved) states.resolved.add(comment);
          if (typeof id !== 'string') continue;
          states.threads.set(comment, {
            id,
            ...(at(thread, 'viewerCanReply') === true ? { canReply: true as const } : {}),
            ...(at(thread, resolved ? 'viewerCanUnresolve' : 'viewerCanResolve') === true ? { canResolve: true as const } : {}),
          });
        }
        noteHidden('comment', comments);
      }
      for (const kind of ['reviews', 'comments'] as const) {
        const total = at(pr[kind], 'totalCount');
        if (typeof total === 'number') states.totals[kind] = total;
      }
      noteHidden('review', nodesOf(pr.reviews));
      noteHidden('discussion', nodesOf(pr.comments));
      let next = false;
      for (const [list, value] of [['threads', pr.reviewThreads], ['reviews', pr.reviews], ['comments', pr.comments]] as const) {
        const cursor = at(value, 'pageInfo', 'endCursor');
        // A list that has ended gives an empty page after its own end.
        if (typeof cursor === 'string') after[list] = cursor;
        if (at(value, 'pageInfo', 'hasNextPage') === true) next = true;
      }
      if (!next) {
        states.read = true;
        break;
      }
    }
  } catch { /* what was read so far */ }
  return states;
}

/** The most GitHub gives of each kind of comment at once. */
const COMMENTS_PAGE = 100;

/** Of a kind with more than a page, the pages of the newest read. */
const NEWEST_PAGES = 2;

/** The most pages read of each kind when all of them are asked for. */
const MAX_COMMENT_PAGES = 10;

/** Inline review comments, submitted review bodies, and PR conversation comments,
 *  flattened, for the PR tab and for prompting. Conversation comments must be included: new-feedback
 *  detection (commentSignature) counts them, so an alert can fire for a plain PR
 *  comment with no review activity at all.
 *  GitHub gives the oldest first. Of a kind that fills its first page, the
 *  newest are read as well, as they are what there is to answer; `more` says
 *  some between weren't. `all` reads every page, up to MAX_COMMENT_PAGES.
 *  Throws when a list can't be read, rather than pass off part of the
 *  feedback as all of it. Those hidden on GitHub are left out and counted.
 *  `self` marks the gh account's own (`mine`).
 *  gh substitutes {owner}/{repo} from the repo's origin remote. */
export async function prReviewComments(repoPath: string, prNumber: number, self?: SelfLogin, { all = false } = {}): Promise<PrReviewComments> {
  let more = false;
  const readPage = async (endpoint: string, page: number, order = ''): Promise<unknown[]> => {
    const query = `per_page=${COMMENTS_PAGE}${order}${page > 1 ? `&page=${page}` : ''}`;
    const read: unknown = JSON.parse(await ghOnline(['api', `repos/{owner}/{repo}/${endpoint}?${query}`, ...hostArgs(repoPath)], repoPath));
    return Array.isArray(read) ? (read as unknown[]) : [];
  };
  /** Pages `from` to `to`, or to the last one. */
  const readOn = async (endpoint: string, from: number, to: number, order?: string) => {
    const items: unknown[] = [];
    for (let page = from; page <= to; page++) {
      const read = await readPage(endpoint, page, order);
      items.push(...read);
      if (read.length < COMMENTS_PAGE) return { items, ended: true };
    }
    return { items, ended: false };
  };
  const idOf = (item: unknown) => at(item, 'id');
  /** `total`: how many GitHub has, which says where the last page is. Null
   *  for the one list it gives newest first when asked. */
  const fetchList = async (endpoint: string, total: (() => Promise<number | undefined>) | null): Promise<unknown[]> => {
    const first = await readPage(endpoint, 1);
    if (first.length < COMMENTS_PAGE) return first;
    let rest: unknown[];
    let whole: boolean;
    if (!all && total === null) {
      const newest = (await readOn(endpoint, 1, NEWEST_PAGES, '&sort=created&direction=desc')).items;
      const had = new Set(first.map(idOf));
      whole = newest.length < COMMENTS_PAGE || newest.some((item) => had.has(idOf(item)));
      rest = newest.reverse();
    } else {
      const count = all ? undefined : await total?.();
      // A page past the last by that count, as one may have come since.
      const last = count === undefined ? MAX_COMMENT_PAGES : Math.ceil(count / COMMENTS_PAGE) + 1;
      const from = count === undefined ? 2 : Math.max(2, last - NEWEST_PAGES);
      const read = await readOn(endpoint, from, last);
      whole = from === 2 && read.ended;
      rest = read.items;
    }
    if (!whole) more = true;
    return [...new Map([...first, ...rest].map((item) => [idOf(item), item])).values()];
  };
  // Started after the lists, which wait for it only when one is long.
  let asked: Promise<CommentStates> | undefined;
  const askStates = () => asked ??= commentStates(repoPath, prNumber);
  const [inline, reviews, conversation, states] = await Promise.all([
    fetchList(`pulls/${prNumber}/comments`, null),
    fetchList(`pulls/${prNumber}/reviews`, async () => (await askStates()).totals.reviews),
    fetchList(`issues/${prNumber}/comments`, async () => (await askStates()).totals.comments),
    askStates(),
  ]);
  const host = prHosts.get(repoPath);
  const selfLogin = await loginOn(self, host);
  /** When each review was sent. Its comments on lines were written before
   *  that, maybe hours, and nobody else could see them until then. */
  const sentAt = new Map((reviews as GhApiComment[]).map((r) => [r.id, r.submitted_at]));
  const timeOf = (c: GhApiComment) => {
    const sent = c.pull_request_review_id ? sentAt.get(c.pull_request_review_id) : undefined;
    return sent && c.created_at && sent > c.created_at ? sent : c.created_at ?? c.submitted_at;
  };
  const common = (c: GhApiComment) => ({
    author: c.user?.login ?? 'unknown',
    authorAssociation: c.author_association ?? 'NONE',
    ...(timeOf(c) ? { createdAt: timeOf(c) } : {}),
    ...(c.html_url ? { url: c.html_url } : {}),
    ...(isOwn(c.user?.login, selfLogin, host) ? { mine: true as const } : {}),
  });

  const result: PrReviewComment[] = [];
  if (Array.isArray(reviews)) {
    for (const r of reviews as GhApiComment[]) {
      if (!r.body?.trim() || String(r.state).toUpperCase() === 'PENDING') continue;
      result.push({
        id: `review-${r.id}`,
        ...common(r),
        body: r.body,
      });
    }
  }
  if (Array.isArray(inline)) {
    for (const c of inline as GhApiComment[]) {
      if (!c.body?.trim()) continue;
      const hunk = c.in_reply_to_id ? undefined : hunkOf(c);
      // By its own id first: the comment that started a thread can have been
      // deleted. That one may be all there is of a very long thread.
      const own = `comment-${c.id}`;
      const top = `comment-${c.in_reply_to_id ?? c.id}`;
      const { canReply, ...thread } = states.threads.get(own) ?? states.threads.get(top) ?? {};
      result.push({
        id: `comment-${c.id}`,
        ...common(c),
        path: c.path,
        line: c.line ?? c.original_line ?? undefined,
        ...(hunk ? { hunk } : {}),
        ...(c.in_reply_to_id ? { replyTo: `comment-${c.in_reply_to_id}` } : {}),
        ...(states.resolved.has(own) || states.resolved.has(top) ? { resolved: true as const } : {}),
        // GitHub drops the line once the code under it has changed.
        ...(c.line === null && c.original_line ? { outdated: true as const } : {}),
        // GitHub takes a reply to the comment that started the thread only.
        ...('id' in thread ? { thread: { ...thread, ...(canReply && states.threads.has(top) ? { canReply } : {}) } } : {}),
        body: c.body,
      });
    }
  }
  if (Array.isArray(conversation)) {
    for (const c of conversation as GhApiComment[]) {
      if (!c.body?.trim()) continue;
      result.push({
        id: `discussion-${c.id}`,
        ...common(c),
        body: c.body,
      });
    }
  }
  const list = result.filter((c) => !states.hidden.has(c.id));
  return { list, more, hidden: states.read ? result.length - list.length : null };
}

/** What a failed gh call said, whole: its own words, else the error's. */
const ghSaid = (e: unknown) => {
  const err = e as { stderr?: unknown; message?: unknown } | null;
  return (typeof err?.stderr === 'string' && err.stderr.trim()) || (typeof err?.message === 'string' && err.message) || 'gh failed';
};

const OWNERS_QUERY = 'query { viewer { login organizations(first: 100) { nodes { login viewerCanCreateRepositories } } } }';

/** Who a new repository can belong to: the gh account first, then the
 *  organizations it may make one in. */
export async function ghRepoOwners(): Promise<string[]> {
  let answer: string;
  try {
    answer = await ghOnline(['api', 'graphql', '-f', `query=${OWNERS_QUERY}`], undefined, { bypassCooldown: true });
  } catch (e) {
    // An organization this sign-in may not read (single sign-on) fails the
    // call, though gh prints what it did get.
    const { stdout } = e as { stdout?: unknown };
    if (typeof stdout !== 'string' || !stdout.includes('"viewer"')) throw new Error(ghSaid(e), { cause: e });
    answer = stdout;
  }
  const viewer = at(JSON.parse(answer), 'data', 'viewer');
  const login = at(viewer, 'login');
  if (typeof login !== 'string' || !login) throw new Error("GitHub didn't say which account this is.");
  const orgs = nodesOf(at(viewer, 'organizations'))
    .filter((org) => at(org, 'viewerCanCreateRepositories') === true)
    .map((org) => at(org, 'login'))
    .filter((name): name is string => typeof name === 'string');
  return [login, ...orgs.sort((a, b) => a.localeCompare(b))];
}

/** The name is taken, maybe by a repository made here before. */
export class RepoNameTaken extends Error {}
/** GitHub couldn't be heard, so the repository may have been made. */
export class RepoMaybeMade extends Error {}

/** The address of a repository with nothing in it that is as private as
 *  asked, or null when it has commits or isn't. */
export async function ghEmptyRepo(full: string, hidden: boolean): Promise<string | null> {
  const repo: unknown = JSON.parse(await ghOnline(['repo', 'view', full, '--json', 'url,isEmpty,visibility'], undefined, { bypassCooldown: true }));
  const url = at(repo, 'url');
  const same = at(repo, 'visibility') === (hidden ? 'PRIVATE' : 'PUBLIC');
  return same && at(repo, 'isEmpty') === true && typeof url === 'string' ? url : null;
}

/** Make an empty repository, and return its page's address. */
export async function ghCreateRepo({ owner, name, private: hidden, description }: { owner: string; name: string; private: boolean; description?: string }): Promise<string> {
  const full = `${owner}/${name}`;
  let out: string;
  try {
    out = await ghOnline(['repo', 'create', full, hidden ? '--private' : '--public', ...(description ? [`--description=${description}`] : [])], undefined, { bypassCooldown: true });
  } catch (e) {
    const said = ghSaid(e);
    if (/name already exists/i.test(said)) throw new RepoNameTaken(`There is already a repository called ${full}. Pick another name.`, { cause: e });
    if (isNetworkError(e)) throw new RepoMaybeMade(`GitHub couldn't be reached, so ${full} may have been made or not. Try again with the same name: if it was, it's used.`, { cause: e });
    throw new Error(said, { cause: e });
  }
  // gh prints the address alone when nobody is at a terminal.
  const url = /https?:\/\/\S+/.exec(out)?.[0];
  if (!url) throw new Error(`${full} was made, but gh didn't say where.`);
  return url;
}

/** How gh is set up to reach a host's repositories: 'https' or 'ssh'. */
export async function ghGitProtocol(host: string): Promise<'https' | 'ssh'> {
  const set = await gh(['config', 'get', 'git_protocol', '--host', host]).catch(() => '');
  return set.trim() === 'ssh' ? 'ssh' : 'https';
}

/** gh's "this project has no remote", so it can have no PRs either. */
export const isNoRemoteError = (e: unknown) => /no git remotes found/i.test(ghSaid(e));

/** gh's "none of the git remotes configured for this repository point to a
 *  known GitHub host". */
export const isNotGithubError = (e: unknown) => /none of the git remotes .* point to a known GitHub host/i.test(ghSaid(e));

/** Create a PR for an already-pushed branch and return its full status. */
export async function prCreate(repoPath: string, branch: string, opts: PrCreateOpts): Promise<PrInfo> {
  const args = ['pr', 'create', '--head', branch, '--title', opts.title, '--body', opts.body];
  if (opts.base) args.push('--base', opts.base);
  if (opts.draft) args.push('--draft');
  try {
    await ghOnline(args, repoPath, { bypassCooldown: true });
  } catch (e) {
    const err = e as { stderr?: string; message?: string } | null;
    throw new Error(err?.stderr?.trim() || err?.message || 'gh pr create failed', { cause: e });
  }
  let created: PrInfo | null;
  try {
    created = await prStatus(repoPath, branch);
  } catch (e) {
    const message = (e as { message?: string } | null)?.message;
    throw new Error(`${PR_MADE_UNREAD} (${message ?? e})`, { cause: e });
  }
  if (!created) throw new Error(PR_MADE_UNREAD);
  // Opened with the gh account just now, from the branch pushed to origin.
  const { headRepo: _origin, ...pr } = created;
  return { ...pr, viewerIsAuthor: true };
}

/** A readable reason from a failed `gh api` call. gh prints GitHub's JSON
 *  error to stdout, and its `errors` list says what was wrong (for example
 *  "Can not approve your own pull request"); stderr only has the status. */
export function ghApiErrorMessage(e: unknown): string {
  const err = e as { stdout?: unknown; stderr?: unknown; message?: unknown } | null;
  if (typeof err?.stdout === 'string' && err.stdout.trim()) {
    try {
      const data = JSON.parse(err.stdout) as { message?: unknown; errors?: unknown };
      const details = Array.isArray(data.errors)
        ? data.errors
          .map((x: unknown) => {
            const message = at(x, 'message');
            return typeof x === 'string' ? x : typeof message === 'string' ? message : '';
          })
          .filter(Boolean)
        : [];
      if (details.length > 0) return details.join('; ');
      if (typeof data.message === 'string' && data.message) return data.message;
    } catch { /* not JSON: fall through */ }
  }
  if (typeof err?.stderr === 'string' && err.stderr.trim()) return err.stderr.trim();
  return typeof err?.message === 'string' && err.message ? err.message : String(e);
}

/** A job's log can take a while to download. */
export const GH_LOG_TIMEOUT_MS = 60_000;
/** The end of a job's log kept to cut the shown part from: well past it. */
const JOB_LOG_KEEP_CHARS = 2 * 1024 * 1024;
/** Asking for a rerun is quick, but GitHub can be slow to answer. */
export const GH_RERUN_TIMEOUT_MS = 60_000;

/** The HTTP status in gh's error, if any: `gh api` says "Not Found (HTTP
 *  404)", other commands "HTTP 403: Must have admin rights". */
function ghHttpStatus(e: unknown): number | null {
  const stderr = (e as { stderr?: unknown } | null)?.stderr;
  const m = typeof stderr === 'string' ? /\bHTTP (\d{3})\b/.exec(stderr) : null;
  return m ? Number(m[1]) : null;
}

/** Whether a change asked of GitHub surely wasn't made: GitHub refused it, or
 *  gh didn't get as far as asking. Any other failure may only have lost its
 *  answer. */
export function surelyNotMade(e: unknown): boolean {
  const status = ghHttpStatus(e);
  if (status !== null) return status >= 400 && status < 500 && status !== 408;
  const err = e as { stderr?: unknown; code?: unknown; exitCode?: unknown } | null;
  // gh isn't installed, or (its exit code 4) nobody is signed in to it.
  if (err?.code === 'ENOENT' || err?.exitCode === 4) return true;
  return isRateLimitError(e) || (typeof err?.stderr === 'string' && /error connecting to|dial tcp/i.test(err.stderr));
}

/**
 * The readable end of a failed Actions job's log. Through the jobs API,
 * which has it as soon as that job ends: `gh run view --log-failed` waits
 * for the whole run, `--job` or not. Asked for by the user, so it doesn't
 * wait out the offline cooldown; and called through gh() rather than
 * ghOnline, so a slow download doesn't start one (timeouts read as
 * GitHub being unreachable, which would pause every thread's PR polling).
 */
export async function prJobLog(cwd: string, repo: string, jobId: string): Promise<CiLogTail> {
  const ref = parseRepoArg(repo);
  if (!ref || !/^\d{1,20}$/.test(jobId)) throw new Error('Not a GitHub Actions job');
  try {
    const raw = await gh(
      // The host always: with GH_HOST set, gh api would send it there.
      ['api', '--hostname', ref.host, `repos/${ref.owner}/${ref.name}/actions/jobs/${jobId}/logs`],
      cwd,
      undefined,
      { timeout: GH_LOG_TIMEOUT_MS, keepLastChars: JOB_LOG_KEEP_CHARS },
    );
    return tailCiLog(raw);
  } catch (e) {
    if ((e as { timedOut?: unknown } | null)?.timedOut === true) {
      throw new Error('GitHub took too long to send the log. Try again, or open the check on GitHub.', { cause: e });
    }
    if (isRateLimitError(e)) throw new Error(GH_API_LIMIT_MESSAGE, { cause: e });
    const status = ghHttpStatus(e);
    if (status === 404 || status === 410) {
      throw new Error('GitHub has no log for this job. It may have expired (logs are kept for 90 days unless the repository says otherwise), or this gh account can\'t see the repository.', { cause: e });
    }
    if (status === 403) throw new Error(`GitHub refused to send the log: ${ghReason(e)}`, { cause: e });
    throw new Error(ghReason(e), { cause: e });
  }
}

/** Rerun a run's failed jobs, and the jobs that depend on them. GitHub
 *  refuses while any job of the run is still going. */
export async function prRerunFailed(cwd: string, repo: string, runId: string): Promise<void> {
  const ref = parseRepoArg(repo);
  if (!ref || !/^\d{1,20}$/.test(runId)) throw new Error('Not a GitHub Actions run');
  try {
    // HOST/OWNER/REPO always: with GH_HOST set, OWNER/REPO would mean there.
    await gh(['run', 'rerun', runId, '--failed', '--repo', `${ref.host}/${ref.owner}/${ref.name}`], cwd, undefined, { timeout: GH_RERUN_TIMEOUT_MS });
  } catch (e) {
    if ((e as { timedOut?: unknown } | null)?.timedOut === true) throw new Error(CI_RERUN_UNANSWERED, { cause: e });
    if (isRateLimitError(e)) throw new Error(GH_API_LIMIT_MESSAGE, { cause: e });
    if (ghHttpStatus(e) === 403) throw new Error(`GitHub refused the rerun: ${ghReason(e)}`, { cause: e });
    throw new Error(ghReason(e), { cause: e });
  }
}

/** For a call the user asked for, when GitHub's rate limit stopped it. */
export const GH_API_LIMIT_MESSAGE = 'GitHub\'s API rate limit is reached for this gh account. Try again in a few minutes.';

/** GitHub's reason for a failed call, without gh's wrapping: "failed to
 *  rerun: HTTP 403: Must have admin rights to Repository. (https://...)"
 *  reads "HTTP 403: Must have admin rights to Repository.", and "gh: Not
 *  Found (HTTP 404)" reads "Not Found (HTTP 404)". */
export function ghReason(e: unknown): string {
  return ghApiErrorMessage(e).replace(/^gh: /, '').replace(/^failed to [^:]*: /, '').replace(/\s*\(https?:\/\/[^)]*\)\s*$/, '');
}

/** The PR's head commit, read fresh. Throws a readable error. */
export async function prHeadSha(repoPath: string, prNumber: number): Promise<string> {
  let stdout: string;
  try {
    stdout = await ghOnline(['pr', 'view', String(prNumber), '--json', 'headRefOid'], repoPath, { bypassCooldown: true });
  } catch (e) {
    throw new Error(`Could not read PR #${prNumber}: ${ghApiErrorMessage(e)}`, { cause: e });
  }
  const sha = (JSON.parse(stdout) as { headRefOid?: unknown }).headRefOid;
  if (typeof sha !== 'string' || !sha) throw new Error(`Could not read PR #${prNumber}`);
  return sha;
}

/** GitHub lists at most 3000 files for a PR, 100 per page. */
const PR_FILES_PER_PAGE = 100;
const PR_FILES_MAX_PAGES = 30;

/** Each changed file's patch in the PR, by path. A file GitHub sends no patch
 *  for (binary, or too large) maps to null. Pages are read one gh call at a
 *  time rather than with --paginate, whose output for arrays isn't one JSON
 *  document. */
export async function prFilePatches(repoPath: string, prNumber: number): Promise<Map<string, string | null>> {
  const patches = new Map<string, string | null>();
  for (let page = 1; page <= PR_FILES_MAX_PAGES; page++) {
    let stdout: string;
    try {
      stdout = await ghOnline(
        ['api', ...hostArgs(repoPath), `repos/{owner}/{repo}/pulls/${prNumber}/files?per_page=${PR_FILES_PER_PAGE}&page=${page}`],
        repoPath,
        { bypassCooldown: true },
      );
    } catch (e) {
      throw new Error(`Could not read PR #${prNumber}'s files: ${ghApiErrorMessage(e)}`, { cause: e });
    }
    const data = JSON.parse(stdout) as unknown;
    if (!Array.isArray(data)) break;
    for (const f of data as Array<Record<string, unknown>>) {
      if (typeof f.filename !== 'string') continue;
      patches.set(f.filename, typeof f.patch === 'string' ? f.patch : null);
    }
    if (data.length < PR_FILES_PER_PAGE) break;
  }
  return patches;
}

/** One inline comment in GitHub's review payload: `line` is the last line,
 *  and a range adds `start_line`. */
export interface GhReviewComment {
  path: string;
  body: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  start_line?: number;
  start_side?: 'LEFT' | 'RIGHT';
}

/** Submit a review on a PR in one call, inline comments included. Pinned to
 *  `commitId` when given, so comments land on the lines that were checked
 *  against it. Returns the review's page on GitHub. */
export async function prSubmitReview(
  repoPath: string,
  prNumber: number,
  review: { event: PrReviewEvent; body: string; commitId?: string; comments: GhReviewComment[] },
): Promise<{ url: string | null }> {
  const payload = {
    event: review.event,
    ...(review.body ? { body: review.body } : {}),
    ...(review.commitId ? { commit_id: review.commitId } : {}),
    ...(review.comments.length > 0 ? { comments: review.comments } : {}),
  };
  let stdout: string;
  try {
    stdout = await ghOnline(
      ['api', ...hostArgs(repoPath), '-X', 'POST', `repos/{owner}/{repo}/pulls/${prNumber}/reviews`, '--input', '-'],
      repoPath,
      { bypassCooldown: true, input: JSON.stringify(payload) },
    );
  } catch (e) {
    // A post that timed out may still have reached GitHub. Posting again
    // would add a second review, so say to look first.
    if ((e as { timedOut?: unknown } | null)?.timedOut === true) {
      throw new Error('GitHub didn\'t answer in time. The review may still have been posted, so check the PR before submitting again.', { cause: e });
    }
    throw new Error(ghApiErrorMessage(e), { cause: e });
  }
  try {
    const url = (JSON.parse(stdout) as { html_url?: unknown }).html_url;
    return { url: typeof url === 'string' ? url : null };
  } catch {
    return { url: null };
  }
}
