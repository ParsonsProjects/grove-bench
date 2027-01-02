import { app, ipcMain, BrowserWindow, dialog, shell } from 'electron';
import { BACKGROUND_LIMIT_MS, isSkipped } from './process-host.js';
import { inBackground } from './background-work.js';
import { IPC, isPermissionMode, PUSH_STOPPED } from '../shared/types.js';
import { commandFor } from '../shared/shell-command.js';
import { parseCheckoutId, threadOf } from '../shared/checkout-id.js';
import type { BranchSwitchResult, ClaudeAccountPreview, ClaudeAccountSetting, BranchSyncResult, ConversationGoal, CreateSessionOpts, EventHistoryPage, ThreadUsage, OpenPrSummary, PrDetails, PrReference, ThreadReference, ReviewRequest, PrerequisiteStatus, PermissionDecision, PluginPlace, RegistryAgentSummary, SessionInfo, SkillDefinition, SkillReach, WorktreeInfo, LinkedCheckout, PrActionResult, PrMergeRequest, PrUpdateResult } from '../shared/types.js';
import { errorMessage } from '../shared/error-message.js';
import { NOT_ON_GITHUB } from '../shared/github-links.js';
import { linkedProjectNotes, threadProjects } from './linked-projects.js';
import { leftRunningNote, runSetupCommand, setupCommand, setupCommandFailed } from './setup-command.js';
import { linkBase, linkHookFailed, linkProject, linkSubmodules, planLinks } from './link-project.js';
import { linkChangeNote, setupNote } from './session-config.js';
import { sessionManager } from './agent-session.js';
import { whenReadable } from './session-event-store.js';
import { threadPreview } from './session-previews.js';
import { SETUP_QUIT } from './session-types.js';
import { todaySpend } from './session-limits.js';
import { deletePrBranch, isCommitSha, isMergeMethod, prActionOptions, prMerge, prSetAutoMerge, prSetDraft, prSetOpen, prReply, prSetResolved, prTarget, prUpdateBranch, isReviewThreadId, parseReply, type PrTarget } from './pr-actions.js';
import { searchEvents, togetherFirst, findEventIndexByUuid, firstUserPrompt, type EventSearchOptions } from './event-search.js';
import { isFollowUpPriority } from '../shared/follow-ups.js';
import { decideAutoName } from './session-auto-name.js';
import { eventsAgentMaySee } from './agent-handoff.js';
import { cleanUserGoal, generateGoal, goalInputFromEvents, type GoalInput } from './session-goal.js';
import { launchEditor } from './editor-launch.js';
import { worktreeManager } from './worktree-manager.js';
import { apiKeyState, checkCorePrerequisites, checkGh } from './prerequisites.js';
import { canStoreApiKey, clearApiKey, deleteSavedApiKey, hasApiKey, parseApiKey, saveApiKey, sealSecret } from './credentials.js';
import { checkNewBranch } from './new-branch.js';
import { adapterRegistry, registerClaudeAccount } from './adapters/index.js';
import { claudeAccounts, isClaudeAccountId, newClaudeAccount } from './adapters/claude-accounts.js';
import type { AgentAdapter } from './adapters/types.js';
import { agentForProject, namedBackgroundModel, recordedAgent } from './background-tasks.js';
import { branchExistsAnywhere, worktreeBranches, listBranches, getDefaultBranch, knownDefaultBranch, git, fileDiff, isTracked, patchResult, patchOverLimit, isPushRefused, fetchAfterStop, remoteTrackingRef, MAX_TEXT_FILE_BYTES, resolveMergeBase, blobLines, hashWorkingFiles, listProjectFiles, revertFile, gitOperation, continueGitOperation, abortGitOperation, synthesizeUntrackedDiff, gitPath, changedSinceListed, detectBinaryDiff, imageExtFor, looksBinary, textLines, stageFile, unstageFile, readStaged, commit, push, syncStatus, branchCommits, commitsSince, looseCommits, isRepoGone, MissingBaseError, logCommits, rebaseOnto, cherryPick, squashSince, currentBranch, recentCheckouts, getGitIdentity, gitVersion, DRAWN_DIFF, literal, imageAt, imageDiff, fileDiffBetween, COMMIT_ID, isRefArg } from './git.js';
import { inspectProjectFolder, projectKind } from './project-path.js';
import { bringOver, leftBehind } from './moved-project.js';
import { projectPickerStart } from './folder-picker.js';
import { cloneProject, createProject, stopClone } from './new-project.js';
import { publishChoices, publishProject, pushBase, readyToPush } from './publish-project.js';
import type { PublishOpts } from '../shared/publish.js';
import { prsForBranches, prCreate, prDetails, prReviewComments, prJobLog, prRerunFailed, ghLogin, ghReason, isNetworkError, isNoRemoteError, isNotGithubError, isRateLimitError, openPrs, reviewRequestedPrs, GH_OFFLINE_COOLDOWN_MS, GH_OFFLINE_MESSAGE, GH_RATE_LIMITED_MESSAGE } from './gh.js';
import { tempBranchName, isTempBranch, generateBranchName } from './branch-name.js';
import { displayTextFromSent } from '../shared/prompt-text.js';
import { EMPTY_THREAD_ITEMS, threadItems } from '../shared/thread-items.js';
import { downloadImage, openAttachedFile, parseImageSource, readAttachedFile, removeAttachments, showAttachedFileInFolder, showImageInFolder } from './attachments.js';
import { folderHolding, locateChangedFile, normalizeAgentPath, openWorktreeFile, readForMessage, resolveWorktreeFile, showWorktreeFileInFolder } from './worktree-files.js';
import { generateCommitMessage } from './commit-message.js';
import { JobAttempts } from './job-attempts.js';
import { clearPlainModelKey, listPlainModels, parsePlainModelServer, plainModelFor, plainModelKeyState, savePlainModelKey, testPlainModel } from './plain-model.js';
import { exportFileName, threadJson, threadMarkdown, type ThreadExportInfo } from './thread-export.js';
import { threadReference } from './thread-reference.js';
import { readCsvMarks, usageCsv, usageFileName } from './usage-csv.js';
import type { MemoryCompactionOptions, PreviewBounds, PreviewCommand, PreviewPageKind, PtySpawnResult } from '../shared/types.js';
import type { ProjectCopyFiles, ThreadDiskUsage, FreeSpaceResult, BranchCommitsResult, ChangedFileLocation, CheckpointDiffScope, FileDiffResult, GitOperation, GitOpResult, FileLinesResult, GitStatusOptions, GitStatusResult, GitStatusEntry, ChangedFile, FileDiffOptions, OpenWorktreeFileResult, KeptBranch, LinkedProjectStatus, PrCreateOpts, PrReviewComment, PrReviewSubmitResult, SyncPr } from '../shared/types.js';
import { parsePrReviewSubmit, submitPrReview } from './pr-review.js';
import { shouldAnnounce, showOsNotification, showTestNotification } from './notifications.js';
import { parseDiffRaw, parseGitStatusPorcelain, parseNumstat, parseRawRecords } from './git-status-parser.js';
import { appLogPath, logger } from './logger.js';
import { readAppLog } from './app-log.js';
import { terminalManager } from './terminal.js';
import { foundShells, shellToStart } from './terminal-shell.js';
import { previewManager } from './preview.js';
import { applyUpdateSettings, checkForUpdate, downloadUpdate, getUpdateState, restartToUpdate } from './auto-updater.js';
import * as settings from './settings.js';
import { catalogs, installFor, launchFor } from './catalogs.js';
import { ACP_PRESETS } from './adapters/acp/presets.js';
import * as skillSuggestions from './skill-suggestions.js';
import * as memory from './memory.js';
import * as memoryCompact from './memory-compact.js';
import * as memorySearch from './memory-search.js';
import * as bookmarks from './bookmarks.js';
import * as followUps from './follow-ups.js';
import type { SkillRunTarget } from '../shared/skill-schedules.js';
import { deleteSchedule, listSchedules, recordScheduleRun, saveSchedule } from './skill-schedules.js';
import { linkSkills, setSkillReach, skillSharing } from './skill-sharing.js';
import { skillMissing } from './skill-check.js';
import { CLAUDE_SKILL_DIRS, markWorktreeOnly, readSkillFile, readsSharedSkills, saveSkillFile, type SkillDirs } from './skills.js';
import { accountLinkDirs } from './session-skills.js';
import { listProjects, loadSeenFollowUpsCopies, saveSeenFollowUpsCopies, lastAddedProject, rememberProject, forgetProject, forgetSkillSuggestions, removedProjects, loadOpenTabs, saveOpenTabs, loadSessionSort, saveSessionSort, loadBoardViews, saveBoardViews, loadSidebarViews, saveSidebarViews, loadSidebarViewFolds, saveSidebarViewFolds, loadSidebarWidth, saveSidebarWidth, loadCollapsedPanels, saveCollapsedPanels, loadCollapsedFollowUpProjects, saveCollapsedFollowUpProjects, loadConversationGroups, saveConversationGroups, saveUnreadSessionIds, loadUnreadSessionIds, saveTodoSessionIds, loadTodoSessionIds, savePinnedSessionIds, loadPinnedSessionIds, saveSnoozedSessions, loadSnoozedSessions, loadPrerequisiteCache, savePrerequisiteCache, loadUsageSnapshot, forgetAgentSignIn } from './app-state.js';
import { logRendererError } from './crash-handling.js';
import { freezeLog } from './freeze-log.js';
import { isThreadId } from './session-event-store.js';
import { perfSteps, logWindowTiming } from './perf-steps.js';
import { recordTrace, lastTracePath } from './perf-trace.js';
import { perfLogPath } from './perf-log.js';
import { mayUseProjectSettings, trustOwnChange } from './project-trust.js';
import { matchCopyFiles, unignoredFiles } from './copy-files.js';
import { ignoredFiles, measureTree, refilledFolders } from './disk-usage.js';
import { branchNamingRule, chosenBaseBranch } from '../shared/project-settings.js';
import { detectPackageManager, installDependencies, type PackageManager } from './deps-install.js';
import { commandLine, hasSubmodules, initSubmodules, readSubmoduleConfig, submoduleArgs, submoduleCommits, submoduleEnv } from './worktree-submodules.js';
import { applyAttentionBadge } from './attention-badge.js';
import { closeToTray } from './close-to-tray.js';
import { replaceMisspelling, addWordToDictionary } from './spellcheck.js';
import crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import { pathExists } from './fs-utils.js';
import { within } from './within.js';
import { samePath } from '../shared/project-path.js';
import { projectName } from '../shared/project-name.js';
import { isPathInside } from './agent-utils.js';
import { isMarkdownFile } from '../shared/attachments.js';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';

/** App-level lifecycle signals from the renderer (e.g. 'restore-complete'). */
export const appEvents = new EventEmitter();

/** Buffer for events emitted before the session object exists (worktree creation, npm install).
 *  These are sent live via IPC but not persisted — the AGENT_HISTORY handler
 *  prepends them so the renderer's history replay can show them. */
const prelaunchEvents = new Map<string, import('../shared/types.js').AgentEvent[]>();
/** The new threads behind them, for a window that lists the threads meanwhile
 *  (a reload). */
const settingUp = new Map<string, SessionInfo>();
/** The ones before those: threads whose checks still run, and when they end. */
const beingChecked = new Map<string, { info: SessionInfo; done: Promise<void> }>();

/** Build the prelaunch-prefixed event array — the index space that all eventIndex
 *  values (search hits, bookmark anchors) refer to. Keep search and uuid lookups
 *  using this single builder so their index spaces never drift apart. */
function prelaunchPrefixedEvents(sessionId: string): import('../shared/types.js').AgentEvent[] {
  const prelaunch = prelaunchEvents.get(sessionId) ?? [];
  const history = sessionManager.getEventHistory(sessionId);
  return prelaunch.length > 0 ? [...prelaunch, ...history] : history;
}

/** Control values the renderer chose for a new conversation: string values
 *  only, and never the mode, which travels as permissionMode. */
function sanitizeControls(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && k !== 'permissionMode') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Automatic branch renames per session this run: in flight, or how many
 *  attempts have been made. Bounded so a failing agent isn't asked again on
 *  every turn. */
const branchAutoNameInFlight = new Set<string>();
const branchAutoNameAttempts = new JobAttempts('branchNames');
/** Names generated but not applied because a turn had started; used on the
 *  next try instead of asking the agent again. */
const branchAutoNamePending = new Map<string, string>();
const MAX_BRANCH_AUTO_NAME_ATTEMPTS = 2;

/** Conversations whose goal is being generated, and how many automatic
 *  tries each has had this run. Bounded like branch names, so a failing
 *  agent isn't asked again after every turn. */
const goalInFlight = new Set<string>();
const goalAutoAttempts = new JobAttempts('goals');
const MAX_GOAL_AUTO_ATTEMPTS = 2;

/** Longest idle sleep loop line written to the app log (APP_LOG_IDLE). */
export const IDLE_LOG_MAX_CHARS = 500;

/** Generate a goal from a conversation's messages on its own agent and save
 *  it, unless the goal changed from `current` meanwhile. Resolves to the
 *  saved goal, or null when it wasn't saved. `substitute`: the agent the user
 *  picked for a conversation whose agent is gone (recordedAgent). */
async function generateAndSaveGoal(sessionId: string, current: ConversationGoal, input: GoalInput, substitute?: string): Promise<ConversationGoal | null> {
  const live = sessionManager.getSession(sessionId);
  const adapter = plainModelFor('goals') ?? live?.adapter ?? await recordedAgent(sessionId, substitute);
  const cwd = live?.worktreePath ?? (await worktreeManager.getWorktreeOrManifest(sessionId))?.path;
  if (!cwd) throw new Error('The thread\'s folder could not be found');
  const text = await generateGoal(input, adapter, cwd);
  return worktreeManager.saveGoal(sessionId, text, 'auto', current);
}

/** Search a session in prelaunchPrefixedEvents' index space, using the cached
 *  search index for the history instead of scanning the combined array. */
function searchPrefixedHistory(sessionId: string, query: string, limit: number, opts: EventSearchOptions = {}): import('../shared/types.js').EventSearchHit[] {
  const prelaunch = prelaunchEvents.get(sessionId) ?? [];
  const hits = sessionManager.searchEventHistory(sessionId, query, limit, opts);
  if (prelaunch.length === 0) return hits;
  // Prelaunch events sit before the history, so they hold the oldest matches.
  const shifted = hits.map((h) => ({ ...h, eventIndex: h.eventIndex + prelaunch.length }));
  // A prelaunch event holding the query as typed still outranks a later one
  // holding its words apart.
  if (shifted.length >= limit && !shifted.some((h) => h.wordsApart)) return shifted;
  return togetherFirst([...shifted, ...searchEvents(prelaunch, query, limit, opts)]).slice(0, limit);
}

/** Latest AGENT_HISTORY_SEARCH_ALL request; older ones stop at their next yield. */
let searchAllGeneration = 0;

/**
 * Resolve a user/agent-supplied file path to a worktree-relative path, stripping Docker
 * container prefixes and absolute host prefixes, and rejecting path traversal outside the worktree.
 */
