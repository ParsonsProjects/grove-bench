import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { git, gitExit, gitEnv, gitToOrigin, worktreeGitDir, excludeFromGit, FETCH_TIMEOUT_MS, isGitRepo, isRepoGone, renameBranch as gitRenameBranch, mendRename, renamedTo, HalfRenamedError, branchHasRemote, validateBranchName, branchExists, getDefaultBranch, currentBranch, localBranchExists, remoteTrackingRef, isWorkingTreeClean, worktreeBranches, checkoutBranch, branchRef, localRef, gitOperation } from './git.js';
import { logger } from './logger.js';
import { removeDirectory, pathExists, readFileWithRetry, writeFileAtomic } from './fs-utils.js';
import { removeTree } from './remove-tree.js';
import type { BranchSwitchResult, BranchSyncResult, PrUpdateResult, ConversationGoal, ConversationGoalSource, KeptBranch, LinkedCheckout, PermissionMode, ThreadContextUsage, TrashedThread, WorktreeConfig, WorktreeInfo } from '../shared/types.js';
import { isPermissionMode, TRASH_RETENTION_MS } from '../shared/types.js';
import { loadTrashedThreads, updateTrashedThreads } from './app-state.js';
import { parseCheckoutId } from '../shared/checkout-id.js';
import { adapterRegistry } from './adapters/index.js';
import type { AutoNameDecision, DisplayNameSource, DisplayNameState } from './session-auto-name.js';
import type { SavedThreadLimits } from './session-limits.js';
import { parseContextUsage } from './session-context-usage.js';
import { getSettings } from './settings.js';
import { chosenBaseBranch, projectSettings } from '../shared/project-settings.js';
import { DEFAULT_COPY_PATTERNS, matchCopyFiles, MAX_COPIED_FILES } from './copy-files.js';
import { leadsOutOf } from './real-folders.js';
import { isPathInside } from './agent-utils.js';
import { worktreeFolderError } from '../shared/worktree-folder.js';
import { projectName } from '../shared/project-name.js';
import { threadProjects } from './linked-projects.js';
import { tempBranchName } from '../shared/temp-branch.js';

const CONFIG_FILE = 'config.json';
const MANIFEST_FILE = 'manifest.json';
/** Each project's own npm cache, from before installs used the user's
 *  cache (deps-install.ts). The sweep deletes it. */
const LEGACY_NPM_CACHE_DIR = '.npm-cache';
/** Where the sweep moves worktree folders it can't account for. */
const TRASH_DIR = '.trash';
/** A name moveToTrash gives: when it moved the folder, its project's hash,
 *  its id. Nothing else in a trash is purged: Settings > Git's folder is
 *  the user's, and may hold a .trash of its own. */
const TRASH_NAME = /^(\d+)-[0-9a-f]{8}-./;
/** Where remove() moves a thread's worktree folder while its files are
 *  deleted in the background: in the folder that holds the worktree, so the
 *  move is a rename on the same drive. Unlike the trash, nothing here is
 *  kept: the user asked for it to go. The manifest records each folder
 *  (removingPath) until it is gone, so the sweep finishes a delete that a
 *  quit cut short. */
const REMOVING_DIR = '.removing';
/** How old a folder in REMOVING_DIR with no manifest entry must be before
 *  the sweep deletes it (purgeRemoving): younger, a remove() may still be
 *  about to record it. */
const REMOVING_GRACE_MS = 10 * 60_000;
/** The name moveAside gives: the worktree's id, `~`, and when it was moved
 *  (milliseconds, base 36). No longer than the `<hash>/<id>` it replaces,
 *  so a deep node_modules path stays about as far from Windows' 260
 *  characters as it was. */
const REMOVING_NAME = /^[0-9A-Za-z_-]{1,64}~([0-9a-z]{8,9})$/;
/** Earliest time a REMOVING_NAME can carry (the year this was written): an
 *  earlier one isn't Grove's. */
const REMOVING_EPOCH_MS = Date.UTC(2026, 0, 1);

function removingName(id: string, now: number): string {
  return `${id}~${now.toString(36)}`;
}

/** When a REMOVING_NAME was given; null for any other name, or a time that
 *  can't be one (before REMOVING_EPOCH_MS, or after `now`). */
function removingNameTime(name: string, now: number): number | null {
  const match = REMOVING_NAME.exec(name);
  if (!match) return null;
  const at = parseInt(match[1], 36);
  return at >= REMOVING_EPOCH_MS && at <= now ? at : null;
}

/** Delete a folder if it is empty; anything else (not empty, not there,
 *  in use) leaves it. */
async function removeIfEmpty(dir: string): Promise<void> {
  try {
    await fs.rmdir(dir);
  } catch { /* not empty, or gone */ }
}

/** Entries written before the agent was recorded all ran Claude Code. */
const LEGACY_AGENT_TYPE = 'claude-code';

function agentTypeOf(entry: ManifestEntry): string {
  return entry.adapterType ?? LEGACY_AGENT_TYPE;
}

/** A dollar figure or count read back from the manifest, which is plain
 *  JSON: a finite number, not below 0. */
