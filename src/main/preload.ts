import { contextBridge, ipcRenderer } from 'electron';
import type { GroveBenchAPI, CreateSessionOpts, PermissionDecision } from '../shared/types.js';
import { IPC } from '../shared/types.js';

const api: GroveBenchAPI = {
  // Repo operations
  addRepo: () => ipcRenderer.invoke(IPC.REPO_SELECT),
  cloneProject: (opts: import('../shared/types.js').CloneProjectOpts) => ipcRenderer.invoke(IPC.REPO_CLONE, opts),
  stopClone: () => ipcRenderer.invoke(IPC.REPO_CLONE_STOP),
  onCloneProgress: (callback: (progress: import('../shared/new-project.js').CloneProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: import('../shared/new-project.js').CloneProgress) => callback(progress);
    ipcRenderer.on(IPC.REPO_CLONE_PROGRESS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.REPO_CLONE_PROGRESS, handler);
    };
  },
  createProject: (opts: import('../shared/types.js').NewProjectOpts) => ipcRenderer.invoke(IPC.REPO_CREATE, opts),
  newProjectParent: () => ipcRenderer.invoke(IPC.REPO_NEW_PARENT),
  pickProjectParent: (from: string) => ipcRenderer.invoke(IPC.REPO_PICK_PARENT, from),
  removeRepo: (repoPath: string) => ipcRenderer.invoke(IPC.REPO_REMOVE, repoPath),
  validateRepo: (path: string) => ipcRenderer.invoke(IPC.REPO_VALIDATE, path),
  repoKind: (path: string) => ipcRenderer.invoke(IPC.REPO_KIND, path),
  leftBehind: (repoPath: string) => ipcRenderer.invoke(IPC.REPO_LEFT_BEHIND, repoPath),
  bringOver: (from: string, repoPath: string) => ipcRenderer.invoke(IPC.REPO_BRING_OVER, from, repoPath),
  rememberRepo: (path: string) => ipcRenderer.invoke(IPC.REPO_REMEMBER, path),
  hasGitIdentity: (path: string) => ipcRenderer.invoke(IPC.GIT_HAS_IDENTITY, path),

  // Session operations
  createSession: (opts: CreateSessionOpts) =>
    ipcRenderer.invoke(IPC.SESSION_CREATE, opts),
  resumeSession: (id: string, repoPath: string) =>
    ipcRenderer.invoke(IPC.SESSION_RESUME, id, repoPath),
  stopSession: (id: string) =>
    ipcRenderer.invoke(IPC.SESSION_STOP, id),
  closeSession: (id: string) =>
    ipcRenderer.invoke(IPC.SESSION_CLOSE, id),
  sleepSession: (id: string) =>
    ipcRenderer.invoke(IPC.SESSION_SLEEP, id),
  wakeSession: (id: string) =>
    ipcRenderer.invoke(IPC.SESSION_WAKE, id),
  stopBackgroundTask: (sessionId: string, taskId: string) =>
    ipcRenderer.invoke(IPC.SESSION_STOP_TASK, sessionId, taskId),
  linkProject: (sessionId: string, repoPath: string) =>
    ipcRenderer.invoke(IPC.SESSION_LINK_PROJECT, sessionId, repoPath),
  unlinkProject: (sessionId: string, repoPath: string, deleteBranch: boolean) =>
    ipcRenderer.invoke(IPC.SESSION_UNLINK_PROJECT, sessionId, repoPath, deleteBranch),
  onLinksChanged: (callback: (sessionId: string, repos: string[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, repos: string[]) => callback(sessionId, repos);
    ipcRenderer.on(IPC.SESSION_LINKS_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SESSION_LINKS_CHANGED, handler);
    };
  },
  destroySession: (id: string, deleteBranch?: boolean, deleteConversation?: boolean, mergedHeads?: string[]) =>
    ipcRenderer.invoke(IPC.SESSION_DESTROY, id, deleteBranch, deleteConversation, mergedHeads),
  renameSession: (sessionId: string, displayName: string) =>
    ipcRenderer.invoke(IPC.SESSION_RENAME, sessionId, displayName),
  autoNameSession: (sessionId: string) =>
    ipcRenderer.invoke(IPC.SESSION_AUTO_NAME, sessionId),
  getConversationGoal: (sessionId: string) =>
    ipcRenderer.invoke(IPC.SESSION_GOAL_GET, sessionId),
  getConversationGoals: (sessionIds: string[]) =>
    ipcRenderer.invoke(IPC.SESSION_GOALS_GET, sessionIds),
  setConversationGoal: (sessionId: string, text: string) =>
    ipcRenderer.invoke(IPC.SESSION_GOAL_SET, sessionId, text),
  autoConversationGoal: (sessionId: string) =>
    ipcRenderer.invoke(IPC.SESSION_GOAL_AUTO, sessionId),
  refreshConversationGoal: (sessionId: string, substituteAgent?: string) =>
    ipcRenderer.invoke(IPC.SESSION_GOAL_REFRESH, sessionId, substituteAgent),
  setConversationGoalHidden: (sessionId: string, hidden: boolean) =>
    ipcRenderer.invoke(IPC.SESSION_GOAL_HIDE, sessionId, hidden),
  listSessions: () => ipcRenderer.invoke(IPC.SESSION_LIST),
  hasThread: (sessionId) => ipcRenderer.invoke(IPC.SESSION_EXISTS, sessionId),

  // Worktree operations
  listWorktrees: (repoPath: string) => ipcRenderer.invoke(IPC.WORKTREE_LIST, repoPath),
  listRepos: () => ipcRenderer.invoke(IPC.WORKTREE_LIST_REPOS) as Promise<string[]>,
  listThreadIds: () => ipcRenderer.invoke(IPC.WORKTREE_THREAD_IDS) as Promise<string[]>,

  // Branch operations
  listBranches: (repoPath: string, opts?: { fetch?: boolean }) => ipcRenderer.invoke(IPC.BRANCH_LIST, repoPath, opts),
  listCheckedOutBranches: (repoPath: string) =>
    ipcRenderer.invoke(IPC.BRANCH_CHECKED_OUT, repoPath) as Promise<Record<string, string>>,
  getDefaultBranch: (repoPath: string) => ipcRenderer.invoke(IPC.BRANCH_DEFAULT, repoPath) as Promise<string>,
  getKnownDefaultBranch: (repoPath: string) => ipcRenderer.invoke(IPC.BRANCH_DEFAULT_KNOWN, repoPath) as Promise<string | null>,
  threadDiskUsage: (sessionId: string) => ipcRenderer.invoke(IPC.THREAD_DISK_USAGE, sessionId),
  freeThreadSpace: (sessionId: string) => ipcRenderer.invoke(IPC.THREAD_FREE_SPACE, sessionId),
  projectCopyFiles: (repoPath: string, patterns: string[] | null) => ipcRenderer.invoke(IPC.PROJECT_COPY_FILES, repoPath, patterns),
  renameBranch: (sessionId: string, newBranchName: string) =>
    ipcRenderer.invoke(IPC.BRANCH_RENAME, sessionId, newBranchName),
  switchBranch: (sessionId: string, branch: string, opts: { create: boolean; busySessionIds: string[] }) =>
    ipcRenderer.invoke(IPC.BRANCH_SWITCH, sessionId, branch, opts),
  syncBranch: (sessionId: string) =>
    ipcRenderer.invoke(IPC.BRANCH_SYNC, sessionId),
  getCheckoutSharers: (sessionId: string) =>
    ipcRenderer.invoke(IPC.CHECKOUT_SHARERS, sessionId) as Promise<string[]>,
  autoNameBranch: (sessionId: string) =>
    ipcRenderer.invoke(IPC.BRANCH_AUTO_NAME, sessionId),

  // Agent I/O
  sendMessage: (
    sessionId: string,
    content: string,
    images?: import('../shared/types.js').ImageAttachment[],
    files?: import('../shared/types.js').FileAttachment[],
    opts?: { continued?: boolean; replaces?: string[]; uuid?: string },
  ) => ipcRenderer.send(IPC.AGENT_SEND, sessionId, content, images, files, opts),
  dismissCutOff: (sessionId: string) => ipcRenderer.invoke(IPC.SESSION_DISMISS_CUT_OFF, sessionId) as Promise<boolean>,
  /** Send a message into the turn that is running now (Claude Code). Says
   *  'not-running' or 'unsupported' when it didn't go, to queue it instead. */
  steerMessage: (sessionId: string, content: string, uuid: string): Promise<'steered' | 'not-running' | 'unsupported'> =>
    ipcRenderer.invoke(IPC.AGENT_STEER, sessionId, content, uuid),
  showAttachedFileInFolder: (sessionId: string, file: string) =>
    ipcRenderer.invoke(IPC.ATTACHMENT_SHOW_IN_FOLDER, sessionId, file) as Promise<boolean>,
  openAttachedFile: (sessionId: string, file: string) =>
    ipcRenderer.invoke(IPC.ATTACHMENT_OPEN, sessionId, file),
  readAttachedFile: (sessionId: string, file: string) =>
    ipcRenderer.invoke(IPC.ATTACHMENT_READ, sessionId, file),
  showWorktreeFileInFolder: (sessionId: string, filePath: string) =>
    ipcRenderer.invoke(IPC.WORKTREE_FILE_SHOW_IN_FOLDER, sessionId, filePath) as Promise<boolean>,
  openWorktreeFile: (sessionId: string, filePath: string) =>
    ipcRenderer.invoke(IPC.WORKTREE_FILE_OPEN, sessionId, filePath),
  locateChangedFile: (sessionId: string, filePath: string) =>
    ipcRenderer.invoke(IPC.WORKTREE_FILE_LOCATE, sessionId, filePath),
  downloadImage: (sessionId: string, source: import('../shared/types.js').ImageSource, name?: string) =>
    ipcRenderer.invoke(IPC.IMAGE_DOWNLOAD, sessionId, source, name) as Promise<string | null>,
  showImageInFolder: (sessionId: string, source: import('../shared/types.js').ImageSource) =>
    ipcRenderer.invoke(IPC.IMAGE_SHOW_IN_FOLDER, sessionId, source) as Promise<boolean>,
  respondToPermission: (sessionId: string, decision: PermissionDecision) =>
    ipcRenderer.invoke(IPC.AGENT_PERMISSION, sessionId, decision),
  respondToElicitation: (sessionId: string, requestId: string, response: import('../shared/types.js').McpElicitationResponse) =>
    ipcRenderer.invoke(IPC.AGENT_ELICITATION, sessionId, requestId, response),
  respondToLimit: (sessionId: string, requestId: string, decision: 'continue' | 'stop') =>
    ipcRenderer.invoke(IPC.AGENT_LIMIT, sessionId, requestId, decision) as Promise<boolean>,
  getDailySpend: () =>
    ipcRenderer.invoke(IPC.LIMITS_DAILY_SPEND) as Promise<number>,
  getThreadUsage: (sessionId: string) =>
    ipcRenderer.invoke(IPC.LIMITS_THREAD_USAGE, sessionId) as Promise<import('../shared/types.js').ThreadUsage>,
  getUsageSummary: (since: number | null) =>
    ipcRenderer.invoke(IPC.USAGE_SUMMARY, since) as Promise<import('../shared/types.js').UsageSummary>,
  exportUsage: (since: number | null) =>
    ipcRenderer.invoke(IPC.USAGE_EXPORT, since) as Promise<string | null>,
  onAgentEvent: (sessionId: string, callback: (event: import('../shared/types.js').AgentEvent, index?: number) => void) => {
    const channel = `${IPC.AGENT_EVENT}:${sessionId}`;
    const handler = (_event: Electron.IpcRendererEvent, data: import('../shared/types.js').AgentEvent, index?: number) =>
      callback(data, index);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },
  offAgentEvent: (sessionId: string) => {
    ipcRenderer.removeAllListeners(`${IPC.AGENT_EVENT}:${sessionId}`);
  },
  getEventHistory: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_HISTORY, sessionId),
  getEventHistoryPage: (sessionId: string, limit: number, beforeIndex?: number) =>
    ipcRenderer.invoke(IPC.AGENT_HISTORY_PAGE, sessionId, limit, beforeIndex),
  getEventHistoryCount: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_HISTORY_COUNT, sessionId),
  getThreadItems: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_THREAD_ITEMS, sessionId),
  searchEventHistory: (sessionId: string, query: string, limit?: number) =>
    ipcRenderer.invoke(IPC.AGENT_HISTORY_SEARCH, sessionId, query, limit),
  searchAllEventHistory: (sessionIds: string[], query: string, limitPerSession?: number, maxHits?: number) =>
    ipcRenderer.invoke(IPC.AGENT_HISTORY_SEARCH_ALL, sessionIds, query, limitPerSession, maxHits),
  getSessionPreviews: (sessionIds: string[]) =>
    ipcRenderer.invoke(IPC.SESSION_PREVIEWS, sessionIds),
  findEventIndexByUuid: (sessionId: string, uuid: string) =>
    ipcRenderer.invoke(IPC.FIND_EVENT_INDEX_BY_UUID, sessionId, uuid),

  // Bookmarks
  listBookmarks: () => ipcRenderer.invoke(IPC.BOOKMARKS_LIST),
  addBookmark: (bookmark: Omit<import('../shared/types.js').Bookmark, 'id' | 'createdAt'>) =>
    ipcRenderer.invoke(IPC.BOOKMARK_ADD, bookmark),
  removeBookmark: (id: string) => ipcRenderer.invoke(IPC.BOOKMARK_REMOVE, id),
  updateBookmark: (id: string, patch: Partial<Pick<import('../shared/types.js').Bookmark, 'note' | 'eventIndex'>>) =>
    ipcRenderer.invoke(IPC.BOOKMARK_UPDATE, id, patch),

  // Follow-ups
  listFollowUps: () => ipcRenderer.invoke(IPC.FOLLOW_UPS_LIST),
  getFollowUpsCopies: () => ipcRenderer.invoke(IPC.FOLLOW_UPS_COPIES),
  dismissFollowUpsCopies: () => ipcRenderer.invoke(IPC.FOLLOW_UPS_COPIES_DISMISS),
  openFollowUpsCopy: () => ipcRenderer.invoke(IPC.FOLLOW_UPS_COPIES_OPEN),
  addFollowUp: (repoPath: string, title: string, details: string, priority?: import('../shared/follow-ups.js').FollowUpPriority) =>
    ipcRenderer.invoke(IPC.FOLLOW_UP_ADD, repoPath, title, details, priority),
  setFollowUpDone: (id: string, done: boolean) => ipcRenderer.invoke(IPC.FOLLOW_UP_SET_DONE, id, done),
  closeFollowUp: (id: string) => ipcRenderer.invoke(IPC.FOLLOW_UP_CLOSE, id),
  setFollowUpPriority: (id: string, priority: import('../shared/follow-ups.js').FollowUpPriority) =>
    ipcRenderer.invoke(IPC.FOLLOW_UP_SET_PRIORITY, id, priority),
  followUpStarted: (id: string, sessionId: string) => ipcRenderer.invoke(IPC.FOLLOW_UP_STARTED, id, sessionId),
  removeFollowUp: (id: string) => ipcRenderer.invoke(IPC.FOLLOW_UP_REMOVE, id),
  onFollowUpsChanged: (callback: (change: import('../shared/follow-ups.js').FollowUpsChange) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, change: import('../shared/follow-ups.js').FollowUpsChange) => callback(change);
    ipcRenderer.on(IPC.FOLLOW_UPS_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.FOLLOW_UPS_CHANGED, handler);
    };
  },

  // Threads whose worktrees the sweep put in the trash
  getTrashedThreads: () => ipcRenderer.invoke(IPC.TRASHED_THREADS_GET),
  trashedThreadsShown: () => ipcRenderer.invoke(IPC.TRASHED_THREADS_SHOWN),
  dismissTrashedThreads: () => ipcRenderer.invoke(IPC.TRASHED_THREADS_DISMISS),
  openTrashedThreads: () => ipcRenderer.invoke(IPC.TRASHED_THREADS_OPEN),
  onTrashedThreadsChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.TRASHED_THREADS_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.TRASHED_THREADS_CHANGED, handler);
    };
  },

  getSaveTrouble: () => ipcRenderer.invoke(IPC.SAVE_TROUBLE_GET),
  onSaveTroubleChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.SAVE_TROUBLE_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SAVE_TROUBLE_CHANGED, handler);
    };
  },

  // Branches a delete finished later kept
  takeKeptBranches: () => ipcRenderer.invoke(IPC.KEPT_BRANCHES_TAKE),
  onBranchesKept: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.KEPT_BRANCHES_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.KEPT_BRANCHES_CHANGED, handler);
    };
  },

  // Mode control
  setMode: (sessionId: string, mode: string) =>
    ipcRenderer.invoke(IPC.AGENT_SET_MODE, sessionId, mode),

  // Model control
  setModel: (sessionId: string, model?: string) =>
    ipcRenderer.invoke(IPC.AGENT_SET_MODEL, sessionId, model),

  // Session controls (adapter-declared)
  getControls: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_GET_CONTROLS, sessionId),
  getUsage: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_GET_USAGE, sessionId),
  switchAgent: (sessionId: string, adapterId: string, transcript: boolean) =>
    ipcRenderer.invoke(IPC.AGENT_SWITCH, sessionId, adapterId, transcript),
  canReturnToAgent: (sessionId: string, adapterId: string) =>
    ipcRenderer.invoke(IPC.AGENT_CAN_RETURN, sessionId, adapterId),
  getCachedUsage: (adapterId: string) =>
    ipcRenderer.invoke(IPC.AGENT_GET_CACHED_USAGE, adapterId),
  setControl: (sessionId: string, controlId: string, value: string) =>
    ipcRenderer.invoke(IPC.AGENT_SET_CONTROL, sessionId, controlId, value),

  // MCP server control
  listMcpServers: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_LIST, sessionId),
  getMcpContextCost: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_CONTEXT_COST, sessionId),
  askProjectSettingsAgain: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_ASK_PROJECT_SETTINGS, sessionId),
  reconnectMcpServer: (sessionId: string, serverName: string) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_RECONNECT, sessionId, serverName),
  setMcpServerEnabled: (sessionId: string, serverName: string, enabled: boolean) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_TOGGLE, sessionId, serverName, enabled),
  authenticateMcpServer: (sessionId: string, serverName: string) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_AUTHENTICATE, sessionId, serverName),
  reconnectDownMcpServers: (sessionId: string, serverName?: string) =>
    ipcRenderer.invoke(IPC.AGENT_MCP_RECONNECT_DOWN, sessionId, serverName),
  onMcpStatus: (callback: (sessionId: string, servers: import('../shared/types.js').McpServerInfo[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, servers: import('../shared/types.js').McpServerInfo[]) =>
      callback(sessionId, servers);
    ipcRenderer.on(IPC.AGENT_MCP_STATUS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.AGENT_MCP_STATUS, handler);
    };
  },
  getSystemInfo: (sessionId: string) => ipcRenderer.invoke(IPC.AGENT_SYSTEM_INFO, sessionId),
  getContextUsage: (sessionId: string) => ipcRenderer.invoke(IPC.AGENT_CONTEXT_USAGE, sessionId),
  onSystemInfo: (callback: (sessionId: string, info: import('../shared/types.js').AgentSystemInfo) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, info: import('../shared/types.js').AgentSystemInfo) =>
      callback(sessionId, info);
    ipcRenderer.on(IPC.AGENT_SYSTEM_INFO_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.AGENT_SYSTEM_INFO_CHANGED, handler);
    };
  },

  // Skills
  listSkills: (sessionId: string, fallbackPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_LIST, sessionId, fallbackPath),
  listAgentSkills: (agentId: string, repoPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_LIST_FOR_AGENT, agentId, repoPath),
  skillMissing: (run: import('../shared/skill-schedules.js').SkillRunTarget) => ipcRenderer.invoke(IPC.SKILLS_MISSING, run),
  addSkill: (sessionId: string, fallbackPath: string, def: unknown) =>
    ipcRenderer.invoke(IPC.SKILLS_ADD, sessionId, fallbackPath, def),
  readSkill: (sessionId: string, fallbackPath: string, skillPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_READ, sessionId, fallbackPath, skillPath),
  saveSkill: (sessionId: string, fallbackPath: string, skillPath: string, expected: string, content: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SAVE, sessionId, fallbackPath, skillPath, expected, content),
  setSkillReach: (sessionId: string, fallbackPath: string, skillPath: string, reach: unknown) =>
    ipcRenderer.invoke(IPC.SKILLS_SET_REACH, sessionId, fallbackPath, skillPath, reach),
  showSkillFolder: (sessionId: string, fallbackPath: string, skillPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SHOW_FOLDER, sessionId, fallbackPath, skillPath),
  openSkillInEditor: (sessionId: string, fallbackPath: string, skillPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_OPEN, sessionId, fallbackPath, skillPath),
  getSkillSharing: (sessionId: string, fallbackPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SHARING, sessionId, fallbackPath),
  linkSkills: (sessionId: string, fallbackPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_LINK, sessionId, fallbackPath),
  getSkillSuggestions: (repoPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SUGGESTIONS_GET, repoPath),
  analyzeSkillSuggestions: (repoPath: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SUGGESTIONS_ANALYZE, repoPath),
  dismissSkillSuggestion: (repoPath: string, suggestionId: string) =>
    ipcRenderer.invoke(IPC.SKILLS_SUGGESTION_DISMISS, repoPath, suggestionId),

  // File operations (for @ file picker)
  listFiles: (sessionId: string) => ipcRenderer.invoke(IPC.FILE_LIST, sessionId),
  readFile: (sessionId: string, filePath: string) => ipcRenderer.invoke(IPC.FILE_READ, sessionId, filePath),
  openInEditor: (sessionId: string, filePath: string, line?: number, opts?: { linkedRepo?: string }) =>
    ipcRenderer.invoke(IPC.FILE_OPEN_IN_EDITOR, sessionId, filePath, line, opts),

  // File revert & diff (for changes review)
  revertFile: (sessionId: string, filePath: string, staged?: boolean, renamedFrom?: string, shownDeleted?: boolean, shown?: (string | undefined)[]) =>
    ipcRenderer.invoke(IPC.FILE_REVERT, sessionId, filePath, staged, renamedFrom, shownDeleted, shown),
  getFileDiff: (sessionId: string, filePath: string, staged?: boolean, opts?: import('../shared/types.js').FileDiffOptions) =>
    ipcRenderer.invoke(IPC.FILE_DIFF, sessionId, filePath, staged, opts),
  getFileLines: (sessionId: string, filePath: string, staged?: boolean, opts?: { base?: string; linkedRepo?: string }) =>
    ipcRenderer.invoke(IPC.FILE_LINES, sessionId, filePath, staged, opts),
  stageFile: (sessionId: string, filePath: string) =>
    ipcRenderer.invoke(IPC.FILE_STAGE, sessionId, filePath),
  unstageFile: (sessionId: string, filePath: string) =>
    ipcRenderer.invoke(IPC.FILE_UNSTAGE, sessionId, filePath),
  commit: (sessionId: string, message: string, shown: string) =>
    ipcRenderer.invoke(IPC.GIT_COMMIT, sessionId, message, shown),
  continueGitOperation: (sessionId: string, kind: import('../shared/types.js').GitOperation['kind']) =>
    ipcRenderer.invoke(IPC.GIT_OPERATION_CONTINUE, sessionId, kind),
  abortGitOperation: (sessionId: string, kind: import('../shared/types.js').GitOperation['kind']) =>
    ipcRenderer.invoke(IPC.GIT_OPERATION_ABORT, sessionId, kind),
  generateCommitMessage: (sessionId: string, substituteAgent?: string) =>
    ipcRenderer.invoke(IPC.GIT_GENERATE_COMMIT_MESSAGE, sessionId, substituteAgent),
  push: (sessionId: string) => ipcRenderer.invoke(IPC.GIT_PUSH, sessionId),
  getPublishChoices: (id: string) => ipcRenderer.invoke(IPC.PUBLISH_CHOICES, id),
  publishProject: (id: string, opts: import('../shared/publish.js').PublishOpts) => ipcRenderer.invoke(IPC.PUBLISH_PROJECT, id, opts),
  stopPush: (id: string) => ipcRenderer.invoke(IPC.GIT_PUSH_STOP, id),
  pushBaseBranch: (id: string) => ipcRenderer.invoke(IPC.GIT_PUSH_BASE, id),
  getGitSyncStatus: (sessionId: string, pr?: import('../shared/types.js').SyncPr) =>
    ipcRenderer.invoke(IPC.GIT_SYNC_STATUS, sessionId, pr),
  getLinkedStatus: (sessionId: string, opts?: { timeout?: number; loose?: boolean }) =>
    ipcRenderer.invoke(IPC.GIT_LINKED_STATUS, sessionId, opts),
  getBranchCommits: (sessionId: string, base: string, opts?: { timeout?: number; merged?: string[]; asPr?: boolean }) =>
    ipcRenderer.invoke(IPC.GIT_BRANCH_COMMITS, sessionId, base, opts),

  // Branch operations
  gitLogCommits: (sessionId: string, ref: string, base: string) =>
    ipcRenderer.invoke(IPC.GIT_LOG_COMMITS, sessionId, ref, base),
  gitRebase: (sessionId: string, onto: string) =>
    ipcRenderer.invoke(IPC.GIT_REBASE, sessionId, onto),
  gitCherryPick: (sessionId: string, sha: string) =>
    ipcRenderer.invoke(IPC.GIT_CHERRY_PICK, sessionId, sha),
  gitSquash: (sessionId: string, base: string, message: string) =>
    ipcRenderer.invoke(IPC.GIT_SQUASH, sessionId, base, message),

  // Checkpoint rewind
  rewindSession: (sessionId: string, userMessageId: string, options?: import('../shared/types.js').RewindOptions) =>
    ipcRenderer.invoke(IPC.AGENT_REWIND, sessionId, userMessageId, options),
  bringBackFiles: (sessionId: string, copy: string) => ipcRenderer.invoke(IPC.AGENT_BRING_BACK_FILES, sessionId, copy),
  getCheckpointDiff: (sessionId: string, userMessageId: string) =>
    ipcRenderer.invoke(IPC.AGENT_CHECKPOINT_DIFF, sessionId, userMessageId),
  listCheckpoints: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_LIST_CHECKPOINTS, sessionId),

  // Diff history tracking
  getDiffHistory: (sessionId: string) =>
    ipcRenderer.invoke(IPC.AGENT_DIFF_HISTORY, sessionId),
  getCheckpointFiles: (sessionId: string, uuid: string, scope: 'turn' | 'since' | 'full') =>
    ipcRenderer.invoke(IPC.AGENT_CHECKPOINT_FILES, sessionId, uuid, scope),
  getCheckpointFileDiff: (sessionId: string, uuid: string, scope: 'turn' | 'since' | 'full', filePath: string, renamedFrom?: string) =>
    ipcRenderer.invoke(IPC.AGENT_CHECKPOINT_FILE_DIFF, sessionId, uuid, scope, filePath, renamedFrom),
  getCheckpointFileLines: (sessionId: string, uuid: string, scope: 'turn' | 'since' | 'full', filePath: string) =>
    ipcRenderer.invoke(IPC.AGENT_CHECKPOINT_FILE_LINES, sessionId, uuid, scope, filePath),

  // Git status
  getGitStatus: (sessionId: string, opts?: import('../shared/types.js').GitStatusOptions) =>
    ipcRenderer.invoke(IPC.GIT_STATUS, sessionId, opts),

  // PR info
  getPrs: (sessionId: string) => ipcRenderer.invoke(IPC.PR_LIST, sessionId),
  listOpenPrs: (repoPath: string) => ipcRenderer.invoke(IPC.PR_LIST_OPEN, repoPath),
  getPrReference: (repoPath: string, prNumber: number) => ipcRenderer.invoke(IPC.PR_REFERENCE, repoPath, prNumber),
  listReviewRequests: (repoPath: string) => ipcRenderer.invoke(IPC.PR_REVIEW_REQUESTS, repoPath),
  createPr: (sessionId: string, opts: import('../shared/types.js').PrCreateOpts) =>
    ipcRenderer.invoke(IPC.PR_CREATE, sessionId, opts),
  getPrActionOptions: (sessionId: string, pr: import('../shared/types.js').PrRef, head: string) =>
    ipcRenderer.invoke(IPC.PR_ACTION_OPTIONS, sessionId, pr, head),
  mergePr: (sessionId: string, req: import('../shared/types.js').PrMergeRequest, head?: string) =>
    ipcRenderer.invoke(IPC.PR_MERGE, sessionId, req, head),
  deletePrBranch: (sessionId: string, pr: import('../shared/types.js').PrRef, branch: string) =>
    ipcRenderer.invoke(IPC.PR_DELETE_BRANCH, sessionId, pr, branch),
  setPrAutoMerge: (sessionId: string, pr: import('../shared/types.js').PrRef, on: boolean, method?: import('../shared/types.js').MergeMethod) =>
    ipcRenderer.invoke(IPC.PR_SET_AUTO_MERGE, sessionId, pr, on, method),
  setPrDraft: (sessionId: string, pr: import('../shared/types.js').PrRef, draft: boolean) => ipcRenderer.invoke(IPC.PR_SET_DRAFT, sessionId, pr, draft),
  setPrOpen: (sessionId: string, pr: import('../shared/types.js').PrRef, open: boolean) => ipcRenderer.invoke(IPC.PR_SET_OPEN, sessionId, pr, open),
  updatePrBranch: (sessionId: string, pr: import('../shared/types.js').PrRef, rebase: boolean, head: string, busySessionIds: string[]) =>
    ipcRenderer.invoke(IPC.PR_UPDATE_BRANCH, sessionId, pr, rebase, head, busySessionIds),
  getPrReviewComments: (sessionId: string, prNumber: number) =>
    ipcRenderer.invoke(IPC.PR_REVIEW_COMMENTS, sessionId, prNumber),
  replyToPrComment: (sessionId: string, pr: import('../shared/types.js').PrRef, commentId: string, body: string) =>
    ipcRenderer.invoke(IPC.PR_REPLY, sessionId, pr, commentId, body),
  setPrThreadResolved: (sessionId: string, pr: import('../shared/types.js').PrRef, threadId: string, resolved: boolean) =>
    ipcRenderer.invoke(IPC.PR_SET_RESOLVED, sessionId, pr, threadId, resolved),
  submitPrReview: (sessionId: string, review: import('../shared/types.js').PrReviewSubmit) =>
    ipcRenderer.invoke(IPC.PR_SUBMIT_REVIEW, sessionId, review),
  getPrJobLog: (sessionId: string, repo: string, jobId: string) =>
    ipcRenderer.invoke(IPC.PR_JOB_LOG, sessionId, repo, jobId),
  rerunPrFailedJobs: (sessionId: string, repo: string, runId: string) =>
    ipcRenderer.invoke(IPC.PR_RERUN_FAILED, sessionId, repo, runId),

  // External links
  openExternal: (url: string) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, url),

  // Preview tab
  previewNavigate: (sessionId: string, page: import('../shared/types.js').PreviewPageKind, url: string) =>
    ipcRenderer.invoke(IPC.PREVIEW_NAVIGATE, sessionId, page, url),
  previewCommand: (sessionId: string, page: import('../shared/types.js').PreviewPageKind, command: import('../shared/types.js').PreviewCommand) =>
    ipcRenderer.invoke(IPC.PREVIEW_COMMAND, sessionId, page, command),
  previewSetViewport: (sessionId: string, bounds: import('../shared/types.js').PreviewBounds | null, giveBack?: boolean) =>
    ipcRenderer.send(IPC.PREVIEW_SET_VIEWPORT, sessionId, bounds, giveBack),
  previewClosePage: (sessionId: string) => ipcRenderer.invoke(IPC.PREVIEW_CLOSE_PAGE, sessionId),
  previewAnswerLogin: (sessionId: string, id: number, signIn: { username: string; password: string } | null) =>
    ipcRenderer.invoke(IPC.PREVIEW_ANSWER_LOGIN, sessionId, id, signIn),
  previewSnapshot: (sessionId: string) => ipcRenderer.invoke(IPC.PREVIEW_SNAPSHOT, sessionId),
  previewFocus: (sessionId: string) => ipcRenderer.invoke(IPC.PREVIEW_FOCUS, sessionId),
  previewFind: (sessionId: string, text: string | null, step?: 'next' | 'previous') => ipcRenderer.invoke(IPC.PREVIEW_FIND, sessionId, text, step),
  previewAgentFrame: (sessionId: string, sinceVersion: number) =>
    ipcRenderer.invoke(IPC.PREVIEW_AGENT_FRAME, sessionId, sinceVersion),
  previewGetStates: () => ipcRenderer.invoke(IPC.PREVIEW_GET_STATES),
  previewClearSignIns: (sessionId: string) => ipcRenderer.invoke(IPC.PREVIEW_CLEAR_SIGN_INS, sessionId),
  onPreviewState: (callback: (sessionId: string, page: import('../shared/types.js').PreviewPageKind, state: import('../shared/types.js').PreviewPageState | null) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, page: import('../shared/types.js').PreviewPageKind, state: import('../shared/types.js').PreviewPageState | null) =>
      callback(sessionId, page, state);
    ipcRenderer.on(IPC.PREVIEW_STATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC.PREVIEW_STATE, handler);
    };
  },
  onPreviewKey: (callback: (sessionId: string, key: import('../shared/types.js').PreviewKeyForward) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, key: import('../shared/types.js').PreviewKeyForward) =>
      callback(sessionId, key);
    ipcRenderer.on(IPC.PREVIEW_KEY, handler);
    return () => {
      ipcRenderer.removeListener(IPC.PREVIEW_KEY, handler);
    };
  },

  onPreviewFound: (callback: (sessionId: string, found: import('../shared/types.js').PreviewFound | null) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, found: import('../shared/types.js').PreviewFound | null) =>
      callback(sessionId, found);
    ipcRenderer.on(IPC.PREVIEW_FOUND, handler);
    return () => {
      ipcRenderer.removeListener(IPC.PREVIEW_FOUND, handler);
    };
  },

  // MCP server configuration
  mcpConfigList: (cwd?: string, adapterType?: string) => ipcRenderer.invoke(IPC.MCP_CONFIG_LIST, cwd, adapterType),
  mcpConfigAdd: (opts: import('../shared/types.js').McpAddServerOpts, adapterType?: string) =>
    ipcRenderer.invoke(IPC.MCP_CONFIG_ADD, opts, adapterType),
  mcpConfigRemove: (name: string, scope?: import('../shared/types.js').McpConfigScope, cwd?: string, adapterType?: string) =>
    ipcRenderer.invoke(IPC.MCP_CONFIG_REMOVE, name, scope, cwd, adapterType),
  mcpConfigApprove: (name: string, repoPath: string, adapterType?: string) =>
    ipcRenderer.invoke(IPC.MCP_CONFIG_APPROVE, name, repoPath, adapterType),

  // Plugins
  pluginList: () => ipcRenderer.invoke(IPC.PLUGIN_LIST),
  pluginInstall: (pluginId: string, scope?: string) =>
    ipcRenderer.invoke(IPC.PLUGIN_INSTALL, pluginId, scope),
  pluginUninstall: (pluginId: string, place: import('../shared/types.js').PluginPlace) => ipcRenderer.invoke(IPC.PLUGIN_UNINSTALL, pluginId, place),
  pluginEnable: (pluginId: string, place: import('../shared/types.js').PluginPlace) => ipcRenderer.invoke(IPC.PLUGIN_ENABLE, pluginId, place),
  pluginDisable: (pluginId: string, place: import('../shared/types.js').PluginPlace) => ipcRenderer.invoke(IPC.PLUGIN_DISABLE, pluginId, place),

  // Prerequisites
  checkPrerequisites: () => ipcRenderer.invoke(IPC.PREREQUISITES_CHECK),
  getCachedPrerequisites: () => ipcRenderer.invoke(IPC.PREREQUISITES_CACHED),
  checkGhPrerequisite: () => ipcRenderer.invoke(IPC.PREREQUISITES_GH),
  checkAgentSignIn: (adapterId: string) => ipcRenderer.invoke(IPC.PREREQUISITES_CHECK_SIGN_IN, adapterId),
  setApiKey: (adapterId: string, key: string) => ipcRenderer.invoke(IPC.CREDENTIALS_SET_API_KEY, adapterId, key),
  clearApiKey: (adapterId: string, accountRemoved?: boolean) => ipcRenderer.invoke(IPC.CREDENTIALS_CLEAR_API_KEY, adapterId, accountRemoved),
  sealSecret: (value: string) => ipcRenderer.invoke(IPC.CREDENTIALS_SEAL, value),
  plainModelKeyState: (server) => ipcRenderer.invoke(IPC.PLAIN_MODEL_KEY_STATE, server),
  savePlainModelKey: (server, key) => ipcRenderer.invoke(IPC.PLAIN_MODEL_SAVE_KEY, server, key),
  clearPlainModelKey: (server) => ipcRenderer.invoke(IPC.PLAIN_MODEL_CLEAR_KEY, server),
  listPlainModels: (server) => ipcRenderer.invoke(IPC.PLAIN_MODEL_LIST, server),
  testPlainModel: (server, model) => ipcRenderer.invoke(IPC.PLAIN_MODEL_TEST, server, model),
  notifyRestoreComplete: () => ipcRenderer.send(IPC.APP_RESTORE_COMPLETE),

  // Session status updates
  onSessionStatus: (callback: (sessionId: string, status: import('../shared/types.js').SessionStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string, status: import('../shared/types.js').SessionStatus) =>
      callback(sessionId, status);
    ipcRenderer.on(IPC.SESSION_STATUS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SESSION_STATUS, handler);
    };
  },

  // Folder
  openSessionFolder: (sessionId: string, linkedRepo?: string) =>
    ipcRenderer.invoke(IPC.OPEN_SESSION_FOLDER, sessionId, linkedRepo),
  exportThread: (sessionId: string) =>
    ipcRenderer.invoke(IPC.SESSION_EXPORT, sessionId) as Promise<string | null>,
  getThreadReference: (sessionId: string) => ipcRenderer.invoke(IPC.SESSION_REFERENCE, sessionId),

  // Memory
  memoryList: (repoPath: string) => ipcRenderer.invoke(IPC.MEMORY_LIST, repoPath),
  memoryRead: (repoPath: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_READ, repoPath, relativePath),
  memoryWrite: (repoPath: string, relativePath: string, content: string, before?: string | null) =>
    ipcRenderer.invoke(IPC.MEMORY_WRITE, repoPath, relativePath, content, before),
  memoryDelete: (repoPath: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_DELETE, repoPath, relativePath),
  memoryCompactPreview: (repoPath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_COMPACT_PREVIEW, repoPath),
  memoryCompact: (repoPath: string, options: import('../shared/types.js').MemoryCompactionOptions) =>
    ipcRenderer.invoke(IPC.MEMORY_COMPACT, repoPath, options),
  memoryCompactCancel: (repoPath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_COMPACT_CANCEL, repoPath),
  onMemoryCompactEvent: (callback: (event: import('../shared/types.js').MemoryCompactionEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: import('../shared/types.js').MemoryCompactionEvent) =>
      callback(data);
    ipcRenderer.on(IPC.MEMORY_COMPACT_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(IPC.MEMORY_COMPACT_EVENT, handler);
    };
  },
  memoryListBackups: (repoPath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_LIST_BACKUPS, repoPath),
  memoryRestoreBackup: (repoPath: string, backupId: string) =>
    ipcRenderer.invoke(IPC.MEMORY_RESTORE_BACKUP, repoPath, backupId),
  memoryUndoCompaction: (repoPath: string, backupId: string) =>
    ipcRenderer.invoke(IPC.MEMORY_UNDO_COMPACTION, repoPath, backupId),
  memoryStats: (repoPath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_STATS, repoPath),
  memoryBackupPreview: (repoPath: string, backupId: string) =>
    ipcRenderer.invoke(IPC.MEMORY_BACKUP_PREVIEW, repoPath, backupId),
  memoryReadBackupFile: (repoPath: string, backupId: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_BACKUP_READ_FILE, repoPath, backupId, relativePath),
  memoryListArchived: (repoPath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_LIST_ARCHIVED, repoPath),
  memoryDeleteArchived: (repoPath: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.MEMORY_DELETE_ARCHIVED, repoPath, relativePath),
  onMemoryChanged: (callback: (repoPath: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, repoPath: string) => callback(repoPath);
    ipcRenderer.on(IPC.MEMORY_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.MEMORY_CHANGED, handler);
    };
  },

  // PTY Terminal (per-session persistent shell)
  ptySpawn: (sessionId: string) =>
    ipcRenderer.invoke(IPC.PTY_SPAWN, sessionId),
  ptyWrite: (sessionId: string, data: string) =>
    ipcRenderer.send(IPC.PTY_WRITE, sessionId, data),
  ptyResize: (sessionId: string, cols: number, rows: number) =>
    ipcRenderer.send(IPC.PTY_RESIZE, sessionId, cols, rows),
  ptyKill: (sessionId: string) =>
    ipcRenderer.invoke(IPC.PTY_KILL, sessionId),
  ptyIsAlive: (sessionId: string) =>
    ipcRenderer.invoke(IPC.PTY_IS_ALIVE, sessionId),
  terminalShells: () =>
    ipcRenderer.invoke(IPC.PTY_SHELLS),
  ptyReplay: (sessionId: string) =>
    ipcRenderer.send(IPC.PTY_REPLAY, sessionId),
  ptyClear: (sessionId: string) =>
    ipcRenderer.send(IPC.PTY_CLEAR, sessionId),
  windowsBuild: () =>
    (process.platform === 'win32' && Number(process.getSystemVersion().split('.')[2])) || null,
  onPtyData: (sessionId: string, callback: (data: string, replay?: boolean) => void) => {
    const channel = `${IPC.PTY_DATA}:${sessionId}`;
    const handler = (_event: Electron.IpcRendererEvent, data: string, replay?: boolean) => callback(data, replay);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },
  onPtyExit: (sessionId: string, callback: (exitCode: number, signal?: number) => void) => {
    const channel = `${IPC.PTY_EXIT}:${sessionId}`;
    const handler = (_event: Electron.IpcRendererEvent, exitCode: number, signal?: number) =>
      callback(exitCode, signal);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },

  // Settings
  getSettings: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
  saveSettings: (s: import('../shared/types.js').GroveBenchSettings) =>
    ipcRenderer.invoke(IPC.SETTINGS_SAVE, s),
  onSettingsChanged: (callback: (patch: Partial<import('../shared/types.js').GroveBenchSettings>) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, patch: Partial<import('../shared/types.js').GroveBenchSettings>) => callback(patch);
    ipcRenderer.on(IPC.SETTINGS_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SETTINGS_CHANGED, handler);
    };
  },
  getSettingsLeftOut: () => ipcRenderer.invoke(IPC.SETTINGS_LEFT_OUT),
  dismissSettingsLeftOut: () => ipcRenderer.invoke(IPC.SETTINGS_LEFT_OUT_DISMISS),
  openSettingsCopy: () => ipcRenderer.invoke(IPC.SETTINGS_LEFT_OUT_OPEN),

  // App state persistence
  getOpenTabs: () => ipcRenderer.invoke(IPC.APP_STATE_GET_OPEN_TABS) as Promise<string[] | null>,
  setOpenTabs: (ids: string[]) => ipcRenderer.send(IPC.APP_STATE_SET_OPEN_TABS, ids),
  getSessionSort: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_SESSION_SORT) as Promise<import('../shared/types.js').SessionSortState>,
  setSessionSort: (sort: import('../shared/types.js').SessionSortState) =>
    ipcRenderer.send(IPC.APP_STATE_SET_SESSION_SORT, sort),
  getBoardViews: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_BOARD_VIEWS) as Promise<import('../shared/board-views.js').BoardViewsState | null>,
  setBoardViews: (state: import('../shared/board-views.js').BoardViewsState) =>
    ipcRenderer.send(IPC.APP_STATE_SET_BOARD_VIEWS, state),
  getSidebarViews: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_SIDEBAR_VIEWS) as Promise<import('../shared/sidebar-views.js').SidebarViewsState | null>,
  setSidebarViews: (state: import('../shared/sidebar-views.js').SidebarViewsState) =>
    ipcRenderer.send(IPC.APP_STATE_SET_SIDEBAR_VIEWS, state),
  getSidebarViewFolds: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_SIDEBAR_VIEW_FOLDS) as Promise<import('../shared/sidebar-views.js').SidebarViewFolds | null>,
  setSidebarViewFolds: (folds: import('../shared/sidebar-views.js').SidebarViewFolds) =>
    ipcRenderer.send(IPC.APP_STATE_SET_SIDEBAR_VIEW_FOLDS, folds),
  getUnreadSessions: () => ipcRenderer.invoke(IPC.APP_STATE_GET_UNREAD) as Promise<string[] | null>,
  setUnreadSessions: (ids: string[]) => ipcRenderer.send(IPC.APP_STATE_SET_UNREAD, ids),
  getTodoSessions: () => ipcRenderer.invoke(IPC.APP_STATE_GET_TODO) as Promise<string[] | null>,
  setTodoSessions: (ids: string[]) => ipcRenderer.send(IPC.APP_STATE_SET_TODO, ids),
  getPinnedSessions: () => ipcRenderer.invoke(IPC.APP_STATE_GET_PINNED) as Promise<string[] | null>,
  setPinnedSessions: (ids: string[]) => ipcRenderer.send(IPC.APP_STATE_SET_PINNED, ids),
  getSnoozedSessions: () => ipcRenderer.invoke(IPC.APP_STATE_GET_SNOOZED) as Promise<Record<string, number> | null>,
  setSnoozedSessions: (snoozed: Record<string, number>) => ipcRenderer.send(IPC.APP_STATE_SET_SNOOZED, snoozed),

  // Skill schedules
  listSkillSchedules: () =>
    ipcRenderer.invoke(IPC.SKILL_SCHEDULES_LIST) as Promise<import('../shared/skill-schedules.js').SkillSchedule[] | null>,
  saveSkillSchedule: (schedule: import('../shared/skill-schedules.js').SkillScheduleInput) =>
    ipcRenderer.invoke(IPC.SKILL_SCHEDULES_SAVE, schedule) as Promise<import('../shared/skill-schedules.js').SkillSchedule>,
  deleteSkillSchedule: (id: string) => ipcRenderer.invoke(IPC.SKILL_SCHEDULES_DELETE, id) as Promise<void>,
  recordSkillScheduleRun: (id: string, outcome: import('../shared/skill-schedules.js').ScheduleRunReport) =>
    ipcRenderer.invoke(IPC.SKILL_SCHEDULES_RECORD_RUN, id, outcome) as Promise<import('../shared/skill-schedules.js').SkillSchedule | null>,
  onSkillScheduleDue: (callback: (id: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on(IPC.SKILL_SCHEDULE_DUE, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SKILL_SCHEDULE_DUE, handler);
    };
  },
  onSkillSchedulesChanged: (callback: (schedules: import('../shared/skill-schedules.js').SkillSchedule[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, schedules: import('../shared/skill-schedules.js').SkillSchedule[]) => callback(schedules);
    ipcRenderer.on(IPC.SKILL_SCHEDULES_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SKILL_SCHEDULES_CHANGED, handler);
    };
  },
  getSidebarWidth: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_SIDEBAR_WIDTH) as Promise<number | null>,
  setSidebarWidth: (width: number) =>
    ipcRenderer.send(IPC.APP_STATE_SET_SIDEBAR_WIDTH, width),
  getCollapsedPanels: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_COLLAPSED_PANELS) as Promise<import('../shared/types.js').CollapsedPanels | null>,
  setCollapsedPanels: (panels: import('../shared/types.js').CollapsedPanels) =>
    ipcRenderer.send(IPC.APP_STATE_SET_COLLAPSED_PANELS, panels),
  getCollapsedFollowUpProjects: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_COLLAPSED_FOLLOW_UP_PROJECTS) as Promise<string[] | null>,
  setCollapsedFollowUpProjects: (repoPaths: string[]) =>
    ipcRenderer.send(IPC.APP_STATE_SET_COLLAPSED_FOLLOW_UP_PROJECTS, repoPaths),
  getConversationGroups: () =>
    ipcRenderer.invoke(IPC.APP_STATE_GET_GROUPS) as Promise<import('../shared/types.js').ConversationGroup[] | null>,
  setConversationGroups: (groups: import('../shared/types.js').ConversationGroup[]) =>
    ipcRenderer.send(IPC.APP_STATE_SET_GROUPS, groups),
  // App lifecycle
  onAppClosing: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.APP_CLOSING, handler);
    return () => {
      ipcRenderer.removeListener(IPC.APP_CLOSING, handler);
    };
  },
  onPowerResume: (callback: (resumeIds: string[]) => void) => {
    const handler = (_event: unknown, resumeIds: string[]) => callback(resumeIds ?? []);
    ipcRenderer.on(IPC.POWER_RESUME, handler);
    return () => {
      ipcRenderer.removeListener(IPC.POWER_RESUME, handler);
    };
  },
  onModelsChanged: (callback: (adapterId: string) => void) => {
    const handler = (_event: unknown, adapterId: string) => callback(adapterId);
    ipcRenderer.on(IPC.AGENT_MODELS_CHANGED, handler);
    return () => {
      ipcRenderer.removeListener(IPC.AGENT_MODELS_CHANGED, handler);
    };
  },

  // OS notifications
  notify: (req: import('../shared/types.js').OsNotificationRequest) =>
    ipcRenderer.invoke(IPC.NOTIFY_SHOW, req),
  testNotification: () => ipcRenderer.invoke(IPC.NOTIFY_TEST),
  onFocusSession: (callback: (sessionId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, sessionId: string) => callback(sessionId);
    ipcRenderer.on(IPC.NOTIFY_FOCUS_SESSION, handler);
    return () => {
      ipcRenderer.removeListener(IPC.NOTIFY_FOCUS_SESSION, handler);
    };
  },
  onWindowFocus: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.WINDOW_FOCUS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.WINDOW_FOCUS, handler);
    };
  },
  onWindowBlur: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on(IPC.WINDOW_BLUR, handler);
    return () => {
      ipcRenderer.removeListener(IPC.WINDOW_BLUR, handler);
    };
  },

  // Error reporting
  onAppError: (callback: (report: import('../shared/types.js').AppErrorReport) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, report: import('../shared/types.js').AppErrorReport) =>
      callback(report);
    ipcRenderer.on(IPC.APP_ERROR, handler);
    return () => {
      ipcRenderer.removeListener(IPC.APP_ERROR, handler);
    };
  },
  reportError: (report: import('../shared/types.js').AppErrorReport) =>
    ipcRenderer.send(IPC.APP_REPORT_ERROR, report),
  reportFreeze: (report: import('../shared/types.js').FreezeReport) =>
    ipcRenderer.send(IPC.APP_REPORT_FREEZE, report),
  reportTiming: (report: import('../shared/types.js').TimingReport) =>
    ipcRenderer.send(IPC.APP_REPORT_TIMING, report),
  logIdle: (line: string) => ipcRenderer.send(IPC.APP_LOG_IDLE, line),
  recordPerformanceTrace: () => ipcRenderer.invoke(IPC.PERF_RECORD_TRACE),
  readAppLog: () => ipcRenderer.invoke(IPC.APP_LOG_READ),
  showAppLog: () => ipcRenderer.invoke(IPC.APP_LOG_SHOW),
  showPerformanceFile: (which: 'log' | 'trace') => ipcRenderer.invoke(IPC.PERF_SHOW_FILE, which),

  // Taskbar attention badge
  setAttentionBadge: (count: number, dataUrl: string | null, attention?: number) =>
    ipcRenderer.send(IPC.WIN_SET_ATTENTION_BADGE, count, dataUrl, attention),

  // Window controls
  winMinimize: () => ipcRenderer.send(IPC.WIN_MINIMIZE),
  winMaximize: () => ipcRenderer.send(IPC.WIN_MAXIMIZE),
  winClose: () => ipcRenderer.send(IPC.WIN_CLOSE),
  winIsMaximized: () => ipcRenderer.invoke(IPC.WIN_IS_MAXIMIZED),

  // Spell check
  onSpellcheckMenu: (callback: (req: import('../shared/types.js').SpellcheckMenuRequest) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, req: import('../shared/types.js').SpellcheckMenuRequest) =>
      callback(req);
    ipcRenderer.on(IPC.SPELLCHECK_MENU, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SPELLCHECK_MENU, handler);
    };
  },
  spellcheckReplace: (suggestion: string) => ipcRenderer.send(IPC.SPELLCHECK_REPLACE, suggestion),
  spellcheckAddWord: () => ipcRenderer.send(IPC.SPELLCHECK_ADD_WORD),

  // Agent adapters
  listAdapters: () => ipcRenderer.invoke(IPC.AGENT_LIST_ADAPTERS),
  previewClaudeAccount: (input: { name: string; configDir: string }) => ipcRenderer.invoke(IPC.CLAUDE_ACCOUNT_PREVIEW, input),
  addClaudeAccount: (input: { name: string; configDir: string }) => ipcRenderer.invoke(IPC.CLAUDE_ACCOUNT_ADD, input),
  listRegistryAgents: () => ipcRenderer.invoke(IPC.CATALOGS_REGISTRY),
  getRegistryIcon: (id: string) => ipcRenderer.invoke(IPC.CATALOGS_ICON, id),
  refreshCatalogs: () => ipcRenderer.invoke(IPC.CATALOGS_REFRESH),
  getAdapterControls: (adapterType?: string, model?: string | null) =>
    ipcRenderer.invoke(IPC.AGENT_GET_ADAPTER_CONTROLS, adapterType, model),
  getModels: (adapterType?: string) => ipcRenderer.invoke(IPC.AGENT_GET_MODELS, adapterType),

  // Auto-update
  getUpdateState: () => ipcRenderer.invoke(IPC.UPDATE_GET_STATE),
  checkForUpdate: () => ipcRenderer.invoke(IPC.UPDATE_CHECK),
  downloadUpdate: () => ipcRenderer.invoke(IPC.UPDATE_DOWNLOAD),
  restartToUpdate: () => ipcRenderer.invoke(IPC.UPDATE_RESTART),
  onUpdateStatus: (callback: (status: import('../shared/types.js').UpdateStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: import('../shared/types.js').UpdateStatus) =>
      callback(status);
    ipcRenderer.on(IPC.UPDATE_STATUS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.UPDATE_STATUS, handler);
    };
  },
};

contextBridge.exposeInMainWorld('groveBench', api);
