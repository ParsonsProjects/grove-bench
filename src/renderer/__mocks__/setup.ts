import { afterAll, vi } from 'vitest';
import { configure } from '@testing-library/svelte';
import type { GroveBenchAPI, OpenWorktreeFileResult, PrActionResult, PrUpdateResult, ThreadTurnState } from '../../shared/types.js';
import type { ThreadItems } from '../../shared/thread-items.js';
import { DEFAULT_VIEW_ID, starterViews } from '../../shared/sidebar-views.js';
import { DEFAULT_BOARD_VIEW_ID, starterBoardViews } from '../../shared/board-views.js';

// Panels and dialogs load their code on first use (lazyComponent), and under
// test Vite compiles it then: on a busy machine that takes longer than
// testing-library's default 1 s wait (findBy*, waitFor). 5 s for all of them,
// so a test that opens one needn't remember to allow for it. The renderer's
// test timeout (vitest.config.mts) is longer, so a wait gives up first.
configure({ asyncUtilTimeout: 5000 });

// A closed bits-ui dialog resets the page body's style on a timer (24ms by
// default, see bits-ui's body-scroll-lock). One left over from a file's last
// test can fire after jsdom is torn down and throw "document is not defined",
// which fails the run. Let it fire while the page still exists.
afterAll(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

// jsdom has no scrollIntoView, which bits-ui calls on a list's picked option a
// moment after the list opens or changes. A test that stands in for it only
// while it runs can miss a late call on a busy machine, and the error fails
// the run with every test passing.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

// ─── localStorage mock ───
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => { store[key] = value; }),
    removeItem: vi.fn((key: string) => { delete store[key]; }),
    clear: vi.fn(() => { store = {}; }),
    // As Storage has them, for code that walks every key (queue-storage.ts).
    get length() { return Object.keys(store).length; },
    key: vi.fn((index: number) => Object.keys(store)[index] ?? null),
  };
})();
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock });

/** Main's answer for a thread with no turn under way, nothing asked and no
 *  agent running (the turn state history pages carry). */
const IDLE_TURN: ThreadTurnState = Object.freeze({ midTurn: false, pendingPromptIds: [] as string[], agentLive: false });

