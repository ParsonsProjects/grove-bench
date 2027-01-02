import { AsyncLocalStorage } from 'node:async_hooks';
import { isSkipped, runProcess as launch } from './process-host.js';
import { logger } from './logger.js';
import { runInAgentHost, type AgentHostRunOptions } from './process-host-run.js';
import { runUnattendedGit, unattendedEnv } from './unattended-git.js';
import type { ProcessResult } from './process-host-protocol.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MAX_LISTED_COMMITS, type BranchCommit, type CommitEntry, type FileDiffResult, type GitOperation, type GitOpResult, type GitSyncStatus, type SyncPr } from '../shared/types.js';
import { parseHashObjectOutput, porcelainRecords, type PorcelainRecord } from './git-status-parser.js';
import { copyIndex } from './index-copy.js';
import { pathExists, withLockRetry } from './fs-utils.js';
import { isConflictCode } from '../shared/git-conflicts.js';
import { ownRepositoryReason } from '../shared/own-repository.js';
import { withoutUrlSignIns } from '../shared/url-sign-in.js';

const extraEnv = new AsyncLocalStorage<Record<string, string>>();

/** Run `work` with `env` added to the environment of every git command it
 *  starts here, however deep. */
export function withGitEnv<T>(env: Record<string, string>, work: () => Promise<T>): Promise<T> {
  return extraEnv.run(env, work);
}

const runProcess = ((file: string, args: string[], options?: Parameters<typeof launch>[2]) => {
  const env = extraEnv.getStore();
  return launch(file, args, env ? { ...options, env: { ...process.env, ...options?.env, ...env } } : options);
}) as typeof launch;

/** What a failed git command throws (runProcess) carries: its stderr, and the
 *  error's message. */
type GitError = { stderr?: string; message?: string };

/** Cap on network git commands (fetch): a dead network must not leave git
 *  processes hanging or block what waits on them. */
export const FETCH_TIMEOUT_MS = 30_000;

export interface GitOptions {
  /** Kill the git process after this many ms (for network commands that can hang). */
  timeout?: number;
  /** Fail, with `isMaxBuffer` set, once git has written more than this many
   *  characters; git ends when it next writes. execa's own limit is 100 MB. */
  maxBuffer?: number;
  /** false: without git's optional locks (GIT_OPTIONAL_LOCKS=0), for a read
   *  in the background: `git status` then doesn't rewrite the index, whose
   *  lock can make a git command run meanwhile fail. `git diff` ignores it. */
  optionalLocks?: false;
  /** Written to git's standard input (`update-ref --stdin`). */
  input?: string;
  /** false: with the newline it ends in, and a carriage return before that,
   *  which execa takes off. */
  stripFinalNewline?: false;
}

/** The parts of a failed command's error that hold what it wrote. The log
 *  prints the stack, which starts with the message. */
const ERROR_TEXTS = ['message', 'shortMessage', 'originalMessage', 'stack', 'stderr', 'stdout'] as const;

/** Rethrow a failed git command's error without the sign-ins in the
 *  addresses it names (a remote can hold a token): it is shown in the
 *  thread, saved with it, and logged. */
function throwWithoutSignIns(e: unknown): never {
  if (e instanceof Error) {
    const error = e as unknown as Record<string, unknown>;
    for (const field of ERROR_TEXTS) {
      const text = error[field];
      if (typeof text === 'string') error[field] = withoutUrlSignIns(text);
    }
  }
  throw e;
}

export async function git(args: string[], cwd: string, opts?: GitOptions): Promise<string> {
  const result = await runProcess('git', args, {
    cwd,
    ...(opts?.timeout ? { timeout: opts.timeout } : {}),
    ...(opts?.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}),
    ...(opts?.optionalLocks === false ? { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } } : {}),
    ...(opts?.input !== undefined ? { input: opts.input } : {}),
    ...(opts?.stripFinalNewline === false ? { stripFinalNewline: false } : {}),
  }).catch(throwWithoutSignIns);
  return result.stdout;
}

/** Whether git gave no answer, rather than failed: it was skipped, or stopped
 *  at its time limit. */
const noAnswer = (e: unknown): boolean => isSkipped(e) || (e as { timedOut?: unknown } | null)?.timedOut === true;

/** `git <args>`'s exit code and error output, without throwing on a non-zero
 *  exit: for commands whose exit code is the answer (merge-base --is-ancestor).
 *  One stopped at its time limit has none, so that throws. */
export async function gitExit(args: string[], cwd: string, opts?: Pick<GitOptions, 'timeout' | 'input'> & { env?: Record<string, string> }): Promise<{ exitCode: number; stderr: string }> {
  let result: ProcessResult;
  try {
    result = await runProcess('git', args, {
      cwd, reject: false,
      ...(opts?.timeout ? { timeout: opts.timeout } : {}),
      ...(opts?.input !== undefined ? { input: opts.input } : {}),
      ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {}),
    });
  } catch (e) {
    // On Windows a missing git throws all the same (findOnPathOnly). Threads
    // run without one.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return { exitCode: -1, stderr: 'git was not found' };
  }
  if (result.timedOut) throw Object.assign(new Error(`git ${args[0]} timed out`), { timedOut: true });
  return { exitCode: result.exitCode ?? -1, stderr: withoutUrlSignIns(String(result.stderr ?? '')) };
}

/** Whether `git <args>` exits 0. For yes/no commands such as check-ignore. */
async function gitSucceeds(args: string[], cwd: string): Promise<boolean> {
  return (await gitExit(args, cwd)).exitCode === 0;
}

/**
 * Keep files Grove writes into a worktree (e.g. `.claude/settings.local.json`)
 * out of `git status` and the agent's `git add -A`: list each in the
 * repository's info/exclude, which all its worktrees share and which is never
 * committed. A file git already ignores, or tracks (where ignoring does
 * nothing), is left alone. Returns the paths it added.
 */
export async function excludeFromGit(cwd: string, relPaths: readonly string[]): Promise<string[]> {
  const added: string[] = [];
  for (const rel of relPaths) {
    if (await gitSucceeds(['ls-files', '--error-unmatch', '--', rel], cwd)) continue;
    if (await gitSucceeds(['check-ignore', '-q', '--', rel], cwd)) continue;
    added.push(rel.replace(/\\/g, '/'));
  }
  if (added.length === 0) return [];

  // In a worktree this is the main repository's .git/info/exclude.
  const excludeFile = path.resolve(cwd, (await git(['rev-parse', '--git-path', 'info/exclude'], cwd)).trim());
  let current = '';
  try {
    current = await fs.readFile(excludeFile, 'utf-8');
  } catch { /* not there yet */ }
  const lead = current && !current.endsWith('\n') ? '\n' : '';
  await fs.mkdir(path.dirname(excludeFile), { recursive: true });
  await fs.appendFile(excludeFile, `${lead}# Written by Grove Bench into each thread's worktree\n${added.map((rel) => `/${rel}`).join('\n')}\n`);
  return added;
}

/** `git <args>` with `env` added to the environment, and `input`, when
 *  given, written to its standard input. */
export async function gitEnv(
  args: string[], cwd: string, env: Record<string, string>, input?: string,
): Promise<string> {
  const result = await runProcess('git', args, { cwd, env: { ...process.env, ...env }, ...(input !== undefined ? { input } : {}) })
    .catch(throwWithoutSignIns);
  return result.stdout;
}

export async function gitVersion(): Promise<{ version: string; major: number; minor: number; patch: number } | null> {
  try {
    const { stdout } = await runProcess('git', ['--version']);
    const match = stdout.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) return null;
    return {
      version: stdout.trim(),
      major: parseInt(match[1], 10),
      minor: parseInt(match[2], 10),
      patch: parseInt(match[3], 10),
    };
  } catch {
    return null;
  }
}

export async function isGitRepo(path: string): Promise<boolean> {
  try {
    await runProcess('git', ['rev-parse', '--git-dir'], { cwd: path });
    return true;
  } catch (e) {
    if (isSkipped(e)) throw e;
    return false;
  }
}

/** Whether the repository that was at `repoPath` is gone, so nothing there can
 *  say what its worktrees hold. A bare one has no `.git`, and is its own git
 *  folder; in a folder inside another repository, that one's git answers. */
export async function isRepoGone(repoPath: string): Promise<boolean> {
  if (await pathExists(path.join(repoPath, '.git'))) return false;
  return git(['rev-parse', '--git-dir'], repoPath).then((dir) => dir.trim() !== '.', () => true);
}

/** The ref a local branch's name is short for. Commands that take any commit
 *  read a plain name as a tag's before a branch's, or refuse it as ambiguous
 *  when both exist, so a branch is given to them in full. */
export const localRef = (branch: string) => `refs/heads/${branch}`;

/** `name` in full when it is a local branch, else as it is (a commit id, or
 *  a name git can look up itself). */
export async function branchRef(cwd: string, name: string): Promise<string> {
  return (await localBranchExists(cwd, name)) ? localRef(name) : name;
}

export async function branchExists(cwd: string, branch: string, opts?: Pick<GitOptions, 'timeout'>): Promise<boolean> {
  try {
    await runProcess('git', ['rev-parse', '--verify', branch], { cwd, ...(opts?.timeout ? { timeout: opts.timeout } : {}) });
    return true;
  } catch (e) {
    if (noAnswer(e)) throw e;
    return false;
  }
}

/** Check if a branch exists locally OR as a remote-tracking ref. */
export async function branchExistsAnywhere(cwd: string, branch: string, opts?: Pick<GitOptions, 'timeout'>): Promise<boolean> {
  // Check local first
  if (await branchExists(cwd, branch, opts)) return true;
  // Check remote-tracking refs (e.g. origin/feat/API-1388)
  try {
    const output = await runProcess('git', ['branch', '-r', '--format=%(refname:short)'], { cwd, ...(opts?.timeout ? { timeout: opts.timeout } : {}) });
    const remotes = output.stdout.split('\n').map(l => l.trim()).filter(Boolean);
    return remotes.some(ref => {
      // Strip remote name prefix (e.g. "origin/feat/foo" → "feat/foo")
      const slash = ref.indexOf('/');
      return slash !== -1 && ref.slice(slash + 1) === branch;
    });
  } catch (e) {
    if (noAnswer(e)) throw e;
    return false;
  }
}

/** The repository's default branch (what origin/HEAD points at), falling back
 *  to `main`/`master` when the remote HEAD is unknown (no remote, or never
 *  fetched with set-head), then to the name the user's settings give new
 *  repositories, then to the branch checked out. Offline-safe: never touches
 *  the network. Throws when git gives no answer, as any of those would then
 *  be a guess. `timeout` is for each git command. */