function sanitizeWorktreeRelPath(worktreePath: string, filePath: string): { relPath: string; resolved: string } {
  // Strip Docker container paths (/workspace/...) and make relative
  let relPath = filePath.replace(/^\/workspace\//, '');
  const normalWt = path.normalize(worktreePath) + path.sep;
  if (path.normalize(relPath).startsWith(normalWt)) {
    relPath = path.relative(worktreePath, relPath);
  }
  const resolved = path.resolve(worktreePath, relPath);
  if (!path.normalize(resolved).startsWith(normalWt)) {
    throw new Error('Path traversal not allowed');
  }
  return { relPath, resolved };
}

/** Where the link at `file` leads, which is all git has of one, or null when
 *  it isn't a link. Reading the file instead would follow it, out of the
 *  worktree too. */
const linkTarget = (file: string) => fs.readlink(file).catch(() => null);

/** The Changes tab's `git status`, which runs in the background. Without
 *  git's optional locks, as git-status's "Background refresh" advises: else
 *  it rewrites the index as it reads, and that lock can make a git command
 *  typed in the terminal meanwhile fail ("index.lock exists"). The diffs
 *  after it still can, once, after files change: diff ignores the setting.
 *  --ignore-submodules=untracked: a checked-out submodule still shows as
 *  changed when a file git tracks in it is, but git doesn't walk each
 *  submodule's folders for new files on every refresh. `submoduleFiles` has
 *  it do so, for the checks before a worktree is deleted. */
const statusGit = (cwd: string, timeout?: number, submoduleFiles = false) => git(['status', '--porcelain=v1', '-z', '--untracked-files=all', `--ignore-submodules=${submoduleFiles ? 'none' : 'untracked'}`], cwd, { optionalLocks: false, timeout });

/** Shown in Changes when git was still reading after BACKGROUND_LIMIT_MS. */
const GIT_DID_NOT_ANSWER = `git was still reading after ${BACKGROUND_LIMIT_MS / 60_000} minutes, so it was stopped. The project's drive may be slow or not answering.`;

/** A git timeout the window asked for, in ms: a positive number, or none. */
function requestedTimeout(ms: unknown): number | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** Put `git diff --numstat -z` line counts on the rows they are about. */
function addLineCounts(entries: GitStatusEntry[], numstat: string): void {
  const stats = new Map(parseNumstat(numstat).map(s => [s.path, s]));
  for (const entry of entries) {
    const stat = stats.get(entry.filePath);
    // A new file has none: git counts one taken out of the index as deleted.
    if (stat && !stat.binary && entry.status !== 'untracked') {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
    }
  }
}

/** What git ignores that goes with a worktree (disk-usage.ts), for the checks
 *  before it is deleted: only what there is some of. */
async function ignoredWithWorktree(cwd: string, repoPath: string, timeout?: number): Promise<Pick<GitStatusResult, 'ignored' | 'changedCopies'>> {
  const { ignored, changedCopies } = await ignoredFiles(cwd, repoPath, await worktreeManager.copyPatterns(repoPath), { timeout });
  return { ...(ignored.length > 0 ? { ignored } : {}), ...(changedCopies.length > 0 ? { changedCopies } : {}) };
}

/** How many files these rows are of: one partly staged has two. */
const filesIn = (entries: GitStatusEntry[]) => new Set(entries.map(e => e.filePath)).size;

/** Attach each row's line counts as a sidebar hint, and return the diff since
 *  HEAD most come from, whose `--raw` records say what HEAD has. A file with
 *  some of its changes staged has two rows, each counted by its own diff.
 *  Scoped to the changed paths so this doesn't walk the whole tree after every
 *  agent edit; falls back to the full diff when the path list would be
 *  unreasonably long for a command line. Best-effort (e.g. no HEAD yet). */
async function attachNumstat(cwd: string, entries: GitStatusEntry[], timeout?: number): Promise<string> {
  let sinceHead = '';
  try {
    const paths = new Set<string>();
    for (const e of entries) {
      paths.add(e.filePath);
      if (e.origPath) paths.add(e.origPath);
    }
    // -z: names as the -z status entries have them, a rename under its new
    // name rather than "a => b", and a name outside ASCII unquoted.
    const only = paths.size <= 200 ? ['--', ...[...paths].map(literal)] : [];
    const counts = (...what: string[]) => git(['diff', ...DRAWN_DIFF, ...what, ...only], cwd, { timeout });
    sinceHead = await counts('--raw', '--no-abbrev', '--numstat', '-z', 'HEAD');
    const tracked = entries.filter(e => e.status !== 'untracked');
    const staged = new Set(tracked.filter(e => e.staged).map(e => e.filePath));
    const partly = new Set(tracked.filter(e => !e.staged && staged.has(e.filePath)).map(e => e.filePath));
    addLineCounts(tracked.filter(e => !partly.has(e.filePath)), sinceHead);
    if (partly.size > 0) {
      const rows = tracked.filter(e => partly.has(e.filePath));
      addLineCounts(rows.filter(e => e.staged), await counts('--numstat', '-z', '--cached'));
      addLineCounts(rows.filter(e => !e.staged), await counts('--numstat', '-z'));
    }
  } catch { /* numstat is best-effort */ }
  return sinceHead;
}

/** With more files than this to hash on every refresh, their size and time
 *  stand in for their content. */
const MAX_HASHED_FILES = 2000;

/** Attach what each uncommitted row's diff goes from and to, so the UI can
 *  tell when it changed since the user marked it viewed: HEAD and the index
 *  for a staged row, the index and the working file for any other. A deleted
 *  file gets a fixed marker. `staged` is readStaged's, `sinceHead`
 *  attachNumstat's. Best-effort. */
async function attachContentHashes(cwd: string, entries: GitStatusEntry[], staged: string, sinceHead: string, timeout?: number, maxHashed = MAX_HASHED_FILES): Promise<void> {
  try {
    const index = new Map(parseRawRecords(staged).map(r => [r.filePath, r]));
    const head = new Map(parseRawRecords(sinceHead).map(r => [r.filePath, r]));

    const working = new Map<string, string>();
    const files: string[] = [];
    await Promise.all([...new Set(entries.filter(e => !e.staged).map(e => e.filePath))].map(async (file) => {
      const stat = await fs.lstat(path.join(cwd, file)).catch(() => null);
      if (stat?.isFile()) files.push(file);
      // Not a folder (a submodule): its time says nothing about its content.
      if (!stat) working.set(file, 'deleted');
      else if (!stat.isDirectory()) working.set(file, `${stat.size}-${stat.mtimeMs}`);
    }));
    if (files.length <= maxHashed) {
      for (const [file, hash] of await hashWorkingFiles(cwd, files, { timeout })) working.set(file, hash);
    }

    for (const entry of entries) {
      const inIndex = index.get(entry.filePath);
      if (entry.staged) {
        // readStaged lists a rename as a new file and a deleted one.
        const old = entry.status === 'renamed' && entry.origPath ? index.get(entry.origPath) : inIndex;
        if (old && inIndex) entry.contentHash = `${old.from}-${inIndex.to}`;
        continue;
      }
      // With nothing of it staged, the index has what HEAD has. A conflicted
      // file is compared with HEAD, and an untracked one with nothing.
      const before = entry.status === 'untracked' ? undefined
        : entry.status !== 'conflicted' && inIndex ? inIndex.to : head.get(entry.filePath)?.from;
      const inFolder = working.get(entry.filePath);
      entry.contentHash = before && inFolder ? `${before}-${inFolder}` : inFolder;
    }
  } catch { /* hashes are best-effort */ }
}

/** Throw when a file's rows are no longer as they were `shown`, by their
 *  content hashes: reverting then would throw away work nobody saw, such as
 *  what the agent wrote meanwhile. A row shown without a hash has nothing to
 *  compare. A staged row takes the file's unstaged edits with it, so those
 *  count too. */
async function refuseIfChanged(cwd: string, relPath: string, staged: boolean, shown: unknown): Promise<void> {
  if (!Array.isArray(shown) || !shown.some(hash => typeof hash === 'string')) return;
  const { entries } = parseGitStatusPorcelain(await statusGit(cwd));
  const rows = entries.filter(e => e.filePath === gitPath(relPath) && (staged || !e.staged));
  const sinceHead = await attachNumstat(cwd, entries);
  const inIndex = await readStaged(cwd);
  // The list may have had too many files to hash.
  for (const maxHashed of [MAX_HASHED_FILES, 0]) {
    await attachContentHashes(cwd, rows, inIndex, sinceHead, undefined, maxHashed);
    if (rows.length === shown.length && rows.every((e, i) => typeof shown[i] !== 'string' || e.contentHash === shown[i])) return;
  }
  throw new Error(changedSinceListed(relPath));
}

/** Every file changed on the branch once, from what Committed and Uncommitted
 *  list. */
function changedFiles(committed: GitStatusEntry[], uncommitted: GitStatusEntry[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const e of committed) {
    files.set(e.filePath, { filePath: e.filePath, ...(e.origPath ? { origPath: e.origPath } : {}), committed: true, ...(e.status === 'deleted' ? { gone: true } : {}) });
  }
  for (const e of uncommitted) {
    // A copy (listed as one with diff.renames=copies) leaves its source where it was.
    const renamedFrom = e.status === 'renamed' ? e.origPath : undefined;
    const before = files.get(renamedFrom ?? e.filePath);
    if (renamedFrom) files.delete(renamedFrom);
    const origPath = renamedFrom ?? before?.origPath;
    // A file's unstaged row comes after its staged one, and says what is on disk.
    files.set(e.filePath, {
      filePath: e.filePath,
      ...(origPath ? { origPath } : {}),
      ...(before?.committed ? { committed: true } : {}),
      uncommitted: true,
      ...(e.status === 'deleted' ? { gone: true } : {}),
    });
  }
  return [...files.values()];
}

const ID_IN_USE = 'The new thread\'s id is already in use. Try starting it again.';

/** The id for a new thread: the one the renderer picked (its row is already
 *  in the sidebar under it), or a fresh one. The id names the worktree
 *  folder and the event log, so only the shape main makes itself is taken,
 *  and not one live or being set up. No await, so the caller can track it
 *  before another request can look; a stopped thread's id is checked after. */
function newSessionId(requested: unknown): string {
  if (requested === undefined) return crypto.randomUUID().slice(0, 8);
  if (typeof requested !== 'string' || !/^[0-9a-f]{8}$/.test(requested)) {
    throw new Error('The new thread\'s id is not valid. Try starting it again.');
  }
  if (sessionManager.getSession(requested) || sessionManager.hasPendingSetup(requested)) {
    throw new Error(ID_IN_USE);
  }
  return requested;
}

/** Open a file in VS Code, then Cursor (launchEditor handles Windows .cmd
 *  shims). With neither, a Markdown file goes to its default app and any
 *  other shows in its folder: Windows runs a script it's asked to open, and
 *  the path came from the agent or the project. False when the file is
 *  gone. */
async function openInEditor(file: string, line: unknown): Promise<boolean> {
  if (await launchEditor('code', file, line)) return true;
  if (await launchEditor('cursor', file, line)) return true;
  if (isMarkdownFile(file) && (await shell.openPath(file)) === '') return true;
  if (!(await pathExists(file))) return false;
  shell.showItemInFolder(file);
  return true;
}

export function registerHandlers() {
  // ─── Repo ───

  ipcMain.handle(IPC.REPO_SELECT, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;

    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: 'Select a project folder',
      defaultPath: await projectPickerStart(lastAddedProject(), app.getPath('home')),
    });

    if (result.canceled || result.filePaths.length === 0) return null;
    // A folder outside any repository comes back as 'folder' and is added
    // as a plain folder.
    const picked = await inspectProjectFolder(result.filePaths[0]);
    // Remembered from the start, so it survives a restart before it has
    // any conversations.
    picked.path = rememberProject(picked.path);

    if (picked.kind === 'git') {
      // Clean up any orphan worktrees from previous crashes
      const orphans = await worktreeManager.cleanupOrphans(picked.path);
      if (orphans > 0) {
        logger.info(`Cleaned up ${orphans} orphan worktree(s) in ${picked.path}`);
      }
    }

    return picked;
  });

  ipcMain.handle(IPC.REPO_CLONE, async (event, opts: unknown) => {
    const { address, parent, name } = (opts ?? {}) as Record<string, unknown>;
    if (typeof address !== 'string' || typeof parent !== 'string' || typeof name !== 'string') throw new Error('Needs an address and a folder');
    const cloned = await cloneProject({ address, parent, name }, (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.REPO_CLONE_PROGRESS, progress);
    });
    return cloned && { ...cloned, path: rememberProject(cloned.path) };
  });

  ipcMain.handle(IPC.REPO_CLONE_STOP, () => stopClone());

  ipcMain.handle(IPC.REPO_CREATE, async (_event, opts: unknown) => {
    const { parent, name } = (opts ?? {}) as Record<string, unknown>;
    if (typeof parent !== 'string' || typeof name !== 'string') throw new Error('Needs a folder');
    const created = await createProject({ parent, name });
    return { ...created, path: rememberProject(created.path) };
  });

  ipcMain.handle(IPC.REPO_NEW_PARENT, () => projectPickerStart(lastAddedProject(), app.getPath('home')));

  ipcMain.handle(IPC.REPO_PICK_PARENT, async (event, from: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select the folder the project goes in',
      ...(typeof from === 'string' && from ? { defaultPath: from } : {}),
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  ipcMain.handle(IPC.REPO_VALIDATE, async (_event, repoPath: string) => {
    return worktreeManager.validateRepo(repoPath);
  });

  ipcMain.handle(IPC.REPO_REMEMBER, async (_event, repoPath: string) => {
    if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) return;
    rememberProject(repoPath);
  });

  ipcMain.handle(IPC.REPO_KIND, async (_event, repoPath: string) => {
    if (typeof repoPath !== 'string' || !repoPath) return 'missing';
    return projectKind(repoPath);
  });

  ipcMain.handle(IPC.REPO_LEFT_BEHIND, async (_event, repoPath: string) => {
    if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) return null;
    return leftBehind(repoPath);
  });

  ipcMain.handle(IPC.REPO_BRING_OVER, async (event, from: string, repoPath: string) => {
    if (![from, repoPath].every((p) => typeof p === 'string' && path.isAbsolute(p))) throw new Error('Needs two project folders');
    const before = settings.getSettings().projectSettings;
    try {
      await bringOver(from, repoPath);
    } finally {
      // Also when it failed after moving these, or the window's next save
      // would put the old ones back.
      const { projectSettings } = settings.getSettings();
      if (projectSettings !== before) event.sender.send(IPC.SETTINGS_CHANGED, { projectSettings });
    }
  });

  ipcMain.handle(IPC.GIT_HAS_IDENTITY, async (_event, dir: string) => {
    if (typeof dir !== 'string' || !dir) return false;
    return !!(await getGitIdentity(dir));
  });

  ipcMain.handle(IPC.REPO_REMOVE, async (event, repoPath: string) => {
    const activeSessions = sessionManager.getSessionsByRepo(repoPath);
    if (activeSessions.length > 0) {
      throw new Error('Cannot remove a project while it has active threads');
    }
    // A thread in another project working in this one through a worktree.
    const names = await worktreeManager.threadsLinking(repoPath, removedProjects());
    if (names.length > 0) {
      throw new Error(`${names.length === 1 ? 'A thread in another project works' : `${names.length} threads in other projects work`} in this project: ${names.join(', ')}. Delete ${names.length === 1 ? 'it' : 'them'} first.`);
    }

    if (await projectKind(repoPath) === 'git') {
      const orphans = await worktreeManager.cleanupOrphans(repoPath);
      if (orphans > 0) {
        logger.info(`Cleaned up ${orphans} orphan worktree(s) on repo remove for ${repoPath}`);
      }
    }
    // Its Preview sign-ins go with it. A failure leaves them for Clear
    // sign-ins; it doesn't keep the project.
    await previewManager.forgetProject(repoPath).catch((e: unknown) => {
      logger.warn(`[preview] couldn't clear sign-ins for ${repoPath}:`, e);
    });
    const labels = await worktreeManager.threadLabels();
    for (const id of await worktreeManager.forgetDirectThreads(repoPath)) sessionManager.deleteConversation(id, labels.get(id));
    // Last, so a failed cleanup leaves the project both shown and remembered.
    // Threads with a copy of their own stay when its folder isn't there, as
    // they can hold work nobody could look at.
    const threadsStay = (await worktreeManager.listRepos()).includes(repoPath);
    const listedStill = forgetProject(repoPath, { threadsStay });
    try {
      const left = listedStill ? null : settings.forgetProjectSettings(repoPath);
      if (left) event.sender.send(IPC.SETTINGS_CHANGED, { projectSettings: left });
    } catch (e) {
      logger.warn(`[settings] couldn't drop the settings of removed project ${repoPath}:`, e);
    }
    // Made from what its threads said, which is gone with them.
    if (!listedStill && !threadsStay) forgetSkillSuggestions(repoPath);
  });

  // ─── Sessions ───

  ipcMain.handle(IPC.SESSION_CREATE, async (event, opts: CreateSessionOpts) => {
    // Step timings (perf-steps.ts) start here; they begin under the id once
    // the checks pass.
    const startedAt = performance.now();
    // Usually picked by the renderer, which shows the thread's row from the
    // moment the user sends, so main counts the thread as being set up from
    // here, before any await: closing it while the checks run waits for
    // them, and deleting it stops them before anything is made. A check that
    // fails takes the row away again.
    const id = newSessionId(opts.id);
    const checksAbort = new AbortController();
    let checksDone!: () => void;
    const done = new Promise<void>((resolve) => { checksDone = resolve; });
    sessionManager.trackPendingSetup(id, done, checksAbort);
    try {
      const { repoPath, adapterType: agentType = adapterRegistry.getDefault().id } = opts;
      const at = opts.direct ? { branch: '', direct: true as const } : { branch: opts.branchName.trim() || tempBranchName(id) };
      beingChecked.set(id, { done, info: { id, ...at, worktreePath: '', repoPath, status: 'starting', agentType, createdAt: Date.now(), settingUp: true } });
      return await startNewSession(event, opts, id, startedAt, checksAbort.signal);
    } finally {
      // Refused, it was never there.
      beingChecked.delete(id);
      checksDone();
    }
  });

  /** SESSION_CREATE once the id is settled: the checks, then the setup (in
   *  the background for a new worktree). `deleted` fires when the thread is
   *  deleted during the checks. */
  async function startNewSession(
    event: Electron.IpcMainInvokeEvent, opts: CreateSessionOpts, id: string, startedAt: number, deleted: AbortSignal,
  ) {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('No window found');
    // A quit doesn't stop the checks: they are quick, and it waits for the
    // thread to be made, so it is there with its message at the next start.
    const stopIfDeleted = () => { if (deleted.reason !== SETUP_QUIT) deleted.throwIfAborted(); };
    // Any other mode is dropped so the agent's saved default applies.
    const permissionMode = isPermissionMode(opts.permissionMode) ? opts.permissionMode : undefined;
    const model = typeof opts.model === 'string' && opts.model ? opts.model : undefined;
    const controls = sanitizeControls(opts.controls);
    // A stopped thread keeps its id in the manifest.
    if (opts.id !== undefined && await worktreeManager.getWorktreeOrManifest(id)) throw new Error(ID_IN_USE);

    // A folder project (not a repository, or git isn't installed) can only
    // run in the folder.
    const kind = await projectKind(opts.repoPath);
    if (kind === 'missing') throw new Error(`The project folder ${opts.repoPath} wasn't found.`);
    const noGit = kind === 'folder';
    if (noGit && !opts.direct) {
      throw new Error((await gitVersion())
        ? 'This project isn\'t a git repository, so a thread can only work in the project folder itself.'
        : 'Git isn\'t installed, so a thread can only work in the project folder itself.');
    }

    if (opts.direct && Array.isArray(opts.linkedRepos) && opts.linkedRepos.length > 0) {
      throw new Error('Working in another project needs this thread in its own worktree. Pick a new or existing branch instead of the project folder.');
    }

    if (opts.direct) {
      // Direct mode: run in-place on the repo's current checkout, no worktree created.
      const branch = noGit
        ? ''
        : opts.branchName || (await currentBranch(opts.repoPath) ?? 'HEAD');
      logger.info(`Creating direct session: branch=${branch || '(no git)'}, repo=${opts.repoPath}`);

      stopIfDeleted();
      const entry = await worktreeManager.registerDirect(opts.repoPath, branch, { noGit, id });
      perfSteps.begin(entry.id, 'new conversation', startedAt);
      perfSteps.step(entry.id, 'checks');

      let session: SessionInfo;
      try {
        session = await sessionManager.createSession({
          id: entry.id,
          branch: entry.branch,
          cwd: opts.repoPath,
          repoPath: opts.repoPath,
          window: win,
          adapterType: opts.adapterType,
          permissionMode,
          model,
          controls,
          noGit,
        });
      } catch (err) {
        perfSteps.fail(entry.id, 'setup failed');
        // The thread is made, and stays: refused, its row would go.
        if (err === SETUP_QUIT) return { id: entry.id, branch: entry.branch, agentType: opts.adapterType ?? adapterRegistry.getDefault().id, ...(noGit ? { noGit: true } : {}) };
        throw err;
      }

      logger.info(`Direct session created: id=${session.id}`);
      return { id: session.id, branch: session.branch, agentType: session.agentType, ...(noGit ? { noGit: true } : {}) };
    }

    // A conversation joining a group on the group's branch continues that
    // branch where the project has it already. Git allows a branch in one
    // checkout at a time, so one held by another (a conversation, or the
    // project folder itself) is refused here rather than failing later.
    let useExisting = !!opts.useExisting;
    if (!useExisting && opts.continueBranch && opts.branchName.trim()) {
      const name = opts.branchName.trim();
      if (await branchExistsAnywhere(opts.repoPath, name)) {
        const holder = (await worktreeBranches(opts.repoPath).catch(() => null))?.get(name);
        if (holder) {
          throw new Error(`Branch "${name}" is already checked out at ${holder}. Pick another branch name for this thread.`);
        }
        useExisting = true;
      }
    }

    // No name for a new branch: start on a placeholder that is renamed from
    // the task after the first turn (BRANCH_AUTO_NAME).
    const branch = useExisting ? opts.branchName.trim() : (opts.branchName.trim() || tempBranchName(id));

    // ── Validation (synchronous — errors shown in dialog) ──

    if (useExisting) {
      // Pushed since the last fetch, perhaps, as a PR to review can be.
      const exists = await branchExistsAnywhere(opts.repoPath, branch)
        || (!(await worktreeManager.fetchBranch(opts.repoPath, branch)) && await branchExistsAnywhere(opts.repoPath, branch));
      if (!exists) {
        throw new Error(`Branch "${branch}" does not exist`);
      }
      // Git checks a branch out in one place at a time. Refused here, so the
      // draft comes back with the reason, rather than the new thread failing
      // as it makes its copy. (A group's branch was checked above.)
      let held: Map<string, string> | null = null;
      if (opts.useExisting) {
        try {
          held = await worktreeBranches(opts.repoPath);
        } catch {
          held = null; // git makes the copy, and says so, if it can't
        }
      }
      const holder = held?.get(branch);
      if (holder) {
        // git prints its paths with forward slashes, in its own letter case.
        const key = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
        throw new Error(key(holder) === key(opts.repoPath)
          ? `${branch} is checked out in the project folder. Pick Project folder to work there, or pick another branch.`
          : `${branch} is checked out at ${holder}. A branch can only be checked out in one place, so pick another branch.`);
      }
    } else {
      await checkNewBranch(opts.repoPath, branch, opts.baseBranch);
    }

    // Other projects it also works in, checked now so the draft gets the reason.
    const links = await planLinks(opts.repoPath, opts.linkedRepos, branch);
    const unlinked = new Set(links.map((l) => l.repoPath));

    stopIfDeleted();
    logger.info(`Creating session: branch=${branch}, repo=${opts.repoPath}, useExisting=${useExisting}${links.length > 0 ? `, linked=${links.map((l) => l.repoPath).join(', ')}` : ''}`);
    perfSteps.begin(id, 'new conversation', startedAt);
    perfSteps.step(id, 'checks');

    // Helper to emit agent events before the session object exists.
    // Events are buffered so history replay can show them even if the
    // renderer subscribes after they were sent.
    prelaunchEvents.set(id, []);
    const agentType = opts.adapterType ?? adapterRegistry.getDefault().id;
    settingUp.set(id, { id, branch, worktreePath: '', repoPath: opts.repoPath, status: 'starting', agentType, createdAt: Date.now(), settingUp: true });
    const installing = () => {
      const info = settingUp.get(id);
      if (info) info.status = 'installing';
      if (!win.isDestroyed()) win.webContents.send(IPC.SESSION_STATUS, id, 'installing');
    };
    const emitPrelaunch = (evt: import('../shared/types.js').AgentEvent) => {
      const events = prelaunchEvents.get(id);
      events?.push(evt);
      if (!win.isDestroyed()) {
        win.webContents.send(`${IPC.AGENT_EVENT}:${id}`, evt, ...(events ? [events.length - 1] : []));
      }
    };

    // Return fast — the dialog can close and a tab can open
    // Run the heavy work (worktree, npm install, agent start) in the background.
    // Deleting the conversation meanwhile aborts it (see destroySession).
    const setupAbort = new AbortController();
    const { signal } = setupAbort;
    // Closing it only skips its setup command (trackPendingSetup).
    const setupClose = new AbortController();
    /** A problem that doesn't stop the thread from starting. Not an error:
     *  before the agent is up, the window takes one for the end of the
     *  setup, and the thread would look idle while the rest of it runs. */
    const warn = (message: string) => {
      warnings.push(message);
      emitPrelaunch({ type: 'status', level: 'warning', message });
    };
    const warnings: string[] = [];
    /** What a crash would cut off, for the thread to say when it's opened. */
    const toSetUp = ['', ...links.map((l) => l.repoPath)];
    const among = [opts.repoPath, ...links.map((l) => l.repoPath)];
    const setupPromise = (async () => {
      try {
        emitPrelaunch({ type: 'status', message: 'Creating worktree…' });

        const worktree = await worktreeManager.create({
          repoPath: opts.repoPath,
          branchName: branch,
          baseBranch: opts.baseBranch,
          useExisting,
          id,
          adapterType: opts.adapterType,
          settingUp: toSetUp,
        });
        perfSteps.step(id, 'worktree');
        signal.throwIfAborted();
        if (worktree.notice) warn(worktree.notice);
        if (worktree.hookError) {
          warn(`The project's post-checkout hook failed, so this thread's worktree may not be fully set up:\n${worktree.hookError}`);
        }

        // Submodules: git worktree add leaves them as empty folders
        // (worktree-submodules.ts). Before the files are copied, as a copied
        // file inside one would leave its folder not empty, and git won't
        // clone into that; and before the install, which may need them.
        const submodules = settings.getSettings().submoduleSetup ?? 'off';
        if (submodules !== 'off' && await hasSubmodules(worktree.path)) {
          emitPrelaunch({ type: 'status', message: 'Setting up submodules…' });
          const config = await readSubmoduleConfig(worktree.path);
          const args = submoduleArgs(submodules, config.active);
          try {
            await initSubmodules(worktree.path, args, submoduleEnv(process.env, config), signal);
            perfSteps.step(id, 'submodules');
            logger.info(`Submodules set up in worktree ${worktree.id} (${submodules})`);
          } catch (e) {
            if (signal.aborted) throw e;
            perfSteps.step(id, 'submodules (failed)');
            logger.warn(`Submodule setup failed for worktree ${worktree.id}:`, e);
            const detail = (e as Error | null)?.message || String(e);
            warn(`Not all of the project's submodules could be set up, so some of their folders may be empty in this thread:\n${detail}\n\nOnce that's sorted, run this in the Terminal tab:\n${commandFor(commandLine(args), settings.getSettings().terminalShell)}`);
          }
          signal.throwIfAborted();
        }

        // Auto-copy untracked files (.env, etc.)
        try {
          const copied = await worktreeManager.copyConfigFiles(opts.repoPath, worktree.path);
          if (copied > 0) logger.info(`Copied ${copied} config file(s) to worktree`);
        } catch (e) {
          logger.warn('Failed to copy untracked files:', e);
        }
        perfSteps.step(id, 'copy files');

        // Install dependencies if enabled and the project has a package.json,
        // with the package manager the project uses. `project` names a linked
        // project's worktree; the thread's own has none.
        const installDeps = async (dir: string, project: string | null) => {
          let manager: PackageManager = 'npm';
          const where = project ? ` in ${project}` : '';
          try {
            await fs.access(path.join(dir, 'package.json'));
            if (!project) installing();

            manager = await detectPackageManager(dir);
            emitPrelaunch({ type: 'status', message: project ? `Installing ${project}'s dependencies…` : 'Installing dependencies…' });
            logger.info(`Running ${manager} install in ${dir}`);
            await installDependencies(dir, manager, signal);
            perfSteps.step(id, project ? `install ${project} dependencies` : 'install dependencies');
            logger.info(`${manager} install completed in ${dir}`);
          } catch (e) {
            if (signal.aborted) throw e;
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
              perfSteps.step(id, project ? `install ${project} dependencies (failed)` : 'install dependencies (failed)');
              const err = e as { stderr?: string; message?: string };
              const stderr = err.stderr || err.message || String(e);
              logger.warn(`${manager} install failed in ${dir}:`, e);
              warn(`${manager} install failed${where}:\n${stderr}`);
            } else if (manager !== 'npm') {
              // The project asks for this tool, and npm used to run in its
              // place. No package.json, or no npm at all, stays quiet as before.
              logger.warn(`${manager} isn't installed; no dependencies installed in ${dir}`);
              warn(`${project ?? 'This project'} uses ${manager}, which isn't installed or isn't on PATH, so the worktree's dependencies weren't installed.`);
            }
          }
        };
        const autoInstall = settings.getSettings().autoInstallDeps;
        if (autoInstall) await installDeps(worktree.path, null);

        // The project's own setup command, once what it may need is there.
        // One that fails is said, and the thread still starts.
        const runSetup = async (dir: string, repoPath: string, project?: string) => {
          const command = setupCommand(repoPath);
          if (!command) return;
          if (!project) installing();
          emitPrelaunch({ type: 'status', message: `Running ${project ? `${project}'s` : 'the'} setup command…` });
          try {
            const { leftRunning } = await runSetupCommand(command, dir, signal, setupClose.signal);
            if (leftRunning) warn(leftRunningNote(project));
            perfSteps.step(id, project ? `${project} setup command` : 'setup command');
          } catch (e) {
            if (signal.aborted) throw e;
            perfSteps.step(id, project ? `${project} setup command (failed)` : 'setup command (failed)');
            logger.warn(`The setup command of ${repoPath} didn't work in ${dir}:`, e);
            warn(setupCommandFailed(e, project));
          }
        };
        await runSetup(worktree.path, opts.repoPath);

        // Linked projects' worktrees, on the same branch name. One that
        // fails is said and left out: the thread still starts.
        for (const plan of links) {
          signal.throwIfAborted();
          const project = projectName(plan.repoPath, among);
          emitPrelaunch({ type: 'status', message: `Making a worktree of ${project}…` });
          try {
            const { hookError, notice, ...link } = await worktreeManager.createLink(id, { repoPath: plan.repoPath, branchName: branch, baseBranch: plan.baseBranch, useExisting: plan.useExisting });
            unlinked.delete(plan.repoPath);
            perfSteps.step(id, `link ${project}`);
            for (const said of [plan.notice, notice]) if (said) warn(`${project}: ${said}`);
            if (hookError) warn(linkHookFailed(project, hookError));
            const submoduleError = await linkSubmodules(link.path, project, signal,
              () => emitPrelaunch({ type: 'status', message: `Setting up ${project}'s submodules…` }));
            if (submoduleError) warn(submoduleError);
            signal.throwIfAborted();
            try {
              await worktreeManager.copyConfigFiles(plan.repoPath, link.path);
            } catch (e) {
              logger.warn(`Failed to copy untracked files to ${link.path}:`, e);
            }
            if (autoInstall) await installDeps(link.path, project);
            await runSetup(link.path, plan.repoPath, project);
          } catch (e) {
            if (signal.aborted) throw e;
            logger.warn(`Could not link ${plan.repoPath} to ${id}:`, e);
            warn(`Couldn't make a worktree of ${project}, so this thread works without it: ${(e as Error | null)?.message || String(e)}`);
          }
        }

        // Start agent in the worktree
        signal.throwIfAborted();
        // Ahead of its first message, as what the thread shows isn't sent to it.
        if (warnings.length > 0) await sessionManager.tellWithFirstMessage(id, setupNote(warnings));
        emitPrelaunch({ type: 'status', message: 'Starting agent…' });
        await sessionManager.createSession({
          id: worktree.id,
          branch: worktree.branch,
          cwd: worktree.path,
          linked: worktree.linked ?? [],
          repoPath: opts.repoPath,
          window: win,
          adapterType: opts.adapterType,
          permissionMode,
          model,
          controls,
          adoptSetupEvents: () => {
            const events = prelaunchEvents.get(id) ?? [];
            prelaunchEvents.delete(id);
            settingUp.delete(id);
            return events;
          },
        });

        logger.info(`Session created: id=${worktree.id}`);
      } catch (err) {
        if (signal.reason === SETUP_QUIT) {
          perfSteps.fail(id, 'quit');
          logger.info(`Session setup stopped for ${id}: Grove Bench is closing`);
          await sessionManager.noteSetupCutOff(id, [...unlinked].map((p) => projectName(p, among)));
          return;
        }
        if (signal.aborted) {
          perfSteps.fail(id, 'deleted');
          logger.info(`Session setup stopped for ${id}: the conversation was deleted`);
          return;
        }
        perfSteps.fail(id, 'setup failed');
        const msg = (err as Error | null)?.message || String(err);
        logger.error(`Session setup failed for ${id}:`, msg);
        emitPrelaunch({ type: 'error', message: msg });
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.SESSION_STATUS, id, 'error');
        }
      } finally {
        // Clean up prelaunch buffer — events are now in the session's
        // own eventHistory or no longer needed.
        prelaunchEvents.delete(id);
        settingUp.delete(id);
        await worktreeManager.saveSettingUp(id, toSetUp, false).catch((e: unknown) => logger.warn(`Couldn't note that ${id} is set up:`, e));
      }
    })();

    // Don't await — let it run in the background
    setupPromise.catch(() => {}); // prevent unhandled rejection
    // Prompts sent to the new tab while setup runs wait for it to finish.
    sessionManager.trackPendingSetup(id, setupPromise, setupAbort, setupClose);

    // The agent the session will run on, resolved as sessionManager.createSession
    // does. The session doesn't exist yet, and without this the renderer files
    // the conversation under the default agent (its models, controls, usage)
    // until the app restarts.
    return { id, branch, agentType };
  }

  /** Threads being deleted: none may start again meanwhile, its agent in a
   *  worktree that is going. */
  const deletingThreads = new Set<string>();
  const refuseIfDeleting = (id: string) => {
    if (deletingThreads.has(id)) throw new Error('This thread is being deleted.');
  };

  ipcMain.handle(IPC.SESSION_RESUME, async (event, id: string, repoPath: string) => {
    refuseIfDeleting(id);
    const startedAt = performance.now();
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('No window found');

    // Still being set up, or opened by a window that was reloaded since: the
    // agent that starts is the thread's, and a second one would work in the
    // same folder, so wait for it.
    let waited = false;
    for (let start = sessionManager.startUnderway(id); start; start = sessionManager.startUnderway(id)) {
      await start;
      waited = true;
    }
    refuseIfDeleting(id);
    if (waited && sessionManager.waitingClose(id)) throw new Error('This thread was closed while it was starting.');

    // Closed while it was still starting, and opened again: what is there is
    // about to be closed, so this starts a new agent once it has gone.
    const closing = sessionManager.waitingClose(id);

    // Its agent is up (or asleep, or starting): just reattach the window so
    // events flow to the new webContents.
    const existing = closing ? undefined : sessionManager.getSession(id);
    if (existing && existing.status !== 'stopped' && existing.status !== 'error') {
      sessionManager.reattachWindow(id, win);
      return { id: existing.id, branch: existing.branch };
    }
    // The renderer already shows the tab and its input while this runs, so
    // register the resume as a pending setup, before anything is waited for:
    // prompts sent meanwhile are held by sendMessage() until the session
    // exists, and a close or a delete ends it too.
    const resumePromise = (async () => {
      if (closing) await closing;
      // Its agent ended (exited or crashed, died in system sleep, or failed
      // to start) but the session is still held: reattaching would leave the
      // tab looking live with nothing behind it. Close it and resume below,
      // as after an app restart.
      if (existing) await sessionManager.closeSession(id, undefined, { restarting: true });
      // Deleted meanwhile: no agent for a thread that is going.
      refuseIfDeleting(id);
      perfSteps.begin(id, 'resume', startedAt);
      if (existing) perfSteps.step(id, 'close old agent');
      const worktree = await worktreeManager.getWorktreeOrManifest(id);
      if (!worktree) {
        throw new Error(`Worktree ${id} not found`);
      }

      // Look up saved provider session ID for conversation resumption
      const providerSessionId = await worktreeManager.getProviderSessionId(id);
      // ...or the one it was rewound in, and where to
      const rewound = await worktreeManager.getRewoundSession(id);
      // Restore the model the session last ran with (falls back to default if unset)
      const savedModel = await worktreeManager.getModel(id);
      // ...in the permission mode it was in
      const savedMode = await worktreeManager.getPermissionMode(id);
      // ...on the agent it ran with. A Codex conversation must not come back on Claude.
      const adapterType = await worktreeManager.getAdapterType(id);
      // ...and what it has spent, which its history may no longer add up to.
      const savedLimits = await worktreeManager.getThreadLimits(id);
      logger.info(`Resuming session: id=${id}, branch=${worktree.branch}, providerSession=${providerSessionId ?? 'none'}, model=${savedModel ?? 'default'}`);
      perfSteps.step(id, 'lookup');

      const session = await sessionManager.createSession({
        id: worktree.id,
        branch: worktree.branch,
        cwd: worktree.path,
        linked: worktree.linked ?? [],
        repoPath,
        window: win,
        resumeSessionId: rewound?.sessionId ?? providerSessionId,
        resumeAt: rewound?.at,
        model: savedModel,
        savedMode,
        adapterType,
        noGit: !!worktree.noGit,
        savedLimits,
      });

      logger.info(`Session resumed: id=${session.id}`);
      return { id: session.id, branch: session.branch, agentType: session.agentType };
    })();
    resumePromise.catch(() => perfSteps.fail(id, 'resume failed'));
    if (closing) sessionManager.trackReopen(id, resumePromise);
    else sessionManager.trackPendingSetup(id, resumePromise);
    return resumePromise;
  });

  ipcMain.handle(IPC.SESSION_STOP, async (_event, id: string) => {
    logger.info(`Interrupting session query (keeping process alive): id=${id}`);
    await sessionManager.interruptQuery(id);
    logger.info(`Session query interrupted, ready for follow-up: id=${id}`);
  });

  ipcMain.handle(IPC.SESSION_CLOSE, async (_event, id: string) => {
    logger.info(`Closing session (agent, background tasks and terminal): id=${id}`);
    previewManager.close(id);
    await Promise.all([
      terminalManager.killAllForSession(id),
      sessionManager.closeSession(id),
    ]);
    logger.info(`Session closed: id=${id}`);
  });

  // Idle sleep: the agent process goes, and so does the agent's Preview page,
  // which nothing drives while it sleeps. The terminal and anything running
  // in it are left alone, so a dev server there keeps serving, and so is
  // your own Preview page.
  ipcMain.handle(IPC.SESSION_SLEEP, async (_event, id: string) => {
    const slept = await sessionManager.sleepSession(id);
    if (slept) {
      previewManager.closeAgentPage(id);
      logger.info(`Session asleep: id=${id}`);
    }
    return slept;
  });

  ipcMain.handle(IPC.SESSION_WAKE, async (_event, id: string) => {
    logger.info(`Waking session: id=${id}`);
    sessionManager.wakeSession(id);
  });

  ipcMain.handle(IPC.SESSION_STOP_TASK, async (_event, id: string, taskId: string) => {
    logger.info(`Stopping background task: session=${id} task=${taskId}`);
    await sessionManager.stopTask(id, taskId);
  });

  // ─── Linking projects part way through (docs/linked-projects-plan.md) ───

  /** The thread a link or unlink is for, refused when it can't take one now. */
  async function linkableThread(sessionId: unknown, repoPath: unknown, verb: 'Add' | 'Remove'): Promise<WorktreeInfo> {
    if (typeof sessionId !== 'string' || typeof repoPath !== 'string' || !repoPath.trim()) throw new Error('No project given');
    // Read from the manifest too, so a thread that isn't open still has its info.
    const worktree = await worktreeManager.getWorktreeOrManifest(sessionId);
    if (!worktree) throw new Error('Thread not found');
    if (worktree.direct || worktree.noGit) {
      throw new Error('Working in another project needs this thread in its own worktree, and this one works in the project folder.');
    }
    // Only an open thread can be told about the change ahead of its next
    // message: an agent that resumes later wouldn't hear of it.
    const live = sessionManager.getSession(sessionId);
    if (!live || live.status === 'stopped' || live.status === 'error') throw new Error(`Open the thread first, so its agent is told. Then ${verb.toLowerCase()} the project.`);
    // Its agent restarts to take the change, which would end its work.
    if (sessionManager.isWorking(sessionId)) throw new Error(`${verb} the project once the agent finishes.`);
    return worktree;
  }

  ipcMain.handle(IPC.SESSION_LINK_PROJECT, async (_event, sessionId: unknown, repoPath: unknown): Promise<{ link: LinkedCheckout; warning?: string }> => {
    const worktree = await linkableThread(sessionId, repoPath, 'Add');
    const id = sessionId as string;
    const { link, links, warning } = await linkProject(worktree, repoPath as string);
    const adapter = sessionManager.getSessionAdapter(id);
    const [note] = linkedProjectNotes([link], adapter?.capabilities.additionalDirectoryInstructions === true, threadProjects({ repoPath: worktree.repoPath, linked: links }));
    await sessionManager.setLinked(id, links, linkChangeNote({ linked: note, warning }));
    return { link, ...(warning ? { warning } : {}) };
  });

  ipcMain.handle(IPC.SESSION_UNLINK_PROJECT, async (_event, sessionId: unknown, repoPath: unknown, deleteBranch: unknown) => {
    const among = threadProjects(await linkableThread(sessionId, repoPath, 'Remove'));
    const id = sessionId as string;
    await endPushes((p) => threadOf(p) === id && samePath(parseCheckoutId(p).linkedRepo ?? '', repoPath as string));
    // With the agent stopped, so nothing it runs holds files there.
    await sessionManager.unlinkStopped(id, async () => {
      const unlinked = await worktreeManager.unlinkProject(id, repoPath as string, deleteBranch === true);
      logger.info(`Unlinked ${unlinked.repoPath} from thread ${id}`);
      return {
        linked: worktreeManager.getWorktree(id)?.linked ?? [],
        note: linkChangeNote({ unlinked: { name: projectName(unlinked.repoPath, among), path: unlinked.path } }),
      };
    });
  });

  ipcMain.handle(IPC.SESSION_DESTROY, async (_event, id: string, deleteBranch: boolean = false, deleteConversation?: boolean, mergedHeads?: unknown) => {
    logger.info(`Destroying session: id=${id}, deleteBranch=${deleteBranch}`);
    // Refuse before stopping anything if other conversations share its worktree.
    await worktreeManager.assertRemovable(id);
    deletingThreads.add(id);
    let kept: KeptBranch[];
    // Read while the manifest still has it: its usage stays under its name.
    const label = deleteConversation === true ? (await worktreeManager.threadLabels()).get(id) : undefined;
    try {
      previewManager.close(id);
      await endPushes((p) => threadOf(p) === id);
      await terminalManager.killAllForSession(id);
      await sessionManager.destroySession(id); // includes its wait for Windows to release file handles (handleReleaseMs)
      if (deleteConversation === true) sessionManager.beginConversationDelete(id, label);
      kept = await worktreeManager.remove(id, deleteBranch, ...(Array.isArray(mergedHeads) ? [mergedHeads.filter((sha) => typeof sha === 'string' && COMMIT_ID.test(sha))] : []));
    } catch (err) {
      if (deleteConversation === true) sessionManager.keepConversation(id);
      throw err;
    } finally {
      deletingThreads.delete(id);
    }
    if (deleteConversation === true) {
      sessionManager.deleteConversation(id, label);
    } else {
      // Cascade: no orphan bookmarks. The conversation is already gone, so a
      // bookmarks file that can't be read right now doesn't fail the delete.
      try { bookmarks.removeBookmarksForSession(id); } catch (err) { logger.warn(`Could not remove bookmarks for ${id}:`, err); }
      void removeAttachments(id); // images and files shown in its thread
    }
    goalAutoAttempts.delete(id);
    logger.info(`Session destroyed: id=${id}`);
    return kept;
  });

  ipcMain.handle(IPC.SESSION_LIST, async (): Promise<SessionInfo[]> => {
    const made = [...sessionManager.listSessions(), ...settingUp.values()];
    const checked = [...beingChecked.values()].map((c) => c.info).filter((info) => !made.some((s) => s.id === info.id));
    return [...made, ...checked];
  });

  // Its setup is asked about first: the thread is in the manifest before that
  // ends, so one ending just now is found there. A manifest that can't be read
  // rejects: that isn't a no. Until its checks end, whether it will be there
  // isn't known.
  ipcMain.handle(IPC.SESSION_EXISTS, async (_event, id: string): Promise<boolean> => {
    await beingChecked.get(id)?.done;
    return !!sessionManager.getSession(id) || sessionManager.hasPendingSetup(id) || !!(await worktreeManager.getWorktreeOrManifest(id));
  });

  // ─── Thread export ───

  /** What a thread is called and where it runs, or null when it is gone. */
  async function threadInfo(sessionId: string): Promise<{ info: ThreadExportInfo; folder: string } | null> {
    const worktree = await worktreeManager.getWorktreeOrManifest(sessionId);
    if (!worktree) return null;
    const live = sessionManager.getSession(sessionId);
    const displayName = live?.displayName ?? (await worktreeManager.getDisplayNameState(sessionId))?.displayName;
    const agentId = live?.agentType ?? await worktreeManager.getAdapterType(sessionId);
    return {
      info: {
        id: sessionId,
        title: displayName || worktree.branch || 'New thread',
        project: path.basename(worktree.repoPath),
        branch: worktree.branch,
        agent: (agentId && adapterRegistry.get(agentId)?.displayName) || 'Agent',
      },
      folder: worktree.path,
    };
  }

  /** Save a thread to a file the user picks: Markdown, or JSON when they
   *  pick that type. Resolves to the path written, or null if cancelled. */
  ipcMain.handle(IPC.SESSION_EXPORT, async (event, sessionId: unknown): Promise<string | null> => {
    if (!isThreadId(sessionId)) throw new Error('No such thread to export.');
    const info = (await threadInfo(sessionId))?.info;
    if (!info) throw new Error('This thread is gone, so there is nothing to export.');

    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.SaveDialogOptions = {
      title: 'Export thread',
      defaultPath: path.join(app.getPath('documents'), exportFileName(info.title, 'md')),
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'JSON (every event)', extensions: ['json'] },
      ],
    };
    const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return null;

    const events = await whenReadable(() => sessionManager.getEventHistory(sessionId));
    const now = new Date();
    const json = path.extname(picked.filePath).toLowerCase() === '.json';
    const text = freezeLog.timeWork(`thread export, ${events.length} events`,
      () => json ? threadJson(events, info, now) : threadMarkdown(events, info, now));
    await fs.writeFile(picked.filePath, text);
    logger.info(`Exported thread ${sessionId} as ${json ? 'JSON' : 'Markdown'} (${events.length} events)`);
    return picked.filePath;
  });

  // ─── Threads and PRs attached to a message ───

  ipcMain.handle(IPC.SESSION_REFERENCE, async (_event, sessionId: unknown): Promise<ThreadReference> => {
    const thread = isThreadId(sessionId) ? await threadInfo(sessionId) : null;
    if (!thread) throw new Error('That thread is gone.');
    const { info, folder } = thread;
    const events = await whenReadable(() => sessionManager.getEventHistory(info.id));
    const text = freezeLog.timeWork(`thread reference, ${events.length} events`, () => threadReference(events, info, folder));
    if (!text) throw new Error('That thread has no messages yet.');
    return { title: info.title, text };
  });

  ipcMain.handle(IPC.PR_REFERENCE, async (_event, repoPath: unknown, prNumber: unknown): Promise<PrReference> => {
    if (typeof prNumber !== 'number' || !Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Not a pull request number.');
    if (typeof repoPath !== 'string' || !(await worktreeManager.validateRepo(repoPath))) throw new Error('This project has no pull requests.');
    let pr: PrDetails | null;
    try {
      pr = await prDetails(repoPath, prNumber);
    } catch (e) {
      if (isNetworkError(e) || isRateLimitError(e)) rethrowGhFailure(e);
      throw new Error(ghReason(e), { cause: e });
    }
    if (!pr) throw new Error(`This project has no pull request #${prNumber}.`);
    // All of them: a page holds the oldest, and the newest matter most.
    const comments = await prReviewComments(repoPath, prNumber, null, { all: true }).catch(() => null);
    return { pr, comments };
  });

  // ─── Session rename ───

  ipcMain.handle(IPC.SESSION_RENAME, async (_event, sessionId: string, displayName: string) => {
    sessionManager.renameSession(sessionId, displayName);
    // Persist so the name survives app restart (displayName was in-memory only).
    await worktreeManager.saveDisplayName(sessionId, displayName);
  });

  ipcMain.handle(IPC.SESSION_AUTO_NAME, async (_event, sessionId: string): Promise<string | null> => {
    const state = await worktreeManager.getDisplayNameState(sessionId);
    if (!state || state.source === 'user') return null;
    const live = sessionManager.getSession(sessionId);
    const next = await decideAutoName(state, {
      providerTitle: async () => {
        // Stopped sessions have no live adapter: use the agent they ran on.
        const adapterType = live ? undefined : await worktreeManager.getAdapterType(sessionId);
        const adapter = live?.adapter ?? (adapterType ? adapterRegistry.get(adapterType) : undefined);
        const providerSessionId = live?.providerSessionId ?? await worktreeManager.getProviderSessionId(sessionId);
        const cwd = live?.worktreePath ?? (await worktreeManager.getWorktreeOrManifest(sessionId))?.path;
        if (!adapter?.getConversationTitle || !providerSessionId || !cwd) return null;
        try {
          return await adapter.getConversationTitle(providerSessionId, cwd);
        } catch (e) {
          logger.debug(`[session-auto-name] no provider title for ${sessionId}:`, e);
          return null;
        }
      },
      firstPrompt: () => firstUserPrompt(prelaunchPrefixedEvents(sessionId)),
    });
    if (!next || !(await worktreeManager.saveAutoDisplayName(sessionId, state, next))) return null;
    if (next.source !== 'auto') return null;
    sessionManager.renameSession(sessionId, next.displayName);
    return next.displayName;
  });

  // ─── Conversation goal ───

  ipcMain.handle(IPC.SESSION_GOAL_GET, async (_event, sessionId: string): Promise<ConversationGoal | null> => {
    return (await worktreeManager.getGoal(sessionId)) ?? null;
  });

  ipcMain.handle(IPC.SESSION_GOALS_GET, async (_event, sessionIds: unknown): Promise<Record<string, ConversationGoal>> => {
    if (!Array.isArray(sessionIds)) return {};
    return worktreeManager.getGoals(sessionIds.filter((id): id is string => typeof id === 'string'));
  });

  ipcMain.handle(IPC.SESSION_GOAL_SET, async (_event, sessionId: string, text: string): Promise<ConversationGoal | null> => {
    return worktreeManager.saveGoal(sessionId, cleanUserGoal(typeof text === 'string' ? text : ''), 'user');
  });

  ipcMain.handle(IPC.SESSION_GOAL_HIDE, async (_event, sessionId: string, hidden: boolean): Promise<ConversationGoal | null> => {
    return worktreeManager.setGoalHidden(sessionId, hidden === true);
  });

  ipcMain.handle(IPC.SESSION_GOAL_AUTO, async (_event, sessionId: string): Promise<ConversationGoal | null> => {
    if (!settings.getSettings().showConversationGoal || goalInFlight.has(sessionId)) return null;
    const attempts = goalAutoAttempts.get(sessionId);
    if (attempts >= MAX_GOAL_AUTO_ATTEMPTS) return null;
    // Marked before the first await, so a second call can't pass the checks.
    goalInFlight.add(sessionId);
    try {
      const current = await worktreeManager.getGoal(sessionId);
      // Only ever once: a goal generated or typed before, even one the user
      // cleared, stays as it is. Refresh makes a new one on request. None for
      // a conversation whose bar was closed: nobody would see it.
      if (!current || current.source || current.hidden) return null;
      const input = goalInputFromEvents(prelaunchPrefixedEvents(sessionId));
      if (input.prompts.length === 0 || !input.reply) return null; // no reply to summarise yet
      goalAutoAttempts.set(sessionId, attempts + 1);
      return await generateAndSaveGoal(sessionId, current, input);
    } catch (e) {
      logger.warn(`Automatic goal failed for ${sessionId}:`, e);
      if (/does not support text generation/.test(String((e as Error)?.message ?? e))) {
        goalAutoAttempts.set(sessionId, MAX_GOAL_AUTO_ATTEMPTS);
      }
      return null;
    } finally {
      goalInFlight.delete(sessionId);
    }
  });

  ipcMain.handle(IPC.SESSION_GOAL_REFRESH, async (_event, sessionId: string, substitute?: unknown): Promise<ConversationGoal | null> => {
    // One is already being written: its result is on the way.
    if (goalInFlight.has(sessionId)) return (await worktreeManager.getGoal(sessionId)) ?? null;
    goalInFlight.add(sessionId);
    try {
      const current = await worktreeManager.getGoal(sessionId);
      if (!current) return null;
      const input = goalInputFromEvents(prelaunchPrefixedEvents(sessionId));
      // Not saved when the goal was edited meanwhile: the edit stands.
      const agent = typeof substitute === 'string' ? substitute : undefined;
      return (await generateAndSaveGoal(sessionId, current, input, agent)) ?? (await worktreeManager.getGoal(sessionId)) ?? null;
    } finally {
      goalInFlight.delete(sessionId);
    }
  });

  // ─── Branches ───

  ipcMain.handle(IPC.BRANCH_LIST, async (_event, repoPath: string, opts?: { fetch?: boolean }) => {
    return listBranches(repoPath, { fetch: opts?.fetch !== false });
  });

  ipcMain.handle(IPC.BRANCH_CHECKED_OUT, async (_event, repoPath: string) => {
    return Object.fromEntries(await worktreeBranches(repoPath));
  });

  /** The window waits for these before it reads the status or the PRs, so
   *  they stop when those would. Not background work, though: a new thread
   *  waits for them too, and must not fail while the process host restarts. */
  async function readDefaultBranch<T>(read: (cwd: string, opts: { timeout: number }) => Promise<T>, repoPath: string): Promise<T> {
    try {
      return await read(repoPath, { timeout: BACKGROUND_LIMIT_MS });
    } catch (e) {
      throw (e as { timedOut?: unknown } | null)?.timedOut === true ? new Error(GIT_DID_NOT_ANSWER, { cause: e }) : e;
    }
  }

  ipcMain.handle(IPC.BRANCH_DEFAULT, (_event, repoPath: string) => readDefaultBranch(getDefaultBranch, repoPath));

  ipcMain.handle(IPC.BRANCH_DEFAULT_KNOWN, (_event, repoPath: string) => readDefaultBranch(knownDefaultBranch, repoPath));

  ipcMain.handle(IPC.PROJECT_COPY_FILES, async (_event, repoPath: string, patterns: unknown): Promise<ProjectCopyFiles> => {
    const list = Array.isArray(patterns) ? patterns.filter((p) => typeof p === 'string') : [...await worktreeManager.defaultCopyPatterns(repoPath)];
    try {
      const match = await matchCopyFiles(repoPath, list);
      return { patterns: list, ...match, unignored: await unignoredFiles(repoPath, list, match.files) };
    } catch (e) {
      // The list still shows, so it can be changed.
      return { patterns: list, files: [], tracked: 0, more: false, unignored: [], error: errorMessage(e) };
    }
  });

  ipcMain.handle(IPC.THREAD_DISK_USAGE, async (_event, id: string): Promise<ThreadDiskUsage | null> => {
    const worktrees = await worktreeManager.ownWorktrees(id);
    if (worktrees.length === 0) return null;
    const sharers = (await worktreeManager.threadsIn(id)).filter((t) => t !== id);
    const usage: ThreadDiskUsage = { bytes: 0, refilled: [], partial: false, sharers };
    for (const { path: root, repoPath } of worktrees) {
      // Git fails in a linked worktree whose project is gone: its size still
      // counts, and so do the folders of the others.
      const folders = await refilledFolders(root).catch((e) => {
        logger.warn(`Could not list what git ignores in ${root}:`, e);
        usage.partial = true;
        return [];
      });
      const measured = await measureTree({ root, folders });
      usage.bytes += measured.bytes;
      usage.refilled.push(...folders.map((folder, i) => ({ path: folder, ...(repoPath ? { repoPath } : {}), bytes: measured.folders[i] })));
    }
    return usage;
  });

  ipcMain.handle(IPC.THREAD_FREE_SPACE, async (_event, id: string): Promise<FreeSpaceResult> => {
    const threads = await worktreeManager.threadsIn(id);
    // Asked again before each folder: it can be opened meanwhile. A terminal
    // can run without an agent, with a dev server in it.
    const refuseOpen = () => {
      const open = threads.filter((t) => sessionManager.isLive(t) || sessionManager.hasPendingSetup(t) || terminalManager.isAlive(t));
      if (open.includes(id)) throw new Error('The thread is open. Close it first.');
      if (open.length > 0) throw new Error("Another thread is open in this thread's worktree. Close that one first.");
    };
    refuseOpen();
    const result: FreeSpaceResult = { inUse: [], pending: [] };
    for (const { path: root, repoPath } of await worktreeManager.ownWorktrees(id)) {
      // Looked for again, never taken from the window.
      const folders = await refilledFolders(root).catch((e) => {
        logger.warn(`Could not list what git ignores in ${root}:`, e);
        return [];
      });
      for (const folder of folders) {
        refuseOpen();
        const went = await worktreeManager.deleteFolder(root, folder);
        if (went !== 'deleted') result[went].push({ path: folder, ...(repoPath ? { repoPath } : {}) });
      }
    }
    logger.info(`Deleted the packages and caches of thread ${id} (${result.inUse.length} in use, ${result.pending.length} to try again)`);
    return result;
  });

  ipcMain.handle(IPC.BRANCH_RENAME, async (_event, sessionId: string, newBranchName: string) => {
    const newName = await worktreeManager.renameBranch(sessionId, newBranchName);
    sessionManager.setBranch(sessionId, newName);
    return { branch: newName };
  });

  /** Worktrees of linked projects said to keep the placeholder. */
  const toldOfPlaceholder = new Set<string>();

  /** The same for linked projects still on the placeholder of a thread whose
   *  branch its agent named itself: they get that name. */
  async function nameLinkedBranches(id: string): Promise<void> {
    const onPlaceholder = (worktreeManager.getWorktree(id)?.linked ?? []).filter((l) => l.branch === tempBranchName(id));
    // As below: not under a git command of the agent's, or a push from there.
    if (onPlaceholder.length === 0 || sessionManager.isWorking(id)) return;
    const pushing = [...pushes].filter((p) => !p.naming).map((p) => p.path);
    const naming = worktreeManager.nameLinks(id, pushing);
    autoRenames.set(naming, onPlaceholder.map((l) => l.path));
    const { named, left } = await naming.finally(() => autoRenames.delete(naming));
    const live = sessionManager.getSession(id);
    const thread = worktreeManager.getWorktree(id) ?? live;
    if (!live || !thread) return;
    const nameOf = (link: LinkedCheckout) => projectName(link.repoPath, threadProjects(thread));
    // What was said of it before no longer holds.
    for (const link of named) {
      if (toldOfPlaceholder.delete(link.path)) live.emit?.({ type: 'status', message: `${nameOf(link)} is on ${link.branch} now.` });
    }
    for (const { link, ...rest } of left) {
      if (toldOfPlaceholder.has(link.path)) continue;
      toldOfPlaceholder.add(link.path);
      live.emit?.({ type: 'status', message: rest.commitsOn === undefined
        ? `${nameOf(link)} couldn't take this thread's branch name, ${thread.branch}, so it stays on ${link.branch}: ${rest.why}.`
        : `Git renamed ${nameOf(link)}'s branch to ${rest.commitsOn}, but couldn't tell this thread's worktree of it, which shows no commits until that is put right. Grove Bench tries again after each turn.` });
    }
  }

  /** Take the branch a thread's worktree is on now as the thread's, if its
   *  agent changed it. That branch, or null when it didn't. */
  async function takeBranch(id: string): Promise<string | null> {
    const moved = await worktreeManager.syncBranch(id);
    for (const sharer of moved?.sessionIds ?? []) sessionManager.setBranch(sharer, moved!.branch);
    return moved?.branch ?? null;
  }

  ipcMain.handle(IPC.BRANCH_AUTO_NAME, async (_event, sessionId: string): Promise<string | null> => {
    const live = sessionManager.getSession(sessionId);
    if (live) await nameLinkedBranches(sessionId);
    // Only the conversation that owns the placeholder renames it: one attached
    // to the same worktree has another id, and follows via BRANCH_SYNC.
    if (!live || live.branch !== tempBranchName(sessionId) || !isTempBranch(live.branch)) return null;
    if (branchAutoNameInFlight.has(sessionId)) return null;
    // Renaming the checked-out branch while the agent works could break a git
    // command it is running (a push of the old name, say). The
    // renderer asks again after the next turn ends.
    if (sessionManager.isWorking(sessionId) || isPushing(sessionId)) return null;
    const attempts = branchAutoNameAttempts.get(sessionId);
    if (attempts >= MAX_BRANCH_AUTO_NAME_ATTEMPTS) return null;
    // The agent may have named the branch itself in the turn that just ended.
    const moved = await takeBranch(sessionId);
    if (moved !== null) {
      await nameLinkedBranches(sessionId);
      return moved;
    }
    // As the chat showed it: attached files as a name label, not their content,
    // which would otherwise crowd the typed task out of the prompt.
    // Only what whoever writes it may see: after a switch without the
    // transcript, the first message since. The title may sum up the rest.
    const events = prelaunchPrefixedEvents(sessionId);
    const seen = eventsAgentMaySee(events);
    const sent = firstUserPrompt(seen);
    const task = sent ? displayTextFromSent(sent).trim() : '';
    if (!task) return null; // nothing to name it from yet
    // Picked now, as the thread can move to another agent during the waits.
    const source = plainModelFor('branchNames') ?? live.adapter;

    branchAutoNameInFlight.add(sessionId);
    branchAutoNameAttempts.set(sessionId, attempts + 1);
    try {
      const title = seen.length === events.length ? (await worktreeManager.getDisplayNameState(sessionId))?.displayName ?? null : null;
      const name = branchAutoNamePending.get(sessionId) ?? await generateBranchName({
        repoPath: live.repoPath,
        linkedRepos: live.linked?.map((l) => l.repoPath),
        cwd: live.worktreePath,
        task,
        title,
        rule: branchNamingRule(settings.getSettings(), live.repoPath) || null,
      }, source);
      branchAutoNamePending.delete(sessionId);
      // The user may have renamed it while the name was being generated.
      if (sessionManager.getSession(sessionId)?.branch !== tempBranchName(sessionId)) return null;
      // A queued message may have started a turn meanwhile, or the user a
      // push: try again after it, without using up an attempt.
      if (sessionManager.isWorking(sessionId) || isPushing(sessionId)) {
        branchAutoNameAttempts.set(sessionId, attempts);
        branchAutoNamePending.set(sessionId, name);
        return null;
      }
      const renaming = worktreeManager.renameBranch(sessionId, name);
      autoRenames.set(renaming, checkoutPaths(sessionId));
      const newName = await renaming.finally(() => autoRenames.delete(renaming));
      sessionManager.setBranch(sessionId, newName);
      logger.info(`Named branch for ${sessionId}: ${newName}`);
      const thread = worktreeManager.getWorktree(sessionId);
      const own = (thread?.linked ?? []).filter((l) => l.branch !== newName);
      if (thread && own.length > 0) {
        const among = threadProjects(thread);
        live.emit?.({ type: 'status', message: `This thread's branch is now ${newName}. ${own.map((l) => `${projectName(l.repoPath, among)} stays on ${l.branch}, as its branch was changed there.`).join(' ')}` });
      }
      return newName;
    } catch (e) {
      // Pushed already, generation failed, or the agent can't generate text.
      // The placeholder stays; the user can still rename it by hand.
      logger.warn(`Automatic branch name failed for ${sessionId}:`, e);
      if (/pushed to a remote|does not support text generation/.test(String((e as Error)?.message ?? e))) {
        branchAutoNameAttempts.set(sessionId, MAX_BRANCH_AUTO_NAME_ATTEMPTS);
      }
      return null;
    } finally {
      branchAutoNameInFlight.delete(sessionId);
    }
  });

  ipcMain.handle(IPC.CHECKOUT_SHARERS, async (_event, sessionId: string): Promise<string[]> => {
    return worktreeManager.checkoutSharers(sessionId);
  });

  ipcMain.handle(IPC.BRANCH_SWITCH, async (
    _event, sessionId: string, branch: string, opts?: { create?: boolean; busySessionIds?: string[] },
  ): Promise<BranchSwitchResult> => {
    if (typeof branch !== 'string') return { success: false, error: 'Pick a branch.' };
    const create = opts?.create === true;
    const busySessionIds = Array.isArray(opts?.busySessionIds) ? opts.busySessionIds : [];
    logger.info(`Switching session ${sessionId} to ${create ? 'new ' : ''}branch ${branch}`);
    const result = await worktreeManager.switchBranch(sessionId, branch, { create, busySessionIds });
    if (result.success) {
      for (const id of result.sessionIds) sessionManager.setBranch(id, result.branch);
    } else {
      logger.warn(`Branch switch failed for session ${sessionId}: ${result.error}`);
    }
    return result;
  });

  // Polled to keep what's shown current: background work (background-work.ts).
  ipcMain.handle(IPC.BRANCH_SYNC, (_event, sessionId: string) => inBackground(async (): Promise<BranchSyncResult | null> => {
    const result = await worktreeManager.syncBranch(sessionId);
    if (result) {
      logger.info(`Session ${sessionId} checkout is now on branch ${result.branch}`);
      for (const id of result.sessionIds) sessionManager.setBranch(id, result.branch);
    }
    return result;
  }, { repo: worktreeManager.getWorktree(sessionId)?.repoPath }));

  // ─── Worktrees ───

  ipcMain.handle(IPC.WORKTREE_LIST, async (_event, repoPath: string) => {
    const worktrees = await worktreeManager.list(repoPath);
    for (const wt of worktrees) {
      worktreeManager.register(wt);
    }
    return worktrees;
  });

  ipcMain.handle(IPC.WORKTREE_LIST_REPOS, async () => {
    return listProjects(await worktreeManager.listRepos());
  });

  ipcMain.handle(IPC.WORKTREE_THREAD_IDS, () => worktreeManager.threadIds());

  // ─── Prerequisites ───

  // Core check (git + agent). Carries forward the last known gh status so the
  // renderer keeps PR features enabled while the slower gh check runs. Every
  // result is cached, pass or fail: the renderer shows it at the next launch
  // while a fresh check runs, and nothing blocks on it.
  ipcMain.handle(IPC.PREREQUISITES_CHECK, async (): Promise<PrerequisiteStatus> => {
    return savedCoreStatus(await checkCorePrerequisites());
  });

  /** A core check, cached and ready to send. Each agent's key state is read
   *  again here, in the same tick as the save and the reply: the check takes
   *  seconds, and a key saved or removed meanwhile (whose own reply goes out
   *  first) mustn't be undone by the check's older reading. */
  function savedCoreStatus(core: PrerequisiteStatus): PrerequisiteStatus {
    const agents = Object.fromEntries(Object.entries(core.agents).map(([id, agent]) => {
      const adapter = adapterRegistry.get(id);
      return [id, adapter?.apiKey ? { ...agent, apiKey: apiKeyState(adapter) } : agent];
    }));
    const status: PrerequisiteStatus = { ...core, agents, gh: loadPrerequisiteCache()?.status.gh };
    savePrerequisiteCache(status);
    return status;
  }

  ipcMain.handle(IPC.PREREQUISITES_CACHED, (): PrerequisiteStatus | null => {
    return loadPrerequisiteCache()?.status ?? null;
  });

  // One agent's sign-in, checked for real (it starts the agent briefly),
  // then the core check again so the answer shows everywhere. A check that
  // couldn't tell (the agent didn't start, or timed out) changes nothing, and
  // says why rather than leaving the old answer to look like a new one.
  ipcMain.handle(IPC.PREREQUISITES_CHECK_SIGN_IN, async (_event, adapterId: unknown): Promise<PrerequisiteStatus> => {
    const adapter = typeof adapterId === 'string' ? adapterRegistry.get(adapterId) : undefined;
    if (!adapter?.checkSignIn) throw new Error('This agent can\'t be asked whether it is signed in.');
    const check = await adapter.checkSignIn();
    if (check.signedIn === null) {
      throw new Error(`Couldn't check the sign-in: ${check.message?.replace(/[.\s]*$/, '') || `${adapter.displayName} didn't answer`}. Try again.`);
    }
    return savedCoreStatus(await checkCorePrerequisites());
  });

  ipcMain.handle(IPC.PREREQUISITES_GH, async () => {
    const gh = await checkGh();
    const cached = loadPrerequisiteCache();
    if (cached) savePrerequisiteCache({ ...cached.status, gh });
    return gh;
  });

  // Saving or removing a key only changes that agent's key state, so patch
  // the last check rather than re-running every CLI probe (which can take
  // seconds). What the agent's last start said about its sign-in may have
  // been about the old key, so it is unchecked again.
  async function withFreshApiKeyState(adapter: AgentAdapter): Promise<PrerequisiteStatus> {
    const forgot = forgetAgentSignIn(adapter.id);
    const cached = loadPrerequisiteCache()?.status;
    const agent = cached?.agents[adapter.id];
    const status: PrerequisiteStatus = cached && agent
      ? {
          ...cached,
          agents: {
            ...cached.agents,
            [adapter.id]: {
              ...agent,
              ...(forgot && agent.available ? { authenticated: true, authUnchecked: true, authMessage: undefined, authErrorMessage: undefined } : {}),
              apiKey: apiKeyState(adapter),
            },
          },
        }
      : { ...(await checkCorePrerequisites()), gh: cached?.gh };
    savePrerequisiteCache(status);
    return status;
  }

  function adapterForKey(adapterId: unknown): AgentAdapter {
    const adapter = typeof adapterId === 'string' ? adapterRegistry.get(adapterId) : undefined;
    if (!adapter) throw new Error(`Unknown agent: ${String(adapterId)}`);
    if (!adapter.apiKey) throw new Error(`${adapter.displayName} does not take an API key.`);
    return adapter;
  }

  // A key the provider refuses is turned away here, so a typo shows up next
  // to the field rather than after a conversation has been created. When the
  // provider can't be reached the key is saved anyway and marked unchecked.
  ipcMain.handle(IPC.CREDENTIALS_SET_API_KEY, async (_event, adapterId: unknown, rawKey: unknown): Promise<PrerequisiteStatus> => {
    const adapter = adapterForKey(adapterId);
    const key = parseApiKey(rawKey);
    if (!canStoreApiKey()) {
      throw new Error('This computer has no secure storage, so the API key cannot be saved.');
    }
    const accepted = adapter.verifyApiKey ? await adapter.verifyApiKey(key) : true;
    if (accepted === false) {
      throw new Error('That key was refused. Check you copied all of it, or create a new one.');
    }
    saveApiKey(adapter.id, key, { unverified: accepted === null });
    return withFreshApiKeyState(adapter);
  });

  ipcMain.handle(IPC.CREDENTIALS_CLEAR_API_KEY, async (_event, adapterId: unknown, accountRemoved?: unknown): Promise<PrerequisiteStatus> => {
    const adapter = adapterForKey(adapterId);
    if (accountRemoved === true) deleteSavedApiKey(adapter.id);
    else clearApiKey(adapter.id);
    return withFreshApiKeyState(adapter);
  });

  // A model API for small background jobs (plain-model.ts)
  ipcMain.handle(IPC.PLAIN_MODEL_KEY_STATE, (_event, server: unknown) => plainModelKeyState(parsePlainModelServer(server)));
  ipcMain.handle(IPC.PLAIN_MODEL_SAVE_KEY, (_event, server: unknown, key: unknown) => savePlainModelKey(parsePlainModelServer(server), key));
  ipcMain.handle(IPC.PLAIN_MODEL_CLEAR_KEY, (_event, server: unknown) => clearPlainModelKey(parsePlainModelServer(server)));
  ipcMain.handle(IPC.PLAIN_MODEL_LIST, (_event, server: unknown) => listPlainModels(parsePlainModelServer(server)));
  ipcMain.handle(IPC.PLAIN_MODEL_TEST, (_event, server: unknown, model: unknown) => testPlainModel(parsePlainModelServer(server), model));

  ipcMain.handle(IPC.CREDENTIALS_SEAL, (_event, value: unknown): string => sealSecret(value));

  ipcMain.on(IPC.APP_RESTORE_COMPLETE, () => {
    appEvents.emit('restore-complete');
  });

  // ─── Agent I/O ───

  ipcMain.on(IPC.AGENT_SEND, (
    event,
    sessionId: string,
    content: string,
    images?: import('../shared/types.js').ImageAttachment[],
    files?: import('../shared/types.js').FileAttachment[],
    opts?: unknown,
  ) => {
    const continued = typeof opts === 'object' && opts !== null && (opts as { continued?: unknown }).continued === true;
    const tries = typeof opts === 'object' && opts !== null ? (opts as { replaces?: unknown }).replaces : undefined;
    const replaces = Array.isArray(tries) ? tries.filter((uuid): uuid is string => typeof uuid === 'string') : [];
    const given = typeof opts === 'object' && opts !== null ? (opts as { uuid?: unknown }).uuid : undefined;
    const uuid = typeof given === 'string' ? given : undefined;
    // Tell the user the prompt was not delivered, then unlock the renderer
    // so it doesn't stay stuck in "Writing message".
    const notDelivered = (message: string) => {
      const channel = `${IPC.AGENT_EVENT}:${sessionId}`;
      if (event.sender.isDestroyed()) return;
      event.sender.send(channel, { type: 'error', message, undelivered: true, ...(uuid ? { uuid } : {}) });
      event.sender.send(channel, { type: 'process_exit' });
    };
    sessionManager.sendMessage(sessionId, content, images, files, { continued, ...(replaces.length > 0 ? { replaces } : {}), ...(uuid ? { uuid } : {}) }).then(
      (ok) => {
        if (ok === 'nothing-to-send') notDelivered('Message not sent: its attachments were left out and nothing was typed.');
        else if (ok === 'sent-before') notDelivered('Message not sent again: the thread has it already.');
        // The thread is closing, or Grove Bench is: nothing was refused, and
        // the window keeps the message for when the thread is opened again.
        else if (!ok && sessionManager.isClosing(sessionId)) return;
        // Session is dead or never connected
        else if (!ok) notDelivered('Message not delivered: the agent is not connected. Send it again once the thread shows as connected.');
      },
      (err) => {
        logger.warn(`[AGENT_SEND] session=${sessionId} failed:`, err);
        notDelivered('Message not delivered: sending it failed. See the log for details, then send it again.');
      },
    );
  });

  // A steer: a message into the turn that is running now. The renderer
  // queues it instead when this says it didn't go.
  ipcMain.handle(IPC.AGENT_STEER, (_event, sessionId: unknown, content: unknown, uuid: unknown) =>
    typeof sessionId === 'string' && typeof content === 'string' && typeof uuid === 'string'
      ? sessionManager.steerMessage(sessionId, content, uuid)
      : 'not-running');

  // The file name is checked against the stored-name pattern, so it can't
  // reach outside the conversation's attachments folder.
  ipcMain.handle(IPC.ATTACHMENT_OPEN, (_event, sessionId: unknown, file: unknown) =>
    typeof sessionId === 'string' && typeof file === 'string' ? openAttachedFile(sessionId, file) : false);
  ipcMain.handle(IPC.ATTACHMENT_SHOW_IN_FOLDER, (_event, sessionId: unknown, file: unknown) =>
    typeof sessionId === 'string' && typeof file === 'string' ? showAttachedFileInFolder(sessionId, file) : false);
  // Checked the same way: only a stored name in the conversation's own folder.
  ipcMain.handle(IPC.ATTACHMENT_READ, (_event, sessionId: unknown, file: unknown) =>
    typeof sessionId === 'string' && typeof file === 'string' ? readAttachedFile(sessionId, file) : null);

  ipcMain.handle(IPC.WORKTREE_FILE_OPEN, async (_event, sessionId: unknown, filePath: unknown): Promise<OpenWorktreeFileResult> => {
    const worktree = typeof sessionId === 'string' ? worktreeManager.getWorktree(sessionId) : undefined;
    if (!worktree || typeof filePath !== 'string') return { kind: 'missing' };
    const checkout = folderHolding(worktree, filePath);
    return openWorktreeFile(checkout.path, filePath, !!checkout.linkedRepo);
  });

  ipcMain.handle(IPC.WORKTREE_FILE_SHOW_IN_FOLDER, (_event, sessionId: unknown, filePath: unknown) => {
    const worktree = typeof sessionId === 'string' ? worktreeManager.getWorktree(sessionId) : undefined;
    return worktree && typeof filePath === 'string' ? showWorktreeFileInFolder(folderHolding(worktree, filePath).path, filePath) : false;
  });

  ipcMain.handle(IPC.WORKTREE_FILE_LOCATE, (_event, sessionId: unknown, filePath: unknown): ChangedFileLocation | null => {
    const worktree = typeof sessionId === 'string' ? worktreeManager.getWorktree(sessionId) : undefined;
    return worktree && typeof filePath === 'string' ? locateChangedFile(worktree, filePath) : null;
  });

  // An image in the thread: a saved copy (checked against the stored-name
  // pattern), or a file in one of the thread's worktrees (checked to be an
  // image inside it).
  const worktreeOf = (id: string, filePath: string) => {
    const worktree = worktreeManager.getWorktree(id);
    return worktree && folderHolding(worktree, filePath).path;
  };
  ipcMain.handle(IPC.IMAGE_DOWNLOAD, (_event, sessionId: unknown, source: unknown, name: unknown) => {
    const image = parseImageSource(source);
    return typeof sessionId === 'string' && image
      ? downloadImage(sessionId, image, typeof name === 'string' ? name : undefined, worktreeOf)
      : null;
  });
  ipcMain.handle(IPC.IMAGE_SHOW_IN_FOLDER, (_event, sessionId: unknown, source: unknown) => {
    const image = parseImageSource(source);
    return typeof sessionId === 'string' && image ? showImageInFolder(sessionId, image, worktreeOf) : false;
  });

  ipcMain.handle(IPC.AGENT_SET_MODE, (_event, sessionId: string, mode: string) => {
    return sessionManager.setMode(sessionId, mode);
  });

  ipcMain.handle(IPC.AGENT_SET_MODEL, (_event, sessionId: string, model?: string) => {
    return sessionManager.setModel(sessionId, model);
  });

  ipcMain.handle(IPC.AGENT_GET_CONTROLS, (_event, sessionId: string) => {
    return sessionManager.getControls(sessionId);
  });

  ipcMain.handle(IPC.AGENT_GET_USAGE, (_event, sessionId: string) => {
    return sessionManager.getUsage(sessionId);
  });

  ipcMain.handle(IPC.AGENT_SWITCH, (_event, sessionId: unknown, adapterId: unknown, transcript: unknown) => {
    if (typeof sessionId !== 'string' || typeof adapterId !== 'string') throw new Error('Bad agent switch request');
    return sessionManager.switchAgent(sessionId, adapterId, { transcript: transcript === true });
  });

  ipcMain.handle(IPC.AGENT_CAN_RETURN, (_event, sessionId: string, adapterId: string) => {
    return sessionManager.canReturnToAgent(sessionId, adapterId);
  });

  ipcMain.handle(IPC.AGENT_GET_CACHED_USAGE, (_event, adapterId: string) => {
    return typeof adapterId === 'string' ? loadUsageSnapshot(adapterId) : null;
  });

  ipcMain.handle(IPC.AGENT_SET_CONTROL, (_event, sessionId: string, controlId: string, value: string) => {
    return sessionManager.setControl(sessionId, controlId, value);
  });

  ipcMain.handle(IPC.AGENT_MCP_LIST, (_event, sessionId: string) => {
    return sessionManager.listMcpServers(sessionId);
  });

  ipcMain.handle(IPC.AGENT_MCP_CONTEXT_COST, (_event, sessionId: string) => {
    return sessionManager.getMcpContextCost(sessionId);
  });

  ipcMain.handle(IPC.AGENT_ASK_PROJECT_SETTINGS, (_event, sessionId: string) => {
    return sessionManager.askProjectSettingsAgain(sessionId);
  });

  ipcMain.handle(IPC.AGENT_MCP_RECONNECT, (_event, sessionId: string, serverName: string) => {
    return sessionManager.reconnectMcpServer(sessionId, serverName);
  });

  ipcMain.handle(IPC.AGENT_MCP_TOGGLE, (_event, sessionId: string, serverName: string, enabled: boolean) => {
    return sessionManager.setMcpServerEnabled(sessionId, serverName, enabled);
  });

  ipcMain.handle(IPC.AGENT_MCP_RECONNECT_DOWN, (_event, sessionId: string, serverName?: string) => {
    return sessionManager.reconnectDownMcpServers(sessionId, serverName);
  });

  ipcMain.handle(IPC.AGENT_MCP_AUTHENTICATE, async (_event, sessionId: string, serverName: string) => {
    const result = await sessionManager.authenticateMcpServer(sessionId, serverName);
    if (result.authUrl) {
      if (!/^https?:\/\//i.test(result.authUrl)) {
        throw new Error('MCP sign-in returned a non-http auth URL');
      }
      await shell.openExternal(result.authUrl);
    }
    return result;
  });

  /** A thread's agent, running or not: the live one, else the one its
   *  manifest records, else the default for an id with no thread (yet).
   *  Undefined when the recorded agent is gone, so no other agent's files
   *  are read or written for it. */
  async function threadAgent(sessionId: string): Promise<AgentAdapter | undefined> {
    const live = sessionManager.getSessionAdapter(sessionId);
    if (live) return live;
    const recorded = sessionId ? await worktreeManager.getAdapterType(sessionId).catch(() => undefined) : undefined;
    return recorded ? adapterRegistry.get(recorded) : adapterRegistry.getDefault();
  }

  ipcMain.handle(IPC.SKILLS_LIST, async (_event, sessionId: string, fallbackPath: string) => {
    const adapter = await threadAgent(sessionId);
    const root = sessionManager.getWorktreePath(sessionId) ?? fallbackPath;
    if (!root || !adapter?.listSkills) return [];
    const skills = await adapter.listSkills(root);
    // A thread in its own worktree may have project skills a new thread
    // wouldn't (not committed, or only on its branch).
    const repoPath = sessionManager.getSession(sessionId)?.repoPath;
    return repoPath ? markWorktreeOnly(skills, root, repoPath) : skills;
  });

  ipcMain.handle(IPC.SKILLS_LIST_FOR_AGENT, async (_event, agentId: unknown, repoPath: unknown) => {
    if (typeof agentId !== 'string' || typeof repoPath !== 'string' || !repoPath) return [];
    // A gone agent lists nothing rather than the default agent's skills.
    const adapter = adapterRegistry.get(agentId);
    return adapter?.listSkills ? adapter.listSkills(repoPath) : [];
  });

  ipcMain.handle(IPC.SKILLS_MISSING, async (_event, run: SkillRunTarget) => {
    const dirs = adapterRegistry.get(run.agentId)?.skillDirs;
    return dirs ? skillMissing(dirs, run) : null;
  });

  ipcMain.handle(IPC.SKILLS_ADD, async (_event, sessionId: string, fallbackPath: string, def: unknown) => {
    const adapter = await threadAgent(sessionId);
    if (!adapter) throw new Error("This thread's agent isn't available any more, so skills can't be added for it");
    if (!adapter.addSkill) {
      throw new Error(`${adapter.displayName} does not support adding skills`);
    }
    const root = sessionManager.getWorktreePath(sessionId) ?? fallbackPath;
    if (!root) throw new Error('No project root available for this thread');
    const d = def as Partial<SkillDefinition> | null;
    if (!d || typeof d.name !== 'string' || typeof d.description !== 'string' || typeof d.instructions !== 'string'
      || (d.scope !== 'project' && d.scope !== 'user')) throw new Error('No skill given');
    return adapter.addSkill(root, { name: d.name, description: d.description, instructions: d.instructions, scope: d.scope }, accountLinkDirs());
  });

  /** Where a thread's skills are edited: its project root and its agent's
   *  skill folders, which bound the files that can be read and written. */
  async function skillEditTarget(sessionId: string, fallbackPath: string, skillPath: unknown): Promise<{ root: string; dirs: SkillDirs; skillPath: string }> {
    if (typeof skillPath !== 'string' || !skillPath) throw new Error('No skill given');
    const dirs = (await threadAgent(sessionId))?.skillDirs;
    if (!dirs) throw new Error("This thread's agent has no skill files Grove can edit");
    const root = sessionManager.getWorktreePath(sessionId) ?? fallbackPath;
    if (!root) throw new Error('No project root available for this thread');
    return { root, dirs: { ...dirs, userLinks: accountLinkDirs() }, skillPath };
  }

  ipcMain.handle(IPC.SKILLS_READ, async (_event, sessionId: string, fallbackPath: string, skillPath: unknown) => {
    const { root, dirs, skillPath: file } = await skillEditTarget(sessionId, fallbackPath, skillPath);
    return readSkillFile(root, dirs, file);
  });

  ipcMain.handle(IPC.SKILLS_SAVE, async (_event, sessionId: string, fallbackPath: string, skillPath: unknown, expected: unknown, content: unknown) => {
    if (typeof expected !== 'string' || typeof content !== 'string') throw new Error('No skill text given');
    const { root, dirs, skillPath: file } = await skillEditTarget(sessionId, fallbackPath, skillPath);
    return saveSkillFile(root, dirs, file, expected, content);
  });

  ipcMain.handle(IPC.SKILLS_SET_REACH, async (_event, sessionId: string, fallbackPath: string, skillPath: unknown, reach: unknown) => {
    const r = reach as Partial<SkillReach> | null;
    if (!r || (r.agents !== 'claude' && r.agents !== 'all') || (r.projects !== 'project' && r.projects !== 'all')) throw new Error('No reach given');
    const { root, dirs, skillPath: file } = await skillEditTarget(sessionId, fallbackPath, skillPath);
    await setSkillReach(root, dirs, file, { agents: r.agents, projects: r.projects });
  });

  ipcMain.handle(IPC.SKILLS_SHOW_FOLDER, async (_event, sessionId: string, fallbackPath: string, skillPath: unknown) => {
    const { root, dirs, skillPath: file } = await skillEditTarget(sessionId, fallbackPath, skillPath);
    shell.showItemInFolder((await readSkillFile(root, dirs, file)).path);
  });

  ipcMain.handle(IPC.SKILLS_OPEN, async (_event, sessionId: string, fallbackPath: string, skillPath: unknown) => {
    const { root, dirs, skillPath: file } = await skillEditTarget(sessionId, fallbackPath, skillPath);
    const target = (await readSkillFile(root, dirs, file)).path;
    if (!(await openInEditor(target, undefined))) throw new Error('Could not open SKILL.md: it is gone.');
  });

  /** Where Share and Link work for a thread: its project root, and Claude
   *  Code's folders — the thread's agent's when it needs links (a Claude
   *  account's user folder is its own), else the default's, as Share still
   *  helps other agents there. */
  async function sharingTarget(sessionId: string, fallbackPath: string): Promise<{ root: string; dirs: SkillDirs }> {
    const own = (await threadAgent(sessionId))?.skillDirs;
    const links = !!own && (!readsSharedSkills(own, 'project') || !readsSharedSkills(own, 'user'));
    const root = sessionManager.getWorktreePath(sessionId) ?? fallbackPath;
    if (!root) throw new Error('No project root available for this thread');
    return { root, dirs: { ...(links ? own : CLAUDE_SKILL_DIRS), userLinks: accountLinkDirs() } };
  }

  ipcMain.handle(IPC.SKILLS_SHARING, async (_event, sessionId: string, fallbackPath: string) => {
    const { root, dirs } = await sharingTarget(sessionId, fallbackPath);
    return skillSharing(root, dirs);
  });

  ipcMain.handle(IPC.SKILLS_LINK, async (_event, sessionId: string, fallbackPath: string) => {
    const { root, dirs } = await sharingTarget(sessionId, fallbackPath);
    return linkSkills(root, dirs);
  });

  ipcMain.handle(IPC.SKILLS_SUGGESTIONS_GET, (_event, repoPath: string) => {
    return skillSuggestions.getCachedSuggestions(repoPath);
  });

  ipcMain.handle(IPC.SKILLS_SUGGESTIONS_ANALYZE, (_event, repoPath: string) => {
    return sessionManager.analyzeSkillSuggestionsForRepo(repoPath);
  });

  ipcMain.handle(IPC.SKILLS_SUGGESTION_DISMISS, (_event, repoPath: string, suggestionId: string) => {
    skillSuggestions.dismissSuggestion(repoPath, suggestionId);
  });

  ipcMain.handle(IPC.AGENT_PERMISSION, (_event, sessionId: string, decision: PermissionDecision) => {
    return sessionManager.respondToPermission(sessionId, decision);
  });

  ipcMain.handle(IPC.AGENT_ELICITATION, (_event, sessionId: string, requestId: string, response: import('../shared/types.js').McpElicitationResponse) => {
    return sessionManager.respondToElicitation(sessionId, requestId, response);
  });

  ipcMain.handle(IPC.AGENT_LIMIT, (_event, sessionId: string, requestId: string, decision: unknown) => {
    if (decision !== 'continue' && decision !== 'stop') return false;
    return sessionManager.respondToLimit(sessionId, requestId, decision);
  });

  ipcMain.handle(IPC.LIMITS_DAILY_SPEND, () => todaySpend().usd);

  // The id names the thread's log file: a plain name only.
  ipcMain.handle(IPC.LIMITS_THREAD_USAGE, (_event, sessionId: unknown): Promise<ThreadUsage> | ThreadUsage =>
    isThreadId(sessionId) ? sessionManager.threadUsage(sessionId) : { spendUsd: 0, tokens: { input: 0, output: 0 } });

  /** The start of a usage range (epoch ms), or null for all time. */
  const usageSince = (since: unknown): number | null => (typeof since === 'number' && Number.isFinite(since) ? since : null);

  ipcMain.handle(IPC.USAGE_SUMMARY, (_event, since: unknown) => sessionManager.usageSummary(usageSince(since)));

  /** Save the turns of a range to a CSV file the user picks. Resolves to
   *  the path written, or null if cancelled. */
  ipcMain.handle(IPC.USAGE_EXPORT, async (event, sinceArg: unknown): Promise<string | null> => {
    const since = usageSince(sinceArg);
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.SaveDialogOptions = {
      title: 'Export usage',
      defaultPath: path.join(app.getPath('documents'), usageFileName(since)),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    };
    const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return null;

    const [{ records, labels }, marks] = await Promise.all([sessionManager.usageRecords(), readCsvMarks()]);
    const { text, rows } = freezeLog.timeWork(`usage export, ${records.length} turns`, () => usageCsv(records, since, labels, marks));
    await fs.writeFile(picked.filePath, text);
    logger.info(`Exported usage as CSV (${rows} rows)`);
    return picked.filePath;
  });

  ipcMain.handle(IPC.AGENT_HISTORY, (_event, sessionId: string) => {
    const prelaunch = prelaunchEvents.get(sessionId) ?? [];
    const history = sessionManager.getEventHistory(sessionId);
    // Prepend prelaunch events (worktree/install status) that aren't in the
    // session's own history — they were emitted before the session existed.
    return prelaunch.length > 0 ? [...prelaunch, ...history] : history;
  });

  ipcMain.handle(IPC.AGENT_HISTORY_PAGE, (_event, sessionId: string, limit: number, beforeIndex?: number) => whenReadable((): EventHistoryPage => {
    const prelaunch = prelaunchEvents.get(sessionId) ?? [];
    if (prelaunch.length === 0) return sessionManager.getEventHistoryPage(sessionId, limit, beforeIndex);
    // Page over the prelaunch-prefixed index space the renderer, search and
    // bookmarks use, beforeIndex included. Prelaunch events (worktree/install
    // status) only exist while setup runs, when the history is short.
    const all = prelaunchPrefixedEvents(sessionId);
    const end = beforeIndex !== undefined ? Math.min(beforeIndex, all.length) : all.length;
    const start = Math.max(0, end - limit);
    return { events: all.slice(start, end), totalCount: all.length, startIndex: start, turn: sessionManager.turnState(sessionId) };
  }));

  ipcMain.handle(IPC.AGENT_SYSTEM_INFO, (_event, sessionId: unknown) =>
    isThreadId(sessionId) ? sessionManager.getSystemInfo(sessionId) : null);

  ipcMain.handle(IPC.AGENT_CONTEXT_USAGE, (_event, sessionId: unknown) =>
    isThreadId(sessionId) ? sessionManager.contextUsage(sessionId) : null);

  ipcMain.handle(IPC.AGENT_HISTORY_COUNT, (_event, sessionId: string) => {
    const prelaunch = prelaunchEvents.get(sessionId) ?? [];
    return sessionManager.getEventHistoryCount(sessionId) + prelaunch.length;
  });

  // Over the whole history, in the index space the renderer pages over, so
  // a task or file can jump to its message like a search hit.
  ipcMain.handle(IPC.AGENT_THREAD_ITEMS, (_event, sessionId: unknown) =>
    typeof sessionId === 'string' ? threadItems(prelaunchPrefixedEvents(sessionId)) : EMPTY_THREAD_ITEMS);

  ipcMain.handle(IPC.AGENT_HISTORY_SEARCH, (_event, sessionId: string, query: string, limit?: number) => {
    // Search in the same prelaunch-prefixed index space the renderer pages over, so
    // returned eventIndex values line up with getEventHistoryPage's index space.
    sessionManager.beginSearch();
    return searchPrefixedHistory(sessionId, query, limit ?? 100);
  });

  ipcMain.handle(IPC.AGENT_HISTORY_SEARCH_ALL, async (_event, sessionIds: string[], query: string, limitPerSession?: number, maxHits?: number) => {
    // Cross-session search for the SessionFinder. Same prelaunch-prefixed index
    // space as AGENT_HISTORY_SEARCH, so hits feed the same jump path. Its words
    // may be in any order; events holding the query as typed come first, and
    // only enough of those end the search early, so hits holding the words
    // apart in newer threads can't crowd them out.
    const generation = ++searchAllGeneration;
    const endSweep = sessionManager.beginSearch({ sweep: true });
    try {
      const together: import('../shared/types.js').CrossSessionSearchHit[] = [];
      const apart: import('../shared/types.js').CrossSessionSearchHit[] = [];
      const perSession = limitPerSession ?? 5;
      let sliceStart = performance.now();
      for (const id of sessionIds ?? []) {
        if (maxHits !== undefined && together.length >= maxHits) break;
        try {
          for (const hit of searchPrefixedHistory(id, query, perSession, { mode: 'words' })) {
            if (!hit.wordsApart) together.push({ ...hit, sessionId: id });
            else if (maxHits === undefined || apart.length < maxHits) apart.push({ ...hit, sessionId: id });
          }
        } catch (e) {
          logger.warn(`[history-search-all] search failed for ${id}:`, e);
        }
        // The first search after launch parses every log it reaches. Yield now
        // and then so terminals and other IPC keep flowing, and give up once a
        // newer query has replaced this one (the renderer drops stale results).
        if (performance.now() - sliceStart > 16) {
          await new Promise((resolve) => setImmediate(resolve));
          if (generation !== searchAllGeneration) return [];
          sliceStart = performance.now();
        }
      }
      const hits = [...together, ...apart];
      return maxHits !== undefined ? hits.slice(0, maxHits) : hits;
    } finally {
      endSweep();
    }
  });

  ipcMain.handle(IPC.SESSION_DISMISS_CUT_OFF, (_event, sessionId: unknown) => (
    typeof sessionId === 'string' ? sessionManager.dismissCutOff(sessionId) : false
  ));

  ipcMain.handle(IPC.SESSION_PREVIEWS, async (_event, sessionIds: string[]) => {
    const previews: Record<string, import('../shared/types.js').SessionPreview> = {};
    // The sidebar asks for every thread's at startup. A stopped one's is
    // saved, or read from its log in slices, so terminals and agent output
    // keep flowing. A running one's is in memory.
    const inMemory = (id: string) => sessionManager.isLive(id) || prelaunchEvents.has(id);
    for (const id of sessionIds ?? []) {
      try {
        const stored = inMemory(id) ? null : await sessionManager.storedPreview(id);
        // It may have started meanwhile.
        previews[id] = stored && !inMemory(id) ? stored : threadPreview(prelaunchPrefixedEvents(id), !sessionManager.isLive(id));
      } catch (e) {
        logger.warn(`[session-previews] preview failed for ${id}:`, e);
      }
    }
    return previews;
  });

  ipcMain.handle(IPC.FIND_EVENT_INDEX_BY_UUID, (_event, sessionId: string, uuid: string): number | null => {
    // Same index space as AGENT_HISTORY_SEARCH so the returned index feeds the
    // renderer's loadOlderUntil / findMessageIdForEventIndex jump path directly.
    const idx = findEventIndexByUuid(prelaunchPrefixedEvents(sessionId), uuid);
    return idx >= 0 ? idx : null;
  });

  // ─── File operations (for @ file picker) ───

  ipcMain.handle(IPC.FILE_LIST, async (_event, sessionId: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const files = await listProjectFiles(worktree.path);

    // Extract unique directories from file paths
    const dirs = new Set<string>();
    for (const f of files) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i++) {
        dirs.add(parts.slice(0, i).join('/') + '/');
      }
    }

    // Return dirs first (sorted), then files
    const sortedDirs = [...dirs].sort();
    return [...sortedDirs, ...files];
  });

  ipcMain.handle(IPC.FILE_OPEN_IN_EDITOR, async (_event, sessionId: string, filePath: string, line?: number, opts?: { linkedRepo?: unknown }) => {
    const worktree = readCheckout(sessionId, opts?.linkedRepo);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    // A full path the agent gave can be in a linked project's worktree.
    const root = opts?.linkedRepo === undefined ? folderHolding(worktree, filePath).path : worktree.path;
    const resolved = path.resolve(root, normalizeAgentPath(filePath, process.platform) ?? '');
    if (!isPathInside(root, resolved) || (await pathExists(resolved) && !(await resolveWorktreeFile(root, filePath)))) {
      throw new Error("Could not open the file: it is outside this thread's folders.");
    }

    if (!(await openInEditor(resolved, line))) throw new Error('Could not open the file: it is gone.');
  });

  // ─── External links & process cleanup ───

  ipcMain.handle(IPC.OPEN_EXTERNAL, async (_event, url: string) => {
    // Only allow http/https URLs for security
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('Only http/https URLs are allowed');
    }
    await shell.openExternal(url);
  });

  // ─── Preview tab ───

  const PREVIEW_PAGES = new Set(['user', 'agent']);
  const PREVIEW_COMMANDS = new Set(['back', 'forward', 'reload', 'hardReload', 'stop', 'devtools']);
  const isPreviewPage = (page: unknown): page is PreviewPageKind => typeof page === 'string' && PREVIEW_PAGES.has(page);

  ipcMain.handle(IPC.PREVIEW_NAVIGATE, (_event, sessionId: string, page: unknown, url: unknown) => {
    if (!isPreviewPage(page) || typeof url !== 'string') throw new Error('Invalid preview request');
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error("This thread's worktree isn't ready yet.");
    previewManager.navigate(sessionId, worktree.path, worktree.repoPath, page, url);
  });

  ipcMain.handle(IPC.PREVIEW_CLEAR_SIGN_INS, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') throw new Error('Invalid preview request');
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error("This thread's worktree isn't ready yet.");
    await previewManager.clearSignIns(worktree.repoPath);
  });

  ipcMain.handle(IPC.PREVIEW_COMMAND, (_event, sessionId: string, page: unknown, command: unknown) => {
    if (!isPreviewPage(page) || typeof command !== 'string' || !PREVIEW_COMMANDS.has(command)) throw new Error('Invalid preview request');
    previewManager.command(sessionId, page, command as PreviewCommand);
  });

  ipcMain.on(IPC.PREVIEW_SET_VIEWPORT, (_event, sessionId: string, bounds: PreviewBounds | null, giveBack?: unknown) => {
    const valid = bounds === null || (bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Number.isFinite(n)));
    if (typeof sessionId !== 'string' || !valid) return;
    previewManager.setViewport(sessionId, bounds, giveBack === true);
  });

  ipcMain.handle(IPC.PREVIEW_CLOSE_PAGE, (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') throw new Error('Invalid preview request');
    previewManager.closeUserPage(sessionId);
  });

  ipcMain.handle(IPC.PREVIEW_ANSWER_LOGIN, (_event, sessionId: unknown, id: unknown, signIn: unknown) => {
    const { username, password } = (signIn ?? {}) as { username?: unknown; password?: unknown };
    const typed = typeof username === 'string' && typeof password === 'string';
    if (typeof sessionId !== 'string' || typeof id !== 'number' || (signIn !== null && !typed)) throw new Error('Invalid preview request');
    previewManager.answerLogin(sessionId, id, typed ? { username, password } : null);
  });

  ipcMain.handle(IPC.PREVIEW_SNAPSHOT, (_event, sessionId: string) => previewManager.snapshot(sessionId));

  ipcMain.handle(IPC.PREVIEW_FOCUS, (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') throw new Error('Invalid preview request');
    return previewManager.focusPage(sessionId);
  });

  ipcMain.handle(IPC.PREVIEW_FIND, (_event, sessionId: unknown, text: unknown, step: unknown) => {
    const valid = (text === null || typeof text === 'string') && (step === undefined || step === 'next' || step === 'previous');
    if (typeof sessionId !== 'string' || !valid) throw new Error('Invalid preview request');
    previewManager.find(sessionId, text, step);
  });

  ipcMain.handle(IPC.PREVIEW_AGENT_FRAME, (_event, sessionId: string, sinceVersion: number) =>
    previewManager.agentFrame(sessionId, Number(sinceVersion) || 0));

  ipcMain.handle(IPC.PREVIEW_GET_STATES, () => previewManager.getStates());

  ipcMain.handle(IPC.OPEN_SESSION_FOLDER, async (_event, sessionId: string, linkedRepo?: unknown) => {
    // One of the thread's linked projects' worktrees: only one it has.
    if (typeof linkedRepo === 'string') {
      const link = (await worktreeManager.getWorktreeOrManifest(sessionId))?.linked?.find((l) => l.repoPath === linkedRepo);
      if (link) await shell.openPath(link.path);
      return;
    }
    const session = sessionManager.getSession(sessionId);
    if (session) {
      await shell.openPath(session.worktreePath);
      return;
    }
    const wt = await worktreeManager.getWorktreeOrManifest(sessionId);
    if (wt) {
      await shell.openPath(wt.path);
      return;
    }
    throw new Error('Thread not found');
  });

  // ─── File revert & diff (for changes review panel) ───

  /** The checkout a Changes read looks at: the thread's own worktree, or
   *  with `linkedRepo` its worktree of that linked project, read only
   *  (docs/linked-projects-plan.md). Undefined for a thread that isn't
   *  known, or a project it doesn't link. Writes (stage, revert, commit)
   *  only ever take the thread's own. */
  function readCheckout(sessionId: string, linkedRepo: unknown): { path: string; repoPath: string; noGit?: boolean } | undefined {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree || linkedRepo === undefined) return worktree;
    const link = typeof linkedRepo === 'string' ? worktree.linked?.find((l) => l.repoPath === linkedRepo) : undefined;
    return link ? { path: link.path, repoPath: link.repoPath } : undefined;
  }

  ipcMain.handle(IPC.FILE_REVERT, async (_event, sessionId: string, filePath: string, staged?: boolean, renamedFrom?: string, shownDeleted?: boolean, shown?: unknown) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const { relPath } = sanitizeWorktreeRelPath(worktree.path, filePath);
    const oldPath = typeof renamedFrom === 'string' && renamedFrom ? sanitizeWorktreeRelPath(worktree.path, renamedFrom).relPath : undefined;
    await refuseIfChanged(worktree.path, relPath, staged === true, shown);
    await revertFile(worktree.path, relPath, staged === true, oldPath, shownDeleted === true);
  });

  /** The commit a call names, or undefined for none. */
  function oneCommit(commit: unknown): string | undefined {
    if (commit === undefined) return undefined;
    if (typeof commit !== 'string' || !COMMIT_ID.test(commit)) throw new Error('Not a commit id');
    return commit;
  }

  ipcMain.handle(IPC.FILE_DIFF, async (_event, sessionId: string, filePath: string, staged?: boolean, opts?: FileDiffOptions): Promise<FileDiffResult> => {
    const worktree = readCheckout(sessionId, opts?.linkedRepo);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const { relPath, resolved } = sanitizeWorktreeRelPath(worktree.path, filePath);

    const renamedFrom = typeof opts?.renamedFrom === 'string' && opts.renamedFrom ? sanitizeWorktreeRelPath(worktree.path, opts.renamedFrom).relPath : undefined;
    const oldPath = renamedFrom ?? relPath;
    // Images get a before/after thumbnail view rather than a text diff.
    const isImage = !!imageExtFor(relPath);

    // Committed: the merge base with the base branch vs HEAD, whatever the
    // working files hold; or one commit vs the one before it.
    if (opts?.base) {
      const commit = oneCommit(opts.commit);
      let from = `${commit}^`;
      if (!commit) {
        const mb = await resolveMergeBase(worktree.path, opts.base, { asPr: opts.asPr === true });
        if (!mb) throw new Error(`No merge base with ${opts.base}`);
        from = mb.mergeBase;
      }
      const to = commit ?? 'HEAD';
      if (isImage) return imageDiff(relPath, imageAt(worktree.path, from, oldPath), imageAt(worktree.path, to, relPath));
      const diff = await fileDiffBetween(worktree.path, from, to, relPath, renamedFrom);
      if (diff === null) return patchOverLimit();
      return detectBinaryDiff(diff) ? { kind: 'binary' } : patchResult(diff);
    }

    // Otherwise staged diff = index vs HEAD; unstaged diff = working tree vs index.
    const leadsTo = staged ? null : await linkTarget(resolved);
    if (isImage && leadsTo === null) {
      if (staged) return imageDiff(relPath, imageAt(worktree.path, 'HEAD', oldPath), imageAt(worktree.path, '', relPath));
      // The index holds a file in conflict only as its sides: 2 is this branch's.
      const before = imageAt(worktree.path, '', oldPath).then((image) => image ?? imageAt(worktree.path, ':2', oldPath));
      const after = fs.readFile(resolved).catch((e) => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      });
      return imageDiff(relPath, before, after);
    }

    let diff: string | null = '';
    let diffError: Error | undefined;
    try {
      diff = await fileDiff(worktree.path, relPath, { staged, renamedFrom });
    } catch (e) {
      diffError = e instanceof Error ? e : new Error(String(e));
    }
    if (diff === null) return patchOverLimit();
    if (detectBinaryDiff(diff)) return { kind: 'binary' };
    if (diff) return patchResult(diff);
    // A staged-but-empty diff genuinely has no changes; don't synthesize for it.
    if (staged && !diffError) return { kind: 'text', patch: '' };
    // An empty or failed diff means a new file only when git doesn't track
    // it. A tracked file with an empty diff has no changes (reverted since
    // the list was read), and a failed diff of one is a real error.
    if (await isTracked(worktree.path, relPath)) {
      if (diffError) throw diffError;
      return { kind: 'text', patch: '' };
    }
    if (leadsTo !== null) return patchResult(synthesizeUntrackedDiff(relPath, leadsTo));
    try {
      const { size } = await fs.stat(resolved);
      if (size > MAX_TEXT_FILE_BYTES) return { kind: 'tooLarge', bytes: size };
      const buf = await fs.readFile(resolved);
      if (looksBinary(buf)) return { kind: 'binary' };
      // The '+' on every line can take the patch over the limit the file was under.
      return patchResult(synthesizeUntrackedDiff(relPath, buf.toString('utf-8')));
    } catch {
      return { kind: 'text', patch: '' };
    }
  });

  // Lines of the new side of a file, for expanding context around hunks:
  // HEAD's (or the one commit's) for a committed diff (`base`), the index's for a staged one.
  ipcMain.handle(IPC.FILE_LINES, async (_event, sessionId: string, filePath: string, staged?: boolean, opts?: Pick<FileDiffOptions, 'base' | 'commit' | 'linkedRepo'>): Promise<FileLinesResult> => {
    const worktree = readCheckout(sessionId, opts?.linkedRepo);
    if (!worktree) return null;
    const { relPath, resolved } = sanitizeWorktreeRelPath(worktree.path, filePath);
    try {
      // Git's copy, under the same limits.
      if (staged || opts?.base) {
        const lines = await blobLines(worktree.path, opts?.base ? oneCommit(opts.commit) ?? 'HEAD' : '', relPath);
        return lines ? { lines } : null;
      }
      const leadsTo = await linkTarget(resolved);
      if (leadsTo !== null) return { lines: [leadsTo] };
      if ((await fs.stat(resolved)).size > MAX_TEXT_FILE_BYTES) return null;
      const lines = textLines(await fs.readFile(resolved));
      return lines ? { lines } : null;
    } catch {
      return null;
    }
  });

  ipcMain.handle(IPC.FILE_STAGE, async (_event, sessionId: string, filePath: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const { relPath } = sanitizeWorktreeRelPath(worktree.path, filePath);
    await stageFile(worktree.path, relPath);
  });

  ipcMain.handle(IPC.FILE_UNSTAGE, async (_event, sessionId: string, filePath: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const { relPath } = sanitizeWorktreeRelPath(worktree.path, filePath);
    await unstageFile(worktree.path, relPath);
  });

  ipcMain.handle(IPC.GIT_COMMIT, async (_event, sessionId: string, message: string, shown: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    return commit(worktree.path, message, shown);
  });

  /** Throw while another thread in `sessionId`'s folder is working: its
   *  agent would keep editing files that are changing under it, or may be
   *  the one running the operation. */
  async function refuseWhileOthersWork(sessionId: string): Promise<void> {
    const sharers = await worktreeManager.checkoutSharers(sessionId);
    if (sharers.some((id) => id !== sessionId && sessionManager.isWorking(id))) {
      throw new Error('Another thread in this folder is working. Wait for it to finish, then try again.');
    }
  }

  // A merge, rebase, cherry-pick or revert stopped part way (GitStatusResult.operation).
  for (const [channel, act] of [[IPC.GIT_OPERATION_CONTINUE, continueGitOperation], [IPC.GIT_OPERATION_ABORT, abortGitOperation]] as const) {
    ipcMain.handle(channel, async (_event, sessionId: string, kind: GitOperation['kind']) => {
      const worktree = worktreeManager.getWorktree(sessionId);
      if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
      // The agent may be the one running it, or editing the files it touches.
      if (sessionManager.isWorking(sessionId)) throw new Error('Wait for the agent to finish.');
      await refuseWhileOthersWork(sessionId);
      await act(worktree.path, kind);
    });
  }

  ipcMain.handle(IPC.GIT_GENERATE_COMMIT_MESSAGE, async (_event, sessionId: string, substitute?: unknown) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    // The conversation's own agent, recorded in the manifest when it isn't
    // running, or the one the user picked when that agent is gone, unless
    // they gave the job to a model API.
    const adapter = plainModelFor('commitMessages')
      ?? sessionManager.getSession(sessionId)?.adapter
      ?? await recordedAgent(sessionId, typeof substitute === 'string' ? substitute : undefined);
    return generateCommitMessage(worktree.path, adapter);
  });

  /** One of a thread's checkouts, named by a checkout id
   *  (shared/checkout-id.ts): the thread's own, or a linked project's.
   *  Undefined when the thread, or that link of it, is gone. */
  type Checkout = Pick<WorktreeInfo, 'path' | 'branch' | 'repoPath' | 'createdAt' | 'noGit'>;
  function checkoutOf(id: unknown): Checkout | undefined {
    if (typeof id !== 'string') return undefined;
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const worktree = worktreeManager.getWorktree(threadId);
    if (!worktree || linkedRepo === null) return worktree;
    const link = worktree.linked?.find((l) => l.repoPath === linkedRepo);
    return link && { path: link.path, branch: link.branch, repoPath: link.repoPath, createdAt: worktree.createdAt };
  }

  /** The branch to push from a checkout: the one checked out now. The
   *  recorded one can be behind (the agent switched), or not be checked out
   *  at all, and pushing it then would leave the new commits out unsaid. */
  async function branchToPush(id: string, checkout: Checkout): Promise<string> {
    const branch = await currentBranch(checkout.path);
    if (branch) return branch;
    // Throws what git says when the folder can't be read, which isn't this.
    const op = await gitOperation(checkout.path);
    // Changes can only finish or abort the thread's own.
    if (op && parseCheckoutId(id).linkedRepo !== null) {
      const thread = worktreeManager.getWorktree(threadOf(id));
      const name = projectName(checkout.repoPath, thread ? threadProjects(thread) : []);
      throw new Error(`A ${op.kind} is in progress in ${name}, so nothing was pushed. Ask the agent to finish or abort it, or do that in a terminal in the thread's worktree of ${name}: ${checkout.path}`);
    }
    throw new Error(op
      ? `A ${op.kind} is in progress, so nothing was pushed. Finish or abort it in the Changes tab first.`
      : `No branch is checked out, so nothing was pushed. Commits made like this are on no branch: make a branch to keep them, or switch back to ${checkout.branch}.`);
  }

  /** A push under way, until the PR it is for is made too. `stop` while it
   *  can still be stopped: making the PR can't be. */
  interface RunningPush {
    id: string;
    path: string;
    stop?: AbortController;
    /** Its branch is still to be named: nothing has gone out yet. */
    naming?: boolean;
    ended: Promise<void>;
  }
  const pushes = new Set<RunningPush>();
  /** The automatic branch renames under way, each with the worktrees it is
   *  for: a push from one of those waits for it. */
  const autoRenames = new Map<Promise<unknown>, string[]>();

  /** Wait for the automatic renames of the branch checked out at `path`. */
  async function renamesAt(path: string): Promise<void> {
    for (;;) {
      const there = [...autoRenames].flatMap(([rename, paths]) => (paths.includes(path) ? [rename] : []));
      if (there.length === 0) return;
      await Promise.allSettled(there);
    }
  }

  /** The folders a thread's checkouts are in, its own first. */
  function checkoutPaths(threadId: string): string[] {
    const worktree = worktreeManager.getWorktree(threadId);
    return worktree ? [worktree.path, ...(worktree.linked ?? []).map((l) => l.path)] : [];
  }

  /** Whether one of the thread's checkouts is being pushed, by it or by
   *  another thread there. */
  function isPushing(threadId: string): boolean {
    const paths = checkoutPaths(threadId);
    return [...pushes].some((p) => paths.includes(p.path));
  }

  /** Run a push from `path` that stopPush can stop, until it says it has
   *  `pushed`. `name` comes first: what settles the branch's name. */
  async function whilePushing<T>(id: string, path: string, run: (signal: AbortSignal, pushed: () => void) => Promise<T>, name?: () => Promise<void>): Promise<T> {
    refuseIfDeleting(threadOf(id));
    const stop = new AbortController();
    let end!: () => void;
    const entry: RunningPush = { id, path, stop, ended: new Promise((resolve) => { end = resolve; }) };
    pushes.add(entry);
    try {
      if (name) {
        entry.naming = true;
        const stopped = new Promise<never>((_resolve, reject) => {
          stop.signal.addEventListener('abort', () => reject(stop.signal.reason as Error), { once: true });
        });
        // From then on no rename starts there, and those under way go first.
        const settled = name().then(() => {
          delete entry.naming;
          return renamesAt(path);
        });
        await Promise.race([settled, stopped]);
      }
      return await run(stop.signal, () => { delete entry.stop; });
    } finally {
      pushes.delete(entry);
      end();
      // A turn that ended meanwhile left the linked project pushed from as it
      // was. Where the push failed, it can still have the thread's name.
      const threadId = threadOf(id);
      if (!deletingThreads.has(threadId)) {
        nameLinkedBranches(threadId).catch((e: unknown) => logger.warn(`Could not name the linked branches of ${threadId} after a push:`, e));
      }
    }
  }

  /** Why a push is stopped when its worktree is about to be deleted. */
  const WORKTREE_GOING = new Error(PUSH_STOPPED);
  /** The longest to wait for such a push: one that won't end must not keep
   *  the thread from being deleted. */
  const PUSH_END_WAIT_MS = 15_000;

  /** Stop the pushes from these checkouts, and wait until they have ended: on
   *  Windows git and its hooks hold the worktree they run in. */
  async function endPushes(isGoing: (checkout: string) => boolean): Promise<void> {
    const running = [...pushes].filter((p) => isGoing(p.id));
    for (const { stop } of running) stop?.abort(WORKTREE_GOING);
    if (running.length > 0 && !(await within(Promise.all(running.map((p) => p.ended)), PUSH_END_WAIT_MS))) {
      logger.warn(`A push from ${running.map((p) => p.path).join(', ')} hasn't ended, though its worktree is being deleted`);
    }
  }

  /** Settle the name of the branch a push from `path` is for: wait for the
   *  automatic renames there, and give a linked project still on the
   *  placeholder the thread's name, as it can't be renamed once pushed. */
  async function settleBranchName(id: string, path: string): Promise<void> {
    await renamesAt(path);
    const threadId = threadOf(id);
    if (threadId === id || checkoutOf(id)?.branch !== tempBranchName(threadId) || sessionManager.isWorking(threadId)) return;
    try {
      await takeBranch(threadId);
      await nameLinkedBranches(threadId);
    } catch (e) {
      logger.warn(`Could not name the branch of ${path} before its push:`, e);
    }
  }

  /** Push what is checked out, then do what it was pushed for. */
  async function pushCheckout<T>(id: string, then: (checkout: Checkout, branch: string) => T | Promise<T>): Promise<T> {
    const checkout = checkoutOf(id);
    if (!checkout) throw new Error(`Worktree not found for session ${id}`);
    return whilePushing(id, checkout.path, async (signal, pushed) => {
      const branch = await branchToPush(id, checkout);
      await readyToPush(checkout.repoPath, signal);
      try {
        await push(checkout.path, branch, signal);
        signal.throwIfAborted();
      } catch (e) {
        // So where the branch stands can be read again: origin has commits
        // never fetched here, or may have got these before the stop.
        if (signal.reason === WORKTREE_GOING) throw e;
        if (signal.aborted) await fetchAfterStop(checkout.path, branch);
        else if (isPushRefused(e)) await worktreeManager.fetchBranch(checkout.repoPath, branch);
        throw e;
      }
      pushed();
      return then(checkout, branch);
    }, () => settleBranchName(id, checkout.path));
  }

  ipcMain.handle(IPC.GIT_PUSH, (_event, id: string) => pushCheckout(id, () => {}));

  ipcMain.handle(IPC.GIT_PUSH_STOP, (_event, id: string): boolean => {
    const running = [...pushes].filter((p) => p.id === id && p.stop);
    for (const { stop } of running) stop?.abort(new Error(PUSH_STOPPED));
    return running.length > 0;
  });

  // ─── Publishing a project to GitHub (publish-project.ts) ───

  ipcMain.handle(IPC.PUBLISH_CHOICES, async (_event, id: string) => publishChoices(prRepo(id).repoPath));

  ipcMain.handle(IPC.PUBLISH_PROJECT, async (_event, id: string, opts: PublishOpts) => {
    if (typeof opts?.owner !== 'string' || typeof opts.name !== 'string' || typeof opts.private !== 'boolean') throw new Error('Nothing to publish');
    return publishProject(prRepo(id).repoPath, opts);
  });

  ipcMain.handle(IPC.GIT_PUSH_BASE, async (_event, id: string) => {
    const { repoPath } = prRepo(id);
    return whilePushing(id, repoPath, (signal) => pushBase(repoPath, signal));
  });

  // Polled to keep what's shown current: background work (background-work.ts).
  ipcMain.handle(IPC.GIT_SYNC_STATUS, (_event, sessionId: string, pr?: SyncPr) => inBackground(async () => {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) return { upstream: null, ahead: 0, behind: 0 };
    try {
      const known = pr && COMMIT_ID.test(pr.headSha) && isRefArg(pr.headRefName) && (pr.mergedInto === undefined || isRefArg(pr.mergedInto));
      const ended = Date.parse(pr?.endedAt ?? '');
      return await syncStatus(worktree.path, known ? { pr: { ...pr, endedAt: Number.isNaN(ended) ? undefined : new Date(ended).toISOString() } } : undefined);
    } catch (e) {
      // The renderer keeps the last one, and a merge says it couldn't be read.
      if (!isSkipped(e)) logger.warn(`git sync status failed for session ${sessionId}:`, e);
      throw e;
    }
  }, { repo: checkoutOf(sessionId)?.repoPath }));

  // Polled to keep what's shown current: background work (background-work.ts).
  // Answered, not thrown: each thing that can't be read is null.
  ipcMain.handle(IPC.GIT_LINKED_STATUS, (_event, sessionId: string, opts?: { timeout?: unknown; loose?: unknown }) => inBackground(async (): Promise<LinkedProjectStatus[]> => {
    const links = worktreeManager.getWorktree(sessionId)?.linked ?? [];
    if (links.length === 0) return [];
    // A check the user waits on (the delete dialogs) kills git after this.
    const timeout = requestedTimeout(opts?.timeout);
    const timed = timeout ? { timeout } : undefined;
    // Submodules are only looked into for those, not on every poll.
    const deleting = opts?.loose === true;
    return Promise.all(links.map((link) => inBackground(async (): Promise<LinkedProjectStatus> => {
      const empty = { repoPath: link.repoPath, path: link.path, branch: null, uncommitted: null, sync: null, base: null, unmerged: null, loose: null };
      if (!(await pathExists(link.path))) return { ...empty, missing: true, ...(await worktreeManager.linkOutOfReach(link) ? { away: true } : {}) };
      const [branch, porcelain, sync, base, loose, inSubmodules, ignored] = await Promise.all([
        currentBranch(link.path, timed).catch(() => null),
        // As the Changes tab reads it: every untracked file, and no lock
        // taken that would get in the agent's way.
        statusGit(link.path, timeout, deleting).catch(() => null),
        syncStatus(link.path, timed).catch(() => null),
        linkBase(link.repoPath).catch(() => null),
        looseCommits(link.path, timed).catch(() => null),
        deleting ? submoduleCommits(link.path, timed).catch(() => null) : undefined,
        deleting ? ignoredWithWorktree(link.path, link.repoPath, timeout).catch(() => null) : undefined,
      ]);
      const unmerged = base ? await branchCommits(link.path, base, { ...timed, branch: link.branch }).then((c) => c.length, () => null) : null;
      return {
        ...empty,
        branch,
        uncommitted: porcelain === null || ignored === null ? null : filesIn(parseGitStatusPorcelain(porcelain).entries),
        sync,
        base,
        unmerged,
        loose,
        ...(inSubmodules === undefined ? {} : { submoduleCommits: inSubmodules }),
        ...(porcelain === null && await isRepoGone(link.repoPath) ? { projectMissing: true } : {}),
        ...ignored,
      };
    }, { repo: link.repoPath, awaited: timeout !== undefined })));
  }));

  // ─── Branch operations ───
  // Each handler resolves the session's worktree and returns a GitOpResult;
  // git.ts guarantees a failed operation is aborted before it returns.

  ipcMain.handle(IPC.GIT_LOG_COMMITS, async (_event, sessionId: string, ref: string, base: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) return [];
    if (typeof ref !== 'string' || !ref || ref.startsWith('-')) return [];
    if (typeof base !== 'string' || !base || base.startsWith('-')) return [];
    try {
      return await logCommits(worktree.path, ref, base);
    } catch (e) {
      logger.warn(`log commits failed for session ${sessionId}:`, e);
      return [];
    }
  });

  /** These rewrite files an agent there may be editing. The dialog waits for
   *  it too, but one can have started since. */
  async function checkoutBusy(sessionId: string): Promise<GitOpResult | null> {
    const sharers = await worktreeManager.checkoutSharers(sessionId);
    return [sessionId, ...sharers].some((id) => sessionManager.isWorking(id))
      ? { success: false, error: 'An agent is working in this checkout. Wait for it to finish, then try again.' } : null;
  }

  ipcMain.handle(IPC.GIT_REBASE, async (_event, sessionId: string, onto: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    if (typeof onto !== 'string' || !onto.trim() || onto.trim().startsWith('-')) return { success: false, error: 'Pick a branch to rebase onto.' };
    logger.info(`Rebasing session ${sessionId} (${worktree.branch}) onto ${onto}`);
    const branch = onto.trim();
    const { repoPath } = worktree;
    // A branch checked out in a worktree is as it is there: what it lacks of
    // origin's can have been dropped on purpose. Not so the base branch,
    // which the project folder often has checked out and behind.
    const takeOrigins = branch === chosenBaseBranch(settings.getSettings(), repoPath)
      || branch === await knownDefaultBranch(repoPath) || !(await worktreeBranches(repoPath)).has(branch);
    // Fetched only when origin has it: a commit, a tag or a branch of your own is as it is.
    const name = branch.replace(/^origin\//, '');
    const failed = takeOrigins && await remoteTrackingRef(repoPath, name) === `origin/${name}`
      ? await worktreeManager.fetchBranch(repoPath, name) : null;
    return await checkoutBusy(sessionId)
      // Deleted there, once merged: what was last fetched is all there is.
      ?? rebaseOnto(worktree.path, branch, { takeOrigins, fetchFailed: !!failed && !/couldn't find remote ref/i.test(failed) });
  });

  ipcMain.handle(IPC.GIT_CHERRY_PICK, async (_event, sessionId: string, sha: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    logger.info(`Cherry-picking ${sha} into session ${sessionId} (${worktree.branch})`);
    return await checkoutBusy(sessionId) ?? cherryPick(worktree.path, typeof sha === 'string' ? sha.trim() : '');
  });

  ipcMain.handle(IPC.GIT_SQUASH, async (_event, sessionId: string, base: string, message: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    if (typeof base !== 'string' || !base.trim() || base.startsWith('-')) return { success: false, error: 'Pick a base branch.' };
    logger.info(`Squashing session ${sessionId} (${worktree.branch}) since ${base}`);
    return await checkoutBusy(sessionId) ?? squashSince(worktree.path, base.trim(), typeof message === 'string' ? message : '');
  });

  ipcMain.handle(IPC.GIT_BRANCH_COMMITS, async (_event, sessionId: string, base: string, opts?: { timeout?: unknown; merged?: unknown; asPr?: unknown }): Promise<BranchCommitsResult> => {
    const worktree = checkoutOf(sessionId);
    if (!worktree) return { commits: [] };
    try {
      const merged = Array.isArray(opts?.merged) ? opts.merged.filter((sha) => typeof sha === 'string') : [];
      return { commits: await branchCommits(worktree.path, base, { timeout: requestedTimeout(opts?.timeout), branch: worktree.branch, ...(merged.length > 0 ? { merged } : {}), ...(opts?.asPr === true ? { asPr: true } : {}) }) };
    } catch (e) {
      // Answered, not thrown: the delete dialogs say they couldn't check.
      if (e instanceof MissingBaseError) return { commits: [], error: e.message, missingBase: true };
      logger.warn(`branch commits failed for session ${sessionId}:`, e);
      return { commits: [], error: e instanceof Error ? e.message : String(e) };
    }
  });

  // ─── Checkpoint rewind ───

  ipcMain.handle(IPC.AGENT_REWIND, async (_event, sessionId: string, userMessageId: string, options?: import('../shared/types.js').RewindOptions) => {
    if (!options?.conversationOnly) await refuseWhileOthersWork(sessionId);
    await sessionManager.rewindFiles(sessionId, userMessageId, options);
  });

  ipcMain.handle(IPC.AGENT_BRING_BACK_FILES, async (_event, sessionId: string, copy: string) => {
    await refuseWhileOthersWork(sessionId);
    await sessionManager.bringBackFiles(sessionId, copy);
  });

  ipcMain.handle(IPC.AGENT_CHECKPOINT_DIFF, async (_event, sessionId: string, userMessageId: string) => {
    return sessionManager.getCheckpointDiff(sessionId, userMessageId);
  });

  ipcMain.handle(IPC.AGENT_LIST_CHECKPOINTS, async (_event, sessionId: string) => {
    return sessionManager.listCheckpoints(sessionId);
  });

  ipcMain.handle(IPC.AGENT_DIFF_HISTORY, async (_event, sessionId: string) => {
    return sessionManager.getDiffHistory(sessionId);
  });

  ipcMain.handle(IPC.AGENT_CHECKPOINT_FILES, async (_event, sessionId: string, uuid: string, scope: CheckpointDiffScope) => {
    return sessionManager.getCheckpointFiles(sessionId, uuid, scope);
  });

  ipcMain.handle(IPC.AGENT_CHECKPOINT_FILE_DIFF, async (_event, sessionId: string, uuid: string, scope: CheckpointDiffScope, filePath: string, renamedFrom?: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const { relPath } = sanitizeWorktreeRelPath(worktree.path, filePath);
    const from = renamedFrom ? sanitizeWorktreeRelPath(worktree.path, renamedFrom).relPath : undefined;
    return sessionManager.getCheckpointFileDiff(sessionId, uuid, scope, relPath, from);
  });

  ipcMain.handle(IPC.AGENT_CHECKPOINT_FILE_LINES, async (_event, sessionId: string, uuid: string, scope: CheckpointDiffScope, filePath: string) => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) return null;
    const { relPath } = sanitizeWorktreeRelPath(worktree.path, filePath);
    return sessionManager.getCheckpointFileLines(sessionId, uuid, scope, relPath);
  });

  // ─── Git status ───

  // Polled to keep what's shown current: background work (background-work.ts).
  ipcMain.handle(IPC.GIT_STATUS, (_event, sessionId: string, opts?: GitStatusOptions) => inBackground(async (): Promise<GitStatusResult> => {
    const worktree = readCheckout(sessionId, opts?.linkedRepo);
    if (!worktree || worktree.noGit) return { entries: [] };
    const cwd = worktree.path;
    const timeout = requestedTimeout(opts?.timeout);
    // A merge or rebase stopped part way: the Changes tab finishes or aborts it.
    // A timed check skips it: it runs git with no time limit, and only the
    // Changes tab reads it. So does a linked project's, which it only shows.
    const operation = timeout || opts?.linkedRepo !== undefined ? Promise.resolve(null) : Promise.resolve().then(() => gitOperation(cwd)).catch((e) => {
      logger.warn(`git operation check failed for session ${sessionId}:`, e);
      return null;
    });
    const withOperation = async (r: GitStatusResult): Promise<GitStatusResult> => {
      const op = await operation;
      return op ? { ...r, operation: op } : r;
    };

    try {
      const branch = opts?.scope === 'branch';
      const base = opts?.base?.trim();
      // Read first: anything staged between the two makes a commit refuse
      // (git.ts, commit), rather than take a file the list doesn't show.
      const stagedAs = branch || timeout || opts?.linkedRepo !== undefined ? undefined : await readStaged(cwd);
      const status = parseGitStatusPorcelain(await statusGit(cwd, timeout, opts?.loose));
      const conflicts = status.entries.filter(e => e.status === 'conflicted').length;
      const result: GitStatusResult = {
        entries: branch ? [] : status.entries,
        uncommitted: filesIn(status.entries),
        ...(conflicts > 0 ? { conflicts } : {}),
        ...(stagedAs !== undefined ? { stagedAs } : {}),
      };

      let committed: GitStatusEntry[] = [];
      try {
        const mb = base ? await resolveMergeBase(cwd, base, { timeout, asPr: opts?.asPr === true }) : null;
        if (mb) {
          // The numstat records come after the raw ones, and neither reads as the other.
          const between = (from: string, to: string) =>
            git(['diff', ...DRAWN_DIFF, '--raw', '--no-abbrev', ...(branch ? ['--numstat'] : []), '-z', from, to], cwd, { timeout });
          const diff = await between(mb.mergeBase, 'HEAD');
          committed = parseDiffRaw(diff);
          result.baseRef = mb.ref;
          result.committed = committed.length;
          if (branch) {
            addLineCounts(committed, diff);
            result.entries = committed;
            const commits = await commitsSince(cwd, mb.ref, { timeout });
            result.commits = commits;
            const commit = commits.find((c) => c.sha === opts?.commit)?.sha;
            if (commit) {
              const own = await between(`${commit}^`, commit);
              result.entries = parseDiffRaw(own);
              addLineCounts(result.entries, own);
              result.commit = commit;
            }
          }
        } else if (branch) {
          result.scopeError = base ? `No merge base with ${base}` : 'No base branch';
        }
      } catch (e) {
        // Uncommitted still has its rows, only not how many are committed.
        if (branch || isSkipped(e)) throw e;
        logger.warn(`could not read the commits of session ${sessionId}:`, e);
      }
      result.changed = changedFiles(committed, status.entries);

      if (opts?.loose) {
        result.loose = await looseCommits(cwd, { timeout });
        result.submoduleCommits = await submoduleCommits(cwd, { timeout });
        Object.assign(result, await ignoredWithWorktree(cwd, worktree.repoPath, timeout));
      }
      if (!branch && result.entries.length > 0) {
        const sinceHead = await attachNumstat(cwd, result.entries, timeout);
        const staged = stagedAs ?? (result.entries.some(e => e.staged) ? await readStaged(cwd, { timeout }).catch(() => '') : '');
        await attachContentHashes(cwd, result.entries, staged, sinceHead, timeout);
      }
      return withOperation(result);
    } catch (e) {
      const stopped = !timeout && (e as { timedOut?: unknown } | null)?.timedOut === true;
      // Skipped (the process host down): the renderer keeps the last status.
      if (!stopped && isSkipped(e)) throw e;
      logger.warn(`git status failed for session ${sessionId}:`, e);
      if (stopped) return { entries: [], error: GIT_DID_NOT_ANSWER };
      // Never empty: an empty `error` would read as no error, a clean tree.
      return { entries: [], error: (e instanceof Error ? e.message : String(e)) || 'git status failed' };
    }
  }, { repo: readCheckout(sessionId, opts?.linkedRepo)?.repoPath, awaited: opts?.waiting === true || requestedTimeout(opts?.timeout) !== undefined }));

  // ─── PR info ───

  /** Head branches whose PRs belong to this session: the recorded branch,
   *  whatever is checked out now, and every branch switched to inside the
   *  checkout since the session started (the agent may open a PR from a
   *  second branch). The repo's default branch is left out — it is never a
   *  PR head for session work, and in direct mode it is checked out often.
   *  Capped so a long-lived direct session doesn't turn into a gh call per
   *  branch it ever visited. */
  const MAX_SESSION_PR_BRANCHES = 5;
  async function sessionPrBranches(worktree: Checkout): Promise<string[]> {
    const [current, recent, defaultBranch] = await Promise.all([
      currentBranch(worktree.path),
      recentCheckouts(worktree.path, worktree.createdAt),
      getDefaultBranch(worktree.repoPath),
    ]);
    const ordered = [worktree.branch, current, ...recent].filter((b): b is string => !!b && b !== defaultBranch);
    return [...new Set(ordered)].slice(0, MAX_SESSION_PR_BRANCHES);
  }

  /** An unreachable or rate-limiting GitHub is routine (laptop offline, VPN,
   *  GitHub down, many open conversations) and the renderer already keeps its
   *  last snapshot and marks it stale, so it does not deserve a stack trace
   *  per session per sweep. Record it once per cooldown and rethrow a one-line
   *  error; the rejection is what tells the renderer the data is stale, so it
   *  cannot be swallowed. */
  let lastOfflineLog = 0;
  function rethrowGhFailure(e: unknown): never {
    const rateLimited = isRateLimitError(e);
    if (!rateLimited && !isNetworkError(e)) throw e;
    const now = Date.now();
    if (now - lastOfflineLog >= GH_OFFLINE_COOLDOWN_MS) {
      lastOfflineLog = now;
      logger.warn(rateLimited
        ? 'GitHub rate limit reached; PR status polling backs off and stays stale until it lifts'
        : 'GitHub is unreachable; PR status stays stale until it responds again');
    }
    throw new Error(rateLimited ? GH_RATE_LIMITED_MESSAGE : GH_OFFLINE_MESSAGE);
  }

  // Polled to keep what's shown current: background work (background-work.ts).
  ipcMain.handle(IPC.PR_LIST, (_event, sessionId: string) => inBackground(async () => {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) return [];
    // Own comments are excluded from the feedback signature so the agent
    // replying on the PR doesn't trigger (and then auto-answer) a "new
    // comments" event about itself.
    const branches = await sessionPrBranches(worktree);
    try {
      return await prsForBranches(worktree.repoPath, branches, ghLogin, worktree.createdAt);
    } catch (e) {
      if (isNoRemoteError(e)) return [];
      if (isNotGithubError(e)) throw new Error(NOT_ON_GITHUB, { cause: e });
      rethrowGhFailure(e);
    }
  }, { repo: checkoutOf(sessionId)?.repoPath }));

  ipcMain.handle(IPC.PR_LIST_OPEN, async (_event, repoPath: string): Promise<OpenPrSummary[]> => {
    if (typeof repoPath !== 'string' || !(await worktreeManager.validateRepo(repoPath))) return [];
    try {
      return await openPrs(repoPath);
    } catch (e) {
      rethrowGhFailure(e);
    }
  });

  // Polled to keep what's shown current: background work (background-work.ts).
  ipcMain.handle(IPC.PR_REVIEW_REQUESTS, (_event, repoPath: string) => inBackground(async (): Promise<ReviewRequest[]> => {
    if (typeof repoPath !== 'string' || !(await worktreeManager.validateRepo(repoPath))) return [];
    let prs: OpenPrSummary[];
    try {
      prs = await reviewRequestedPrs(repoPath);
    } catch (e) {
      rethrowGhFailure(e);
    }
    // Where each branch is checked out already, so the sidebar doesn't offer
    // a thread git would refuse. Only asked when there is a branch to check.
    if (!prs.some((p) => !p.isCrossRepository)) return prs;
    const held = await worktreeBranches(repoPath).catch(() => null);
    return prs.map((p) => {
      const at = p.isCrossRepository ? undefined : held?.get(p.headRefName);
      return at ? { ...p, checkedOutAt: at } : p;
    });
  }, { repo: repoPath }));

  ipcMain.handle(IPC.PR_REVIEW_COMMENTS, async (_event, sessionId: string, prNumber: number) => {
    const worktree = checkoutOf(sessionId);
    if (!worktree) return [];
    try {
      return await prReviewComments(worktree.repoPath, prNumber, ghLogin);
    } catch (e) {
      rethrowGhFailure(e);
    }
  });

  ipcMain.handle(IPC.PR_SUBMIT_REVIEW, async (_event, sessionId: string, review: unknown): Promise<PrReviewSubmitResult> => {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) throw new Error(`Worktree not found for session ${sessionId}`);
    return submitPrReview(worktree.path, worktree.repoPath, parsePrReviewSubmit(review));
  });

  // Shown in the PR tab, so in the UI's words.
  const THREAD_FOLDER_GONE = 'This thread\'s worktree isn\'t there any more';

  // A failed Actions job's log, and a rerun of a run's failed jobs. prJobLog
  // and prRerunFailed take only a plain repository and digits.
  ipcMain.handle(IPC.PR_JOB_LOG, async (_event, sessionId: string, repo: unknown, jobId: unknown) => {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) throw new Error(THREAD_FOLDER_GONE);
    if (typeof repo !== 'string' || typeof jobId !== 'string') throw new Error('Not a GitHub Actions job');
    return prJobLog(worktree.repoPath, repo, jobId);
  });

  ipcMain.handle(IPC.PR_RERUN_FAILED, async (_event, sessionId: string, repo: unknown, runId: unknown) => {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) throw new Error(THREAD_FOLDER_GONE);
    if (typeof repo !== 'string' || typeof runId !== 'string') throw new Error('Not a GitHub Actions run');
    await prRerunFailed(worktree.repoPath, repo, runId);
  });

  ipcMain.handle(IPC.PR_CREATE, async (_event, sessionId: string, opts: PrCreateOpts) => {
    // The branch must exist on origin before gh can open a PR for it.
    return pushCheckout(sessionId, (checkout, branch) => prCreate(checkout.repoPath, branch, opts));
  });

  // ─── PR actions from the PR tab (pr-actions.ts) ───

  /** The project folder of one of the thread's checkouts, for a PR action. */
  function prRepo(sessionId: string): { repoPath: string; worktree: Checkout } {
    const worktree = checkoutOf(sessionId);
    if (!worktree || worktree.noGit) throw new Error(THREAD_FOLDER_GONE);
    return { repoPath: worktree.repoPath, worktree };
  }

  /** A branch this thread's PRs come from (sessionPrBranches): the only
   *  ones the popup may delete. */
  async function threadBranch(worktree: Checkout, branch: unknown): Promise<string> {
    if (typeof branch !== 'string' || !(await sessionPrBranches(worktree)).includes(branch)) {
      throw new Error('That branch isn\'t one of this thread\'s');
    }
    return branch;
  }

  /** The PR a call names ({ number, url }), or why it can't be acted on. */
  function needTarget(pr: unknown): PrTarget {
    const target = prTarget(pr);
    if (!target) throw new Error('Not a PR the popup showed');
    return target;
  }

  ipcMain.handle(IPC.PR_ACTION_OPTIONS, async (_event, sessionId: string, pr: unknown, head: unknown) => {
    const { repoPath, worktree } = prRepo(sessionId);
    return prActionOptions(repoPath, needTarget(pr), await threadBranch(worktree, head));
  });

  ipcMain.handle(IPC.PR_MERGE, async (_event, sessionId: string, req: unknown, head: unknown): Promise<PrActionResult> => {
    const { repoPath, worktree } = prRepo(sessionId);
    const r = (req ?? {}) as Partial<PrMergeRequest>;
    const target = prTarget(r);
    if (!target || !isMergeMethod(r.method) || !isCommitSha(r.headSha)) throw new Error('Not a merge the popup asked for');
    const merge: PrMergeRequest = {
      number: target.number, url: r.url as string, method: r.method, headSha: r.headSha,
      ...(r.admin === true ? { admin: true } : {}),
      ...(r.deleteBranch === true ? { deleteBranch: true } : {}),
    };
    return prMerge(repoPath, target, merge, merge.deleteBranch ? await threadBranch(worktree, head) : undefined);
  });

  ipcMain.handle(IPC.PR_DELETE_BRANCH, async (_event, sessionId: string, pr: unknown, branch: unknown): Promise<PrActionResult> => {
    const { repoPath, worktree } = prRepo(sessionId);
    return deletePrBranch(repoPath, needTarget(pr), await threadBranch(worktree, branch));
  });

  ipcMain.handle(IPC.PR_SET_AUTO_MERGE, async (_event, sessionId: string, pr: unknown, on: unknown, method: unknown) => {
    const { repoPath } = prRepo(sessionId);
    await prSetAutoMerge(repoPath, needTarget(pr), on === true, isMergeMethod(method) ? method : 'squash');
  });

  ipcMain.handle(IPC.PR_SET_DRAFT, async (_event, sessionId: string, pr: unknown, draft: unknown) => {
    const { repoPath } = prRepo(sessionId);
    await prSetDraft(repoPath, needTarget(pr), draft === true);
  });

  ipcMain.handle(IPC.PR_SET_OPEN, async (_event, sessionId: string, pr: unknown, open: unknown) => {
    const { repoPath } = prRepo(sessionId);
    await prSetOpen(repoPath, needTarget(pr), open === true);
  });

  // Replies and resolved threads, from the PR's comments.
  ipcMain.handle(IPC.PR_REPLY, async (_event, sessionId: string, pr: unknown, commentId: unknown, body: unknown): Promise<PrReviewComment | null> => {
    const { repoPath } = prRepo(sessionId);
    return prReply(repoPath, needTarget(pr), parseReply(commentId, body));
  });

  ipcMain.handle(IPC.PR_SET_RESOLVED, async (_event, sessionId: string, pr: unknown, threadId: unknown, resolved: unknown) => {
    const { repoPath } = prRepo(sessionId);
    if (!isReviewThreadId(threadId)) throw new Error("Not a thread GitHub's comments showed");
    await prSetResolved(repoPath, needTarget(pr), threadId, resolved === true);
  });

  /** Update the PR's branch on GitHub, then bring the thread's copy up to
   *  date too (worktreeManager.catchUpWithRemote), unless someone is
   *  working in it: the threads the renderer counts as working (background
   *  agents too) and any in a turn when it gets there, which may be long
   *  after the click. That part not happening doesn't fail the update:
   *  the result says what happened. */
  ipcMain.handle(IPC.PR_UPDATE_BRANCH, async (_event, sessionId: string, pr: unknown, rebase: unknown, head: unknown, busySessionIds: unknown): Promise<PrUpdateResult> => {
    const { repoPath, worktree } = prRepo(sessionId);
    const target = needTarget(pr);
    const branch = await threadBranch(worktree, head);
    const from = await worktreeManager.remoteHead(sessionId, branch);
    await prUpdateBranch(repoPath, target, rebase === true);
    const busy = new Set(Array.isArray(busySessionIds) ? busySessionIds.filter((s): s is string => typeof s === 'string') : []);
    return worktreeManager.catchUpWithRemote(sessionId, {
      branch, from, rebase: rebase === true,
      isBusy: (id) => busy.has(id) || sessionManager.isWorking(id),
    });
  });

  // ─── Plugins ───

  /** The agent a Settings or status-bar call names, else the default agent
   *  (the Settings tabs configure that one). An id that isn't registered is
   *  refused rather than taken for the default, so another agent's
   *  configuration is never changed in its place. */
  function resolveAdapter(adapterType?: string, fallback = () => adapterRegistry.getDefault()) {
    if (!adapterType) return fallback();
    const adapter = adapterRegistry.get(adapterType);
    if (!adapter) throw new Error(`The agent "${adapterType}" isn't available`);
    return adapter;
  }

  /** Plugins configure the built-in agent (Claude Code's first account)
   *  whatever the default agent is: the Plugins section names no agent. */
  const builtInAgent = () => adapterRegistry.getBuiltInDefault();

  // ─── MCP server configuration ───

  ipcMain.handle(IPC.MCP_CONFIG_LIST, async (_event, cwd?: string, adapterType?: string): Promise<import('../shared/types.js').McpConfigList> => {
    const adapter = resolveAdapter(adapterType);
    if (!adapter.listConfiguredMcpServers) return { servers: [] };
    try {
      // Listing them starts them, to see whether they work.
      if (cwd && !(await mayUseProjectSettings(adapter, cwd))) return { servers: await adapter.listConfiguredMcpServers(), projectLeftOut: true };
      return { servers: await adapter.listConfiguredMcpServers(cwd) };
    } catch (e) {
      logger.warn('Failed to list configured MCP servers:', e instanceof Error ? e.message : String(e));
      throw e;
    }
  });

  ipcMain.handle(IPC.MCP_CONFIG_ADD, async (_event, opts: import('../shared/types.js').McpAddServerOpts, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType);
    if (!adapter.addConfiguredMcpServer) throw new Error(`Adapter "${adapter.id}" does not support MCP configuration`);
    const add = () => adapter.addConfiguredMcpServer!(opts);
    await (opts.cwd ? trustOwnChange(adapter, opts.cwd, add) : add());
  });

  ipcMain.handle(IPC.MCP_CONFIG_REMOVE, async (_event, name: string, scope?: import('../shared/types.js').McpConfigScope, cwd?: string, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType);
    if (!adapter.removeConfiguredMcpServer) throw new Error(`Adapter "${adapter.id}" does not support MCP configuration`);
    return adapter.removeConfiguredMcpServer(name, scope, cwd);
  });

  ipcMain.handle(IPC.MCP_CONFIG_APPROVE, async (_event, name: string, repoPath: string, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType);
    if (!adapter.approveProjectMcpServer) throw new Error(`Adapter "${adapter.id}" does not support MCP server approval`);
    if (typeof repoPath !== 'string' || (await projectKind(repoPath)) === 'missing') {
      throw new Error(`The project folder ${repoPath} wasn't found.`);
    }
    // Only worktrees git says are there: this writes a file in each.
    const worktrees = (await worktreeManager.list(repoPath)).filter((w) => !w.unchecked);
    await adapter.approveProjectMcpServer(name, [repoPath, ...worktrees.map((w) => w.path)]);
  });

  ipcMain.handle(IPC.PLUGIN_LIST, async (_event, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType, builtInAgent);
    if (!adapter.capabilities.plugins || !adapter.listPlugins) {
      return { installed: [], available: [] };
    }
    try {
      return await adapter.listPlugins();
    } catch (e) {
      logger.warn('Failed to list plugins:', e instanceof Error ? e.message : String(e));
      throw e;
    }
  });

  ipcMain.handle(IPC.PLUGIN_INSTALL, async (_event, pluginId: string, scope: string = 'user', adapterType?: string) => {
    const adapter = resolveAdapter(adapterType, builtInAgent);
    if (!adapter.installPlugin) throw new Error(`Adapter "${adapter.id}" does not support plugins`);
    await adapter.installPlugin(pluginId, scope);
  });

  ipcMain.handle(IPC.PLUGIN_UNINSTALL, async (_event, pluginId: string, place: PluginPlace, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType, builtInAgent);
    if (!adapter.uninstallPlugin) throw new Error(`Adapter "${adapter.id}" does not support plugins`);
    await adapter.uninstallPlugin(pluginId, place);
  });

  ipcMain.handle(IPC.PLUGIN_ENABLE, async (_event, pluginId: string, place: PluginPlace, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType, builtInAgent);
    if (!adapter.enablePlugin) throw new Error(`Adapter "${adapter.id}" does not support plugins`);
    const enable = () => adapter.enablePlugin!(pluginId, place);
    await (place.projectPath ? trustOwnChange(adapter, place.projectPath, enable) : enable());
  });

  ipcMain.handle(IPC.PLUGIN_DISABLE, async (_event, pluginId: string, place: PluginPlace, adapterType?: string) => {
    const adapter = resolveAdapter(adapterType, builtInAgent);
    if (!adapter.disablePlugin) throw new Error(`Adapter "${adapter.id}" does not support plugins`);
    await adapter.disablePlugin(pluginId, place);
  });

  // ─── PTY Terminal (per-session persistent shell) ───

  ipcMain.handle(IPC.PTY_SPAWN, async (event, sessionId: string): Promise<PtySpawnResult> => {
    // Taken before any wait: closing or deleting the thread meanwhile drops
    // it, so no shell opens after the thread's were killed (one in a
    // worktree being deleted would hold the folder on Windows).
    const ticket = terminalManager.openTicket(sessionId);
    // A new thread's tab opens before its worktree is made (see
    // SESSION_CREATE): wait for it while the setup runs, so the terminal
    // opens once it's there. Each step of the setup ends, made or not
    // (failed, or the thread deleted), and so does this.
    let worktree = worktreeManager.getWorktree(sessionId);
    let setup = sessionManager.setupSettled(sessionId);
    while (!worktree && setup) {
      const stop = new AbortController();
      worktree = await Promise.race([
        worktreeManager.whenRegistered(sessionId, stop.signal),
        setup.then(() => worktreeManager.getWorktree(sessionId)),
      ]);
      stop.abort();
      // The next step's, if one took over; the same one again means it
      // hasn't let go yet, and waiting on it again would spin.
      const next = sessionManager.setupSettled(sessionId);
      setup = next === setup ? undefined : next;
    }
    const { program, missingShell } = await shellToStart(settings.getSettings().terminalShell);
    if (!terminalManager.holdsTicket(sessionId, ticket)) return { ok: false, error: 'The thread was closed.' };
    if (!worktree) {
      logger.debug(`[PTY_SPAWN] No worktree for session ${sessionId}`);
      return { ok: false, error: "This thread has no worktree, so there's nowhere to open the terminal." };
    }
    if (event.sender.isDestroyed()) return { ok: false, error: 'The window closed.' };
    const result = terminalManager.spawnPty(sessionId, worktree.path, event.sender, program);
    return result.ok && missingShell ? { ...result, missingShell } : result;
  });

  ipcMain.handle(IPC.PTY_SHELLS, () => foundShells());

  ipcMain.on(IPC.PTY_WRITE, (_event, sessionId: string, data: string) => {
    terminalManager.write(sessionId, data);
  });

  ipcMain.on(IPC.PTY_RESIZE, (_event, sessionId: string, cols: number, rows: number) => {
    terminalManager.resize(sessionId, cols, rows);
  });

  ipcMain.on(IPC.PTY_REPLAY, (_event, sessionId: string) => {
    terminalManager.replay(sessionId);
  });

  ipcMain.on(IPC.PTY_CLEAR, (_event, sessionId: string) => {
    terminalManager.clear(sessionId);
  });

  ipcMain.handle(IPC.PTY_KILL, (_event, sessionId: string) => {
    return terminalManager.killPty(sessionId);
  });

  ipcMain.handle(IPC.PTY_IS_ALIVE, (_event, sessionId: string) => {
    return terminalManager.isAlive(sessionId);
  });

  // ─── Agent Adapters ───

  // An agent's model list can change at run time (the Claude adapter reads
  // the SDK's list when a conversation starts). Tell every window so pickers
  // and the status bar refetch.
  function forwardModelChanges(adapter: AgentAdapter): void {
    adapter.onModelsChanged?.(() => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send(IPC.AGENT_MODELS_CHANGED, adapter.id);
      }
    });
  }
  for (const adapter of adapterRegistry.list()) forwardModelChanges(adapter);

  // ─── Other Claude accounts (claude-accounts.ts) ───
  // Checked against the saved accounts here; the renderer saves the entry
  // add returns, as it does every other setting.

  ipcMain.handle(IPC.CLAUDE_ACCOUNT_PREVIEW, (_event, input: unknown): ClaudeAccountPreview => {
    try {
      const { account } = newClaudeAccount(accountInput(input), settings.getSettings().claudeAccounts);
      return { ok: true, configDir: account.configDir };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle(IPC.CLAUDE_ACCOUNT_ADD, (_event, input: unknown): { setting: ClaudeAccountSetting; adapterId: string } => {
    const { account, setting } = newClaudeAccount(accountInput(input), settings.getSettings().claudeAccounts);
    // A key left by an account removed before, which it would use unasked.
    if (hasApiKey(account.id)) clearApiKey(account.id);
    const adapter = registerClaudeAccount(account);
    forwardModelChanges(adapter);
    // Its own model list, as the launch read gives the others
    // (refreshAgentModels). It never throws.
    void adapter.refreshModels();
    logger.info(`[claude-accounts] Added ${account.id} (${account.configDir})`);
    return { setting, adapterId: account.id };
  });

  // ─── ACP Registry and models.dev (catalogs.ts) ───

  ipcMain.handle(IPC.CATALOGS_REGISTRY, (): RegistryAgentSummary[] => {
    const builtIn = new Set(ACP_PRESETS.map((p) => p.registryId).filter(Boolean));
    return catalogs.registry().map((a) => ({
      id: a.id,
      name: a.name,
      version: a.version,
      ...(a.description ? { description: a.description } : {}),
      ...(a.website?.startsWith('https://') ? { website: a.website } : {}),
      install: installFor(a),
      launch: launchFor(a),
      builtIn: builtIn.has(a.id),
    }));
  });

  ipcMain.handle(IPC.CATALOGS_ICON, (_event, id: unknown) => {
    const agent = typeof id === 'string' ? catalogs.registryAgent(id) : null;
    // With online lookups off, only icons already on disk.
    return agent ? catalogs.icon(agent, { download: settings.getSettings().onlineCatalogs }) : null;
  });

  ipcMain.handle(IPC.CATALOGS_REFRESH, async () => {
    if (settings.getSettings().onlineCatalogs) await catalogs.refresh(true);
    return { fetchedAt: catalogs.registryFetchedAt() };
  });

  ipcMain.handle(IPC.AGENT_LIST_ADAPTERS, () => {
    // The built-in default: the user's pick (settings.defaultAgent) can change
    // after the list loads, so the renderer applies it itself.
    const defaultId = adapterRegistry.getBuiltInDefault().id;
    // Other Claude accounts go right after the Claude agent, also ones added
    // after launch, which the registry lists last.
    const all = adapterRegistry.list();
    const ordered = all.filter((a) => !isClaudeAccountId(a.id));
    ordered.splice(ordered.findIndex((a) => a.id === defaultId) + 1, 0, ...all.filter((a) => isClaudeAccountId(a.id)));
    // An account taken out of Settings stays registered for threads already
    // on it until a restart; it is marked so it isn't offered.
    const saved = new Set(claudeAccounts(settings.getSettings().claudeAccounts).map((a) => a.id));
    return ordered.map(a => {
      const backgroundModel = namedBackgroundModel(a);
      return {
        id: a.id,
        displayName: a.displayName,
        // mcpConfig: the adapter can list and edit configured MCP servers (the
        // Settings MCP tab). asksProjectSettings: Grove asks before it loads
        // what a project's own settings run. Derived from the optional
        // methods, which have no capability flag of their own.
        capabilities: { ...a.capabilities, mcpConfig: !!a.listConfiguredMcpServers, asksProjectSettings: !!a.projectRuns },
        isDefault: a.id === defaultId,
        ...(a.stage ? { stage: a.stage } : {}),
        ...(backgroundModel ? { backgroundModel } : {}),
        ...(a.backgroundModel ? {} : { noCheapModel: true }),
        ...(a.mcp ? { mcp: a.mcp } : {}),
        ...(a.generatedFiles?.length ? { generatedFiles: [...a.generatedFiles] } : {}),
        ...(a.account ? { account: { name: a.account.name, configDir: a.account.configDir, ...(saved.has(a.id) ? {} : { removed: true }) } } : {}),
      };
    });
  });

  ipcMain.handle(IPC.AGENT_GET_ADAPTER_CONTROLS, (_event, adapterType?: string, model?: string | null) => {
    const adapter = adapterType
      ? adapterRegistry.get(adapterType)
      : adapterRegistry.getDefault();
    if (!adapter) return [];
    // No default model set: new conversations start on the adapter's first
    // model (see AgentSessionManager), so describe that model's controls.
    const resolved = typeof model === 'string' && model ? model : adapter.getModels()[0]?.id ?? null;
    return adapter.getControls(resolved);
  });

  ipcMain.handle(IPC.AGENT_GET_MODELS, (_event, adapterType?: string) => {
    const adapter = adapterType
      ? adapterRegistry.get(adapterType)
      : adapterRegistry.getDefault();
    if (!adapter) return [];
    return adapter.getModels();
  });

  // ─── Memory ───

  ipcMain.handle(IPC.MEMORY_LIST, (_event, repoPath: string) => {
    return memory.listMemoryFiles(repoPath);
  });

  ipcMain.handle(IPC.MEMORY_READ, (_event, repoPath: string, relativePath: string) => {
    return memory.readMemoryFile(repoPath, relativePath);
  });

  ipcMain.handle(IPC.MEMORY_WRITE, (_event, repoPath: string, relativePath: string, content: string, before?: string | null) => {
    if (before !== undefined) return memory.writeMemoryFileIfUnchanged(repoPath, relativePath, content, before);
    memory.writeMemoryFile(repoPath, relativePath, content);
    return true;
  });

  ipcMain.handle(IPC.MEMORY_DELETE, (_event, repoPath: string, relativePath: string) => {
    return memory.deleteMemoryFile(repoPath, relativePath);
  });

  ipcMain.handle(IPC.MEMORY_COMPACT_PREVIEW, async (_event, repoPath: string) => {
    // Manual compaction belongs to no one conversation: run it on the agent the
    // project was most recently used with.
    const adapter = await agentForProject(repoPath);
    return memoryCompact.previewCompaction({ repoPath, adapterType: adapter.id });
  });

  ipcMain.handle(IPC.MEMORY_COMPACT, (_event, repoPath: string, options: MemoryCompactionOptions) => {
    // Only from the confirm dialog: on the agent it showed, with the planning
    // prompt it showed (planDigest), so nothing goes anywhere unseen.
    if (typeof options?.agentId !== 'string' || !options.agentId || typeof options.planDigest !== 'string' || !options.planDigest) {
      throw new Error('Compaction needs the agent and planning prompt from its confirm dialog');
    }
    const model = typeof options.model === 'string' && options.model.trim() ? options.model.trim() : undefined;
    return memoryCompact.compactMemory({ repoPath, adapterType: options.agentId, model, planDigest: options.planDigest });
  });

  ipcMain.handle(IPC.MEMORY_COMPACT_CANCEL, (_event, repoPath: string) => {
    return memoryCompact.cancelCompaction(repoPath);
  });

  // Broadcast compaction progress (manual and auto passes) so the renderer can
  // show status-bar/toast feedback without keeping the memory panel open.
  memoryCompact.onCompactionEvent((evt) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.MEMORY_COMPACT_EVENT, evt);
    }
  });

  ipcMain.handle(IPC.MEMORY_LIST_BACKUPS, (_event, repoPath: string) => {
    return memoryCompact.listBackups(repoPath);
  });

  ipcMain.handle(IPC.MEMORY_RESTORE_BACKUP, (_event, repoPath: string, backupId: string) => {
    return memoryCompact.restoreBackup(repoPath, backupId);
  });

  ipcMain.handle(IPC.MEMORY_UNDO_COMPACTION, (_event, repoPath: string, backupId: string) => {
    return memoryCompact.undoCompaction(repoPath, backupId);
  });

  ipcMain.handle(IPC.MEMORY_STATS, (_event, repoPath: string) => {
    return { ...memory.getMemoryStats(repoPath), ...memoryCompact.getCompactionInfo(repoPath) };
  });

  ipcMain.handle(IPC.MEMORY_BACKUP_PREVIEW, (_event, repoPath: string, backupId: string) => {
    return memoryCompact.previewBackup(repoPath, backupId);
  });

  ipcMain.handle(IPC.MEMORY_BACKUP_READ_FILE, (_event, repoPath: string, backupId: string, relativePath: string) => {
    return memoryCompact.readBackupFile(repoPath, backupId, relativePath);
  });

  ipcMain.handle(IPC.MEMORY_LIST_ARCHIVED, (_event, repoPath: string) => {
    return memorySearch.listArchivedNotes(repoPath);
  });

  ipcMain.handle(IPC.MEMORY_DELETE_ARCHIVED, (_event, repoPath: string, relativePath: string) => {
    return memory.deleteArchivedNote(repoPath, relativePath);
  });

  // Whoever changes a project's memory (an agent, auto-save, the panel), the
  // windows hear of it: once for changes close together, as a compaction
  // writes many files.
  const memoryToTell = new Set<string>();
  memory.onMemoryChanged((repoPath) => {
    if (memoryToTell.has(repoPath)) return;
    memoryToTell.add(repoPath);
    setTimeout(() => {
      memoryToTell.delete(repoPath);
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send(IPC.MEMORY_CHANGED, repoPath);
      }
    }, 100);
  });

  // ─── Bookmarks ───

  ipcMain.handle(IPC.BOOKMARKS_LIST, () => {
    return bookmarks.getBookmarks();
  });

  ipcMain.handle(IPC.BOOKMARK_ADD, (_event, bookmark: Omit<import('../shared/types.js').Bookmark, 'id' | 'createdAt'>) => {
    return bookmarks.addBookmark(bookmark);
  });

  ipcMain.handle(IPC.BOOKMARK_REMOVE, (_event, id: string) => {
    bookmarks.removeBookmark(id);
  });

  ipcMain.handle(IPC.BOOKMARK_UPDATE, (_event, id: string, patch: Partial<Pick<import('../shared/types.js').Bookmark, 'note' | 'eventIndex'>>) => {
    bookmarks.updateBookmark(id, patch);
  });

  // ─── Follow-ups ───

  ipcMain.handle(IPC.FOLLOW_UPS_LIST, () => followUps.listFollowUps());

  const unseenFollowUpsCopies = () => {
    const seen = new Set(loadSeenFollowUpsCopies());
    return followUps.followUpsCopies().filter((copy) => !seen.has(copy));
  };
  ipcMain.handle(IPC.FOLLOW_UPS_COPIES, unseenFollowUpsCopies);
  ipcMain.handle(IPC.FOLLOW_UPS_COPIES_DISMISS, () => saveSeenFollowUpsCopies(followUps.followUpsCopies()));
  ipcMain.handle(IPC.FOLLOW_UPS_COPIES_OPEN, () => {
    const copy = unseenFollowUpsCopies()[0];
    if (copy) shell.showItemInFolder(copy);
  });

  // Added by hand, from the Follow-ups drawer or the board. Nothing names
  // the thread it came from: it came from you.
  ipcMain.handle(IPC.FOLLOW_UP_ADD, async (_event, repoPath: unknown, title: unknown, details: unknown, priority: unknown) => {
    if (typeof repoPath !== 'string' || !repoPath || typeof title !== 'string' || typeof details !== 'string') {
      throw new Error('A follow-up needs a project and a title.');
    }
    // Only a project Grove Bench lists: one for any other path would never
    // show, in the drawer's count or on the board.
    if (!listProjects(await worktreeManager.listRepos()).includes(repoPath)) {
      throw new Error("That project isn't in Grove Bench any more. Add it again, or pick another.");
    }
    return followUps.addFollowUp({ repoPath, title, details, priority: isFollowUpPriority(priority) ? priority : undefined, byUser: true });
  });

  ipcMain.handle(IPC.FOLLOW_UP_SET_DONE, (_event, id: string, done: boolean) => {
    if (done) followUps.markFollowUpDone(id);
    else followUps.reopenFollowUp(id);
  });

  ipcMain.handle(IPC.FOLLOW_UP_CLOSE, (_event, id: string) => {
    followUps.closeFollowUp(id);
  });

  ipcMain.handle(IPC.FOLLOW_UP_SET_PRIORITY, (_event, id: string, priority: unknown) => {
    if (!isFollowUpPriority(priority)) throw new Error('That is not a follow-up priority.');
    followUps.setFollowUpPriority(id, priority);
  });

  ipcMain.handle(IPC.FOLLOW_UP_STARTED, (_event, id: string, sessionId: string) => {
    followUps.markFollowUpStarted(id, sessionId);
  });

  ipcMain.handle(IPC.FOLLOW_UP_REMOVE, (_event, id: string) => {
    followUps.removeFollowUp(id);
  });

  // An agent adding one (or another window changing one) shows at once.
  followUps.onFollowUpsChanged((change) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(IPC.FOLLOW_UPS_CHANGED, change);
    }
  });

  // ─── Threads in the trash (WorktreeManager.trashThreadFolder) ───

  ipcMain.handle(IPC.TRASHED_THREADS_GET, () => worktreeManager.trashedThreads());
  ipcMain.handle(IPC.TRASHED_THREADS_SHOWN, () => worktreeManager.trashedThreadsShown());
  ipcMain.handle(IPC.TRASHED_THREADS_DISMISS, () => worktreeManager.dismissTrashedThreads());
  ipcMain.handle(IPC.TRASHED_THREADS_OPEN, () => {
    const first = worktreeManager.trashedThreads().find((t) => t.path)?.path;
    if (first) shell.showItemInFolder(first);
  });
  worktreeManager.onThreadsTrashed = () => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(IPC.TRASHED_THREADS_CHANGED);
    }
  };

  ipcMain.handle(IPC.SAVE_TROUBLE_GET, () => sessionManager.saveTrouble);
  sessionManager.onSaveTroubleChanged = () => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(IPC.SAVE_TROUBLE_CHANGED);
    }
  };

  ipcMain.handle(IPC.KEPT_BRANCHES_TAKE, () => worktreeManager.takeKeptBranches());
  worktreeManager.onBranchesKept = () => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(IPC.KEPT_BRANCHES_CHANGED);
    }
  };

  // ─── Settings ───

  ipcMain.handle(IPC.SETTINGS_GET, () => {
    return settings.getSettings();
  });

  ipcMain.handle(IPC.SETTINGS_SAVE, (event, data: import('../shared/types.js').GroveBenchSettings) => {
    settings.saveSettings(data);
    const win = BrowserWindow.fromWebContents(event.sender);
    // The saved copy, which saveSettings has checked, so only a valid theme
    // reaches nativeTheme.themeSource
    const saved = settings.getSettings();
    settings.applyImmediateEffects(win, saved);
    applyUpdateSettings(saved);
    closeToTray.apply(saved.closeWindow);
  });

  ipcMain.handle(IPC.SETTINGS_LEFT_OUT, () => settings.settingsLeftOut());
  ipcMain.handle(IPC.SETTINGS_LEFT_OUT_DISMISS, () => settings.dismissSettingsLeftOut());
  ipcMain.handle(IPC.SETTINGS_LEFT_OUT_OPEN, () => {
    const copy = settings.settingsLeftOut()?.copies.at(-1);
    if (copy) shell.showItemInFolder(copy);
  });

  // ─── App State ───

  // Loads read the state in memory, which has every change, saved or not,
  // so the renderer always gets the latest (closed tabs don't reopen after a
  // Vite hot reload) without a write here.
  ipcMain.handle(IPC.APP_STATE_GET_OPEN_TABS, () => loadOpenTabs());

  ipcMain.on(IPC.APP_STATE_SET_OPEN_TABS, (_event, ids: string[]) => {
    saveOpenTabs(ids);
  });

  ipcMain.handle(IPC.APP_STATE_GET_SESSION_SORT, () => loadSessionSort());

  ipcMain.on(IPC.APP_STATE_SET_SESSION_SORT, (_event, sort: import('../shared/types.js').SessionSortState) => {
    saveSessionSort(sort);
  });

  ipcMain.handle(IPC.APP_STATE_GET_BOARD_VIEWS, () => loadBoardViews());

  ipcMain.on(IPC.APP_STATE_SET_BOARD_VIEWS, (_event, state: unknown) => {
    saveBoardViews(state);
  });

  ipcMain.handle(IPC.APP_STATE_GET_SIDEBAR_VIEWS, () => loadSidebarViews());

  ipcMain.on(IPC.APP_STATE_SET_SIDEBAR_VIEWS, (_event, state: unknown) => {
    saveSidebarViews(state);
  });

  ipcMain.handle(IPC.APP_STATE_GET_SIDEBAR_VIEW_FOLDS, () => loadSidebarViewFolds());

  ipcMain.on(IPC.APP_STATE_SET_SIDEBAR_VIEW_FOLDS, (_event, folds: unknown) => {
    saveSidebarViewFolds(folds);
  });

  ipcMain.handle(IPC.APP_STATE_GET_SIDEBAR_WIDTH, () => loadSidebarWidth());

  ipcMain.on(IPC.APP_STATE_SET_SIDEBAR_WIDTH, (_event, width: number) => {
    if (typeof width === 'number' && Number.isFinite(width)) {
      saveSidebarWidth(Math.round(width));
    }
  });

  ipcMain.handle(IPC.APP_STATE_GET_COLLAPSED_PANELS, () => loadCollapsedPanels());

  ipcMain.on(IPC.APP_STATE_SET_COLLAPSED_PANELS, (_event, panels: unknown) => {
    saveCollapsedPanels(panels);
  });

  ipcMain.handle(IPC.APP_STATE_GET_COLLAPSED_FOLLOW_UP_PROJECTS, () => loadCollapsedFollowUpProjects());

  ipcMain.on(IPC.APP_STATE_SET_COLLAPSED_FOLLOW_UP_PROJECTS, (_event, repoPaths: unknown) => {
    saveCollapsedFollowUpProjects(repoPaths);
  });

  ipcMain.handle(IPC.APP_STATE_GET_GROUPS, () => loadConversationGroups());

  ipcMain.on(IPC.APP_STATE_SET_GROUPS, (_event, groups: unknown) => {
    saveConversationGroups(groups);
  });

  ipcMain.handle(IPC.APP_STATE_GET_UNREAD, () => loadUnreadSessionIds());

  ipcMain.on(IPC.APP_STATE_SET_UNREAD, (_event, ids: unknown) => {
    if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) {
      saveUnreadSessionIds(ids);
    }
  });

  ipcMain.handle(IPC.APP_STATE_GET_TODO, () => loadTodoSessionIds());

  ipcMain.on(IPC.APP_STATE_SET_TODO, (_event, ids: unknown) => {
    saveTodoSessionIds(ids);
  });

  ipcMain.handle(IPC.APP_STATE_GET_PINNED, () => loadPinnedSessionIds());

  ipcMain.on(IPC.APP_STATE_SET_PINNED, (_event, ids: unknown) => {
    savePinnedSessionIds(ids);
  });

  ipcMain.handle(IPC.APP_STATE_GET_SNOOZED, () => loadSnoozedSessions());

  ipcMain.on(IPC.APP_STATE_SET_SNOOZED, (_event, snoozed: unknown) => {
    saveSnoozedSessions(snoozed);
  });

  // ─── Skill schedules ───

  ipcMain.handle(IPC.SKILL_SCHEDULES_LIST, () => listSchedules());
  ipcMain.handle(IPC.SKILL_SCHEDULES_SAVE, (_event, schedule: unknown) => saveSchedule(schedule));
  ipcMain.handle(IPC.SKILL_SCHEDULES_DELETE, (_event, id: unknown) => {
    if (typeof id === 'string') deleteSchedule(id);
  });
  ipcMain.handle(IPC.SKILL_SCHEDULES_RECORD_RUN, (_event, id: unknown, outcome: unknown) =>
    typeof id === 'string' ? recordScheduleRun(id, outcome) : null);

  // ─── Error reporting ───

  ipcMain.on(IPC.APP_REPORT_ERROR, (_event, report: import('../shared/types.js').AppErrorReport) => {
    if (!report || typeof report.message !== 'string') return;
    logRendererError({
      source: 'renderer',
      kind: typeof report.kind === 'string' ? report.kind : 'error',
      message: report.message.slice(0, 2000),
      ...(typeof report.stack === 'string' ? { stack: report.stack.slice(0, 8000) } : {}),
      ...(typeof report.sessionId === 'string' ? { sessionId: report.sessionId } : {}),
      timestamp: typeof report.timestamp === 'number' ? report.timestamp : Date.now(),
    });
  });

  ipcMain.on(IPC.APP_REPORT_FREEZE, (_event, report: unknown) => {
    freezeLog.logWindowFreeze(report);
  });

  ipcMain.on(IPC.APP_REPORT_TIMING, (_event, report: unknown) => {
    logWindowTiming(report);
  });

  // The idle sleep loop's view (renderer lib/idle-manager.ts): why a thread
  // was or wasn't asked to sleep, beside main's own `[sleep]` lines. One line
  // each, so a newline can't forge another entry.
  ipcMain.on(IPC.APP_LOG_IDLE, (_event, line: unknown) => {
    if (typeof line !== 'string' || !line) return;
    logger.debug(`[idle] ${line.slice(0, IDLE_LOG_MAX_CHARS).replace(/[\r\n]+/g, ' ')}`);
  });

  ipcMain.handle(IPC.PERF_RECORD_TRACE, () => recordTrace());

  async function showInFolder(file: string): Promise<void> {
    try {
      await fs.access(file);
      shell.showItemInFolder(file);
    } catch {
      // Not written yet: open the folder it will be in.
      await shell.openPath(path.dirname(file));
    }
  }

  ipcMain.handle(IPC.PERF_SHOW_FILE, async (_event, which: unknown) => {
    // Paths come from here, never from the renderer.
    const file = which === 'trace' ? lastTracePath() : which === 'log' ? perfLogPath() : null;
    if (file) await showInFolder(file);
  });

  ipcMain.handle(IPC.APP_LOG_READ, () => readAppLog());
  ipcMain.handle(IPC.APP_LOG_SHOW, () => showInFolder(appLogPath()));

  // ─── OS notifications ───

  ipcMain.handle(IPC.NOTIFY_SHOW, (event, req: import('../shared/types.js').OsNotificationRequest): boolean => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    const announce = shouldAnnounce(settings.getSettings(), req.kind, win.isFocused());
    if (!announce) showOsNotification(win, req, settings.getSettings());
    return announce;
  });

  ipcMain.handle(IPC.NOTIFY_TEST, () => showTestNotification());

  // ─── Taskbar attention badge ───

  ipcMain.on(IPC.WIN_SET_ATTENTION_BADGE, (event, count: unknown, dataUrl: unknown, attention: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
    const n = whole(count);
    applyAttentionBadge(win, n, typeof dataUrl === 'string' ? dataUrl : null);
    // The tray's menu counts them even with the badge turned off.
    closeToTray.noteAttention(attention === undefined ? n : whole(attention));
  });

  // ─── Spell check ───

  ipcMain.on(IPC.SPELLCHECK_REPLACE, (event, suggestion: unknown) => {
    replaceMisspelling(event.sender, suggestion);
  });

  ipcMain.on(IPC.SPELLCHECK_ADD_WORD, (event) => {
    addWordToDictionary(event.sender);
  });

  // ─── Window controls ───

  ipcMain.on(IPC.WIN_MINIMIZE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.on(IPC.WIN_MAXIMIZE, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      win.isMaximized() ? win.unmaximize() : win.maximize();
    }
  });

  ipcMain.on(IPC.WIN_CLOSE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle(IPC.WIN_IS_MAXIMIZED, (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });

  // A file or folder for an @ reference. Null when there is none by the name.
  ipcMain.handle(IPC.FILE_READ, async (_event, sessionId: string, filePath: string): Promise<string | null> => {
    const worktree = worktreeManager.getWorktree(sessionId);
    if (!worktree) throw new Error(`Worktree not found for session ${sessionId}`);
    const resolved = path.resolve(worktree.path, filePath.replace(/\/$/, ''));
    // Security: ensure resolved path is within the worktree
    if (!path.normalize(resolved).startsWith(path.normalize(worktree.path) + path.sep)) {
      throw new Error('Path traversal not allowed');
    }
    const stat = await fs.stat(resolved).catch((e: unknown) => {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (['ENOENT', 'ENOTDIR', 'EINVAL', 'ENAMETOOLONG'].includes(code)) return null;
      throw e;
    });
    if (!stat) return null;
    // A link in the project may lead out of it.
    const real = await resolveWorktreeFile(worktree.path, resolved);
    if (!real) throw new Error('Path traversal not allowed');
    if (stat.isDirectory()) {
      // Return a listing of the files under this directory
      const prefix = path.relative(worktree.path, resolved).replace(/\\/g, '/');
      const entries = (await listProjectFiles(worktree.path))
        .filter(f => f.startsWith(prefix ? prefix + '/' : ''));
      return entries.join('\n');
    }
    return readForMessage(real, stat.size);
  });

  // ─── Auto-updater ───

  ipcMain.handle(IPC.UPDATE_GET_STATE, () => getUpdateState());
  ipcMain.handle(IPC.UPDATE_CHECK, () => checkForUpdate());
  ipcMain.handle(IPC.UPDATE_DOWNLOAD, () => downloadUpdate());
  ipcMain.handle(IPC.UPDATE_RESTART, () => restartToUpdate());
}

/** The name and folder sent from the Add account dialog. */
function accountInput(input: unknown): { name: unknown; configDir: unknown } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return { name: o.name, configDir: o.configDir };
}
