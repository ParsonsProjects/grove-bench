/**
 * IPC handler tests. registerHandlers() runs once against the recording
 * ipcMain from the electron mock; each test calls a channel's handler with
 * the arguments the preload sends. Everything the handlers call out to is
 * mocked except pure helpers (event search, auto-naming, git status parsing,
 * prompt text) and the file system, which is a temp directory.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll, type Mock } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SETUP_QUIT } from './session-types.js';

const m = vi.hoisted(() => {
  const fns = <T extends string>(...names: T[]) =>
    Object.fromEntries(names.map((n) => [n, vi.fn()])) as Record<T, Mock<(...args: any[]) => any>>;
  return {
    sessionManager: fns(
      'getSessionsByRepo', 'createSession', 'getSession', 'reattachWindow', 'trackPendingSetup', 'noteSetupCutOff', 'hasPendingSetup', 'startUnderway', 'setupSettled', 'interruptQuery',
      'closeSession', 'isClosing', 'waitingClose', 'trackReopen', 'sleepSession', 'wakeSession', 'stopTask', 'destroySession', 'beginConversationDelete', 'keepConversation', 'deleteConversation', 'listSessions', 'renameSession',
      'setBranch', 'isWorking', 'isLive', 'dismissCutOff', 'turnState', 'storedPreview', 'getEventHistory', 'getEventHistoryPage', 'getEventHistoryCount', 'searchEventHistory',
      'beginSearch', 'sendMessage', 'setMode', 'setModel', 'getControls', 'getUsage', 'setControl',
      'listMcpServers', 'getMcpContextCost', 'reconnectMcpServer', 'setMcpServerEnabled', 'authenticateMcpServer', 'reconnectDownMcpServers',
      'getSessionAdapter', 'getWorktreePath', 'analyzeSkillSuggestionsForRepo', 'respondToPermission',
      'respondToElicitation', 'rewindFiles', 'bringBackFiles', 'getCheckpointDiff', 'listCheckpoints', 'getDiffHistory',
      'getCheckpointFiles', 'getCheckpointFileDiff', 'getCheckpointFileLines', 'threadUsage', 'usageRecords', 'getSystemInfo', 'setLinked', 'unlinkStopped', 'tellWithFirstMessage',
    ),
    worktreeManager: fns(
      'validateRepo', 'cleanupOrphans', 'forgetDirectThreads', 'getWorktreeOrManifest', 'registerDirect', 'create', 'copyPatterns', 'defaultCopyPatterns',
      'copyConfigFiles', 'saveSettingUp', 'getProviderSessionId', 'getRewoundSession', 'getModel', 'getPermissionMode', 'getAdapterType', 'getThreadLimits', 'remove',
      'saveDisplayName', 'getDisplayNameState', 'saveAutoDisplayName', 'renameBranch', 'switchBranch',
      'syncBranch', 'nameLinks', 'list', 'register', 'clearHalfMadeLinks', 'listRepos', 'threadIds', 'getWorktree', 'whenRegistered', 'assertRemovable', 'checkoutSharers',
      'remoteHead', 'catchUpWithRemote', 'fetchBranch',
      'getGoal', 'getGoals', 'saveGoal', 'setGoalHidden', 'threadsLinking', 'createLink', 'unlinkProject', 'linkOutOfReach',
      'trashedThreads', 'trashedThreadsShown', 'dismissTrashedThreads', 'threadLabels',
    ),
    terminalManager: fns('killAllForSession', 'spawnPty', 'write', 'resize', 'killPty', 'isAlive', 'openTicket', 'holdsTicket'),
    previewManager: fns('close', 'closeAgentPage', 'navigate', 'command', 'setViewport', 'snapshot', 'agentFrame', 'getStates', 'clearSignIns', 'forgetProject', 'focusPage', 'find', 'closeUserPage', 'answerLogin'),
    adapterRegistry: fns('get', 'getDefault', 'getBuiltInDefault', 'list'),
    registerClaudeAccount: vi.fn((account: { id: string }) => ({ id: account.id, refreshModels: vi.fn(() => Promise.resolve()) })),
    settings: fns('getSettings', 'saveSettings', 'applyImmediateEffects', 'settingsLeftOut', 'dismissSettingsLeftOut', 'forgetProjectSettings'),
    appState: fns(
      'listProjects', 'lastAddedProject', 'rememberProject', 'forgetProject', 'forgetSkillSuggestions', 'removedProjects', 'saveCollapsedPanels', 'loadConversationGroups', 'saveConversationGroups',
      'loadOpenTabs', 'saveOpenTabs', 'loadSessionSort', 'saveSessionSort',
      'loadSidebarWidth', 'saveSidebarWidth', 'loadCollapsedPanels', 'saveUnreadSessionIds',
      'loadProjectTrust', 'saveProjectTrust', 'loadUnreadSessionIds', 'loadTodoSessionIds', 'saveTodoSessionIds', 'loadPinnedSessionIds', 'savePinnedSessionIds', 'loadSnoozedSessions', 'saveSnoozedSessions', 'flushPendingSaves', 'loadPrerequisiteCache', 'savePrerequisiteCache', 'forgetAgentSignIn',
    ),
    prerequisites: fns('apiKeyState', 'checkCorePrerequisites', 'checkGh'),
    credentials: fns('canStoreApiKey', 'clearApiKey', 'deleteSavedApiKey', 'hasApiKey', 'parseApiKey', 'saveApiKey', 'sealSecret'),
    bookmarks: fns('getBookmarks', 'addBookmark', 'removeBookmark', 'updateBookmark', 'removeBookmarksForSession'),
    memoryCompact: fns('compactMemory', 'cancelCompaction', 'onCompactionEvent', 'listBackups', 'restoreBackup', 'undoCompaction', 'getCompactionInfo', 'previewBackup', 'readBackupFile'),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    projectPath: fns('inspectProjectFolder', 'projectKind'),
    terminalShell: fns('shellToStart', 'foundShells'),
  };
});

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('./agent-session.js', () => ({ sessionManager: m.sessionManager }));
vi.mock('./worktree-manager.js', () => ({
  worktreeManager: m.worktreeManager,
  // As the real one: a link asked for on a branch name the thread no longer has.
  ThreadBranchMovedError: class ThreadBranchMovedError extends Error {
    constructor(readonly branch: string) { super(`The thread's branch is now ${branch}`); }
  },
}));
vi.mock('./terminal.js', () => ({ terminalManager: m.terminalManager }));
vi.mock('./terminal-shell.js', () => m.terminalShell);
vi.mock('./preview.js', () => ({ previewManager: m.previewManager }));
vi.mock('./adapters/index.js', () => ({ adapterRegistry: m.adapterRegistry, registerClaudeAccount: m.registerClaudeAccount }));
vi.mock('./settings.js', () => m.settings);
vi.mock('./app-state.js', () => m.appState);
vi.mock('./project-path.js', () => m.projectPath);
const movedProject = vi.hoisted(() => ({ leftBehind: vi.fn(), bringOver: vi.fn() }));
vi.mock('./moved-project.js', () => movedProject);
vi.mock('./prerequisites.js', () => m.prerequisites);
vi.mock('./credentials.js', () => m.credentials);
vi.mock('./bookmarks.js', () => m.bookmarks);
vi.mock('./memory-compact.js', () => m.memoryCompact);
vi.mock('./logger.js', () => ({ logger: m.logger }));
/** What registerHandlers calls when a project's memory changes. */
const memoryListeners = vi.hoisted(() => [] as Array<(repoPath: string) => void>);
vi.mock('./memory.js', () => ({
  listMemoryFiles: vi.fn(), readMemoryFile: vi.fn(), writeMemoryFile: vi.fn(), deleteMemoryFile: vi.fn(), getMemoryStats: vi.fn(),
  onMemoryChanged: (listener: (repoPath: string) => void) => { memoryListeners.push(listener); },
}));
vi.mock('./skill-suggestions.js', () => ({ getCachedSuggestions: vi.fn(), dismissSuggestion: vi.fn() }));
const sharing = vi.hoisted(() => ({ skillSharing: vi.fn(), linkSkills: vi.fn(), setSkillReach: vi.fn() }));
vi.mock('./skill-sharing.js', () => sharing);
const skillFiles = vi.hoisted(() => ({ readSkillFile: vi.fn(), saveSkillFile: vi.fn() }));
vi.mock('./skills.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./skills.js')>()), ...skillFiles }));
const plainModel = vi.hoisted(() => ({ plainModelFor: vi.fn((): unknown => null), plainModelAttemptKey: () => '' }));
vi.mock('./plain-model.js', () => plainModel);
vi.mock('./background-tasks.js', () => ({ agentForProject: vi.fn(), recordedAgent: vi.fn(), backgroundModelFor: vi.fn(), namedBackgroundModel: vi.fn() }));
vi.mock('./editor-launch.js', () => ({ launchEditor: vi.fn() }));
vi.mock('./deps-install.js', () => ({ detectPackageManager: vi.fn(), installDependencies: vi.fn() }));
vi.mock('./setup-command.js', async (original) => ({ ...await original<typeof import('./setup-command.js')>(), runSetupCommand: vi.fn(async () => ({ leftRunning: false })) }));
// hasSubmodules reads the worktree for real; reading git's config and the
// setup itself are stand-ins.
vi.mock('./worktree-submodules.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  initSubmodules: vi.fn(),
  readSubmoduleConfig: vi.fn(),
  submoduleCommits: vi.fn(),
}));
vi.mock('./disk-usage.js', async (importOriginal) => ({ ...(await importOriginal<object>()), ignoredFiles: vi.fn() }));
const newProject = vi.hoisted(() => ({ cloneProject: vi.fn(), createProject: vi.fn(), stopClone: vi.fn() }));
vi.mock('./new-project.js', () => newProject);
vi.mock('./usage-csv.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./usage-csv.js')>()),
  readCsvMarks: vi.fn(async () => ({ separator: ';', decimal: ',' })),
}));
vi.mock('./commit-message.js', () => ({ generateCommitMessage: vi.fn() }));
vi.mock('./notifications.js', () => ({ showOsNotification: vi.fn(), shouldAnnounce: vi.fn() }));
vi.mock('./auto-updater.js', () => ({ applyUpdateSettings: vi.fn(), checkForUpdate: vi.fn(), downloadUpdate: vi.fn(), getUpdateState: vi.fn(), restartToUpdate: vi.fn() }));
vi.mock('./attention-badge.js', () => ({ applyAttentionBadge: vi.fn() }));
vi.mock('./spellcheck.js', () => ({ replaceMisspelling: vi.fn(), addWordToDictionary: vi.fn() }));
vi.mock('./crash-handling.js', () => ({ logRendererError: vi.fn() }));
vi.mock('./git.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./git.js')>();
  const runsGit = [
    'git', 'validateBranchName', 'branchExists', 'branchExistsAnywhere', 'listBranches', 'getDefaultBranch', 'knownDefaultBranch', 'fileDiff',
    'fileDiffBetween', 'imageAt', 'resolveMergeBase', 'blobLines', 'hashWorkingFiles', 'listProjectFiles', 'revertFile',
    'stageFile', 'unstageFile', 'readStaged', 'commit', 'push', 'syncStatus', 'branchCommits', 'commitsSince', 'looseCommits', 'isRepoGone', 'logCommits', 'rebaseOnto', 'cherryPick', 'remoteTrackingRef', 'fetchAfterStop',
    'squashSince', 'currentBranch', 'recentCheckouts', 'worktreeBranches', 'isTracked',
    'gitOperation', 'continueGitOperation', 'abortGitOperation',
  ];
  return { ...actual, ...Object.fromEntries(runsGit.map((n) => [n, vi.fn()])) };
});
// Asks origin: here, what the branchExistsAnywhere stand-in says.
vi.mock('./new-branch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./new-branch.js')>()),
  checkLinkedBranch: vi.fn(async () => {}),
  findBranch: vi.fn(async (repoPath: string, branch: string) => ({ exists: await git.branchExistsAnywhere(repoPath, branch) })),
}));
vi.mock('./publish-project.js', () => ({ publishChoices: vi.fn(), publishProject: vi.fn(), pushBase: vi.fn(), readyToPush: vi.fn() }));
vi.mock('./gh.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gh.js')>()),
  prsForBranches: vi.fn(), prCreate: vi.fn(), prReviewComments: vi.fn(), ghLogin: vi.fn(), openPrs: vi.fn(), reviewRequestedPrs: vi.fn(),
  prJobLog: vi.fn(), prRerunFailed: vi.fn(), prDetails: vi.fn(),
}));
// Its input checks are real; what it does on GitHub is a stand-in.
vi.mock('./pr-actions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pr-actions.js')>()),
  prActionOptions: vi.fn(), prMerge: vi.fn(), deletePrBranch: vi.fn(), prSetAutoMerge: vi.fn(),
  prSetDraft: vi.fn(), prSetOpen: vi.fn(), prUpdateBranch: vi.fn(), prReply: vi.fn(), prSetResolved: vi.fn(),
}));
vi.mock('./branch-name.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./branch-name.js')>()),
  generateBranchName: vi.fn(),
}));
vi.mock('./session-goal.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./session-goal.js')>()),
  generateGoal: vi.fn(),
}));

import { ipcMain, BrowserWindow, dialog, shell } from 'electron';
import { shouldAnnounce, showOsNotification } from './notifications.js';
import { IPC, PUSH_STOPPED } from '../shared/types.js';
import { checkoutId } from '../shared/checkout-id.js';
import { NOT_ON_GITHUB } from '../shared/github-links.js';
import type { AgentEvent, EventHistoryPage, GitStatusEntry, GroveBenchAPI, SessionInfo, SessionPreview } from '../shared/types.js';
import { localDay } from '../shared/limits.js';
import * as git from './git.js';
import * as gh from './gh.js';
import { checkLinkedBranch } from './new-branch.js';
import * as publish from './publish-project.js';
import { generateBranchName } from './branch-name.js';
import { generateGoal } from './session-goal.js';
import { launchEditor } from './editor-launch.js';
import { detectPackageManager, installDependencies } from './deps-install.js';
import { runSetupCommand } from './setup-command.js';
import { ignoredFiles } from './disk-usage.js';
import { initSubmodules, readSubmoduleConfig, submoduleCommits } from './worktree-submodules.js';
import { logRendererError } from './crash-handling.js';
import * as prActions from './pr-actions.js';
import { applyAttentionBadge } from './attention-badge.js';
import { namedBackgroundModel, recordedAgent } from './background-tasks.js';
import { generateCommitMessage } from './commit-message.js';
import { HistoryUnreadableError } from './session-event-store.js';
import { threadPreview } from './session-previews.js';
import { registerHandlers, IDLE_LOG_MAX_CHARS } from './ipc.js';
import { backgroundFor, isBackground } from './background-work.js';

// ─── Harness ───

type Handler = (event: unknown, ...args: any[]) => any;
const handlers = new Map<string, Handler>();

const win = { isDestroyed: vi.fn(() => false), webContents: { send: vi.fn() } };
const sender = { isDestroyed: vi.fn(() => false), send: vi.fn() };

function invoke(channel: string, ...args: unknown[]): any {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler({ sender }, ...args);
}

const flush = () => new Promise((r) => setImmediate(r));

/** The setup SESSION_CREATE/SESSION_RESUME handed to trackPendingSetup. */
function lastSetup() {
  const [id, promise, abort, close] = m.sessionManager.trackPendingSetup.mock.calls.at(-1)!;
  return { id: id as string, promise: promise as Promise<unknown>, abort: abort as AbortController | undefined, close: close as AbortController | undefined };
}

/** Events a new conversation's tab was sent. */
function tabEvents(id: string): AgentEvent[] {
  return win.webContents.send.mock.calls
    .filter(([channel]) => channel === `${IPC.AGENT_EVENT}:${id}`)
    .map(([, evt]) => evt);
}

let tmp: string;
/** Worktree of conversation 's1'. */
let wt: string;
const wtInfo = () => ({ id: 's1', path: wt, branch: 'feat', repoPath: '/repo', createdAt: 0 });

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ipc-'));
  wt = path.join(tmp, 'wt');
  fs.mkdirSync(wt);
  Object.assign(BrowserWindow, { fromWebContents: vi.fn(), getAllWindows: vi.fn() });
  Object.assign(shell, { openPath: vi.fn() });
  m.adapterRegistry.list.mockReturnValue([]);
  registerHandlers();
  for (const [channel, handler] of [...vi.mocked(ipcMain.handle).mock.calls, ...vi.mocked(ipcMain.on).mock.calls]) {
    handlers.set(channel, handler as Handler);
  }
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  // Reset, not clear: a return value set by one test must not leak into the next.
  vi.resetAllMocks();
  vi.mocked(BrowserWindow.fromWebContents).mockReturnValue(win as never);
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([win] as never);
  vi.mocked(shell.openPath).mockResolvedValue('');
  vi.mocked(shell.openExternal).mockResolvedValue(undefined);

  m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, branchNamingRule: '' });
  m.adapterRegistry.getDefault.mockReturnValue({ id: 'claude-code' });
  m.sessionManager.getEventHistory.mockReturnValue([]);
  m.sessionManager.getSession.mockReturnValue(undefined);
  m.sessionManager.isWorking.mockReturnValue(false);
  m.sessionManager.beginSearch.mockReturnValue(vi.fn());
  m.projectPath.projectKind.mockResolvedValue('git');
  m.previewManager.forgetProject.mockResolvedValue(undefined);
  m.sessionManager.createSession.mockImplementation(async (o: { id: string; branch: string }) => ({ id: o.id, branch: o.branch, agentType: 'claude' }));

  m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? wtInfo() : undefined));
  m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
    id: c.id, path: wt, branch: c.branchName, repoPath: '/repo', createdAt: 0,
  }));
  m.worktreeManager.copyConfigFiles.mockResolvedValue(0);
  m.worktreeManager.saveSettingUp.mockResolvedValue(undefined);
  m.worktreeManager.copyPatterns.mockResolvedValue(['.env']);
  vi.mocked(ignoredFiles).mockResolvedValue({ ignored: [], changedCopies: [] });
  m.worktreeManager.threadsLinking.mockResolvedValue([]);
  m.appState.rememberProject.mockImplementation((p: string) => p);
  m.appState.removedProjects.mockReturnValue([]);
  m.worktreeManager.listRepos.mockResolvedValue([]);
  m.worktreeManager.threadLabels.mockResolvedValue(new Map());
  m.worktreeManager.forgetDirectThreads.mockResolvedValue([]);
  vi.mocked(detectPackageManager).mockResolvedValue('npm');

  vi.mocked(git.validateBranchName).mockResolvedValue(true);
  vi.mocked(git.branchExists).mockResolvedValue(false);
  vi.mocked(git.git).mockResolvedValue('');
  vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
  vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
});

// ─── Repos ───

describe('repos', () => {
  it('REPO_SELECT returns a picked git repo after clearing its orphan worktrees', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: ['/repo'] });
    m.projectPath.inspectProjectFolder.mockResolvedValue({ kind: 'git', path: '/repo' });
    m.worktreeManager.cleanupOrphans.mockResolvedValue(2);

    expect(await invoke(IPC.REPO_SELECT)).toEqual({ kind: 'git', path: '/repo' });
    expect(m.worktreeManager.cleanupOrphans).toHaveBeenCalledWith('/repo');
    expect(m.appState.rememberProject).toHaveBeenCalledWith('/repo');
  });

  it('REPO_SELECT opens the picker next to the project added last, else in the home folder', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-picker-'));
    try {
      m.appState.lastAddedProject.mockReturnValue(path.join(parent, 'repo'));
      await invoke(IPC.REPO_SELECT);
      expect(dialog.showOpenDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: parent }));

      // Its folder is gone: the home folder.
      m.appState.lastAddedProject.mockReturnValue(path.join(parent, 'gone', 'repo'));
      await invoke(IPC.REPO_SELECT);
      expect(dialog.showOpenDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: '/mock/home' }));

      m.appState.lastAddedProject.mockReturnValue(null);
      await invoke(IPC.REPO_SELECT);
      expect(dialog.showOpenDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: '/mock/home' }));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('REPO_SELECT returns null for a cancelled pick, and adds a plain folder without git work', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await invoke(IPC.REPO_SELECT)).toBeNull();

    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: ['/notes'] });
    m.projectPath.inspectProjectFolder.mockResolvedValue({ kind: 'folder', path: '/notes' });
    expect(await invoke(IPC.REPO_SELECT)).toEqual({ kind: 'folder', path: '/notes' });
    expect(m.worktreeManager.cleanupOrphans).not.toHaveBeenCalled();
  });

  it('REPO_CLONE and REPO_CREATE remember the project made, and nothing when a clone was stopped', async () => {
    newProject.cloneProject.mockResolvedValueOnce(null);
    expect(await invoke(IPC.REPO_CLONE, { address: 'a/b', parent: '/code', name: 'b' })).toBeNull();
    await expect(invoke(IPC.REPO_CLONE, { address: 'a/b' })).rejects.toThrow('Needs an address and a folder');
    await expect(invoke(IPC.REPO_CREATE, undefined)).rejects.toThrow('Needs a folder');
    expect(m.appState.rememberProject).not.toHaveBeenCalled();

    newProject.cloneProject.mockResolvedValueOnce({ kind: 'git', path: '/code/b' });
    await invoke(IPC.REPO_CLONE, { address: 'a/b', parent: '/code', name: 'b' });
    expect(m.appState.rememberProject).toHaveBeenLastCalledWith('/code/b');
    newProject.createProject.mockResolvedValueOnce({ kind: 'git', path: '/code/c' });
    // Listed already in other letters: the window gets the path it has there.
    m.appState.rememberProject.mockReturnValueOnce('/Code/c');
    expect(await invoke(IPC.REPO_CREATE, { parent: '/code', name: 'c' })).toEqual({ kind: 'git', path: '/Code/c' });
    expect(newProject.createProject).toHaveBeenCalledWith({ parent: '/code', name: 'c' });
    expect(m.appState.rememberProject).toHaveBeenLastCalledWith('/code/c');
  });

  it('REPO_LEFT_BEHIND and REPO_BRING_OVER take full paths only', async () => {
    movedProject.leftBehind.mockResolvedValue({ from: '/old/api', notes: 1, followUps: 0 });
    expect(await invoke(IPC.REPO_LEFT_BEHIND, '/new/api')).toEqual({ from: '/old/api', notes: 1, followUps: 0 });
    expect(await invoke(IPC.REPO_LEFT_BEHIND, 'api')).toBeNull();
    await invoke(IPC.REPO_BRING_OVER, '/old/api', '/new/api');
    await expect(invoke(IPC.REPO_BRING_OVER, undefined, '/new/api')).rejects.toThrow('two project folders');
    expect(movedProject.bringOver.mock.calls).toEqual([['/old/api', '/new/api']]);
  });

  it("REPO_BRING_OVER tells the window of settings that moved, also when the rest didn't", async () => {
    m.settings.getSettings.mockReturnValue({ projectSettings: { '/old/api': {} } });
    movedProject.bringOver.mockImplementationOnce(async () => {
      m.settings.getSettings.mockReturnValue({ projectSettings: { '/new/api': {} } });
      throw new Error('disk full');
    });
    await expect(invoke(IPC.REPO_BRING_OVER, '/old/api', '/new/api')).rejects.toThrow('disk full');
    expect(sender.send).toHaveBeenCalledWith(IPC.SETTINGS_CHANGED, { projectSettings: { '/new/api': {} } });
    sender.send.mockClear();
    await invoke(IPC.REPO_BRING_OVER, '/old/api', '/new/api');
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('REPO_REMOVE refuses while a thread in another project works in it, naming the thread', async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([]);
    m.worktreeManager.threadsLinking.mockResolvedValue(['Fix login']);
    await expect(invoke(IPC.REPO_REMOVE, '/b')).rejects.toThrow('A thread in another project works in this project: Fix login. Delete it first.');
    expect(m.appState.forgetProject).not.toHaveBeenCalled();
  });

  it('REPO_REMOVE refuses while the project has live conversations', async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([{ id: 's1' }]);
    await expect(invoke(IPC.REPO_REMOVE, '/repo')).rejects.toThrow('active threads');
    expect(m.worktreeManager.cleanupOrphans).not.toHaveBeenCalled();
    expect(m.previewManager.forgetProject).not.toHaveBeenCalled();
  });

  it('REPO_REMOVE clears the project\'s Preview sign-ins, and still forgets it when that fails', async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([]);
    m.projectPath.projectKind.mockResolvedValue('folder');
    m.previewManager.forgetProject.mockRejectedValueOnce(new Error('locked'));
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.previewManager.forgetProject).toHaveBeenCalledWith('/repo');
    expect(m.worktreeManager.forgetDirectThreads).toHaveBeenCalledWith('/repo');
    expect(m.appState.forgetProject).toHaveBeenCalledWith('/repo', { threadsStay: false });
  });

  it('REPO_REMOVE notes that a project whose folder is gone still has threads', async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([]);
    m.projectPath.projectKind.mockResolvedValue('missing');
    m.worktreeManager.listRepos.mockResolvedValue(['/b', '/repo']);
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.appState.forgetProject).toHaveBeenCalledWith('/repo', { threadsStay: true });
    // What it had before the threads in the folder itself went doesn't count.
    expect(m.worktreeManager.forgetDirectThreads.mock.invocationCallOrder[0]).toBeLessThan(m.worktreeManager.listRepos.mock.invocationCallOrder[0]);
  });

  it('REPO_REMOVE deletes the conversations of the threads it drops', async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([]);
    m.projectPath.projectKind.mockResolvedValue('missing');
    const label = { title: 'Fix it', repoPath: '/repo', agent: 'claude-code' };
    m.worktreeManager.threadLabels.mockResolvedValue(new Map([['d1', label], ['w1', { ...label, title: 'Stays' }]]));
    m.worktreeManager.forgetDirectThreads.mockResolvedValue(['d1']);
    m.worktreeManager.listRepos.mockResolvedValue(['/repo']);
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.sessionManager.deleteConversation).toHaveBeenCalledExactlyOnceWith('d1', label);
    // Its other threads come back with the project, so what was made of them stays.
    expect(m.appState.forgetSkillSuggestions).not.toHaveBeenCalled();

    m.worktreeManager.forgetDirectThreads.mockResolvedValue([]);
    m.worktreeManager.listRepos.mockResolvedValue([]);
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.appState.forgetSkillSuggestions).toHaveBeenCalledExactlyOnceWith('/repo');
  });

  it("REPO_REMOVE drops the project's own settings, and tells the window", async () => {
    m.sessionManager.getSessionsByRepo.mockReturnValue([]);
    m.projectPath.projectKind.mockResolvedValue('folder');
    m.settings.forgetProjectSettings.mockReturnValueOnce({ '/b': { baseBranch: 'dev' } });
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.settings.forgetProjectSettings).toHaveBeenCalledWith('/repo');
    expect(sender.send).toHaveBeenCalledWith(IPC.SETTINGS_CHANGED, { projectSettings: { '/b': { baseBranch: 'dev' } } });

    // Kept while the same folder is listed in other letters too.
    m.settings.forgetProjectSettings.mockClear();
    m.appState.forgetProject.mockReturnValueOnce(true);
    await invoke(IPC.REPO_REMOVE, '/repo');
    expect(m.settings.forgetProjectSettings).not.toHaveBeenCalled();

    // Settings that can't be saved don't keep the project.
    m.settings.forgetProjectSettings.mockImplementationOnce(() => { throw new Error('locked'); });
    await expect(invoke(IPC.REPO_REMOVE, '/repo')).resolves.toBeUndefined();
  });
});

// ─── Linking projects part way through ───

describe('MEMORY_CHANGED', () => {
  it("tells every window once for a project's changes close together", () => {
    vi.useFakeTimers();
    try {
      for (const repo of ['/repo', '/repo', '/other', '/repo']) memoryListeners.forEach((l) => l(repo));
      vi.runAllTimers();
      const sent = () => win.webContents.send.mock.calls.filter(([channel]) => channel === IPC.MEMORY_CHANGED).map(([, repo]) => repo);
      expect(sent()).toEqual(['/repo', '/other']);
      memoryListeners.forEach((l) => l('/repo'));
      vi.runAllTimers();
      expect(sent()).toEqual(['/repo', '/other', '/repo']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SESSION_LINK_PROJECT and SESSION_UNLINK_PROJECT', () => {
  const live = { id: 's1', status: 'running' };
  beforeEach(() => {
    m.appState.listProjects.mockReturnValue(['/repo', '/b']);
    m.worktreeManager.listRepos.mockResolvedValue([]);
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.sessionManager.getSession.mockReturnValue(live);
    m.sessionManager.isWorking.mockReturnValue(false);
    m.sessionManager.getSessionAdapter.mockReturnValue({ capabilities: { additionalDirectoryInstructions: true } });
    m.worktreeManager.createLink.mockResolvedValue({ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' });
    m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? { ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }] } : undefined));
    vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
    vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
  });

  it("links a project on the thread's branch, then tells and restarts the agent", async () => {
    const result = await invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b');

    expect(result).toEqual({ link: { repoPath: '/b', path: '/wt/b/s1', branch: 'feat' } });
    expect(m.worktreeManager.createLink).toHaveBeenCalledWith('s1', { repoPath: '/b', branchName: 'feat', baseBranch: 'main', useExisting: false });
    const [id, links, note] = m.sessionManager.setLinked.mock.calls[0];
    expect(id).toBe('s1');
    expect(links).toEqual([{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }]);
    expect(note).toContain('this thread now also works in b, through a git worktree made for it at /wt/b/s1');
  });

  it("sets up the linked worktree's submodules, and says what didn't work", async () => {
    const linkDir = fs.mkdtempSync(path.join(tmp, 'linked-sub-'));
    fs.writeFileSync(path.join(linkDir, '.gitmodules'), '[submodule "lib"]\n');
    m.worktreeManager.createLink.mockResolvedValue({ repoPath: '/b', path: linkDir, branch: 'feat' });
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'all' });
    vi.mocked(readSubmoduleConfig).mockResolvedValue({ active: [], sshCommand: false });
    vi.mocked(initSubmodules).mockRejectedValueOnce(new Error('could not read Username'));

    const result = await invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b');

    expect(initSubmodules).toHaveBeenCalledWith(linkDir, expect.arrayContaining(['submodule', 'update']), expect.anything(), expect.anything());
    expect(result.warning).toContain("Not all of b's submodules could be set up");
    expect(m.sessionManager.setLinked).toHaveBeenCalled();
  });

  it("says a linked project's post-checkout hook failed, along with its other problems", async () => {
    const linkDir = fs.mkdtempSync(path.join(tmp, 'linked-hook-'));
    fs.writeFileSync(path.join(linkDir, '.gitmodules'), '[submodule "lib"]\n');
    m.worktreeManager.createLink.mockResolvedValue({ repoPath: '/b', path: linkDir, branch: 'feat', hookError: 'git-lfs was not found' });
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'all' });
    vi.mocked(readSubmoduleConfig).mockResolvedValue({ active: [], sshCommand: false });
    vi.mocked(initSubmodules).mockRejectedValueOnce(new Error('could not read Username'));

    const result = await invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b');

    expect(result.link).toEqual({ repoPath: '/b', path: linkDir, branch: 'feat' });
    expect(result.warning).toContain("b's post-checkout hook failed, so its worktree may not be fully set up:\ngit-lfs was not found\n\nNot all of b's submodules");
    expect(m.sessionManager.setLinked).toHaveBeenCalledWith('s1', expect.anything(), expect.stringContaining('git-lfs was not found'));
  });

  it('refuses mid-turn, for a thread not open, in the project folder, or for its own project', async () => {
    m.sessionManager.isWorking.mockReturnValueOnce(true);
    await expect(invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b')).rejects.toThrow('once the agent finishes');
    m.sessionManager.getSession.mockReturnValueOnce({ id: 's1', status: 'stopped' });
    await expect(invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b')).rejects.toThrow('Open the thread first');
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValueOnce({ ...wtInfo(), direct: true });
    await expect(invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b')).rejects.toThrow('needs this thread in its own worktree');
    await expect(invoke(IPC.SESSION_LINK_PROJECT, 's1', '/repo')).rejects.toThrow("can't link its own project");
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValueOnce({ ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }] });
    await expect(invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b')).rejects.toThrow('This thread already works in b.');
    expect(m.worktreeManager.createLink).not.toHaveBeenCalled();
    expect(m.sessionManager.setLinked).not.toHaveBeenCalled();
  });

  it('unlinks a project with the agent stopped, deleting its branch when asked, and tells the agent', async () => {
    m.worktreeManager.unlinkProject.mockResolvedValue({ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' });
    m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? wtInfo() : undefined));
    let left: { linked: unknown[]; note: string } | undefined;
    m.sessionManager.unlinkStopped.mockImplementation(async (_id: string, remove: () => Promise<{ linked: unknown[]; note: string }>) => { left = await remove(); });

    await invoke(IPC.SESSION_UNLINK_PROJECT, 's1', '/b', true);

    expect(m.sessionManager.unlinkStopped).toHaveBeenCalledWith('s1', expect.any(Function));
    expect(m.worktreeManager.unlinkProject).toHaveBeenCalledWith('s1', '/b', true);
    expect(left?.linked).toEqual([]);
    expect(left?.note).toContain('this thread no longer works in b. Its worktree at /wt/b/s1 was removed');
  });

  it("passes on why the worktree couldn't be removed", async () => {
    m.worktreeManager.unlinkProject.mockRejectedValue(new Error('Files in the worktree of b are still in use'));
    m.sessionManager.unlinkStopped.mockImplementation(async (_id: string, remove: () => Promise<unknown>) => { await remove(); });
    await expect(invoke(IPC.SESSION_UNLINK_PROJECT, 's1', '/b', false)).rejects.toThrow('still in use');
  });

  it('links on the new branch name when the thread was renamed during the checks', async () => {
    const { ThreadBranchMovedError } = await import('./worktree-manager.js');
    m.worktreeManager.createLink
      .mockRejectedValueOnce(new ThreadBranchMovedError('fix-login'))
      .mockResolvedValueOnce({ repoPath: '/b', path: '/wt/b/s1', branch: 'fix-login' });

    await invoke(IPC.SESSION_LINK_PROJECT, 's1', '/b');

    expect(m.worktreeManager.createLink).toHaveBeenCalledTimes(2);
    expect(m.worktreeManager.createLink).toHaveBeenLastCalledWith('s1', expect.objectContaining({ branchName: 'fix-login' }));
    expect(m.sessionManager.setLinked).toHaveBeenCalled();
  });
});