export async function getDefaultBranch(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<string> {
  return await knownDefaultBranch(cwd, opts) ?? await currentBranch(cwd, opts) ?? 'main';
}

/** The default branch by what the repository or the user's settings say, or
 *  null: the one checked out is only a guess, and can be a thread's. */
export async function knownDefaultBranch(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<string | null> {
  try {
    const ref = (await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd, opts)).trim();
    // "origin/main" → "main"
    const slash = ref.indexOf('/');
    if (slash !== -1) return ref.slice(slash + 1);
    if (ref) return ref;
  } catch (e) {
    if (noAnswer(e)) throw e;
    // origin/HEAD not set
  }
  for (const name of ['main', 'master']) {
    if (await branchExistsAnywhere(cwd, name, opts)) return name;
  }
  try {
    const own = (await git(['config', 'init.defaultBranch'], cwd, opts)).trim();
    if (own && await branchExistsAnywhere(cwd, own, opts)) return own;
  } catch (e) {
    if (noAnswer(e)) throw e;
    // not set
  }
  return null;
}

export async function listBranches(cwd: string, opts: { fetch?: boolean } = {}): Promise<string[]> {
  // Fetch latest remote refs (non-blocking — proceed with local cache on failure)
  if (opts.fetch !== false) {
    try { await gitToOrigin(['fetch', '--prune'], cwd, { timeout: FETCH_TIMEOUT_MS }); } catch { /* offline or no remote */ }
  }

  // Get remote names so we can strip their prefix from remote-tracking branches
  let remotes: string[] = [];
  try {
    const remotesOut = await git(['remote'], cwd);
    remotes = remotesOut.split('\n').map(r => r.trim()).filter(Boolean);
  } catch { /* no remotes */ }

  // In full: the short form of a branch a tag shares its name with is
  // "heads/<name>".
  const output = await git(['branch', '-a', '--format=%(refname)'], cwd);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of output.split('\n')) {
    // A detached checkout is listed too, as "(HEAD detached at ...)".
    const [, kind, full] = /^refs\/(heads|remotes)\/(.+)$/.exec(raw.trim()) ?? [];
    if (!full) continue;
    // Skip HEAD pointers like "origin/HEAD"
    if (full.endsWith('/HEAD')) continue;
    let name = full;
    if (kind === 'remotes') {
      // Strip remote prefix (e.g. "origin/feature/foo" → "feature/foo")
      const remote = remotes.find((r) => full.startsWith(`${r}/`));
      if (remote) name = full.slice(remote.length + 1);
    }
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

export async function validateBranchName(name: string): Promise<boolean> {
  try {
    await runProcess('git', ['check-ref-format', '--branch', name]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Work out which files a failed merge/rebase/cherry-pick left in conflict:
 * porcelain status first, then `diff --diff-filter=U`, then the CONFLICT
 * lines in git's own message. Falls back to the error text so the caller
 * always has something to show.
 */
async function detectConflicts(cwd: string, opErr: unknown): Promise<string[]> {
  const err = opErr as GitError | null;
  const errMsg = err?.stderr || err?.message || String(opErr);
  try {
    // -z: names as they are. Without it git quotes and escapes any name
    // outside ASCII ("caf\303\251.ts").
    const conflicts = porcelainRecords(await git(['status', '--porcelain', '-z'], cwd))
      .filter((r) => isConflictCode(r.xy))
      .map((r) => r.path);
    if (conflicts.length > 0) return conflicts;

    // No UU lines — try to extract conflicted files from diff --name-only --diff-filter=U
    const diffOutput = await git(['diff', '--name-only', '--diff-filter=U', '-z'], cwd).catch(() => '');
    const diffConflicts = diffOutput.split('\0').filter(Boolean);
    if (diffConflicts.length > 0) return diffConflicts;

    // Still nothing — extract info from the error message
    // ("CONFLICT (content): Merge conflict in <file>")
    const conflictMatches = [...errMsg.matchAll(/CONFLICT[^:]*:\s*Merge conflict in\s+(.+)/g)];
    if (conflictMatches.length > 0) {
      return conflictMatches.map((m: RegExpMatchArray) => m[1].trim());
    }
    return [errMsg.slice(0, 200)];
  } catch {
    return [errMsg.slice(0, 200)];
  }
}

export async function mergeNoCommit(cwd: string, branch: string): Promise<{ success: boolean; conflicts?: string[] }> {
  try {
    await git(['merge', '--no-commit', '--no-ff', branch], cwd);
    await git(['commit', '-m', `Merge ${branch}`], cwd);
    return { success: true };
  } catch (mergeErr) {
    return { success: false, conflicts: await detectConflicts(cwd, mergeErr) };
  }
}

export async function abortMerge(cwd: string): Promise<void> {
  try {
    await git(['merge', '--abort'], cwd);
  } catch { /* no merge in progress */ }
}

// ─── Branch operations (rebase / cherry-pick / squash) ───

/** True when there are no staged, unstaged, or (unless `ignoreUntracked`)
 *  untracked changes. */
export async function isWorkingTreeClean(cwd: string, opts: { ignoreUntracked?: boolean } = {}): Promise<boolean> {
  const status = await git(['status', '--porcelain', ...(opts.ignoreUntracked ? ['--untracked-files=no'] : [])], cwd);
  return status.trim() === '';
}

const DIRTY_TREE_ERROR = 'The working tree has uncommitted changes. Commit or stash them first.';

/** Shared guard for history-rewriting operations. One already under way is
 *  refused too: between a rebase's steps the tree is clean. */
async function requireReadyTree(cwd: string): Promise<GitOpResult | null> {
  try {
    const op = await gitOperation(cwd);
    if (op) return alreadyUnderWay(op);
    if (!(await isWorkingTreeClean(cwd))) return { success: false, error: DIRTY_TREE_ERROR };
  } catch (e) {
    const err = e as GitError | null;
    return { success: false, error: err?.stderr?.trim() || err?.message || 'git status failed' };
  }
  return null;
}

const alreadyUnderWay = (op: GitOperation): GitOpResult =>
  ({ success: false, error: `A ${op.kind} is already in progress. Finish or abort it in the Changes tab first.` });

/** Turn a failed operation into a GitOpResult: conflicts when git left the
 *  tree mid-operation (which is then unwound), otherwise the error. `isOurs`:
 *  whether the one under way is what the failed command started. An agent can
 *  start one just before it, and that is never touched. */
async function failedOp(cwd: string, opErr: unknown, isOurs: (op: GitOperation) => boolean): Promise<GitOpResult> {
  const op = await gitOperation(cwd).catch(() => null);
  if (op && !isOurs(op)) return alreadyUnderWay(op);
  const err = opErr as GitError | null;
  const errMsg = err?.stderr || err?.message || String(opErr);
  const looksLikeConflict = /CONFLICT|could not apply|conflict/i.test(errMsg);
  const conflicts = op && looksLikeConflict ? await detectConflicts(cwd, opErr) : [];
  // Always unwind so the worktree is usable again; the user can redo the
  // operation in the terminal if they want to resolve by hand.
  if (op) await git([op.kind, '--abort'], cwd).catch(() => {});
  if (conflicts.length > 0) return { success: false, conflicts };
  return { success: false, error: errMsg.trim().slice(0, 500) };
}

/** Where to rebase onto: the local branch, or what `onto` names by itself (a
 *  tag, a commit, origin/main), or else origin's copy of it. With
 *  `takeOrigins`, origin's copy of a local branch that is strictly behind it
 *  too, as the base branch checked out in the project folder often is. */
async function rebaseTarget(cwd: string, onto: string, takeOrigins: boolean): Promise<string> {
  const there = async (ref: string) => (await gitExit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)).exitCode === 0;
  const copy = `refs/remotes/origin/${onto}`;
  if (await localBranchExists(cwd, onto)) {
    const local = localRef(onto);
    return takeOrigins && await there(copy) && await isAncestor(cwd, local, copy) ? copy : local;
  }
  return !(await there(onto)) && await there(copy) ? copy : onto;
}

/** Rebase the current branch onto `onto` (rebaseTarget). `fetchFailed`: what
 *  origin has of it couldn't be fetched before this. Conflicts abort the
 *  rebase. */
export async function rebaseOnto(cwd: string, onto: string, { takeOrigins = false, fetchFailed = false } = {}): Promise<GitOpResult> {
  const head = async () => (await git(['rev-parse', 'HEAD'], cwd)).trim();
  try {
    const target = await rebaseTarget(cwd, onto, takeOrigins);
    // Right before the rebase: an agent can start on the files at any time.
    const notReady = await requireReadyTree(cwd);
    if (notReady) return notReady;
    const before = await head();
    await git(['rebase', target], cwd);
    return {
      success: true,
      ...(await head() === before ? { upToDate: true } : {}),
      // A local branch taken over origin's copy isn't what may be behind.
      ...(fetchFailed && target !== localRef(onto) ? { notFetched: true } : {}),
    };
  } catch (e) {
    // git exits with 1 when its rebase stops part way, and with 128 when it
    // won't start one because another is under way.
    return failedOp(cwd, e, (op) => op.kind === 'rebase' && (e as { exitCode?: number }).exitCode === 1);
  }
}

/** Apply one commit from anywhere in the repo onto the current branch. */
export async function cherryPick(cwd: string, sha: string): Promise<GitOpResult> {
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) return { success: false, error: `Not a commit id: ${sha}` };
  const notReady = await requireReadyTree(cwd);
  if (notReady) return notReady;
  try {
    await git(['cherry-pick', sha], cwd);
    return { success: true };
  } catch (e) {
    const isOurs = (op: GitOperation | null) => op?.kind === 'cherry-pick' && !!op.commit?.startsWith(sha.slice(0, 7).toLowerCase());
    // Stopped with nothing to commit. Git's words for it speak of a conflict.
    const empty = isOurs(await gitOperation(cwd).catch(() => null)) && await isWorkingTreeClean(cwd).catch(() => false);
    if (empty) {
      await git(['cherry-pick', '--abort'], cwd).catch(() => {});
      return { success: false, error: 'that commit changes nothing here, as this branch already has what it does.' };
    }
    return failedOp(cwd, e, isOurs);
  }
}

/**
 * Squash every commit since the merge base with `base` into one commit with
 * `message`. Uses a soft reset so the tree is untouched; refuses when there
 * are fewer than two commits to squash.
 */
export async function squashSince(cwd: string, base: string, message: string): Promise<GitOpResult> {
  if (!message.trim()) return { success: false, error: 'A commit message is required.' };
  const notReady = await requireReadyTree(cwd);
  if (notReady) return notReady;
  let resolved: Awaited<ReturnType<typeof resolveMergeBase>>;
  try {
    resolved = await resolveMergeBase(cwd, base);
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (!resolved) return { success: false, error: `Cannot find a merge base with ${base}.` };
  const { mergeBase } = resolved;
  const count = parseInt((await git(['rev-list', '--count', `${mergeBase}..HEAD`], cwd)).trim(), 10);
  if (!count || count < 2) {
    return { success: false, error: count === 1 ? 'Only one commit since the base — nothing to squash.' : 'No commits since the base.' };
  }
  const head = (await git(['rev-parse', 'HEAD'], cwd)).trim();
  try {
    await git(['reset', '--soft', mergeBase], cwd);
    await git(['commit', '-m', message], cwd);
    return { success: true };
  } catch (e) {
    // The commit can fail after the reset (a commit-msg or pre-commit hook,
    // signing): put the branch back, or its commits would be left folded
    // into staged changes. The tree was clean, so this restores it exactly.
    await git(['reset', '--soft', head], cwd).catch(() => {});
    const err = e as GitError | null;
    return { success: false, error: err?.stderr?.trim() || err?.message || 'squash failed' };
  }
}

/** `git log` for reading: with log.showSignature set, git would print what gpg
 *  says before each signed commit. */
const LOG = ['log', '--no-show-signature'];

/** Commits on `ref` since it left `base`, newest first, with ids: what
 *  squashSince folds, so by the same merge base. Against HEAD, those to pick
 *  from: not ones whose change the branch has already, as another commit. */
export async function logCommits(cwd: string, ref: string, base: string): Promise<CommitEntry[]> {
  const to = await branchRef(cwd, ref);
  const list = async (range: string[]) => parseLogCommits(await git([...LOG, '--format=%H%x1f%h%x1f%s%x1e', ...range], cwd));
  if (base === 'HEAD') return list(['--cherry-pick', '--right-only', `HEAD...${to}`]);
  const from = await resolveMergeBase(cwd, base, {}, to);
  return from ? list([`${from.mergeBase}..${to}`]) : [];
}

/** HEAD's commits since `ref` that one can look at by itself, newest first.
 *  Not merges: what one shows depends on which side it's compared with. */
export async function commitsSince(cwd: string, ref: string, opts?: Pick<GitOptions, 'timeout'>): Promise<CommitEntry[]> {
  return parseLogCommits(await git(
    [...LOG, '--min-parents=1', '--max-parents=1', `--max-count=${MAX_LISTED_COMMITS}`, '--format=%H%x1f%h%x1f%s%x1e', `${ref}..HEAD`], cwd, opts,
  ));
}

export function parseLogCommits(raw: string): CommitEntry[] {
  return raw
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [sha = '', shortSha = '', subject = ''] = chunk.split('\x1f');
      return { sha: sha.trim(), shortSha: shortSha.trim(), subject: subject.trim() };
    })
    .filter((c) => c.sha);
}

export async function branchHasRemote(cwd: string, branch: string): Promise<boolean> {
  try {
    const output = await git(['branch', '-r', '--list', `*/${branch}`], cwd);
    return output.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Rename a branch to a name nothing has. Git renames the branch first and
 * then tells the worktree on it, so one whose HEAD is locked or held open can
 * stay on a name that is gone, and show no commits. That is put right before
 * this throws (mendRename). `at`: that worktree, and its project.
 */
export async function renameBranch(cwd: string, oldName: string, newName: string, at = { path: cwd, repoPath: cwd }): Promise<void> {
  try {
    await git(['branch', '-m', oldName, newName], cwd);
  } catch (e) {
    const name = await mendRename(at, oldName, newName).catch(() => oldName);
    if (name === null) throw new HalfRenamedError(newName, e);
    if (name === oldName) throw e;
  }
}

/** A rename that stopped half way and couldn't be put right yet: the commits
 *  are on `branch`, and the worktree is on the old name. */
export class HalfRenamedError extends Error {
  constructor(readonly branch: string, cause: unknown) {
    super(`Git renamed the branch to ${branch}, but couldn't tell its worktree`, { cause });
  }
}

/** Put right a rename from `oldName` to `newName` that stopped half way: back
 *  to the old name, or else the worktree onto the new one. The name both have
 *  by then, or null when neither could be done. */
export async function mendRename({ path: wtPath, repoPath }: { path: string; repoPath: string }, oldName: string, newName: string): Promise<string | null> {
  const there = async () => (await git(['for-each-ref', '--format=%(refname)', localRef(oldName), localRef(newName)], repoPath)).split(/\r?\n/);
  let refs = await there();
  const stopped = !refs.includes(localRef(oldName)) && refs.includes(localRef(newName));
  if (stopped) {
    // From the project folder, where the worktree's locked HEAD doesn't stop it.
    await git(['branch', '-m', newName, oldName], repoPath).catch(() => { /* looked at next */ });
    refs = await there();
  }
  const [name, other] = refs.includes(localRef(oldName)) || !stopped ? [oldName, newName] : [newName, oldName];
  if (await currentBranch(wtPath).catch(() => null) !== other || refs.includes(localRef(other))) return name;
  return git(['symbolic-ref', 'HEAD', localRef(name)], wtPath).then(() => name, () => null);
}

/** The name git's logs say `branch`, which is gone, was renamed to. Null when
 *  there is none, or more than one. */
export async function renamedTo(repoPath: string, branch: string): Promise<string | null> {
  const out = await git(['log', '-g', '--branches', '--fixed-strings', `--grep-reflog=renamed ${localRef(branch)} to `, '--format=%gD'], repoPath);
  const names = new Set(out.split(/\r?\n/).filter(Boolean).map((line) => line.replace(/@\{.*$/, '').replace(/^refs\/heads\//, '')));
  return names.size === 1 ? [...names][0] : null;
}

/** True when `refs/heads/<branch>` exists. Unlike branchExists, a tag or SHA
 *  with that name doesn't count. */
export async function localBranchExists(cwd: string, branch: string): Promise<boolean> {
  try {
    await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], cwd);
    return true;
  } catch {
    return false;
  }
}

/** The remote-tracking ref for `branch` (e.g. `origin/feat/x`), preferring
 *  origin when several remotes carry it. Null when no remote has it. */
export async function remoteTrackingRef(cwd: string, branch: string): Promise<string | null> {
  let remotes: string[] = [];
  try {
    remotes = (await git(['remote'], cwd)).split('\n').map((r) => r.trim()).filter(Boolean);
  } catch { /* no remotes */ }
  remotes.sort((a, b) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0));
  for (const remote of remotes) {
    try {
      await git(['show-ref', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], cwd);
      return `${remote}/${branch}`;
    } catch { /* not on this remote */ }
  }
  return null;
}

/** Branch name → checkout path for every worktree of the repo that has a
 *  branch checked out (the main checkout included). */
export async function worktreeBranches(repoPath: string): Promise<Map<string, string>> {
  return parseWorktreeBranches(await git(['worktree', 'list', '--porcelain'], repoPath));
}

/** Parse `git worktree list --porcelain`: blocks of `worktree <path>` then
 *  `HEAD <sha>` then `branch refs/heads/<name>` (or `detached`). */
export function parseWorktreeBranches(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  let wtPath: string | null = null;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('worktree ')) wtPath = trimmed.slice('worktree '.length);
    else if (trimmed.startsWith('branch refs/heads/') && wtPath) out.set(trimmed.slice('branch refs/heads/'.length), wtPath);
    else if (trimmed === '') wtPath = null;
  }
  return out;
}

/** Check out a branch in `cwd`. `create` makes a new branch at HEAD; `track`
 *  (a remote-tracking ref) makes a new local branch following it; otherwise
 *  `branch` must be an existing local branch. */
export async function checkoutBranch(
  cwd: string,
  branch: string,
  opts: { create?: boolean; track?: string } = {},
): Promise<void> {
  if (opts.create) await git(['checkout', '-b', branch], cwd);
  else if (opts.track) await git(['checkout', '-b', branch, '--track', opts.track], cwd);
  // The trailing `--` stops git reading the name as a file path.
  else await git(['checkout', branch, '--'], cwd);
}

/** What `git diff` (working tree against the index) gives a file in
 *  conflict: a combined diff, a column per side, or only this line when one
 *  side deleted it. */
const UNMERGED_DIFF = /^(diff --cc |\* Unmerged path )/;

/** Options for every diff the app draws or lists, so the user's git config
 *  can't change what comes out: colour codes, another diff program or a text
 *  conversion would leave nothing to draw, and an ignored submodule would be
 *  left out. */
export const DRAWN_DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--submodule=short', '--ignore-submodules=untracked'];

/** The arguments to diff one file, with `refs` saying what against what
 *  (`--cached` included). The names are taken as they are: git would read
 *  the brackets in `[id].tsx` as a pattern. `renamedFrom`: its old path,
 *  without which git shows a renamed file as entirely new. */
export function fileDiffArgs(refs: string[], relPath: string, renamedFrom?: string): string[] {
  // A file moved into a folder of its own name, or out of one: what else is
  // in the folder is no rename.
  if (renamedFrom && (isInside(relPath, renamedFrom) || isInside(renamedFrom, relPath))) {
    return ['diff', ...DRAWN_DIFF, '--diff-filter=R', ...refs, '--', literal(renamedFrom), literal(relPath)];
  }
  return ['diff', ...DRAWN_DIFF, ...refs, '--', ...(renamedFrom ? justThis(renamedFrom) : []), ...justThis(relPath)];
}

/**
 * Diff a single file. `staged` selects the index-vs-HEAD diff (`--cached`);
 * otherwise the working-tree-vs-index diff is returned. Returns the raw unified
 * patch (possibly empty, e.g. for an untracked file — see synthesizeUntrackedDiff),
 * or null when it's too large to show (gitPatch).
 */
export async function fileDiff(
  cwd: string,
  relPath: string,
  opts: { staged?: boolean; renamedFrom?: string } = {},
): Promise<string | null> {
  const patch = await gitPatch(fileDiffArgs(opts.staged ? ['--cached'] : [], relPath, opts.renamedFrom), cwd);
  // A file in conflict has a copy per side in the index rather than one to
  // diff against: show it as it is now, conflict markers and all, against
  // HEAD.
  if (!opts.staged && patch && UNMERGED_DIFF.test(patch)) return gitPatch(fileDiffArgs(['HEAD'], relPath), cwd);
  return patch;
}

/** Whether git tracks a path (it is in the index), unlike a new or ignored
 *  file. Throws when git can't say. */
export async function isTracked(cwd: string, relPath: string): Promise<boolean> {
  return (await git(['ls-files', '-z', '--', ...justThis(relPath)], cwd)) !== '';
}

/** Diff a single file from one commit or tree to another, or null when it's
 *  too large to show (gitPatch). */
export async function fileDiffBetween(cwd: string, from: string, to: string, relPath: string, renamedFrom?: string): Promise<string | null> {
  return gitPatch(fileDiffArgs([from, to], relPath, renamedFrom), cwd);
}

/** The tree git makes of merging two commits by itself, and the files in it
 *  that conflict. Null when it can't say: git before 2.38 can't merge
 *  without a checkout, and unrelated commits don't merge. */
export async function mergedByGit(cwd: string, ours: string, theirs: string): Promise<{ tree: string; conflicts: string[] } | null> {
  const { exitCode, stdout } = await runProcess('git', ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', ours, theirs], { cwd, reject: false });
  // Killed or never started, which says nothing of the merge.
  if (exitCode === undefined) throw new Error('git merge-tree did not finish');
  // 1 is a merge with conflicts.
  if (exitCode !== 0 && exitCode !== 1) return null;
  const [tree, ...conflicts] = stdout.split('\0').filter(Boolean);
  return COMMIT_ID.test(tree ?? '') ? { tree, conflicts } : null;
}

/**
 * Resolve the merge base between `tip` (HEAD) and `base`, from whichever of the local
 * branch and `origin/<base>` gives the newer one. A local base that is behind
 * origin (a new worktree starts from origin when the local branch can't be
 * fast-forwarded) would otherwise count the upstream commits the branch
 * started from as its own: in the branch diff, and in what a squash folds in.
 * When they have diverged, the local branch wins. A base that is neither (a
 * tag, a commit) is looked up as it is.
 *
 * `asPr`: as GitHub compares a pull request into `base`, with origin's copy
 * when there is one. A commit that is only on the local base is in the pull
 * request too.
 *
 * Null when there is no such base, or nothing in common with it. Any other
 * failure throws: it says nothing about the base.
 */
export async function resolveMergeBase(cwd: string, base: string, { asPr, ...opts }: Pick<GitOptions, 'timeout'> & { asPr?: boolean } = {}, tip = 'HEAD'): Promise<{ ref: string; mergeBase: string } | null> {
  if (!isRefArg(base)) return null;
  const local = localRef(base);
  const remote = `origin/${base}`;
  let best: { ref: string; mergeBase: string } | null = null;
  for (const ref of asPr ? [remote, local, base] : [local, remote, base]) {
    if (best && (asPr || ref === base)) break;
    const mergeBase = await mergeBaseOf(cwd, ref, tip, opts);
    if (!mergeBase) continue;
    if (!best || (mergeBase !== best.mergeBase && (await isAncestor(cwd, best.mergeBase, mergeBase, opts)))) best = { ref, mergeBase };
  }
  return best;
}

/** The merge base of two refs, or null when one of them doesn't exist or
 *  they have none. */
async function mergeBaseOf(cwd: string, ref: string, tip: string, opts?: Pick<GitOptions, 'timeout'>): Promise<string | null> {
  try {
    return (await git(['merge-base', ref, tip], cwd, opts)).trim() || null;
  } catch (e) {
    // 1 is git's answer for none in common. A ref it doesn't have is a fatal
    // error like any other, so ask about the ref.
    if ((e as { exitCode?: number }).exitCode === 1) return null;
    if (isSkipped(e)) throw e;
    for (const name of [ref, tip]) {
      if ((await gitExit(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], cwd, opts)).exitCode === 1) return null;
    }
    throw e;
  }
}

export async function isAncestor(cwd: string, ancestor: string, descendant: string, opts?: Pick<GitOptions, 'timeout'>): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', ancestor, descendant], cwd, opts);
    return true;
  } catch (e) {
    if ((e as { exitCode?: number }).exitCode === 1) return false;
    throw e;
  }
}

/**
 * The lines of a file as `rev` (a tree or commit, or '' for the index)
 * holds it, for expanding a diff's context. Null when it's over
 * MAX_TEXT_FILE_BYTES, where git is stopped before the rest is read, or
 * binary; throws when `rev` has no such file. Read as raw bytes, so the
 * limit and textLines treat it as they do the working-tree copy.
 */
export async function blobLines(cwd: string, rev: string, relPath: string): Promise<string[] | null> {
  // <rev>:<path> takes forward slashes only.
  const object = `${rev}:${relPath.replace(/\\/g, '/')}`;
  let stdout: Uint8Array;
  try {
    ({ stdout } = await runProcess('git', ['cat-file', 'blob', object], { cwd, encoding: 'buffer', stripFinalNewline: false, maxBuffer: MAX_TEXT_FILE_BYTES }));
  } catch (e) {
    if ((e as { isMaxBuffer?: unknown } | null)?.isMaxBuffer === true) return null;
    throw e;
  }
  return textLines(Buffer.from(stdout));
}

/** How many files git may refuse to read before hashWorkingFiles gives up:
 *  each one costs another git call. */
const MAX_UNREADABLE = 5;

/** Blob hashes of the working-tree content of `relPaths`, by path. Git stops
 *  at a file it can't read (deleted since, or locked): that one goes without
 *  a hash, and the rest are read on from there. Names git can't take a line
 *  each go without one too. */
export async function hashWorkingFiles(cwd: string, relPaths: string[], opts?: Pick<GitOptions, 'timeout'>): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  let left = relPaths.filter((p) => !/^"|[\r\n]/.test(p));
  for (let failures = 0; left.length > 0 && failures < MAX_UNREADABLE; failures++) {
    const result = await runProcess('git', ['hash-object', '--stdin-paths'], {
      cwd, input: left.join('\n') + '\n', reject: false, ...(opts?.timeout ? { timeout: opts.timeout } : {}),
    }).catch((e: unknown) => {
      // Stopped at the limit for background work.
      if ((e as { timedOut?: unknown } | null)?.timedOut === true) return null;
      throw e;
    });
    if (!result) break;
    const { stdout, failed, timedOut } = result;
    const read = parseHashObjectOutput(stdout, left);
    for (const [file, hash] of read) hashes.set(file, hash);
    if (!failed || timedOut) break;
    left = left.slice(read.size + 1);
  }
  return hashes;
}

/** Larger files aren't read whole to show in a diff or expand its context,
 *  and a larger patch isn't sent to the window. */
export const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024;

/** A patch to show, or tooLarge when it's too big to send to the window. */
export function patchResult(patch: string): FileDiffResult {
  const bytes = Buffer.byteLength(patch);
  return bytes > MAX_TEXT_FILE_BYTES ? { kind: 'tooLarge', bytes } : { kind: 'text', patch };
}

/**
 * `git <args>` for a patch to show in a diff, or null when it's too large.
 * Git is stopped once it has written more than `maxChars` characters, plus
 * the final newline, which is taken off here: execa would take the carriage
 * return of a CRLF file's last line with it. By default that's
 * MAX_TEXT_FILE_BYTES: a character is at least one byte, so the patch is
 * then over the limit and patchResult would turn it away. Reading on (execa
 * reads up to 100 MB, then fails, which showed as "No diff available")
 * would only move a patch that is thrown away into the main process.
 */
export async function gitPatch(args: string[], cwd: string, maxChars = MAX_TEXT_FILE_BYTES): Promise<string | null> {
  try {
    return (await git(args, cwd, { maxBuffer: maxChars + 1, stripFinalNewline: false })).replace(/\n$/, '');
  } catch (e) {
    if ((e as { isMaxBuffer?: unknown } | null)?.isMaxBuffer === true) return null;
    throw e;
  }
}

/** What a patch gitPatch stopped gives: too large, of unknown size. */
export function patchOverLimit(): FileDiffResult {
  return { kind: 'tooLarge', bytes: MAX_TEXT_FILE_BYTES, atLeast: true };
}

/** True when a git diff describes a binary change rather than a text patch. */
export function detectBinaryDiff(diffOutput: string): boolean {
  // At the start of a line: a text file's own lines come after a space, + or -.
  return /^(Binary files .* differ|GIT binary patch)$/m.test(diffOutput);
}

/** Image extensions previewed as before/after thumbnails. SVG is excluded — it diffs as XML text. */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);

