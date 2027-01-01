/**
 * Keeps each project's base branch up to date with origin, for Settings >
 * Git & worktrees (keepBaseCurrent, off by default): one project at a time,
 * now and every CHECK_EVERY_MS after.
 *
 * Nobody asked for it at that moment, so it stays out of the way:
 * - It asks origin where the branch is first (ls-remote), which takes no
 *   lock, and fetches only when it moved: two fetches at once can fail each
 *   other, and an agent may be running one.
 * - git can ask nothing, and no sign-in window opens (quietEnv).
 * - The branch is only ever fast-forwarded. Checked out in the project
 *   folder, its files change too, so that waits while the folder has
 *   uncommitted changes, a merge or rebase under way, or a thread working
 *   in it. Checked out in another worktree, it's left alone.
 */
import { git, gitOperation, gitVersion, isAncestor, knownDefaultBranch, localRef, worktreeBranches } from './git.js';
import { inBackground } from './background-work.js';
import { isSkipped } from './process-host.js';
import { runInAgentHost } from './process-host-run.js';
import { unattendedEnv } from './unattended-git.js';
import { readSubmoduleConfig } from './worktree-submodules.js';
import { projectKind } from './project-path.js';
import * as settings from './settings.js';
import { logger } from './logger.js';
import { chosenBaseBranch } from '../shared/project-settings.js';
import { errorMessage } from '../shared/error-message.js';
import { withoutUrlSignIns } from '../shared/url-sign-in.js';
import type { BaseUpdates } from '../shared/types.js';

/** From the end of one round to the start of the next. */
export const CHECK_EVERY_MS = 15 * 60_000;
const ASK_TIMEOUT_MS = 30_000;
/** Longer than a new thread gives its fetch: one cut off starts again from
 *  nothing next time, so on a slow line it would never finish. */
const FETCH_TIMEOUT_MS = 5 * 60_000;
/** The longest a new thread waits for an update under way in its project. */
const WAIT_MS = 30_000;

/** What this needs to know of the app. */
export interface BaseUpdateSources {
  projects: () => Promise<string[]>;
  /** Whether an open thread works in the project folder itself. */
  folderInUse: (repoPath: string) => boolean;
}

/** unattendedEnv, with git's credential manager kept from opening its
 *  sign-in window (GCM_INTERACTIVE), and no askpass window either: set but
 *  empty, GIT_ASKPASS also stands in for core.askPass and SSH_ASKPASS. */
function quietEnv(ownSsh: boolean): Record<string, string | undefined> {
  return { ...unattendedEnv(process.env, ownSsh), GCM_INTERACTIVE: 'false', GIT_ASKPASS: '' };
}

/** What git said was wrong, in a line. */
function reason(e: unknown): string {
  if ((e as { timedOut?: unknown } | null)?.timedOut === true) return "origin didn't answer in time";
  const stderr = (e as { stderr?: unknown } | null)?.stderr;
  const lines = (typeof stderr === 'string' ? stderr : '').split('\n').map((l) => l.trim());
  const line = lines.find((l) => l && !/^warning:/i.test(l)) ?? errorMessage(e).split('\n', 1)[0];
  return withoutUrlSignIns(line.replace(/^(fatal|error): /, ''));
}

/** The commit a ref is at, or null when there's no such ref. */
async function commitAt(repoPath: string, ref: string): Promise<string | null> {
  return (await git(['for-each-ref', '--format=%(objectname)', ref], repoPath)).trim() || null;
}

/**
 * Bring a project's base branch up to date. Returns why it isn't, for
 * Settings, or null when it is or there is nothing to keep up with (no
 * origin, a folder without git, no telling which branch is the base).
 */