// ─── Creating a conversation ───

describe('AGENT_LIST_ADAPTERS', () => {
  it('lists other Claude accounts after the Claude agent, and marks ones taken out of Settings', async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {} };
    const gemini = { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} };
    const account = (slug: string) => ({ id: `claude-account-${slug}`, displayName: slug, capabilities: {}, account: { name: slug, configDir: `/h/.claude-${slug}` } });
    // Added after launch: the registry lists it last.
    m.adapterRegistry.list.mockReturnValue([claude, account('work'), gemini, account('client'), account('old')]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    m.settings.getSettings.mockReturnValueOnce({ claudeAccounts: [{ id: 'work', name: 'work', configDir: '' }, { id: 'client', name: 'client', configDir: '' }] });
    const list = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(list.map((a: { id: string; account?: { removed?: boolean } }) => [a.id, !!a.account?.removed]))
      .toEqual([['claude-code', false], ['claude-account-work', false], ['claude-account-client', false], ['claude-account-old', true], ['gemini-cli', false]]);
    expect(list[1].account).toEqual({ name: 'work', configDir: '/h/.claude-work' });
  });

  it("says which agents Grove asks for before they load a project's settings", async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, projectRuns: vi.fn() };
    const gemini = { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} };
    m.adapterRegistry.list.mockReturnValue([claude, gemini]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    const list = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(list.map((a: { capabilities: Record<string, boolean> }) => a.capabilities.asksProjectSettings)).toEqual([true, false]);
  });

  it('marks an alpha agent, and only that one', async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {} };
    const opencode = { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' };
    m.adapterRegistry.list.mockReturnValue([claude, opencode]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    const list = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(list.map((a: { id: string; stage?: string; isDefault: boolean }) => [a.id, a.stage ?? null, a.isDefault]))
      .toEqual([['claude-code', null, true], ['opencode', 'alpha', false]]);
  });

  it("marks the built-in default even when the user picked another, which the renderer applies itself", async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {} };
    const gemini = { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} };
    m.adapterRegistry.list.mockReturnValue([claude, gemini]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    m.adapterRegistry.getDefault.mockReturnValue(gemini);
    const list = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(list.map((a: { id: string; isDefault: boolean }) => [a.id, a.isDefault]))
      .toEqual([['claude-code', true], ['gemini-cli', false]]);
  });

  it('names an agent\'s background model only when it is one of its models (namedBackgroundModel)', async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, backgroundModel: 'haiku' };
    m.adapterRegistry.list.mockReturnValue([claude]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    vi.mocked(namedBackgroundModel).mockReturnValueOnce(undefined);
    const [unnamed] = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(unnamed).not.toHaveProperty('backgroundModel');
    // It has one all the same, just not a name to show.
    expect(unnamed).not.toHaveProperty('noCheapModel');
    vi.mocked(namedBackgroundModel).mockReturnValueOnce('claude-haiku-4-5-20251001');
    expect((await invoke(IPC.AGENT_LIST_ADAPTERS))[0].backgroundModel).toBe('claude-haiku-4-5-20251001');
  });

  it('says which agents have no cheap model of their own for background jobs', async () => {
    const claude = { id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, backgroundModel: 'haiku' };
    m.adapterRegistry.list.mockReturnValue([claude, { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} }]);
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(claude);
    const list: { noCheapModel?: boolean }[] = await invoke(IPC.AGENT_LIST_ADAPTERS);
    expect(list.map((a) => a.noCheapModel)).toEqual([undefined, true]);
  });
});

describe('SESSION_CREATE', () => {
  const create = (opts: Record<string, unknown> = {}) =>
    invoke(IPC.SESSION_CREATE, { repoPath: '/repo', branchName: '', ...opts }) as ReturnType<GroveBenchAPI['createSession']>;

  it('refuses an invalid or taken branch name before any setup starts', async () => {
    vi.mocked(git.validateBranchName).mockResolvedValueOnce(false);
    await expect(create({ branchName: 'bad..name' })).rejects.toThrow('Invalid branch name');

    vi.mocked(git.branchExists).mockResolvedValueOnce(true);
    await expect(create({ branchName: 'feat' })).rejects.toThrow('already exists');

    vi.mocked(git.branchExistsAnywhere).mockResolvedValueOnce(false);
    m.worktreeManager.fetchBranch.mockResolvedValueOnce("couldn't find remote ref");
    await expect(create({ branchName: 'gone', useExisting: true })).rejects.toThrow('does not exist');

    expect(m.worktreeManager.create).not.toHaveBeenCalled();
    // Each was tracked as setting up only while its checks ran: all settled,
    // so a close or delete waiting on one goes on.
    expect(m.sessionManager.trackPendingSetup).toHaveBeenCalledTimes(3);
    await Promise.all(m.sessionManager.trackPendingSetup.mock.calls.map(([, promise]) => promise));
  });

  it('makes nothing for a thread deleted while its checks run', async () => {
    let checked!: (exists: boolean) => void;
    vi.mocked(git.branchExists).mockReturnValueOnce(new Promise((r) => { checked = r; }));
    const created = create({ id: 'abc12345', branchName: 'feat' });
    await vi.waitFor(() => expect(m.sessionManager.trackPendingSetup).toHaveBeenCalled());
    const checks = lastSetup();
    expect(checks.id).toBe('abc12345');
    // What deleting the thread does (sessionManager.destroySession).
    checks.abort!.abort();
    checked(false);
    await expect(created).rejects.toThrow();
    await checks.promise;
    expect(m.worktreeManager.create).not.toHaveBeenCalled();

    // A direct thread stops before it is registered.
    let headRead!: (out: string) => void;
    vi.mocked(git.currentBranch).mockReturnValueOnce(new Promise((r) => { headRead = r; }));
    const direct = create({ id: 'def67890', direct: true });
    await vi.waitFor(() => expect(lastSetup().id).toBe('def67890'));
    lastSetup().abort!.abort();
    headRead('main');
    await expect(direct).rejects.toThrow();
    expect(m.worktreeManager.registerDirect).not.toHaveBeenCalled();
  });

  it('names the picked agent for a worktree conversation before its setup finishes', async () => {
    const result = await create({ adapterType: 'gemini-cli' });
    expect(result.agentType).toBe('gemini-cli');
    await lastSetup().promise;
    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ adapterType: 'gemini-cli' }));
  });

  it('lists a thread while it is set up, for a window that was reloaded', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true, branchNamingRule: '' });
    m.sessionManager.listSessions.mockReturnValue([]);
    let made!: () => void;
    m.worktreeManager.create.mockImplementationOnce((c: { id: string; branchName: string }) => new Promise((r) => {
      made = () => r({ id: c.id, path: wt, branch: c.branchName, repoPath: '/repo', createdAt: 0 });
    }));
    let installed!: () => void;
    vi.mocked(installDependencies).mockReturnValueOnce(new Promise<void>((r) => { installed = r; }));
    fs.writeFileSync(path.join(wt, 'package.json'), '{}');
    try {
      const { id } = await create({ branchName: 'feat-x' });
      const listed = () => invoke(IPC.SESSION_LIST) as Promise<SessionInfo[]>;
      expect(await listed()).toMatchObject([{ id, branch: 'feat-x', repoPath: '/repo', status: 'starting', agentType: 'claude-code', settingUp: true }]);
      made();
      await vi.waitFor(() => expect(installDependencies).toHaveBeenCalled());
      expect(await listed()).toMatchObject([{ id, status: 'installing' }]);
      installed();
      await lastSetup().promise;
      expect(await listed()).toEqual([]);
    } finally {
      fs.rmSync(path.join(wt, 'package.json'));
    }
  });

  it('lists a thread whose checks run, and says whether it is there once they are done', async () => {
    m.sessionManager.listSessions.mockReturnValue([]);
    m.sessionManager.getSession.mockReturnValue(undefined);
    m.sessionManager.hasPendingSetup.mockReturnValue(false);
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(undefined);
    const listed = () => invoke(IPC.SESSION_LIST) as Promise<SessionInfo[]>;
    for (const direct of [false, true]) {
      let fail!: (e: Error) => void;
      vi.mocked(direct ? git.currentBranch : git.branchExists).mockReturnValueOnce(new Promise<never>((_, reject) => { fail = reject; }));
      const created = create({ id: 'abc12345', ...(direct ? { direct: true } : { branchName: 'feat' }) });
      expect(await listed()).toMatchObject([{ id: 'abc12345', branch: direct ? '' : 'feat', repoPath: '/repo', status: 'starting', settingUp: true, ...(direct ? { direct: true } : {}) }]);
      // Live already, it isn't listed twice.
      m.sessionManager.listSessions.mockReturnValueOnce([{ id: 'abc12345', status: 'starting' }]);
      expect(await listed()).toHaveLength(1);

      const exists = vi.fn();
      const asked = invoke(IPC.SESSION_EXISTS, 'abc12345').then(exists);
      await flush();
      expect(exists).not.toHaveBeenCalled();
      fail(new Error('No'));
      await expect(created).rejects.toThrow('No');
      await asked;
      expect(exists).toHaveBeenCalledExactlyOnceWith(false);
      expect(await listed()).toEqual([]);
    }
  });

  describe('opening a branch that is checked out already', () => {
    it('refuses the project folder\'s branch before any setup starts, naming Project folder', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map([['main', '/repo']]));
      await expect(create({ branchName: 'main', useExisting: true }))
        .rejects.toThrow('main is checked out in the project folder. Pick Project folder to work there, or pick another branch.');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
    });

    it('refuses a branch another checkout has, saying where', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map([['hotfix', '/elsewhere']]));
      await expect(create({ branchName: 'hotfix', useExisting: true }))
        .rejects.toThrow('hotfix is checked out at /elsewhere. A branch can only be checked out in one place');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
    });

    it('fetches a branch that was pushed since the last fetch, and passes on what its copy lacks', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValueOnce(false).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map());
      m.worktreeManager.create.mockImplementationOnce(async (c: { id: string; branchName: string }) => ({ id: c.id, path: wt, branch: c.branchName, repoPath: '/repo', createdAt: 0, notice: 'Your copy is behind.' }));
      await create({ branchName: 'pr', useExisting: true });
      await lastSetup().promise;
      expect(m.worktreeManager.fetchBranch).toHaveBeenCalledWith('/repo', 'pr');
      const sent = vi.mocked(BrowserWindow.fromWebContents).mock.results.at(-1)?.value?.webContents.send.mock.calls ?? [];
      expect(JSON.stringify(sent)).toContain('Your copy is behind.');
    });

    it('opens a branch nothing has checked out', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map([['main', '/repo']]));
      const result = await create({ branchName: 'feat/free', useExisting: true });
      await lastSetup().promise;
      expect(result.branch).toBe('feat/free');
      expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ branchName: 'feat/free', useExisting: true }));
    });
  });

  describe('working in other projects too (linkedRepos)', () => {
    beforeEach(() => {
      m.appState.listProjects.mockReturnValue(['/repo', '/b', '/notes']);
      m.worktreeManager.listRepos.mockResolvedValue([]);
      // As the real one: the thread's info gains the link.
      let created: { linked?: unknown[] } = {};
      m.worktreeManager.createLink.mockImplementation(async (id: string, c: { repoPath: string; branchName: string }) => {
        const link = { repoPath: c.repoPath, path: `/wt/b/${id}`, branch: c.branchName };
        created.linked = [link];
        return link;
      });
      m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => {
        created = { id: c.id, path: wt, branch: c.branchName, repoPath: '/repo', createdAt: 0 } as typeof created;
        return created;
      });
    });

    it("makes a worktree of each on the thread's branch, new from its default branch, and gives the agent them", async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      vi.mocked(git.getDefaultBranch).mockResolvedValue('develop');
      await create({ id: 'abc12345', branchName: 'feat', linkedRepos: ['/b', '/repo', '/b'] });
      await lastSetup().promise;

      expect(m.worktreeManager.createLink).toHaveBeenCalledTimes(1);
      expect(m.worktreeManager.createLink).toHaveBeenCalledWith('abc12345', { repoPath: '/b', branchName: 'feat', baseBranch: 'develop', useExisting: false });
      expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
        linked: [{ repoPath: '/b', path: '/wt/b/abc12345', branch: 'feat' }],
      }));
    });

    it('starts a linked project from the base branch set for it', async () => {
      m.settings.getSettings.mockReturnValue({ projectSettings: { '/b': { baseBranch: 'next' } } });
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      vi.mocked(git.getDefaultBranch).mockResolvedValue('develop');
      await create({ id: 'abc12345', branchName: 'feat', linkedRepos: ['/b'] });
      await lastSetup().promise;
      expect(m.worktreeManager.createLink).toHaveBeenCalledWith('abc12345', expect.objectContaining({ baseBranch: 'next' }));
    });

    it('continues the branch where the other project has it and nothing has it checked out', async () => {
      vi.mocked(git.branchExistsAnywhere).mockImplementation(async (cwd: string) => cwd === '/b');
      vi.mocked(git.worktreeBranches).mockResolvedValue(new Map([['main', '/b']]));
      await create({ id: 'abc12345', branchName: 'feat', linkedRepos: ['/b'] });
      await lastSetup().promise;
      expect(m.worktreeManager.createLink).toHaveBeenCalledWith('abc12345', { repoPath: '/b', branchName: 'feat', useExisting: true });
    });

    it('refuses, before any setup, a branch checked out in the other project', async () => {
      vi.mocked(git.branchExistsAnywhere).mockImplementation(async (cwd: string) => cwd === '/b');
      vi.mocked(git.worktreeBranches).mockResolvedValue(new Map([['feat', '/b']]));
      await expect(create({ branchName: 'feat', linkedRepos: ['/b'] })).rejects.toThrow('feat is checked out at /b in b.');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
    });

    it('refuses, before any setup, a name the other project can\'t have', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      vi.mocked(checkLinkedBranch).mockRejectedValueOnce(new Error('b has a tag "feat"'));
      await expect(create({ branchName: 'feat', linkedRepos: ['/b'] })).rejects.toThrow('b has a tag "feat"');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
    });

    it("refuses a folder that isn't an added git project, and a thread in the project folder", async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      await expect(create({ branchName: 'feat', linkedRepos: ['/elsewhere'] })).rejects.toThrow("elsewhere isn't one of your projects");
      m.projectPath.projectKind.mockImplementation(async (p: string) => (p === '/notes' ? 'folder' : 'git'));
      await expect(create({ branchName: 'feat', linkedRepos: ['/notes'] })).rejects.toThrow("notes isn't a git repository");
      await expect(create({ direct: true, linkedRepos: ['/b'] })).rejects.toThrow('needs this thread in its own worktree');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
      expect(m.worktreeManager.registerDirect).not.toHaveBeenCalled();
    });

    it('names the projects a quit left it without', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      m.appState.listProjects.mockReturnValue(['/repo', '/b', '/c']);
      const make = m.worktreeManager.createLink.getMockImplementation()!;
      m.worktreeManager.createLink.mockImplementationOnce(async (...args: unknown[]) => {
        lastSetup().abort!.abort(SETUP_QUIT);
        return make(...args);
      });
      await create({ id: 'abc12345', branchName: 'feat', linkedRepos: ['/b', '/c'] });
      await lastSetup().promise;
      expect(m.worktreeManager.createLink).toHaveBeenCalledTimes(1);
      expect(m.sessionManager.noteSetupCutOff).toHaveBeenCalledWith('abc12345', ['c']);
    });

    it('starts the thread without a project it could not link, and says why', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
      m.worktreeManager.createLink.mockRejectedValueOnce(new Error('disk full'));
      await create({ id: 'abc12345', branchName: 'feat', linkedRepos: ['/b'] });
      await lastSetup().promise;
      expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ linked: [] }));
      const sent = vi.mocked(BrowserWindow.fromWebContents).mock.results.at(-1)?.value?.webContents.send.mock.calls ?? [];
      expect(JSON.stringify(sent)).toContain("Couldn't make a worktree of b, so this thread works without it: disk full");
    });
  });

  describe('joining a group on its branch (continueBranch)', () => {
    it('continues the branch when the project has it and nothing has it checked out', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map([['main', '/repo']]));
      const result = await create({ branchName: 'feat/billing', continueBranch: true });
      await lastSetup().promise;

      expect(result.branch).toBe('feat/billing');
      expect(git.branchExists).not.toHaveBeenCalled();
      expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ branchName: 'feat/billing', useExisting: true }));
    });

    it('refuses a branch another checkout has, before any setup starts', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValue(true);
      vi.mocked(git.worktreeBranches).mockResolvedValueOnce(new Map([['feat/billing', '/repo']]));
      await expect(create({ branchName: 'feat/billing', continueBranch: true }))
        .rejects.toThrow('Branch "feat/billing" is already checked out at /repo');
      expect(m.worktreeManager.create).not.toHaveBeenCalled();
    });

    it('creates the branch when the project doesn\'t have it', async () => {
      vi.mocked(git.branchExistsAnywhere).mockResolvedValueOnce(false);
      await create({ branchName: 'feat/billing', continueBranch: true });
      await lastSetup().promise;
      expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ branchName: 'feat/billing', useExisting: false }));
    });

    it('still refuses an existing name without it', async () => {
      vi.mocked(git.branchExists).mockResolvedValueOnce(true);
      await expect(create({ branchName: 'feat/billing' })).rejects.toThrow('already exists');
    });
  });

  it('returns at once and sets up in the background: worktree, copied files, agent', async () => {
    const result = await create({
      permissionMode: 'not-a-mode', model: '', controls: { effort: 'high', permissionMode: 'x', count: 3 },
    });
    // No name given: a placeholder branch, renamed after the first turn.
    // No agent given: the default one, named so the renderer files it there.
    expect(result).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}$/), branch: `grove/${result.id}`, agentType: 'claude-code' });

    const setup = lastSetup();
    expect(setup.id).toBe(result.id);
    expect(setup.abort).toBeInstanceOf(AbortController);
    await setup.promise;

    expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({
      repoPath: '/repo', branchName: `grove/${result.id}`, id: result.id,
    }));
    expect(m.worktreeManager.copyConfigFiles).toHaveBeenCalledWith('/repo', wt);
    // Unknown modes, empty models and non-string controls are dropped.
    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      id: result.id, cwd: wt, repoPath: '/repo', window: win,
      permissionMode: undefined, model: undefined, controls: { effort: 'high' },
    }));
    expect(tabEvents(result.id).map((e) => (e as { message?: string }).message)).toEqual([
      'Creating worktree…', 'Starting agent…',
    ]);
    expect(m.sessionManager.tellWithFirstMessage).not.toHaveBeenCalled();
  });

  it('installs dependencies only when enabled and the project has a package.json', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    await create();
    await lastSetup().promise;
    expect(installDependencies).not.toHaveBeenCalled();

    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    const { id } = await create();
    const setup = lastSetup();
    await setup.promise;

    expect(detectPackageManager).toHaveBeenCalledWith(withPkg);
    expect(installDependencies).toHaveBeenCalledWith(withPkg, 'npm', setup.abort!.signal);
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.SESSION_STATUS, id, 'installing');
  });

  it("installs with the project's own package manager, and names it when the install fails", async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    vi.mocked(detectPackageManager).mockResolvedValue('pnpm');
    vi.mocked(installDependencies).mockRejectedValue(Object.assign(new Error('failed'), { stderr: 'ERR_PNPM_FETCH_404' }));

    const { id } = await create();
    const setup = lastSetup();
    await setup.promise;

    expect(installDependencies).toHaveBeenCalledWith(withPkg, 'pnpm', setup.abort!.signal);
    expect(tabEvents(id)).toContainEqual({ type: 'status', level: 'warning', message: 'pnpm install failed:\nERR_PNPM_FETCH_404' });
  });

  /** New worktrees made in a folder of their own, holding `files`. */
  function worktreeWith(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(tmp, 'wt-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: dir, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    return dir;
  }

  it('sets up the submodules of a project that has them, before copying files in and installing its dependencies', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true, submoduleSetup: 'all' });
    const dir = worktreeWith({ '.gitmodules': '[submodule "lib"]\n', 'package.json': '{}' });
    const order: string[] = [];
    vi.mocked(readSubmoduleConfig).mockResolvedValue({ active: [], sshCommand: false });
    vi.mocked(initSubmodules).mockImplementation(async () => { order.push('submodules'); });
    m.worktreeManager.copyConfigFiles.mockImplementation(async () => { order.push('copy'); return 1; });
    vi.mocked(installDependencies).mockImplementation(async () => { order.push('install'); });
    vi.mocked(detectPackageManager).mockResolvedValue('npm');

    const { id } = await create();
    const setup = lastSetup();
    await setup.promise;

    expect(initSubmodules).toHaveBeenCalledWith(
      dir,
      ['-c', 'submodule.active=.', 'submodule', 'update', '--progress', '--recursive'],
      expect.objectContaining({ GIT_TERMINAL_PROMPT: '0' }),
      setup.abort!.signal,
    );
    expect(order).toEqual(['submodules', 'copy', 'install']);
    expect(tabEvents(id).map((e) => (e as { message?: string }).message)).toContain('Setting up submodules…');
  });

  it("runs each project's setup command once its dependencies are in, and starts the thread when one fails", async () => {
    m.settings.getSettings.mockReturnValue({
      autoInstallDeps: true,
      projectSettings: { '/repo': { setupCommand: 'npm run build' }, '/b': { setupCommand: 'make' } },
    });
    const dir = worktreeWith({ 'package.json': '{}' });
    m.appState.listProjects.mockReturnValue(['/repo', '/b']);
    m.worktreeManager.listRepos.mockResolvedValue([]);
    m.worktreeManager.createLink.mockResolvedValue({ repoPath: '/b', path: '/wt/b', branch: 'feat' });
    vi.mocked(git.branchExistsAnywhere).mockResolvedValue(false);
    const order: string[] = [];
    vi.mocked(detectPackageManager).mockResolvedValue('npm');
    vi.mocked(installDependencies).mockImplementation(async () => { order.push('install'); });
    vi.mocked(runSetupCommand).mockImplementation(async (command) => {
      order.push(command);
      if (command === 'make') throw new Error('failed with exit code 2, so it is not set up.');
      return { leftRunning: true };
    });

    const { id } = await create({ linkedRepos: ['/b'] });
    const setup = lastSetup();
    await setup.promise;

    expect(order).toEqual(['install', 'npm run build', 'make']);
    expect(runSetupCommand).toHaveBeenCalledWith('npm run build', dir, setup.abort!.signal, setup.close!.signal);
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.SESSION_STATUS, id, 'installing');
    const messages = tabEvents(id).map((e) => (e as { message?: string }).message);
    expect(messages).toEqual(expect.arrayContaining(['Running the setup command…', "Running b's setup command…"]));
    // Warnings: an error would end the setup for the window, with the rest still to run.
    expect(tabEvents(id).filter((e) => e.type !== 'status' || e.level)).toEqual([
      { type: 'status', level: 'warning', message: expect.stringMatching(/^The setup command left a program running/) },
      { type: 'status', level: 'warning', message: "b's setup command failed with exit code 2, so it is not set up." },
    ]);
    expect(m.sessionManager.createSession).toHaveBeenCalled();
    // The agent reads both ahead of its first message.
    const [told] = m.sessionManager.tellWithFirstMessage.mock.calls;
    expect(told).toEqual([id, expect.stringMatching(/^Note from Grove Bench: .*left a program running.*b's setup command failed with exit code 2/s)]);
    expect(m.sessionManager.tellWithFirstMessage.mock.invocationCallOrder[0]).toBeLessThan(m.sessionManager.createSession.mock.invocationCallOrder[0]);
    // Noted from the moment there is a worktree until the end, for a crash.
    expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ settingUp: ['', '/b'] }));
    expect(m.worktreeManager.saveSettingUp.mock.calls).toEqual([[id, ['', '/b'], false]]);
  });

  it('tells the agent how a long failure begins and ends, not all of it', async () => {
    m.settings.getSettings.mockReturnValue({ projectSettings: { '/repo': { setupCommand: 'make' } } });
    vi.mocked(runSetupCommand).mockRejectedValueOnce(new Error(`failed with exit code 2:\n${'x'.repeat(9_000)}\nno rule for target`));
    await create();
    await lastSetup().promise;
    const note = m.sessionManager.tellWithFirstMessage.mock.calls[0][1] as string;
    expect(note).toMatch(/The setup command failed with exit code 2:.*\[…\].*no rule for target\n/s);
    expect(note.length).toBeLessThan(4_500);
  });

  it('starts no agent when the thread is deleted during the setup command', async () => {
    m.settings.getSettings.mockReturnValue({ projectSettings: { '/repo': { setupCommand: 'make' } } });
    vi.mocked(runSetupCommand).mockImplementationOnce((_command, _dir, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error));
    }));
    await create();
    const setup = lastSetup();
    await vi.waitFor(() => expect(runSetupCommand).toHaveBeenCalled());
    setup.abort!.abort();
    await setup.promise;
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
  });

  it("leaves submodules alone for a project without them, when turned off, and by default", async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'all' });
    worktreeWith({});
    await create();
    await lastSetup().promise;

    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'off' });
    worktreeWith({ '.gitmodules': '[submodule "lib"]\n' });
    await create();
    await lastSetup().promise;

    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false });
    worktreeWith({ '.gitmodules': '[submodule "lib"]\n' });
    await create();
    await lastSetup().promise;

    expect(initSubmodules).not.toHaveBeenCalled();
  });

  it("checks out the top level only when set to, keeping to the project's submodule.active", async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'top' });
    vi.mocked(readSubmoduleConfig).mockResolvedValue({ active: ['libs/a'], sshCommand: false });
    const dir = worktreeWith({ '.gitmodules': '[submodule "lib"]\n' });
    await create();
    await lastSetup().promise;

    expect(initSubmodules).toHaveBeenCalledWith(dir, ['-c', 'submodule.active=.', 'submodule', 'update', '--progress', '--', 'libs/a'], expect.anything(), expect.anything());
  });

  it('reports a failed submodule setup, with what to run, and still starts the agent', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: false, submoduleSetup: 'all' });
    vi.mocked(readSubmoduleConfig).mockResolvedValue({ active: [], sshCommand: false });
    worktreeWith({ '.gitmodules': '[submodule "lib"]\n' });
    vi.mocked(initSubmodules).mockRejectedValueOnce(new Error("fatal: repository 'https://example.com/lib.git/' not found"));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id)).toContainEqual({
      type: 'status',
      level: 'warning',
      message: "Not all of the project's submodules could be set up, so some of their folders may be empty in this thread:\nfatal: repository 'https://example.com/lib.git/' not found\n\nOnce that's sorted, run this in the Terminal tab:\ngit -c submodule.active=. submodule update --progress --recursive",
    });
    expect(m.sessionManager.createSession).toHaveBeenCalled();
  });

  it('reports a failed post-checkout hook and still starts the agent', async () => {
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: tmp, branch: c.branchName, repoPath: '/repo', createdAt: 0, hookError: 'git-lfs was not found',
    }));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id)).toContainEqual({
      type: 'status',
      level: 'warning',
      message: "The project's post-checkout hook failed, so this thread's worktree may not be fully set up:\ngit-lfs was not found",
    });
    expect(m.sessionManager.createSession).toHaveBeenCalled();
  });

  it('reports a failed install and still starts the agent', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    vi.mocked(installDependencies).mockRejectedValue(Object.assign(new Error('failed'), { stderr: 'npm ERR! 404' }));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id)).toContainEqual({ type: 'status', level: 'warning', message: 'npm install failed:\nnpm ERR! 404' });
    expect(m.sessionManager.createSession).toHaveBeenCalled();
  });

  it("skips the install quietly when npm isn't installed, and still starts the agent", async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    // As installDependencies rejects on Windows too, where cmd.exe said npm
    // "is not recognized" (deps-install.test.ts).
    vi.mocked(installDependencies).mockRejectedValue(Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT', syscall: 'spawn npm' }));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id).some((e) => e.type === 'error')).toBe(false);
    expect(m.sessionManager.createSession).toHaveBeenCalled();
  });

  it("says so when the project's own package manager isn't installed, and still starts the agent", async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    vi.mocked(detectPackageManager).mockResolvedValue('pnpm');
    vi.mocked(installDependencies).mockRejectedValue(Object.assign(new Error('spawn pnpm ENOENT'), { code: 'ENOENT', syscall: 'spawn pnpm' }));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id)).toContainEqual({
      type: 'status',
      level: 'warning',
      message: "This project uses pnpm, which isn't installed or isn't on PATH, so the worktree's dependencies weren't installed.",
    });
    expect(m.sessionManager.createSession).toHaveBeenCalled();
  });

  it('tells the tab when setup fails', async () => {
    m.worktreeManager.create.mockRejectedValue(new Error('worktree add failed'));

    const { id } = await create();
    await lastSetup().promise;

    expect(tabEvents(id)).toContainEqual({ type: 'error', message: 'worktree add failed' });
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.SESSION_STATUS, id, 'error');
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
  });

  it('stops quietly when the conversation is deleted during setup', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    // An install that runs until it is aborted.
    vi.mocked(installDependencies).mockImplementation((_cwd, _manager, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error));
    }));

    const { id } = await create();
    const setup = lastSetup();
    await vi.waitFor(() => expect(installDependencies).toHaveBeenCalled());
    setup.abort!.abort();
    await setup.promise;

    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
    expect(tabEvents(id).some((e) => e.type === 'error')).toBe(false);
    expect(win.webContents.send).not.toHaveBeenCalledWith(IPC.SESSION_STATUS, id, 'error');
  });

  describe('while Grove Bench is closing', () => {
    it('makes the worktree, but installs nothing and starts no agent', async () => {
      m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
      let checked!: (exists: boolean) => void;
      vi.mocked(git.branchExists).mockReturnValueOnce(new Promise((r) => { checked = r; }));
      const created = create({ id: 'abc12345', branchName: 'feat' });
      await vi.waitFor(() => expect(m.sessionManager.trackPendingSetup).toHaveBeenCalled());
      // What quitting does (sessionManager.closeAll), to one step after another.
      lastSetup().abort!.abort(SETUP_QUIT);
      checked(false);
      expect(await created).toMatchObject({ id: 'abc12345', branch: 'feat' });
      const setup = lastSetup();
      setup.abort!.abort(SETUP_QUIT);
      await setup.promise;

      expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ id: 'abc12345' }));
      expect(installDependencies).not.toHaveBeenCalled();
      expect(m.sessionManager.createSession).not.toHaveBeenCalled();
      expect(m.sessionManager.noteSetupCutOff).toHaveBeenCalledWith('abc12345', []);
      expect(tabEvents('abc12345').some((e) => e.type === 'error')).toBe(false);
    });

    it('keeps a thread in the project folder whose agent it no longer starts', async () => {
      vi.mocked(git.git).mockResolvedValue('main\n');
      m.worktreeManager.registerDirect.mockResolvedValue({ id: 'd1', branch: 'main', path: '/repo' });
      m.sessionManager.createSession.mockRejectedValueOnce(SETUP_QUIT);
      expect(await create({ direct: true, adapterType: 'gemini-cli' })).toEqual({ id: 'd1', branch: 'main', agentType: 'gemini-cli' });
    });
  });

  it('direct mode runs on the checkout\'s current branch', async () => {
    // Not the default branch ('main'), so using that instead would fail.
    vi.mocked(git.currentBranch).mockResolvedValueOnce('feature/x');
    m.worktreeManager.registerDirect.mockResolvedValue({ id: 'd1', branch: 'feature/x', path: '/repo' });

    expect(await create({ direct: true })).toEqual({ id: 'd1', branch: 'feature/x', agentType: 'claude' });
    expect(m.worktreeManager.registerDirect).toHaveBeenCalledWith('/repo', 'feature/x', { noGit: false, id: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1', cwd: '/repo' }));
  });

  it('sets up under the id the renderer picked, which its row already has', async () => {
    const result = await create({ id: 'abc12345' });
    expect(result).toMatchObject({ id: 'abc12345', branch: 'grove/abc12345' });
    await lastSetup().promise;
    expect(m.worktreeManager.create).toHaveBeenCalledWith(expect.objectContaining({ id: 'abc12345' }));

    vi.mocked(git.git).mockResolvedValue('main\n');
    m.worktreeManager.registerDirect.mockImplementation(async (_repo: string, branch: string, o: { id: string }) => ({ id: o.id, branch, path: '/repo' }));
    expect(await create({ id: 'def67890', direct: true })).toMatchObject({ id: 'def67890' });
  });

  it('refuses a malformed id, or one in use, before any setup starts', async () => {
    // The id names the worktree folder and the event log.
    await expect(create({ id: '../../x' })).rejects.toThrow('not valid');
    // Being set up already: refused before it is tracked again.
    m.sessionManager.hasPendingSetup.mockReturnValueOnce(true);
    await expect(create({ id: 'abc12345', direct: true })).rejects.toThrow('already in use');
    expect(m.sessionManager.trackPendingSetup).not.toHaveBeenCalled();
    // A stopped thread's id, found in the manifest.
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValueOnce(wtInfo());
    await expect(create({ id: 'abc12345' })).rejects.toThrow('already in use');
    await lastSetup().promise;

    expect(m.worktreeManager.create).not.toHaveBeenCalled();
    expect(m.worktreeManager.registerDirect).not.toHaveBeenCalled();
  });
});