/** Returns the lowercased image extension for a path, or null if it isn't a previewable image. */
export function imageExtFor(relPath: string): string | null {
  const m = relPath.match(/\.([A-Za-z0-9]+)$/);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return IMAGE_EXTS.has(ext) ? ext : null;
}

/** Whether a caller-supplied ref is safe as a positional git argument. A
 *  leading dash would be read as an option (`--output=<file>` makes
 *  `git log` write a file); real branch names can't start with one. */
export function isRefArg(ref: unknown): ref is string {
  return typeof ref === 'string' && ref.length > 0 && !ref.startsWith('-');
}

/** Tracked files plus untracked ones that aren't ignored (new files the
 *  agent hasn't added yet), as real paths. `-z` because without it git quotes
 *  any path with non-ASCII characters (`"caf\303\251.ts"`). */
export async function listProjectFiles(cwd: string): Promise<string[]> {
  const out = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], cwd);
  // A file in a merge conflict is listed once per stage.
  return [...new Set(out.split('\0').filter(Boolean))];
}

/** A relative path as git writes it: on Windows, path.relative gives
 *  backslashes. */
export const gitPath = (relPath: string) => (path.sep === '\\' ? relPath.replaceAll('\\', '/') : relPath);

/** A path for a pathspec, read as it is: `[id].tsx` or `*.ts` names that
 *  one file, never others it would match as a pattern. */