// ─── window.groveBench mock ───
const mockGroveBench = {
  onAgentEvent: vi.fn(() => vi.fn()),
  offAgentEvent: vi.fn(),
  respondToPermission: vi.fn().mockResolvedValue(true),
  respondToElicitation: vi.fn().mockResolvedValue(true),
  respondToLimit: vi.fn().mockResolvedValue(true),
  getDailySpend: vi.fn().mockResolvedValue(0),
  getThreadUsage: vi.fn().mockResolvedValue({ spendUsd: 0, tokens: { input: 0, output: 0 } }),
  getUsageSummary: vi.fn().mockResolvedValue({
    total: { usd: 0, input: 0, output: 0, ms: 0, turns: 0 },
    byModel: [],
    byThread: [],
    byDay: [],
    undated: { usd: 0, input: 0, output: 0, ms: 0, turns: 0 },
    recordingSince: null,
    backfilling: false,
  }),
  setMode: vi.fn().mockResolvedValue(undefined),
  getControls: vi.fn().mockResolvedValue({ descriptors: [], values: {} }),
  setControl: vi.fn().mockResolvedValue(undefined),
  setModel: vi.fn().mockResolvedValue(undefined),
  getModels: vi.fn().mockResolvedValue([]),
  getUsage: vi.fn().mockResolvedValue(null),
  getCachedUsage: vi.fn().mockResolvedValue(null),
  switchAgent: vi.fn().mockResolvedValue(undefined),
  stopBackgroundTask: vi.fn().mockResolvedValue(undefined),
  listAdapters: vi.fn().mockResolvedValue([]),
  previewClaudeAccount: vi.fn().mockResolvedValue({ ok: false, error: 'Enter a name for the account, such as Work.' }),
  addClaudeAccount: vi.fn(),
  listRegistryAgents: vi.fn().mockResolvedValue([]),
  getRegistryIcon: vi.fn().mockResolvedValue(null),
  refreshCatalogs: vi.fn().mockResolvedValue({ fetchedAt: null }),
  onModelsChanged: vi.fn(() => () => {}),
  getAdapterControls: vi.fn().mockResolvedValue([]),
  listMcpServers: vi.fn().mockResolvedValue([]),
  getMcpContextCost: vi.fn().mockResolvedValue([]),
  reconnectMcpServer: vi.fn().mockResolvedValue(undefined),
  setMcpServerEnabled: vi.fn().mockResolvedValue(undefined),
  authenticateMcpServer: vi.fn().mockResolvedValue({ callbackExpected: false }),
  reconnectDownMcpServers: vi.fn().mockResolvedValue(undefined),
  onMcpStatus: vi.fn(() => () => {}),
  onSystemInfo: vi.fn(() => () => {}),
  getSystemInfo: vi.fn(() => Promise.resolve(null as import('../../shared/types.js').AgentSystemInfo | null)),
  getContextUsage: vi.fn(() => Promise.resolve(null as import('../../shared/types.js').ThreadContextUsage | null)),
  mcpConfigList: vi.fn().mockResolvedValue([]),
  mcpConfigAdd: vi.fn().mockResolvedValue(undefined),
  mcpConfigRemove: vi.fn().mockResolvedValue(undefined),
  mcpConfigApprove: vi.fn().mockResolvedValue(undefined),
  revertFile: vi.fn(),
  stageFile: vi.fn(() => Promise.resolve()),
  unstageFile: vi.fn(() => Promise.resolve()),
  commit: vi.fn(() => Promise.resolve()),
  generateCommitMessage: vi.fn(() => Promise.resolve('feat: mock commit message')),
  push: vi.fn(() => Promise.resolve()),
  getGitSyncStatus: vi.fn(() => Promise.resolve({ upstream: null, ahead: 0, behind: 0 } as import('../../shared/types.js').GitSyncStatus)),
  getLinkedStatus: vi.fn((_sessionId: string, _opts?: { timeout?: number }) => Promise.resolve([] as import('../../shared/types.js').LinkedProjectStatus[])),
  linkProject: vi.fn((_sessionId: string, repoPath: string) => Promise.resolve({ link: { repoPath, path: `/wt/linked/${repoPath}`, branch: 'feat' } })),
  unlinkProject: vi.fn(() => Promise.resolve()),
  getBranchCommits: vi.fn((_sessionId: string, _base?: string, _opts?: { timeout?: number; merged?: string[] }) => Promise.resolve({ commits: [] } as import('../../shared/types.js').BranchCommitsResult)),
  gitLogCommits: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').CommitEntry[])),
  gitRebase: vi.fn(() => Promise.resolve({ success: true } as import('../../shared/types.js').GitOpResult)),
  gitCherryPick: vi.fn(() => Promise.resolve({ success: true } as import('../../shared/types.js').GitOpResult)),
  gitSquash: vi.fn(() => Promise.resolve({ success: true } as import('../../shared/types.js').GitOpResult)),
  getDefaultBranch: vi.fn(() => Promise.resolve('main')),
  addRepo: vi.fn(() => Promise.resolve(null as import('../../shared/types.js').PickedProject | null)),
  rememberRepo: vi.fn(() => Promise.resolve()),
  repoKind: vi.fn(() => Promise.resolve('git' as import('../../shared/types.js').ProjectKind)),
  hasGitIdentity: vi.fn(() => Promise.resolve(true)),
  onUpdateStatus: vi.fn(() => () => {}),
  getUpdateState: vi.fn(() => Promise.resolve({ currentVersion: '0.0.0-test', enabled: true, status: null } as import('../../shared/types.js').UpdateState)),
  downloadUpdate: vi.fn(() => Promise.resolve()),
  restartToUpdate: vi.fn(() => Promise.resolve()),
  winIsMaximized: vi.fn(() => Promise.resolve(false)),
  winMinimize: vi.fn(),
  winMaximize: vi.fn(),
  winClose: vi.fn(),
  listBranches: vi.fn((_repoPath: string, _opts?: { fetch?: boolean }) => Promise.resolve([] as string[])),
  listCheckedOutBranches: vi.fn((_repoPath: string) => Promise.resolve({} as Record<string, string>)),
  switchBranch: vi.fn(() => Promise.resolve({ success: false, error: 'not mocked' } as import('../../shared/types.js').BranchSwitchResult)),
  syncBranch: vi.fn((_sessionId: string) => Promise.resolve(null as import('../../shared/types.js').BranchSyncResult | null)),
  getCheckoutSharers: vi.fn((sessionId: string) => Promise.resolve([sessionId])),
  getPrs: vi.fn((_sessionId: string) => Promise.resolve([] as import('../../shared/types.js').PrInfo[])),
  listOpenPrs: vi.fn((_repoPath: string) => Promise.resolve([] as import('../../shared/types.js').OpenPrSummary[])),
  listReviewRequests: vi.fn((_repoPath: string) => Promise.resolve([] as import('../../shared/types.js').ReviewRequest[])),
  createPr: vi.fn(() => Promise.resolve({ number: 1, url: 'https://example.com/pull/1' } as import('../../shared/types.js').PrInfo)),
  getPrActionOptions: vi.fn(async () => ({ methods: ['squash', 'merge', 'rebase'], deleteBranchOnMerge: false, autoMergeAllowed: true, mergeQueue: false, canMergeAsAdmin: false, canEnableAutoMerge: true, canDisableAutoMerge: true, canUpdateBranch: false, canDeleteBranch: true, stackedPrs: 0 })),
  mergePr: vi.fn(async (): Promise<PrActionResult> => ({ merged: true })),
  deletePrBranch: vi.fn(async (): Promise<PrActionResult> => ({ branchDeleted: true })),
  setPrAutoMerge: vi.fn(async () => {}),
  setPrDraft: vi.fn(async () => {}),
  setPrOpen: vi.fn(async () => {}),
  updatePrBranch: vi.fn(async (): Promise<PrUpdateResult> => ({ pulled: true })),
  getPrReviewComments: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').PrReviewComment[])),
  submitPrReview: vi.fn((_sessionId: string, _review: import('../../shared/types.js').PrReviewSubmit) =>
    Promise.resolve({ url: null, inline: 0, quoted: 0 } as import('../../shared/types.js').PrReviewSubmitResult)),
  getPrJobLog: vi.fn((_sessionId: string, _repo: string, _jobId: string) =>
    Promise.resolve({ text: '' } as import('../../shared/ci-log.js').CiLogTail)),
  rerunPrFailedJobs: vi.fn((_sessionId: string, _repo: string, _runId: string) => Promise.resolve()),
  rewindSession: vi.fn(() => Promise.resolve()),
  bringBackFiles: vi.fn(() => Promise.resolve()),
  continueGitOperation: vi.fn(() => Promise.resolve()),
  abortGitOperation: vi.fn(() => Promise.resolve()),
  getCheckpointDiff: vi.fn(() => Promise.resolve('')),
  listCheckpoints: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').CheckpointListItem[])),
  getDiffHistory: vi.fn(() => Promise.resolve({ entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 } } as import('../../shared/types.js').DiffHistoryResult)),
  getCheckpointFiles: vi.fn((_sessionId: string, _uuid: string, _scope: import('../../shared/types.js').CheckpointDiffScope) => Promise.resolve({ entries: [] } as import('../../shared/types.js').GitStatusResult)),
  getCheckpointFileDiff: vi.fn((_sessionId: string, _uuid: string, _scope: import('../../shared/types.js').CheckpointDiffScope, _filePath: string) => Promise.resolve({ kind: 'text', patch: '' } as import('../../shared/types.js').FileDiffResult)),
  getCheckpointFileLines: vi.fn((_sessionId: string, _uuid: string, _scope: import('../../shared/types.js').CheckpointDiffScope, _filePath: string) => Promise.resolve(null as import('../../shared/types.js').FileLinesResult)),
  clearEventHistory: vi.fn(() => Promise.resolve()),
  getEventHistoryPage: vi.fn((_sessionId: string, _limit: number, _beforeIndex?: number): Promise<import('../../shared/types.js').EventHistoryPage> =>
    Promise.resolve({ events: [], totalCount: 0, startIndex: 0, turn: IDLE_TURN })),
  getThreadItems: vi.fn((): Promise<ThreadItems> => Promise.resolve({ tasks: [], tasksEventIndex: null, files: [] })),
  searchEventHistory: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').EventSearchHit[])),
  searchAllEventHistory: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').CrossSessionSearchHit[])),
  getSessionPreviews: vi.fn(() => Promise.resolve({} as Record<string, import('../../shared/types.js').SessionPreview>)),
  autoNameSession: vi.fn(() => Promise.resolve(null as string | null)),
  autoNameBranch: vi.fn((_sessionId: string) => Promise.resolve(null as string | null)),
  getConversationGoal: vi.fn((_sessionId: string) => Promise.resolve({ text: null, source: null, hidden: false } as import('../../shared/types.js').ConversationGoal | null)),
  getConversationGoals: vi.fn((_sessionIds: string[]) => Promise.resolve({} as Record<string, import('../../shared/types.js').ConversationGoal>)),
  setConversationGoal: vi.fn((_sessionId: string, text: string) => Promise.resolve({ text: text || null, source: 'user', hidden: false } as import('../../shared/types.js').ConversationGoal | null)),
  autoConversationGoal: vi.fn((_sessionId: string) => Promise.resolve(null as import('../../shared/types.js').ConversationGoal | null)),
  refreshConversationGoal: vi.fn((_sessionId: string) => Promise.resolve(null as import('../../shared/types.js').ConversationGoal | null)),
  setConversationGoalHidden: vi.fn((_sessionId: string, hidden: boolean) => Promise.resolve({ text: null, source: null, hidden } as import('../../shared/types.js').ConversationGoal | null)),
  getGitStatus: vi.fn((_sessionId: string) => Promise.resolve({ entries: [] } as import('../../shared/types.js').GitStatusResult)),
  listFiles: vi.fn(() => Promise.resolve([] as string[])),
  getFileDiff: vi.fn((_sessionId: string, _filePath: string, _staged?: boolean) => Promise.resolve({ kind: 'text', patch: '' } as import('../../shared/types.js').FileDiffResult)),
  openInEditor: vi.fn(() => Promise.resolve()),
  getFileLines: vi.fn((_sessionId: string, _filePath: string, _staged?: boolean) => Promise.resolve(null as import('../../shared/types.js').FileLinesResult)),
  sendMessage: vi.fn(),
  dismissCutOff: vi.fn(async (_sessionId: string) => true),
  steerMessage: vi.fn(async (_sessionId: string, _content: string, _uuid: string): Promise<'steered' | 'not-running' | 'unsupported'> => 'steered'),
  openAttachedFile: vi.fn(() => Promise.resolve(true)),
  readAttachedFile: vi.fn((): Promise<string | null> => Promise.resolve(null)),
  openWorktreeFile: vi.fn((): Promise<OpenWorktreeFileResult> => Promise.resolve({ kind: 'opened' })),
  // A relative path is the thread's own project's.
  locateChangedFile: vi.fn((_sessionId: string, filePath: string): Promise<import('../../shared/types.js').ChangedFileLocation | null> =>
    Promise.resolve({ path: filePath.replace(/\\/g, '/') })),
  downloadImage: vi.fn((): Promise<string | null> => Promise.resolve('image.png')),
  showImageInFolder: vi.fn(() => Promise.resolve(true)),
  showAttachedFileInFolder: vi.fn(() => Promise.resolve(true)),
  showWorktreeFileInFolder: vi.fn(() => Promise.resolve(true)),
  notify: vi.fn(),
  testNotification: vi.fn().mockResolvedValue('sent'),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  onSettingsChanged: vi.fn((_callback: (patch: Partial<import('../../shared/types.js').GroveBenchSettings>) => void) => () => {}),
  listSessions: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').SessionInfo[])),
  validateRepo: vi.fn(() => Promise.resolve(true)),
  checkPrerequisites: vi.fn(() => Promise.resolve({ git: { available: true, meetsMinimum: true }, agents: { 'claude-code': { available: true, authenticated: true } } } as import('../../shared/types.js').PrerequisiteStatus)),
  getCachedPrerequisites: vi.fn(() => Promise.resolve(null as import('../../shared/types.js').PrerequisiteStatus | null)),
  checkGhPrerequisite: vi.fn(() => Promise.resolve({ available: false })),
  checkAgentSignIn: vi.fn(() => Promise.resolve({ git: { available: true }, agents: {} })),
  setApiKey: vi.fn((adapterId: string, _key: string) => Promise.resolve({ git: { available: true, meetsMinimum: true }, agents: { [adapterId]: { available: true, authenticated: false, apiKey: { label: 'API key', helpUrl: 'https://example.com', saved: true, canStore: true } } } } as import('../../shared/types.js').PrerequisiteStatus)),
  clearApiKey: vi.fn((adapterId: string) => Promise.resolve({ git: { available: true, meetsMinimum: true }, agents: { [adapterId]: { available: true, authenticated: false, apiKey: { label: 'API key', helpUrl: 'https://example.com', saved: false, canStore: true } } } } as import('../../shared/types.js').PrerequisiteStatus)),
  notifyRestoreComplete: vi.fn(),
  listWorktrees: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').WorktreeInfo[])),
  resumeSession: vi.fn(() => Promise.resolve({ id: '' })),
  listRepos: vi.fn(() => Promise.resolve([] as string[])),
  getSessionSort: vi.fn(() => Promise.resolve({ key: 'age', dir: 'desc' } as import('../../shared/types.js').SessionSortState)),
  setSessionSort: vi.fn(),
  getBoardViews: vi.fn(() => Promise.resolve({ views: starterBoardViews(), activeId: DEFAULT_BOARD_VIEW_ID })),
  setBoardViews: vi.fn(),
  getSidebarViews: vi.fn(() => Promise.resolve({ views: starterViews(), activeId: DEFAULT_VIEW_ID })),
  setSidebarViews: vi.fn(),
  getSidebarViewFolds: vi.fn(() => Promise.resolve({} as import('../../shared/sidebar-views.js').SidebarViewFolds)),
  setSidebarViewFolds: vi.fn(),
  getSidebarWidth: vi.fn(() => Promise.resolve(null as number | null)),
  setSidebarWidth: vi.fn(),
  getCollapsedPanels: vi.fn(() => Promise.resolve({} as import('../../shared/types.js').CollapsedPanels)),
  setCollapsedPanels: vi.fn(),
  getCollapsedFollowUpProjects: vi.fn(() => Promise.resolve([] as string[])),
  setCollapsedFollowUpProjects: vi.fn(),
  getConversationGroups: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').ConversationGroup[] | null)),
  setConversationGroups: vi.fn(),
  getUnreadSessions: vi.fn(() => Promise.resolve([] as string[])),
  setUnreadSessions: vi.fn(),
  getTodoSessions: vi.fn(() => Promise.resolve([] as string[] | null)),
  setTodoSessions: vi.fn(),
  listSkillSchedules: vi.fn(() => Promise.resolve([] as import('../../shared/skill-schedules.js').SkillSchedule[] | null)),
  saveSkillSchedule: vi.fn(),
  deleteSkillSchedule: vi.fn(() => Promise.resolve()),
  recordSkillScheduleRun: vi.fn((_id: string, _outcome: object) => Promise.resolve(null as import('../../shared/skill-schedules.js').SkillSchedule | null)),
  onSkillScheduleDue: vi.fn((_callback: (id: string) => void) => () => {}),
  onSkillSchedulesChanged: vi.fn((_callback: (schedules: import('../../shared/skill-schedules.js').SkillSchedule[]) => void) => () => {}),
  onAppError: vi.fn(() => () => {}),
  reportError: vi.fn(),
  reportFreeze: vi.fn(),
  reportTiming: vi.fn(),
  logIdle: vi.fn(),
  recordPerformanceTrace: vi.fn(() => Promise.resolve({ name: 'trace-test.pftrace', sizeBytes: 1024, seconds: 10 })),
  showPerformanceFile: vi.fn(() => Promise.resolve()),
  setAttentionBadge: vi.fn(),
  onSpellcheckMenu: vi.fn(() => () => {}),
  spellcheckReplace: vi.fn(),
  spellcheckAddWord: vi.fn(),
  listBookmarks: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').Bookmark[])),
  addBookmark: vi.fn((b: Omit<import('../../shared/types.js').Bookmark, 'id' | 'createdAt'>) =>
    Promise.resolve({ ...b, id: 'generated-id', createdAt: 0 })),
  removeBookmark: vi.fn(() => Promise.resolve()),
  updateBookmark: vi.fn(() => Promise.resolve()),
  listFollowUps: vi.fn(() => Promise.resolve([] as import('../../shared/follow-ups.js').FollowUp[] | null)),
  addFollowUp: vi.fn((
    repoPath: string, title: string, details: string, priority?: import('../../shared/follow-ups.js').FollowUpPriority,
  ): Promise<{ followUp: import('../../shared/follow-ups.js').FollowUp; existing: boolean }> => Promise.resolve({
    followUp: { id: 'new1', repoPath, title, details, createdAt: 0, priority: priority ?? 'normal' },
    existing: false,
  })),
  setFollowUpDone: vi.fn(() => Promise.resolve()),
  closeFollowUp: vi.fn(() => Promise.resolve()),
  setFollowUpPriority: vi.fn(() => Promise.resolve()),
  followUpStarted: vi.fn(() => Promise.resolve()),
  removeFollowUp: vi.fn(() => Promise.resolve()),
  onFollowUpsChanged: vi.fn((_callback: (change: import('../../shared/follow-ups.js').FollowUpsChange) => void) => () => {}),
  findEventIndexByUuid: vi.fn(() => Promise.resolve(null as number | null)),
  memoryList: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').MemoryEntry[])),
  memoryRead: vi.fn((_repoPath: string, _relativePath: string) => Promise.resolve(null as string | null)),
  memoryWrite: vi.fn(() => Promise.resolve(true)),
  memoryDelete: vi.fn(() => Promise.resolve(true)),
  memoryCompactPreview: vi.fn(() => Promise.resolve({
    agentId: 'claude-code', agentName: 'Claude Agent', model: 'claude-haiku-4-5', fileCount: 0, totalBytes: 0,
    maxGroups: 6, parallelMerges: 3, plan: null, planDigest: null,
  } as import('../../shared/types.js').MemoryCompactionPreview)),
  memoryCompact: vi.fn(() => Promise.resolve({ compacted: false, filesChanged: [] } as import('../../shared/types.js').MemoryCompactionStatus)),
  memoryCompactCancel: vi.fn(() => Promise.resolve(true)),
  onMemoryCompactEvent: vi.fn(() => () => {}),
  memoryListBackups: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').MemoryBackupInfo[])),
  memoryRestoreBackup: vi.fn(() => Promise.resolve({ restored: false, filesChanged: [] } as import('../../shared/types.js').MemoryRestoreStatus)),
  memoryUndoCompaction: vi.fn(() => Promise.resolve({ restored: false, filesChanged: [] } as import('../../shared/types.js').MemoryRestoreStatus)),
  memoryStats: vi.fn(() => Promise.resolve({
    promptBytes: 0, budgetBytes: 16 * 1024, fileCount: 0, sessionNoteCount: 0,
    fullFiles: [], unlistedFiles: [], lastCompactedAt: null,
  } as import('../../shared/types.js').MemoryStatsResult)),
  memoryBackupPreview: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').MemoryBackupFile[])),
  memoryReadBackupFile: vi.fn(() => Promise.resolve(null as string | null)),
  memoryListArchived: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').ArchivedMemoryNote[])),
  memoryDeleteArchived: vi.fn(() => Promise.resolve(true)),
  openExternal: vi.fn(() => Promise.resolve()),
  previewNavigate: vi.fn(() => Promise.resolve()),
  previewCommand: vi.fn(() => Promise.resolve()),
  previewSetViewport: vi.fn(),
  previewSnapshot: vi.fn(() => Promise.resolve(null as string | null)),
  previewFocus: vi.fn(() => Promise.resolve(true)),
  previewAgentFrame: vi.fn(() => Promise.resolve(null as { version: number; dataUrl: string } | null)),
  previewClearSignIns: vi.fn(() => Promise.resolve()),
  previewGetStates: vi.fn(() => Promise.resolve({} as Record<string, { user: import('../../shared/types.js').PreviewPageState | null; agent: import('../../shared/types.js').PreviewPageState | null }>)),
  onPreviewState: vi.fn((_cb: (sessionId: string, page: import('../../shared/types.js').PreviewPageKind, state: import('../../shared/types.js').PreviewPageState | null) => void) => () => {}),
  onPreviewKey: vi.fn((_cb: (sessionId: string, key: import('../../shared/types.js').PreviewKeyForward) => void) => () => {}),

  // The rest of the bridge: harmless defaults, so a component that calls one
  // in a test gets an answer rather than "is not a function". Tests that care
  // override them. Calls whose answer has no sensible default reject.
  removeRepo: vi.fn((_repoPath: string) => Promise.resolve()),
  createSession: vi.fn(() => notMocked('createSession')),
  closeSession: vi.fn((_id: string) => Promise.resolve()),
  destroySession: vi.fn((_id: string, _deleteBranch?: boolean) => Promise.resolve()),
  stopSession: vi.fn(() => Promise.resolve()),
  sleepSession: vi.fn(() => Promise.resolve(true)),
  wakeSession: vi.fn(() => Promise.resolve()),
  renameSession: vi.fn((_sessionId: string, _displayName: string) => Promise.resolve()),
  renameBranch: vi.fn(() => notMocked('renameBranch')),
  openSessionFolder: vi.fn(() => Promise.resolve()),
  exportThread: vi.fn(() => Promise.resolve(null)),
  exportUsage: vi.fn(() => Promise.resolve(null)),
  getOpenTabs: vi.fn(() => Promise.resolve([] as string[])),
  setOpenTabs: vi.fn(),
  onSessionStatus: vi.fn(() => () => {}),
  onFocusSession: vi.fn(() => () => {}),
  onWindowFocus: vi.fn(() => () => {}),
  onPowerResume: vi.fn(() => () => {}),
  onAppClosing: vi.fn(() => () => {}),
  getEventHistory: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').AgentEvent[])),
  getEventHistoryCount: vi.fn(() => Promise.resolve(0)),
  getImageDiffContent: vi.fn(() => Promise.resolve({ working: null, head: null } as import('../../shared/types.js').ImageDiffContent)),
  readFile: vi.fn(() => Promise.resolve('')),
  ptySpawn: vi.fn(() => Promise.resolve({ ok: true } as import('../../shared/types.js').PtySpawnResult)),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  ptyKill: vi.fn(() => Promise.resolve()),
  ptyIsAlive: vi.fn(() => Promise.resolve(false)),
  onPtyData: vi.fn(() => () => {}),
  onPtyExit: vi.fn(() => () => {}),
  listSkills: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').SkillInfo[])),
  listAgentSkills: vi.fn((_agentId: string, _repoPath: string) => Promise.resolve([] as import('../../shared/types.js').SkillInfo[])),
  addSkill: vi.fn(() => notMocked('addSkill')),
  readSkill: vi.fn((_sessionId: string, _fallbackPath: string, _skillPath: string) => notMocked('readSkill') as Promise<import('../../shared/types.js').SkillFile>),
  saveSkill: vi.fn((_sessionId: string, _fallbackPath: string, _skillPath: string, _expected: string, _content: string) => notMocked('saveSkill') as Promise<import('../../shared/types.js').SkillInfo>),
  setSkillReach: vi.fn((_sessionId: string, _fallbackPath: string, _skillPath: string, _reach: import('../../shared/types.js').SkillReach) => Promise.resolve()),
  showSkillFolder: vi.fn((_sessionId: string, _fallbackPath: string, _skillPath: string) => Promise.resolve()),
  openSkillInEditor: vi.fn((_sessionId: string, _fallbackPath: string, _skillPath: string) => Promise.resolve()),
  getSkillSharing: vi.fn((_sessionId: string, _fallbackPath: string) => Promise.resolve({ toShare: [] } as import('../../shared/types.js').SkillSharing)),
  linkSkills: vi.fn((_sessionId: string, _fallbackPath: string) => Promise.resolve({ done: [], skipped: [] } as import('../../shared/types.js').SkillChanges)),
  getSkillSuggestions: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').SkillSuggestion[])),
  analyzeSkillSuggestions: vi.fn(() => Promise.resolve([] as import('../../shared/types.js').SkillSuggestion[])),
  dismissSkillSuggestion: vi.fn(() => Promise.resolve()),
  pluginList: vi.fn(() => Promise.resolve({ installed: [], available: [] } as import('../../shared/types.js').PluginListResult)),
  pluginInstall: vi.fn(() => Promise.resolve()),
  pluginUninstall: vi.fn(() => Promise.resolve()),
  pluginEnable: vi.fn(() => Promise.resolve()),
  pluginDisable: vi.fn(() => Promise.resolve()),
  checkForUpdate: vi.fn(() => Promise.resolve(null as import('../../shared/types.js').UpdateStatus | null)),
};

function notMocked(name: string): Promise<never> {
  return Promise.reject(new Error(`window.groveBench.${name} is not mocked in this test`));
}

// Fails the type check when the bridge gains a method the mock lacks.
const coversBridge: Record<keyof GroveBenchAPI, unknown> = mockGroveBench;
void coversBridge;
// Attach the IPC bridge onto the existing (jsdom) window rather than replacing
// it — replacing window wipes addEventListener/dispatchEvent and breaks any
// component test that mounts a component using window event listeners.
if (typeof globalThis.window === 'undefined') {
  Object.defineProperty(globalThis, 'window', { value: {}, writable: true, configurable: true });
}
(globalThis.window as unknown as { groveBench: typeof mockGroveBench }).groveBench = mockGroveBench;

export { IDLE_TURN, localStorageMock, mockGroveBench };