// ─── Resume, close, destroy ───

describe('conversation lifecycle', () => {
  it('SESSION_EXISTS knows a live thread, one being set up and a stopped one, and says no only when sure', async () => {
    m.sessionManager.getSession.mockReturnValue(undefined);
    m.sessionManager.hasPendingSetup.mockReturnValue(false);
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(undefined);
    const exists = () => invoke(IPC.SESSION_EXISTS, 's1');
    expect(await exists()).toBe(false);
    m.sessionManager.getSession.mockReturnValueOnce({ id: 's1' });
    expect(await exists()).toBe(true);
    m.sessionManager.hasPendingSetup.mockReturnValueOnce(true);
    expect(await exists()).toBe(true);
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValueOnce(wtInfo());
    expect(await exists()).toBe(true);
    m.worktreeManager.getWorktreeOrManifest.mockRejectedValueOnce(new Error('unreadable'));
    await expect(exists()).rejects.toThrow('unreadable');
  });

  it('SESSION_RESUME reattaches a live conversation instead of starting another agent', async () => {
    m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status: 'running' });

    expect(await invoke(IPC.SESSION_RESUME, 's1', '/repo')).toEqual({ id: 's1', branch: 'feat' });
    expect(m.sessionManager.reattachWindow).toHaveBeenCalledWith('s1', win);
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
  });

  it('SESSION_RESUME of a thread that is still starting waits, and takes the agent that makes', async () => {
    let started!: () => void;
    m.sessionManager.startUnderway.mockReturnValueOnce(new Promise<void>((r) => { started = r; }));
    const result = invoke(IPC.SESSION_RESUME, 's1', '/repo');
    await flush();
    expect(m.sessionManager.trackPendingSetup).not.toHaveBeenCalled();
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();

    m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status: 'starting' });
    started();
    expect(await result).toEqual({ id: 's1', branch: 'feat' });
    expect(m.sessionManager.reattachWindow).toHaveBeenCalledWith('s1', win);
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();

    // Closed meanwhile: it stays closed.
    m.sessionManager.startUnderway.mockReturnValueOnce(Promise.resolve());
    m.sessionManager.waitingClose.mockReturnValueOnce(Promise.resolve());
    await expect(invoke(IPC.SESSION_RESUME, 's1', '/repo')).rejects.toThrow('closed while it was starting');
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
  });

  it('SESSION_RESUME starts a new agent for a held conversation whose agent ended', async () => {
    for (const status of ['stopped', 'error']) {
      vi.clearAllMocks();
      m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status });
      m.sessionManager.closeSession.mockResolvedValue(undefined);
      m.sessionManager.createSession.mockResolvedValue({ id: 's1', branch: 'feat', agentType: 'claude-code' });
      m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
      m.worktreeManager.getProviderSessionId.mockResolvedValue('prov-1');

      await invoke(IPC.SESSION_RESUME, 's1', '/repo');

      expect(m.sessionManager.reattachWindow).not.toHaveBeenCalled();
      // Not as the user's close, which cuts a project being added short.
      expect(m.sessionManager.closeSession).toHaveBeenCalledWith('s1', undefined, { restarting: true });
      expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's1', resumeSessionId: 'prov-1' }));
      expect(m.sessionManager.closeSession.mock.invocationCallOrder[0]).toBeLessThan(m.sessionManager.createSession.mock.invocationCallOrder[0]);
    }
  });

  it('SESSION_RESUME takes a thread closed after a rewind back to where it was rewound to', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.worktreeManager.getProviderSessionId.mockResolvedValue('');
    m.worktreeManager.getRewoundSession.mockResolvedValueOnce({ sessionId: 'prov-1', at: 'msg-1' });

    await invoke(IPC.SESSION_RESUME, 's1', '/repo');

    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's1', resumeSessionId: 'prov-1', resumeAt: 'msg-1' }));
  });

  it('SESSION_RESUME restarts on the saved provider session, model, mode and agent', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.worktreeManager.getProviderSessionId.mockResolvedValue('prov-1');
    m.worktreeManager.getModel.mockResolvedValue('opus');
    m.worktreeManager.getPermissionMode.mockResolvedValue('plan');
    m.worktreeManager.getAdapterType.mockResolvedValue('codex');
    m.worktreeManager.getThreadLimits.mockResolvedValue({ spendUsd: 2.5, allowanceUsd: 5 });

    const result = invoke(IPC.SESSION_RESUME, 's1', '/repo');
    // Prompts sent while it starts wait on the same promise.
    expect(lastSetup()).toMatchObject({ id: 's1', promise: result });
    await result;

    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      id: 's1', cwd: wt, resumeSessionId: 'prov-1', model: 'opus', savedMode: 'plan', adapterType: 'codex', savedLimits: { spendUsd: 2.5, allowanceUsd: 5 },
    }));
  });

  it('SESSION_RESUME of a thread closed while it started waits for that, then starts a new agent', async () => {
    let closed!: () => void;
    m.sessionManager.waitingClose.mockReturnValueOnce(new Promise<void>((r) => { closed = r; }));
    // The agent about to be closed: not one to reattach to.
    m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status: 'starting' });
    m.sessionManager.createSession.mockResolvedValue({ id: 's1', branch: 'feat', agentType: 'claude-code' });
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());

    const result = invoke(IPC.SESSION_RESUME, 's1', '/repo');
    expect(m.sessionManager.trackReopen).toHaveBeenCalledWith('s1', expect.any(Promise));
    await flush();
    expect(m.sessionManager.reattachWindow).not.toHaveBeenCalled();
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();

    closed();
    await result;
    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
  });

  it('SESSION_RESUME fails when the worktree is gone', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(undefined);
    await expect(invoke(IPC.SESSION_RESUME, 'gone', '/repo')).rejects.toThrow('Worktree gone not found');
  });

  it('PREVIEW_FOCUS puts the keyboard in the thread\'s page, and takes only a thread id', () => {
    m.previewManager.focusPage.mockReturnValueOnce(true);
    expect(invoke(IPC.PREVIEW_FOCUS, 's1')).toBe(true);
    expect(m.previewManager.focusPage).toHaveBeenCalledWith('s1');
    expect(() => invoke(IPC.PREVIEW_FOCUS, { id: 's1' })).toThrow('Invalid preview request');
    expect(m.previewManager.focusPage).toHaveBeenCalledOnce();
  });

  it('PREVIEW_CLOSE_PAGE closes the thread\'s page, and takes only a thread id', () => {
    invoke(IPC.PREVIEW_CLOSE_PAGE, 's1');
    expect(() => invoke(IPC.PREVIEW_CLOSE_PAGE, null)).toThrow('Invalid preview request');
    expect(m.previewManager.closeUserPage).toHaveBeenCalledExactlyOnceWith('s1');
  });

  it('PREVIEW_ANSWER_LOGIN passes a name and password on, or a Cancel, and takes nothing else', () => {
    const signIn = { username: 'ann', password: '' };
    invoke(IPC.PREVIEW_ANSWER_LOGIN, 's1', 3, { ...signIn, more: 1 });
    expect(m.previewManager.answerLogin).toHaveBeenLastCalledWith('s1', 3, signIn);
    invoke(IPC.PREVIEW_ANSWER_LOGIN, 's1', 3, null);
    expect(m.previewManager.answerLogin).toHaveBeenLastCalledWith('s1', 3, null);
    for (const bad of [[1, 3, null], ['s1', '3', null], ['s1', 3, undefined], ['s1', 3, { username: 'ann' }]]) {
      expect(() => invoke(IPC.PREVIEW_ANSWER_LOGIN, ...bad)).toThrow('Invalid preview request');
    }
    expect(m.previewManager.answerLogin).toHaveBeenCalledTimes(2);
  });

  it('PREVIEW_FIND finds text in the page, or closes the search, and takes nothing else', () => {
    invoke(IPC.PREVIEW_FIND, 's1', 'text', 'previous');
    expect(m.previewManager.find).toHaveBeenLastCalledWith('s1', 'text', 'previous');
    invoke(IPC.PREVIEW_FIND, 's1', null);
    expect(m.previewManager.find).toHaveBeenLastCalledWith('s1', null, undefined);
    for (const bad of [[1, 'text'], ['s1', 5], ['s1', undefined], ['s1', 'text', 'first']]) {
      expect(() => invoke(IPC.PREVIEW_FIND, ...bad)).toThrow('Invalid preview request');
    }
    expect(m.previewManager.find).toHaveBeenCalledTimes(2);
  });

  it('SESSION_CLOSE stops the preview, terminal and agent', async () => {
    await invoke(IPC.SESSION_CLOSE, 's1');
    expect(m.previewManager.close).toHaveBeenCalledWith('s1');
    expect(m.terminalManager.killAllForSession).toHaveBeenCalledWith('s1');
    expect(m.sessionManager.closeSession).toHaveBeenCalledWith('s1');
    expect(m.worktreeManager.remove).not.toHaveBeenCalled();
  });

  it('SESSION_SLEEP closes Claude\'s preview page once the agent is asleep', async () => {
    m.sessionManager.sleepSession.mockResolvedValue(true);
    await expect(invoke(IPC.SESSION_SLEEP, 's1')).resolves.toBe(true);
    expect(m.previewManager.closeAgentPage).toHaveBeenCalledWith('s1');
    // The rest of the preview stays, like the terminal.
    expect(m.previewManager.close).not.toHaveBeenCalled();
    expect(m.terminalManager.killAllForSession).not.toHaveBeenCalled();
  });

  it('SESSION_SLEEP leaves the preview alone when the agent stays awake', async () => {
    m.sessionManager.sleepSession.mockResolvedValue(false);
    await expect(invoke(IPC.SESSION_SLEEP, 's1')).resolves.toBe(false);
    expect(m.previewManager.closeAgentPage).not.toHaveBeenCalled();
  });

  it('SESSION_DESTROY stops nothing when other conversations share the worktree', async () => {
    m.worktreeManager.assertRemovable.mockRejectedValue(new Error('Another thread is still working in this worktree.'));

    await expect(invoke(IPC.SESSION_DESTROY, 's1', true)).rejects.toThrow('Another thread');

    expect(m.previewManager.close).not.toHaveBeenCalled();
    expect(m.terminalManager.killAllForSession).not.toHaveBeenCalled();
    expect(m.sessionManager.destroySession).not.toHaveBeenCalled();
    expect(m.worktreeManager.remove).not.toHaveBeenCalled();
  });

  it('SESSION_RESUME starts no agent for a thread being deleted, until a delete fails', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    let failRemove!: (e: Error) => void;
    m.worktreeManager.remove.mockImplementationOnce(() => new Promise((_, reject) => { failRemove = reject; }));
    const deleting = invoke(IPC.SESSION_DESTROY, 's1', false);
    await vi.waitFor(() => expect(failRemove).toBeDefined());

    await expect(invoke(IPC.SESSION_RESUME, 's1', '/repo')).rejects.toThrow('This thread is being deleted.');
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();

    failRemove(new Error('in use'));
    await expect(deleting).rejects.toThrow('in use');
    await invoke(IPC.SESSION_RESUME, 's1', '/repo');
    expect(m.sessionManager.createSession).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));
  });

  it('SESSION_RESUME counts as a setup while the ended agent closes, so closing the thread closes the new one', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status: 'error' });
    let closed!: () => void;
    m.sessionManager.closeSession.mockImplementationOnce(() => new Promise<void>((r) => { closed = r; }));

    const resuming = invoke(IPC.SESSION_RESUME, 's1', '/repo');
    // What closeSession waits for when the thread is closed now.
    expect(m.sessionManager.trackPendingSetup).toHaveBeenCalledWith('s1', expect.any(Promise));
    await flush();
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();

    closed();
    await resuming;
    await lastSetup().promise;
    expect(m.sessionManager.createSession).toHaveBeenCalledOnce();
  });

  it('SESSION_RESUME gives up when the thread is deleted while its ended agent closes', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', status: 'error' });
    let closed!: () => void;
    m.sessionManager.closeSession.mockImplementationOnce(() => new Promise<void>((r) => { closed = r; }));
    let removed!: () => void;
    m.worktreeManager.remove.mockImplementationOnce(() => new Promise<void>((r) => { removed = r; }));

    const resuming = invoke(IPC.SESSION_RESUME, 's1', '/repo');
    const refused = expect(resuming).rejects.toThrow('This thread is being deleted.');
    const deleting = invoke(IPC.SESSION_DESTROY, 's1', false);
    await vi.waitFor(() => expect(removed).toBeDefined());
    closed();

    await refused;
    expect(m.sessionManager.createSession).not.toHaveBeenCalled();
    removed();
    await deleting;
  });

  it('SESSION_DESTROY stops everything before removing the worktree, then drops bookmarks', async () => {
    await invoke(IPC.SESSION_DESTROY, 's1', true);

    const order = (fn: Mock) => fn.mock.invocationCallOrder[0];
    expect(m.worktreeManager.remove).toHaveBeenCalledWith('s1', true);
    expect(order(m.terminalManager.killAllForSession)).toBeLessThan(order(m.sessionManager.destroySession));
    expect(order(m.sessionManager.destroySession)).toBeLessThan(order(m.worktreeManager.remove));
    expect(order(m.worktreeManager.remove)).toBeLessThan(order(m.bookmarks.removeBookmarksForSession));
    // Not asked to.
    expect(m.sessionManager.beginConversationDelete).not.toHaveBeenCalled();
    expect(m.sessionManager.deleteConversation).not.toHaveBeenCalled();

    // With the commits found merged, and nothing that isn't one.
    await invoke(IPC.SESSION_DESTROY, 's1', true, false, ['a'.repeat(40), '--all', 1]);
    expect(m.worktreeManager.remove).toHaveBeenLastCalledWith('s1', true, ['a'.repeat(40)]);
  });

  it('SESSION_DESTROY deletes the conversation when asked, once the thread is gone', async () => {
    const label = { title: 'Fix it', repoPath: '/repo', agent: 'claude-code' };
    m.worktreeManager.threadLabels.mockResolvedValue(new Map([['s1', label]]));
    m.worktreeManager.remove.mockRejectedValueOnce(new Error('in use'));
    await expect(invoke(IPC.SESSION_DESTROY, 's1', false, true)).rejects.toThrow('in use');
    expect(m.sessionManager.deleteConversation).not.toHaveBeenCalled();
    // Noted before the worktree starts to go, should Grove be killed meanwhile.
    expect(m.sessionManager.beginConversationDelete).toHaveBeenCalledExactlyOnceWith('s1', label);
    expect(m.sessionManager.beginConversationDelete.mock.invocationCallOrder[0]).toBeLessThan(m.worktreeManager.remove.mock.invocationCallOrder[0]);
    expect(m.sessionManager.keepConversation).toHaveBeenCalledExactlyOnceWith('s1');

    await invoke(IPC.SESSION_DESTROY, 's1', false, true);
    expect(m.sessionManager.deleteConversation).toHaveBeenCalledExactlyOnceWith('s1', label);
    expect(m.sessionManager.keepConversation).toHaveBeenCalledTimes(1);
  });
});

// ─── Naming ───

describe('SESSION_AUTO_NAME', () => {
  it('keeps a name the user set', async () => {
    m.worktreeManager.getDisplayNameState.mockResolvedValue({ displayName: 'Mine', source: 'user' });
    expect(await invoke(IPC.SESSION_AUTO_NAME, 's1')).toBeNull();
    expect(m.worktreeManager.saveAutoDisplayName).not.toHaveBeenCalled();
  });

  it('names a live conversation from the provider\'s title', async () => {
    m.worktreeManager.getDisplayNameState.mockResolvedValue({ displayName: null, source: 'auto' });
    m.worktreeManager.saveAutoDisplayName.mockResolvedValue(true);
    const getConversationTitle = vi.fn().mockResolvedValue('Fix the login redirect');
    m.sessionManager.getSession.mockReturnValue({
      id: 's1', adapter: { getConversationTitle }, providerSessionId: 'prov-1', worktreePath: wt,
    });

    expect(await invoke(IPC.SESSION_AUTO_NAME, 's1')).toBe('Fix the login redirect');
    expect(getConversationTitle).toHaveBeenCalledWith('prov-1', wt);
    expect(m.sessionManager.renameSession).toHaveBeenCalledWith('s1', 'Fix the login redirect');
  });
});