export const literal = (relPath: string) => `:(literal)${gitPath(relPath)}`;

export const changedSinceListed = (relPath: string) => `${relPath} has changed since the list was read. Check it and try again.`;

/** The same for a folder, which may come with a slash at its end. */
const plainPath = (relPath: string) => gitPath(relPath).replace(/\/+$/, '');

const SUBMODULE_MODE = '160000';

/** The mode the index has for exactly this path, or undefined for none. */
async function stagedMode(cwd: string, relPath: string): Promise<string | undefined> {
  const name = plainPath(relPath);
  const records = (await git(['ls-files', '--stage', '-z', '--', literal(name)], cwd)).split('\0');
  return records.find((r) => r.slice(r.indexOf('\t') + 1) === name)?.split(' ')[0];
}

const isFolder = (cwd: string, relPath: string): Promise<boolean> =>
  fs.lstat(path.join(cwd, relPath)).then((stat) => stat.isDirectory(), () => false);

/** Throw when the folder is a repository git has no submodule for. */
async function refuseOwnRepository(cwd: string, relPath: string): Promise<void> {
  if (!(await pathExists(path.join(cwd, relPath, '.git'))) || await stagedMode(cwd, relPath) === SUBMODULE_MODE) return;
  throw new Error(ownRepositoryReason(plainPath(relPath)));
}

/** `literal` takes the files in a folder of that name too, one that is now
 *  where the file was or the other way round: this is the file alone. */
const justThis = (relPath: string) => [literal(relPath), `:(exclude,glob)${gitPath(relPath).replace(/[[*?]/g, '[$&]')}/**`];

/** The folders a path is in, outermost first. */
const foldersOf = (relPath: string) => gitPath(relPath).split('/').slice(0, -1).map((_, i, names) => names.slice(0, i + 1).join('/'));

const isInside = (relPath: string, folder: string) => gitPath(relPath).startsWith(`${gitPath(folder)}/`);

/** Throw when files in a folder where `relPath` was are staged. Git can't have
 *  both staged, so it would drop those, and what is staged of them may be
 *  nowhere else. `but`: one that goes anyway. */
function refuseOverStaged(records: PorcelainRecord[], relPath: string, but?: string): void {
  const inside = records.find((r) => !' ?D'.includes(r.xy[0]) && isInside(r.path, relPath) && r.path !== (but && gitPath(but)));
  if (inside) throw new Error(`Git can't have both ${relPath} and ${inside.path} staged. Unstage ${inside.path} first, then try again.`);
}

/** The same for staging `relPath`, with a file staged where one of its folders
 *  goes as well. */
async function refuseToDropStaged(cwd: string, relPath: string): Promise<void> {
  const near = [...foldersOf(relPath), relPath].map(literal);
  const staged = (await git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=du', '-z', '--', ...near], cwd)).split('\0');
  const other = staged.find((file) => file && (isInside(file, relPath) || isInside(relPath, file)));
  if (other) throw new Error(`Git can't have both ${relPath} and ${other} staged. Unstage ${other} first, then try again.`);
}

/** Waits between tries at the index while another git has it locked. */
const INDEX_BUSY_DELAYS_MS = [100, 200, 400, 800, 1500];

/** git, for a command that stages or unstages: while another git has the index
 *  locked, as the agent's often do for a moment, this waits for it. Not for
 *  one that writes over files, which may be edited meanwhile. */
async function gitWrite(args: string[], cwd: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await git(args, cwd);
      return;
    } catch (e) {
      // The file's name: git's words around it can be translated.
      if (!/\bindex\.lock\b/.test(String((e as { stderr?: unknown } | null)?.stderr ?? ''))) throw e;
      if (attempt === INDEX_BUSY_DELAYS_MS.length) {
        throw new Error("Another git command is using this folder. Try again once it's done. If none is running, one was cut off and left the file index.lock in git's folder: delete it.", { cause: e });
      }
      await new Promise((r) => setTimeout(r, INDEX_BUSY_DELAYS_MS[attempt]));
    }
  }
}