export async function updateBase(repoPath: string, folderInUse: () => boolean): Promise<string | null> {
  if (await projectKind(repoPath) !== 'git') return null;
  // Not the branch that is only checked out, which can be a thread's.
  const base = chosenBaseBranch(settings.getSettings(), repoPath) || await knownDefaultBranch(repoPath);
  if (!base) return null;
  const local = localRef(base);
  const remote = `refs/remotes/origin/${base}`;
  const known = await commitAt(repoPath, remote);
  if (!known) return null;

  const env = quietEnv((await readSubmoduleConfig(repoPath)).sshCommand);
  const online = (args: string[], timeout?: number) => runInAgentHost('git', args, { cwd: repoPath, env, ...(timeout ? { timeout } : {}) });
  const there = (await online(['ls-remote', 'origin', local], ASK_TIMEOUT_MS)).stdout.split(/\s/, 1)[0];
  if (!there) return `origin has no ${base} branch any more`;
  if (there !== known) {
    // FETCH_HEAD is left alone: the user may be about to merge it. Older
    // git than 2.29 can't be told to.
    const version = await gitVersion();
    const keepsFetchHead = version !== null && (version.major > 2 || (version.major === 2 && version.minor >= 29));
    await online(['fetch', '--no-recurse-submodules', ...(keepsFetchHead ? ['--no-write-fetch-head'] : []), 'origin', local], FETCH_TIMEOUT_MS);
  }

  const [ours, theirs] = [await commitAt(repoPath, local), await commitAt(repoPath, remote)];
  if (!ours || !theirs || ours === theirs || await isAncestor(repoPath, theirs, ours)) return null;
  if (!(await isAncestor(repoPath, ours, theirs))) return `${base} has commits that origin's doesn't, and the other way round`;

  // A bare repository has a HEAD too, but no files to change.
  const [bare, head] = (await git(['rev-parse', '--is-bare-repository', '--symbolic-full-name', 'HEAD'], repoPath)).trim().split('\n');
  if (bare === 'false' && head === local) {
    if (await gitOperation(repoPath)) return `${base} is in the middle of a merge or rebase in the project folder`;
    if ((await git(['status', '--porcelain', '--untracked-files=no'], repoPath, { optionalLocks: false })).trim()) {
      return `${base} is checked out in the project folder, which has uncommitted changes`;
    }
    if (stopped) return null;
    if (folderInUse()) return `${base} is checked out in the project folder, where a thread works`;
    // No time limit: cut off, it would leave the folder half changed. The
    // same goes for quitting, which waits for it.
    const merge = online(['-c', 'merge.autoStash=false', 'merge', '--ff-only', theirs]);
    moving = merge.then(() => {}, () => {});
    try { await merge; } finally { moving = null; }
  } else {
    if ((await worktreeBranches(repoPath)).has(base)) return `${base} is checked out in another worktree`;
    // By its commit, so the branch keeps the upstream it has.
    await git(['branch', '-f', base, theirs], repoPath);
  }
  logger.info(`[base-updates] ${repoPath}: ${base} ${ours.slice(0, 8)} -> ${theirs.slice(0, 8)}`);
  return null;
}

// ─── One at a time with new threads ───

/** The update under way in a project, and how many new threads are fetching
 *  its base, by folder. */
const updating = new Map<string, Promise<void>>();
const fetching = new Map<string, number>();

/** Run a fetch of a project's base that someone is waiting for: after an
 *  update under way there, and with none started meanwhile. */
export async function withBaseToItself<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
  fetching.set(repoPath, (fetching.get(repoPath) ?? 0) + 1);
  try {
    const update = updating.get(repoPath);
    if (update) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([update, new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); })]);
      clearTimeout(timer);
    }
    return await work();
  } finally {
    const left = (fetching.get(repoPath) ?? 1) - 1;
    if (left > 0) fetching.set(repoPath, left);
    else fetching.delete(repoPath);
  }
}

// ─── The rounds ───

let sources: BaseUpdateSources | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let round: Promise<void> | null = null;
/** The files of a project folder being changed, which quitting waits for. */
let moving: Promise<void> | null = null;
let stopped = false;
let last: BaseUpdates | null = null;
/** Why each project wasn't brought up to date, so the log says it once. */
const reasons = new Map<string, string>();

const on = () => !stopped && settings.getSettings().keepBaseCurrent;

async function runRound({ projects, folderInUse }: BaseUpdateSources): Promise<void> {
  const behind: BaseUpdates['behind'] = [];
  for (const repoPath of await projects()) {
    if (!on()) return;
    // A new thread is bringing it up to date itself.
    if (fetching.has(repoPath)) continue;
    const update = inBackground(() => updateBase(repoPath, () => folderInUse(repoPath)));
    updating.set(repoPath, update.then(() => {}, () => {}));
    let why: string | null;
    try {
      why = await update;
    } catch (e) {
      // Not run, as its host was down: no word on the branch.
      if (isSkipped(e)) continue;
      why = reason(e);
    } finally {
      updating.delete(repoPath);
    }
    if (why) {
      behind.push({ repoPath, why });
      if (reasons.get(repoPath) !== why) logger.warn(`[base-updates] ${repoPath}: ${why}`);
      reasons.set(repoPath, why);
    } else {
      reasons.delete(repoPath);
    }
  }
  if (on()) last = { at: Date.now(), behind };
}

function next(): void {
  if (!sources || round || !on()) return;
  if (timer) clearTimeout(timer);
  timer = null;
  round = runRound(sources)
    .catch((e: unknown) => logger.warn('[base-updates] the round failed:', e))
    .finally(() => {
      round = null;
      if (on()) timer = setTimeout(next, CHECK_EVERY_MS);
    });
}

/** Start, if the setting is on. */
export function startBaseUpdates(from: BaseUpdateSources): void {
  if (sources || stopped) return;
  sources = from;
  next();
}

/** The settings were saved: turned on it checks now, turned off it stops. */
export function applyBaseUpdates(): void {
  if (on()) {
    if (!timer) next();
    return;
  }
  if (timer) clearTimeout(timer);
  timer = null;
  last = null;
}

/** Stop for good: the app is closing. Done once no folder is being changed. */
export async function stopBaseUpdates(): Promise<void> {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
  await moving;
}

/** Whether a project folder's files are being changed right now. */
export const isMovingFolder = (): boolean => moving !== null;

/** How the last round went, or null before the first has ended. */
export const baseUpdates = (): BaseUpdates | null => last;

export function resetBaseUpdatesForTests(): void {
  if (timer) clearTimeout(timer);
  [sources, timer, round, moving, last, stopped] = [null, null, null, null, null, false];
  for (const map of [updating, fetching, reasons]) map.clear();
}