describe('BRANCH_AUTO_NAME', () => {
  /** A live conversation still on its placeholder branch. Each test uses its
   *  own id: attempt counts are kept per conversation for the app's life. */
  function liveOnPlaceholder(id: string) {
    const live = { id, branch: `grove/${id}`, repoPath: '/repo', worktreePath: wt, adapter: {} };
    m.sessionManager.getSession.mockReturnValue(live);
    m.sessionManager.getEventHistory.mockReturnValue([{ type: 'user_message', text: 'Add a dark mode toggle' }]);
    m.worktreeManager.getDisplayNameState.mockResolvedValue({ displayName: 'Dark mode', source: 'auto' });
    m.worktreeManager.renameBranch.mockImplementation(async (_id: string, name: string) => name);
    return live;
  }

  it("follows the project's own naming rule over the one for all of them", async () => {
    m.settings.getSettings.mockReturnValue({ branchNamingRule: '<type>/<name>', projectSettings: { '/repo': { branchNamingRule: 'me/<name>' } } });
    const live = liveOnPlaceholder('a0000101');
    vi.mocked(generateBranchName).mockResolvedValue('me/dark-mode');
    await invoke(IPC.BRANCH_AUTO_NAME, 'a0000101');
    expect(generateBranchName).toHaveBeenCalledWith(expect.objectContaining({ rule: 'me/<name>' }), live.adapter);
  });

  it('renames the placeholder from the first prompt', async () => {
    const live = liveOnPlaceholder('a0000001');
    vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');

    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000001')).toBe('feat/dark-mode');
    expect(generateBranchName).toHaveBeenCalledWith(
      expect.objectContaining({ task: 'Add a dark mode toggle', title: 'Dark mode', cwd: wt }), live.adapter,
    );
    expect(m.sessionManager.setBranch).toHaveBeenCalledWith('a0000001', 'feat/dark-mode');
  });

  it("asks for a name its linked projects don't have either, as their branches are renamed too", async () => {
    const live = liveOnPlaceholder('a0000102');
    Object.assign(live, { linked: [{ repoPath: '/b', path: '/wt/b', branch: live.branch }] });
    vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
    await invoke(IPC.BRANCH_AUTO_NAME, 'a0000102');
    expect(generateBranchName).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo', linkedRepos: ['/b'] }), live.adapter);
  });

  describe('after a switch to another agent', () => {
    const user = (text: string) => ({ type: 'user_message', text });
    const moved = (from: string, to: string, transcript: boolean, more = {}) =>
      ({ type: 'agent_changed', from, to, fromName: from, toName: to, transcript, ...more });
    const askedFor = () => vi.mocked(generateBranchName).mock.calls.map(([opts]) => ({ task: opts.task, title: opts.title }));

    it('waits for a message the agent may see, without using up an attempt', async () => {
      liveOnPlaceholder('a0000011');
      vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
      const kept = [user('Look at the payroll export'), moved('x', 'y', false)];
      m.sessionManager.getEventHistory.mockReturnValue(kept);
      for (let i = 0; i < 3; i++) expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000011')).toBeNull();
      expect(generateBranchName).not.toHaveBeenCalled();

      m.sessionManager.getEventHistory.mockReturnValue([...kept, user('Add a dark mode toggle')]);
      expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000011')).toBe('feat/dark-mode');
      // Nor the title, which may be the first message's.
      expect(askedFor()).toEqual([{ task: 'Add a dark mode toggle', title: null }]);
    });

    it('takes the first message when the transcript went with it', async () => {
      liveOnPlaceholder('a0000012');
      vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
      m.sessionManager.getEventHistory.mockReturnValue([user('Add a dark mode toggle'), moved('x', 'y', true), user('go on')]);
      await invoke(IPC.BRANCH_AUTO_NAME, 'a0000012');
      expect(askedFor()).toEqual([{ task: 'Add a dark mode toggle', title: 'Dark mode' }]);
    });

    it("takes an agent's own first message when the thread is back on it", async () => {
      liveOnPlaceholder('a0000013');
      vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
      m.sessionManager.getEventHistory.mockReturnValue([
        user('Add a dark mode toggle'), moved('x', 'y', false, { fromSession: 's' }), user('asked y'), moved('y', 'x', false, { returned: true }), user('go on'),
      ]);
      await invoke(IPC.BRANCH_AUTO_NAME, 'a0000013');
      expect(askedFor()).toEqual([{ task: 'Add a dark mode toggle', title: null }]);
    });

    it('is written by the agent that may see the message, if the thread moves on meanwhile', async () => {
      const live = liveOnPlaceholder('a0000014');
      const { adapter } = live;
      vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
      m.worktreeManager.getDisplayNameState.mockImplementation(async () => {
        live.adapter = { id: 'y' };
        return { displayName: 'Dark mode', source: 'auto' };
      });
      await invoke(IPC.BRANCH_AUTO_NAME, 'a0000014');
      expect(vi.mocked(generateBranchName).mock.calls[0][1]).toBe(adapter);
    });
  });

  it('leaves alone a branch that is not the placeholder, and waits out a running turn', async () => {
    liveOnPlaceholder('a0000002');
    m.sessionManager.getSession.mockReturnValue({ id: 'a0000002', branch: 'main' });
    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000002')).toBeNull();

    liveOnPlaceholder('a0000003');
    m.sessionManager.isWorking.mockReturnValue(true);
    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000003')).toBeNull();
    expect(generateBranchName).not.toHaveBeenCalled();
  });

  it('keeps a name generated while a turn started, without using up an attempt', async () => {
    liveOnPlaceholder('a0000004');
    vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
    // Idle when asked, mid-turn by the time the name comes back.
    m.sessionManager.isWorking.mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000004')).toBeNull();
    expect(m.worktreeManager.renameBranch).not.toHaveBeenCalled();

    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000004')).toBe('feat/dark-mode');
    expect(generateBranchName).toHaveBeenCalledTimes(1);
  });

  describe('when the agent named a branch itself', () => {
    const link = (branch: string) => ({ repoPath: '/b', path: '/wt/b', branch });
    const said = (emit: ReturnType<typeof vi.fn>) => emit.mock.calls.map(([e]) => (e as { message: string }).message);

    it("takes the thread's new one, and gives linked projects its name", async () => {
      const live = liveOnPlaceholder('a0000201');
      m.worktreeManager.syncBranch.mockResolvedValueOnce({ branch: 'fix-login', sessionIds: ['a0000201'] });
      m.worktreeManager.getWorktree.mockReturnValue({ repoPath: '/repo', linked: [link(live.branch)] });
      m.worktreeManager.nameLinks.mockResolvedValue({ named: [], left: [] });
      expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000201')).toBe('fix-login');
      expect(m.sessionManager.setBranch).toHaveBeenCalledWith('a0000201', 'fix-login');
      expect(m.worktreeManager.nameLinks).toHaveBeenCalledWith('a0000201', []);
      expect(generateBranchName).not.toHaveBeenCalled();
    });

    it("does so for one noticed before, not under a running turn, and says once of a project that can't take it", async () => {
      const emit = vi.fn();
      const live = { ...liveOnPlaceholder('a0000202'), branch: 'fix-login', emit };
      m.sessionManager.getSession.mockReturnValue(live);
      m.worktreeManager.getWorktree.mockReturnValue({ repoPath: '/repo', branch: 'fix-login', linked: [link('grove/a0000202')] });
      m.worktreeManager.nameLinks.mockResolvedValue({ named: [], left: [{ link: link('grove/a0000202'), why: 'the branch was pushed already' }] });
      m.sessionManager.isWorking.mockReturnValueOnce(true);
      expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000202')).toBeNull();
      expect(m.worktreeManager.nameLinks).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) await invoke(IPC.BRANCH_AUTO_NAME, 'a0000202');
      expect(m.worktreeManager.nameLinks).toHaveBeenCalledTimes(2);
      expect(said(emit)).toEqual(["b couldn't take this thread's branch name, fix-login, so it stays on grove/a0000202: the branch was pushed already."]);

      // What was said no longer holds.
      m.worktreeManager.nameLinks.mockResolvedValue({ named: [link('fix-login')], left: [] });
      for (let i = 0; i < 2; i++) await invoke(IPC.BRANCH_AUTO_NAME, 'a0000202');
      expect(said(emit).slice(1)).toEqual(['b is on fix-login now.']);
    });

    it('says where the commits are when git renamed the branch but not its worktree', async () => {
      const emit = vi.fn();
      const at = { ...link('grove/a0000204'), path: '/wt/b4' };
      m.sessionManager.getSession.mockReturnValue({ ...liveOnPlaceholder('a0000204'), branch: 'fix-login', emit });
      m.worktreeManager.getWorktree.mockReturnValue({ repoPath: '/repo', branch: 'fix-login', linked: [at] });
      m.worktreeManager.nameLinks.mockResolvedValue({ named: [], left: [{ link: at, commitsOn: 'fix-login' }] });
      await invoke(IPC.BRANCH_AUTO_NAME, 'a0000204');
      expect(said(emit)).toEqual([expect.stringMatching(/^Git renamed b's branch to fix-login, but couldn't tell this thread's worktree/)]);
    });

    it("says which linked project keeps the agent's name", async () => {
      const emit = vi.fn();
      const live = Object.assign(liveOnPlaceholder('a0000203'), { emit });
      m.sessionManager.getSession.mockReturnValue(live);
      m.worktreeManager.getWorktree.mockReturnValue({ repoPath: '/repo', linked: [link('better'), { ...link('feat/dark-mode'), repoPath: '/c' }] });
      vi.mocked(generateBranchName).mockResolvedValue('feat/dark-mode');
      expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000203')).toBe('feat/dark-mode');
      expect(said(emit)).toEqual(["This thread's branch is now feat/dark-mode. b stays on better, as its branch was changed there."]);
    });
  });

  it('gives up after two failed attempts', async () => {
    liveOnPlaceholder('a0000005');
    vi.mocked(generateBranchName).mockRejectedValue(new Error('model busy'));
    await invoke(IPC.BRANCH_AUTO_NAME, 'a0000005');
    await invoke(IPC.BRANCH_AUTO_NAME, 'a0000005');
    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000005')).toBeNull();
    expect(generateBranchName).toHaveBeenCalledTimes(2);
  });

  it('gives up at once when the branch was already pushed', async () => {
    liveOnPlaceholder('a0000006');
    vi.mocked(generateBranchName).mockResolvedValue('feat/x');
    m.worktreeManager.renameBranch.mockRejectedValue(new Error('Branch was already pushed to a remote'));
    await invoke(IPC.BRANCH_AUTO_NAME, 'a0000006');
    expect(await invoke(IPC.BRANCH_AUTO_NAME, 'a0000006')).toBeNull();
    expect(generateBranchName).toHaveBeenCalledTimes(1);
  });
});

describe('conversation goal', () => {
  const NO_GOAL = { text: null, source: null, hidden: false };

  /** A live conversation that has had one reply. Each test uses its own id:
   *  attempt counts are kept per conversation for the app's life. */
  function liveWithReply(id: string) {
    const live = { id, worktreePath: wt, adapter: { id: 'claude' } };
    m.sessionManager.getSession.mockReturnValue(live);
    m.sessionManager.getEventHistory.mockReturnValue([
      { type: 'user_message', text: 'Add a dark mode toggle' },
      { type: 'assistant_text', text: 'Added it to settings.', uuid: 'a1' },
    ]);
    m.settings.getSettings.mockReturnValue({ showConversationGoal: true });
    m.worktreeManager.getGoal.mockResolvedValue(NO_GOAL);
    m.worktreeManager.saveGoal.mockImplementation(async (_id: string, text: string, source: string) => ({ text, source, hidden: false }));
    return live;
  }

  it('writes the first goal from the messages and the reply', async () => {
    const live = liveWithReply('g0000001');
    vi.mocked(generateGoal).mockResolvedValue('Add a dark mode toggle');

    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000001')).toEqual({ text: 'Add a dark mode toggle', source: 'auto', hidden: false });
    expect(generateGoal).toHaveBeenCalledWith(
      { prompts: ['Add a dark mode toggle'], skipped: 0, reply: 'Added it to settings.' }, live.adapter, wt,
    );
    // Saved only if nothing changed while it was generated.
    expect(m.worktreeManager.saveGoal).toHaveBeenCalledWith('g0000001', 'Add a dark mode toggle', 'auto', NO_GOAL);
  });

  it('reads several goals at once, ignoring anything that is not an id', async () => {
    const goals = { g0000010: { text: 'Fix sort', source: 'auto', hidden: false } };
    m.worktreeManager.getGoals.mockResolvedValue(goals);
    expect(await invoke(IPC.SESSION_GOALS_GET, ['g0000010', 7, null])).toEqual(goals);
    expect(m.worktreeManager.getGoals).toHaveBeenCalledWith(['g0000010']);
    expect(await invoke(IPC.SESSION_GOALS_GET, 'g0000010')).toEqual({});
  });

  it('writes a goal only once, never over one already made or typed', async () => {
    liveWithReply('g0000002');
    m.worktreeManager.getGoal.mockResolvedValue({ text: null, source: 'user', hidden: false });
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000002')).toBeNull();
    // Nor for a conversation whose bar was closed.
    m.worktreeManager.getGoal.mockResolvedValue({ text: null, source: null, hidden: true });
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000002')).toBeNull();
    expect(generateGoal).not.toHaveBeenCalled();
  });

  it('writes nothing when goals are off or there is no reply yet', async () => {
    liveWithReply('g0000003');
    m.settings.getSettings.mockReturnValue({ showConversationGoal: false });
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000003')).toBeNull();

    liveWithReply('g0000004');
    m.sessionManager.getEventHistory.mockReturnValue([{ type: 'user_message', text: 'Add a dark mode toggle' }]);
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000004')).toBeNull();
    expect(generateGoal).not.toHaveBeenCalled();
  });

  it('gives up after two failed attempts, and at once for an agent that cannot write text', async () => {
    liveWithReply('g0000005');
    vi.mocked(generateGoal).mockRejectedValue(new Error('model busy'));
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000005');
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000005');
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000005')).toBeNull();
    expect(generateGoal).toHaveBeenCalledTimes(2);

    vi.mocked(generateGoal).mockClear();
    liveWithReply('g0000006');
    vi.mocked(generateGoal).mockRejectedValue(new Error('The Test agent does not support text generation'));
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000006');
    expect(await invoke(IPC.SESSION_GOAL_AUTO, 'g0000006')).toBeNull();
    expect(generateGoal).toHaveBeenCalledTimes(1);
  });

  it('makes one call when two arrive together', async () => {
    liveWithReply('g0000009');
    let finish!: (goal: string) => void;
    vi.mocked(generateGoal).mockReturnValue(new Promise((r) => { finish = r; }));

    const first = invoke(IPC.SESSION_GOAL_AUTO, 'g0000009');
    const second = invoke(IPC.SESSION_GOAL_AUTO, 'g0000009');
    expect(await second).toBeNull();
    await flush();
    finish('Add a dark mode toggle');
    expect(await first).toMatchObject({ text: 'Add a dark mode toggle' });
    expect(generateGoal).toHaveBeenCalledTimes(1);
  });

  it('forgets the attempts of a deleted conversation', async () => {
    liveWithReply('g0000010');
    vi.mocked(generateGoal).mockRejectedValue(new Error('model busy'));
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000010');
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000010');
    expect(generateGoal).toHaveBeenCalledTimes(2);

    await invoke(IPC.SESSION_DESTROY, 'g0000010', false);
    await invoke(IPC.SESSION_GOAL_AUTO, 'g0000010');
    expect(generateGoal).toHaveBeenCalledTimes(3);
  });

  it('refreshes over a typed goal, and reports a failure', async () => {
    liveWithReply('g0000007');
    const typed = { text: 'Mine', source: 'user', hidden: false };
    m.worktreeManager.getGoal.mockResolvedValue(typed);
    vi.mocked(generateGoal).mockResolvedValue('Ship dark mode');

    expect(await invoke(IPC.SESSION_GOAL_REFRESH, 'g0000007')).toEqual({ text: 'Ship dark mode', source: 'auto', hidden: false });
    expect(m.worktreeManager.saveGoal).toHaveBeenCalledWith('g0000007', 'Ship dark mode', 'auto', typed);

    vi.mocked(generateGoal).mockRejectedValue(new Error('model busy'));
    await expect(invoke(IPC.SESSION_GOAL_REFRESH, 'g0000007')).rejects.toThrow('model busy');
  });

  it('keeps an edit made during a refresh', async () => {
    liveWithReply('g0000008');
    vi.mocked(generateGoal).mockResolvedValue('Generated');
    m.worktreeManager.saveGoal.mockResolvedValue(null);
    const edited = { text: 'Edited meanwhile', source: 'user', hidden: false };
    m.worktreeManager.getGoal.mockResolvedValueOnce(NO_GOAL).mockResolvedValueOnce(edited);

    expect(await invoke(IPC.SESSION_GOAL_REFRESH, 'g0000008')).toEqual(edited);
  });

  it("writes the goal of a thread that isn't running on the agent the user picked for it", async () => {
    m.worktreeManager.getGoal.mockResolvedValue(NO_GOAL);
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue({ path: '/wt' });
    vi.mocked(recordedAgent).mockResolvedValue({ id: 'gemini-cli' } as never);
    vi.mocked(generateGoal).mockResolvedValue('Goal');

    await invoke(IPC.SESSION_GOAL_REFRESH, 'g0000011', 'gemini-cli');
    expect(recordedAgent).toHaveBeenCalledWith('g0000011', 'gemini-cli');
    await invoke(IPC.SESSION_GOAL_REFRESH, 'g0000011', { not: 'an id' });
    expect(recordedAgent).toHaveBeenLastCalledWith('g0000011', undefined);
  });

  it('saves a typed goal on one line, and hides the bar', async () => {
    m.worktreeManager.saveGoal.mockResolvedValue({ text: 'Ship it', source: 'user', hidden: false });
    await invoke(IPC.SESSION_GOAL_SET, 's1', '  Ship\n it ');
    expect(m.worktreeManager.saveGoal).toHaveBeenCalledWith('s1', 'Ship it', 'user');

    await invoke(IPC.SESSION_GOAL_HIDE, 's1', true);
    expect(m.worktreeManager.setGoalHidden).toHaveBeenCalledWith('s1', true);
  });
});

describe('GIT_GENERATE_COMMIT_MESSAGE', () => {
  it("runs on a thread's recorded agent, or the one the user picked when that is gone", async () => {
    m.worktreeManager.getWorktree.mockReturnValue({ path: '/wt' });
    vi.mocked(recordedAgent).mockResolvedValue({ id: 'gemini-cli' } as never);
    vi.mocked(generateCommitMessage).mockResolvedValue('feat: x');

    expect(await invoke(IPC.GIT_GENERATE_COMMIT_MESSAGE, 's1', 'gemini-cli')).toBe('feat: x');
    expect(recordedAgent).toHaveBeenCalledWith('s1', 'gemini-cli');
    expect(generateCommitMessage).toHaveBeenCalledWith('/wt', { id: 'gemini-cli' });
  });

  it('goes to the model API the user gave the job to, not to any agent', async () => {
    m.worktreeManager.getWorktree.mockReturnValue({ path: '/wt' });
    vi.mocked(recordedAgent).mockClear();
    vi.mocked(generateCommitMessage).mockResolvedValue('feat: x');
    plainModel.plainModelFor.mockReturnValueOnce({ id: 'plain-model' });

    await invoke(IPC.GIT_GENERATE_COMMIT_MESSAGE, 's1');
    expect(plainModel.plainModelFor).toHaveBeenCalledWith('commitMessages');
    expect(generateCommitMessage).toHaveBeenLastCalledWith('/wt', { id: 'plain-model' });
    expect(recordedAgent).not.toHaveBeenCalled();
  });
});

describe('branch switching', () => {
  it('moves every conversation sharing the checkout to the new branch', async () => {
    m.worktreeManager.switchBranch.mockResolvedValue({ success: true, branch: 'b', sessionIds: ['s1', 's2'] });
    await invoke(IPC.BRANCH_SWITCH, 's1', 'b', { create: true, busySessionIds: ['s9'] });

    expect(m.worktreeManager.switchBranch).toHaveBeenCalledWith('s1', 'b', { create: true, busySessionIds: ['s9'] });
    expect(m.sessionManager.setBranch).toHaveBeenCalledWith('s1', 'b');
    expect(m.sessionManager.setBranch).toHaveBeenCalledWith('s2', 'b');
  });

  it('refuses a non-string branch', async () => {
    expect(await invoke(IPC.BRANCH_SWITCH, 's1', 42)).toEqual({ success: false, error: 'Pick a branch.' });
    expect(m.worktreeManager.switchBranch).not.toHaveBeenCalled();
  });

  it('lists the conversations sharing a checkout', async () => {
    m.worktreeManager.checkoutSharers.mockResolvedValue(['s1', 's2']);
    expect(await invoke(IPC.CHECKOUT_SHARERS, 's1')).toEqual(['s1', 's2']);
    expect(m.worktreeManager.checkoutSharers).toHaveBeenCalledWith('s1');
  });
});

// ─── Agent I/O and history ───

describe('SESSION_EXPORT', () => {
  const events = [
    { type: 'user_message', text: 'Fix the login' },
    { type: 'assistant_text', text: 'Done.', uuid: 'a1' },
  ];

  beforeEach(() => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(wtInfo());
    m.worktreeManager.getDisplayNameState.mockResolvedValue({ displayName: 'Login fix', source: 'user' });
    m.worktreeManager.getAdapterType.mockResolvedValue('claude-code');
    m.adapterRegistry.get.mockReturnValue({ id: 'claude-code', displayName: 'Claude Agent' });
    m.sessionManager.getSession.mockReturnValue(undefined);
    m.sessionManager.getEventHistory.mockReturnValue(events);
  });

  it('asks where to save, under the thread\'s name, and writes Markdown there', async () => {
    const file = path.join(tmp, 'login.md');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file });

    expect(await invoke(IPC.SESSION_EXPORT, 's1')).toBe(file);
    const options = vi.mocked(dialog.showSaveDialog).mock.calls.at(-1)!.at(-1) as Electron.SaveDialogOptions;
    expect(path.basename(options.defaultPath!)).toBe('Login fix.md');
    const written = fs.readFileSync(file, 'utf8');
    expect(written).toContain('# Login fix');
    expect(written).toContain('Project: repo');
    expect(written).toContain('## Claude Agent\n\nDone.');
  });

  it('writes every event as JSON when that type is picked', async () => {
    const file = path.join(tmp, 'login.json');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file });

    await invoke(IPC.SESSION_EXPORT, 's1');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(parsed.events).toEqual(events);
    expect(parsed.thread).toEqual({ id: 's1', title: 'Login fix', project: 'repo', branch: 'feat', agent: 'Claude Agent' });
  });

  it('writes nothing when the dialog is cancelled', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: '' });
    expect(await invoke(IPC.SESSION_EXPORT, 's1')).toBeNull();
    expect(m.sessionManager.getEventHistory).not.toHaveBeenCalled();
  });

  it('names an unnamed thread by its branch', async () => {
    m.worktreeManager.getDisplayNameState.mockResolvedValue({ displayName: null });
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: '' });
    await invoke(IPC.SESSION_EXPORT, 's1');
    const options = vi.mocked(dialog.showSaveDialog).mock.calls.at(-1)!.at(-1) as Electron.SaveDialogOptions;
    expect(path.basename(options.defaultPath!)).toBe('feat.md');
  });

  it('writes a thread up for another one it is attached to', async () => {
    const { title, text } = await invoke(IPC.SESSION_REFERENCE, 's1') as { title: string; text: string };
    expect(title).toBe('Login fix');
    expect(text).toContain('User: Fix the login\n\nClaude Agent: Done.');

    m.sessionManager.getEventHistory.mockReturnValue([]);
    await expect(invoke(IPC.SESSION_REFERENCE, 's1')).rejects.toThrow('That thread has no messages yet.');
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(undefined);
    await expect(invoke(IPC.SESSION_REFERENCE, 's1')).rejects.toThrow('That thread is gone.');
    await expect(invoke(IPC.SESSION_REFERENCE, '../x')).rejects.toThrow('That thread is gone.');
  });

  it('refuses a thread that is gone, or an id that isn\'t one', async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(undefined);
    await expect(invoke(IPC.SESSION_EXPORT, 's1')).rejects.toThrow('This thread is gone');
    await expect(invoke(IPC.SESSION_EXPORT, '../x')).rejects.toThrow('No such thread');
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });
});

describe('LIMITS_THREAD_USAGE', () => {
  it('gives the thread\'s usage, and none for a malformed id', async () => {
    const usage = { spendUsd: 1.25, tokens: { input: 900, output: 40 } };
    const none = { spendUsd: 0, tokens: { input: 0, output: 0 } };
    m.sessionManager.threadUsage.mockResolvedValue(usage);
    expect(await invoke(IPC.LIMITS_THREAD_USAGE, 's1')).toEqual(usage);
    expect(m.sessionManager.threadUsage).toHaveBeenCalledWith('s1');

    m.sessionManager.threadUsage.mockClear();
    expect(await invoke(IPC.LIMITS_THREAD_USAGE, { id: 's1' })).toEqual(none);
    // The id names a log file: nothing that could reach outside its folder.
    expect(await invoke(IPC.LIMITS_THREAD_USAGE, '../../x')).toEqual(none);
    expect(await invoke(IPC.LIMITS_THREAD_USAGE, 'a/b')).toEqual(none);
    expect(m.sessionManager.threadUsage).not.toHaveBeenCalled();
  });
});

describe('USAGE_EXPORT', () => {
  const turn = (at: number, title: string) => ({ at, thread: 'gone', title, agent: 'claude-code', usd: 0.5, tokens: { input: 10, output: 1 }, ms: 1000 });
  const options = () => vi.mocked(dialog.showSaveDialog).mock.calls.at(-1)!.at(-1) as Electron.SaveDialogOptions;

  beforeEach(() => {
    m.sessionManager.usageRecords.mockResolvedValue({ records: [turn(1000, 'Old'), turn(5000, 'New')], labels: new Map() });
  });

  it('asks where to save, and writes the range\'s turns there', async () => {
    const file = path.join(tmp, 'usage.csv');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file });

    expect(await invoke(IPC.USAGE_EXPORT, 2000)).toBe(file);
    expect(options()).toMatchObject({ title: 'Export usage', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    expect(path.basename(options().defaultPath!)).toBe(`grove-usage-${localDay(2000)}-to-${localDay()}.csv`);
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    // As the PC's regional format has it.
    expect(lines[1]).toContain(';New;gone;');
    expect(lines[1]).toContain(';0,5;');
    expect(m.logger.info).toHaveBeenCalledWith('Exported usage as CSV (1 rows)');
  });

  it('exports all time for anything that isn\'t a time', async () => {
    const file = path.join(tmp, 'usage-all.csv');
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file });
    for (const since of [null, undefined, NaN, '2000']) {
      await invoke(IPC.USAGE_EXPORT, since);
      expect(path.basename(options().defaultPath!)).toBe(`grove-usage-all-time-to-${localDay()}.csv`);
      expect(fs.readFileSync(file, 'utf8').trimEnd().split('\r\n')).toHaveLength(3);
    }
  });

  it('reads and writes nothing when the dialog is cancelled', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: '' });
    expect(await invoke(IPC.USAGE_EXPORT, null)).toBeNull();
    expect(m.sessionManager.usageRecords).not.toHaveBeenCalled();
  });
});

describe('AGENT_SYSTEM_INFO', () => {
  it("gives what the thread's agent has, and nothing for a malformed id", async () => {
    const info = { tools: [], agents: [], skills: ['review'], slashCommands: ['review'], mcpServers: [] };
    m.sessionManager.getSystemInfo.mockReturnValue(info);
    expect(await invoke(IPC.AGENT_SYSTEM_INFO, 's1')).toEqual(info);
    expect(m.sessionManager.getSystemInfo).toHaveBeenCalledWith('s1');

    m.sessionManager.getSystemInfo.mockClear();
    // The id names a log file a closed thread's is read from.
    expect(await invoke(IPC.AGENT_SYSTEM_INFO, '../../x')).toBeNull();
    expect(m.sessionManager.getSystemInfo).not.toHaveBeenCalled();
  });
});