/** What is on disk where git would write `rel` (with forward slashes): `rel`
 *  itself, or a file or link that is where one of its folders goes. Null
 *  when nothing is. */
export async function inTheWay(cwd: string, rel: string): Promise<{ path: string; folder: boolean } | null> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join('/');
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(path.join(cwd, at));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (!stat.isDirectory()) return { path: at, folder: false };
  }
  return { path: rel, folder: true };
}

/**
 * Throw away one file's changes, by git status as it is now. Untracked files,
 * files added with `git add -N`, and files staged as new or as a copy are
 * deleted, since they didn't exist before; a staged change is reset to HEAD
 * in both the index and the working tree; an unstaged change is reset to the
 * index. A file with a merge conflict is refused.
 *
 * A rename is undone: its old path comes back, from HEAD for a staged rename
 * or from the index for one in the worktree (`git add -N`), and then the new
 * path is deleted. `renamedFrom` is the old path the caller showed; if git
 * now says otherwise (an agent changed the index since), nothing is done.
 * Nor while anything is at the old path, which the restore would overwrite:
 * a new file there, a folder the file was moved into, or on Windows the file
 * itself, when only the letter case changed.
 *
 * A repository inside the project is refused too: it may have commits that
 * are nowhere else.
 *
 * A deleted file comes back under the same rule: not while anything is at
 * its path. `shownDeleted` says the caller showed it as deleted, so one
 * written again since isn't reset as if it were an edit. So do staged changes
 * to a file that is gone from its place.
 */
export async function revertFile(cwd: string, relPath: string, staged: boolean, renamedFrom?: string, shownDeleted = false): Promise<void> {
  // The whole tree: a rename only reads as one with both its paths in view.
  // And every untracked file, as the list shows them: git's default gives a
  // new folder as one entry, its files unnamed.
  const records = porcelainRecords(await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd));
  const own = records.filter((r) => r.path === gitPath(relPath));
  // One taken out of git but kept has two: staged as deleted, and new.
  const record = (!staged && own.find((r) => r.xy === '??')) || own[0];
  if (record && isConflictCode(record.xy)) {
    // Neither side is safe: checkout refuses an unmerged path, and rm would
    // delete a file both branches added, HEAD's copy included.
    throw new Error(`${relPath} has a merge conflict. Resolve it, or abort the merge, before reverting.`);
  }
  const code = record?.xy[staged ? 0 : 1];
  const renamedNow = code === 'R' ? record?.origPath : undefined;
  if (renamedNow !== (renamedFrom && gitPath(renamedFrom)) || (shownDeleted && code !== 'D')) {
    throw new Error(changedSinceListed(relPath));
  }
  if (code !== 'D' && await isFolder(cwd, relPath)) {
    await refuseOwnRepository(cwd, relPath);
    // Git would say it's done and change nothing, or fail on one just added.
    if (await stagedMode(cwd, relPath) === SUBMODULE_MODE) {
      throw new Error(`${plainPath(relPath)} is a submodule, a git repository of its own, so Revert leaves it alone. ${staged ? 'Unstage it instead, or undo' : 'Undo'} its changes in its own folder.`);
    }
  }
  if (staged && code !== 'D' && record?.xy[1] === 'D') {
    // Gone from its place. What is there now is no part of it, and git would
    // delete it to write the file, new and ignored files in a folder too.
    const taken = await inTheWay(cwd, gitPath(relPath));
    if (taken) {
      throw new Error(`Can't revert ${relPath} while a ${taken.folder ? 'folder' : 'file or link'} is at ${taken.path}. Move it, then try again, or unstage ${relPath} to keep what's there.`);
    }
  }
  if (renamedNow) {
    const taken = await inTheWay(cwd, renamedNow);
    if (taken) {
      throw new Error(renamedNow.toLowerCase() === relPath.toLowerCase()
        ? `Can't undo a rename that only changes letter case here. Use git mv in the terminal.`
        : `Can't undo the rename while something is at ${taken.path}. Move it, then try again.`);
    }
    if (staged) refuseOverStaged(records, renamedNow, relPath);
    await git(staged ? ['checkout', 'HEAD', '--', literal(renamedNow)] : ['checkout', '--', literal(renamedNow)], cwd);
    await git(['rm', '-f', '-q', '--', literal(relPath)], cwd);
  } else if (record?.xy === '??') {
    // Not recursive: git names each new file, so a folder came there since.
    await fs.rm(path.join(cwd, relPath), { force: true });
  } else if (code === 'A' || code === 'C') {
    // `git checkout HEAD -- <path>` fails here: the path isn't in HEAD. And
    // an add in the worktree column is a file added with `git add -N`
    // (" A", or "DA" after `git rm --cached`; " C" for one like another file,
    // with `status.renames=copies`), which has no content in the index, so
    // `git checkout -- <path>` would empty it.
    await git(['rm', '-f', '-q', '--', literal(relPath)], cwd);
  } else if (code === 'D') {
    // checkout makes room for the file: it would delete a folder now at its
    // path, or a file now where its folder was, untracked files and all.
    const taken = await inTheWay(cwd, gitPath(relPath));
    if (taken) {
      throw new Error(`Can't bring ${relPath} back while something is at ${taken.path}. Move it, then try again${staged ? `, or unstage the deletion to keep what's there` : ''}.`);
    }
    if (staged) refuseOverStaged(records, relPath);
    await git(['checkout', ...(staged ? ['HEAD'] : []), '--', literal(relPath)], cwd);
  } else if (staged) {
    await git(['checkout', 'HEAD', '--', literal(relPath)], cwd);
  } else {
    await git(['checkout', '--', literal(relPath)], cwd);
  }
}

/** Stage a single path (git add). A repository inside the project that git
 *  doesn't track is refused: git would stage it as a submodule no clone could
 *  get. */
export async function stageFile(cwd: string, relPath: string): Promise<void> {
  if (await isFolder(cwd, relPath)) {
    await refuseOwnRepository(cwd, relPath);
    const mode = await stagedMode(cwd, relPath);
    if (!mode) throw new Error(changedSinceListed(relPath));
    // Git stages the commit it is at, so nothing when that is the same.
    if (mode === SUBMODULE_MODE && (await gitExit(['diff', '--quiet', '--ignore-submodules=dirty', '--', literal(relPath)], cwd)).exitCode === 0) {
      throw new Error(`${plainPath(relPath)} is a submodule, and only files in it changed. Commit them in its own folder first, then stage it here.`);
    }
    // A new folder where the file was, whose files `git add` would take too.
    if (mode !== SUBMODULE_MODE) {
      await gitWrite(['update-index', '--force-remove', '--', gitPath(relPath)], cwd);
      return;
    }
  }
  // Staging a file in conflict is how git marks it resolved.
  // Checked at the same time: with many files to stage, each git counts.
  const [marked] = await Promise.all([hasLeftoverConflictMarkers(cwd, relPath), refuseToDropStaged(cwd, relPath)]);
  if (marked) {
    throw new Error(`${relPath} still has conflict markers. Edit them out, then mark it resolved.`);
  }
  if (await isBehindLink(cwd, relPath)) {
    await gitWrite(['update-index', '--force-remove', '--', gitPath(relPath)], cwd);
    return;
  }
  await gitWrite(['add', '--', literal(relPath)], cwd);
}

/** Whether a link, or a file, is where one of a deleted file's folders was.
 *  `git add` refuses a path past a link, even to stage that it's gone. Git is
 *  asked whether it is: it can read a Windows junction as a folder, with the
 *  file still there. */
async function isBehindLink(cwd: string, relPath: string): Promise<boolean> {
  const taken = await inTheWay(cwd, gitPath(relPath));
  if (!taken || taken.path === gitPath(relPath)) return false;
  return (await git(['diff', '--name-only', '--diff-filter=D', '-z', '--', ...justThis(relPath)], cwd)) !== '';
}

/** Whether a file in conflict still has the markers git wrote into it.
 *  `git diff --check` knows a .gitattributes conflict-marker-size too. A
 *  file not in conflict is never refused: its lines are its own. */
async function hasLeftoverConflictMarkers(cwd: string, relPath: string): Promise<boolean> {
  if (!(await git(['ls-files', '--unmerged', '-z', '--', ...justThis(relPath)], cwd))) return false;
  // It exits 2 for whitespace errors as well, so the lines are read.
  const { stdout } = await runProcess('git', ['diff', '--check', '--', literal(relPath)], { cwd, reject: false });
  if (/: leftover conflict marker$/m.test(stdout)) return true;
  // It says nothing of a file .gitattributes gives no diff (`*.lock -diff`),
  // which git still merges as text.
  if (!/^-\t-\t/m.test(await git(['diff', '--numstat', '--', literal(relPath)], cwd))) return false;
  const set = Number((await git(['check-attr', '-z', 'conflict-marker-size', '--', gitPath(relPath)], cwd)).split('\0')[2]);
  const size = Number.isInteger(set) && set > 0 ? set : 7;
  const isMarker = (line: string) => ['<', '>'].some((c) => line.startsWith(c.repeat(size)) && /^(\s|$)/.test(line.slice(size)));
  const lines = textLines(await fs.readFile(path.join(cwd, relPath)).catch(() => Buffer.alloc(0)));
  return !!lines?.some(isMarker);
}

/** Unstage a single path, leaving working-tree changes intact (git reset
 *  HEAD). A staged rename is unstaged whole: resetting only the new path
 *  would leave the old one's deletion staged, for the next commit to take. */
export async function unstageFile(cwd: string, relPath: string): Promise<void> {
  const records = porcelainRecords(await git(['status', '--porcelain=v1', '-z', '--untracked-files=no'], cwd));
  const record = records.find((r) => r.path === gitPath(relPath));
  if (record?.xy[0] === 'A' || record?.xy[0] === 'C') {
    // Not reset: where its name was a folder's, that unstages the files
    // deleted in it too.
    await gitWrite(['update-index', '--force-remove', '--', gitPath(relPath)], cwd);
    return;
  }
  const renamedFrom = record?.xy[0] === 'R' ? record.origPath : undefined;
  refuseOverStaged(records, renamedFrom ?? relPath, relPath);
  // Of two names where one is the other's folder, the old one back is enough:
  // the new one can't stay beside it.
  const paths = renamedFrom && (isInside(relPath, renamedFrom) || isInside(renamedFrom, relPath)) ? [renamedFrom] : [relPath, ...(renamedFrom ? [renamedFrom] : [])];
  await gitWrite(['reset', '-q', 'HEAD', '--', ...paths.map(literal)], cwd);
}

/** What is staged: a record per file with its old and new content's ids, to
 *  tell later whether anything else has been staged. Takes no lock, and reads
 *  the same whatever the user's git config. */