function isUsd(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** A session of the agent's to go back to, up to one of its messages. */
export interface RewoundSession {
  sessionId: string;
  at: string;
}

/** What nameLinks did: the linked projects put on a branch, and those that
 *  keep the placeholder, each with why. `commitsOn`: git renamed its branch to
 *  that, but couldn't tell the worktree, which shows no commits meanwhile. */
export interface LinksNamed {
  named: LinkedCheckout[];
  left: ({ link: LinkedCheckout } & ({ why: string; commitsOn?: undefined } | { commitsOn: string; why?: undefined }))[];
}

interface ManifestEntry {
  repoPath: string;
  branch: string;
  createdAt: number;
  lastActiveAt?: number;
  providerSessionId?: string;
  /** Rewound, with no prompt sent since: the session to go back to and the
   *  point to cut it at. Beside an empty providerSessionId, as resuming that
   *  session whole would bring the rewound messages back. */
  rewound?: RewoundSession;
  /** @deprecated Use providerSessionId — kept for migration from older manifests. */
  claudeSessionId?: string;
  /** Last model the session ran with, so it can be restored after app restart. */
  model?: string;
  /** The permission mode the session is in, restored with its model. */
  permissionMode?: PermissionMode;
  /** Adapter id of the agent the session runs. Absent on entries written
   *  before this was recorded, which were all Claude Code. */
  adapterType?: string;
  direct?: boolean;
  /** Direct conversation in a folder that isn't a git repository. */
  noGit?: boolean;
  /** Explicit checkout path: for worktrees made outside the app's data
   *  folder (Settings > Git's worktree folder), and for older sessions that
   *  share another session's worktree (attached sessions). Absent for normal
   *  direct (repoPath) and worktree (worktreeRoot/hash/id) sessions, whose
   *  paths are derived. */
  path?: string;
  /** User-assigned or auto-generated display name, persisted across restart. */
  displayName?: string;
  /** Who set displayName. Auto-naming never replaces a 'user' name. Absent
   *  on entries saved before this was tracked (see decideAutoName). */
  displayNameSource?: DisplayNameSource;
  /** What the thread has spent over its life, as its agent estimated it,
   *  and how far the user let it go past its spend limit (session-limits.ts,
   *  SavedThreadLimits). Kept here because a rewind or /clear rewrites the
   *  event log they would otherwise be rebuilt from. */
  threadSpendUsd?: number;
  threadAllowanceUsd?: number;
  threadAllowedAt?: number;
  /** Tokens over the thread's life, kept with its spend. */
  threadInputTokens?: number;
  threadOutputTokens?: number;
  /** How full the context was at the thread's latest reply, for its context
   *  meter when it is opened again (session-context-usage.ts). */
  contextUsage?: ThreadContextUsage;
  /** Which of the project's conventions its agent was last told in its
   *  conversation (memory.conventionsDigest). */
  toldConventions?: string;
  /** What its agent is still to be told of projects linked or unlinked
   *  (linkChangeNote), ahead of the thread's next message. */
  linkNote?: string;
  /** Folders of the projects the user said the thread is not to work in
   *  (session-project-links.ts), which its history loses to a rewind or
   *  a /clear. */
  refusedProjects?: string[];
  /** What is being set up now: the thread's own worktree as '', other
   *  projects by folder (by name before). Still there when the thread is next opened: a crash
   *  cut it off. */
  settingUp?: string[];
  /** One-line goal pinned at the top of the Thread tab (see session-goal). */
  goal?: string;
  /** Who wrote the goal. Absent until one is generated or typed, which is
   *  what lets the automatic one run only once. */
  goalSource?: ConversationGoalSource;
  /** The goal bar was closed for this conversation. */
  goalHidden?: boolean;
  /** The session was destroyed but its directory could not be deleted (Windows
   *  file locks). The entry is hidden from listings and the background sweep
   *  retries the deletion as a known item instead of finding an orphan dir. */
  pendingRemoval?: boolean;
  /** Whether the deferred removal should also delete the branch. */
  pendingBranchDelete?: boolean;
  /** Then, the commits remove() was told pull requests merged. */
  mergedHeads?: string[];
  /** Where remove() moved the worktree folder to be deleted in the
   *  background (under REMOVING_DIR). Set with pendingRemoval: git has
   *  already forgotten the worktree, and the entry goes once this is deleted. */
  removingPath?: string;
  /** Branches Grove created for this conversation: its own branch, and any
   *  created from the branch picker. Only these may be force-deleted on
   *  removal; a branch the conversation merely switched onto may hold work
   *  that exists nowhere else. Absent on entries written before this was
   *  recorded, which get the safe delete only. */
  createdBranches?: string[];
  /** Other projects' worktrees the thread also works in
   *  (docs/linked-projects-plan.md). */
  linked?: ManifestLink[];
}

/** A linked project's worktree as the manifest keeps it: the
 *  LinkedCheckout, and what removing it needs. */
interface ManifestLink extends LinkedCheckout {
  linkedAt: number;
  /** Grove made the branch for the link, so "Also delete the branch" may
   *  force-delete it. */
  createdBranch?: boolean;
  /** The branch Grove made for the link, once the worktree has left it. */
  madeBranch?: string;
  /** Git is making this worktree, or Grove Bench stopped while it was: the
   *  thread doesn't work there yet (clearHalfMadeLinks). */
  making?: boolean;
  /** Removing the thread couldn't delete this worktree yet (a file held
   *  open): the sweep retries, as git keeps its branch checked out until the
   *  worktree is forgotten. */
  pendingRemoval?: boolean;
  /** Whether that retry also deletes the branch. */
  pendingBranchDelete?: boolean;
  /** The branch it was on when removing it began, as the delete dialog
   *  checked. Absent when git couldn't read the worktree then: a retry
   *  force-deletes nothing, even if the worktree can be read by now. */
  removingBranch?: string;
}

/** A thread's linked projects, as WorktreeInfo carries them: those not
 *  being made or removed. */
function linksOf(entry: Readonly<ManifestEntry>): { linked?: LinkedCheckout[] } {
  const live = (entry.linked ?? []).filter((l) => !l.pendingRemoval && !l.making);
  return live.length > 0 ? { linked: live.map((l) => ({ repoPath: l.repoPath, path: l.path, branch: l.branch })) } : {};
}

type Manifest = Record<string, ManifestEntry>;
/** The manifest as reads get it: changes go through withManifest. */
type ReadonlyManifest = Readonly<Record<string, Readonly<ManifestEntry>>>;

function goalOf(entry: ManifestEntry): ConversationGoal {
  return { text: entry.goal || null, source: entry.goalSource ?? null, hidden: !!entry.goalHidden };
}

/** A path in comparable form: separators normalised and, on Windows, case
 *  folded. git prints worktree paths with forward slashes, and may not use
 *  the same letter case as the path Grove gave it. */
function pathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** The worktrees `git worktree list --porcelain` printed: each one's block of
 *  lines, by its path as pathKey gives it. */
function parseWorktreeList(output: string): Map<string, string> {
  const listed = new Map<string, string>();
  for (const block of output.split('\n\n')) {
    const line = block.split('\n').find((l) => l.startsWith('worktree '));
    if (line) listed.set(pathKey(line.slice('worktree '.length)), block);
  }
  return listed;
}

/** The path git gives the worktree of a parseWorktreeList block. */
function listedPath(block: string): string {
  const line = block.split('\n').find((l) => l.startsWith('worktree ')) ?? '';
  return line.slice('worktree '.length);
}

/** The real path of `p`, or of where it was when it is gone. */
async function realPathOf(p: string): Promise<string> {
  try {
    return await fs.realpath(p);
  } catch (e) {
    const parent = path.dirname(p);
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return parent === p ? p : path.join(await realPathOf(parent), path.basename(p));
  }
}

/**
 * What `listed` has for the worktree at `wtPath`: undefined when git doesn't
 * list it. Git records a worktree under its real path, and Grove by the way
 * it got there (an app data folder that is a junction), so when the paths
 * differ, their real ones are compared. Throws when the folder's real path
 * can't be read, which says nothing about whether git lists it.
 */
async function findListed(listed: ReadonlyMap<string, string>, wtPath: string): Promise<string | undefined> {
  const block = listed.get(pathKey(wtPath));
  if (block !== undefined) return block;
  const real = pathKey(await realPathOf(wtPath));
  if (listed.has(real)) return listed.get(real);
  // The path git recorded can lead elsewhere since, too.
  for (const [recorded, other] of listed) {
    const now = await realPathOf(recorded).catch(() => null);
    if (now !== null && pathKey(now) === real) return other;
  }
  return undefined;
}

/** What a failed git command printed, without its progress lines. */
export function gitOutput(e: unknown): string {
  const err = e as { stderr?: string; message?: string } | null;
  const lines = (err?.stderr || err?.message || String(e)).split(/\r?\n/);
  return lines.filter((l) => !/^(Preparing worktree|HEAD is now at|Switched to) /.test(l)).join('\n').trim().slice(0, 500);
}

/** Whether the checkout at `cwd` is on `branch`. */
async function isOnBranch(cwd: string, branch: string): Promise<boolean> {
  return git(['symbolic-ref', '--quiet', 'HEAD'], cwd).then((ref) => ref.trim() === `refs/heads/${branch}`, () => false);
}

/**
 * The end of `git worktree add` that checks out `branch`, which exists, at
 * `wtPath`. One only a remote has gets a local branch that tracks it, as git
 * does itself, but not when a tag has the name: it checks the tag out then,
 * on no branch. A name that is only a tag's is refused.
 */
async function existingBranchArgs(repoPath: string, wtPath: string, branch: string, isLocal: boolean): Promise<string[]> {
  if (isLocal) return [wtPath, branch];
  const remote = await remoteTrackingRef(repoPath, branch);
  if (!remote) throw new Error(`Branch "${branch}" does not exist`);
  return ['--track', '-b', branch, wtPath, `refs/remotes/${remote}`];
}

/**
 * `git worktree add`, putting a worktree on `branch` at `wtPath`: a branch
 * that exists (`useExisting`), or a new one from `startPoint` (default HEAD).
 *
 * Git runs the project's post-checkout hook last, once the worktree is made,
 * and exits with the hook's status. So a hook that fails (Git LFS's, say,
 * with LFS not installed) looks like a failed `worktree add`, but the
 * worktree is there and complete: what the hook printed is returned, for the
 * thread to show, or undefined when nothing failed. When git itself fails it
 * deletes the worktree but not the branch it made for it, so that goes here,
 * and this throws.
 */
async function addWorktree(
  repoPath: string, wtPath: string, branch: string,
  opts: { useExisting?: boolean; startPoint?: string; lock: string[] },
): Promise<string | undefined> {
  // A folder already there makes git refuse, and isn't one it made now.
  const [wasThere, hadBranch] = await Promise.all([pathExists(wtPath), localBranchExists(repoPath, branch)]);
  const args = [...opts.lock, ...(opts.useExisting
    ? await existingBranchArgs(repoPath, wtPath, branch, hadBranch)
    : ['-b', branch, wtPath, ...(opts.startPoint ? [opts.startPoint] : [])])];
  try {
    await git(['worktree', 'add', ...args], repoPath);
    return undefined;
  } catch (e) {
    // No exit code: git was killed, or never ran.
    if (wasThere || typeof (e as { exitCode?: unknown } | null)?.exitCode !== 'number') throw e;
    // Its own .git file, so a project folder around it isn't what answers.
    // Git writes the index last: a checkout cut short doesn't match HEAD.
    const complete = (await pathExists(path.join(wtPath, '.git')))
      && (await isOnBranch(wtPath, branch))
      && (await git(['diff', '--cached', '--quiet'], wtPath).then(() => true, () => false));
    if (!complete) {
      // Git won't delete one a worktree is on, such as another thread's made
      // since the check above.
      if (!hadBranch) await git(['branch', '-D', branch], repoPath).catch(() => { /* not made */ });
      throw e;
    }
    const output = gitOutput(e);
    logger.warn(`The post-checkout hook of ${repoPath} failed for ${wtPath}: ${output}`);
    return output || 'It printed nothing.';
  }
}

/** The folder a worktree is in: `<root>/<hash>/<id>`. */
function rootOf(wtPath: string): string {
  return path.dirname(path.dirname(wtPath));
}

/** What to tell the user about a worktree that was made all the same. */
interface SetupNotes {
  /** What the project's post-checkout hook printed when it failed. */
  hookError?: string;
  /** Its branch or base may not be origin's latest, and why. */
  notice?: string;
}

/** createLink was asked for a branch name the thread no longer has: it
 *  was renamed meanwhile. `branch` is the name it has now. */
export class ThreadBranchMovedError extends Error {
  constructor(readonly branch: string) {
    super(`The thread's branch is now ${branch}`);
    this.name = 'ThreadBranchMovedError';
  }
}

export class WorktreeManager {
  private worktrees = new Map<string, WorktreeInfo>();
  /** Counts deleteFolder's folders, for a name each. */
  private deletedFolders = 0;
  /** What waits for a worktree to be registered (whenRegistered), by id. */
  private registrationWaiters = new Map<string, Set<(info: WorktreeInfo) => void>>();
  /** Ids whose worktree directory is being created: on disk before it is in
   *  the manifest or in `worktrees`, so the sweep must leave it alone. */
  private creating = new Set<string>();
  /** Ids whose moved-aside folder is being deleted in the background right
   *  now (finishRemoval), so the sweep doesn't delete it at the same time. */
  private finishing = new Map<string, Promise<void>>();
  /** The manifest with every change made this run, on disk or still being
   *  written. Read from disk once: this is the only copy of the app
   *  (single-instance lock) and the only writer, so later reads never touch
   *  the disk, and never wait behind a write when the disk is slow. */
  private manifest: Manifest | null = null;
  /** The first read of the manifest, shared by the callers that ask meanwhile. */
  private manifestLoad: Promise<void> | null = null;
  /** Bumped by every change; manifestWritten is the newest one on disk. */
  private manifestVersion = 0;
  private manifestWritten = 0;
  /** The write under way, and the newest change it carries. */
  private manifestWrite: { done: Promise<void>; version: number } | null = null;
  /** Per-repo locks to serialize git worktree operations (e.g. concurrent removes). */
  private repoLocks = new Map<string, Promise<void>>();
  private threadLocks = new Map<string, Promise<void>>();

  /** `worktreeFolder`: Settings > Git's worktree folder (empty: the app's
   *  data folder), read when a worktree is made and by the sweep. */
  constructor(private readonly worktreeFolder: () => string = () => '') {}

  /** Serialize operations on the same repo to prevent concurrent git conflicts. */
  private async withRepoLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
    return this.withLock(this.repoLocks, repoPath, fn);
  }

  /** Thread `id`'s branch name and its linked worktrees change one at a
   *  time: a link made while the branch is renamed would get the old name
   *  (createLink, renameBranch). */
  private async withThreadLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return this.withLock(this.threadLocks, id, fn);
  }

  /** Run `fn` once every earlier call for `key` in `locks` is done. */
  private async withLock<T>(locks: Map<string, Promise<void>>, key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    let resolve!: () => void;
    const next = new Promise<void>((r) => { resolve = r; });
    locks.set(key, next);
    await prev;
    try {
      return await fn();
    } finally {
      resolve();
      // Clean up lock entry when queue is drained
      if (locks.get(key) === next) {
        locks.delete(key);
      }
    }
  }

  /**
   * Change the manifest. `fn` changes a copy, which replaces the manifest at
   * once, so every read from then on sees the change; then it is written,
   * and this resolves once a write holding it is on disk. Changes made while
   * a write is under way go in the next write together: ten agents finishing
   * turns cost a write or two, not one each, and one change never waits
   * behind a queue of whole-file writes. `fn` must be synchronous (do any
   * I/O before), so no change can land between its read and its write. The
   * manifest is written unless `changed` says `fn` left it as it was.
   */
  private async withManifest<T>(
    fn: (manifest: Manifest) => T,
    changed: (result: T) => boolean = () => true,
  ): Promise<T> {
    // Applied as soon as the manifest is in memory (at once after the first
    // read), so a read asked for after this one sees it.
    if (!this.manifest) await this.firstManifestRead();
    const draft = structuredClone(this.manifest!);
    const result = fn(draft);
    if (result instanceof Promise) throw new Error('withManifest needs a synchronous change');
    if (!changed(result)) return result;
    this.manifest = draft;
    await this.writeManifest(++this.manifestVersion);
    return result;
  }

  /**
   * Wait until change `version` is on disk, starting a write of the latest
   * manifest when none is under way. A failed write rejects the changes it
   * carried. They stay in memory, so reads still see them, and go with the
   * next write (the next change's, or a later change's waiting on this one).
   */
  private async writeManifest(version: number): Promise<void> {
    while (this.manifestWritten < version) {
      if (!this.manifestWrite) {
        const carries = this.manifestVersion;
        const done = this.saveManifest(this.manifest!)
          .then(() => { this.manifestWritten = carries; })
          .finally(() => { this.manifestWrite = null; });
        this.manifestWrite = { done, version: carries };
      }
      const write = this.manifestWrite;
      try {
        await write.done;
      } catch (e) {
        if (write.version >= version) throw e;
      }
    }
  }

  /** The app's data folder for worktrees: the manifest, each project's
   *  config and, unless Settings > Git names another folder, the worktrees. */
  private getWorktreeRoot(): string {
    return path.join(app.getPath('userData'), 'worktrees');
  }

  /** A conversation's checkout: its recorded path (a worktree made outside
   *  the data folder, an older attached conversation), the project folder
   *  for a direct one, else `<data folder>/<hash>/<id>`. */
  private checkoutPath(id: string, entry: Readonly<ManifestEntry>): string {
    return entry.path ?? (entry.direct ? entry.repoPath : path.join(this.getWorktreeRoot(), this.repoHash(entry.repoPath), id));
  }

  /** Every folder that holds worktrees: the data folder, Settings > Git's
   *  folder, and the folders of worktrees made while it named another. */
  private worktreeRoots(manifest: ReadonlyManifest): string[] {
    const roots = [this.getWorktreeRoot()];
    const add = (root: string) => {
      // The data folder, or one inside it, which create refuses.
      if (isPathInside(roots[0], root)) return;
      if (!roots.some((r) => samePath(r, root))) roots.push(root);
    };
    const folder = this.worktreeFolder().trim();
    if (folder && !worktreeFolderError(folder, process.platform === 'win32')) add(path.resolve(folder));
    for (const entry of Object.values(manifest)) {
      if (!entry.direct && entry.path) add(rootOf(entry.path));
      // Linked worktrees may be in a folder the setting no longer names.
      for (const link of entry.linked ?? []) add(rootOf(link.path));
    }
    return roots;
  }

  /** Whether a folder is where Grove keeps threads' worktrees. */
  async isInWorktreeFolder(dir: string): Promise<boolean> {
    return this.worktreeRoots(await this.loadManifest()).some((root) => isPathInside(root, dir));
  }

  /**
   * Make Settings > Git's worktree folder ready for a worktree of `repoPath`
   * and return its real path. Git records a worktree under its real path
   * (through a mapped or subst drive, a junction or a symlink), and a typed
   * path that doesn't match `git worktree list` makes a live worktree look
   * like an orphan. fs.realpath is the native call, as git's is.
   */
  private async customWorktreeRoot(folder: string, repoPath: string): Promise<string> {
    const refuse = (why: string, cause?: unknown) =>
      new Error(`Can't make the worktree in ${folder}: ${why} Change the worktree folder in Settings > Git.`, { cause });
    const error = worktreeFolderError(folder, process.platform === 'win32');
    if (error) throw refuse(error);
    const dataRoot = this.getWorktreeRoot();
    const realDataRoot = await fs.realpath(dataRoot).catch(() => dataRoot);
    const check = (root: string) => {
      // The data folder's own scan would take its project folders for leftovers.
      if (isPathInside(dataRoot, root) || isPathInside(realDataRoot, root)) throw refuse(`it is inside the app's data folder, ${dataRoot}.`);
      // Its worktrees would show in the project's git status, searches and builds.
      if (isPathInside(repoPath, root)) throw refuse(`it is inside the project, ${repoPath}.`);
    };
    check(path.resolve(folder));
    let real: string;
    try {
      await fs.mkdir(path.resolve(folder), { recursive: true });
      real = await fs.realpath(path.resolve(folder));
    } catch (e) {
      throw refuse(`${(e as Error).message}.`, e);
    }
    check(real);
    return real;
  }

  /** Unlock a worktree made outside the data folder (create locks those), so
   *  git can remove it and forget it. */
  private async unlockWorktree(repoPath: string, wtPath: string): Promise<void> {
    if (isPathInside(this.getWorktreeRoot(), wtPath)) return;
    try {
      await git(['worktree', 'unlock', wtPath], repoPath);
    } catch { /* not locked, or git no longer knows it */ }
  }

  /** Lock a worktree outside the data folder again, as create made it. */
  private async lockWorktree(repoPath: string, wtPath: string): Promise<void> {
    if (isPathInside(this.getWorktreeRoot(), wtPath)) return;
    try {
      await git(['worktree', 'lock', wtPath], repoPath);
    } catch (e) {
      logger.warn(`Could not lock worktree ${wtPath} again: ${String(e)}`);
    }
  }

  /**
   * Make git forget the worktree at `wtPath`, whose folder is gone, which
   * frees its branch. Not with `git worktree prune`: that forgets every
   * worktree whose folder isn't there, the user's own on a drive that is
   * unplugged among them, and those then come back broken. Records in the
   * data folder with no folder left go too (a crash can leave them, and
   * their branches count as checked out), but not locked ones. Returns
   * whether git had a record of `wtPath`.
   */
  private async forgetWorktree(repoPath: string, wtPath: string): Promise<boolean> {
    const listed = parseWorktreeList(await git(['worktree', 'list', '--porcelain'], repoPath));
    const own = await findListed(listed, wtPath);
    if (own !== undefined) {
      const recorded = listedPath(own);
      // `remove` would delete it.
      if (await pathExists(recorded)) throw new Error(`${recorded} is still there`);
      // Forced twice: even if it is locked.
      await git(['worktree', 'remove', '--force', '--force', recorded], repoPath);
    }
    const dataRoot = await realPathOf(this.getWorktreeRoot());
    for (const block of listed.values()) {
      const recorded = listedPath(block);
      if (block === own || !isPathInside(dataRoot, recorded) || await pathExists(recorded)) continue;
      await git(['worktree', 'remove', '--force', recorded], repoPath)
        .catch((e: unknown) => logger.info(`Kept git's record of ${recorded}: ${String(e)}`));
    }
    return own !== undefined;
  }

  /** Delete a project's folder of worktrees once none are left in it. What
   *  may remain is its config (in the data folder) or the old npm cache. */
  private async removeEmptyHashDir(hashDir: string): Promise<void> {
    try {
      const entries = await fs.readdir(hashDir);
      const remaining = entries.filter((e) => e !== CONFIG_FILE && e !== LEGACY_NPM_CACHE_DIR);
      if (remaining.length === 0) {
        await fs.rm(hashDir, { recursive: true, force: true });
      }
    } catch { /* directory may not exist */ }
  }

  private repoHash(repoPath: string): string {
    return crypto.createHash('sha256').update(repoPath).digest('hex').slice(0, 8);
  }

  /** The manifest, read from disk the first time (see `manifest`), with
   *  every change asked for before this, even while that first read ran. */
  private loadManifest(): Promise<ReadonlyManifest> {
    if (this.manifest) return Promise.resolve(this.manifest);
    return this.firstManifestRead().then(() => this.manifest!);
  }

  /** Read the file into `manifest`, once for everyone who asks meanwhile.
   *  Who waits on it goes on in the order they asked (see withManifest). */
  private firstManifestRead(): Promise<void> {
    this.manifestLoad ??= this.readManifest()
      .then((read) => { this.manifest ??= read; })
      .finally(() => { this.manifestLoad = null; });
    return this.manifestLoad;
  }

  /**
   * Read the manifest file. Only a missing file reads as empty: an
   * unreadable or corrupt one throws (and the next read tries again).
   * Treating those as empty used to be destructive: the next write saved the
   * empty manifest over every entry, and the sweep then deleted each
   * worktree directory it no longer found listed.
   */
  private async readManifest(): Promise<Manifest> {
    const manifestPath = path.join(this.getWorktreeRoot(), MANIFEST_FILE);
    let data: string;
    try {
      data = await readFileWithRetry(manifestPath);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error(`Could not read the worktree manifest ${manifestPath}: ${(e as Error).message}`, { cause: e });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (e) {
      throw new Error(`The worktree manifest ${manifestPath} is corrupt: ${(e as Error).message}`, { cause: e });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`The worktree manifest ${manifestPath} is corrupt: not an object`);
    }
    return parsed as Manifest;
  }

  private async saveManifest(manifest: Manifest): Promise<void> {
    const root = this.getWorktreeRoot();
    await fs.mkdir(root, { recursive: true });
    await writeFileAtomic(path.join(root, MANIFEST_FILE), JSON.stringify(manifest, null, 2));
  }

  async validateRepo(repoPath: string): Promise<boolean> {
    return isGitRepo(repoPath);
  }

  /** Where a new worktree of `repoPath` goes: Settings > Git's worktree
   *  folder (a Dev Drive, say), else the data folder. */
  private async newWorktreeRoot(repoPath: string): Promise<{ root: string; inDataFolder: boolean }> {
    const dataRoot = this.getWorktreeRoot();
    const folder = this.worktreeFolder().trim();
    const root = folder && !samePath(path.resolve(folder), dataRoot) ? await this.customWorktreeRoot(folder, repoPath) : dataRoot;
    return { root, inDataFolder: root === dataRoot };
  }

  /** Make a thread's worktree. `hookError` is what the project's
   *  post-checkout hook printed when it failed (addWorktree). */
  async create(config: WorktreeConfig): Promise<WorktreeInfo & SetupNotes> {
    const { repoPath, branchName, useExisting } = config;

    const id = config.id ?? crypto.randomUUID().slice(0, 8);
    const hash = this.repoHash(repoPath);
    const { root, inDataFolder } = await this.newWorktreeRoot(repoPath);
    const wtPath = path.join(root, hash, id);
    // Locked outside the data folder: that folder may be on a drive that
    // isn't always connected, and a prune (the user's, or git gc's) would drop
    // git's record of a worktree it can't see. remove() unlocks it.
    const lock = inDataFolder ? [] : ['--lock'];

    this.creating.add(id);
    try {
      // Ensure parent directory exists
      await fs.mkdir(path.dirname(wtPath), { recursive: true });

      // Create worktree: existing branch or new branch. A new branch whose
      // name is taken fails here: git refuses, and nothing is deleted to make
      // room (the name may belong to another conversation's worktree).
      const { startPoint, notice } = await this.pullStart(repoPath, config);
      const hookError = await addWorktree(repoPath, wtPath, branchName, { useExisting, startPoint, lock });

      // Generate agent-specific settings (e.g. .claude/settings.local.json)
      await this.generateAdapterSettings(wtPath, repoPath, config.adapterType);

      const info: WorktreeInfo & SetupNotes = {
        id,
        path: wtPath,
        branch: branchName,
        repoPath,
        createdAt: Date.now(),
        ...(hookError === undefined ? {} : { hookError }),
        ...(notice ? { notice } : {}),
      };

      this.setWorktree(info);

      // Write entry to manifest
      await this.withManifest((manifest) => {
        manifest[id] = {
          repoPath,
          branch: branchName,
          createdAt: info.createdAt,
          // Outside the data folder the path can't be derived, and the
          // setting may name another folder by the time it's read back.
          ...(inDataFolder ? {} : { path: wtPath }),
          ...(useExisting ? {} : { createdBranches: [branchName] }),
          ...(config.settingUp ? { settingUp: config.settingUp } : {}),
        };
      });

      return info;
    } finally {
      this.creating.delete(id);
    }
  }

  /**
   * Make a worktree of another project (`repoPath`) for thread `id` and
   * record it as one of the thread's linked projects
   * (docs/linked-projects-plan.md). It goes where the thread's own would,
   * as <worktree folder>/<project hash>/<thread id>: the sweep keeps a
   * folder named after a thread it knows. `useExisting` checks out
   * `branchName`, which must exist and not be checked out elsewhere;
   * otherwise a new branch is made from `baseBranch`, brought up to date
   * first. `hookError` is as create()'s.
   */
  async createLink(id: string, config: { repoPath: string; branchName: string; baseBranch?: string; useExisting?: boolean }): Promise<LinkedCheckout & SetupNotes> {
    return this.withThreadLock(id, () => this.createLinkLocked(id, config));
  }

  private async createLinkLocked(id: string, config: { repoPath: string; branchName: string; baseBranch?: string; useExisting?: boolean }): Promise<LinkedCheckout & SetupNotes> {
    const { repoPath, branchName, useExisting } = config;
    const info = this.worktrees.get(id);
    if (!info) throw new Error(`Thread ${id} not found`);
    // Renamed since the caller read it (the name after the first reply):
    // the caller checks the new name and asks again.
    if (!info.direct && info.branch !== branchName) throw new ThreadBranchMovedError(info.branch);
    if (samePath(info.repoPath, repoPath)) throw new Error("A thread can't link its own project.");
    if ((info.linked ?? []).some((l) => samePath(l.repoPath, repoPath))) {
      throw new Error(`This thread already works in ${path.basename(repoPath)}.`);
    }
    const { root, inDataFolder } = await this.newWorktreeRoot(repoPath);
    const wtPath = path.join(root, this.repoHash(repoPath), id);
    // As create(): locked outside the data folder, so a prune can't drop it
    // while its drive is away.
    const lock = inDataFolder ? [] : ['--lock'];
    await fs.mkdir(path.dirname(wtPath), { recursive: true });
    const { startPoint, notice } = await this.pullStart(repoPath, config);
    const link: LinkedCheckout = { repoPath, path: wtPath, branch: branchName };
    const record = (saved: ManifestLink) => this.withManifest((manifest) => {
      const entry = manifest[id];
      if (!entry || entry.pendingRemoval) return false;
      entry.linked = [...(entry.linked ?? []).filter((l) => !(l.making && samePath(l.path, wtPath))), saved];
      return true;
    }, (done) => done);
    // Written down first: a quit while git makes it would leave a worktree
    // nothing knows of, holding the branch. Not for a folder already there,
    // or a branch the project has: git refuses, and they aren't Grove's.
    let making: ManifestLink | null = null;
    if (!(await pathExists(wtPath))) {
      const makesBranch = !useExisting && !(await localBranchExists(repoPath, branchName));
      making = { ...link, linkedAt: Date.now(), making: true, ...(makesBranch ? { createdBranch: true } : {}) };
      if (!(await record(making))) throw new Error('The thread was deleted while its linked project was being set up.');
    }
    let hookError: string | undefined;
    try {
      hookError = await addWorktree(repoPath, wtPath, branchName, { useExisting, startPoint, lock });
    } catch (e) {
      if (making) await this.clearHalfMade(id, making).catch((err: unknown) => logger.warn(`Could not clear away ${wtPath} yet; the sweep will: ${String(err)}`));
      throw e;
    }
    const recorded = await record({ ...link, linkedAt: Date.now(), ...(useExisting ? {} : { createdBranch: true }) });
    if (!recorded) {
      // The thread was deleted meanwhile: nothing would remove this.
      await this.removeLink(id, { ...link, linkedAt: Date.now(), ...(useExisting ? {} : { createdBranch: true }) }, !useExisting)
        .catch((e) => logger.warn(`Could not remove the linked worktree ${wtPath} of deleted thread ${id}: ${e}`));
      throw new Error('The thread was deleted while its linked project was being set up.');
    }
    const live = this.worktrees.get(id);
    if (live) live.linked = [...(live.linked ?? []), link];
    return { ...link, ...(hookError === undefined ? {} : { hookError }), ...(notice ? { notice } : {}) };
  }

  /** Clear away the linked worktrees of thread `id` that Grove Bench stopped
   *  while making, so the project can be added again. Returns how many; one
   *  that can't go yet stays recorded, for the next sweep or try. */
  async clearHalfMadeLinks(id: string): Promise<number> {
    if (!(await this.loadManifest())[id]?.linked?.some((l) => l.making)) return 0;
    // Waits for one being made right now, which is then no longer one.
    return this.withThreadLock(id, async () => {
      let cleared = 0;
      for (const link of (await this.loadManifest())[id]?.linked?.filter((l) => l.making) ?? []) {
        try {
          if (await this.clearHalfMade(id, link)) cleared++;
        } catch (e) {
          logger.warn(`Could not clear away the half-made worktree ${link.path} of thread ${id} yet: ${String(e)}`);
        }
      }
      return cleared;
    });
  }

  /** Remove one linked worktree git never finished, and its record. Nobody
   *  was told of it, so it should hold only what git checked out; with
   *  anything else in it, it goes to the trash instead. False when its
   *  drive is away. Throws when its project can't be read, or a file in it
   *  is open. */
  private async clearHalfMade(id: string, link: Readonly<ManifestLink>): Promise<boolean> {
    await git(['rev-parse', '--git-dir'], link.repoPath);
    if (await pathExists(link.path) && !(await this.onlyCheckedOut(link.path))) {
      const entry = (await this.loadManifest())[id];
      await this.trashLink(entry?.displayName || entry?.branch || link.branch, link);
    } else if (!(await this.removeLink(id, link, false, false))) {
      return false;
    }
    if (link.createdBranch && await localBranchExists(link.repoPath, link.branch)) {
      // Forced only when its commits are on another branch too.
      const on = await git(['for-each-ref', `--contains=${localRef(link.branch)}`, '--format=%(refname)'], link.repoPath);
      await this.deleteBranchQuietly(link.repoPath, link.branch, on.split(/\r?\n/).some((ref) => ref && ref !== localRef(link.branch)));
    }
    await this.withManifest((manifest) => {
      const entry = manifest[id];
      if (!entry?.linked) return;
      const kept = entry.linked.filter((l) => !(l.making && samePath(l.path, link.path)));
      if (kept.length > 0) entry.linked = kept;
      else delete entry.linked;
    });
    return true;
  }

  /** Whether a worktree git may not have finished holds nothing but files as
   *  its branch has them. Against an index of its own, as git writes the
   *  worktree's last: without one, every file looks like a change. */
  private async onlyCheckedOut(wtPath: string): Promise<boolean> {
    if (!(await pathExists(path.join(wtPath, '.git')))) return (await fs.readdir(wtPath)).length === 0;
    try {
      const env = { GIT_INDEX_FILE: path.join(await worktreeGitDir(wtPath), 'grove-check-index') };
      await gitEnv(['read-tree', 'HEAD'], wtPath, env);
      const status = await gitEnv(['status', '--porcelain', '--untracked-files=all', '--no-renames'], wtPath, env);
      // ' D': not checked out yet.
      return status.split(/\r?\n/).every((line) => line === '' || line.startsWith(' D'));
    } catch (e) {
      logger.info(`Could not tell what is in ${wtPath}: ${String(e)}`);
      return false;
    }
  }

  /**
   * Bring `base` up to date with `origin/<base>` and return the ref the new
   * worktree should branch from.
   *
   * Fetches origin, then fast-forwards the local branch when it is not
   * checked out anywhere. One that is checked out, in the project folder or a
   * worktree, is left alone, as moving it would change files under whoever
   * works there: the remote's commit is returned instead, so the agent still
   * gets the latest changes. A missing remote or a diverged local branch fall
   * back to the local ref. When the fetch fails it goes by what was last
   * fetched, with a `notice` that says so: this never blocks session creation.
   *
   * With no local branch, the remote's commit is returned, by its SHA: given
   * a name that only a remote has, `git worktree add -b <new>` ignores -b,
   * and makes and checks out a local branch of that name instead.
   */
  private async pullStart(repoPath: string, config: { branchName: string; baseBranch?: string; useExisting?: boolean }): Promise<{ startPoint?: string; notice?: string }> {
    const { branchName, baseBranch, useExisting } = config;
    if (useExisting) return { notice: await this.pullExisting(repoPath, branchName) };
    if (!baseBranch || !(await branchHasRemote(repoPath, baseBranch))) return { startPoint: baseBranch && await branchRef(repoPath, baseBranch) };
    const failed = await this.fetchBranch(repoPath, baseBranch);
    return {
      startPoint: await this.newestBase(repoPath, baseBranch),
      // Not for a base only another remote has, which was never fetched here.
      ...(failed && await remoteTrackingRef(repoPath, baseBranch) === `origin/${baseBranch}`
        ? { notice: `Couldn't fetch ${baseBranch} from origin, so this starts from the newest commit already on this PC, which may be behind. Git said: ${failed}` } : {}),
    };
  }

  /** Bring a branch that is about to be checked out up to date with origin's,
   *  for a PR to review, say. What to tell the user when it may not be. */
  private async pullExisting(repoPath: string, branch: string): Promise<string | undefined> {
    const remote = `origin/${branch}`;
    if (await remoteTrackingRef(repoPath, branch) !== remote) return undefined;
    const failed = await this.fetchBranch(repoPath, branch);
    const local = localRef(branch);
    if (await localBranchExists(repoPath, branch) && !(await this.isAncestor(repoPath, remote, local))) {
      if (!(await this.isAncestor(repoPath, local, remote))) {
        return `Your copy of ${branch} and origin's have different commits, so this is your copy, without what is new on origin.`;
      }
      try {
        // --no-track: it goes on following what it did, a fork's branch say.
        await git(['branch', '--no-track', '-f', branch, remote], repoPath);
      } catch (e) {
        logger.warn(`Could not fast-forward ${branch}`, e);
        return `Your copy of ${branch} is behind origin's and couldn't be brought up to date. Git said: ${gitOutput(e)}`;
      }
    }
    // Deleted there, once merged: what was last fetched is all there is.
    if (!failed || /couldn't find remote ref/i.test(failed)) return undefined;
    return `Couldn't fetch ${branch} from origin, so this is the newest copy already on this PC, which may be behind. Git said: ${failed}`;
  }

  /** The last fetch of each project: one runs at a time, as two that move
   *  the same ref fail ("cannot lock ref"). */
  private readonly fetches = new Map<string, Promise<unknown>>();

  /** Fetch `branch` from origin. What git said when it couldn't, else null. */
  async fetchBranch(repoPath: string, branch: string): Promise<string | null> {
    const fetch = () => gitToOrigin(['fetch', 'origin', localRef(branch)], repoPath, { timeout: FETCH_TIMEOUT_MS });
    const before = this.fetches.get(repoPath);
    const fetched = (async () => {
      await before;
      try {
        // Another program, or the branch list, may be fetching too.
        await fetch().catch(async (e: unknown) => {
          if (!/cannot lock ref/i.test(gitOutput(e))) throw e;
          await fetch();
        });
        return null;
      } catch (e) {
        logger.warn(`Could not fetch origin/${branch}`, e);
        return gitOutput(e) || 'nothing';
      }
    })();
    this.fetches.set(repoPath, fetched);
    try {
      return await fetched;
    } finally {
      if (this.fetches.get(repoPath) === fetched) this.fetches.delete(repoPath);
    }
  }

  /** The ref to start from of `base` and origin's, just fetched. */
  private async newestBase(repoPath: string, base: string): Promise<string> {

    const remote = `origin/${base}`;
    const local = localRef(base);
    const hasLocal = await localBranchExists(repoPath, base);
    if (!hasLocal) {
      const ref = await remoteTrackingRef(repoPath, base);
      return ref ? (await git(['rev-parse', '--verify', `${ref}^{commit}`], repoPath)).trim() : base;
    }

    // Local already has everything upstream has (equal or ahead) — nothing to do
    if (await this.isAncestor(repoPath, remote, local)) return local;

    // Local has commits origin doesn't: can't fast-forward, and branching from
    // origin would silently drop them — keep the user's ref and say so.
    if (!(await this.isAncestor(repoPath, local, remote))) {
      logger.warn(`${base} has diverged from ${remote}; starting from local ${base}`);
      return local;
    }

    // Local is strictly behind. Fast-forward it if we safely can.
    let updated = false;
    if (!(await this.isCheckedOutInWorktree(repoPath, base))) {
      try {
        await git(['branch', '--no-track', '-f', base, remote], repoPath);
        updated = true;
      } catch (e) {
        logger.warn(`Could not fast-forward ${base}`, e);
      }
    } else {
      logger.info(`${base} is checked out; not touching it`);
    }
    if (updated) {
      logger.info(`Fast-forwarded ${base} to ${remote}`);
      return local;
    }

    // Couldn't move the local ref: branch from the remote commit directly.
    // Use the SHA rather than the ref name so the new branch doesn't get
    // origin/<base> configured as its upstream.
    const sha = (await git(['rev-parse', '--verify', `${remote}^{commit}`], repoPath)).trim();
    logger.info(`Starting from ${remote} (${sha.slice(0, 8)}) instead of stale local ${base}`);
    return sha;
  }

  private async isAncestor(repoPath: string, ancestor: string, descendant: string): Promise<boolean> {
    try {
      await git(['merge-base', '--is-ancestor', ancestor, descendant], repoPath);
      return true;
    } catch {
      return false;
    }
  }

  /** True when `branch` is checked out in any worktree of the repo (main checkout included). */
  private async isCheckedOutInWorktree(repoPath: string, branch: string): Promise<boolean> {
    try {
      const list = await git(['worktree', 'list', '--porcelain'], repoPath);
      return list.split('\n').some((line) => line.trim() === `branch refs/heads/${branch}`);
    } catch {
      return false;
    }
  }

  /**
   * Register a "direct" session — runs in-place on the repo checkout, no new
   * worktree created. Still tracked in the manifest for session ID persistence.
   * (Older manifests may hold "attached" direct sessions that ran in another
   * session's worktree; they carry a stored `path`, read back on restart.)
   */
  async registerDirect(repoPath: string, branch: string, opts: { noGit?: boolean; id?: string } = {}): Promise<WorktreeInfo> {
    const id = opts.id ?? crypto.randomUUID().slice(0, 8);

    const info: WorktreeInfo = {
      id,
      path: repoPath,
      branch,
      repoPath,
      createdAt: Date.now(),
      direct: true,
      ...(opts.noGit ? { noGit: true } : {}),
    };

    this.setWorktree(info);

    await this.withManifest((manifest) => {
      manifest[id] = {
        repoPath,
        branch,
        createdAt: info.createdAt,
        direct: true,
        ...(opts.noGit ? { noGit: true } : {}),
      };
    });

    return info;
  }

  /** Persist the provider session ID so it can be resumed after restart. */
  async saveProviderSessionId(worktreeId: string, sessionId: string): Promise<void> {
    await this.withManifest((manifest) => {
      if (manifest[worktreeId]) {
        manifest[worktreeId].providerSessionId = sessionId;
        delete manifest[worktreeId].rewound;
      }
    });
  }

  /** Persist the session a rewound thread goes back to, cut where it was
   *  rewound to, until saveProviderSessionId has the one that comes of it. */
  async saveRewoundSession(worktreeId: string, rewound: RewoundSession): Promise<void> {
    await this.withManifest((manifest) => {
      if (!manifest[worktreeId]) return;
      manifest[worktreeId].providerSessionId = '';
      manifest[worktreeId].rewound = rewound;
    });
  }

  /** What saveRewoundSession saved, if the thread still waits on it. */
  async getRewoundSession(worktreeId: string): Promise<RewoundSession | undefined> {
    return (await this.loadManifest())[worktreeId]?.rewound;
  }

  /** Update the last-active timestamp for a worktree (persisted to manifest). */
  async updateLastActive(worktreeId: string): Promise<void> {
    const now = Date.now();
    const info = this.worktrees.get(worktreeId);
    if (info) info.lastActiveAt = now;
    await this.withManifest((manifest) => {
      if (manifest[worktreeId]) {
        manifest[worktreeId].lastActiveAt = now;
      }
    });
  }

  /** Retrieve the last provider session ID for a worktree. */
  async getProviderSessionId(worktreeId: string): Promise<string | undefined> {
    const manifest = await this.loadManifest();
    const entry = manifest[worktreeId];
    // Fall back to old claudeSessionId field for migration
    return entry?.providerSessionId ?? entry?.claudeSessionId;
  }

  /** Persist the model a session is running with so it survives app restart.
   *  Null forgets it (an agent switched to that has no model yet starts on
   *  its own default). */
  async saveModel(worktreeId: string, model: string | null): Promise<void> {
    await this.withManifest((manifest) => {
      if (!manifest[worktreeId]) return;
      if (model) manifest[worktreeId].model = model;
      else delete manifest[worktreeId].model;
    });
  }

  /** Retrieve the last model recorded for a worktree. */
  async getModel(worktreeId: string): Promise<string | undefined> {
    const manifest = await this.loadManifest();
    return manifest[worktreeId]?.model;
  }

  /** Persist the permission mode a session is in so it survives app restart. */
  async savePermissionMode(worktreeId: string, mode: PermissionMode): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || entry.permissionMode === mode) return false;
      entry.permissionMode = mode;
      return true;
    }, (written) => written);
  }

  /** The permission mode last recorded for a worktree. */
  async getPermissionMode(worktreeId: string): Promise<PermissionMode | undefined> {
    const mode = (await this.loadManifest())[worktreeId]?.permissionMode;
    return mode && isPermissionMode(mode) ? mode : undefined;
  }

  /** Record which agent a session runs, so a restart resumes it on the same
   *  agent and background tasks for it use that agent. */
  async saveAdapterType(worktreeId: string, adapterType: string): Promise<void> {
    await this.withManifest((manifest) => {
      if (manifest[worktreeId]) {
        manifest[worktreeId].adapterType = adapterType;
      }
    });
  }

  /** Record a thread's spend, spend allowance and tokens (see ManifestEntry.threadSpendUsd).
   *  Tokens are left as they were when there are none to save: the thread's
   *  count only grows. */
  async saveThreadLimits(worktreeId: string, saved: SavedThreadLimits): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry) return false;
      entry.threadSpendUsd = saved.spendUsd;
      if (saved.allowanceUsd !== undefined) entry.threadAllowanceUsd = saved.allowanceUsd;
      else delete entry.threadAllowanceUsd;
      if (saved.allowedAt !== undefined) entry.threadAllowedAt = saved.allowedAt;
      else delete entry.threadAllowedAt;
      if (saved.tokens) {
        entry.threadInputTokens = saved.tokens.input;
        entry.threadOutputTokens = saved.tokens.output;
      }
      return true;
    }, (written) => written);
  }

  /** A thread's spend, allowance and tokens when last saved, or undefined when none
   *  was (an unknown thread, or one that hasn't been saved since this was
   *  kept). A save still being written is seen: the manifest in memory has it. */
  async getThreadLimits(worktreeId: string): Promise<SavedThreadLimits | undefined> {
    const entry = (await this.loadManifest())[worktreeId];
    if (!entry || !isUsd(entry.threadSpendUsd)) return undefined;
    return {
      spendUsd: entry.threadSpendUsd,
      ...(isUsd(entry.threadAllowanceUsd) ? { allowanceUsd: entry.threadAllowanceUsd } : {}),
      ...(isUsd(entry.threadAllowedAt) ? { allowedAt: entry.threadAllowedAt } : {}),
      ...(isUsd(entry.threadInputTokens) && isUsd(entry.threadOutputTokens)
        ? { tokens: { input: entry.threadInputTokens, output: entry.threadOutputTokens } } : {}),
    };
  }

  /** Record how full a thread's context is (ManifestEntry.contextUsage), or
   *  forget it (null: the history was cleared). */
  async saveContextUsage(worktreeId: string, usage: ThreadContextUsage | null): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry) return false;
      if (usage) {
        entry.contextUsage = { ...usage };
        return true;
      }
      if (!entry.contextUsage) return false;
      delete entry.contextUsage;
      return true;
    }, (written) => written);
  }

  /** How full a thread's context was when last saved, or undefined when
   *  nothing was (an unknown thread, or none saved since this was kept). */
  async getContextUsage(worktreeId: string): Promise<ThreadContextUsage | undefined> {
    return parseContextUsage((await this.loadManifest())[worktreeId]?.contextUsage);
  }

  /** Record which conventions a thread's agent was told
   *  (ManifestEntry.toldConventions), or '' for none. */
  async saveToldConventions(worktreeId: string, digest: string): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || (entry.toldConventions ?? '') === digest) return false;
      if (digest) entry.toldConventions = digest;
      else delete entry.toldConventions;
      return true;
    }, (written) => written);
  }

  async getToldConventions(worktreeId: string): Promise<string | undefined> {
    return (await this.loadManifest())[worktreeId]?.toldConventions;
  }

  /** Keep what a thread's agent is still to be told of its linked projects
   *  (ManifestEntry.linkNote), or '' for nothing. */
  async saveLinkNote(worktreeId: string, note: string): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || (entry.linkNote ?? '') === note) return false;
      if (note) entry.linkNote = note;
      else delete entry.linkNote;
      return true;
    }, (written) => written);
  }

  async getLinkNote(worktreeId: string): Promise<string | undefined> {
    return (await this.loadManifest())[worktreeId]?.linkNote;
  }

  /** Note that the user keeps a thread out of these projects
   *  (ManifestEntry.refusedProjects). */
  async saveRefusedProjects(worktreeId: string, repoPaths: readonly string[]): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      const had = entry?.refusedProjects ?? [];
      const fresh = repoPaths.filter((p) => !had.some((h) => samePath(h, p)));
      if (!entry || fresh.length === 0) return false;
      entry.refusedProjects = [...had, ...fresh];
      return true;
    }, (written) => written);
  }

  async getRefusedProjects(worktreeId: string): Promise<string[]> {
    return (await this.loadManifest())[worktreeId]?.refusedProjects ?? [];
  }

  /** Note that setting up `what` (see ManifestEntry.settingUp) began, or has
   *  ended, however it went. */
  async saveSettingUp(worktreeId: string, what: string[], underway: boolean): Promise<void> {
    await this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry) return false;
      const before = entry.settingUp ?? [];
      const now = [...before.filter((name) => !what.includes(name)), ...(underway ? what : [])];
      if (now.length === before.length && !underway) return false;
      if (now.length > 0) entry.settingUp = now;
      else delete entry.settingUp;
      return true;
    }, (written) => written);
  }

  /** What was being set up when Grove Bench last stopped. Ask only once
   *  nothing is any more. */
  async getSettingUp(worktreeId: string): Promise<string[]> {
    return [...(await this.loadManifest())[worktreeId]?.settingUp ?? []];
  }

  /** The agent a session runs, or undefined for an unknown session. */
  async getAdapterType(worktreeId: string): Promise<string | undefined> {
    const manifest = await this.loadManifest();
    const entry = manifest[worktreeId];
    return entry ? agentTypeOf(entry) : undefined;
  }

  /** getAdapterType and getModel from one read of the manifest. */
  async getAgentAndModel(worktreeId: string): Promise<{ adapterType?: string; model?: string }> {
    const entry = (await this.loadManifest())[worktreeId];
    return entry ? { adapterType: agentTypeOf(entry), model: entry.model } : {};
  }

  /** Persist a name the user gave a session so it survives app restart and
   *  is never replaced by auto-naming. Passing an empty name clears it
   *  (reverting the label back to the branch name). */
  async saveDisplayName(worktreeId: string, displayName: string): Promise<void> {
    await this.withManifest((manifest) => {
      if (manifest[worktreeId]) {
        manifest[worktreeId].displayName = displayName || undefined;
        manifest[worktreeId].displayNameSource = 'user';
      }
    });
  }

  /** A session's persisted name and who set it (undefined for unknown ids). */
  async getDisplayNameState(worktreeId: string): Promise<DisplayNameState | undefined> {
    const entry = (await this.loadManifest())[worktreeId];
    if (!entry || entry.pendingRemoval) return undefined;
    return { displayName: entry.displayName ?? null, source: entry.displayNameSource };
  }

  /** Save an auto-naming decision only if the name is still what it was when
   *  `expected` was read, so a rename made in the meantime is never
   *  overwritten. Returns whether it was saved. */
  async saveAutoDisplayName(worktreeId: string, expected: DisplayNameState, next: AutoNameDecision): Promise<boolean> {
    return this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || (entry.displayName ?? null) !== expected.displayName || entry.displayNameSource !== expected.source) {
        return false;
      }
      entry.displayName = next.displayName;
      entry.displayNameSource = next.source;
      return true;
    });
  }

  /** A conversation's goal (undefined for unknown ids). */
  async getGoal(worktreeId: string): Promise<ConversationGoal | undefined> {
    const entry = (await this.loadManifest())[worktreeId];
    return entry && !entry.pendingRemoval ? goalOf(entry) : undefined;
  }

  /** Several conversations' goals from one manifest read (the sidebar's
   *  tooltips). Unknown ids are left out. */
  async getGoals(worktreeIds: string[]): Promise<Record<string, ConversationGoal>> {
    const manifest = await this.loadManifest();
    const goals: Record<string, ConversationGoal> = {};
    for (const id of worktreeIds) {
      const entry = manifest[id];
      if (entry && !entry.pendingRemoval) goals[id] = goalOf(entry);
    }
    return goals;
  }

  /** Save a goal. With `expected`, only while the goal is still what it was
   *  when `expected` was read, so an edit made while one was being generated
   *  is never overwritten. Returns the saved goal, or null when nothing was
   *  saved. */
  async saveGoal(
    worktreeId: string,
    text: string,
    source: ConversationGoalSource,
    expected?: ConversationGoal,
  ): Promise<ConversationGoal | null> {
    return this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || entry.pendingRemoval) return null;
      if (expected) {
        const now = goalOf(entry);
        if (now.text !== expected.text || now.source !== expected.source) return null;
      }
      entry.goal = text || undefined;
      entry.goalSource = source;
      return goalOf(entry);
    }, (saved) => saved !== null);
  }

  /** Close or reopen a conversation's goal bar. */
  async setGoalHidden(worktreeId: string, hidden: boolean): Promise<ConversationGoal | null> {
    let changed = false;
    return this.withManifest((manifest) => {
      const entry = manifest[worktreeId];
      if (!entry || entry.pendingRemoval) return null;
      changed = !!entry.goalHidden !== hidden;
      entry.goalHidden = hidden || undefined;
      return goalOf(entry);
    }, () => changed);
  }

  /**
   * Throw when removing `id` would take its worktree from other conversations
   * (ones started on it with New Conversation, which run in it without owning
   * it). Removal runs `git worktree remove --force` and can delete the branch,
   * so they'd lose their checkout and commits. Callers check before tearing
   * anything down; remove() checks again.
   */
  async assertRemovable(id: string): Promise<void> {
    const info = this.worktrees.get(id) ?? await this.getWorktreeOrManifest(id).catch(() => undefined);
    if (!info || info.direct) return;
    const others = (await this.sharersOfPath(id, info.path)).filter((other) => other !== id);
    if (others.length === 0) return;
    throw new Error(
      `${others.length === 1 ? 'Another thread is' : `${others.length} other threads are`} still working in this thread's worktree. `
      + 'Delete them first; deleting this one would remove their checkout too.',
    );
  }

  /** Remove a thread and its worktree. Returns the branches it was asked to
   *  delete and kept, with why. What can't be removed now (a file held open,
   *  a drive not connected) stays in the manifest, hidden, for the sweep.
   *  `mergedHeads`: the heads of its pull requests merged into the base
   *  branch, maybe as new commits, which `git branch -d` can't tell. */
  async remove(id: string, deleteBranch = false, mergedHeads: readonly string[] = []): Promise<KeptBranch[]> {
    await this.assertRemovable(id);
    const kept: KeptBranch[] = [];
    // Linked projects' worktrees first. Any left (a file held open) keep the
    // entry, hidden, for the sweep to finish.
    const linksLeft = await this.removeLinks(id, deleteBranch, kept);
    let info = this.worktrees.get(id);
    let createdBranches = deleteBranch ? (await this.loadManifest())[id]?.createdBranches : undefined;

    // Fall back to manifest if not in memory (e.g. after restart)
    if (!info) {
      const manifest = await this.loadManifest();
      const entry = manifest[id];
      if (!entry) return kept;
      info = {
        id,
        path: this.checkoutPath(id, entry),
        branch: entry.branch,
        repoPath: entry.repoPath,
        createdAt: entry.createdAt,
        lastActiveAt: entry.lastActiveAt,
        direct: entry.direct,
        ...(entry.noGit ? { noGit: true } : {}),
      };
    }

    const { path: wtPath, repoPath } = info;
    let { branch } = info;
    // Left for the sweep, with the branches as they were found here.
    const leaveForSweep = (removingPath?: string) => this.withManifest((manifest) => {
      const entry = manifest[id];
      if (!entry) return;
      entry.pendingRemoval = true;
      if (removingPath) entry.removingPath = removingPath;
      if (!deleteBranch) return;
      entry.pendingBranchDelete = true;
      entry.branch = branch;
      if (mergedHeads.length > 0) entry.mergedHeads = [...mergedHeads];
      if (createdBranches) entry.createdBranches = createdBranches;
    });

    // Serialize git operations per-repo to prevent concurrent worktree remove conflicts
    await this.withRepoLock(repoPath, async () => {
      let dirRemoved = true;
      if (deleteBranch && !info.direct) {
        // The branch it is on now, which the delete dialog names and checks:
        // the agent may have switched without the app seeing it. One git
        // can't read couldn't be checked either, so it only goes if merged.
        const now = await this.branchWithWork(id, { path: wtPath, repoPath });
        if (now) branch = now;
        else if (!(await isGitRepo(wtPath))) createdBranches = createdBranches?.filter((b) => b !== branch);
      }
      // Its drive isn't connected: left as it is, git's lock on it too, or it
      // would come back as a folder with no record of it.
      if (!info.direct && await this.linkOutOfReach(info)) {
        this.worktrees.delete(id);
        await leaveForSweep();
        logger.info(`Worktree ${wtPath} is on a drive that isn't connected; the sweep will remove it once it is`);
        return;
      }
      if (!info.direct) {
        await this.unlockWorktree(repoPath, wtPath);
        // Fast path. Deleting a worktree's files (node_modules and all) is
        // what made removal slow, on Windows above all: move the folder
        // aside instead (a rename), let git forget it, and delete the files
        // in the background. Only Grove's own layout (<root>/<hash>/<id>).
        const moved = path.basename(wtPath) === id ? await this.moveAside(wtPath) : null;
        if (moved) {
          // Forgetting the worktree frees its branch. If that fails, the
          // branch is still checked out there: the sweep does both later.
          let forgotten = true;
          try {
            await this.forgetWorktree(repoPath, wtPath);
          } catch (e) {
            forgotten = false;
            logger.warn(`Could not make git forget worktree ${id} after moving it aside; the sweep will retry: ${e}`);
          }
          this.worktrees.delete(id);
          if (deleteBranch && forgotten) {
            kept.push(...await this.deleteConversationBranches(repoPath, wtPath, branch, createdBranches, mergedHeads));
          }
          // Kept (hidden) until the files are deleted, so a quit before then
          // leaves the sweep a known folder to finish.
          if (forgotten) {
            await this.withManifest((manifest) => {
              const entry = manifest[id];
              if (!entry) return;
              entry.pendingRemoval = true;
              entry.removingPath = moved;
              delete entry.pendingBranchDelete;
            });
          } else {
            await leaveForSweep(moved);
          }
          void this.finishRemoval(id, moved, path.dirname(wtPath), forgotten);
          return;
        }
        // Something holds a file open: delete it where it is, trying again
        // for a while, as a shell or agent may still be letting go of it.
        // Not with `git worktree remove`: git on Windows is reported to
        // delete what a junction in it points to (a shared node_modules).
        try {
          await removeTree(wtPath);
          await this.forgetWorktree(repoPath, wtPath);
        } catch (e) {
          dirRemoved = false;
          logger.warn(`Worktree ${id} is still locked; deferring removal to the background sweep: ${e}`);
        }
      }

      this.worktrees.delete(id);

      if (!dirRemoved) {
        // Keep the manifest entry (hidden) so the sweep retries this as a
        // known item rather than discovering an untracked directory later.
        await leaveForSweep();
        return;
      }

      // Optionally delete branch (skip for direct sessions — it's the checked-out branch)
      if (deleteBranch && !info.direct) {
        kept.push(...await this.deleteConversationBranches(repoPath, wtPath, branch, createdBranches, mergedHeads));
      }

      // Remove entry from manifest
      await this.withManifest((manifest) => {
        if (linksLeft > 0 && manifest[id]) manifest[id].pendingRemoval = true;
        else delete manifest[id];
      });

      // Clean up empty repoHash directory (skip for direct — no worktree dir was created)
      if (!info.direct) {
        await this.removeEmptyHashDir(path.dirname(wtPath));
      }
    });
    return kept;
  }

  /** A worktree, linked or a thread's own, outside the data folder whose
   *  folder of worktrees isn't there (a drive not connected): nothing can be said about it yet,
   *  and git must keep its lock on it, so it is left as it is. */
  async linkOutOfReach(link: Readonly<LinkedCheckout>): Promise<boolean> {
    return !isPathInside(this.getWorktreeRoot(), link.path) && !(await pathExists(rootOf(link.path)));
  }

  /** The branch one of thread `id`'s worktrees is on, or null when git can't
   *  say: the one its commits are on, where a rename stopped half way. */
  private async branchWithWork(id: string, at: Readonly<{ path: string; repoPath: string }>): Promise<string | null> {
    const now = await currentBranch(at.path).catch(() => null);
    return (now === tempBranchName(id) && await this.halfRenamed(id, at)) || now;
  }

  /** The name git gave the placeholder's commits when renaming it stopped
   *  half way, with the worktree still on the placeholder. Else null. */
  private async halfRenamed(id: string, at: Readonly<{ path: string; repoPath: string }>): Promise<string | null> {
    const placeholder = tempBranchName(id);
    if (await localBranchExists(at.repoPath, placeholder) || await currentBranch(at.path).catch(() => null) !== placeholder) return null;
    return renamedTo(at.repoPath, placeholder).catch(() => null);
  }

  /** Put that right, now that what stopped it may be gone (a git that had the
   *  worktree locked). Throws when it still can't be. */
  private async mendHalfRenamed(id: string, at: Readonly<{ path: string; repoPath: string }>): Promise<boolean> {
    const branch = await this.halfRenamed(id, at);
    if (branch === null) return false;
    if (await mendRename(at, tempBranchName(id), branch) === null) throw new HalfRenamedError(branch, null);
    logger.info(`Put right the branch of ${at.path}, which was renamed half way`);
    return true;
  }

  /** A link about to be removed, with the branch its worktree is on now if
   *  git can read it. Not read again once its removal has begun. */
  private async withBranchNow(id: string, link: Readonly<ManifestLink>): Promise<ManifestLink> {
    if (link.pendingRemoval) return link;
    const now = await this.branchWithWork(id, link);
    return { ...link, removingBranch: now ?? (await isGitRepo(link.path) ? link.branch : undefined) };
  }

  /**
   * Remove thread `id`'s linked worktrees, each as remove() does the
   * thread's own: moved aside and deleted in the background, dropped from
   * its project, and its branch deleted when asked (force-deleted only when
   * Grove made it). One that can't be removed yet stays in the entry,
   * marked pendingRemoval, for the sweep: git keeps a worktree's branch
   * checked out until the worktree is forgotten. Returns how many are left;
   * branches that were kept are added to `kept`.
   */
  private async removeLinks(id: string, deleteBranch: boolean, kept: KeptBranch[] = []): Promise<number> {
    const links = (await this.loadManifest())[id]?.linked ?? [];
    if (links.length === 0) return 0;
    const left: ManifestLink[] = [];
    for (const saved of links) {
      const link = await this.withBranchNow(id, saved);
      const withBranch = deleteBranch || !!link.pendingBranchDelete;
      const removed = await this.removeLink(id, link, withBranch, true, kept).catch((e: unknown) => {
        logger.warn(`Could not remove linked worktree ${link.path} of thread ${id}; the sweep will retry: ${String(e)}`);
        return false;
      });
      if (!removed) left.push({ ...link, pendingRemoval: true, ...(withBranch ? { pendingBranchDelete: true } : {}) });
    }
    await this.withManifest((manifest) => {
      const entry = manifest[id];
      if (!entry) return;
      if (left.length > 0) entry.linked = left;
      else delete entry.linked;
    });
    const live = this.worktrees.get(id);
    if (live) delete live.linked;
    return left.length;
  }

  /**
   * Unlink a project from thread `id` part way through: its worktree is
   * removed as removeLinks does, and its branch deleted when asked (only
   * when Grove made it, unless merged; takeKeptBranches says if it was kept). Throws, keeping the link, when the
   * worktree can't be removed now (a file held open). Returns what was
   * unlinked. With the project's own folder gone, nothing could check the
   * worktree for work, so it goes to the trash.
   */
  async unlinkProject(id: string, repoPath: string, deleteBranch: boolean): Promise<LinkedCheckout> {
    const link = (await this.loadManifest())[id]?.linked?.find((l) => !l.pendingRemoval && !l.making && samePath(l.repoPath, repoPath));
    if (!link) throw new Error(`This thread doesn't work in ${path.basename(repoPath)}.`);
    const keptBranches: KeptBranch[] = [];
    // Looked at before anything moves: git forgets the worktree last, and
    // failing there would leave the link with its folder gone.
    if (await isRepoGone(link.repoPath) && !(await this.linkOutOfReach(link))) {
      const entry = (await this.loadManifest())[id];
      await this.trashLink(entry?.displayName || entry?.branch || link.branch, link);
    } else if (await git(['rev-parse', '--git-dir'], link.repoPath).then(() => false, () => true)) {
      throw new Error(`Git can't read ${link.repoPath}, so its worktree wasn't removed. Try again once it can.`);
    } else if (!(await this.removeLink(id, await this.withBranchNow(id, link), deleteBranch, false, keptBranches))) {
      throw new Error(`The worktree of ${path.basename(repoPath)} is in ${rootOf(link.path)}, which isn't there. Connect its drive and try again.`);
    }
    await this.withManifest((manifest) => {
      const entry = manifest[id];
      if (!entry?.linked) return;
      const kept = entry.linked.filter((l) => !samePath(l.path, link.path));
      if (kept.length > 0) entry.linked = kept;
      else delete entry.linked;
    });
    const live = this.worktrees.get(id);
    if (live?.linked) {
      const kept = live.linked.filter((l) => !samePath(l.path, link.path));
      if (kept.length > 0) live.linked = kept;
      else delete live.linked;
    }
    this.sayKept(keptBranches);
    return { repoPath: link.repoPath, path: link.path, branch: link.branch };
  }

  /** Remove one linked worktree (removeLinks), given as withBranchNow()
   *  found it. False when its folder or git's record of it is still there. */
  private async removeLink(id: string, link: Readonly<ManifestLink>, deleteBranch: boolean, inPlace = true, kept: KeptBranch[] = []): Promise<boolean> {
    return this.withRepoLock(link.repoPath, async () => {
      const there = await pathExists(link.path);
      // Its drive isn't connected: pruning would drop git's lock on it, and
      // its folder would come back with no record. It stays pending.
      if (!there && await this.linkOutOfReach(link)) {
        logger.info(`Linked worktree ${link.path} is on a drive that isn't connected; will retry`);
        return false;
      }
      if (there) {
        await this.unlockWorktree(link.repoPath, link.path);
        const moved = path.basename(link.path) === id ? await this.moveAside(link.path) : null;
        if (moved) {
          // A quit before this finishes leaves it to purgeRemoving.
          void removeTree(moved)
            .then(() => removeIfEmpty(path.dirname(moved)))
            .catch((e: unknown) => logger.warn(`Could not delete ${moved} yet; the sweep will: ${String(e)}`));
        } else if (!inPlace) {
          // Deleting in place could stop part way and leave a worktree, still
          // linked, with files missing. Left whole instead, and locked again,
          // or a prune while its drive is away would make git forget it.
          await this.lockWorktree(link.repoPath, link.path);
          throw new Error(`Files in the worktree of ${path.basename(link.repoPath)} are still in use, so it wasn't removed. Close whatever has them open and try again.`);
        } else {
          // Not with git, as in remove().
          await removeTree(link.path);
        }
      }
      const recorded = await this.forgetWorktree(link.repoPath, link.path);
      if (deleteBranch) {
        // The branch it was on, which the delete dialog's "Also delete the
        // branch" means, else the one it was linked on. Nobody could check
        // one that wasn't read, and with no record of the worktree this may
        // be another clone by now, so those only go if merged.
        const checked = recorded && link.removingBranch !== undefined;
        const made = link.createdBranch ? link.branch : link.madeBranch;
        kept.push(...await this.deleteConversationBranches(link.repoPath, link.path, link.removingBranch ?? link.branch, checked && made ? [made] : []));
      }
      await this.removeEmptyHashDir(path.dirname(link.path));
      return true;
    });
  }

  /** The names (else branches) of the threads that work in `repoPath`
   *  through a linked worktree. Not those in the `removed` projects: nobody
   *  can see or delete them, and their worktrees stay with them. */
  async threadsLinking(repoPath: string, removed: readonly string[] = []): Promise<string[]> {
    const manifest = await this.loadManifest();
    return Object.values(manifest).flatMap((entry) =>
      !entry.pendingRemoval && !removed.includes(entry.repoPath) && (entry.linked ?? []).some((l) => !l.pendingRemoval && !l.making && samePath(l.repoPath, repoPath))
        ? [entry.displayName || entry.branch]
        : []);
  }

  /**
   * Delete a removed conversation's branches: the one it is on (what the
   * destroy dialog names) and any others Grove created for it. Only branches
   * Grove created are force-deleted; the rest get `git branch -d`, which
   * refuses to drop unmerged work. Branches checked out elsewhere are kept.
   * One with nothing that isn't in `mergedHeads` is merged, whatever git
   * says. Returns the ones kept.
   */
  private async deleteConversationBranches(repoPath: string, removedPath: string, current: string, created: readonly string[] | undefined, mergedHeads: readonly string[] = []): Promise<KeptBranch[]> {
    const kept: KeptBranch[] = [];
    const createdSet = new Set(created ?? []);
    let inUse = new Map<string, string>();
    try {
      inUse = await worktreeBranches(repoPath);
    } catch { /* git refuses to delete a checked-out branch anyway */ }
    for (const branch of new Set([current, ...createdSet])) {
      const usedBy = inUse.get(branch);
      if (usedBy && !samePath(usedBy, removedPath)) {
        logger.info(`Keeping branch ${branch}: it is checked out in ${usedBy}`);
        kept.push({ branch, repoPath, reason: 'inUse' });
        continue;
      }
      // Grove's own branches the user asked to delete go even if unmerged;
      // a created branch the conversation later left only goes if merged.
      const reason = await this.deleteBranchQuietly(repoPath, branch, branch === current && createdSet.has(branch), mergedHeads);
      if (reason) kept.push({ branch, repoPath, reason });
    }
    return kept;
  }

  /** Branches kept with nobody waiting to hear of it: by the sweep, or as a
   *  linked project left a thread. Held until a window asks. */
  private keptUnsaid: KeptBranch[] = [];

  /** Told when there are some. */
  onBranchesKept: (() => void) | null = null;

  private sayKept(kept: readonly KeptBranch[]): void {
    if (kept.length === 0) return;
    this.keptUnsaid.push(...kept);
    this.onBranchesKept?.();
  }

  /** Those branches, to show now: they aren't given twice. */
  takeKeptBranches(): KeptBranch[] {
    return this.keptUnsaid.splice(0);
  }

  /** Why the branch was kept, or null once it is gone. */
  private async deleteBranchQuietly(repoPath: string, branch: string, force: boolean, mergedHeads: readonly string[] = []): Promise<KeptBranch['reason'] | null> {
    // A conversation can switch onto the default branch; closing it must not
    // take that branch with it.
    if (branch === chosenBaseBranch(getSettings(), repoPath) || branch === (await getDefaultBranch(repoPath).catch(() => null))) {
      logger.info(`Keeping branch ${branch}: it is the repository's default branch, or the base branch in Settings`);
      return 'base';
    }
    try {
      await git(['branch', '-d', branch], repoPath);
      return null;
    } catch (e) {
      // One deleted or renamed since.
      if ((await gitExit(['rev-parse', '--verify', '--quiet', localRef(branch)], repoPath).catch(() => null))?.exitCode === 1) return null;
      let merged = false;
      if (!force) {
        for (const head of mergedHeads) merged ||= await this.isAncestor(repoPath, localRef(branch), head);
      }
      if (!force && !merged) {
        logger.info(`Keeping branch ${branch}: it has unmerged work, and Grove didn't create it or the thread had left it (${e})`);
        return 'unmerged';
      }
      try {
        await git(['branch', '-D', branch], repoPath);
        return null;
      } catch (e2) {
        logger.warn(`Failed to delete branch ${branch}: ${e2}`);
        return 'failed';
      }
    }
  }

  /**
   * Retry removal of worktrees whose directories were locked when the session
   * was destroyed. Returns the number of entries fully cleaned up.
   */
  async processPendingRemovals(): Promise<number> {
    const manifest = await this.loadManifest();
    const pending = Object.entries(manifest).filter(([, e]) => e.pendingRemoval);
    if (pending.length === 0) return 0;

    let cleaned = 0;
    for (const [id, entry] of pending) {
      // Still being deleted in the background: not twice at once.
      if (this.finishing.has(id)) continue;
      const wtPath = this.checkoutPath(id, entry);
      // In a folder that isn't there (a drive not connected yet) there is
      // nothing to remove yet: it stays pending, or it would be left behind.
      if (!entry.direct && entry.path && !(await pathExists(rootOf(wtPath)))) {
        logger.info(`Sweep: worktree ${id} is in ${rootOf(wtPath)}, which isn't there; will retry next sweep`);
        continue;
      }
      // A folder remove() moved aside is deleted from where it went.
      const moved = entry.removingPath;
      let waiting = false;
      let changed = false;
      const kept: KeptBranch[] = [];
      try {
        // Before taking the lock: nothing else uses that folder, and a big one
        // would hold up branch switches and new threads in the project.
        if (moved && !entry.direct && (await pathExists(moved))) await removeTree(moved);
        await this.withRepoLock(entry.repoPath, async () => {
          // Finished or removed again meanwhile: the entry isn't about this folder now.
          changed = moved !== undefined && (await this.loadManifest())[id]?.removingPath !== moved;
          if (changed || entry.direct) return;
          if (!moved && (await pathExists(wtPath))) await removeTree(wtPath);
          await this.unlockWorktree(entry.repoPath, wtPath);
          let recorded: boolean;
          try {
            recorded = await this.forgetWorktree(entry.repoPath, wtPath);
          } catch (e) {
            // The project isn't there (moved, or on a drive not connected):
            // git's record of the worktree, and the branch, wait for it. One
            // that is there and no longer a repository has neither.
            waiting = !(await pathExists(entry.repoPath)) || await isGitRepo(entry.repoPath);
            if (waiting) logger.info(`Sweep: git in ${entry.repoPath} can't forget worktree ${id} yet, will retry next sweep: ${String(e)}`);
            return;
          }
          if (entry.pendingBranchDelete) {
            // With no record it may be another clone by now, whose branch of
            // the same name isn't this thread's: nothing is force-deleted.
            kept.push(...await this.deleteConversationBranches(entry.repoPath, wtPath, entry.branch, recorded ? entry.createdBranches : [], recorded ? entry.mergedHeads : []));
          }
        });
        if (changed) continue;
        // Each link carries whether to delete its branch.
        const linksLeft = await this.removeLinks(id, false, kept);
        if (waiting || linksLeft > 0) {
          await this.withManifest((m) => {
            if (!m[id]) return;
            delete m[id].removingPath;
            // The thread's own part is done; only the links are retried.
            if (!waiting) delete m[id].pendingBranchDelete;
          });
          if (linksLeft > 0) logger.info(`Sweep: a linked worktree of ${id} is still locked, will retry next sweep`);
          continue;
        }
        await this.withManifest((m) => { delete m[id]; });
        if (moved) await removeIfEmpty(path.dirname(moved));
        if (!entry.direct) await this.removeEmptyHashDir(path.dirname(wtPath));
        cleaned++;
        logger.info(`Sweep: completed deferred removal of worktree ${id}`);
      } catch (e) {
        logger.warn(`Sweep: worktree ${id} still locked, will retry next sweep: ${e}`);
      } finally {
        this.sayKept(kept);
      }
    }
    return cleaned;
  }

  /**
   * A project's threads. One git no longer lists the worktree of is left
   * out. Git failing says nothing about them: they are listed as recorded
   * then, marked `unchecked`. Throws when the manifest can't be read, which
   * isn't "no threads" either.
   */
  async list(repoPath: string): Promise<WorktreeInfo[]> {
    const manifest = await this.loadManifest();
    // A folder project isn't a git repository: only its direct
    // conversations are listed, and they need no git.
    let gitError: unknown;
    const gitWorktrees = await git(['worktree', 'list', '--porcelain'], repoPath)
      .then(parseWorktreeList, (e: unknown) => { gitError = e; return null; });

    const entries: WorktreeInfo[] = [];

    // Return manifest entries for this repo that git still knows about
    for (const [id, entry] of Object.entries(manifest)) {
      if (entry.repoPath !== repoPath) continue;
      if (entry.pendingRemoval) continue;

      // Direct sessions don't create their own worktree on disk. Plain ones
      // run on the repo checkout; attached ones carry an explicit path to the
      // worktree they share.
      if (entry.direct) {
        entries.push({
          id,
          path: entry.path ?? repoPath,
          branch: entry.branch,
          repoPath,
          createdAt: entry.createdAt,
          lastActiveAt: entry.lastActiveAt,
          direct: true,
          ...(entry.noGit ? { noGit: true } : {}),
          displayName: entry.displayName ?? null,
          agentType: agentTypeOf(entry),
          ...linksOf(entry),
        });
        continue;
      }

      const wtPath = this.checkoutPath(id, entry);
      const block = gitWorktrees && await findListed(gitWorktrees, wtPath).catch((e: unknown) => { gitError = e; return null; });
      if (block === undefined) continue;
      if (block === null) logger.warn(`Could not check whether git lists ${wtPath}; listing ${id} as recorded: ${String(gitError)}`);

      // Get branch from git porcelain output for accuracy
      let branch = entry.branch;
      const branchLine = block?.split('\n').find((l) => l.startsWith('branch '));
      if (branchLine) {
        branch = branchLine.replace('branch refs/heads/', '');
      }

      entries.push({
        id,
        path: wtPath,
        branch,
        repoPath,
        createdAt: entry.createdAt,
        lastActiveAt: entry.lastActiveAt,
        displayName: entry.displayName ?? null,
        agentType: agentTypeOf(entry),
        ...linksOf(entry),
        ...(block === null ? { unchecked: true } : {}),
      });
    }

    return entries;
  }

  /** The id of every thread the manifest has, listed or not: one in a
   *  project whose folder isn't there is still kept. Throws when the
   *  manifest can't be read. */
  async threadIds(): Promise<string[]> {
    const manifest = await this.loadManifest();
    return Object.keys(manifest).filter((id) => !manifest[id].pendingRemoval);
  }

  /** threadIds, for who can't wait. Null when the manifest hasn't been read
   *  yet, so that is never taken for no threads. */
  threadIdsNow(): string[] | null {
    const { manifest } = this;
    return manifest && Object.keys(manifest).filter((id) => !manifest[id].pendingRemoval);
  }

  /** Drop the direct threads of a project being removed. With its folder not
   *  found they aren't listed, so the user can't delete them one by one, and
   *  left behind they would bring the project back at the next launch.
   *  Returns their ids. */
  async forgetDirectThreads(repoPath: string): Promise<string[]> {
    return this.withManifest((m) => {
      const ids = Object.keys(m).filter((id) => m[id].direct && m[id].repoPath === repoPath);
      for (const id of ids) delete m[id];
      return ids;
    }, (ids) => ids.length > 0);
  }

  /** Return all unique repo paths recorded in the manifest. */
  async listRepos(): Promise<string[]> {
    const manifest = await this.loadManifest();
    const repos = new Set<string>();
    for (const entry of Object.values(manifest)) {
      if (entry.pendingRemoval) continue;
      repos.add(entry.repoPath);
    }
    return [...repos];
  }

  /** Copy the project's config files (such as .env) from its folder into one
   *  of its new worktrees. Returns how many were copied.
   *
   *  One git tracks is skipped, and so is one the worktree already has: the
   *  worktree's branch has its own version, or none, and the project folder
   *  may be on another branch. Its version would show as a change, and go
   *  into the branch with the agent's next commit. So is one that would land
   *  outside the worktree, through a link its branch has. */
  async copyConfigFiles(repoPath: string, worktreePath: string): Promise<number> {
    const { files, more } = await matchCopyFiles(repoPath, await this.copyPatterns(repoPath));
    if (more) logger.warn(`More than ${MAX_COPIED_FILES} files in ${repoPath} match the ones to copy: only the first ${MAX_COPIED_FILES} are`);
    let copied = 0;
    for (const file of files) {
      const dest = path.join(worktreePath, file);
      if (leadsOutOf(worktreePath, dest)) {
        logger.warn(`${file} isn't copied into ${worktreePath}: it would land outside it, through a link`);
        continue;
      }
      try {
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(path.join(repoPath, file), dest, fs.constants.COPYFILE_EXCL);
        copied++;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') logger.warn(`Could not copy ${file} into ${worktreePath}:`, e);
      }
    }
    return copied;
  }

  /** The files to copy into a project's new worktrees: the user's list, else
   *  defaultCopyPatterns. */
  async copyPatterns(repoPath: string): Promise<readonly string[]> {
    return projectSettings(getSettings(), repoPath).copyFiles ?? await this.defaultCopyPatterns(repoPath);
  }

  /** The list used when the user has set none. Earlier versions wrote the
   *  files they found at the project's first worktree to config.json: that
   *  only counts when somebody has added to it, or a file made since would
   *  never be copied. */
  async defaultCopyPatterns(repoPath: string): Promise<readonly string[]> {
    try {
      const saved = JSON.parse(await fs.readFile(path.join(this.getWorktreeRoot(), this.repoHash(repoPath), CONFIG_FILE), 'utf-8')) as { copyFiles?: unknown };
      const files = Array.isArray(saved.copyFiles) ? saved.copyFiles.filter((f) => typeof f === 'string') : [];
      if (files.some((f) => !DEFAULT_COPY_PATTERNS.includes(f))) return files;
    } catch { /* none, or not readable */ }
    return DEFAULT_COPY_PATTERNS;
  }

  async renameBranch(id: string, newName: string): Promise<string> {
    return this.withThreadLock(id, () => this.renameBranchLocked(id, newName));
  }

  private async renameBranchLocked(id: string, newName: string): Promise<string> {
    const info = this.worktrees.get(id);
    if (!info) {
      // Fall back to manifest
      const manifest = await this.loadManifest();
      const entry = manifest[id];
      if (!entry) throw new Error(`Worktree ${id} not found`);
      throw new Error(`Thread ${id} is not active`);
    }

    if (info.direct) {
      throw new Error('Cannot rename branch for direct threads');
    }

    const oldName = info.branch;
    if (oldName === newName) return newName;

    // Validate new name
    const valid = await validateBranchName(newName);
    if (!valid) throw new Error(`Invalid branch name: "${newName}"`);

    for (const at of [info, ...(info.linked ?? [])]) await this.mendHalfRenamed(id, at);

    // Check new name doesn't already exist
    const exists = await branchExists(info.repoPath, newName);
    if (exists) throw new Error(`Branch "${newName}" already exists`);

    // Check branch hasn't been pushed
    const hasRemote = await branchHasRemote(info.repoPath, oldName);
    if (hasRemote) throw new Error(`Branch "${oldName}" has been pushed to a remote and cannot be renamed`);

    // Linked projects on the same branch name, or still on the thread's
    // placeholder, are renamed with it, so every project is checked first:
    // all or none. One whose branch the agent named itself is left alone.
    await this.recordLinkBranches(id);
    const links: LinkedCheckout[] = [];
    for (const link of info.linked ?? []) {
      if (link.branch !== oldName && link.branch !== tempBranchName(id)) continue;
      // Gone, with its worktree: there is nothing to rename.
      if (!(await localBranchExists(link.repoPath, link.branch))) continue;
      const project = projectName(link.repoPath, threadProjects(info));
      if (await branchExists(link.repoPath, newName)) throw new Error(`Branch "${newName}" already exists in ${project}`);
      if (await branchHasRemote(link.repoPath, link.branch)) {
        throw new Error(`Branch "${link.branch}" has been pushed to a remote in ${project} and cannot be renamed`);
      }
      links.push(link);
    }

    // Rename via git (run in the worktree so it renames the checked-out branch)
    await gitRenameBranch(info.path, oldName, newName, info);
    const renamed: LinkedCheckout[] = [];
    let project = '';
    try {
      // In the project folder: branches belong to the repository, so this
      // renames the one the worktree has checked out too, and works when
      // the worktree's folder is gone.
      for (const link of links) {
        project = projectName(link.repoPath, threadProjects(info));
        await gitRenameBranch(link.repoPath, link.branch, newName, link);
        renamed.push(link);
      }
    } catch (e) {
      // Put back the ones done, so every project still has the old name.
      const stuck = e instanceof HalfRenamedError ? [project] : [];
      const putBack = async (cwd: string, at: { path: string; repoPath: string }, name: string) => {
        await gitRenameBranch(cwd, newName, name, at).catch((undo: unknown) => {
          stuck.push(projectName(at.repoPath, threadProjects(info)));
          logger.warn(`Could not rename ${newName} back in ${cwd}: ${String(undo)}`);
        });
      };
      for (const done of [...renamed].reverse()) await putBack(done.repoPath, done, done.branch);
      await putBack(info.path, info, oldName);
      logger.warn(`Could not rename the branch to ${newName} in ${project}:`, e);
      throw new Error(stuck.length === 0
        ? `Git couldn't rename the branch in ${project}, so it keeps its name in every project.`
        : `Git couldn't rename the branch in ${project}. In ${stuck.join(' and ')} the commits are on ${newName} for now, and in the other projects the branch keeps its name.`, { cause: e });
    }

    // Update in-memory
    info.branch = newName;
    for (const link of links) link.branch = newName;

    // Update manifest
    await this.withManifest((manifest) => {
      const entry = manifest[id];
      if (entry) {
        entry.branch = newName;
        if (entry.createdBranches) {
          entry.createdBranches = entry.createdBranches.map((b) => (b === oldName ? newName : b));
        }
        for (const link of entry.linked ?? []) {
          if (links.some((l) => samePath(l.path, link.path))) link.branch = newName;
        }
      }
    });

    return newName;
  }

  /**
   * Give the linked projects still on thread `id`'s placeholder the branch
   * name its agent gave the thread's own, which renameBranch never gets to
   * then. Only a name made for the thread: one it switched to, such as a
   * colleague's branch, says nothing of the other projects. One whose
   * rename stopped half way is put right first, whatever the thread is on.
   * `pushing`: worktrees being pushed from, which are left as they are.
   */
  async nameLinks(id: string, pushing: readonly string[] = []): Promise<LinksNamed> {
    return this.withThreadLock(id, async () => {
      const info = this.worktrees.get(id);
      const placeholder = tempBranchName(id);
      const done: LinksNamed = { named: [], left: [] };
      const free = (info?.linked ?? []).filter((l) => l.branch === placeholder && !pushing.includes(l.path));
      if (!info || free.length === 0) return done;
      const couldNot = (link: LinkedCheckout, e: unknown) => {
        logger.warn(`Could not rename ${placeholder} in ${link.repoPath}:`, e);
        done.left.push(e instanceof HalfRenamedError ? { link, commitsOn: e.branch } : { link, why: `git said: ${gitOutput(e).split(/\r?\n/)[0].replace(/\.$/, '')}` });
      };
      for (const link of free) {
        try {
          if (await this.mendHalfRenamed(id, link)) done.named.push(link);
        } catch (e) {
          couldNot(link, e);
        }
      }
      await this.recordLinkBranches(id);
      if (info.branch === placeholder) return done;
      const links = free.filter((l) => l.branch === placeholder && !done.left.some(({ link }) => link === l));
      if (links.length === 0 || !(await this.madeForThread(info, placeholder))) return done;
      for (const link of links) {
        try {
          const why = await branchExists(link.repoPath, info.branch) ? 'there is a branch or tag of that name already'
            : await branchHasRemote(link.repoPath, info.branch) ? 'its remote has a branch of that name already'
            : await branchHasRemote(link.repoPath, placeholder) ? 'the branch was pushed already' : null;
          if (why) {
            done.left.push({ link, why });
            continue;
          }
          await gitRenameBranch(link.repoPath, placeholder, info.branch, link);
        } catch (e) {
          couldNot(link, e);
          continue;
        }
        link.branch = info.branch;
        if (!done.named.includes(link)) done.named.push(link);
        await this.withManifest((manifest) => {
          for (const saved of manifest[id]?.linked ?? []) {
            if (samePath(saved.path, link.path)) saved.branch = link.branch;
          }
        });
      }
      return done;
    });
  }

  /** Whether the branch a thread is on is its placeholder renamed, or was
   *  made in its worktree, as git's logs say: made, and checked out there, by
   *  one command. Another thread or the user may have made one since, which
   *  this one only switched to. */
  private async madeForThread(info: WorktreeInfo, placeholder: string): Promise<boolean> {
    const log = await git(['reflog', 'show', '--date=unix', '--format=%gd%x09%gs', localRef(info.branch)], info.path).catch(() => '');
    const lines = log.split(/\r?\n/).filter(Boolean);
    if (lines.some((line) => line.includes(`renamed ${localRef(placeholder)} to `))) return true;
    const first = /@\{(\d+)\}\tbranch: Created from (.*)$/.exec(lines.at(-1) ?? '');
    // From origin's of the same name: it was there already.
    if (!first || Number(first[1]) < Math.floor(info.createdAt / 1000) || first[2].endsWith(`/${info.branch}`)) return false;
    const here = await git(['reflog', 'show', '--date=unix', '--format=%gd%x09%gs', 'HEAD'], info.path).catch(() => '');
    // The clock can tick over between the two.
    return here.split(/\r?\n/).some((line) => {
      const moved = /@\{(\d+)\}\tcheckout: moving from /.exec(line);
      return moved !== null && Math.abs(Number(moved[1]) - Number(first[1])) <= 2;
    });
  }

  /** Ids of every conversation on `id`'s checkout: itself, direct
   *  conversations on the same project folder, and conversations attached
   *  to the same worktree. Includes ones not loaded this run. */
  async checkoutSharers(id: string): Promise<string[]> {
    const info = this.worktrees.get(id);
    if (!info) return [];
    return this.sharersOfPath(id, info.path);
  }

  /** `id` plus every conversation, loaded or not, whose checkout is `checkoutPath`. */
  private async sharersOfPath(id: string, checkoutPath: string): Promise<string[]> {
    const ids = new Set<string>([id]);
    for (const w of this.worktrees.values()) {
      if (samePath(w.path, checkoutPath)) ids.add(w.id);
    }
    const manifest = await this.loadManifest();
    for (const [otherId, entry] of Object.entries(manifest)) {
      if (entry.pendingRemoval) continue;
      if (samePath(this.checkoutPath(otherId, entry), checkoutPath)) ids.add(otherId);
    }
    return [...ids];
  }

  /**
   * Check out another branch in a conversation's checkout: an existing local
   * branch, a remote-only branch (a local tracking branch is created), or
   * with `create` a new branch at HEAD. Every conversation sharing the
   * checkout moves with it, so all their recorded branches are updated.
   *
   * Refused when a conversation sharing the checkout is working, mid-turn
   * or with a background agent running (`busySessionIds`, which only the
   * renderer knows), when the tree has
   * uncommitted changes, or when the branch is checked out in another
   * worktree. A new branch at HEAD skips the dirty check: no file changes,
   * so the uncommitted work just comes along.
   *
   * Refused for a new branch too while a merge, rebase, cherry-pick or
   * revert is unfinished, which a clean tree doesn't rule out. git forgets a
   * merge or pick on a checkout, so the next commit isn't the merge it looks
   * like; a rebase goes on, and finishing it would move the branch it began
   * on to the commits of the one switched to.
   */
  async switchBranch(
    id: string,
    branch: string,
    opts: { create?: boolean; busySessionIds?: string[] } = {},
  ): Promise<BranchSwitchResult> {
    const info = this.worktrees.get(id);
    if (!info) return { success: false, error: 'This thread is not active.' };
    const name = branch.trim();
    if (!name || name.startsWith('-') || !(await validateBranchName(name))) {
      return { success: false, error: `"${name}" is not a valid branch name.` };
    }
    const create = opts.create === true;
    const cwd = info.path;

    return this.withRepoLock(info.repoPath, async (): Promise<BranchSwitchResult> => {
      const sharers = await this.checkoutSharers(id);
      const busy = new Set(opts.busySessionIds ?? []);
      if (sharers.some((s) => busy.has(s))) {
        return { success: false, error: 'An agent is working in this checkout. Wait for it to finish, then switch.' };
      }

      let hookError: string | undefined;
      try {
        // Already there (e.g. the agent switched in its own shell): nothing to
        // check out, just bring the recorded branch in line.
        if ((await currentBranch(cwd)) !== name) {
          const op = await gitOperation(cwd);
          if (op) return { success: false, error: `A ${op.kind} is in progress in this checkout. Finish or abort it in the Changes tab first, then switch.` };
          const isLocal = await localBranchExists(cwd, name);
          let track: string | undefined;
          if (create) {
            if (isLocal) return { success: false, error: `A branch named "${name}" already exists.` };
          } else if (!isLocal) {
            track = (await remoteTrackingRef(cwd, name)) ?? undefined;
            if (!track) return { success: false, error: `Branch "${name}" doesn't exist.` };
          }

          // Untracked files don't block a checkout unless it would overwrite
          // them, and git refuses that case itself (reported below). Counting
          // them blocked every switch: Grove writes an untracked
          // .claude/settings.local.json into each worktree.
          if (!create && !(await isWorkingTreeClean(cwd, { ignoreUntracked: true }))) {
            return { success: false, error: 'This checkout has uncommitted changes. Commit or stash them first.' };
          }

          if (isLocal) {
            const usedBy = (await worktreeBranches(info.repoPath)).get(name);
            if (usedBy && !samePath(usedBy, cwd)) {
              return { success: false, error: `"${name}" is already checked out in ${usedBy}. A branch can only be checked out in one place.` };
            }
          }

          try {
            await checkoutBranch(cwd, name, { create, track });
          } catch (e) {
            // As in addWorktree(): git moves HEAD once the files are in
            // place, then exits with the post-checkout hook's status.
            if (!(await isOnBranch(cwd, name))) throw e;
            hookError = gitOutput(e) || 'It printed nothing.';
            logger.warn(`The post-checkout hook failed in ${cwd}, now on ${name}: ${hookError}`);
          }
        }
      } catch (e) {
        const err = e as { stderr?: string; message?: string } | null;
        return { success: false, error: (err?.stderr || err?.message || String(e)).trim().slice(0, 500) };
      }

      await this.recordBranch(sharers, name, { created: create });
      return { success: true, branch: name, sessionIds: sharers, ...(hookError === undefined ? {} : { hookError }) };
    });
  }

  /** Where a checkout id (shared/checkout-id.ts) points: the thread's own
   *  worktree, or that of one of its linked projects. */
  private checkout(id: string): { path: string; repoPath: string } | undefined {
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const info = this.worktrees.get(threadId);
    return linkedRepo === null ? info : info?.linked?.find((l) => l.repoPath === linkedRepo);
  }

  /** The commit `branch` points at on origin, from the thread's checkout;
   *  null when it isn't there or origin can't be reached. */
  async remoteHead(id: string, branch: string): Promise<string | null> {
    const info = this.checkout(id);
    if (!info) return null;
    try {
      const out = await gitToOrigin(['ls-remote', 'origin', `refs/heads/${branch}`], info.path, { timeout: FETCH_TIMEOUT_MS });
      return /^([0-9a-f]{40,64})\s/i.exec(out)?.[1].toLowerCase() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Bring a thread's checkout up to date once its PR's branch was updated
   * on GitHub (Update branch, in the PR tab). `from` is where the
   * branch was on origin before.
   *
   * GitHub can move the branch a moment after gh returns, so this waits for
   * it to move first. Then, under the repo lock, it changes the checkout
   * only when nobody is working in it (`isBusy`, for every thread sharing
   * it), it is on `branch`, and it holds exactly `from`: nothing unpushed,
   * nothing missing. So nothing local is lost: a merge update
   * fast-forwards, and a rebase update, whose commits are all new, moves the
   * branch to GitHub's with `reset --keep`, which keeps uncommitted changes
   * and stops rather than overwrite them.
   *
   * `id` names one of the thread's checkouts (shared/checkout-id.ts).
   */
  async catchUpWithRemote(id: string, opts: {
    branch: string;
    from: string | null;
    rebase: boolean;
    isBusy: (sessionId: string) => boolean;
    /** How long to wait for GitHub to move the branch, and how often to look. */
    waitMs?: number;
    pollMs?: number;
  }): Promise<PrUpdateResult> {
    const info = this.checkout(id);
    if (!info) return { pulled: false, skipped: 'other-branch' };
    const deadline = Date.now() + (opts.waitMs ?? 15_000);
    let to: string | null;
    for (;;) {
      to = await this.remoteHead(id, opts.branch);
      if (to && to !== opts.from) break;
      if (Date.now() >= deadline) return { pulled: false, skipped: 'not-yet' };
      await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 1000));
    }
    const target = to;

    return this.withRepoLock(info.repoPath, async (): Promise<PrUpdateResult> => {
      const cwd = info.path;
      // The thread or the link may have gone while GitHub was working.
      if (this.checkout(id)?.path !== cwd) return { pulled: false, skipped: 'other-branch' };
      // A linked project's worktree is the thread's alone.
      const { threadId, linkedRepo } = parseCheckoutId(id);
      const sharers = linkedRepo === null ? await this.checkoutSharers(id) : [threadId];
      if (sharers.some((s) => opts.isBusy(s))) return { pulled: false, skipped: 'busy' };
      if ((await currentBranch(cwd)) !== opts.branch) return { pulled: false, skipped: 'other-branch' };
      try {
        const head = (await git(['rev-parse', 'HEAD'], cwd)).trim().toLowerCase();
        if (!opts.from || head !== opts.from) return { pulled: false, skipped: 'diverged' };
        await gitToOrigin(['fetch', 'origin', `refs/heads/${opts.branch}`], cwd, { timeout: FETCH_TIMEOUT_MS });
        await git(opts.rebase ? ['reset', '--keep', target] : ['merge', '--ff-only', target], cwd);
        return { pulled: true };
      } catch (e) {
        const err = e as { stderr?: string; message?: string };
        return { pulled: false, pullError: (err.stderr || err.message || String(e)).trim().split('\n').slice(-3).join('\n') };
      }
    });
  }

  /**
   * Bring the recorded branch in line with the branch the checkout is on now.
   * The agent (or the user, in a terminal) can run `git checkout` itself,
   * which the app never sees. Every conversation sharing the checkout is
   * updated. Returns null when nothing moved: same branch, detached HEAD
   * (mid-rebase, or a commit checked out), or the conversation is not active.
   * Its linked projects' branches are recorded too, which isn't in the answer.
   */
  async syncBranch(id: string): Promise<BranchSyncResult | null> {
    const links = this.syncLinks(id).catch((e: unknown) => logger.warn(`Could not record the branches of ${id}'s linked projects:`, e));
    try {
      return await this.syncOwnBranch(id);
    } finally {
      await links;
    }
  }

  /** The thread's linked projects that are on another branch than recorded.
   *  One git can't read, or with none checked out, stays as it was. */
  private async movedLinks(id: string): Promise<{ link: LinkedCheckout; now: string }[]> {
    const links = this.worktrees.get(id)?.linked ?? [];
    const now = await Promise.all(links.map((link) => currentBranch(link.path).catch(() => null)));
    return links.flatMap((link, i) => (now[i] && now[i] !== link.branch ? [{ link, now: now[i] }] : []));
  }

  private async syncLinks(id: string): Promise<void> {
    // Looked at outside the lock first, as for the thread's own.
    if ((await this.movedLinks(id)).length > 0) await this.withThreadLock(id, () => this.recordLinkBranches(id));
  }

  /** Call it with the thread's lock held. */
  private async recordLinkBranches(id: string): Promise<void> {
    const moved = await this.movedLinks(id);
    if (moved.length === 0) return;
    for (const { link, now } of moved) link.branch = now;
    await this.withManifest((manifest) => {
      for (const saved of manifest[id]?.linked ?? []) {
        const to = moved.find(({ link }) => samePath(link.path, saved.path));
        if (!to || saved.pendingRemoval || saved.making) continue;
        // Only the branch Grove made may be force-deleted, so which it was
        // is kept when the worktree leaves it, for if it comes back.
        const made = saved.createdBranch ? saved.branch : saved.madeBranch;
        delete saved.createdBranch;
        delete saved.madeBranch;
        saved.branch = to.now;
        if (made === to.now) saved.createdBranch = true;
        else if (made) saved.madeBranch = made;
      }
    });
  }

  private async syncOwnBranch(id: string): Promise<BranchSyncResult | null> {
    const info = this.worktrees.get(id);
    if (!info) return null;
    // Cheap check outside the lock: nearly every call finds nothing to do.
    const seen = await currentBranch(info.path);
    if (!seen || seen === info.branch) return null;

    return this.withRepoLock(info.repoPath, async () => {
      // Re-read under the lock: a switch or removal may have run meanwhile.
      if (this.worktrees.get(id) !== info) return null;
      const name = await currentBranch(info.path);
      if (!name || name === info.branch) return null;
      const sharers = await this.checkoutSharers(id);
      await this.recordBranch(sharers, name);
      return { branch: name, sessionIds: sharers };
    });
  }

  /** Record `name` as the branch of every conversation in `ids`, in memory
   *  and in the manifest. `created` marks a branch Grove just made, which
   *  removal may force-delete (see createdBranches). A switch the agent made
   *  in its own shell never counts: it may have checked out someone's branch. */
  private async recordBranch(ids: string[], name: string, opts: { created?: boolean } = {}): Promise<void> {
    const idSet = new Set(ids);
    for (const w of this.worktrees.values()) {
      if (idSet.has(w.id)) w.branch = name;
    }
    await this.withManifest((manifest) => {
      for (const s of ids) {
        const entry = manifest[s];
        if (!entry) continue;
        entry.branch = name;
        if (opts.created && entry.createdBranches && !entry.createdBranches.includes(name)) {
          entry.createdBranches = [...entry.createdBranches, name];
        }
      }
    });
  }

  getWorktree(id: string): WorktreeInfo | undefined {
    return this.worktrees.get(id);
  }

  /** Each thread in the manifest (not those being removed): its name, as
   *  the sidebar shows it, its project and its agent. For the Usage dialog,
   *  which reads every thread without loading any. */
  async threadLabels(): Promise<Map<string, { title: string; repoPath: string; agent: string }>> {
    const manifest = await this.loadManifest();
    const labels = new Map<string, { title: string; repoPath: string; agent: string }>();
    for (const [id, entry] of Object.entries(manifest)) {
      if (entry.pendingRemoval) continue;
      labels.set(id, { title: entry.displayName || entry.branch, repoPath: entry.repoPath, agent: agentTypeOf(entry) });
    }
    return labels;
  }

  /** Look up a worktree by ID, falling back to the manifest if not in memory. */
  async getWorktreeOrManifest(id: string): Promise<WorktreeInfo | undefined> {
    const mem = this.worktrees.get(id);
    if (mem) return mem;

    const manifest = await this.loadManifest();
    const entry = manifest[id];
    if (!entry || entry.pendingRemoval) return undefined;

    const info: WorktreeInfo = {
      id,
      path: this.checkoutPath(id, entry),
      branch: entry.branch,
      repoPath: entry.repoPath,
      createdAt: entry.createdAt,
      lastActiveAt: entry.lastActiveAt,
      direct: entry.direct,
      ...(entry.noGit ? { noGit: true } : {}),
      displayName: entry.displayName ?? null,
      agentType: agentTypeOf(entry),
      ...linksOf(entry),
    };

    // Cache in memory for subsequent lookups
    this.setWorktree(info);
    return info;
  }

  /** Register a worktree discovered on disk (e.g. surviving a restart) into the internal map so it can be destroyed later. */
  register(info: WorktreeInfo): void {
    if (!this.worktrees.has(info.id)) {
      this.setWorktree(info);
    }
  }

  /** Put a worktree in the in-memory map, and wake what waits for it
   *  (whenRegistered). Every worktree goes in through here. */
  private setWorktree(info: WorktreeInfo): void {
    this.worktrees.set(info.id, info);
    const waiting = this.registrationWaiters.get(info.id);
    if (!waiting) return;
    this.registrationWaiters.delete(info.id);
    for (const wake of waiting) wake(info);
  }

  /** The worktree once it's registered (a new thread's, still being made),
   *  or undefined if `signal` fires first. */
  whenRegistered(id: string, signal: AbortSignal): Promise<WorktreeInfo | undefined> {
    const known = this.worktrees.get(id);
    if (known) return Promise.resolve(known);
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const wake = (info: WorktreeInfo) => {
        signal.removeEventListener('abort', stop);
        resolve(info);
      };
      const stop = () => {
        const waiting = this.registrationWaiters.get(id);
        waiting?.delete(wake);
        if (waiting?.size === 0) this.registrationWaiters.delete(id);
        resolve(undefined);
      };
      let waiting = this.registrationWaiters.get(id);
      if (!waiting) {
        waiting = new Set();
        this.registrationWaiters.set(id, waiting);
      }
      waiting.add(wake);
      signal.addEventListener('abort', stop, { once: true });
    });
  }

  /** Move a worktree folder into REMOVING_DIR of the folder that holds it
   *  (<root>/<hash>/<id>), to be deleted in the background, under a name
   *  no longer than <hash>/<id> was (removingName). Null when it can't be
   *  moved (a file in it is held open, or it isn't there): remove() then
   *  deletes it in place, as it did before. With `part`, moves only that
   *  folder of it, under `name`. */
  private async moveAside(wtPath: string, now = Date.now(), part?: { folder: string; name: string }): Promise<string | null> {
    const from = part ? path.join(wtPath, part.folder) : wtPath;
    const dir = path.join(rootOf(wtPath), REMOVING_DIR);
    const dest = path.join(dir, removingName(part?.name ?? path.basename(wtPath), now));
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.mkdir(dir, { recursive: true });
        await fs.rename(from, dest);
        return dest;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // A background delete that just emptied REMOVING_DIR may have
        // removed it between the mkdir and the rename: make it again.
        if (code === 'ENOENT' && attempt === 1 && (await pathExists(from))) continue;
        // Windows won't move a folder while a file in it is open, if only for
        // a moment (antivirus, or Grove measuring it). A whole worktree is
        // deleted in place instead, which tries again itself.
        if (part && code !== 'ENOENT' && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          continue;
        }
        if (code !== 'ENOENT') logger.info(`Could not move ${from} aside (${code ?? String(e)})`);
        return null;
      }
    }
  }

  /** Delete a folder remove() moved aside (in the delete thread, one folder
   *  at a time), then drop its manifest entry, and REMOVING_DIR and the
   *  project's folder of worktrees if they are now empty. A delete that
   *  fails (a file still held open) leaves the entry for the sweep, and so
   *  does a worktree git hasn't `forgotten`. */
  private finishRemoval(id: string, movedPath: string, hashDir: string, forgotten: boolean): Promise<void> {
    const done = (async () => {
      try {
        await removeTree(movedPath);
      } catch (e) {
        logger.warn(`Could not delete ${movedPath} yet; the sweep will retry: ${String(e)}`);
        return;
      }
      // Only the entry for this folder: removed again meanwhile, it is gone.
      await this.withManifest((manifest) => {
        const entry = manifest[id];
        if (entry?.removingPath !== movedPath) return;
        // Git still has to forget it, or a linked worktree waits on its
        // removal: the sweep does the rest.
        if (!forgotten || entry.linked?.length) delete entry.removingPath;
        else delete manifest[id];
      });
      await removeIfEmpty(path.dirname(movedPath));
      await this.removeEmptyHashDir(hashDir);
      logger.info(`Deleted the files of removed worktree ${id}`);
    })().finally(() => this.finishing.delete(id));
    this.finishing.set(id, done);
    return done;
  }

  /** Delete what is in REMOVING_DIR with no manifest entry: moved there by a
   *  remove() that stopped before it saved where (a quit or crash in
   *  between). Only names moveAside gives (removingName), moved there at
   *  least REMOVING_GRACE_MS ago: a remove() may be about to record a newer
   *  one, and Settings > Git's folder is the user's, so a .removing there
   *  may hold folders of their own. Returns how many. */
  async purgeRemoving(now = Date.now()): Promise<number> {
    const manifest = await this.loadManifest().catch((): ReadonlyManifest => ({}));
    const recorded = new Set(Object.values(manifest).flatMap((e) => (e.removingPath ? [pathKey(e.removingPath)] : [])));
    let purged = 0;
    for (const root of this.worktreeRoots(manifest)) {
      const dir = path.join(root, REMOVING_DIR);
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const folder = path.join(dir, name);
        const movedAt = removingNameTime(name, now);
        if (movedAt === null || now - movedAt < REMOVING_GRACE_MS || recorded.has(pathKey(folder))) continue;
        try {
          await removeTree(folder);
          purged++;
        } catch (e) {
          logger.warn(`Could not delete ${folder}, will retry: ${String(e)}`);
        }
      }
      await removeIfEmpty(dir);
    }
    return purged;
  }

  /** The worktrees made for a thread, its own first: none for one that runs in
   *  the project folder or in another thread's worktree. */
  async ownWorktrees(id: string): Promise<Array<{ path: string; repoPath?: string }>> {
    const info = await this.getWorktreeOrManifest(id);
    if (!info || info.direct || path.basename(info.path) !== id) return [];
    const all = [{ path: info.path }, ...(info.linked ?? []).map((l) => ({ path: l.path, repoPath: l.repoPath }))];
    const there = await Promise.all(all.map((w) => pathExists(w.path)));
    return all.filter((_, i) => there[i]);
  }

  /** The thread, and any that works in its worktree. */
  async threadsIn(id: string): Promise<string[]> {
    const info = await this.getWorktreeOrManifest(id);
    return info ? this.sharersOfPath(id, info.path) : [id];
  }

  /** Delete one folder of a worktree. It is moved out first, so it goes whole
   *  or not at all: a quit meanwhile leaves the rest to purgeRemoving.
   *  `inUse` when it can't be moved, `pending` when it was but some of it
   *  is still on disk, for purgeRemoving. */
  async deleteFolder(wtPath: string, folder: string): Promise<'deleted' | 'inUse' | 'pending'> {
    const name = `${path.basename(wtPath)}-${++this.deletedFolders}`;
    const moved = await this.moveAside(wtPath, Date.now(), { folder, name });
    if (!moved) return (await pathExists(path.join(wtPath, folder))) ? 'inUse' : 'deleted';
    try {
      await removeTree(moved);
    } catch (e) {
      logger.warn(`Could not delete ${moved} yet; the sweep will retry: ${String(e)}`);
      return 'pending';
    }
    await removeIfEmpty(path.dirname(moved));
    return 'deleted';
  }

  /** Resolves once every background delete started so far has finished. */
  async backgroundRemovalsDone(): Promise<void> {
    await Promise.all(this.finishing.values());
  }

  /**
   * Move a worktree folder the app can't account for into the trash instead
   * of deleting it. Such a folder may still hold uncommitted work: a lost or
   * deleted manifest makes every folder look unknown. purgeTrash() deletes
   * it once TRASH_RETENTION_MS has passed. Throws when the folder is locked,
   * like a deletion would, so the sweep retries next time.
   */
  private async moveToTrash(dirPath: string, now = Date.now()): Promise<string> {
    // The trash of the folder the worktree is in (<root>/<hash>/<id>), so
    // the move stays on its drive and is a rename.
    const trash = path.join(rootOf(dirPath), TRASH_DIR);
    await fs.mkdir(trash, { recursive: true });
    const dest = path.join(trash, `${now}-${path.basename(path.dirname(dirPath))}-${path.basename(dirPath)}`);
    await fs.rename(dirPath, dest);
    logger.warn(`Moved unaccounted-for worktree folder ${dirPath} to ${dest}; it will be deleted after ${TRASH_RETENTION_MS / 86_400_000} days`);
    return dest;
  }

  /** Told when the sweep puts a thread's files in the trash, or removes one
   *  whose folder is gone. */
  onThreadsTrashed: (() => void) | null = null;

  /** Move a thread's worktree to the trash and note it, so the user is told
   *  the thread is gone and where its files are. */
  private async trashThreadFolder(name: string, repoPath: string, dirPath: string, linked = false): Promise<void> {
    const moved = await this.moveToTrash(dirPath);
    updateTrashedThreads((all) => [...all, { name, repoPath, path: moved, ...(linked ? { linked: true as const } : {}) }]);
    this.onThreadsTrashed?.();
  }

  /** The threads in the trash the user hasn't closed the notice of. */
  trashedThreads(): TrashedThread[] {
    return (loadTrashedThreads() ?? []).filter((t) => !t.dismissed);
  }

  /** The user can see the notice: the folders' last week starts now, for
   *  those not shown before. */
  trashedThreadsShown(now = Date.now()): TrashedThread[] {
    if (loadTrashedThreads()?.some((t) => t.shownAt === undefined)) {
      updateTrashedThreads((all) => all.map((t) => ({ ...t, shownAt: t.shownAt ?? now })));
    }
    return this.trashedThreads();
  }

  dismissTrashedThreads(): void {
    // Not one the notice couldn't show: only those in the list now.
    if (!loadTrashedThreads()) return;
    // With no folder to delete later, there is nothing more to keep it for.
    updateTrashedThreads((all) => all.filter((t) => t.path).map((t) => ({ ...t, shownAt: t.shownAt ?? Date.now(), dismissed: true })));
  }

  /** Forget the threads whose folders are no longer in the trash. One whose
   *  trash isn't there either (a drive not connected) stays. */
  private async forgetPurged(): Promise<void> {
    const gone = new Set<string>();
    for (const t of loadTrashedThreads() ?? []) {
      if (t.path && !(await pathExists(t.path)) && await pathExists(path.dirname(t.path))) gone.add(t.path);
    }
    if (gone.size > 0) updateTrashedThreads((all) => all.filter((t) => !t.path || !gone.has(t.path)));
  }

  /** Delete trashed folders older than TRASH_RETENTION_MS, from the trash
   *  of every folder that holds worktrees. A thread's is that old once the
   *  user was told of it that long ago: with the app closed for a week, it
   *  would otherwise go before anyone knew. Returns how many. */
  async purgeTrash(now = Date.now()): Promise<number> {
    const manifest = await this.loadManifest();
    const trashed = loadTrashedThreads();
    // Which ones the user was told of can't be read: nothing goes until it can.
    if (!trashed) return 0;
    const told = new Map(trashed.flatMap((t) => (t.path ? [[pathKey(t.path), t.shownAt ?? Infinity] as const] : [])));
    let purged = 0;
    for (const root of this.worktreeRoots(manifest)) {
      const trash = path.join(root, TRASH_DIR);
      let names: string[];
      try {
        names = await fs.readdir(trash);
      } catch {
        continue;
      }
      for (const name of names) {
        const match = TRASH_NAME.exec(name);
        if (!match || now - (told.get(pathKey(path.join(trash, name))) ?? Number(match[1])) < TRASH_RETENTION_MS) continue;
        try {
          await removeTree(path.join(trash, name));
          purged++;
        } catch (e) {
          logger.warn(`Could not purge ${name} from the worktree trash, will retry: ${e}`);
        }
      }
    }
    await this.forgetPurged();
    return purged;
  }

  /** Put a linked worktree the sweep can't account for in the trash, kept
   *  a while as an orphaned thread's is, and let its project's git forget
   *  it. `name` is the thread's, `threadStays` whether it is still there. */
  private async trashLink(name: string, link: Readonly<LinkedCheckout>, threadStays = true): Promise<void> {
    await this.withRepoLock(link.repoPath, async () => {
      if (await pathExists(link.path)) await this.trashThreadFolder(name, link.repoPath, link.path, threadStays);
      await this.unlockWorktree(link.repoPath, link.path);
      try { await this.forgetWorktree(link.repoPath, link.path); } catch { /* the project may be gone */ }
    });
  }

  /**
   * Drop linked worktrees that are gone: the folder deleted, or no longer a
   * worktree its project's git lists (a folder still there goes to the
   * trash). A project git can't read right now (moved, or on a drive that
   * isn't connected) is left for the next sweep. Returns how many.
   */
  async cleanupOrphanLinks(): Promise<number> {
    const manifest = await this.loadManifest();
    const listed = new Map<string, Map<string, string> | null>();
    const listedIn = async (repoPath: string): Promise<Map<string, string> | null> => {
      if (!listed.has(repoPath)) {
        const output = await git(['worktree', 'list', '--porcelain'], repoPath).catch(() => null);
        listed.set(repoPath, output === null ? null : parseWorktreeList(output));
      }
      return listed.get(repoPath) ?? null;
    };
    const dropped = new Map<string, Set<string>>();
    let halfMade = 0;
    for (const [id, entry] of Object.entries(manifest)) {
      if (entry.pendingRemoval) continue;
      halfMade += await this.clearHalfMadeLinks(id);
      for (const link of entry.linked ?? []) {
        if (link.pendingRemoval || link.making) continue;
        const gitWorktrees = await listedIn(link.repoPath);
        if (!gitWorktrees) continue;
        const there = await pathExists(link.path);
        if (there) {
          try {
            if (await findListed(gitWorktrees, link.path)) continue;
          } catch (e) {
            logger.warn(`Could not check whether git lists ${link.path}; leaving it: ${String(e)}`);
            continue;
          }
        }
        // On a drive that isn't connected: not gone, only away. As
        // cleanupOrphans leaves a thread's own worktree there.
        if (!there && await this.linkOutOfReach(link)) continue;
        logger.warn(`Found orphan linked worktree of ${id}: ${link.path}`);
        try {
          await this.trashLink(entry.displayName || entry.branch, link);
        } catch (e) {
          logger.error(`Failed to move orphan linked worktree ${link.path} to the trash:`, e);
          continue;
        }
        if (!dropped.has(id)) dropped.set(id, new Set());
        dropped.get(id)!.add(pathKey(link.path));
      }
    }
    if (dropped.size === 0) return halfMade;
    for (const [id, paths] of dropped) {
      const live = this.worktrees.get(id);
      if (!live) continue;
      const kept = (live.linked ?? []).filter((l) => !paths.has(pathKey(l.path)));
      if (kept.length > 0) live.linked = kept;
      else delete live.linked;
    }
    return halfMade + await this.withManifest((m) => {
      let count = 0;
      for (const [id, paths] of dropped) {
        const entry = m[id];
        if (!entry?.linked) continue;
        const kept = entry.linked.filter((l) => !paths.has(pathKey(l.path)));
        count += entry.linked.length - kept.length;
        if (kept.length > 0) entry.linked = kept;
        else delete entry.linked;
      }
      return count;
    }, (count) => count > 0);
  }

  /**
   * Detect orphan worktrees in the manifest that are no longer valid.
   * Called on startup to clean up after crashes.
   */
  async cleanupOrphans(repoPath: string): Promise<number> {
    // Get list of known worktrees from git
    let gitWorktrees: Map<string, string>;
    try {
      gitWorktrees = parseWorktreeList(await git(['worktree', 'list', '--porcelain'], repoPath));
    } catch {
      return 0;
    }

    // The folders are checked first and the orphans dropped together after,
    // so no other change to the manifest waits on this I/O.
    const orphans: string[] = [];
    const gone: string[] = [];
    /** Those with no folder left, for the notice. */
    const lost = new Map<string, TrashedThread>();
    for (const [id, entry] of Object.entries(await this.loadManifest())) {
      if (entry.repoPath !== repoPath) continue;
      if (entry.direct) continue; // Direct sessions have no worktree to clean up
      if (entry.pendingRemoval) continue; // handled by processPendingRemovals

      const wtPath = this.checkoutPath(id, entry);

      let dirExists = true;
      try {
        await fs.access(wtPath);
      } catch (e) {
        // Only a missing directory is an orphan. Any other error (a lock,
        // permissions) says nothing about it: leave the entry for next time.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') continue;
        // Nor does a worktree folder that isn't there (a drive not
        // connected yet).
        if (entry.path && !(await pathExists(rootOf(wtPath)))) continue;
        dirExists = false;
      }

      let block: string | undefined;
      try {
        block = await findListed(gitWorktrees, wtPath);
      } catch (e) {
        logger.warn(`Could not check whether git lists ${wtPath}; leaving it: ${String(e)}`);
        continue;
      }

      const gitKnows = block !== undefined;
      if (!dirExists || !gitKnows) {
        logger.warn(`Found orphan worktree: ${id} (dir=${dirExists}, git=${gitKnows})`);
        // Its linked projects' worktrees go with it, to the trash too: they
        // may hold work. One on a drive that isn't connected keeps the
        // entry for the next sweep, or git would lose its lock on it.
        let away = false;
        for (const link of entry.linked ?? []) {
          if (!(await pathExists(link.path)) && await this.linkOutOfReach(link)) away = true;
        }
        if (away) {
          logger.info(`Orphan ${id} has a linked worktree on a drive that isn't connected; will retry next sweep`);
          continue;
        }
        try {
          for (const link of entry.linked ?? []) await this.trashLink(entry.displayName || entry.branch, link, false);
        } catch (e) {
          logger.error(`Failed to move orphan ${id}'s linked worktrees to the trash:`, e);
          continue; // keep the entry; retry next sweep
        }
        if (dirExists) {
          // git no longer lists it, but the folder may still hold work.
          try {
            await this.trashThreadFolder(entry.displayName || entry.branch, repoPath, wtPath);
          } catch (e) {
            logger.error(`Failed to move orphan ${wtPath} to the trash:`, e);
            continue; // keep the entry; retry next sweep
          }
        }
        // Deleted while its folder is there: unlocked, so git can forget it.
        if (!dirExists) {
          await this.unlockWorktree(repoPath, wtPath);
          const branch = block && (/^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? entry.branch);
          lost.set(id, { name: entry.displayName || entry.branch, repoPath, ...(branch ? { branch } : {}) });
        }
        orphans.push(id);
        gone.push(wtPath);
      }
    }

    const dropped: string[] = [];
    // With the repository's lock: a folder gone because remove() just moved
    // it is marked as being removed by then, and its thread isn't lost.
    await this.withRepoLock(repoPath, () => this.withManifest((manifest) => {
      for (const id of orphans) {
        // Removed meanwhile, or being removed (processPendingRemovals' now).
        if (!manifest[id] || manifest[id].pendingRemoval) continue;
        delete manifest[id];
        dropped.push(id);
        logger.info(`Cleaned orphan: ${id}`);
      }
    }, () => dropped.length > 0));
    const cleaned = dropped.length;
    const told = dropped.flatMap((id) => lost.get(id) ?? []);
    if (told.length > 0) {
      updateTrashedThreads((all) => [...all, ...told]);
      this.onThreadsTrashed?.();
    }

    if (cleaned > 0) {
      for (const wtPath of gone) {
        await this.forgetWorktree(repoPath, wtPath)
          .catch((e: unknown) => logger.warn(`Could not make git forget ${wtPath}: ${String(e)}`));
      }

      // Clean up empty repoHash directories
      for (const hashDir of new Set(gone.map((p) => path.dirname(p)))) await this.removeEmptyHashDir(hashDir);
    }

    return cleaned;
  }

  /**
   * Background sweep: scan the entire worktrees directory for stale entries.
   * Cleans up:
   *  1. Manifest entries whose worktree dir no longer exists or git doesn't know about
   *  2. Directories on disk that aren't in the manifest (leftover from crashes)
   *  3. Empty repo-hash directories
   * Skips any worktree that has an active in-memory session.
   */
  async sweepStaleWorktrees(): Promise<number> {
    let totalCleaned = 0;
    const root = this.getWorktreeRoot();

    // Ensure root exists
    try {
      await fs.access(root);
    } catch {
      return 0;
    }

    // Nothing goes while the manifest can't be read: it says what there is.
    await this.loadManifest();

    // Phase 0: finish removals that were deferred because the directory was
    // locked, and empty the trash of folders past their retention.
    try {
      totalCleaned += await this.processPendingRemovals();
    } catch (e) {
      logger.warn('Sweep: failed to process pending removals:', e);
    }
    await this.purgeTrash();
    await this.purgeRemoving();

    const manifest = await this.loadManifest();

    // Collect unique repo paths from manifest (non-direct entries only)
    const repoPaths = new Set<string>();
    for (const entry of Object.values(manifest)) {
      if (!entry.direct && !entry.pendingRemoval) {
        repoPaths.add(entry.repoPath);
      }
    }

    // Phase 1: run per-repo orphan cleanup for every known repo
    for (const repoPath of repoPaths) {
      try {
        const cleaned = await this.cleanupOrphans(repoPath);
        totalCleaned += cleaned;
      } catch (e) {
        logger.warn(`Sweep: failed to clean orphans for ${repoPath}:`, e);
      }
    }

    // Phase 1b: linked projects' worktrees that are gone.
    try {
      totalCleaned += await this.cleanupOrphanLinks();
    } catch (e) {
      logger.warn('Sweep: failed to clean orphan linked worktrees:', e);
    }

    // Phase 2: scan for directories on disk that aren't tracked in the manifest at all.
    // Only in the data folder. Settings > Git's folder is the user's: it may
    // hold their own folders, or another Windows account's worktrees that this
    // manifest doesn't list. There only the manifest says what is Grove's
    // (phase 1).
    const activeIds = new Set([...this.worktrees.keys(), ...this.creating]);
    const freshManifest = await this.loadManifest(); // re-read after phase 1 mutations

    try {
      const hashDirs = await fs.readdir(root);
      for (const hashDir of hashDirs) {
        // .removing holds folders being deleted, each in the manifest
        // (removingPath): not project folders, and not orphans to trash.
        if (hashDir === MANIFEST_FILE || hashDir === TRASH_DIR || hashDir === REMOVING_DIR) continue;
        const hashDirPath = path.join(root, hashDir);
        const stat = await fs.stat(hashDirPath).catch(() => null);
        if (!stat?.isDirectory()) continue;

        const entries = await fs.readdir(hashDirPath);
        for (const entry of entries) {
          if (entry === CONFIG_FILE) continue;
          const entryPath = path.join(hashDirPath, entry);
          if (entry === LEGACY_NPM_CACHE_DIR) {
            // Installs use the user's own cache now.
            try {
              await removeDirectory(entryPath);
              logger.info(`Sweep: deleted the old npm cache ${entryPath}`);
            } catch (e) {
              logger.warn(`Sweep: could not delete the old npm cache ${entryPath}, will retry: ${e}`);
            }
            continue;
          }
          const entryStat = await fs.stat(entryPath).catch(() => null);
          if (!entryStat?.isDirectory()) continue;

          // If this directory ID is not in the manifest and not an active session, remove it.
          // Checked live, not just against the snapshot: a conversation may
          // have been created while this loop awaited.
          const live = activeIds.has(entry) || this.creating.has(entry) || this.worktrees.has(entry);
          if (!freshManifest[entry] && !live) {
            try {
              await this.moveToTrash(entryPath);
              totalCleaned++;
            } catch {
              logger.warn(`Sweep: directory busy, will retry next sweep: ${entryPath}`);
            }
          }
        }

        // Clean up empty hash directory
        try {
          const remaining = (await fs.readdir(hashDirPath)).filter((e) => e !== CONFIG_FILE);
          if (remaining.length === 0) {
            await fs.rm(hashDirPath, { recursive: true, force: true });
          }
        } catch { /* ignore */ }
      }
    } catch (e) {
      logger.warn('Sweep: failed to scan worktree root:', e);
    }

    // Direct entries are left alone, even when their project folder isn't
    // there: it may be on a drive that isn't connected, or is still locked,
    // and the entry is all that ties the thread to its name and conversation.
    // They go with the thread, or with the project (forgetDirectThreads).

    if (totalCleaned > 0) {
      logger.info(`Sweep: cleaned ${totalCleaned} stale worktree(s)`);
    }

    return totalCleaned;
  }

  /**
   * Find node_modules in a sibling worktree for the same repo.
   * Returns the path to node_modules if found, or null.
   */
  async findSiblingNodeModules(repoPath: string, excludeId: string): Promise<string | null> {
    const hash = this.repoHash(repoPath);
    const repoDir = path.join(this.getWorktreeRoot(), hash);

    try {
      const entries = await fs.readdir(repoDir);
      for (const entry of entries) {
        if (entry === CONFIG_FILE || entry === LEGACY_NPM_CACHE_DIR || entry === excludeId) continue;
        const nmPath = path.join(repoDir, entry, 'node_modules');
        try {
          const stat = await fs.stat(nmPath);
          if (stat.isDirectory()) return nmPath;
        } catch { /* doesn't exist */ }
      }
    } catch { /* repoDir doesn't exist yet */ }

    return null;
  }

  /** Write the files an agent needs in a worktree (Claude Code's local
   *  settings, say), for a conversation switched to that agent. */
  async writeAgentSettings(wtPath: string, repoPath: string, adapterType: string): Promise<void> {
    await this.generateAdapterSettings(wtPath, repoPath, adapterType);
  }

  private async generateAdapterSettings(wtPath: string, repoPath: string, adapterType?: string): Promise<void> {
    const adapter = adapterType ? adapterRegistry.get(adapterType) : adapterRegistry.getDefault();
    if (!adapter) {
      // Another agent's files would be wrong here, and its thread can't start anyway.
      logger.warn(`[WorktreeManager] Agent "${adapterType}" isn't registered, so no agent settings are written`);
    } else if (adapter.generateWorktreeSettings) {
      await adapter.generateWorktreeSettings(wtPath, repoPath);
    } else {
      logger.debug(`[WorktreeManager] Adapter "${adapter.id}" has no worktree settings to generate`);
    }
    // Grove's own files, not the user's: keep them out of Changes and commits.
    if (adapter?.generatedFiles?.length) {
      try {
        await excludeFromGit(wtPath, adapter.generatedFiles);
      } catch (err) {
        logger.warn(`[WorktreeManager] Could not add ${adapter.generatedFiles.join(', ')} to git's exclude list:`, err);
      }
    }
  }
}

export const worktreeManager = new WorktreeManager(() => getSettings().worktreeFolder);