describe('agent I/O', () => {
  it("passes on Continue's mark only when it's exactly true, and dismisses a cut-off turn", async () => {
    m.sessionManager.sendMessage.mockResolvedValue(true);
    invoke(IPC.AGENT_SEND, 's1', 'carry on', undefined, undefined, { continued: true });
    invoke(IPC.AGENT_SEND, 's1', 'hello', undefined, undefined, { continued: 'yes' });
    invoke(IPC.AGENT_SEND, 's1', 'hi');
    expect(m.sessionManager.sendMessage.mock.calls.map((c: unknown[]) => c[4])).toEqual([
      { continued: true }, { continued: false }, { continued: false },
    ]);

    invoke(IPC.AGENT_SEND, 's1', 'again', undefined, undefined, { replaces: ['u1', 2, 'u2'] });
    invoke(IPC.AGENT_SEND, 's1', 'again', undefined, undefined, { replaces: 'u1' });
    expect(m.sessionManager.sendMessage.mock.calls.slice(3).map((c: unknown[]) => c[4])).toEqual([
      { continued: false, replaces: ['u1', 'u2'] }, { continued: false },
    ]);

    m.sessionManager.dismissCutOff.mockResolvedValue(true);
    expect(await invoke(IPC.SESSION_DISMISS_CUT_OFF, 's1')).toBe(true);
    expect(await invoke(IPC.SESSION_DISMISS_CUT_OFF, 42)).toBe(false);
    expect(m.sessionManager.dismissCutOff).toHaveBeenCalledTimes(1);
  });

  it('tells the tab when a message could not be delivered', async () => {
    m.sessionManager.sendMessage.mockResolvedValue(false);
    invoke(IPC.AGENT_SEND, 's1', 'hello');
    await flush();

    const channel = `${IPC.AGENT_EVENT}:s1`;
    expect(sender.send).toHaveBeenCalledWith(channel, expect.objectContaining({ type: 'error', undelivered: true }));
    expect(sender.send).toHaveBeenCalledWith(channel, { type: 'process_exit' });
  });

  it("names the message it couldn't deliver, and refuses none as its thread closes", async () => {
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    m.sessionManager.sendMessage.mockResolvedValue(false);
    invoke(IPC.AGENT_SEND, 's1', 'hello', undefined, undefined, { uuid });
    await flush();
    expect(m.sessionManager.sendMessage.mock.calls[0][4]).toEqual({ continued: false, uuid });
    expect(sender.send).toHaveBeenCalledWith(`${IPC.AGENT_EVENT}:s1`, expect.objectContaining({ type: 'error', undelivered: true, uuid }));

    // The window keeps it for when the thread is opened again.
    sender.send.mockClear();
    m.sessionManager.isClosing.mockReturnValueOnce(true);
    invoke(IPC.AGENT_SEND, 's1', 'hello', undefined, undefined, { uuid });
    await flush();
    expect(sender.send).not.toHaveBeenCalled();

    m.sessionManager.sendMessage.mockResolvedValue('sent-before');
    invoke(IPC.AGENT_SEND, 's1', 'hello', undefined, undefined, { uuid });
    await flush();
    expect(sender.send).toHaveBeenCalledWith(`${IPC.AGENT_EVENT}:s1`, expect.objectContaining({ message: expect.stringContaining('has it already'), uuid }));
  });

  it('says why when nothing was left to send', async () => {
    m.sessionManager.sendMessage.mockResolvedValue('nothing-to-send');
    invoke(IPC.AGENT_SEND, 's1', '');
    await flush();

    const channel = `${IPC.AGENT_EVENT}:s1`;
    expect(sender.send).toHaveBeenCalledWith(channel, { type: 'error', message: expect.stringMatching(/attachments were left out and nothing was typed/), undelivered: true });
    expect(sender.send).toHaveBeenCalledWith(channel, { type: 'process_exit' });
  });

  it('stays quiet when the message was delivered', async () => {
    m.sessionManager.sendMessage.mockResolvedValue(true);
    invoke(IPC.AGENT_SEND, 's1', 'hello');
    await flush();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('opens only web sign-in URLs for MCP servers', async () => {
    m.sessionManager.authenticateMcpServer.mockResolvedValue({ authUrl: 'https://auth.example.com/x' });
    await invoke(IPC.AGENT_MCP_AUTHENTICATE, 's1', 'srv');
    expect(shell.openExternal).toHaveBeenCalledWith('https://auth.example.com/x');

    vi.mocked(shell.openExternal).mockClear();
    m.sessionManager.authenticateMcpServer.mockResolvedValue({ authUrl: 'file:///C:/evil.hta' });
    await expect(invoke(IPC.AGENT_MCP_AUTHENTICATE, 's1', 'srv')).rejects.toThrow('non-http');
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('history', () => {
  const ev = (n: number): AgentEvent => ({ type: 'assistant_text', text: `h${n}` } as AgentEvent);

  it('passes paging straight through when there is no setup status', async () => {
    const page = { events: [ev(1)], totalCount: 9, startIndex: 8 };
    m.sessionManager.getEventHistoryPage.mockReturnValue(page);
    expect(await invoke(IPC.AGENT_HISTORY_PAGE, 's1', 1, 9)).toBe(page);
    expect(m.sessionManager.getEventHistoryPage).toHaveBeenCalledWith('s1', 1, 9);
  });

  it("waits a moment for a history that can't be read, and says so rather than give an empty page", async () => {
    const page = { events: [ev(1)], totalCount: 1, startIndex: 0 };
    const locked = () => { throw new HistoryUnreadableError(Object.assign(new Error('busy'), { code: 'EBUSY' })); };
    m.sessionManager.getEventHistoryPage.mockImplementationOnce(locked).mockReturnValue(page);
    expect(await invoke(IPC.AGENT_HISTORY_PAGE, 's1', 1)).toBe(page);

    m.sessionManager.getEventHistoryPage.mockImplementation(locked);
    await expect(invoke(IPC.AGENT_HISTORY_PAGE, 's1', 1)).rejects.toThrow("can't be read (EBUSY)");
  });

  it("gives the thread's tasks and files from its whole history", () => {
    m.sessionManager.getEventHistory.mockReturnValue([
      ev(0),
      { type: 'assistant_tool_use', toolName: 'TodoWrite', toolInput: { todos: [{ content: 'Ship', status: 'pending' }] }, toolUseId: 't', uuid: 'u' },
      { type: 'files_made', files: [{ path: 'a.pdf', kind: 'pdf', size: 1 }] },
    ] as AgentEvent[]);
    expect(invoke(IPC.AGENT_THREAD_ITEMS, 's1')).toEqual({
      tasks: [{ id: '0', content: 'Ship', status: 'pending' }],
      tasksEventIndex: 1,
      files: [{ kind: 'made', made: { path: 'a.pdf', kind: 'pdf', size: 1 }, eventIndex: 2 }],
    });
    expect(invoke(IPC.AGENT_THREAD_ITEMS, 42)).toEqual({ tasks: [], tasksEventIndex: null, files: [] });
  });

  it('pages over setup status and history as one list while setup runs', async () => {
    m.settings.getSettings.mockReturnValue({ autoInstallDeps: true });
    const withPkg = fs.mkdtempSync(path.join(tmp, 'pkg-'));
    fs.writeFileSync(path.join(withPkg, 'package.json'), '{}');
    m.worktreeManager.create.mockImplementation(async (c: { id: string; branchName: string }) => ({
      id: c.id, path: withPkg, branch: c.branchName, repoPath: '/repo', createdAt: 0,
    }));
    let finishInstall!: () => void;
    vi.mocked(installDependencies).mockImplementation(() => new Promise<void>((r) => { finishInstall = r; }));

    const { id } = await invoke(IPC.SESSION_CREATE, { repoPath: '/repo', branchName: '' });
    await vi.waitFor(() => expect(installDependencies).toHaveBeenCalled());
    // Two status events so far (creating worktree, installing), then history.
    m.sessionManager.getEventHistory.mockImplementation((sid: string) => (sid === id ? [ev(0), ev(1), ev(2)] : []));
    m.sessionManager.getEventHistoryCount.mockReturnValue(3);
    // As AgentSessionManager pages its own history (no setup status in it).
    m.sessionManager.getEventHistoryPage.mockImplementation((sid: string, limit: number, before?: number) => {
      const all = m.sessionManager.getEventHistory(sid) as AgentEvent[];
      const end = before !== undefined ? Math.min(before, all.length) : all.length;
      const start = Math.max(0, end - limit);
      return { events: all.slice(start, end), totalCount: all.length, startIndex: start };
    });
    const texts = (page: { events: AgentEvent[] }) => page.events.map((e) => (e as { text?: string; message?: string }).text ?? (e as { message?: string }).message);

    // The thread being set up has no agent yet: nothing running or asked.
    const idle = { midTurn: false, pendingPromptIds: [], agentLive: false };
    m.sessionManager.turnState.mockReturnValue(idle);

    expect(invoke(IPC.AGENT_HISTORY_COUNT, id)).toBe(5);
    const newest = await invoke(IPC.AGENT_HISTORY_PAGE, id, 2) as EventHistoryPage;
    expect(newest).toMatchObject({ totalCount: 5, startIndex: 3, turn: idle });
    expect(m.sessionManager.turnState).toHaveBeenCalledWith(id);
    expect(texts(newest)).toEqual(['h1', 'h2']);
    const older = await invoke(IPC.AGENT_HISTORY_PAGE, id, 2, 3) as EventHistoryPage;
    expect(older.startIndex).toBe(1);
    expect(texts(older)).toEqual(['Installing dependencies…', 'h0']);
    expect(texts(await invoke(IPC.AGENT_HISTORY_PAGE, id, 2, 1) as EventHistoryPage)).toEqual(['Creating worktree…']);

    // The setup status was sent with its place in it.
    expect(win.webContents.send.mock.calls.filter(([channel]) => channel === `${IPC.AGENT_EVENT}:${id}`).map(([, , index]) => index)).toEqual([0, 1]);

    // Search hits land in the same index space.
    m.sessionManager.searchEventHistory.mockReturnValue([{ eventIndex: 1 }]);
    expect(invoke(IPC.AGENT_HISTORY_SEARCH, id, 'h1', 10)[0].eventIndex).toBe(3);

    finishInstall();
    await lastSetup().promise;
    expect(texts({ events: invoke(IPC.AGENT_HISTORY, id) })).toEqual(['h0', 'h1', 'h2']);
  });

  it('hands the setup status to the new conversation, which keeps it in its history', async () => {
    let adopted: AgentEvent[] = [];
    let countDuringAdoption = -1;
    m.sessionManager.getEventHistoryCount.mockReturnValue(0);
    m.sessionManager.createSession.mockImplementation(async (opts: { id: string; adoptSetupEvents?: () => AgentEvent[] }) => {
      adopted = opts.adoptSetupEvents?.() ?? [];
      // Taken in the same tick: the prefixed index space no longer counts them.
      countDuringAdoption = invoke(IPC.AGENT_HISTORY_COUNT, opts.id);
    });
    await invoke(IPC.SESSION_CREATE, { repoPath: '/repo', branchName: '' });
    await lastSetup().promise;

    expect(adopted.map((e) => (e as { message: string }).message)).toEqual(['Creating worktree…', 'Starting agent…']);
    expect(countDuringAdoption).toBe(0);
  });

  it('cross-conversation search gives up once a newer search starts', async () => {
    // Each search takes longer than one 16ms slice, so the handler yields.
    m.sessionManager.searchEventHistory.mockImplementation(() => {
      const start = performance.now();
      while (performance.now() - start < 20) { /* busy */ }
      return [{ eventIndex: 0 }];
    });

    const first = invoke(IPC.AGENT_HISTORY_SEARCH_ALL, ['s1', 's2', 's3'], 'q');
    const second = invoke(IPC.AGENT_HISTORY_SEARCH_ALL, ['s1'], 'q');

    expect(await first).toEqual([]);
    expect(await second).toEqual([{ eventIndex: 0, sessionId: 's1' }]);
  });

  it('cross-conversation search matches words in any order, holding hits with the words together first', async () => {
    const byId: Record<string, object[]> = {
      new: [{ eventIndex: 4, kind: 'user', snippet: 'bug in login', wordsApart: true }],
      mid: [{ eventIndex: 3, kind: 'user', snippet: 'login bug' }],
      old: [{ eventIndex: 2, kind: 'user', snippet: 'the login bug' }],
    };
    m.sessionManager.searchEventHistory.mockImplementation((id: string) => byId[id] ?? []);

    // Holding only the words apart, `new` doesn't use up the two hits: `old` is still searched.
    const hits = await invoke(IPC.AGENT_HISTORY_SEARCH_ALL, ['new', 'mid', 'old'], 'login bug', 3, 2);
    expect(hits.map((h: { sessionId: string }) => h.sessionId)).toEqual(['mid', 'old']);
    expect(m.sessionManager.searchEventHistory).toHaveBeenCalledWith('old', 'login bug', 3, { mode: 'words' });

    const all = await invoke(IPC.AGENT_HISTORY_SEARCH_ALL, ['new', 'mid', 'old'], 'login bug', 3, 10);
    expect(all.map((h: { sessionId: string }) => h.sessionId)).toEqual(['mid', 'old', 'new']);
  });

  it("previews say when a thread's last turn was cut off, counting one left unfinished only with no agent running", async () => {
    const quit = [{ type: 'user_message', text: 'Run the tests' }, { type: 'turn_cut_off', reason: 'update', at: 5 }, { type: 'process_exit' }];
    const crashed = [{ type: 'user_message', text: 'Run the tests' }, { type: 'assistant_text', text: 'Running them' }];
    m.sessionManager.getEventHistory.mockReturnValue(crashed);
    m.sessionManager.storedPreview.mockImplementation(async (id: string) => threadPreview((id === 'quit' ? quit : crashed) as AgentEvent[], true));
    m.sessionManager.isLive.mockImplementation((id: string) => id === 'live');
    const previews = await (invoke(IPC.SESSION_PREVIEWS, ['quit', 'crashed', 'live']) as Promise<Record<string, SessionPreview>>);
    expect(previews.quit.cutOff).toEqual({ reason: 'update', at: 5 });
    expect(previews.crashed.cutOff).toEqual({ reason: 'unknown' });
    // Its turn is still running.
    expect(previews.live.cutOff).toBeUndefined();

    // One that starts while its log is read has its turn running too.
    m.sessionManager.isLive.mockReturnValueOnce(false).mockReturnValue(true);
    const { started } = await (invoke(IPC.SESSION_PREVIEWS, ['started']) as Promise<Record<string, SessionPreview>>);
    expect(started).toEqual({ firstPrompt: 'Run the tests', lastText: 'Running them' });
  });

  it('previews skip a conversation whose history cannot be read', async () => {
    m.sessionManager.storedPreview.mockImplementation(async (id: string) => {
      if (id === 'bad') throw new Error('locked log');
      return { firstPrompt: 'Hello there', lastText: 'Hello there' };
    });
    const previews = await (invoke(IPC.SESSION_PREVIEWS, ['ok', 'bad']) as Promise<Record<string, SessionPreview>>);
    expect(Object.keys(previews)).toEqual(['ok']);
    expect(previews.ok.firstPrompt).toBe('Hello there');
  });
});

// ─── Files ───

describe('file handlers', () => {
  const write = (rel: string, content: string | Buffer) => {
    const abs = path.join(wt, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
  };

  it('FILE_READ refuses paths outside the worktree, including a look-alike sibling folder', async () => {
    await expect(invoke(IPC.FILE_READ, 's1', '../outside.txt')).rejects.toThrow('Path traversal');
    const sibling = path.join(path.dirname(wt), `${path.basename(wt)}-evil`, 'x.txt');
    await expect(invoke(IPC.FILE_READ, 's1', sibling)).rejects.toThrow('Path traversal');
  });

  it('FILE_READ follows a link only to what is in the worktree', async () => {
    write('docs/a.txt', 'hello');
    const outside = path.join(path.dirname(wt), 'outside-links');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'x.txt'), 'not for a message');
    // Junctions: Windows makes those without extra rights.
    fs.symlinkSync(path.join(wt, 'docs'), path.join(wt, 'inside'), 'junction');
    fs.symlinkSync(outside, path.join(wt, 'out'), 'junction');

    expect(await invoke(IPC.FILE_READ, 's1', 'inside/a.txt')).toBe('hello');
    await expect(invoke(IPC.FILE_READ, 's1', 'out/x.txt')).rejects.toThrow('Path traversal');
    await expect(invoke(IPC.FILE_READ, 's1', 'out/')).rejects.toThrow('Path traversal');
    expect(await invoke(IPC.FILE_READ, 's1', 'out/no-such.txt')).toBeNull();
  });

  it('FILE_READ returns a file, and at most 100KB of a large one', async () => {
    write('small.txt', 'hello');
    expect(await invoke(IPC.FILE_READ, 's1', 'small.txt')).toBe('hello');

    write('big.txt', 'x'.repeat(150 * 1024));
    const text: string = await invoke(IPC.FILE_READ, 's1', 'big.txt');
    expect(text.startsWith('x'.repeat(100 * 1024))).toBe(true);
    expect(text.endsWith('\n... (truncated at 100KB)')).toBe(true);
    expect(text.length).toBe(100 * 1024 + '\n... (truncated at 100KB)'.length);
  });

  it('FILE_READ gives null for a name with no file, and fails for one it can\'t read', async () => {
    write('a.ts', 'x');
    expect(await invoke(IPC.FILE_READ, 's1', 'example.com')).toBeNull();
    expect(await invoke(IPC.FILE_READ, 's1', 'a.ts/b')).toBeNull();
    // Any other failure counts as a file that is there.
    await expect(invoke(IPC.FILE_READ, 's1', 'a\0b')).rejects.toThrow();
  });

  it('FILE_READ reads UTF-16 as text', async () => {
    write('le.log', Buffer.from('\uFEFFerror: café', 'utf16le'));
    write('be.log', Buffer.from('\uFEFFerror: café', 'utf16le').swap16());
    expect(await invoke(IPC.FILE_READ, 's1', 'le.log')).toBe('error: café');
    expect(await invoke(IPC.FILE_READ, 's1', 'be.log')).toBe('error: café');
  });

  it('FILE_READ cuts between characters', async () => {
    write('big.txt', `a${'é'.repeat(100 * 1024)}`);
    expect(await invoke(IPC.FILE_READ, 's1', 'big.txt')).not.toContain('\uFFFD');
  });

  it('FILE_READ says what a file that isn\'t text is, in place of its bytes', async () => {
    write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]));
    write('spec.pdf', '%PDF-1.7\n1 0 obj');
    write('data.bin', Buffer.from([1, 0, 2]));
    expect(await invoke(IPC.FILE_READ, 's1', 'logo.png')).toMatch(/^\(This is an image, .* Open it with your own tools/);
    expect(await invoke(IPC.FILE_READ, 's1', 'spec.pdf')).toMatch(/^\(This is a PDF, /);
    expect(await invoke(IPC.FILE_READ, 's1', 'data.bin')).toMatch(/^\(This is not a text file, /);
    write('icon.svg', '<svg/>');
    expect(await invoke(IPC.FILE_READ, 's1', 'icon.svg')).toBe('<svg/>');
  });

  it('FILE_READ on a folder lists the files under it', async () => {
    fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
    vi.mocked(git.listProjectFiles).mockResolvedValue(['src/a.ts', 'src/b/c.ts', 'srcx/d.ts', 'README.md']);
    expect(await invoke(IPC.FILE_READ, 's1', 'src/')).toBe('src/a.ts\nsrc/b/c.ts');
  });

  it('FILE_LIST adds each file\'s folders, folders first', async () => {
    vi.mocked(git.listProjectFiles).mockResolvedValue(['b.ts', 'src/x/y.ts', 'src/a.ts']);
    expect(await invoke(IPC.FILE_LIST, 's1')).toEqual(['src/', 'src/x/', 'b.ts', 'src/x/y.ts', 'src/a.ts']);
  });

  it('FILE_LINES skips large and binary files and serves the index for staged diffs', async () => {
    write('lines.ts', 'a\nb\n');
    expect(await invoke(IPC.FILE_LINES, 's1', 'lines.ts')).toEqual({ lines: ['a', 'b'] });

    write('huge.txt', Buffer.alloc(5 * 1024 * 1024, 'a'));
    expect(await invoke(IPC.FILE_LINES, 's1', 'huge.txt')).toBeNull();

    write('bin.dat', Buffer.from([0x50, 0x00, 0x01, 0x02]));
    expect(await invoke(IPC.FILE_LINES, 's1', 'bin.dat')).toBeNull();

    vi.mocked(git.blobLines).mockResolvedValue(['x', 'y']);
    expect(await invoke(IPC.FILE_LINES, 's1', 'lines.ts', true)).toEqual({ lines: ['x', 'y'] });
    expect(git.blobLines).toHaveBeenCalledWith(wt, '', 'lines.ts');
    // Over the limit or binary in the index too.
    vi.mocked(git.blobLines).mockResolvedValue(null);
    expect(await invoke(IPC.FILE_LINES, 's1', 'lines.ts', true)).toBeNull();
  });

  describe('reading a linked project for the Changes tab', () => {
    const linkWt = () => path.join(tmp, 'linked-wt');
    beforeEach(() => {
      fs.mkdirSync(linkWt(), { recursive: true });
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1'
        ? { ...wtInfo(), linked: [{ repoPath: '/b', path: linkWt(), branch: 'feat' }] }
        : undefined));
    });

    it("GIT_STATUS reads the linked worktree, without its stopped git operation, and nothing it doesn't link", async () => {
      vi.mocked(git.git).mockResolvedValue(' M lib/pay.ts\0');
      const result = await invoke(IPC.GIT_STATUS, 's1', { linkedRepo: '/b' });
      expect(result.entries.map((e: { filePath: string }) => e.filePath)).toEqual(['lib/pay.ts']);
      expect(vi.mocked(git.git).mock.calls.every(([, cwd]) => cwd === linkWt())).toBe(true);
      expect(git.gitOperation).not.toHaveBeenCalled();
      expect(await invoke(IPC.GIT_STATUS, 's1', { linkedRepo: '/elsewhere' })).toEqual({ entries: [] });
    });

    it('FILE_DIFF and FILE_LINES read files in the linked worktree, and keep to it', async () => {
      fs.writeFileSync(path.join(linkWt(), 'pay.ts'), 'one\ntwo\n');
      vi.mocked(git.fileDiff).mockResolvedValue('--- a/pay.ts\n+++ b/pay.ts\n@@ -1 +1 @@\n-old\n+one\n');
      expect(await invoke(IPC.FILE_DIFF, 's1', 'pay.ts', false, { linkedRepo: '/b' })).toMatchObject({ kind: 'text' });
      expect(git.fileDiff).toHaveBeenCalledWith(linkWt(), 'pay.ts', { staged: false, renamedFrom: undefined });
      expect(await invoke(IPC.FILE_LINES, 's1', 'pay.ts', false, { linkedRepo: '/b' })).toEqual({ lines: ['one', 'two'] });
      await expect(invoke(IPC.FILE_DIFF, 's1', '../wt/secret.ts', false, { linkedRepo: '/b' })).rejects.toThrow();
      await expect(invoke(IPC.FILE_DIFF, 's1', 'pay.ts', false, { linkedRepo: '/elsewhere' })).rejects.toThrow('Worktree not found');
    });

    it('FILE_OPEN_IN_EDITOR opens a file in the linked worktree, and nothing outside it', async () => {
      await expect(invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', '../wt/a.ts', undefined, { linkedRepo: '/b' })).rejects.toThrow("outside this thread's folders");
      // Named in full, as the agent does in the thread: no project given.
      const pay = path.join(linkWt(), 'pay.ts');
      fs.writeFileSync(pay, 'one\n');
      vi.mocked(launchEditor).mockReset().mockResolvedValue(true);
      await invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', pay);
      expect(launchEditor).toHaveBeenCalledWith('code', pay, undefined);
      await expect(invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', path.join(tmp, 'other.ts'))).rejects.toThrow("outside this thread's folders");
      // Nor through a link in it.
      fs.mkdirSync(path.join(tmp, 'elsewhere'));
      fs.writeFileSync(path.join(tmp, 'elsewhere', 'a.ts'), '');
      fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(linkWt(), 'out'), 'junction');
      await expect(invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', path.join(linkWt(), 'out', 'a.ts'))).rejects.toThrow("outside this thread's folders");
      expect(launchEditor).toHaveBeenCalledTimes(1);
    });

    it("opens, shows and saves the thread's files there, and nothing outside its worktrees", async () => {
      const notes = path.join(linkWt(), 'notes.md');
      fs.writeFileSync(notes, '# Hi');
      fs.writeFileSync(path.join(tmp, 'other.md'), '# Other');
      expect(await invoke(IPC.WORKTREE_FILE_OPEN, 's1', notes)).toEqual({ kind: 'markdown', content: '# Hi' });
      expect(await invoke(IPC.WORKTREE_FILE_OPEN, 's1', path.join(tmp, 'other.md'))).toEqual({ kind: 'missing' });
      expect(await invoke(IPC.WORKTREE_FILE_SHOW_IN_FOLDER, 's1', notes)).toBe(true);
      expect(await invoke(IPC.WORKTREE_FILE_SHOW_IN_FOLDER, 's1', path.join(tmp, 'other.md'))).toBe(false);
      // The Preview tab only loads files from the thread's own worktree.
      const page = path.join(linkWt(), 'report.html');
      fs.writeFileSync(page, '<p>');
      vi.mocked(shell.showItemInFolder).mockClear();
      expect(await invoke(IPC.WORKTREE_FILE_OPEN, 's1', page)).toEqual({ kind: 'shown' });
      expect(shell.showItemInFolder).toHaveBeenCalledWith(fs.realpathSync.native(page));
    });
  });

  it('FILE_DIFF: images get a thumbnail view, untracked files a synthesized diff', async () => {
    write('img/logo.png', Buffer.from([1, 2, 3]));
    vi.mocked(git.imageAt).mockResolvedValue(Buffer.from([4, 5]));
    expect(await invoke(IPC.FILE_DIFF, 's1', 'img/logo.png')).toEqual({
      kind: 'image', before: 'data:image/png;base64,BAU=', after: 'data:image/png;base64,AQID',
    });
    expect(git.imageAt).toHaveBeenCalledWith(wt, '', 'img/logo.png');

    write('new.ts', 'hi\n');
    vi.mocked(git.fileDiff).mockResolvedValue('');
    expect(await invoke(IPC.FILE_DIFF, 's1', 'new.ts')).toEqual({
      kind: 'text', patch: '--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,1 @@\n+hi',
    });
    // A staged diff that is empty really is empty.
    expect(await invoke(IPC.FILE_DIFF, 's1', 'new.ts', true)).toEqual({ kind: 'text', patch: '' });
  });

  it('FILE_DIFF never shows a tracked file as new: an empty diff is no change, a failed one an error', async () => {
    write('a.ts', 'all of the file\n');
    vi.mocked(git.isTracked).mockResolvedValue(true);
    vi.mocked(git.fileDiff).mockResolvedValue('');
    expect(await invoke(IPC.FILE_DIFF, 's1', 'a.ts')).toEqual({ kind: 'text', patch: '' });
    expect(git.isTracked).toHaveBeenCalledWith(wt, 'a.ts');

    vi.mocked(git.fileDiff).mockRejectedValue(new Error('index.lock exists'));
    await expect(invoke(IPC.FILE_DIFF, 's1', 'a.ts')).rejects.toThrow('index.lock exists');
  });

  it('FILE_DIFF still shows a new file whose diff fails, and skips one too large to read', async () => {
    write('new.ts', 'hi\n');
    vi.mocked(git.fileDiff).mockRejectedValue(new Error('fatal'));
    expect(await invoke(IPC.FILE_DIFF, 's1', 'new.ts')).toEqual({
      kind: 'text', patch: '--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,1 @@\n+hi',
    });

    write('big.log', Buffer.alloc(5 * 1024 * 1024, 'a'));
    vi.mocked(git.fileDiff).mockResolvedValue('');
    expect(await invoke(IPC.FILE_DIFF, 's1', 'big.log')).toEqual({ kind: 'tooLarge', bytes: 5 * 1024 * 1024 });
  });

  it('FILE_DIFF does not send a patch over the size limit to the window', async () => {
    const patch = `@@ -1 +1 @@\n-a\n+${'b'.repeat(5 * 1024 * 1024)}\n`;
    vi.mocked(git.fileDiff).mockResolvedValue(patch);
    expect(await invoke(IPC.FILE_DIFF, 's1', 'bundle.js')).toEqual({ kind: 'tooLarge', bytes: Buffer.byteLength(patch) });

    vi.mocked(git.fileDiff).mockResolvedValue('@@ -1 +1 @@\n-a\n+b\n');
    expect(await invoke(IPC.FILE_DIFF, 's1', 'bundle.js')).toEqual({ kind: 'text', patch: '@@ -1 +1 @@\n-a\n+b\n' });

    // Git was stopped at the limit (gitPatch), so the size is only that.
    vi.mocked(git.fileDiff).mockResolvedValue(null);
    expect(await invoke(IPC.FILE_DIFF, 's1', 'bundle.js')).toEqual({ kind: 'tooLarge', bytes: git.MAX_TEXT_FILE_BYTES, atLeast: true });

    // A new file under the limit whose patch, a '+' on every line, is over it.
    write('lines.txt', 'a\n'.repeat(1_900_000));
    vi.mocked(git.fileDiff).mockResolvedValue('');
    expect(await invoke(IPC.FILE_DIFF, 's1', 'lines.txt')).toMatchObject({ kind: 'tooLarge' });
  });

  it('FILE_DIFF diffs the commits since the merge base in branch scope', async () => {
    vi.mocked(git.resolveMergeBase).mockResolvedValue({ ref: 'main', mergeBase: 'abc123' });
    vi.mocked(git.fileDiffBetween).mockResolvedValue('@@ -1 +1 @@\n-a\n+b\n');

    expect(await invoke(IPC.FILE_DIFF, 's1', 'src/a.ts', false, { base: 'main' })).toEqual({
      kind: 'text', patch: '@@ -1 +1 @@\n-a\n+b\n',
    });
    expect(git.fileDiffBetween).toHaveBeenCalledWith(wt, 'abc123', 'HEAD', 'src/a.ts', undefined);

    // Never drawn from the working file: a failed diff is an error.
    write('src/a.ts', 'all of the file\n');
    vi.mocked(git.fileDiffBetween).mockRejectedValue(new Error('fatal'));
    await expect(invoke(IPC.FILE_DIFF, 's1', 'src/a.ts', false, { base: 'main' })).rejects.toThrow('fatal');
  });

  it('FILE_REVERT strips container and host prefixes and passes staged as a boolean', async () => {
    await invoke(IPC.FILE_REVERT, 's1', '/workspace/src/a.ts');
    expect(git.revertFile).toHaveBeenLastCalledWith(wt, 'src/a.ts', false, undefined, false);

    await invoke(IPC.FILE_REVERT, 's1', path.join(wt, 'src', 'b.ts'), 'yes');
    expect(git.revertFile).toHaveBeenLastCalledWith(wt, path.join('src', 'b.ts'), false, undefined, false);

    await invoke(IPC.FILE_REVERT, 's1', 'src/c.ts', true);
    expect(git.revertFile).toHaveBeenLastCalledWith(wt, 'src/c.ts', true, undefined, false);

    await invoke(IPC.FILE_REVERT, 's1', 'src/d.ts', false, undefined, true);
    expect(git.revertFile).toHaveBeenLastCalledWith(wt, 'src/d.ts', false, undefined, true);

    await expect(invoke(IPC.FILE_REVERT, 's1', '../../etc/passwd')).rejects.toThrow('Path traversal');
  });

  it("FILE_REVERT checks a rename's old path like the new one", async () => {
    await invoke(IPC.FILE_REVERT, 's1', 'src/new.ts', true, '/workspace/src/old.ts');
    expect(git.revertFile).toHaveBeenLastCalledWith(wt, 'src/new.ts', true, 'src/old.ts', false);

    vi.mocked(git.revertFile).mockClear();
    await expect(invoke(IPC.FILE_REVERT, 's1', 'src/new.ts', true, '../../etc/passwd')).rejects.toThrow('Path traversal');
    expect(git.revertFile).not.toHaveBeenCalled();
  });

  it('FILE_OPEN_IN_EDITOR tries VS Code, then Cursor, then shows the file in its folder without running it', async () => {
    write('src/a.bat', 'echo hi');
    vi.mocked(launchEditor).mockResolvedValue(false);
    await invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', 'src/a.bat', 12);

    const resolved = path.join(wt, 'src', 'a.bat');
    expect(launchEditor).toHaveBeenNthCalledWith(1, 'code', resolved, 12);
    expect(launchEditor).toHaveBeenNthCalledWith(2, 'cursor', resolved, 12);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(resolved);
    expect(shell.openPath).not.toHaveBeenCalled();

    await expect(invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', 'src/gone.ts')).rejects.toThrow('Could not open the file: it is gone');
  });

  it('FILE_OPEN_IN_EDITOR opens Markdown in its default app when there is no editor, or shows it without one', async () => {
    write('notes.md', '# Notes');
    const resolved = path.join(wt, 'notes.md');
    vi.mocked(launchEditor).mockResolvedValue(false);
    await invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', 'notes.md');
    expect(shell.openPath).toHaveBeenCalledWith(resolved);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();

    vi.mocked(shell.openPath).mockResolvedValue('No application is associated');
    await invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', 'notes.md');
    expect(shell.showItemInFolder).toHaveBeenCalledWith(resolved);
  });

  it('FILE_OPEN_IN_EDITOR stops at the first editor that opens', async () => {
    vi.mocked(launchEditor).mockResolvedValue(true);
    await invoke(IPC.FILE_OPEN_IN_EDITOR, 's1', 'src/a.ts');
    expect(launchEditor).toHaveBeenCalledTimes(1);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('refuses file requests for an unknown conversation', async () => {
    await expect(invoke(IPC.FILE_READ, 'nope', 'a.ts')).rejects.toThrow('Worktree not found');
    await expect(invoke(IPC.FILE_LIST, 'nope')).rejects.toThrow('Worktree not found');
    expect(await invoke(IPC.FILE_LINES, 'nope', 'a.ts')).toBeNull();
  });
});

// ─── Git ───

describe('git handlers', () => {
  /** GIT_STATUS with nothing changed. */
  const clean = { entries: [], changed: [], uncommitted: 0 };

  it('refuse refs git would read as options', async () => {
    expect(await invoke(IPC.GIT_LOG_COMMITS, 's1', '--output=x', 'main')).toEqual([]);
    expect(await invoke(IPC.GIT_LOG_COMMITS, 's1', 'feat', '-p')).toEqual([]);
    expect(await invoke(IPC.GIT_REBASE, 's1', '--exec=calc')).toMatchObject({ success: false });
    expect(await invoke(IPC.GIT_REBASE, 's1', ' --exec=calc')).toMatchObject({ success: false });
    expect(await invoke(IPC.GIT_SQUASH, 's1', '-b', 'msg')).toMatchObject({ success: false });
    expect(git.logCommits).not.toHaveBeenCalled();
    expect(git.rebaseOnto).not.toHaveBeenCalled();
    expect(git.squashSince).not.toHaveBeenCalled();
  });

  describe('GIT_REBASE', () => {
    beforeEach(() => {
      m.worktreeManager.checkoutSharers.mockResolvedValue(['s1']);
      vi.mocked(git.rebaseOnto).mockResolvedValue({ success: true });
      vi.mocked(git.knownDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.remoteTrackingRef).mockImplementation(async (_cwd, branch) => `origin/${branch}`);
      // main is checked out in the project folder, as it often is.
      vi.mocked(git.worktreeBranches).mockResolvedValue(new Map([['main', '/repo'], ['next', '/wt/n'], ['other', '/wt/o']]));
    });
    const onto = async (branch: string) => {
      await invoke(IPC.GIT_REBASE, 's1', branch);
      return vi.mocked(git.rebaseOnto).mock.lastCall;
    };

    it('fetches the branch first when origin has it', async () => {
      m.worktreeManager.fetchBranch.mockResolvedValueOnce('could not resolve host');
      expect(await onto('main')).toEqual([wt, 'main', { takeOrigins: true, fetchFailed: true }]);
      expect(m.worktreeManager.fetchBranch).toHaveBeenCalledExactlyOnceWith('/repo', 'main');

      vi.mocked(git.remoteTrackingRef).mockResolvedValueOnce(null);
      expect(await onto('grove/ab12')).toEqual([wt, 'grove/ab12', { takeOrigins: true, fetchFailed: false }]);
      expect(m.worktreeManager.fetchBranch).toHaveBeenCalledTimes(1);
    });

    it("takes origin's copy of the base branch, and not of one another worktree has checked out", async () => {
      m.settings.getSettings.mockReturnValue({ projectSettings: { '/repo': { baseBranch: 'next' } } });
      expect(await onto('next')).toEqual([wt, 'next', { takeOrigins: true, fetchFailed: false }]);
      m.worktreeManager.fetchBranch.mockClear();
      expect(await onto('other')).toEqual([wt, 'other', { takeOrigins: false, fetchFailed: false }]);
      expect(m.worktreeManager.fetchBranch).not.toHaveBeenCalled();
    });

    it('takes a branch that is gone from origin for no failed fetch', async () => {
      m.worktreeManager.fetchBranch.mockResolvedValueOnce("fatal: couldn't find remote ref refs/heads/done");
      expect(await onto('done')).toEqual([wt, 'done', { takeOrigins: true, fetchFailed: false }]);
    });

    it('waits, as a squash and a pick do, for an agent there that started during the fetch', async () => {
      m.worktreeManager.checkoutSharers.mockResolvedValue(['s1', 's2']);
      m.worktreeManager.fetchBranch.mockImplementationOnce(async () => {
        m.sessionManager.isWorking.mockImplementation((id: string) => id === 's2');
        return null;
      });
      const busy = { success: false, error: 'An agent is working in this checkout. Wait for it to finish, then try again.' };
      expect(await invoke(IPC.GIT_REBASE, 's1', 'main')).toEqual(busy);
      expect(await invoke(IPC.GIT_SQUASH, 's1', 'main', 'msg')).toEqual(busy);
      expect(await invoke(IPC.GIT_CHERRY_PICK, 's1', 'abc1234')).toEqual(busy);
      expect(git.rebaseOnto).not.toHaveBeenCalled();
      expect(git.squashSince).not.toHaveBeenCalled();
      expect(git.cherryPick).not.toHaveBeenCalled();
    });
  });

  it('GIT_STATUS branch scope explains a missing base or merge base', async () => {
    vi.mocked(git.git).mockResolvedValue('');
    expect(await invoke(IPC.GIT_STATUS, 's1', { scope: 'branch' })).toEqual({ ...clean, scopeError: 'No base branch' });

    vi.mocked(git.resolveMergeBase).mockResolvedValue(null);
    expect(await invoke(IPC.GIT_STATUS, 's1', { scope: 'branch', base: 'main' }))
      .toEqual({ ...clean, scopeError: 'No merge base with main' });
  });

  it('GIT_STATUS branch scope reads the commits in one call, and the status beside it', async () => {
    vi.mocked(git.resolveMergeBase).mockResolvedValue({ ref: 'origin/main', mergeBase: 'mb' });
    const commits = [{ sha: 'c'.repeat(40), shortSha: 'ccccccc', subject: 'Edit a' }];
    vi.mocked(git.commitsSince).mockResolvedValueOnce(commits);
    const [from, to] = ['a'.repeat(40), 'b'.repeat(40)];
    vi.mocked(git.git).mockImplementation(async (args: string[]) => {
      if (args[0] === 'diff') return `:100644 100644 ${from} ${to} M\0src/a.ts\x003\t1\tsrc/a.ts\0`;
      if (args[0] === 'status') return '?? new.ts\0';
      return '';
    });

    const result = await invoke(IPC.GIT_STATUS, 's1', { scope: 'branch', base: 'main', asPr: true });

    expect(git.resolveMergeBase).toHaveBeenCalledWith(wt, 'main', { timeout: undefined, asPr: true });
    expect(result).toEqual({
      entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false, additions: 3, deletions: 1, contentHash: `100644 ${from}-100644 ${to}` }],
      changed: [{ filePath: 'src/a.ts', committed: true }, { filePath: 'new.ts', uncommitted: true }],
      committed: 1, uncommitted: 1, baseRef: 'origin/main', commits,
    });
    expect(git.commitsSince).toHaveBeenCalledWith(wt, 'origin/main', { timeout: undefined });
    expect(git.git).toHaveBeenCalledTimes(2);
    expect(git.git).toHaveBeenCalledWith(['diff', ...git.DRAWN_DIFF, '--raw', '--no-abbrev', '--numstat', '-z', 'mb', 'HEAD'], wt, { timeout: undefined });
    // Without the index lock, so a git command run in the terminal meanwhile
    // can't fail on it.
    expect(git.git).toHaveBeenCalledWith(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=untracked'], wt, { optionalLocks: false });
  });

  it('GIT_STATUS says git was stopped for taking too long, never that there is nothing', async () => {
    m.worktreeManager.getWorktree.mockReturnValue({ path: '/wt', repoPath: '/repo' });
    const seen: unknown[] = [];
    vi.mocked(git.git).mockImplementation(async (_args, _cwd, { timeout } = {}) => {
      seen.push(backgroundFor());
      throw Object.assign(new Error(`Command timed out after ${timeout ?? 300_000} milliseconds: git status`), { timedOut: true, skipped: !timeout });
    });
    expect(await invoke(IPC.GIT_STATUS, 's1')).toEqual({ entries: [], error: "git was still reading after 5 minutes, so it was stopped. The project's drive may be slow or not answering." });
    await invoke(IPC.GIT_STATUS, 's1', { waiting: true });
    // A check with its own limit is one someone waits on, and says so itself.
    expect(await invoke(IPC.GIT_STATUS, 's1', { timeout: 15_000 })).toMatchObject({ error: expect.stringContaining('timed out') });
    expect(seen).toEqual([{ repo: '/repo', awaited: false }, { repo: '/repo', awaited: true }, { repo: '/repo', awaited: true }]);
  });

  it('BRANCH_DEFAULT stops when the status would, and says the same', async () => {
    const stopped = Object.assign(new Error('Command timed out'), { timedOut: true });
    for (const [channel, read] of [[IPC.BRANCH_DEFAULT, git.getDefaultBranch], [IPC.BRANCH_DEFAULT_KNOWN, git.knownDefaultBranch]] as const) {
      vi.mocked(read).mockRejectedValueOnce(stopped);
      await expect(invoke(channel, '/repo')).rejects.toThrow(/^git was still reading after 5 minutes, so it was stopped\./);
      expect(read).toHaveBeenLastCalledWith('/repo', { timeout: 300_000 });
      vi.mocked(read).mockResolvedValueOnce('develop');
      expect(await invoke(channel, '/repo')).toBe('develop');
    }
  });

  it("GIT_STATUS lists what is uncommitted when the commits can't be read, but keeps the last status when git was skipped", async () => {
    vi.mocked(git.git).mockImplementation(async (args: string[]) => (args[0] === 'status' ? '?? new.ts\0' : ''));
    vi.mocked(git.hashWorkingFiles).mockResolvedValue(new Map());
    vi.mocked(git.resolveMergeBase).mockRejectedValue(new Error('timed out'));
    const result = await invoke(IPC.GIT_STATUS, 's1', { base: 'main' });
    expect(result).toMatchObject({ entries: [{ filePath: 'new.ts' }], uncommitted: 1 });
    expect(result).not.toHaveProperty('committed');
    // Committed has nothing to show without them.
    expect(await invoke(IPC.GIT_STATUS, 's1', { scope: 'branch', base: 'main' })).toEqual({ entries: [], error: 'timed out' });

    vi.mocked(git.resolveMergeBase).mockRejectedValue(Object.assign(new Error('Skipped'), { skipped: true }));
    await expect(invoke(IPC.GIT_STATUS, 's1', { base: 'main' })).rejects.toThrow('Skipped');
  });

  it('GIT_STATUS hashes the files beside a conflicted one that is gone, rather than none', async () => {
    for (const file of ['kept.txt', 'a.ts']) fs.writeFileSync(path.join(wt, file), 'x');
    try {
      vi.mocked(git.git).mockImplementation(async (args: string[]) => (args[0] === 'status' ? 'DD gone.txt\0UU kept.txt\0 M a.ts\0' : ''));
      vi.mocked(git.hashWorkingFiles).mockResolvedValue(new Map([['kept.txt', 'h1'], ['a.ts', 'h2']]));

      const result = await invoke(IPC.GIT_STATUS, 's1');

      // One missing path would fail the whole hash-object call.
      // In any order: they are looked up side by side.
      expect(vi.mocked(git.hashWorkingFiles).mock.lastCall?.[1].toSorted()).toEqual(['a.ts', 'kept.txt']);
      expect(result.entries.map((e: GitStatusEntry) => [e.filePath, e.contentHash])).toEqual([
        ['gone.txt', 'deleted'], ['kept.txt', 'h1'], ['a.ts', 'h2'],
      ]);
    } finally {
      for (const file of ['kept.txt', 'a.ts']) fs.rmSync(path.join(wt, file));
    }
  });

  it('GIT_STATUS says what is staged, read before the list, and GIT_COMMIT takes it back', async () => {
    const order: string[] = [];
    vi.mocked(git.readStaged).mockImplementation(async () => { order.push('staged'); return ':staged a.ts'; });
    vi.mocked(git.git).mockImplementation(async (args: string[]) => { order.push(args[0]); return ''; });
    expect(await invoke(IPC.GIT_STATUS, 's1')).toEqual({ entries: [], changed: [], uncommitted: 0, stagedAs: ':staged a.ts' });
    expect(order).toEqual(['staged', 'status']);

    vi.mocked(git.commit).mockResolvedValueOnce('The commit was made, but');
    expect(await invoke(IPC.GIT_COMMIT, 's1', 'Fix it', ':staged a.ts')).toBe('The commit was made, but');
    expect(git.commit).toHaveBeenCalledWith(wt, 'Fix it', ':staged a.ts');

    // What is staged is read once, for the commit and the rows' hashes both.
    vi.mocked(git.git).mockImplementation(async (args: string[]) => (args[0] === 'status' ? 'M  a.ts\0' : ''));
    vi.mocked(git.readStaged).mockClear().mockResolvedValue(':100644 100644 aa bb M\0a.ts\0');
    vi.mocked(git.hashWorkingFiles).mockResolvedValue(new Map());
    expect((await invoke(IPC.GIT_STATUS, 's1')).entries).toMatchObject([{ filePath: 'a.ts', staged: true, contentHash: '100644 aa-100644 bb' }]);
    expect(git.readStaged).toHaveBeenCalledTimes(1);
    expect(vi.mocked(git.git).mock.calls.some(([args]) => args.includes('--cached'))).toBe(false);
  });

  it('AGENT_CHECKPOINT_FILE_DIFF passes on the name a renamed file had, in the worktree only', async () => {
    await invoke(IPC.AGENT_CHECKPOINT_FILE_DIFF, 's1', 'u1', 'turn', 'new.ts', 'src/old.ts');
    expect(m.sessionManager.getCheckpointFileDiff).toHaveBeenCalledWith('s1', 'u1', 'turn', 'new.ts', 'src/old.ts');
    await expect(invoke(IPC.AGENT_CHECKPOINT_FILE_DIFF, 's1', 'u1', 'turn', 'new.ts', '../old.ts')).rejects.toThrow('Path traversal');
  });

  it('GIT_STATUS reports a merge or rebase stopped part way, in either scope', async () => {
    const rebase = { kind: 'rebase' as const, branch: 'feat', incoming: 'main', step: 1, total: 2 };
    vi.mocked(git.gitOperation).mockResolvedValue(rebase);
    vi.mocked(git.git).mockImplementation((args: string[]) => Promise.resolve(args[0] === 'status' ? 'UU a.ts\0' : ''));
    vi.mocked(git.hashWorkingFiles).mockResolvedValue(new Map([['a.ts', 'h1']]));

    expect(await invoke(IPC.GIT_STATUS, 's1')).toMatchObject({ operation: rebase });
    expect(await invoke(IPC.GIT_STATUS, 's1', { scope: 'branch' })).toMatchObject({ entries: [], scopeError: 'No base branch', operation: rebase, conflicts: 1 });
  });

  it('GIT_STATUS gives a timeout to each git command, and skips the merge or rebase check', async () => {
    vi.mocked(git.git).mockImplementation(async (args: string[]) => (args[0] === 'status' ? ' M a.ts\0' : ''));
    vi.mocked(git.hashWorkingFiles).mockResolvedValue(new Map([['a.ts', 'h1']]));
    fs.writeFileSync(path.join(wt, 'a.ts'), 'a');

    await invoke(IPC.GIT_STATUS, 's1', { timeout: 15_000 });

    expect(git.git).toHaveBeenCalledWith(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=untracked'], wt, { optionalLocks: false, timeout: 15_000 });
    expect(git.git).toHaveBeenCalledWith(['diff', ...git.DRAWN_DIFF, '--raw', '--no-abbrev', '--numstat', '-z', 'HEAD', '--', ':(literal)a.ts'], wt, { timeout: 15_000 });
    expect(git.hashWorkingFiles).toHaveBeenCalledWith(wt, ['a.ts'], { timeout: 15_000 });
    // It runs git with no time limit, and the delete checks don't read it.
    expect(git.gitOperation).not.toHaveBeenCalled();
  });

  it('GIT_STATUS ignores a timeout that isn\'t a positive number', async () => {
    vi.mocked(git.git).mockResolvedValue('');
    await invoke(IPC.GIT_STATUS, 's1', { timeout: -1 });
    await invoke(IPC.GIT_STATUS, 's1', { timeout: '15000' });
    for (const call of vi.mocked(git.git).mock.calls) expect(call[2]?.timeout).toBeUndefined();
  });

  it('GIT_BRANCH_COMMITS answers, rather than throws, when it can\'t list them', async () => {
    vi.mocked(git.branchCommits).mockResolvedValueOnce([{ subject: 's', body: '' }]);
    expect(await invoke(IPC.GIT_BRANCH_COMMITS, 's1', 'main', { timeout: 15_000 })).toEqual({ commits: [{ subject: 's', body: '' }] });
    expect(git.branchCommits).toHaveBeenCalledWith(wt, 'main', { timeout: 15_000, branch: wtInfo().branch });

    vi.mocked(git.branchCommits).mockResolvedValueOnce([]);
    await invoke(IPC.GIT_BRANCH_COMMITS, 's1', 'main', { merged: ['abc', 7] });
    expect(git.branchCommits).toHaveBeenLastCalledWith(wt, 'main', { timeout: undefined, branch: wtInfo().branch, merged: ['abc'] });

    vi.mocked(git.branchCommits).mockRejectedValueOnce(new git.MissingBaseError('develop'));
    expect(await invoke(IPC.GIT_BRANCH_COMMITS, 's1', 'develop')).toEqual({ commits: [], error: 'No branch named develop', missingBase: true });

    vi.mocked(git.branchCommits).mockRejectedValueOnce(new Error('fatal: bad object'));
    expect(await invoke(IPC.GIT_BRANCH_COMMITS, 's1', 'main')).toEqual({ commits: [], error: 'fatal: bad object' });
  });

  it("GIT_STATUS counts commits on no branch only when asked, and says so when it can't", async () => {
    vi.mocked(git.git).mockResolvedValue('');
    vi.mocked(git.looseCommits).mockResolvedValueOnce(2);
    vi.mocked(submoduleCommits).mockResolvedValueOnce(3);
    expect(await invoke(IPC.GIT_STATUS, 's1')).toEqual(clean);
    expect(git.looseCommits).not.toHaveBeenCalled();
    expect(await invoke(IPC.GIT_STATUS, 's1', { loose: true, timeout: 15_000 })).toEqual({ ...clean, loose: 2, submoduleCommits: 3 });
    expect(submoduleCommits).toHaveBeenCalledWith(wt, { timeout: 15_000 });
    // New files in a submodule go with it too: they show as a change to it.
    const statusArgs = vi.mocked(git.git).mock.calls.map(([args]) => args.at(-1));
    expect(statusArgs).toEqual(['--ignore-submodules=untracked', '--ignore-submodules=none']);
    expect(git.looseCommits).toHaveBeenCalledWith(wt, { timeout: 15_000 });

    vi.mocked(git.looseCommits).mockRejectedValueOnce(new Error('timed out'));
    expect(await invoke(IPC.GIT_STATUS, 's1', { loose: true })).toEqual({ entries: [], error: 'timed out' });

    // And what git ignores that goes with it, changed copies apart.
    vi.mocked(ignoredFiles).mockResolvedValueOnce({ ignored: ['.env', 'dist/'], changedCopies: ['.env'] });
    expect(await invoke(IPC.GIT_STATUS, 's1', { loose: true })).toMatchObject({ ignored: ['.env', 'dist/'], changedCopies: ['.env'] });
    expect(ignoredFiles).toHaveBeenLastCalledWith(wt, '/repo', ['.env'], { timeout: undefined });
  });

  it('GIT_STATUS reads as no operation when checking for one fails', async () => {
    vi.mocked(git.gitOperation).mockRejectedValue(new Error('boom'));
    vi.mocked(git.git).mockResolvedValue('');
    expect(await invoke(IPC.GIT_STATUS, 's1')).toEqual(clean);
  });

  it('continues or aborts an operation in the thread\'s worktree, but not while the agent works', async () => {
    m.worktreeManager.checkoutSharers.mockResolvedValue(['s1']);
    await invoke(IPC.GIT_OPERATION_CONTINUE, 's1', 'rebase');
    expect(git.continueGitOperation).toHaveBeenCalledWith(wt, 'rebase');
    await invoke(IPC.GIT_OPERATION_ABORT, 's1', 'merge');
    expect(git.abortGitOperation).toHaveBeenCalledWith(wt, 'merge');

    m.sessionManager.isWorking.mockReturnValue(true);
    await expect(invoke(IPC.GIT_OPERATION_ABORT, 's1', 'merge')).rejects.toThrow('Wait for the agent to finish.');
    expect(git.abortGitOperation).toHaveBeenCalledTimes(1);
  });

  it('changes no files under another thread working in the same folder', async () => {
    m.worktreeManager.checkoutSharers.mockResolvedValue(['s1', 's2']);
    m.sessionManager.isWorking.mockImplementation((id: string) => id === 's2');
    const refused = 'Another thread in this folder is working. Wait for it to finish, then try again.';

    await expect(invoke(IPC.GIT_OPERATION_CONTINUE, 's1', 'rebase')).rejects.toThrow(refused);
    await expect(invoke(IPC.GIT_OPERATION_ABORT, 's1', 'rebase')).rejects.toThrow(refused);
    await expect(invoke(IPC.AGENT_REWIND, 's1', 'u1')).rejects.toThrow(refused);
    await expect(invoke(IPC.AGENT_BRING_BACK_FILES, 's1', 'copy')).rejects.toThrow(refused);
    expect(git.continueGitOperation).not.toHaveBeenCalled();
    expect(git.abortGitOperation).not.toHaveBeenCalled();
    expect(m.sessionManager.rewindFiles).not.toHaveBeenCalled();
    expect(m.sessionManager.bringBackFiles).not.toHaveBeenCalled();

    // Its files stay as they are.
    await invoke(IPC.AGENT_REWIND, 's1', 'u1', { conversationOnly: true });
    expect(m.sessionManager.rewindFiles).toHaveBeenCalledWith('s1', 'u1', { conversationOnly: true });
    // A turn of its own doesn't stop a rewind, which stops that turn.
    m.sessionManager.isWorking.mockImplementation((id: string) => id === 's1');
    await invoke(IPC.AGENT_REWIND, 's1', 'u1');
    expect(m.sessionManager.rewindFiles).toHaveBeenLastCalledWith('s1', 'u1', undefined);
  });

  it('GIT_STATUS says so when git fails, rather than reading as a clean tree', async () => {
    vi.mocked(git.git).mockRejectedValue(new Error('not a git repository'));
    expect(await invoke(IPC.GIT_STATUS, 's1')).toEqual({ entries: [], error: 'not a git repository' });
  });

  it('GIT_SYNC_STATUS fails when git does, rather than say there is nothing to push', async () => {
    vi.mocked(git.syncStatus).mockRejectedValueOnce(new Error('boom'));
    await expect(invoke(IPC.GIT_SYNC_STATUS, 's1')).rejects.toThrow('boom');
  });

  it("GIT_SYNC_STATUS counts against the PR's head it is given, and takes nothing else for one", async () => {
    vi.mocked(git.syncStatus).mockResolvedValue({ upstream: null, ahead: 1, behind: 0 });
    const pr = { headSha: 'a'.repeat(40), headRefName: 'feat', mergedInto: 'main' };
    await invoke(IPC.GIT_SYNC_STATUS, 's1', pr);
    expect(git.syncStatus).toHaveBeenLastCalledWith(wt, { pr });
    // A time as git reads one, or none.
    for (const [endedAt, as] of [['2026-06-01T12:00:00Z', '2026-06-01T12:00:00.000Z'], ['yesterday --all', undefined]]) {
      await invoke(IPC.GIT_SYNC_STATUS, 's1', { ...pr, endedAt });
      expect(git.syncStatus).toHaveBeenLastCalledWith(wt, { pr: { ...pr, endedAt: as } });
    }
    for (const bad of [{ ...pr, headSha: '--all' }, { ...pr, headRefName: 7 }, { ...pr, mergedInto: '-x' }, null]) {
      await invoke(IPC.GIT_SYNC_STATUS, 's1', bad);
      expect(git.syncStatus).toHaveBeenLastCalledWith(wt, undefined);
    }
  });

  describe('GIT_LINKED_STATUS', () => {
    const linkedInfo = () => ({
      ...wtInfo(),
      linked: [
        { repoPath: '/b', path: wt, branch: 'feat' },
        { repoPath: '/c', path: path.join(tmp, 'gone'), branch: 'feat' },
      ],
    });

    it("reads each linked worktree's branch, changes, sync, and unmerged commits", async () => {
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? linkedInfo() : undefined));
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.git).mockResolvedValue('MM a.ts\0?? b.ts\0');
      vi.mocked(git.syncStatus).mockResolvedValue({ upstream: 'origin/feat', ahead: 1, behind: 0 });
      vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.branchCommits).mockResolvedValue([{ sha: 'a', subject: 'x' }, { sha: 'b', subject: 'y' }] as never);
      vi.mocked(git.looseCommits).mockResolvedValue(1);

      const [b, c] = await invoke(IPC.GIT_LINKED_STATUS, 's1');

      expect(b).toEqual({
        repoPath: '/b', path: wt, branch: 'feat', uncommitted: 2, sync: { upstream: 'origin/feat', ahead: 1, behind: 0 },
        base: 'main', unmerged: 2, loose: 1,
      });
      // Their PRs are the PR tab's to read (PR_LIST).
      expect(gh.prsForBranches).not.toHaveBeenCalled();
      // Its folder is gone: said, nothing read.
      expect(c).toMatchObject({ repoPath: '/c', missing: true, branch: null, uncommitted: null });
      expect(c).not.toHaveProperty('away');
      // Or only away, with its drive.
      m.worktreeManager.linkOutOfReach.mockResolvedValueOnce(true);
      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1'))[1]).toMatchObject({ repoPath: '/c', missing: true, away: true });
    });

    it("compares with the base branch set for the linked project, which its branch started from", async () => {
      m.settings.getSettings.mockReturnValue({ projectSettings: { '/b': { baseBranch: 'next' } } });
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? linkedInfo() : undefined));
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.git).mockResolvedValue('');
      vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.branchCommits).mockResolvedValue([]);
      vi.mocked(git.syncStatus).mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
      vi.mocked(git.looseCommits).mockResolvedValue(0);
      const [b] = await invoke(IPC.GIT_LINKED_STATUS, 's1');
      expect(b).toMatchObject({ base: 'next', unmerged: 0 });
      expect(git.branchCommits).toHaveBeenCalledWith(wt, 'next', expect.anything());
    });

    it('kills git after the timeout a delete check asks for', async () => {
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? linkedInfo() : undefined));
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.git).mockResolvedValue('');
      vi.mocked(git.syncStatus).mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
      vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.branchCommits).mockResolvedValue([]);
      vi.mocked(git.looseCommits).mockResolvedValue(0);

      await invoke(IPC.GIT_LINKED_STATUS, 's1', { timeout: 15_000 });

      expect(git.currentBranch).toHaveBeenCalledWith(wt, { timeout: 15_000 });
      expect(git.syncStatus).toHaveBeenCalledWith(wt, { timeout: 15_000 });
      expect(git.branchCommits).toHaveBeenCalledWith(wt, 'main', { timeout: 15_000, branch: 'feat' });
      expect(git.looseCommits).toHaveBeenCalledWith(wt, { timeout: 15_000 });
      expect(vi.mocked(git.git).mock.calls.some(([args, cwd, o]) => args[0] === 'status' && cwd === wt && (o as { timeout?: number })?.timeout === 15_000)).toBe(true);
    });

    it("looks into their submodules only for a delete check, and says when it can't", async () => {
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? linkedInfo() : undefined));
      vi.mocked(git.git).mockResolvedValue('');
      vi.mocked(git.syncStatus).mockResolvedValue({ upstream: null, ahead: 0, behind: 0 });
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.branchCommits).mockResolvedValue([]);
      vi.mocked(git.looseCommits).mockResolvedValue(0);
      vi.mocked(submoduleCommits).mockReset().mockResolvedValueOnce(2).mockRejectedValueOnce(new Error('boom')).mockResolvedValue(0);

      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1'))[0]).not.toHaveProperty('submoduleCommits');
      expect(submoduleCommits).not.toHaveBeenCalled();
      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1', { loose: true }))[0]).toMatchObject({ submoduleCommits: 2 });
      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1', { loose: true }))[0]).toMatchObject({ submoduleCommits: null });
      vi.mocked(ignoredFiles).mockResolvedValueOnce({ ignored: ['dist/'], changedCopies: [] });
      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1', { loose: true }))[0]).toMatchObject({ uncommitted: 0, ignored: ['dist/'] });
    });

    it("reads what git can't as null", async () => {
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1' ? linkedInfo() : undefined));
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.git).mockRejectedValue(new Error('locked'));
      vi.mocked(git.syncStatus).mockRejectedValue(new Error('boom'));
      vi.mocked(git.getDefaultBranch).mockResolvedValue('main');
      vi.mocked(git.branchCommits).mockRejectedValue(new Error('boom'));
      vi.mocked(git.looseCommits).mockRejectedValue(new Error('boom'));
      vi.mocked(git.isRepoGone).mockResolvedValue(true);

      const [b] = await invoke(IPC.GIT_LINKED_STATUS, 's1');

      expect(b).toMatchObject({ branch: 'feat', uncommitted: null, sync: null, unmerged: null, loose: null, projectMissing: true });
      // The project is there: git couldn't read it this time.
      vi.mocked(git.isRepoGone).mockResolvedValue(false);
      expect((await invoke(IPC.GIT_LINKED_STATUS, 's1'))[0]).not.toHaveProperty('projectMissing');
      expect(await invoke(IPC.GIT_LINKED_STATUS, 'unknown')).toEqual([]);
    });
  });

  it("OPEN_SESSION_FOLDER opens one of the thread's linked worktrees, and nothing it doesn't have", async () => {
    m.worktreeManager.getWorktreeOrManifest.mockResolvedValue({ ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }] });
    await invoke(IPC.OPEN_SESSION_FOLDER, 's1', '/b');
    expect(shell.openPath).toHaveBeenCalledWith('/wt/b/s1');
    vi.mocked(shell.openPath).mockClear();
    await invoke(IPC.OPEN_SESSION_FOLDER, 's1', '/elsewhere');
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});