const STAGED = ['-c', 'diff.relative=false', 'diff', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', '--ignore-submodules=none'];

export function readStaged(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<string> {
  return git(STAGED, cwd, { ...opts, optionalLocks: false });
}

/** A record's path to the rest of it (`:oldmode newmode oldid newid status`). */
function rawRecords(raw: string): Map<string, string> {
  const parts = raw.split('\0');
  const records = new Map<string, string>();
  for (let i = 0; i + 1 < parts.length; i += 2) records.set(parts[i + 1], parts[i]);
  return records;
}

/** The first few of `files`, and how many more there are. */
function named(files: string[]): string {
  return `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
}

/** Why a commit was refused: how `now` differs from what the list showed. */
function stagedChanged(shown: string, now: string): string {
  const before = rawRecords(shown);
  const after = rawRecords(now);
  const names = (label: string, records: Map<string, string>, include: (file: string, record: string) => boolean) => {
    const files = [...records].filter(([file, record]) => include(file, record)).map(([file, record]) => (record.endsWith(' D') ? `${file} (deleted)` : file));
    return files.length > 0 ? ` ${label}: ${named(files)}.` : '';
  };
  return 'What is staged has changed since the list was read, so nothing was committed.'
    + names('Now staged too', after, (file) => !before.has(file))
    + names('No longer staged', before, (file) => !after.has(file))
    + names('Staged with other changes', after, (file, record) => before.has(file) && before.get(file) !== record)
    + ' Check the list, then commit again.';
}

/**
 * Commit exactly what the list showed as staged (`shown`, from readStaged).
 * When something else is staged by now, by the agent or another thread in the
 * folder, nothing is committed and the error says what changed. Rejects an
 * empty message.
 *
 * In a main checkout, then a plain `git commit`: a file something else stages
 * while a commit hook runs goes in too. Git gives hooks a relative path to
 * the index there, and one to a copy would name an index that isn't there in
 * any other repository a hook commits in, whose files that commit would drop.
 *
 * In a linked worktree, a submodule or one with its git dir elsewhere, git
 * gives hooks a full path, so a copy is checked and committed from, and what
 * something else stages meanwhile stays staged instead. What hooks stage in
 * the copy is staged after, whether or not the commit was made
 * (keepHookStaging).
 *
 * Returns what to tell the user when the commit was made but what is staged
 * couldn't be brought up to date.
 */
export async function commit(cwd: string, message: string, shown: string): Promise<string | undefined> {
  if (!message.trim()) throw new Error('Commit message cannot be empty');
  const gitDir = await worktreeGitDir(cwd);
  if (path.basename(gitDir) === '.git') {
    const now = await readStaged(cwd);
    if (now !== shown) throw new Error(stagedChanged(shown, now));
    await git(['commit', '-m', message], cwd);
    return undefined;
  }
  const index = path.join(gitDir, 'index');
  const copy = `${index}.grove-commit-${Date.now()}`;
  const env = { GIT_INDEX_FILE: gitPath(copy) };
  try {
    await withLockRetry(() => copyIndex(index, copy));
    const now = await gitEnv(STAGED, cwd, env);
    if (now !== shown) throw new Error(stagedChanged(shown, now));
    // Fails with conflicts left, and so does the commit, which says so better.
    const tree = (await gitEnv(['write-tree'], cwd, env).catch(() => '')).trim();
    try {
      await gitEnv(['commit', '-m', message], cwd, env);
    } catch (e) {
      const left = tree && await keepHookStaging(cwd, env, tree);
      if (left && e instanceof Error) e.message += `\nAlso, ${left}`;
      throw e;
    }
    // The commit is made: nothing after it may fail as if it wasn't.
    const left = tree && await keepHookStaging(cwd, env, tree);
    return left ? `The commit was made, but ${left}` : undefined;
  } finally {
    // One held open (a virus scanner, a program the hook left running) stays:
    // it is out of the way.
    for (const file of [copy, `${copy}.lock`]) await withLockRetry(() => fs.rm(file, { force: true })).catch(() => {});
  }
}

/** Stage in the real index what hooks staged or unstaged in the copy a commit
 *  was made from (`env`), as they would have without one. Without it, a
 *  formatter's fix would be staged as undone after the commit, or lost when
 *  the hook stops the commit for another try. `tree`: what was staged before.
 *  A file staged again meanwhile is left as it is. Returns what to say when
 *  it can't be done. */
async function keepHookStaging(cwd: string, env: Record<string, string>, tree: string): Promise<string | undefined> {
  let files: string[] = [];
  for (let attempt = 0; ; attempt++) {
    try {
      const changed = [...rawRecords(await gitEnv([...STAGED, tree], cwd, env))];
      if (changed.length === 0) return undefined;
      const stagedSince = rawRecords(await git([...STAGED, tree], cwd));
      // A conflict the hook ran into has no one version to stage.
      const entries = changed.filter(([file, record]) => !stagedSince.has(file) && !record.endsWith(' U'));
      files = entries.map(([file]) => file);
      await git(['update-index', '-z', '--index-info'], cwd, {
        input: entries.map(([file, record]) => {
          const [, mode, , id] = record.split(' ');
          return `${Number(mode) === 0 ? '0' : mode} ${id}\t${file}\0`;
        }).join(''),
      });
      return undefined;
    } catch {
      if (attempt < INDEX_BUSY_DELAYS_MS.length) {
        await new Promise((r) => setTimeout(r, INDEX_BUSY_DELAYS_MS[attempt]));
        continue;
      }
      if (files.length === 0) return "git couldn't update what is staged. If a commit hook changed files, stage them again before the next commit.";
      const [are, them] = files.length === 1 ? ['is', 'it'] : ['are', 'them'];
      return `git couldn't update what is staged: ${named(files)} ${are} still staged as before the commit hook changed ${them}. Stage ${them} again before the next commit.`;
    }
  }
}

/** A git command that origin answers and the user can stop (`signal`). In the
 *  agent host: a hook or a sign-in can keep it waiting for ever, which there
 *  holds no other git up, and at its time limit all of it is killed. In the
 *  git host only git itself would be, which on Windows is often a wrapper:
 *  the git it started would go on waiting, and hold the answer up. Nobody sees a terminal to answer in, but the windows
 *  git's credential manager and ssh ask in still show. */
export async function gitToOrigin(args: string[], cwd: string, opts?: Pick<AgentHostRunOptions, 'timeout' | 'signal' | 'keepLastChars'>): Promise<string> {
  const { stdout } = await runInAgentHost('git', args, { cwd, env: { GIT_TERMINAL_PROMPT: '0' }, ...opts }).catch(throwWithoutSignIns);
  return stdout;
}

/** Push the branch to the one of the same name on origin, and make that its
 *  upstream. The name is given for both sides: with only the local one,
 *  push.default=upstream sends it to the branch it tracks, which for one
 *  started from origin/main is main itself. `signal` stops it. */
export async function push(cwd: string, branch: string, signal?: AbortSignal): Promise<void> {
  try {
    await gitToOrigin(['push', '--set-upstream', 'origin', `${localRef(branch)}:${localRef(branch)}`], cwd, { signal, keepLastChars: 2 * MAX_PUSH_ERROR_CHARS });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new Error(pushErrorText(e), { cause: e });
  }
}

/** Read from origin where `branch` is after a push that was stopped, which
 *  may have got there. Asks for no sign-in: the push may have been stopped
 *  at that question. */
export async function fetchAfterStop(cwd: string, branch: string): Promise<void> {
  try {
    const ownSsh = (await gitExit(['config', '--get', 'core.sshCommand'], cwd)).exitCode === 0;
    await runUnattendedGit(['fetch', 'origin', localRef(branch)], {
      cwd, env: { ...unattendedEnv(process.env, ownSsh), GCM_INTERACTIVE: 'never' }, signal: AbortSignal.timeout(AFTER_STOP_MS),
    }).finished;
  } catch (e) {
    logger.info(`Could not read ${branch} from origin after its push was stopped:`, e);
  }
}

/** Whether the project was ever on a server, without asking one: 'no-remote'
 *  when it has none, 'empty' when nothing was pushed to or fetched from its
 *  origin yet. Undefined when it was, its remotes have other names, or
 *  there's no telling: a bare or mirror clone keeps no copies of origin's
 *  branches. */
export async function unpublished(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<GitSyncStatus['unpublished']> {
  if ((await git(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes'], cwd, opts)).trim()) return undefined;
  // Not `git remote`, which also lists one the user's own git settings only
  // say how to fetch from: one with no address is no remote.
  const set = await git(['config', '--get-regexp', '^remote\\.'], cwd, opts).catch((e: unknown) => {
    if ((e as { exitCode?: unknown } | null)?.exitCode === 1) return ''; // none
    throw e;
  });
  if (!/^remote\..+\.(?:push)?url /m.test(set)) return 'no-remote';
  return /^remote\.origin\.url /m.test(set) && /^remote\.origin\.fetch \+?refs\/heads\/.*:refs\/remotes\//m.test(set) ? 'empty' : undefined;
}

/** The worktree's own git dir, read from `.git` in `cwd`: a folder, or in a
 *  linked worktree a file naming its folder. Null when there's neither. */
export async function dotGitDir(cwd: string): Promise<string | null> {
  const dotGit = path.join(cwd, '.git');
  const stat = await fs.stat(dotGit).catch(() => null);
  if (stat?.isDirectory()) return dotGit;
  const pointer = stat?.isFile() ? (await fs.readFile(dotGit, 'utf8')).match(/^gitdir:\s*(.+?)\s*$/m) : null;
  return pointer ? path.resolve(cwd, pointer[1]) : null;
}

/** Where git keeps the state of a merge or rebase under way. From `.git`
 *  rather than asked of git, as the status asks on every refresh. */
export async function worktreeGitDir(cwd: string): Promise<string> {
  return (await dotGitDir(cwd)) ?? path.resolve(cwd, (await git(['rev-parse', '--git-dir'], cwd)).trim());
}

/**
 * A merge, rebase, cherry-pick or revert stopped part way in `cwd` (on
 * conflicts, or resolved and waiting to be finished), or null. No git call
 * when there is none; `git am` (rebase-apply/applying) isn't one of these.
 */
export async function gitOperation(cwd: string): Promise<GitOperation | null> {
  const gitDir = await worktreeGitDir(cwd);
  const [rebaseMerge, rebaseApply, mergeHead, cherryPickHead, revertHead, sequencerTodo] =
    ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer/todo'].map((f) => path.join(gitDir, f));
  const exists = (p: string) => fs.access(p).then(() => true, () => false);
  const read = (p: string) => fs.readFile(p, 'utf8').then((t) => t.trim(), () => '');

  // A rebase first: it can leave other heads behind while it runs.
  for (const [dir, stepFile, totalFile] of [[rebaseMerge, 'msgnum', 'end'], [rebaseApply, 'next', 'last']] as const) {
    if (!(await exists(dir)) || await exists(path.join(dir, 'applying'))) continue;
    const head = await read(path.join(dir, 'head-name'));
    const onto = await read(path.join(dir, 'onto'));
    const step = parseInt(await read(path.join(dir, stepFile)), 10);
    const total = parseInt(await read(path.join(dir, totalFile)), 10);
    return {
      kind: 'rebase',
      ...(head.startsWith('refs/heads/') ? { branch: head.slice('refs/heads/'.length) } : {}),
      ...(onto ? { incoming: await refName(cwd, onto) } : {}),
      ...(step > 0 && total > 0 ? { step, total } : {}),
    };
  }
  if (await exists(mergeHead)) {
    // Git's own message for the merge commit, without its # comments.
    const message = (await read(path.join(path.dirname(mergeHead), 'MERGE_MSG')))
      .split('\n').filter((l) => !l.startsWith('#')).join('\n').trim();
    const branch = await currentBranch(cwd);
    // "Merge branch 'main' into feat", or from git pull "Merge branch 'main'
    // of C:\Users\Jo Smith\up into feat". A branch's name may hold a quote.
    const named = message.split('\n', 1)[0].trim().match(/^Merge (?:remote-tracking )?branch '(.+?)'(?: of .+?)?(?: into .+)?$/)?.[1];
    return {
      kind: 'merge',
      incoming: named ?? (await read(mergeHead)).slice(0, 7),
      ...(branch ? { branch } : {}),
      ...(message ? { message } : {}),
    };
  }
  if (await exists(cherryPickHead)) return { kind: 'cherry-pick', commit: (await read(cherryPickHead)).slice(0, 7) };
  if (await exists(revertHead)) return { kind: 'revert', commit: (await read(revertHead)).slice(0, 7) };
  // Picking or reverting several commits, between two of them. HEAD has
  // moved since git's last step if a commit was made by hand; if not, git
  // never started the next one, which its --continue would pass over.
  const [command, next] = (await read(sequencerTodo)).split(/\s+/, 2);
  const kind = command === 'pick' ? 'cherry-pick' : command === 'revert' ? 'revert' : null;
  if (!kind) return null;
  const last = await read(path.join(gitDir, 'sequencer', 'abort-safety'));
  if (!last) return { kind };
  return last === (await git(['rev-parse', 'HEAD'], cwd)).trim() ? { kind, passesOver: next } : { kind, byHand: true };
}

/** When the operation under way in `cwd` started (ms since the epoch), or
 *  null when git's files for it don't say. Each is written once, as it
 *  starts, unlike CHERRY_PICK_HEAD, which is written again for each commit
 *  of several: only a pick of one, which has no sequencer, goes by it. */
export async function gitOperationStartedAt(cwd: string, kind: GitOperation['kind']): Promise<number | null> {
  const gitDir = await worktreeGitDir(cwd);
  const files = {
    rebase: ['rebase-merge/onto', 'rebase-apply/onto'],
    merge: ['MERGE_HEAD'],
    'cherry-pick': ['sequencer/head', 'CHERRY_PICK_HEAD'],
    revert: ['sequencer/head', 'REVERT_HEAD'],
  }[kind];
  for (const file of files) {
    const stat = await fs.stat(path.join(gitDir, file)).catch(() => null);
    if (stat) return stat.mtimeMs;
  }
  return null;
}

/** A branch's name for a commit (`main`, `origin/main`), or its short oid. */
async function refName(cwd: string, oid: string): Promise<string> {
  try {
    const name = (await git(['name-rev', '--name-only', '--no-undefined', '--refs=refs/heads/*', '--refs=refs/remotes/*', oid], cwd)).trim();
    return name.replace(/^remotes\//, '') || oid.slice(0, 7);
  } catch {
    return oid.slice(0, 7);
  }
}

/** How long fetchAfterStop may take: the user is waiting for the Stop. */
const AFTER_STOP_MS = 10_000;

/** The most characters a failed push shows of each of its two outputs. */
const MAX_PUSH_ERROR_CHARS = 4000;

/** What a failed push wrote. A pre-push hook's own words, such as the test
 *  that failed, are often on stdout, and come last in a long output. */
function pushErrorText(e: unknown): string {
  const { stdout, stderr, message } = (e ?? {}) as { stdout?: unknown; stderr?: unknown; message?: string };
  const end = (text: unknown) => {
    const said = typeof text === 'string' ? text.trim() : '';
    if (said.length <= MAX_PUSH_ERROR_CHARS) return said;
    const kept = said.slice(-MAX_PUSH_ERROR_CHARS);
    return `…\n${kept.slice(kept.indexOf('\n') + 1)}`;
  };
  return [end(stdout), end(stderr)].filter(Boolean).join('\n') || message || 'git push failed';
}

/** Origin refused the push because its branch has commits this one lacks.
 *  Git doesn't translate these. */
export const isPushRefused = (e: unknown): boolean => /^\s*! \[rejected\].*\((?:fetch first|non-fast-forward)\)\s*$/m.test((e as GitError | null)?.message ?? '');

/** git's own words from a failed call. */
function gitErrorText(e: unknown): string {
  // A rebase or pick that stops says why on stdout ("No changes - did you
  // forget to use 'git add'?"); newer git puts only its hints on stderr.
  const { stdout, stderr, message } = (e ?? {}) as { stdout?: unknown; stderr?: unknown; message?: string };
  const said = [stdout, stderr].map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean).join('\n');
  return (said || message || String(e)).slice(0, 1000);
}

/**
 * Continue a rebase, cherry-pick or revert whose conflicts are resolved,
 * keeping each commit's own message (no editor opens). Stopping again on
 * the next commit's conflicts isn't a failure: the status shows them. A
 * commit resolved to no change is dropped. A merge is finished with a
 * commit instead.
 */
export async function continueGitOperation(cwd: string, kind: GitOperation['kind']): Promise<void> {
  if (kind === 'merge') throw new Error('A merge is finished with a commit.');
  const op = await gitOperation(cwd);
  if (op?.kind !== kind) throw new Error(`There is no ${kind} to continue: it may have finished already.`);
  const [unmerged, unstaged, nothingStaged] = await Promise.all([
    hasUnmergedPaths(cwd),
    // 1 means changes; an error is left for git's own command to report.
    gitExit(['diff', '--quiet', '--ignore-submodules'], cwd).then((r) => r.exitCode === 1),
    gitExit(['diff', '--cached', '--quiet'], cwd).then((r) => r.exitCode === 0),
  ]);
  if (unmerged) throw new Error('Mark each conflict resolved first.');
  // git refuses with "You must edit all merge conflicts", which misleads.
  if (kind === 'rebase' && unstaged) {
    throw new Error("Stage or undo the changes that aren't staged first: git won't continue a rebase with them.");
  }
  // A pick resolved to no change: git won't make an empty commit, so drop it,
  // as a rebase does itself. Its --skip keeps unstaged changes. Between
  // picks (no commit stopped on) there is none to drop.
  const skip = kind !== 'rebase' && !!op.commit && nothingStaged;
  try {
    await gitEnv([kind, skip ? '--skip' : '--continue'], cwd, { GIT_EDITOR: 'true' });
  } catch (e) {
    // Conflicts now are the next commit's: it stopped again.
    if ((await gitOperation(cwd))?.kind === kind && await hasUnmergedPaths(cwd)) return;
    throw new Error(gitErrorText(e), { cause: e });
  }
}

const hasUnmergedPaths = async (cwd: string) => (await git(['ls-files', '--unmerged'], cwd)).trim() !== '';

/** Abort a merge, rebase, cherry-pick or revert: the branch goes back to how
 *  it was before it started. */
export async function abortGitOperation(cwd: string, kind: GitOperation['kind']): Promise<void> {
  const op = await gitOperation(cwd);
  if (op?.kind !== kind) throw new Error(`There is no ${kind} to abort: it may have finished already.`);
  // git's would only stop, warning "You seem to have moved HEAD", and not
  // fail. The strip offers no Abort then; this is for a stale one.
  if (op.byHand) throw new Error(`A commit was made by hand part way, so git won't take the branch back. Run git ${kind} --quit in the terminal to stop here.`);
  try {
    await git([kind, '--abort'], cwd);
  } catch (e) {
    throw new Error(gitErrorText(e), { cause: e });
  }
}

/** The branch HEAD points at, or null when detached. */
export async function currentBranch(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<string | null> {
  try {
    // In full, as the short form is "heads/<name>" when a tag has the name.
    // Not rev-parse, which fails on a branch with no commits yet.
    const ref = (await git(['symbolic-ref', '--quiet', 'HEAD'], cwd, opts)).trim();
    return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
  } catch (e) {
    if (noAnswer(e)) throw e;
    return null;
  }
}

/** Branches checked out in this checkout since `sinceMs` (epoch ms), most
 *  recent first, from the HEAD reflog. Each worktree keeps its own HEAD
 *  reflog, so this only sees switches made inside that worktree. Detached
 *  checkouts (SHAs) are skipped. */
export async function recentCheckouts(cwd: string, sinceMs: number): Promise<string[]> {
  try {
    const raw = await git(['reflog', 'show', '--date=unix', '--format=%gd%x09%gs', 'HEAD'], cwd);
    return parseCheckoutBranches(raw, sinceMs);
  } catch (e) {
    if (isSkipped(e)) throw e;
    return [];
  }
}

const REFLOG_CHECKOUT = /^HEAD@\{(\d+)\}\tcheckout: moving from (\S+) to (\S+)$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Parse `git reflog show --date=unix --format=%gd%x09%gs HEAD` output into
 *  the distinct branch names checked out at or after `sinceMs`, most recent
 *  first. Both sides of a checkout count: the "from" branch was checked out
 *  during the window too. */
export function parseCheckoutBranches(raw: string, sinceMs: number): string[] {
  const sinceSec = Math.floor(sinceMs / 1000);
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (name: string) => {
    if (name === 'HEAD' || FULL_SHA.test(name) || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  for (const line of raw.split('\n')) {
    const m = REFLOG_CHECKOUT.exec(line.trim());
    if (!m) continue;
    if (parseInt(m[1], 10) < sinceSec) continue;
    add(m[3]);
    add(m[2]);
  }
  return out;
}

/**
 * Where the branch stands against its copy on GitHub, without asking the
 * network: `behind` counts what the last fetch brought.
 *
 * The copy is the one the branch follows, or origin's branch of its name,
 * where Grove pushes: a branch pushed without -u follows nothing, or still
 * the one it was made from. `pr`, the PR of the branch, says where GitHub has
 * it now. That tells what is not pushed once the copy here was pruned (its
 * branch deleted after a merge), and that GitHub has commits never fetched.
 * One that is over says no more than where the branch was when it ended, and
 * so what was pushed since.
 *
 * Throws when git can't count: no answer isn't nothing to push.
 */
export async function syncStatus(cwd: string, { pr, ...opts }: Pick<GitOptions, 'timeout'> & { pr?: SyncPr } = {}): Promise<GitSyncStatus> {
  const current = pr ? await currentBranch(cwd, opts) : null;
  // Another branch is checked out: the PR says nothing of that one.
  if (current && current !== pr?.headRefName) pr = undefined;
  // With no branch checked out (an older commit is, or a rebase stopped part
  // way), HEAD isn't where the PR's branch is.
  const tip = pr ? localRef(pr.headRefName) : 'HEAD';
  const count = async (ref: string) => {
    const counts = await git(['rev-list', '--left-right', '--count', `${ref}...${tip}`], cwd, opts);
    const [behind, ahead] = counts.trim().split(/\s+/).map((n) => parseInt(n, 10));
    return { ahead: ahead || 0, behind: behind || 0 };
  };
  let copy = pr ? `${pr.headRefName}@{u}` : '@{u}';
  let upstream: string | null = null;
  try {
    upstream = (await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', copy], cwd, opts)).trim() || null;
  } catch (e) {
    // Skipped isn't "no upstream": the caller keeps the last answer.
    if (isSkipped(e)) throw e;
  }
  const onOrigin = upstream?.startsWith('origin/') === true;
  // A fork's PR has its branch there, whatever origin has of that name.
  if (pr?.fork && onOrigin) upstream = null;
  let position = upstream ? await count(copy) : { ahead: 0, behind: 0 };
  if (!pr?.fork && (!upstream || (onOrigin && position.ahead > 0))) {
    const branch = pr?.headRefName ?? await currentBranch(cwd, opts);
    const ref = `refs/remotes/origin/${branch}`;
    if (branch && upstream !== `origin/${branch}` && (await gitExit(['rev-parse', '--verify', '--quiet', ref], cwd, opts)).exitCode === 0) {
      copy = ref;
      upstream = `origin/${branch}`;
      position = await count(copy);
    }
  }
  if (!pr) {
    // A branch can follow a local one, which is no copy on a server.
    const never = upstream?.startsWith('origin/') ? undefined : await unpublished(cwd, opts).catch((e: unknown) => {
      if (isSkipped(e)) throw e;
      return undefined;
    });
    return never ? { upstream: null, ahead: 0, behind: 0, unpublished: never } : { upstream, ...position };
  }

  const { headSha } = pr;
  const fetched = async () => {
    const { exitCode, stderr } = await gitExit(['cat-file', '-e', headSha], cwd, opts);
    if (exitCode !== 0 && exitCode !== 1) throw new Error(stderr.trim() || 'git cat-file failed');
    return exitCode === 0;
  };
  const beyond = async (from: string, ...has: string[]) =>
    Number((await git(['rev-list', '--count', '--no-merges', '--ignore-missing', from, '--not', headSha, ...has], cwd, opts)).trim());
  /** Only commits made since the PR ended. */
  const made = pr.endedAt && `--since=${pr.endedAt}`;
  /** The copy has commits from after the PR's head, or may: that was never
   *  fetched. */
  let newer: boolean | 'maybe' = false;
  // One it follows by another name is the branch it was made from.
  if (!upstream?.endsWith(`/${pr.headRefName}`)) {
    if (!(await fetched())) {
      if (!pr.over) return { upstream: null, ahead: 0, behind: 0, unfetched: true };
      // Where the PR left off isn't here to count from: what was committed
      // since it ended is new, and whether anything older is in it is unknown.
      const left = await beyond(tip, '--remotes=origin');
      const ahead = left > 0 && made ? await beyond(tip, '--remotes=origin', made) : 0;
      return { upstream: null, ahead, behind: 0, ...(left > 0 && ahead === 0 ? { uncounted: true } : {}) };
    }
    copy = headSha;
    upstream = null;
    position = await count(copy);
  } else {
    // 0: the PR's head has all the copy has, so it is where GitHub is. 1: the
    // copy is newer, as after a push GitHub hasn't put on the PR yet.
    const { exitCode, stderr } = await gitExit(['merge-base', '--is-ancestor', copy, headSha], cwd, opts);
    if (exitCode === 0) position = await count(headSha);
    else if (exitCode === 1) newer = true;
    else if (await fetched()) throw new Error(stderr.trim() || 'git merge-base failed');
    else if (!pr.over) return { upstream, ...position, unfetched: true };
    else newer = 'maybe';
  }
  // The base's own commits, brought in since the merge, are no new work.
  if (pr.mergedInto && position.ahead > 0) position.ahead = await beyond(tip, copy, `refs/remotes/origin/${pr.mergedInto}`);
  // What was merged is in the base, and a branch that is gone has nothing to
  // give: only what was pushed since is there to pull.
  if (position.behind > 0 && (pr.mergedInto || (pr.over && !upstream))) position.behind = newer === true ? await beyond(copy, tip) : 0;
  // Pushed since the merge: in the copy, and in neither the PR nor its base.
  const sinceMerge = pr.mergedInto && upstream && (newer === true || (newer && made))
    ? await beyond(copy, `refs/remotes/origin/${pr.mergedInto}`, ...(newer === 'maybe' && made ? [made] : []))
    : 0;
  return { upstream, ...position, ...(sinceMerge > 0 ? { sinceMerge } : {}) };
}

/** branchCommits found neither <base> nor origin/<base> in a repository git
 *  could read: the base setting names a branch the project doesn't have. */
export class MissingBaseError extends Error {
  constructor(readonly base: string) {
    super(`No branch named ${base}`);
  }
}

/** Commits on HEAD that aren't on the base branch, newest first. The base
 *  is the local branch or origin/<base>, whichever is further ahead. Throws
 *  when neither resolves or git fails: an empty list means there are none,
 *  not that they couldn't be listed. A base the repository doesn't have
 *  throws MissingBaseError, so the caller can say why.
 *
 *  `merged` are the head commits of the branch's merged PRs: what they hold
 *  is left out, as a squash merge puts it on the base as another commit.
 *
 *  `branch` is the one the checkout belongs to: with HEAD detached (an older
 *  commit checked out, a bisect), its commits are listed and not HEAD's,
 *  which could hold none of them.
 *
 *  `asPr`: the commits a pull request into `base` holds (resolveMergeBase). */
export async function branchCommits(cwd: string, base: string, { merged = [], branch, asPr, ...opts }: Pick<GitOptions, 'timeout'> & { merged?: string[]; branch?: string; asPr?: boolean } = {}): Promise<BranchCommit[]> {
  if (!isRefArg(base)) throw new Error('Not a branch name');
  // The local base or origin/<base>, whichever is further ahead (see resolveMergeBase).
  let tip = 'HEAD';
  if (branch && (await currentBranch(cwd, opts)) === null) {
    const { exitCode } = await gitExit(['rev-parse', '--verify', '--quiet', `${localRef(branch)}^{commit}`], cwd, opts);
    if (exitCode === 0) tip = localRef(branch);
  }
  const resolved = await resolveMergeBase(cwd, base, { ...opts, asPr }, tip);
  if (!resolved) {
    // rev-parse exits 1 for a ref the repository doesn't have; 128 (or no
    // exit code) means git couldn't read the repository at all.
    const checks = await Promise.all([base, `origin/${base}`].map((ref) => gitExit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd, opts)));
    if (checks.every((c) => c.exitCode === 1)) throw new MissingBaseError(base);
    throw new Error(`No merge base with ${base}`);
  }
  // One the repository doesn't have (its last commits were made on GitHub)
  // would fail the log. Without it more is listed, never less.
  const held = await Promise.all(merged.filter((sha) => COMMIT_ID.test(sha)).map(async (sha) =>
    (await gitExit(['cat-file', '-e', `${sha}^{commit}`], cwd, opts)).exitCode === 0 ? [`^${sha}`] : []));
  return parseBranchCommits(await git([...LOG, '--format=%s%x1f%b%x1e', `${resolved.ref}..${tip}`, ...held.flat()], cwd, opts));
}

/** How many commits HEAD has that no branch or tag does, pushed ones
 *  included: made with HEAD detached, they go when the worktree does, even
 *  with its branch kept. 0 on a branch, or before the first commit. Throws
 *  when they can't be counted. */
export async function looseCommits(cwd: string, opts?: Pick<GitOptions, 'timeout'>): Promise<number> {
  try {
    return Number((await git(['rev-list', '--count', 'HEAD', '--not', '--branches', '--tags', '--remotes'], cwd, opts)).trim());
  } catch (e) {
    if ((await gitExit(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd, opts)).exitCode === 1) return 0;
    throw e;
  }
}

/** A full commit id, SHA-1 or SHA-256. */
export const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function parseBranchCommits(raw: string): BranchCommit[] {
  return raw
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const sep = chunk.indexOf('\x1f');
      if (sep === -1) return { subject: chunk.trim(), body: '' };
      return { subject: chunk.slice(0, sep).trim(), body: chunk.slice(sep + 1).trim() };
    });
}

/** MIME type for an image extension (for building data URLs); octet-stream when unknown. */
export function mimeForImageExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'bmp': return 'image/bmp';
    case 'ico': return 'image/x-icon';
    case 'avif': return 'image/avif';
    default: return 'application/octet-stream';
  }
}

/** Larger images aren't sent to the window. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** An image's content as `rev` (a tree or commit, or '' for the index) holds
 *  it, or null when it has no such file. Through git's filters, so one kept
 *  in Git LFS is the image and not its pointer. */
export async function imageAt(cwd: string, rev: string, relPath: string): Promise<Buffer | null> {
  const object = `${rev}:${gitPath(relPath)}`;
  try {
    const { stdout } = await runProcess('git', ['cat-file', '--filters', object], { cwd, encoding: 'buffer', stripFinalNewline: false, maxBuffer: MAX_IMAGE_BYTES });
    return Buffer.from(stdout);
  } catch (e) {
    if (isSkipped(e) || (e as { isMaxBuffer?: unknown }).isMaxBuffer === true) throw e;
    if ((await gitExit(['rev-parse', '--verify', '--quiet', object], cwd)).exitCode === 1) return null;
    throw e;
  }
}

/** An image before and after a change, to show side by side: null on the
 *  side that doesn't have it. */
export async function imageDiff(relPath: string, before: Promise<Buffer | null>, after: Promise<Buffer | null>): Promise<FileDiffResult> {
  const mime = mimeForImageExt(imageExtFor(relPath) ?? '');
  try {
    const sides = await Promise.all([before, after]);
    const bytes = Math.max(...sides.map((side) => side?.length ?? 0));
    if (bytes > MAX_IMAGE_BYTES) return { kind: 'tooLarge', bytes };
    const [from, to] = sides.map((side) => side && `data:${mime};base64,${side.toString('base64')}`);
    // Empty before: a new file added with `git add -N`, which has no content in the index.
    return { kind: 'image', before: sides[0]?.length ? from : null, after: to };
  } catch (e) {
    if ((e as { isMaxBuffer?: unknown } | null)?.isMaxBuffer === true) return { kind: 'tooLarge', bytes: MAX_IMAGE_BYTES, atLeast: true };
    throw e;
  }
}

/** Heuristic: a file is binary if a NUL byte appears in its leading bytes. */
export function looksBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8000);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/** A text file's lines, or null when it looks binary. A final newline ends
 *  the last line rather than starting another. */
export function textLines(buf: Buffer): string[] | null {
  if (looksBinary(buf)) return null;
  const lines = buf.toString('utf-8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Build an all-add unified diff for an untracked file from its content. */
export function synthesizeUntrackedDiff(relPath: string, content: string): string {
  const lines = content.split('\n');
  // A final newline ends the last line rather than starting another (as git counts)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  // An empty file has no lines to show, as in git's diff of one
  if (lines.length === 0) return '';
  const posix = relPath.replace(/\\/g, '/');
  const header = `--- /dev/null\n+++ b/${posix}\n@@ -0,0 +1,${lines.length} @@\n`;
  return header + lines.map(l => `+${l}`).join('\n');
}

/** Read the user's effective git identity. Null unless both user.name and
 *  user.email are set, so callers never commit under a made-up author. */
export async function getGitIdentity(cwd: string): Promise<{ name: string; email: string } | null> {
  let name = '';
  let email = '';
  try {
    name = (await git(['config', 'user.name'], cwd)).trim();
  } catch { /* not set */ }
  try {
    email = (await git(['config', 'user.email'], cwd)).trim();
  } catch { /* not set */ }
  return name && email ? { name, email } : null;
}