// ─── Pull requests ───

describe('pull requests', () => {
  beforeEach(() => {
    vi.mocked(gh.ghLogin).mockResolvedValue('me');
    vi.mocked(git.currentBranch).mockResolvedValue('feat');
    vi.mocked(git.recentCheckouts).mockResolvedValue(['main', 'feat-2']);
  });

  it('PR_LIST looks up the conversation\'s branches, never the default branch', async () => {
    vi.mocked(gh.prsForBranches).mockResolvedValue([]);
    await invoke(IPC.PR_LIST, 's1');
    expect(gh.prsForBranches).toHaveBeenCalledWith('/repo', ['feat', 'feat-2'], gh.ghLogin, wtInfo().createdAt);
  });

  it('turns GitHub being unreachable into one short error, logged once per cooldown', async () => {
    const offline = Object.assign(new Error('gh pr list failed'), { stderr: 'error connecting to api.github.com' });
    vi.mocked(gh.prsForBranches).mockRejectedValue(offline);
    // The handlers are registered once for the file, so another test's offline
    // error may have started the cooldown: begin after it has passed.
    const now = Date.now() + gh.GH_OFFLINE_COOLDOWN_MS;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await expect(invoke(IPC.PR_LIST, 's1')).rejects.toThrow(gh.GH_OFFLINE_MESSAGE);
      await expect(invoke(IPC.PR_LIST, 's1')).rejects.toThrow(gh.GH_OFFLINE_MESSAGE);
    } finally {
      clock.mockRestore();
    }
    expect(m.logger.warn.mock.calls.filter(([msg]) => String(msg).includes('unreachable'))).toHaveLength(1);
  });

  it('passes other GitHub errors through', async () => {
    vi.mocked(gh.prsForBranches).mockRejectedValue(new Error('HTTP 401: Bad credentials'));
    await expect(invoke(IPC.PR_LIST, 's1')).rejects.toThrow('Bad credentials');
  });

  it('has no PRs, and no error, for a project with no remote', async () => {
    vi.mocked(gh.prsForBranches).mockRejectedValue(Object.assign(new Error('Command failed'), { stderr: 'no git remotes found\n' }));
    expect(await invoke(IPC.PR_LIST, 's1')).toEqual([]);
  });

  it("says a project isn't on GitHub, rather than that the fetch failed", async () => {
    vi.mocked(gh.prsForBranches).mockRejectedValue(Object.assign(new Error('Command failed'), { stderr: 'none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`\n' }));
    await expect(invoke(IPC.PR_LIST, 's1')).rejects.toThrow(NOT_ON_GITHUB);
  });

  it('pushes nothing, and opens no PR, when the project is not ready to be pushed', async () => {
    vi.mocked(git.push).mockClear();
    vi.mocked(gh.prCreate).mockClear();
    vi.mocked(git.currentBranch).mockResolvedValue('feat');
    vi.mocked(publish.readyToPush).mockRejectedValueOnce(new Error('not on GitHub')).mockRejectedValueOnce(new Error('not on GitHub'));
    await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('not on GitHub');
    await expect(invoke(IPC.PR_CREATE, 's1', { title: 't', body: 'b' })).rejects.toThrow('not on GitHub');
    expect(git.push).not.toHaveBeenCalled();
    expect(gh.prCreate).not.toHaveBeenCalled();
    expect(publish.readyToPush).toHaveBeenCalledWith('/repo', expect.any(AbortSignal));
  });

  it("publishes the thread's project, and nothing for a thread that is gone", async () => {
    const opts = { owner: 'me', name: 'app', private: true };
    await invoke(IPC.PUBLISH_PROJECT, 's1', opts);
    expect(publish.publishProject).toHaveBeenCalledWith('/repo', opts);
    vi.mocked(publish.publishProject).mockClear();
    await expect(invoke(IPC.PUBLISH_PROJECT, 'nope', opts)).rejects.toThrow();
    // Who can see it is never guessed.
    await expect(invoke(IPC.PUBLISH_PROJECT, 's1', { owner: 'me', name: 'app' })).rejects.toThrow('Nothing to publish');
    expect(publish.publishProject).not.toHaveBeenCalled();
  });

  it('pushes what is checked out now, and refuses while that is no branch', async () => {
    vi.mocked(git.push).mockClear();
    vi.mocked(gh.prCreate).mockClear();
    // The agent switched since the thread's branch was recorded.
    vi.mocked(git.currentBranch).mockResolvedValue('other');
    await invoke(IPC.GIT_PUSH, 's1');
    expect(git.push).toHaveBeenCalledWith(wt, 'other', expect.any(AbortSignal));

    vi.mocked(git.push).mockClear();
    vi.mocked(git.currentBranch).mockResolvedValue(null);
    vi.mocked(git.gitOperation).mockResolvedValue(null);
    await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('No branch is checked out, so nothing was pushed. Commits made like this are on no branch: make a branch to keep them, or switch back to feat.');
    await expect(invoke(IPC.PR_CREATE, 's1', { title: 't', body: 'b' })).rejects.toThrow('No branch is checked out');
    vi.mocked(git.gitOperation).mockResolvedValue({ kind: 'rebase' } as never);
    await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('A rebase is in progress, so nothing was pushed. Finish or abort it in the Changes tab first.');
    // The Changes tab can't do that in a linked project.
    m.worktreeManager.getWorktree.mockReturnValue({ id: 's1', path: wt, branch: 'feat', repoPath: '/repo', linked: [{ repoPath: '/b', path: '/wt/b', branch: 'feat' }] });
    await expect(invoke(IPC.GIT_PUSH, checkoutId('s1', '/b'))).rejects.toThrow("A rebase is in progress in b, so nothing was pushed. Ask the agent to finish or abort it, or do that in a terminal in the thread's worktree of b: /wt/b");
    vi.mocked(git.gitOperation).mockResolvedValue(null);
    expect(git.push).not.toHaveBeenCalled();
    expect(gh.prCreate).not.toHaveBeenCalled();
  });

  it('PR_CREATE pushes the branch before opening the PR', async () => {
    vi.mocked(git.currentBranch).mockResolvedValue('feat');
    vi.mocked(gh.prCreate).mockResolvedValue({ number: 7 } as never);
    await invoke(IPC.PR_CREATE, 's1', { title: 't', body: 'b' });
    expect(git.push).toHaveBeenCalledWith(wt, 'feat', expect.any(AbortSignal));
    expect(vi.mocked(git.push).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(gh.prCreate).mock.invocationCallOrder[0]);
  });

  describe('a push under way', () => {
    /** git.push until it ends or is stopped, as the real one does. */
    function slowPush() {
      let end!: () => void;
      vi.mocked(git.push).mockImplementationOnce((_cwd, _branch, signal) => new Promise((resolve, reject) => {
        end = resolve;
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      }));
      return () => end();
    }
    const started = () => vi.waitFor(() => expect(git.push).toHaveBeenCalled());

    beforeEach(() => {
      vi.mocked(git.push).mockReset();
      vi.mocked(git.fetchAfterStop).mockClear();
      vi.mocked(gh.prCreate).mockReset();
      vi.mocked(publish.pushBase).mockReset();
      m.worktreeManager.fetchBranch.mockClear();
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
    });

    it.each([['push', IPC.GIT_PUSH], ['PR', IPC.PR_CREATE]])('stops for a %s, makes no PR, and asks origin where the branch is', async (_what, channel) => {
      slowPush();
      const pushed = invoke(channel, 's1', { title: 't', body: 'b' });
      const ended = expect(pushed).rejects.toThrow(PUSH_STOPPED);
      await started();
      expect(await invoke(IPC.GIT_PUSH_STOP, 'another')).toBe(false);
      expect(await invoke(IPC.GIT_PUSH_STOP, 's1')).toBe(true);
      await ended;
      expect(git.fetchAfterStop).toHaveBeenCalledWith(wt, 'feat');
      expect(gh.prCreate).not.toHaveBeenCalled();
      expect(await invoke(IPC.GIT_PUSH_STOP, 's1')).toBe(false);
    });

    it.each([['its own', 's1'], ["a linked project's", checkoutId('s1', '/b')]])('ends with its thread: %s', async (_what, id) => {
      m.worktreeManager.getWorktree.mockImplementation(() => ({ ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }] }));
      let kill!: () => void;
      vi.mocked(git.push).mockImplementationOnce((_cwd, _branch, signal) => new Promise((_resolve, reject) => { kill = () => reject(signal!.reason as Error); }));
      const ended = expect(invoke(IPC.PR_CREATE, id, { title: 't', body: 'b' })).rejects.toThrow(PUSH_STOPPED);
      await started();
      const deleted = invoke(IPC.SESSION_DESTROY, 's1', true);
      await flush();
      // Nothing is removed under it, and no other one starts.
      expect(m.sessionManager.destroySession).not.toHaveBeenCalled();
      await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('being deleted');
      kill();
      await Promise.all([ended, deleted]);
      expect(m.worktreeManager.remove).toHaveBeenCalledWith('s1', true);
      expect(gh.prCreate).not.toHaveBeenCalled();
      // Its worktree is going: no time is spent on where the branch stands.
      expect(git.fetchAfterStop).not.toHaveBeenCalled();
    });

    it("doesn't keep a thread from being deleted when it won't end, and makes no PR once it does", async () => {
      vi.useFakeTimers();
      try {
        let finish!: () => void;
        vi.mocked(git.push).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        const ended = expect(invoke(IPC.PR_CREATE, 's1', { title: 't', body: 'b' })).rejects.toThrow(PUSH_STOPPED);
        await vi.advanceTimersByTimeAsync(0);
        const deleted = invoke(IPC.SESSION_DESTROY, 's1', false);
        await vi.advanceTimersByTimeAsync(14_000);
        expect(m.worktreeManager.remove).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2000);
        await deleted;
        expect(m.worktreeManager.remove).toHaveBeenCalled();
        finish();
        await ended;
        expect(gh.prCreate).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends before its project is unlinked, and only that one', async () => {
      const info = { ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat' }] };
      m.worktreeManager.getWorktree.mockImplementation(() => info);
      m.worktreeManager.getWorktreeOrManifest.mockResolvedValue(info);
      m.sessionManager.getSession.mockReturnValue({ id: 's1', status: 'running' });
      const endOwn = slowPush();
      const own = invoke(IPC.GIT_PUSH, 's1');
      await started();
      slowPush();
      const linked = expect(invoke(IPC.GIT_PUSH, checkoutId('s1', '/b'))).rejects.toThrow(PUSH_STOPPED);
      await vi.waitFor(() => expect(git.push).toHaveBeenCalledTimes(2));
      await invoke(IPC.SESSION_UNLINK_PROJECT, 's1', '/b', false);
      await linked;
      expect(m.sessionManager.unlinkStopped).toHaveBeenCalled();
      endOwn();
      await expect(own).resolves.toBeUndefined();
    });

    it("stops the base branch's", async () => {
      vi.mocked(publish.pushBase).mockImplementationOnce((_repo, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      }));
      const ended = expect(invoke(IPC.GIT_PUSH_BASE, 's1')).rejects.toThrow(PUSH_STOPPED);
      await vi.waitFor(() => expect(publish.pushBase).toHaveBeenCalled());
      expect(await invoke(IPC.GIT_PUSH_STOP, 's1')).toBe(true);
      await ended;
    });

    it("can't be stopped once the PR is being made", async () => {
      let made!: (pr: unknown) => void;
      vi.mocked(git.push).mockResolvedValue();
      vi.mocked(gh.prCreate).mockImplementationOnce(() => new Promise((resolve) => { made = resolve as typeof made; }));
      const created = invoke(IPC.PR_CREATE, 's1', { title: 't', body: 'b' });
      await vi.waitFor(() => expect(gh.prCreate).toHaveBeenCalled());
      expect(await invoke(IPC.GIT_PUSH_STOP, 's1')).toBe(false);
      made({ number: 7 });
      expect(await created).toEqual({ number: 7 });
    });

    it('fetches the branch when origin refused it for commits this one lacks, and for nothing else', async () => {
      vi.mocked(git.push).mockRejectedValueOnce(new Error(' ! [rejected]        feat -> feat (fetch first)'));
      await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('fetch first');
      expect(m.worktreeManager.fetchBranch.mock.calls).toEqual([['/repo', 'feat']]);

      vi.mocked(git.push).mockRejectedValueOnce(new Error('1 test failed'));
      await expect(invoke(IPC.GIT_PUSH, 's1')).rejects.toThrow('1 test failed');
      expect(m.worktreeManager.fetchBranch).toHaveBeenCalledTimes(1);
    });

    /** Another thread in the same worktree, still on its placeholder branch. */
    function onPlaceholder(id: string) {
      m.worktreeManager.getWorktree.mockImplementation(() => wtInfo());
      m.sessionManager.getSession.mockReturnValue({ id, branch: `grove/${id}`, repoPath: '/repo', worktreePath: wt, adapter: { id: 'x' } });
      m.sessionManager.getEventHistory.mockReturnValue([{ type: 'user_message', text: 'Add a dark mode toggle' }]);
      m.sessionManager.isWorking.mockReturnValue(false);
      m.worktreeManager.renameBranch.mockReset().mockImplementation(async (_id: string, name: string) => name);
      vi.mocked(generateBranchName).mockReset().mockResolvedValue('feat/dark-mode');
    }

    it('puts off the automatic branch name, without using up an attempt', async () => {
      const id = 'a00000f1';
      onPlaceholder(id);
      let named!: (name: string) => void;
      vi.mocked(generateBranchName).mockImplementation(() => new Promise((resolve) => { named = resolve; }));

      // Started while the name was being written.
      const first = invoke(IPC.BRANCH_AUTO_NAME, id);
      await vi.waitFor(() => expect(generateBranchName).toHaveBeenCalled());
      const end = slowPush();
      const pushed = invoke(IPC.GIT_PUSH, 's1');
      await started();
      named('feat/dark-mode');
      expect(await first).toBeNull();
      expect(await invoke(IPC.BRANCH_AUTO_NAME, id)).toBeNull();
      expect(m.worktreeManager.renameBranch).not.toHaveBeenCalled();

      end();
      await pushed;
      expect(await invoke(IPC.BRANCH_AUTO_NAME, id)).toBe('feat/dark-mode');
      expect(generateBranchName).toHaveBeenCalledTimes(1);
    });

    it("waits for a linked project to take the thread's branch name", async () => {
      const id = 'a00000f3';
      onPlaceholder(id);
      m.sessionManager.getSession.mockReturnValue({ id, branch: 'fix-login', repoPath: '/repo', worktreePath: wt, adapter: { id: 'x' } });
      m.worktreeManager.getWorktree.mockImplementation(() => ({ ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b', branch: `grove/${id}` }] }));
      const linked = checkoutId(id, '/b');
      let taken!: (done: unknown) => void;
      m.worktreeManager.nameLinks.mockResolvedValue({ named: [], left: [] }).mockImplementationOnce(() => new Promise((resolve) => { taken = resolve; }));
      const naming = invoke(IPC.BRANCH_AUTO_NAME, id);
      await vi.waitFor(() => expect(m.worktreeManager.nameLinks).toHaveBeenCalledWith(id, []), { timeout: 5000 });
      vi.mocked(git.push).mockClear();
      const pushed = invoke(IPC.GIT_PUSH, linked);
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(git.push).not.toHaveBeenCalled();
      // It can be stopped meanwhile.
      const stopped = expect(invoke(IPC.GIT_PUSH, linked)).rejects.toThrow(PUSH_STOPPED);
      await flush();
      expect(await invoke(IPC.GIT_PUSH_STOP, linked)).toBe(true);
      await stopped;
      await expect(pushed).rejects.toThrow(PUSH_STOPPED);

      const after = invoke(IPC.GIT_PUSH, linked);
      taken({ named: [], left: [] });
      await naming;
      await after;
      expect(git.push).toHaveBeenCalledTimes(1);
    });

    it("doesn't wait for another thread's rename elsewhere", async () => {
      const id = 'a00000f4';
      onPlaceholder(id);
      m.worktreeManager.getWorktree.mockImplementation((of: string) => (of === id ? { ...wtInfo(), id, path: '/wt/other' } : wtInfo()));
      let renamed!: () => void;
      m.worktreeManager.renameBranch.mockImplementation(() => new Promise((resolve) => { renamed = () => resolve('feat/dark-mode'); }));
      const naming = invoke(IPC.BRANCH_AUTO_NAME, id);
      await vi.waitFor(() => expect(m.worktreeManager.renameBranch).toHaveBeenCalled());
      vi.mocked(git.push).mockResolvedValue();
      await invoke(IPC.GIT_PUSH, 's1');
      expect(git.push).toHaveBeenCalledTimes(1);
      renamed();
      await naming;
    });

    describe('from a linked project still on the placeholder', () => {
      const B = checkoutId('s1', '/b');
      let link: { repoPath: string; path: string; branch: string };
      const nameIt = async () => {
        link.branch = 'feat';
        return { named: [link], left: [] };
      };
      beforeEach(() => {
        link = { repoPath: '/b', path: '/wt/b/s1', branch: 'grove/s1' };
        m.worktreeManager.getWorktree.mockImplementation(() => ({ ...wtInfo(), linked: [link] }));
        m.sessionManager.getSession.mockReturnValue({ id: 's1', branch: 'feat', repoPath: '/repo', worktreePath: wt, adapter: { id: 'x' } });
        m.sessionManager.isWorking.mockReturnValue(false);
        m.worktreeManager.syncBranch.mockResolvedValue(null);
        m.worktreeManager.nameLinks.mockReset().mockImplementation(nameIt);
        vi.mocked(git.currentBranch).mockImplementation(async (cwd) => (cwd === link.path ? link.branch : 'feat'));
      });
      afterEach(() => {
        m.worktreeManager.nameLinks.mockReset();
        vi.mocked(git.currentBranch).mockReset().mockResolvedValue('feat');
      });

      it("gives it the thread's name first, also while the thread's own branch is pushed", async () => {
        const end = slowPush();
        const own = invoke(IPC.GIT_PUSH, 's1');
        await started();
        await invoke(IPC.GIT_PUSH, B);
        expect(m.worktreeManager.nameLinks).toHaveBeenCalledWith('s1', [wt]);
        expect(git.push).toHaveBeenLastCalledWith(link.path, 'feat', expect.any(AbortSignal));
        end();
        await own;
      });

      it('leaves it alone while it is pushed, and tries again when the push ends', async () => {
        m.worktreeManager.nameLinks.mockImplementation(async () => ({ named: [], left: [] }));
        vi.mocked(git.push).mockImplementationOnce((_cwd, _branch, signal) => new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason as Error));
        }));
        const ended = expect(invoke(IPC.GIT_PUSH, B)).rejects.toThrow(PUSH_STOPPED);
        await started();
        await invoke(IPC.BRANCH_AUTO_NAME, 's1');
        expect(m.worktreeManager.nameLinks).toHaveBeenLastCalledWith('s1', [link.path]);
        m.worktreeManager.nameLinks.mockImplementation(nameIt);
        await invoke(IPC.GIT_PUSH_STOP, B);
        await ended;
        await vi.waitFor(() => expect(link.branch).toBe('feat'));
        expect(m.worktreeManager.nameLinks).toHaveBeenLastCalledWith('s1', []);
      });
    });

    it('waits for a rename that came first', async () => {
      const id = 'a00000f2';
      onPlaceholder(id);
      let renamed!: () => void;
      m.worktreeManager.renameBranch.mockImplementation(() => new Promise((resolve) => { renamed = () => resolve('feat/dark-mode'); }));
      const naming = invoke(IPC.BRANCH_AUTO_NAME, id);
      await vi.waitFor(() => expect(m.worktreeManager.renameBranch).toHaveBeenCalled());
      vi.mocked(git.currentBranch).mockResolvedValue(`grove/${id}`);
      const pushed = invoke(IPC.GIT_PUSH, 's1');
      vi.mocked(git.currentBranch).mockResolvedValue('feat/dark-mode');
      renamed();
      await Promise.all([naming, pushed]);
      expect(git.push).toHaveBeenCalledWith(wt, 'feat/dark-mode', expect.any(AbortSignal));
    });
  });

  it('PR_JOB_LOG reads the job log from the project', async () => {
    vi.mocked(gh.prJobLog).mockResolvedValue({ text: 'log' });
    await expect(invoke(IPC.PR_JOB_LOG, 's1', 'o/r', '456')).resolves.toEqual({ text: 'log' });
    expect(gh.prJobLog).toHaveBeenCalledWith('/repo', 'o/r', '456');
  });

  it('PR_RERUN_FAILED asks for the rerun from the project', async () => {
    vi.mocked(gh.prRerunFailed).mockResolvedValue();
    await invoke(IPC.PR_RERUN_FAILED, 's1', 'o/r', '123');
    expect(gh.prRerunFailed).toHaveBeenCalledWith('/repo', 'o/r', '123');
  });

  describe('PR actions', () => {
    beforeEach(() => {
      // The thread's branch is 'feat' (wtInfo); it's checked out.
      vi.mocked(git.currentBranch).mockResolvedValue('feat');
      vi.mocked(git.recentCheckouts).mockResolvedValue([]);
    });

    const PR = { number: 42, url: 'https://github.com/acme/app/pull/42' };
    const TARGET = { number: 42, repo: { host: 'github.com', owner: 'acme', name: 'app' } };

    it('merges only what the popup could have asked for, in the repository its URL names', async () => {
      vi.mocked(prActions.prMerge).mockResolvedValue({ merged: true, branchDeleted: true });
      await expect(invoke(IPC.PR_MERGE, 's1', { ...PR, method: 'squash', headSha: 'abc1234', deleteBranch: true, admin: 'yes' }, 'feat'))
        .resolves.toEqual({ merged: true, branchDeleted: true });
      expect(prActions.prMerge).toHaveBeenCalledWith('/repo', TARGET, { ...PR, method: 'squash', headSha: 'abc1234', deleteBranch: true }, 'feat');

      await expect(invoke(IPC.PR_MERGE, 's1', { ...PR, method: 'octopus', headSha: 'abc1234' })).rejects.toThrow('Not a merge the popup asked for');
      await expect(invoke(IPC.PR_MERGE, 's1', { ...PR, method: 'squash', headSha: '--admin' })).rejects.toThrow('Not a merge the popup asked for');
      await expect(invoke(IPC.PR_MERGE, 's1', { ...PR, number: 43, method: 'squash', headSha: 'abc1234' })).rejects.toThrow('Not a merge the popup asked for');
      await expect(invoke(IPC.PR_MERGE, 'nope', { ...PR, method: 'squash', headSha: 'abc1234' })).rejects.toThrow("This thread's worktree isn't there any more");
      expect(prActions.prMerge).toHaveBeenCalledTimes(1);
    });

    it("deletes only one of the thread's own branches", async () => {
      vi.mocked(prActions.deletePrBranch).mockResolvedValue({ branchDeleted: true });
      await invoke(IPC.PR_DELETE_BRANCH, 's1', PR, 'feat');
      expect(prActions.deletePrBranch).toHaveBeenCalledWith('/repo', TARGET, 'feat');

      await expect(invoke(IPC.PR_DELETE_BRANCH, 's1', PR, 'main')).rejects.toThrow("That branch isn't one of this thread's");
      await expect(invoke(IPC.PR_MERGE, 's1', { ...PR, method: 'squash', headSha: 'abc1234', deleteBranch: true }, 'release')).rejects.toThrow("That branch isn't one of this thread's");
      expect(prActions.deletePrBranch).toHaveBeenCalledTimes(1);
    });

    it("updates the branch on GitHub, then leaves the thread's copy to the worktree manager, which asks main who is working", async () => {
      m.worktreeManager.remoteHead.mockResolvedValue('a'.repeat(40));
      m.worktreeManager.catchUpWithRemote.mockResolvedValue({ pulled: true });
      await expect(invoke(IPC.PR_UPDATE_BRANCH, 's1', PR, true, 'feat', ['s2', 7])).resolves.toEqual({ pulled: true });
      expect(prActions.prUpdateBranch).toHaveBeenCalledWith('/repo', TARGET, true);
      // Where origin had it before the update: what the checkout must hold.
      expect(m.worktreeManager.remoteHead.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prActions.prUpdateBranch).mock.invocationCallOrder[0]);
      const [id, opts] = m.worktreeManager.catchUpWithRemote.mock.calls[0] as [string, { branch: string; from: string; rebase: boolean; isBusy: (id: string) => boolean }];
      expect([id, opts.branch, opts.from, opts.rebase]).toEqual(['s1', 'feat', 'a'.repeat(40), true]);

      // Busy: one the renderer named, or one main finds in a turn by then.
      m.sessionManager.isWorking.mockImplementation((sid: string) => sid === 's3');
      expect(['s1', 's2', 's3'].map(opts.isBusy)).toEqual([false, true, true]);

      await expect(invoke(IPC.PR_UPDATE_BRANCH, 's1', PR, false, 'other', [])).rejects.toThrow("That branch isn't one of this thread's");
      expect(prActions.prUpdateBranch).toHaveBeenCalledTimes(1);
    });

    it('replies to and resolves only what the comments showed', async () => {
      await invoke(IPC.PR_REPLY, 's1', PR, 'comment-7', ' Done ');
      expect(prActions.prReply).toHaveBeenCalledWith('/repo', TARGET, { commentId: '7', body: 'Done' });
      await invoke(IPC.PR_SET_RESOLVED, 's1', PR, 'PRRT_1', true);
      expect(prActions.prSetResolved).toHaveBeenCalledWith('/repo', TARGET, 'PRRT_1', true);
      await expect(invoke(IPC.PR_REPLY, 's1', PR, 'review-7', 'Done')).rejects.toThrow('Not a comment');
      await expect(invoke(IPC.PR_SET_RESOLVED, 's1', PR, { id: 1 }, true)).rejects.toThrow('Not a thread');
      await expect(invoke(IPC.PR_REPLY, 's1', { ...PR, number: 43 }, 'comment-7', 'Done')).rejects.toThrow('Not a PR the popup showed');
    });

    it('takes a PR the popup showed and nothing else for the other actions', async () => {
      await invoke(IPC.PR_SET_AUTO_MERGE, 's1', PR, true, 'rebase');
      await invoke(IPC.PR_SET_AUTO_MERGE, 's1', PR, true, 'octopus');
      await invoke(IPC.PR_SET_DRAFT, 's1', PR, false);
      await invoke(IPC.PR_SET_OPEN, 's1', PR, false);
      expect(vi.mocked(prActions.prSetAutoMerge).mock.calls).toEqual([['/repo', TARGET, true, 'rebase'], ['/repo', TARGET, true, 'squash']]);
      expect(prActions.prSetDraft).toHaveBeenCalledWith('/repo', TARGET, false);
      expect(prActions.prSetOpen).toHaveBeenCalledWith('/repo', TARGET, false);
      await expect(invoke(IPC.PR_SET_OPEN, 's1', { number: '42; rm', url: PR.url }, false)).rejects.toThrow('Not a PR the popup showed');
      await expect(invoke(IPC.PR_SET_OPEN, 's1', { number: 42, url: 'https://evil.example/x' }, false)).rejects.toThrow('Not a PR the popup showed');
    });
  });

  describe("a linked project's PR", () => {
    const LINKED = checkoutId('s1', '/b');
    beforeEach(() => {
      m.worktreeManager.getWorktree.mockImplementation((id: string) => (id === 's1'
        ? { ...wtInfo(), linked: [{ repoPath: '/b', path: '/wt/b/s1', branch: 'feat-b' }] } : undefined));
      vi.mocked(git.currentBranch).mockImplementation(async (cwd: string) => (cwd === '/wt/b/s1' ? 'feat-b' : 'feat'));
      vi.mocked(git.recentCheckouts).mockResolvedValue([]);
    });

    it("reads and changes it in the linked project, on its own branch", async () => {
      vi.mocked(gh.prsForBranches).mockResolvedValue([]);
      await invoke(IPC.PR_LIST, LINKED);
      expect(gh.prsForBranches).toHaveBeenCalledWith('/b', ['feat-b'], gh.ghLogin, wtInfo().createdAt);

      const pr = { number: 9, url: 'https://github.com/acme/b/pull/9' };
      const target = { number: 9, repo: { host: 'github.com', owner: 'acme', name: 'b' } };
      vi.mocked(prActions.prMerge).mockResolvedValue({ merged: true, branchDeleted: true });
      await invoke(IPC.PR_MERGE, LINKED, { ...pr, method: 'squash', headSha: 'abc1234', deleteBranch: true }, 'feat-b');
      expect(prActions.prMerge).toHaveBeenCalledWith('/b', target, expect.anything(), 'feat-b');
      // The thread's own branch isn't this checkout's to delete.
      await expect(invoke(IPC.PR_DELETE_BRANCH, LINKED, pr, 'feat')).rejects.toThrow("That branch isn't one of this thread's");
    });

    it('pushes from its worktree', async () => {
      await invoke(IPC.GIT_PUSH, LINKED);
      expect(vi.mocked(git.push).mock.calls.at(-1)?.[0]).toBe('/wt/b/s1');
    });

    it('refuses a project the thread has no link to', async () => {
      const other = checkoutId('s1', '/elsewhere');
      await expect(invoke(IPC.PR_RERUN_FAILED, other, 'o/r', '1')).rejects.toThrow("worktree isn't there any more");
      await expect(invoke(IPC.GIT_PUSH, other)).rejects.toThrow();
    });
  });

  it('PR_JOB_LOG and PR_RERUN_FAILED refuse arguments that are not strings, and unknown threads', async () => {
    await expect(invoke(IPC.PR_JOB_LOG, 's1', 'o/r', 456)).rejects.toThrow('Not a GitHub Actions job');
    await expect(invoke(IPC.PR_RERUN_FAILED, 's1', ['o/r'], '1')).rejects.toThrow('Not a GitHub Actions run');
    await expect(invoke(IPC.PR_RERUN_FAILED, 'nope', 'o/r', '1')).rejects.toThrow("This thread's worktree isn't there any more");
    expect(gh.prJobLog).not.toHaveBeenCalled();
    expect(gh.prRerunFailed).not.toHaveBeenCalled();
  });

  it('PR_LIST_OPEN returns nothing for a path that is not a repository', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(false);
    expect(await invoke(IPC.PR_LIST_OPEN, '/nowhere')).toEqual([]);
    expect(gh.openPrs).not.toHaveBeenCalled();
  });

  it('PR_REFERENCE reads a PR and all its comments, or none when they can\'t be read', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    const pr = {
      number: 7, title: 'Fix login', body: 'Why', author: 'sam', state: 'OPEN', isDraft: false, url: 'https://github.com/o/r/pull/7',
      baseRefName: 'main', headRefName: 'fix/login', additions: 2, deletions: 1, changedFiles: 0, files: [],
    };
    vi.mocked(gh.prDetails).mockResolvedValue(pr);
    vi.mocked(gh.prReviewComments).mockResolvedValueOnce({ list: [], more: false });
    expect(await invoke(IPC.PR_REFERENCE, '/repo', 7)).toEqual({ pr, comments: { list: [], more: false } });
    expect(gh.prReviewComments).toHaveBeenCalledWith('/repo', 7, null, { all: true });
    vi.mocked(gh.prReviewComments).mockRejectedValue(new Error('no'));
    expect(await invoke(IPC.PR_REFERENCE, '/repo', 7)).toEqual({ pr, comments: null });
  });

  it('PR_REFERENCE says why there is nothing to attach', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    vi.mocked(gh.prDetails).mockResolvedValue(null);
    await expect(invoke(IPC.PR_REFERENCE, '/repo', 7)).rejects.toThrow('This project has no pull request #7.');
    vi.mocked(gh.prDetails).mockRejectedValue(Object.assign(new Error('Command failed: gh pr view'), { stderr: 'HTTP 403: No access (https://api.github.com/x)' }));
    await expect(invoke(IPC.PR_REFERENCE, '/repo', 7)).rejects.toThrow(/^HTTP 403: No access$/);
    await expect(invoke(IPC.PR_REFERENCE, '/repo', '7; x')).rejects.toThrow('Not a pull request number.');
    m.worktreeManager.validateRepo.mockResolvedValue(false);
    await expect(invoke(IPC.PR_REFERENCE, '/nowhere', 7)).rejects.toThrow('no pull requests');
  });

  it('PR_REVIEW_REQUESTS lists a project\'s review requests as background work', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    const pr = { number: 7, title: 'Fix login', headRefName: 'fix/login', author: 'sam', isDraft: false, isCrossRepository: false, url: '' };
    let background = false;
    vi.mocked(gh.reviewRequestedPrs).mockImplementation(async () => { background = isBackground(); return [pr]; });
    vi.mocked(git.worktreeBranches).mockResolvedValue(new Map());
    expect(await invoke(IPC.PR_REVIEW_REQUESTS, '/repo')).toEqual([pr]);
    expect(gh.reviewRequestedPrs).toHaveBeenCalledWith('/repo');
    expect(background).toBe(true);
  });

  it('PR_REVIEW_REQUESTS says where a branch is checked out already, forks aside', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    const base = { title: 't', author: 'sam', isDraft: false, url: '' };
    vi.mocked(gh.reviewRequestedPrs).mockResolvedValue([
      { ...base, number: 1, headRefName: 'held', isCrossRepository: false },
      { ...base, number: 2, headRefName: 'free', isCrossRepository: false },
      { ...base, number: 3, headRefName: 'held', isCrossRepository: true },
    ]);
    vi.mocked(git.worktreeBranches).mockResolvedValue(new Map([['held', '/repo']]));
    const result = await invoke(IPC.PR_REVIEW_REQUESTS, '/repo');
    expect(result.map((p: { number: number; checkedOutAt?: string }) => [p.number, p.checkedOutAt])).toEqual([[1, '/repo'], [2, undefined], [3, undefined]]);
  });

  it('PR_REVIEW_REQUESTS lists the requests even when git worktree list fails', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    const one = { number: 1, title: 't', headRefName: 'b', author: '', isDraft: false, isCrossRepository: false, url: '' };
    vi.mocked(gh.reviewRequestedPrs).mockResolvedValue([one]);
    vi.mocked(git.worktreeBranches).mockRejectedValue(new Error('git failed'));
    expect(await invoke(IPC.PR_REVIEW_REQUESTS, '/repo')).toEqual([one]);
  });

  it('PR_REVIEW_REQUESTS returns nothing for a path that is not a repository', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(false);
    expect(await invoke(IPC.PR_REVIEW_REQUESTS, '/nowhere')).toEqual([]);
    expect(gh.reviewRequestedPrs).not.toHaveBeenCalled();
  });

  it('PR_REVIEW_REQUESTS turns GitHub being unreachable into the short offline error', async () => {
    m.worktreeManager.validateRepo.mockResolvedValue(true);
    vi.mocked(gh.reviewRequestedPrs).mockRejectedValue(Object.assign(new Error('gh failed'), { stderr: 'error connecting to api.github.com' }));
    await expect(invoke(IPC.PR_REVIEW_REQUESTS, '/repo')).rejects.toThrow(gh.GH_OFFLINE_MESSAGE);
  });
});

// ─── Prerequisites and credentials ───

describe('prerequisites and API keys', () => {
  const claude = { id: 'claude', displayName: 'Claude Code', apiKey: { envVar: 'ANTHROPIC_API_KEY' } };

  beforeEach(() => {
    m.credentials.parseApiKey.mockImplementation((k: unknown) => String(k).trim());
    m.credentials.canStoreApiKey.mockReturnValue(true);
  });

  it('saving a key patches the last check instead of re-running every probe', async () => {
    m.adapterRegistry.get.mockReturnValue(claude);
    m.appState.loadPrerequisiteCache.mockReturnValue({
      status: { git: { ok: true }, agents: { claude: { installed: true, apiKey: 'missing' } }, gh: { installed: true } },
    });
    m.prerequisites.apiKeyState.mockReturnValue('set');

    const status = await invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', 'sk-test');

    expect(m.credentials.saveApiKey).toHaveBeenCalledWith('claude', 'sk-test', { unverified: false });
    expect(status.agents.claude).toEqual({ installed: true, apiKey: 'set' });
    expect(m.prerequisites.checkCorePrerequisites).not.toHaveBeenCalled();
    expect(m.appState.savePrerequisiteCache).toHaveBeenCalledWith(status);
  });

  it('saving or removing a key leaves the sign-in the agent last reported unchecked', async () => {
    m.adapterRegistry.get.mockReturnValue(claude);
    m.prerequisites.apiKeyState.mockReturnValue('state');
    m.appState.forgetAgentSignIn.mockReturnValue(true);
    const signedIn = { available: true, authenticated: true };
    const turnedDown = { available: true, authenticated: false, authMessage: 'API key not valid', authErrorMessage: 'Sign in' };

    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: signedIn } } });
    await invoke(IPC.CREDENTIALS_CLEAR_API_KEY, 'claude', true);
    expect(m.credentials.deleteSavedApiKey).toHaveBeenCalledWith('claude');
    expect(m.credentials.clearApiKey).not.toHaveBeenCalled();
    const removed = await invoke(IPC.CREDENTIALS_CLEAR_API_KEY, 'claude');
    expect(m.credentials.clearApiKey).toHaveBeenCalledWith('claude');
    expect(m.appState.forgetAgentSignIn).toHaveBeenCalledWith('claude');
    expect(removed.agents.claude).toEqual({ available: true, authenticated: true, authUnchecked: true, apiKey: 'state' });

    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: turnedDown } } });
    const saved = await invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', 'sk-test');
    expect(saved.agents.claude).toEqual({ available: true, authenticated: true, authUnchecked: true, apiKey: 'state' });

    // An agent that isn't installed still can't start, and one whose sign-in
    // Grove doesn't keep (it asks each time) stays as last checked.
    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: { ...turnedDown, available: false } } } });
    expect((await invoke(IPC.CREDENTIALS_CLEAR_API_KEY, 'claude')).agents.claude).toMatchObject({ available: false, authenticated: false });
    m.appState.forgetAgentSignIn.mockReturnValue(false);
    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: turnedDown } } });
    expect((await invoke(IPC.CREDENTIALS_CLEAR_API_KEY, 'claude')).agents.claude).toMatchObject({ authenticated: false });
  });

  it('checks the key with the provider before saving it', async () => {
    const verifyApiKey = vi.fn().mockResolvedValue(true);
    m.adapterRegistry.get.mockReturnValue({ ...claude, verifyApiKey });
    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: {} } } });

    await invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', '  sk-test  ');

    expect(verifyApiKey).toHaveBeenCalledWith('sk-test');
    expect(m.credentials.saveApiKey).toHaveBeenCalledWith('claude', 'sk-test', { unverified: false });
  });

  it('turns away a key the provider refuses, without saving it', async () => {
    m.adapterRegistry.get.mockReturnValue({ ...claude, verifyApiKey: vi.fn().mockResolvedValue(false) });

    await expect(invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', 'typo')).rejects.toThrow('That key was refused');
    expect(m.credentials.saveApiKey).not.toHaveBeenCalled();
  });

  it('saves a key it could not check, marked unchecked', async () => {
    m.adapterRegistry.get.mockReturnValue({ ...claude, verifyApiKey: vi.fn().mockResolvedValue(null) });
    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { git: {}, agents: { claude: {} } } });

    await invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', 'sk-test');

    expect(m.credentials.saveApiKey).toHaveBeenCalledWith('claude', 'sk-test', { unverified: true });
  });

  it('says there is no secure storage before sending the key anywhere', async () => {
    const verifyApiKey = vi.fn();
    m.adapterRegistry.get.mockReturnValue({ ...claude, verifyApiKey });
    m.credentials.canStoreApiKey.mockReturnValue(false);

    await expect(invoke(IPC.CREDENTIALS_SET_API_KEY, 'claude', 'sk-test')).rejects.toThrow('no secure storage');
    expect(verifyApiKey).not.toHaveBeenCalled();
    expect(m.credentials.saveApiKey).not.toHaveBeenCalled();
  });

  it('encrypts a value for the settings to keep', async () => {
    m.credentials.sealSecret.mockReturnValue('enc:abc');
    expect(await invoke(IPC.CREDENTIALS_SEAL, 'secret')).toBe('enc:abc');
    expect(m.credentials.sealSecret).toHaveBeenCalledWith('secret');
  });

  it('refuses an unknown agent or one that takes no key', async () => {
    m.adapterRegistry.get.mockReturnValue(undefined);
    await expect(invoke(IPC.CREDENTIALS_SET_API_KEY, 'nope', 'k')).rejects.toThrow('Unknown agent');

    m.adapterRegistry.get.mockReturnValue({ id: 'x', displayName: 'X' });
    await expect(invoke(IPC.CREDENTIALS_CLEAR_API_KEY, 'x')).rejects.toThrow('does not take an API key');
    expect(m.credentials.clearApiKey).not.toHaveBeenCalled();
  });

  it('PREREQUISITES_CHECK keeps the last gh result while the slower gh check runs', async () => {
    const lastGh = { installed: true, authenticated: true };
    m.prerequisites.checkCorePrerequisites.mockResolvedValue({ git: { ok: true }, agents: {} });
    m.appState.loadPrerequisiteCache.mockReturnValue({ status: { gh: lastGh } });

    expect(await invoke(IPC.PREREQUISITES_CHECK)).toEqual({ git: { ok: true }, agents: {}, gh: lastGh });
  });

  it('PREREQUISITES_CHECK reads key state again at the end, so a key saved during the check stays saved', async () => {
    let saveKeyNow!: () => void;
    let keySaved = false;
    m.prerequisites.checkCorePrerequisites.mockImplementation(async () => {
      // The check read the key before it was saved, then took a while.
      const read = { git: { ok: true }, agents: { claude: { available: true, apiKey: { saved: keySaved } }, other: { available: true } } };
      await new Promise<void>((resolve) => { saveKeyNow = () => { keySaved = true; resolve(); }; });
      return read;
    });
    m.adapterRegistry.get.mockImplementation((id: string) => (id === 'claude' ? claude : { id, displayName: id }));
    m.prerequisites.apiKeyState.mockImplementation(() => ({ saved: keySaved }));

    const checking = invoke(IPC.PREREQUISITES_CHECK);
    await vi.waitFor(() => expect(saveKeyNow).toBeDefined());
    saveKeyNow();
    const status = await checking;

    expect(status.agents.claude.apiKey).toEqual({ saved: true });
    // An agent that takes no key keeps what the check found.
    expect(status.agents.other).toEqual({ available: true });
    expect(m.appState.savePrerequisiteCache).toHaveBeenCalledWith(status);
  });

  it('PREREQUISITES_CHECK_SIGN_IN says why when the check couldn\'t tell, and changes nothing', async () => {
    const checkSignIn = vi.fn().mockResolvedValue({ signedIn: null, message: 'Gemini CLI sign-in check timed out after 30s' });
    m.adapterRegistry.get.mockReturnValue({ id: 'gemini', displayName: 'Gemini CLI', checkSignIn });

    await expect(invoke(IPC.PREREQUISITES_CHECK_SIGN_IN, 'gemini')).rejects.toThrow(
      "Couldn't check the sign-in: Gemini CLI sign-in check timed out after 30s. Try again.",
    );
    expect(m.prerequisites.checkCorePrerequisites).not.toHaveBeenCalled();
    expect(m.appState.savePrerequisiteCache).not.toHaveBeenCalled();

    checkSignIn.mockResolvedValue({ signedIn: false, message: 'Authentication required' });
    m.prerequisites.checkCorePrerequisites.mockResolvedValue({ git: { ok: true }, agents: {} });
    await expect(invoke(IPC.PREREQUISITES_CHECK_SIGN_IN, 'gemini')).resolves.toMatchObject({ git: { ok: true } });
  });
});

// ─── Checks on renderer input ───

describe('renderer input checks', () => {
  it('preview: unknown pages, commands and malformed bounds are refused', async () => {
    expect(() => invoke(IPC.PREVIEW_NAVIGATE, 's1', 'other', 'http://localhost:3000')).toThrow('Invalid preview request');
    expect(() => invoke(IPC.PREVIEW_COMMAND, 's1', 'user', 'rm')).toThrow('Invalid preview request');
    expect(() => invoke(IPC.PREVIEW_NAVIGATE, 'nope', 'user', 'http://localhost:3000')).toThrow("isn't ready");

    invoke(IPC.PREVIEW_NAVIGATE, 's1', 'user', 'http://localhost:3000');
    expect(m.previewManager.navigate).toHaveBeenCalledWith('s1', wt, '/repo', 'user', 'http://localhost:3000');

    invoke(IPC.PREVIEW_SET_VIEWPORT, 's1', { x: 0, y: 0, width: Number.NaN, height: 10 });
    expect(m.previewManager.setViewport).not.toHaveBeenCalled();
    invoke(IPC.PREVIEW_SET_VIEWPORT, 's1', null);
    expect(m.previewManager.setViewport).toHaveBeenLastCalledWith('s1', null, false);
    const bounds = { x: 0, y: 0, width: 10, height: 10 };
    invoke(IPC.PREVIEW_SET_VIEWPORT, 's1', bounds, true);
    expect(m.previewManager.setViewport).toHaveBeenLastCalledWith('s1', bounds, true);
  });

  it('preview: Clear sign-ins clears the thread\'s project, and refuses anything else', async () => {
    await expect(invoke(IPC.PREVIEW_CLEAR_SIGN_INS, 42)).rejects.toThrow('Invalid preview request');
    await expect(invoke(IPC.PREVIEW_CLEAR_SIGN_INS, 'nope')).rejects.toThrow("isn't ready");
    expect(m.previewManager.clearSignIns).not.toHaveBeenCalled();

    await invoke(IPC.PREVIEW_CLEAR_SIGN_INS, 's1');
    expect(m.previewManager.clearSignIns).toHaveBeenCalledWith('/repo');
  });

  it('OPEN_EXTERNAL opens web links only', async () => {
    await expect(invoke(IPC.OPEN_EXTERNAL, 'file:///C:/Windows/System32/calc.exe')).rejects.toThrow('Only http/https');
    await invoke(IPC.OPEN_EXTERNAL, 'https://example.com');
    expect(shell.openExternal).toHaveBeenCalledTimes(1);
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com');
  });

  it('app state: each getter reads only its own field', () => {
    m.appState.loadOpenTabs.mockReturnValue(['t']);
    m.appState.loadSessionSort.mockReturnValue({ key: 'age', dir: 'desc' });
    m.appState.loadSidebarWidth.mockReturnValue(240);
    m.appState.loadCollapsedPanels.mockReturnValue({ sidebar: true });
    expect(invoke(IPC.APP_STATE_GET_OPEN_TABS)).toEqual(['t']);
    expect(invoke(IPC.APP_STATE_GET_SESSION_SORT)).toEqual({ key: 'age', dir: 'desc' });
    expect(invoke(IPC.APP_STATE_GET_SIDEBAR_WIDTH)).toBe(240);
    expect(invoke(IPC.APP_STATE_GET_COLLAPSED_PANELS)).toEqual({ sidebar: true });
  });

  it('app state: To do flags go to app-state, which checks them', () => {
    m.appState.loadTodoSessionIds.mockReturnValue(['a']);
    expect(invoke(IPC.APP_STATE_GET_TODO)).toEqual(['a']);
    // null (an unreadable file) reaches the renderer as is, so it keeps its list
    m.appState.loadTodoSessionIds.mockReturnValue(null);
    expect(invoke(IPC.APP_STATE_GET_TODO)).toBeNull();
    invoke(IPC.APP_STATE_SET_TODO, ['a']);
    expect(m.appState.saveTodoSessionIds).toHaveBeenCalledWith(['a']);
  });

  it('app state: pins and snoozes go to app-state, which checks them', () => {
    m.appState.loadPinnedSessionIds.mockReturnValue(['a']);
    m.appState.loadSnoozedSessions.mockReturnValue({ b: 5 });
    expect(invoke(IPC.APP_STATE_GET_PINNED)).toEqual(['a']);
    expect(invoke(IPC.APP_STATE_GET_SNOOZED)).toEqual({ b: 5 });
    invoke(IPC.APP_STATE_SET_PINNED, ['c']);
    invoke(IPC.APP_STATE_SET_SNOOZED, { d: 6 });
    expect(m.appState.savePinnedSessionIds).toHaveBeenCalledWith(['c']);
    expect(m.appState.saveSnoozedSessions).toHaveBeenCalledWith({ d: 6 });
  });

  it('app state: unread ids must be strings, sidebar widths finite numbers', () => {
    invoke(IPC.APP_STATE_SET_UNREAD, [1, 2]);
    invoke(IPC.APP_STATE_SET_UNREAD, 'a');
    expect(m.appState.saveUnreadSessionIds).not.toHaveBeenCalled();
    invoke(IPC.APP_STATE_SET_UNREAD, ['a', 'b']);
    expect(m.appState.saveUnreadSessionIds).toHaveBeenCalledWith(['a', 'b']);

    invoke(IPC.APP_STATE_SET_SIDEBAR_WIDTH, 'wide');
    invoke(IPC.APP_STATE_SET_SIDEBAR_WIDTH, Number.POSITIVE_INFINITY);
    invoke(IPC.APP_STATE_SET_SIDEBAR_WIDTH, 241.6);
    expect(m.appState.saveSidebarWidth).toHaveBeenCalledTimes(1);
    expect(m.appState.saveSidebarWidth).toHaveBeenCalledWith(242);
  });

  it('renderer error reports are typed and trimmed before logging', () => {
    invoke(IPC.APP_REPORT_ERROR, { kind: 'error' });
    expect(logRendererError).not.toHaveBeenCalled();

    invoke(IPC.APP_REPORT_ERROR, { kind: 7, message: 'm'.repeat(5000), stack: 's'.repeat(9000), sessionId: 3, timestamp: 'now' });
    const report = vi.mocked(logRendererError).mock.calls[0][0];
    expect(report).toMatchObject({ source: 'renderer', kind: 'error' });
    expect(report.message).toHaveLength(2000);
    expect(report.stack).toHaveLength(8000);
    expect(report).not.toHaveProperty('sessionId');
    expect(typeof report.timestamp).toBe('number');
  });

  it('idle sleep loop lines are logged only as strings, on one line, capped', () => {
    invoke(IPC.APP_LOG_IDLE, 42);
    invoke(IPC.APP_LOG_IDLE, { line: 'session=s1 focused' });
    invoke(IPC.APP_LOG_IDLE, '');
    expect(m.logger.debug).not.toHaveBeenCalled();

    invoke(IPC.APP_LOG_IDLE, 'session=s1 focused');
    expect(m.logger.debug).toHaveBeenCalledWith('[idle] session=s1 focused');

    invoke(IPC.APP_LOG_IDLE, 'session=s1 x\r\n[2026-01-01] [ERROR] forged' + 'y'.repeat(5000));
    const line = m.logger.debug.mock.calls[1][0] as string;
    expect(line.startsWith('[idle] session=s1 x [2026-01-01] [ERROR] forged')).toBe(true);
    expect(line).not.toMatch(/[\r\n]/);
    expect(line.length).toBeLessThanOrEqual('[idle] '.length + IDLE_LOG_MAX_CHARS);
    expect(m.logger.debug).toHaveBeenCalledTimes(2);
  });

  it("tells the tray how many threads need attention, even with the badge off", async () => {
    const { closeToTray } = await import('./close-to-tray.js');
    const noted = vi.spyOn(closeToTray, 'noteAttention');
    invoke(IPC.WIN_SET_ATTENTION_BADGE, 0, null, 3);
    invoke(IPC.WIN_SET_ATTENTION_BADGE, 2, 'data:x');
    expect(noted.mock.calls).toEqual([[3], [2]]);
    expect(vi.mocked(applyAttentionBadge).mock.calls[0][1]).toBe(0);
    noted.mockRestore();
  });

  it('attention badge counts are whole, non-negative numbers', () => {
    invoke(IPC.WIN_SET_ATTENTION_BADGE, -3, 'data:x');
    invoke(IPC.WIN_SET_ATTENTION_BADGE, 2.7, 42);
    invoke(IPC.WIN_SET_ATTENTION_BADGE, 'many', null);
    expect(vi.mocked(applyAttentionBadge).mock.calls.map(([, n, url]) => [n, url])).toEqual([
      [0, 'data:x'], [2, null], [0, null],
    ]);
  });

  describe('PTY_SPAWN', () => {
    const SHELL = { file: 'pwsh.exe', args: ['-NoLogo'] };
    /** The real ticket rule: one per session, dropped when it's closed. */
    let tickets: Map<string, object>;
    beforeEach(() => {
      tickets = new Map();
      m.terminalManager.openTicket.mockImplementation((id: string) => {
        if (!tickets.has(id)) tickets.set(id, {});
        return tickets.get(id);
      });
      m.terminalManager.holdsTicket.mockImplementation((id: string, t: object) => tickets.get(id) === t);
      m.terminalManager.spawnPty.mockReturnValue({ ok: true });
      m.settings.getSettings.mockReturnValue({ terminalShell: 'pwsh' });
      m.terminalShell.shellToStart.mockResolvedValue({ program: SHELL });
    });

    /** A new thread still being set up: its worktree comes when `make` is
     *  called, and its setup ends when `finish` is. */
    function settingUp(id: string) {
      let made = false;
      let wake: ((info: unknown) => void) | undefined;
      let finish!: () => void;
      const setup = new Promise<void>((r) => { finish = r; });
      m.sessionManager.setupSettled.mockImplementation((s: string) => (s === id ? setup : undefined));
      m.worktreeManager.getWorktree.mockImplementation((s: string) => (s === id && made ? { ...wtInfo(), id } : undefined));
      m.worktreeManager.whenRegistered.mockImplementation((s: string, signal: AbortSignal) =>
        new Promise((resolve) => {
          wake = resolve;
          signal.addEventListener('abort', () => resolve(undefined));
        }));
      return {
        make: () => { made = true; wake?.({ ...wtInfo(), id }); },
        finish: () => {
          m.sessionManager.setupSettled.mockReturnValue(undefined);
          finish();
        },
      };
    }

    it("opens the terminal in the thread's worktree", async () => {
      await expect(invoke(IPC.PTY_SPAWN, 's1')).resolves.toEqual({ ok: true });
      expect(m.terminalManager.spawnPty).toHaveBeenCalledWith('s1', wt, sender, SHELL);
    });

    it('starts the shell picked in Settings, and says when it is gone', async () => {
      m.terminalShell.shellToStart.mockResolvedValue({ program: SHELL, missingShell: 'pwsh' });
      await expect(invoke(IPC.PTY_SPAWN, 's1')).resolves.toEqual({ ok: true, missingShell: 'pwsh' });
      expect(m.terminalShell.shellToStart).toHaveBeenCalledWith('pwsh');
    });

    it('opens nothing once the thread was closed while the shell was looked for', async () => {
      m.terminalShell.shellToStart.mockImplementation(async () => { tickets.delete('s1'); return { program: SHELL }; });
      await expect(invoke(IPC.PTY_SPAWN, 's1')).resolves.toEqual({ ok: false, error: 'The thread was closed.' });
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
    });

    it('says why when the thread has no worktree', async () => {
      await expect(invoke(IPC.PTY_SPAWN, 'nope')).resolves.toEqual({ ok: false, error: expect.stringContaining('no worktree') });
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
    });

    it("waits for a new thread's worktree instead of failing", async () => {
      const thread = settingUp('new');
      const spawning = invoke(IPC.PTY_SPAWN, 'new');
      await flush();
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
      thread.make();
      await expect(spawning).resolves.toEqual({ ok: true });
      expect(m.terminalManager.spawnPty).toHaveBeenCalledWith('new', wt, sender, SHELL);
    });

    it('stops waiting when the setup ends without one', async () => {
      const thread = settingUp('new');
      const spawning = invoke(IPC.PTY_SPAWN, 'new');
      await flush();
      thread.finish();
      await expect(spawning).resolves.toEqual({ ok: false, error: expect.stringContaining('no worktree') });
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
    });

    it('waits through the next step when one takes over (the checks, then the setup)', async () => {
      let endChecks!: () => void;
      const checks = new Promise<void>((r) => { endChecks = r; });
      const thread = settingUp('new');
      const setup = m.sessionManager.setupSettled.getMockImplementation()!('new');
      m.sessionManager.setupSettled.mockReturnValueOnce(checks);
      const spawning = invoke(IPC.PTY_SPAWN, 'new');
      await flush();
      m.sessionManager.setupSettled.mockReturnValue(setup);
      endChecks();
      await flush();
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
      thread.make();
      await expect(spawning).resolves.toEqual({ ok: true });
    });

    it('opens nothing once the thread was closed or deleted while it waited', async () => {
      const thread = settingUp('new');
      const spawning = invoke(IPC.PTY_SPAWN, 'new');
      await flush();
      // SESSION_CLOSE / SESSION_DESTROY: killAllForSession drops the ticket.
      tickets.delete('new');
      thread.make();
      await expect(spawning).resolves.toEqual({ ok: false, error: 'The thread was closed.' });
      expect(m.terminalManager.spawnPty).not.toHaveBeenCalled();
    });
  });
});

// ─── Adapters, skills, MCP ───

describe('adapters, skills and MCP config', () => {
  beforeEach(() => {
    m.adapterRegistry.list.mockReturnValue([]);
  });

  it('AGENT_GET_ADAPTER_CONTROLS describes the first model when none is chosen', () => {
    const getControls = vi.fn(() => ['c']);
    m.adapterRegistry.getDefault.mockReturnValue({ getModels: () => [{ id: 'm1' }, { id: 'm2' }], getControls });

    invoke(IPC.AGENT_GET_ADAPTER_CONTROLS);
    invoke(IPC.AGENT_GET_ADAPTER_CONTROLS, undefined, 'm2');
    expect(getControls.mock.calls).toEqual([['m1'], ['m2']]);

    m.adapterRegistry.get.mockReturnValue(undefined);
    expect(invoke(IPC.AGENT_GET_ADAPTER_CONTROLS, 'unknown')).toEqual([]);
  });

  it('SKILLS_ADD needs an agent that can add skills and a project folder', async () => {
    m.sessionManager.getSessionAdapter.mockReturnValue(undefined);
    m.worktreeManager.getAdapterType.mockResolvedValue(undefined);
    m.adapterRegistry.getDefault.mockReturnValue({ displayName: 'Plain' });
    await expect(invoke(IPC.SKILLS_ADD, 's1', '/repo', { name: 'x' })).rejects.toThrow('does not support adding skills');

    const addSkill = vi.fn();
    m.adapterRegistry.getDefault.mockReturnValue({ displayName: 'Claude Code', addSkill });
    m.sessionManager.getWorktreePath.mockReturnValue(undefined);
    await expect(invoke(IPC.SKILLS_ADD, 's1', '', { name: 'x' })).rejects.toThrow('No project root');

    // Only a whole skill, at a scope there is, and only its fields.
    const def = { name: 'x', description: 'd', instructions: 'i', scope: 'project' };
    await expect(invoke(IPC.SKILLS_ADD, 's1', '/repo', { name: 'x' })).rejects.toThrow('No skill given');
    await expect(invoke(IPC.SKILLS_ADD, 's1', '/repo', { ...def, scope: 'session' })).rejects.toThrow('No skill given');
    await invoke(IPC.SKILLS_ADD, 's1', '/repo', { ...def, extra: true });
    expect(addSkill).toHaveBeenCalledWith('/repo', def, []);
  });

  it("skills of a thread that isn't running come from its own agent, and none from one that is gone", async () => {
    const listSkills = vi.fn(async () => [{ name: 'gem' }]);
    m.sessionManager.getSessionAdapter.mockReturnValue(undefined);
    m.sessionManager.getWorktreePath.mockReturnValue(undefined);
    m.adapterRegistry.getDefault.mockReturnValue({ displayName: 'Claude Code', listSkills: vi.fn(async () => [{ name: 'claude' }]) });
    m.worktreeManager.getAdapterType.mockResolvedValue('gemini-cli');
    m.adapterRegistry.get.mockImplementation((id: string) => (id === 'gemini-cli' ? { displayName: 'Gemini CLI', listSkills } : undefined));
    expect(await invoke(IPC.SKILLS_LIST, 's1', '/repo')).toEqual([{ name: 'gem' }]);

    m.worktreeManager.getAdapterType.mockResolvedValue('removed-agent');
    expect(await invoke(IPC.SKILLS_LIST, 's1', '/repo')).toEqual([]);
    await expect(invoke(IPC.SKILLS_ADD, 's1', '/repo', { name: 'x' })).rejects.toThrow("isn't available any more");
  });

  it("shares and links in Claude Code's folders: the thread's agent's when it needs links, else the default's", async () => {
    const found = { toShare: [{ name: 'own' }] };
    sharing.skillSharing.mockResolvedValue(found);
    m.sessionManager.getSessionAdapter.mockReturnValue(undefined);
    m.sessionManager.getWorktreePath.mockReturnValue('/wt');
    const accountDirs = { project: ['.claude/skills'], user: ['/home/me/.claude-work/skills'] };
    m.worktreeManager.getAdapterType.mockResolvedValue('claude-work');
    m.adapterRegistry.get.mockImplementation((id: string) => (id === 'claude-work'
      ? { displayName: 'Claude (work)', skillDirs: accountDirs }
      : { displayName: 'Gemini CLI', skillDirs: { project: ['.agents/skills'], user: ['.agents/skills'] } }));
    expect(await invoke(IPC.SKILLS_SHARING, 's1', '/repo')).toEqual(found);
    expect(sharing.skillSharing).toHaveBeenCalledWith('/wt', { ...accountDirs, userLinks: [] });
    await invoke(IPC.SKILLS_LINK, 's1', '/repo');
    expect(sharing.linkSkills).toHaveBeenCalledWith('/wt', { ...accountDirs, userLinks: [] });

    // Another agent's thread is told what Claude Code's folders have.
    m.worktreeManager.getAdapterType.mockResolvedValue('gemini-cli');
    expect(await invoke(IPC.SKILLS_SHARING, 's1', '/repo')).toEqual({ toShare: [{ name: 'own' }] });
    expect(sharing.skillSharing).toHaveBeenLastCalledWith('/wt', { project: [path.join('.claude', 'skills')], user: [path.join('.claude', 'skills')], userFirst: true, fromMain: true, userLinks: [] });
  });

  it("reads, saves and opens a skill in the thread's agent's folders and project root", async () => {
    const dirs = { project: ['.claude/skills'], user: ['/home/me/.claude-work/skills'] };
    const listed = '/wt/.claude/skills/notes/SKILL.md';
    const shared = '/wt/.agents/skills/notes/SKILL.md';
    m.sessionManager.getSessionAdapter.mockReturnValue({ displayName: 'Claude (work)', skillDirs: dirs });
    m.sessionManager.getWorktreePath.mockReturnValue('/wt');
    skillFiles.readSkillFile.mockResolvedValue({ path: shared, content: 'text', linkPath: listed });
    expect(await invoke(IPC.SKILLS_READ, 's1', '/repo', listed)).toEqual({ path: shared, content: 'text', linkPath: listed });
    expect(skillFiles.readSkillFile).toHaveBeenCalledWith('/wt', { ...dirs, userLinks: [] }, listed);

    await invoke(IPC.SKILLS_SAVE, 's1', '/repo', listed, 'text', 'new text');
    expect(skillFiles.saveSkillFile).toHaveBeenCalledWith('/wt', { ...dirs, userLinks: [] }, listed, 'text', 'new text');

    await invoke(IPC.SKILLS_SET_REACH, 's1', '/repo', listed, { agents: 'all', projects: 'all', extra: 1 });
    expect(sharing.setSkillReach).toHaveBeenCalledWith('/wt', { ...dirs, userLinks: [] }, listed, { agents: 'all', projects: 'all' });
    await expect(invoke(IPC.SKILLS_SET_REACH, 's1', '/repo', listed, { agents: 'everyone', projects: 'all' })).rejects.toThrow('No reach given');

    // Shows the file edited in its folder, not the link.
    await invoke(IPC.SKILLS_SHOW_FOLDER, 's1', '/repo', listed);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(shared);

    // Opens the file edited, not the link, as a worktree file opens.
    vi.mocked(launchEditor).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await invoke(IPC.SKILLS_OPEN, 's1', '/repo', listed);
    expect(launchEditor).toHaveBeenNthCalledWith(1, 'code', shared, undefined);
    expect(launchEditor).toHaveBeenNthCalledWith(2, 'cursor', shared, undefined);
    expect(shell.openPath).toHaveBeenCalledWith(shared);
    vi.mocked(launchEditor).mockResolvedValue(false);
    vi.mocked(shell.openPath).mockResolvedValue('No application is associated');
    await expect(invoke(IPC.SKILLS_OPEN, 's1', '/repo', listed)).rejects.toThrow('Could not open SKILL.md');
  });

  it("links personal skills for every current Claude account, not other agents or accounts taken out of Settings", async () => {
    const claudeDirs = { project: ['.claude/skills'], user: ['.claude/skills'], userFirst: true };
    const account = (slug: string) => ({ id: `claude-account-${slug}`, account: { name: slug, configDir: `/h/.claude-${slug}` }, skillDirs: { ...claudeDirs, user: [`/h/.claude-${slug}/skills`] } });
    m.adapterRegistry.list.mockReturnValue([
      { id: 'claude-code', skillDirs: claudeDirs },
      account('work'),
      { id: 'gemini-cli', skillDirs: { project: ['.agents/skills'], user: ['.agents/skills'] } },
      account('old'),
    ]);
    m.settings.getSettings.mockReturnValue({ claudeAccounts: [{ id: 'work', name: 'work', configDir: '/h/.claude-work' }] });
    m.sessionManager.getSessionAdapter.mockReturnValue({ displayName: 'Gemini CLI', skillDirs: { project: ['.agents/skills'], user: ['.agents/skills'] } });
    m.sessionManager.getWorktreePath.mockReturnValue('/wt');
    await invoke(IPC.SKILLS_SET_REACH, 's1', '/repo', '/wt/.agents/skills/x/SKILL.md', { agents: 'all', projects: 'all' });
    expect(sharing.setSkillReach).toHaveBeenCalledWith('/wt', expect.objectContaining({ userLinks: ['.claude/skills', '/h/.claude-work/skills'] }), '/wt/.agents/skills/x/SKILL.md', { agents: 'all', projects: 'all' });
  });

  it('edits no skill without a path and text, an agent with skill folders, or a project root', async () => {
    m.sessionManager.getSessionAdapter.mockReturnValue({ displayName: 'Plain' });
    await expect(invoke(IPC.SKILLS_READ, 's1', '/repo', '/x/SKILL.md')).rejects.toThrow('no skill files');
    m.sessionManager.getSessionAdapter.mockReturnValue({ displayName: 'Claude Code', skillDirs: { project: ['.claude/skills'], user: ['.claude/skills'] } });
    await expect(invoke(IPC.SKILLS_READ, 's1', '/repo', 42)).rejects.toThrow('No skill given');
    await expect(invoke(IPC.SKILLS_SAVE, 's1', '/repo', '/x/SKILL.md', 'old', undefined)).rejects.toThrow('No skill text given');
    m.sessionManager.getWorktreePath.mockReturnValue(null);
    await expect(invoke(IPC.SKILLS_SAVE, 's1', '', '/x/SKILL.md', 'old', 'new')).rejects.toThrow('No project root');
    await expect(invoke(IPC.SKILLS_SET_REACH, 's1', '', '/x/SKILL.md', { agents: 'all', projects: 'all' })).rejects.toThrow('No project root');
    await expect(invoke(IPC.SKILLS_SHOW_FOLDER, 's1', '', '/x/SKILL.md')).rejects.toThrow('No project root');
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(skillFiles.readSkillFile).not.toHaveBeenCalled();
    expect(skillFiles.saveSkillFile).not.toHaveBeenCalled();
    expect(sharing.setSkillReach).not.toHaveBeenCalled();
  });

  it("lists a project's MCP servers, which starts them, only once the user said to use its settings", async () => {
    const listConfiguredMcpServers = vi.fn(() => Promise.resolve([]));
    const projectRuns = vi.fn().mockResolvedValue(null);
    m.appState.loadProjectTrust.mockReturnValue({});
    m.adapterRegistry.getDefault.mockReturnValue({ id: 'claude-code', listConfiguredMcpServers, projectRuns });
    expect(await invoke(IPC.MCP_CONFIG_LIST, '/repo')).toEqual({ servers: [] });
    expect(listConfiguredMcpServers.mock.calls).toEqual([['/repo']]);
    listConfiguredMcpServers.mockClear();
    projectRuns.mockResolvedValue({ entries: [{ text: 'MCP server x: y', id: 'never-asked', folder: '/repo' }], fingerprint: 'f' });
    expect(await invoke(IPC.MCP_CONFIG_LIST, '/repo')).toEqual({ servers: [], projectLeftOut: true });
    expect(listConfiguredMcpServers.mock.calls).toEqual([[]]);
  });

  it('takes a project MCP server the user adds in Settings as said yes to', async () => {
    const entry = (id: string) => ({ text: `MCP server ${id}`, id, folder: '/repo' });
    const projectRuns = vi.fn().mockResolvedValueOnce({ entries: [entry('old')], fingerprint: 'f' }).mockResolvedValueOnce({ entries: [entry('old'), entry('mine')], fingerprint: 'g' });
    m.adapterRegistry.getDefault.mockReturnValue({ id: 'claude-code', addConfiguredMcpServer: vi.fn().mockResolvedValue(undefined), projectRuns });
    await invoke(IPC.MCP_CONFIG_ADD, { name: 'mine', scope: 'project', cwd: '/repo' });
    expect(m.appState.saveProjectTrust.mock.calls).toEqual([[expect.any(String), { mine: 'use' }]]);
  });

  it("refuses MCP and plugin calls for an agent that isn't registered, rather than change the default's", async () => {
    const addConfiguredMcpServer = vi.fn();
    m.adapterRegistry.getDefault.mockReturnValue({ id: 'claude-code', addConfiguredMcpServer });
    m.adapterRegistry.get.mockReturnValue(undefined);
    await expect(invoke(IPC.MCP_CONFIG_ADD, { name: 'x' }, 'removed-agent')).rejects.toThrow('The agent "removed-agent" isn\'t available');
    expect(addConfiguredMcpServer).not.toHaveBeenCalled();
    await invoke(IPC.MCP_CONFIG_ADD, { name: 'x' });
    expect(addConfiguredMcpServer).toHaveBeenCalledWith({ name: 'x' });
  });

  it('keeps Plugins on the built-in agent whatever the default agent is', async () => {
    const listPlugins = vi.fn(async () => ({ installed: [{ id: 'p' }], available: [] }));
    m.adapterRegistry.getDefault.mockReturnValue({ id: 'gemini-cli', capabilities: { plugins: false } });
    m.adapterRegistry.getBuiltInDefault.mockReturnValue({ id: 'claude-code', capabilities: { plugins: true }, listPlugins });
    expect(await invoke(IPC.PLUGIN_LIST)).toEqual({ installed: [{ id: 'p' }], available: [] });
  });

  it('lists no plugins for an agent without them, and refuses to install one', async () => {
    const listPlugins = vi.fn();
    m.adapterRegistry.get.mockReturnValue({ id: 'gemini-cli', capabilities: { plugins: false }, listPlugins });
    expect(await invoke(IPC.PLUGIN_LIST, 'gemini-cli')).toEqual({ installed: [], available: [] });
    expect(listPlugins).not.toHaveBeenCalled();
    await expect(invoke(IPC.PLUGIN_INSTALL, 'p', 'user', 'gemini-cli')).rejects.toThrow('Adapter "gemini-cli" does not support plugins');
  });

  it('passes plugin installs and changes to the built-in agent', async () => {
    const agent = {
      id: 'claude-code', capabilities: { plugins: true },
      installPlugin: vi.fn(), uninstallPlugin: vi.fn(), enablePlugin: vi.fn(), disablePlugin: vi.fn(),
    };
    m.adapterRegistry.getBuiltInDefault.mockReturnValue(agent);
    await invoke(IPC.PLUGIN_INSTALL, 'p', 'project');
    await invoke(IPC.PLUGIN_INSTALL, 'q');
    const place = { scope: 'user' };
    await invoke(IPC.PLUGIN_UNINSTALL, 'p', place);
    await invoke(IPC.PLUGIN_ENABLE, 'p', place);
    await invoke(IPC.PLUGIN_DISABLE, 'p', place);
    expect(agent.installPlugin.mock.calls).toEqual([['p', 'project'], ['q', 'user']]);
    expect(agent.uninstallPlugin).toHaveBeenCalledWith('p', place);
    expect(agent.enablePlugin).toHaveBeenCalledWith('p', place);
    expect(agent.disablePlugin).toHaveBeenCalledWith('p', place);
  });

  it('MCP_CONFIG_APPROVE approves a server for the project and all its worktrees', async () => {
    const approveProjectMcpServer = vi.fn();
    m.adapterRegistry.getDefault.mockReturnValue({ id: 'claude', approveProjectMcpServer });
    m.worktreeManager.list.mockResolvedValue([{ path: '/wt/a' }, { path: '/wt/b' }, { path: '/wt/unknown', unchecked: true }]);

    await invoke(IPC.MCP_CONFIG_APPROVE, 'srv', '/repo');
    expect(approveProjectMcpServer).toHaveBeenCalledWith('srv', ['/repo', '/wt/a', '/wt/b']);

    m.projectPath.projectKind.mockResolvedValue('missing');
    await expect(invoke(IPC.MCP_CONFIG_APPROVE, 'srv', '/nowhere')).rejects.toThrow("The project folder /nowhere wasn't found");
  });
});

describe('SETTINGS_SAVE', () => {
  it('applies the saved, checked settings rather than what the renderer sent', () => {
    const saved = { theme: 'system', alwaysOnTop: false };
    m.settings.getSettings.mockReturnValue(saved);

    invoke(IPC.SETTINGS_SAVE, { theme: 'bogus', alwaysOnTop: false });
    expect(m.settings.saveSettings).toHaveBeenCalledWith({ theme: 'bogus', alwaysOnTop: false });
    expect(m.settings.applyImmediateEffects).toHaveBeenCalledWith(win, saved);
  });
});

describe('Claude accounts', () => {
  beforeEach(() => {
    m.settings.getSettings.mockReturnValue({ claudeAccounts: [{ id: 'work', name: 'Work', configDir: '' }] });
  });

  it('previews the folder an account would use, or why it cannot be added', async () => {
    const ok = await invoke(IPC.CLAUDE_ACCOUNT_PREVIEW, { name: 'Client', configDir: '' });
    expect(ok).toMatchObject({ ok: true });
    expect(ok.configDir).toMatch(/\.claude-client$/);
    expect(await invoke(IPC.CLAUDE_ACCOUNT_PREVIEW, { name: 'work', configDir: '' }))
      .toEqual({ ok: false, error: 'You already have an account called "Work". Pick another name.' });
    expect(m.registerClaudeAccount).not.toHaveBeenCalled();
  });

  it('registers an added account straight away and returns the entry to save', async () => {
    const result = await invoke(IPC.CLAUDE_ACCOUNT_ADD, { name: 'Client', configDir: '' });
    expect(result).toEqual({ setting: { id: 'client', name: 'Client', configDir: '' }, adapterId: 'claude-account-client' });
    expect(m.registerClaudeAccount).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude-account-client', name: 'Client' }));
    // Its models are read now, not when a thread first runs on it.
    expect(m.registerClaudeAccount.mock.results.at(-1)!.value.refreshModels).toHaveBeenCalledOnce();
  });

  it('drops a key an account of that name left behind', async () => {
    await invoke(IPC.CLAUDE_ACCOUNT_ADD, { name: 'Client', configDir: '' });
    expect(m.credentials.clearApiKey).not.toHaveBeenCalled();
    m.credentials.hasApiKey.mockReturnValueOnce(true);
    await invoke(IPC.CLAUDE_ACCOUNT_ADD, { name: 'Client', configDir: '' });
    expect(m.credentials.clearApiKey).toHaveBeenCalledExactlyOnceWith('claude-account-client');
  });

  it('turns an account away without registering it', async () => {
    await expect(Promise.resolve().then(() => invoke(IPC.CLAUDE_ACCOUNT_ADD, { name: 'Work', configDir: '' }))).rejects.toThrow(/already have an account/);
    expect(m.registerClaudeAccount).not.toHaveBeenCalled();
  });
});

describe('notifications', () => {
  it('asks the focused window to say it, and shows it on the desktop otherwise', async () => {
    const isFocused = vi.fn(() => true);
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue({ ...win, isDestroyed: () => false, isFocused } as never);
    vi.mocked(shouldAnnounce).mockImplementation((_settings, _kind, focused) => focused);
    const req = { kind: 'turn_complete', sessionId: 's1', title: 't', body: 'b' };
    expect(await invoke(IPC.NOTIFY_SHOW, req)).toBe(true);
    expect(showOsNotification).not.toHaveBeenCalled();
    isFocused.mockReturnValue(false);
    expect(await invoke(IPC.NOTIFY_SHOW, req)).toBe(false);
    expect(showOsNotification).toHaveBeenCalledExactlyOnceWith(expect.anything(), req, expect.anything());
  });
});
