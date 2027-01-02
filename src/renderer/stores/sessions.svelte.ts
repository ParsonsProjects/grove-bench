import { untrack } from 'svelte';
import type { PrerequisiteStatus, SessionStatus } from '../../shared/types.js';
import { errorMessage } from '../../shared/error-message.js';
import { projectName } from '../../shared/project-name.js';
import { sortSessions, DEFAULT_SORT, type SessionSortState } from '../lib/session-sort.js';
import { ThreadHistory, type HistoryStep } from './threadHistory.svelte.js';
import { pinStore } from './pins.svelte.js';
import { snoozeStore } from './snooze.svelte.js';

export interface SessionEntry {
  id: string;
  branch: string;
  repoPath: string;
  status: SessionStatus;
  direct?: boolean;
  /** Runs in a folder that isn't a git repository: no Changes, checkpoints
   *  or branches. */
  noGit?: boolean;
  /** Adapter id the session runs on (e.g. 'claude-code'). */
  agentType?: string;
  /** User-assigned display name — shown instead of branch when set. */
  displayName?: string | null;
  /** Timestamp (ms) when the worktree was created. */
  createdAt?: number;
  /** Timestamp (ms) of the last activity: a message sent, or a turn the
   *  agent finished. */
  lastActiveAt?: number;
  /** Other projects the thread also works in, through linked worktrees
   *  (docs/linked-projects-plan.md). Their state comes from linkedStore. */
  linkedRepos?: string[];
}

class SessionStore {
  sessions = $state<SessionEntry[]>([]);
  repos = $state<string[]>([]);
  /** Projects that are plain folders, not git repositories. */
  folderRepos = $state<string[]>([]);
  /** Projects whose folder wasn't there at launch (a drive not connected,
   *  say), so their threads aren't listed. */
  missingRepos = $state<string[]>([]);
  /** The open thread, or null (the landing, the draft). Moving off a thread
   *  notes the time in lastLeftAt, and opening one puts it in the history.
   *  One being deleted doesn't open: that would start its agent again. */
  get activeSessionId(): string | null {
    return this._activeSessionId;
  }
  set activeSessionId(id: string | null) {
    if (id !== null && untrack(() => this.deleting.has(id))) return;
    const left = this._activeSessionId;
    if (left !== null && left !== id) this.lastLeftAt.set(left, Date.now());
    this._activeSessionId = id;
    // Untracked: an effect that opens a thread mustn't run again for this.
    if (id !== null) untrack(() => this.history.opened(id));
  }
  private _activeSessionId = $state<string | null>(null);
  /** When the user last moved off each thread this run (ms), noted as it
   *  happens rather than on the idle loop's once-a-minute tick, which misses
   *  a visit that starts and ends between two ticks (idle-manager.ts). Plain:
   *  only that tick reads it. */
  readonly lastLeftAt = new Map<string, number>();
  /** The threads opened this run, for Alt+Left and Alt+Right. */
  private readonly history = new ThreadHistory();
  error = $state<string | null>(null);
  /** Goes up with each error, so the same one again is told from the last. */
  errorCount = $state(0);
  creating = $state(false);
  prerequisites = $state<PrerequisiteStatus | null>(null);

  /** Whether the session finder (Ctrl+R palette) is open — toggled by the
   *  global shortcut in App and the sidebar's search field. */
  finderOpen = $state(false);
  /** The thread whose message box is to take the keyboard once it shows
   *  (PromptEditor): what had it, such as the thread finder, closed. */
  messageBoxFocus = $state<string | null>(null);

  /** A thread to ask about deleting, from outside the sidebar (the branch
   *  popup, after its PR merged): the sidebar opens its Delete Thread
   *  confirmation, which checks for unsaved work, and clears this. */
  destroyRequest = $state<string | null>(null);

  /** Sessions that completed a turn while not focused — drives the "needs you"
   *  flash on their sidebar row until the user focuses them. Read it through
   *  isUnread, which leaves closed threads out. */
  needsAttention = $state<Record<string, boolean>>({});

  /** Tabs whose agent isn't there: restored at startup and not reconnected
   *  yet, or its agent ended by itself. They
   *  stay 'stopped' (no agent process) but still count as open tabs, and
   *  reconnect the first time the user focuses them. */
  deferredResume = $state<Record<string, boolean>>({});

  /** Which threads were open, and which unread, isn't read yet, or couldn't
   *  be (app-state.json is locked), so they all look closed. That isn't
   *  saved, and nothing is deleted for it. */
  openUnknown = $state(false);

  /** Threads that were open, and unread, when Grove Bench last ran but didn't
   *  load this time (their project's folder is missing, say). Saved with the
   *  loaded ones, so they come back as they were. */
  awayOpen = $state.raw<string[]>([]);
  awayUnread = $state.raw<string[]>([]);

  /** Threads being deleted: shown as stopped, like closed ones, until main is
   *  done. */
  deleting = $state.raw<ReadonlySet<string>>(new Set());

  /** Conversation ordering (name/age, asc/desc). Loaded and persisted by the
   *  sidebar via app-state; kept here so the landing lists conversations in
   *  the same order. */
  sessionSort = $state<SessionSortState>({ ...DEFAULT_SORT });

  /** Pending status updates for sessions not yet added to the store.
   *  SESSION_STATUS can arrive before addSession during fast worktree setup. */
  private pendingStatuses = new Map<string, SessionStatus>();

  /** LIFO stack of recently-closed session IDs for Ctrl+Shift+T re-open. */
  private recentlyClosedStack: string[] = [];

  get count() {
    return this.sessions.length;
  }

  /** The open threads the rail, the landing and the board list: open tabs in
   *  the sidebar's sort order, pinned ones first. Snoozed ones are left out,
   *  but for the one on screen. */
  get openConversations(): SessionEntry[] {
    const open = sortSessions(
      this.sessions.filter((s) => this.isOpenTab(s) && (!snoozeStore.has(s.id) || s.id === this.activeSessionId)),
      this.sessionSort,
    );
    return [...open.filter((s) => pinStore.has(s.id)), ...open.filter((s) => !pinStore.has(s.id))];
  }

  /** The open threads that openConversations leaves out. */
  get snoozedConversations(): SessionEntry[] {
    return this.sessions.filter((s) => this.isOpenTab(s) && snoozeStore.has(s.id) && s.id !== this.activeSessionId);
  }

  get canCreate() {
    return this.repos.length > 0;
  }

  /** Whether the session is an open tab: live, or waiting to reconnect on
   *  first focus (restored, or its agent ended by itself). */
  isOpenTab(session: { id: string; status: SessionStatus }): boolean {
    return session.status !== 'stopped' || !!this.deferredResume[session.id];
  }

  /** Whether the session counts as unread: flagged, and an open tab. A closed
   *  one counts as dealt with, so a flag it still carries doesn't count
   *  while it is closed. That way the Unread
   *  chip never counts a thread the Threads list leaves out. */
  isUnread(session: { id: string; status: SessionStatus }): boolean {
    return !!this.needsAttention[session.id] && this.isOpenTab(session);
  }

  /** Mark a stopped session as an open tab that reconnects on first focus. */
  deferResume(id: string) {
    if (!this.deferredResume[id]) {
      this.deferredResume = { ...this.deferredResume, [id]: true };
    }
  }

  /** Drop the deferred-reconnect mark (reconnected, closed or removed). */
  clearDeferredResume(id: string) {
    if (this.deferredResume[id]) {
      const next = { ...this.deferredResume };
      delete next[id];
      this.deferredResume = next;
    }
  }

  /** The user closed the thread (or is deleting it): stopped, and not an open
   *  tab. Counted, so an agent that was still starting for it, which reports
   *  in after this, can be told from one started since. */
  markClosed(id: string) {
    this.closeCounts.set(id, this.closeCount(id) + 1);
    this.updateStatus(id, 'stopped');
    this.clearDeferredResume(id);
  }

  /** How many times the thread was closed this run. */
  closeCount(id: string): number {
    return this.closeCounts.get(id) ?? 0;
  }
  private readonly closeCounts = new Map<string, number>();

  get activeSession() {
    return this.sessions.find((s) => s.id === this.activeSessionId) ?? null;
  }

  /** Closed threads are passed over: opening one starts its agent again. */
  private canGoTo = (id: string): boolean => this.sessions.some((s) => s.id === id && this.isOpenTab(s));

  /** The thread that going back (-1) or forward (1) would open, if any. */
  threadInHistory(step: HistoryStep): SessionEntry | null {
    const id = this.history.peek(step, this.activeSessionId, this.canGoTo);
    return this.sessions.find((s) => s.id === id) ?? null;
  }

  /** Move back or forward in the history, and give the thread to open
   *  (lib/go-in-history.ts). */
  stepInHistory(step: HistoryStep): string | null {
    return this.history.go(step, this.activeSessionId, this.canGoTo);
  }

  /**
   * Stopped sessions whose last activity is before the cutoff, oldest first —
   * candidates for the sidebar's session clean-up dialog. Sessions without a
   * timestamp get ts=0 and are listed first as unknown age, never hidden.
   * Running sessions and open tabs waiting to reconnect are never candidates.
   */
  stoppedSessionsOlderThan(days: number): Array<SessionEntry & { ts: number }> {
    const cutoff = Date.now() - days * 86_400_000;
    return this.sessions
      .filter((s) => !this.isOpenTab(s))
      .map((s) => ({ ...s, ts: s.lastActiveAt ?? s.createdAt ?? 0 }))
      .filter((s) => s.ts < cutoff)
      .sort((a, b) => a.ts - b.ts);
  }

  /** Why the projects and threads couldn't be read, while they can't be:
   *  then an empty list doesn't mean there are none. */
  reposProblem = $state<string | null>(null);
  private retryRepos: (() => void) | null = null;

  /** loadRepos, again and again until the projects can be read (tryReposNow
   *  doesn't wait for the next time). */
  async loadReposWhenReadable(waitsMs: readonly number[] = [2_000, 5_000, 10_000, 30_000]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.loadRepos();
        this.reposProblem = null;
        return;
      } catch (e) {
        console.error('Failed to load repos:', e);
        this.reposProblem = errorMessage(e);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitsMs[Math.min(attempt, waitsMs.length - 1)]);
        this.retryRepos = () => { clearTimeout(timer); resolve(); };
      });
    }
  }

  tryReposNow(): void {
    this.retryRepos?.();
  }

  /** Load repos from the worktree manifest (main process). Must be called before restoreWorktrees. */
  async loadRepos() {
    this.repos = await window.groveBench.listRepos();
    // Migrate any repos stuck in legacy localStorage
    try {
      const legacy = localStorage.getItem('grove-bench:repos');
      if (legacy) {
        const legacyRepos = JSON.parse(legacy) as string[];
        for (const r of legacyRepos) {
          if (!this.repos.includes(r)) {
            this.repos = [...this.repos, r];
            // Main keeps the list now; without this a project with no
            // conversations would be gone at the next launch.
            await window.groveBench.rememberRepo(r).catch(() => {});
          }
        }
        localStorage.removeItem('grove-bench:repos');
      }
    } catch { /* ignore */ }
  }

  /** Add a project. `folder` says whether it's a plain folder (no git);
   *  left out, an existing project keeps what it was. */
  addRepo(path: string, opts: { folder?: boolean } = {}) {
    if (!this.repos.includes(path)) {
      this.repos = [...this.repos, path];
    }
    if (opts.folder !== undefined) this.setFolderProject(path, opts.folder);
  }

  removeRepo(path: string) {
    this.repos = this.repos.filter((r) => r !== path);
    this.setFolderProject(path, false);
    this.setMissingProject(path, false);
  }

  isMissingProject(path: string): boolean {
    return this.missingRepos.includes(path);
  }

  setMissingProject(path: string, missing: boolean) {
    if (missing === this.missingRepos.includes(path)) return;
    this.missingRepos = missing ? [...this.missingRepos, path] : this.missingRepos.filter((r) => r !== path);
  }

  isFolderProject(path: string): boolean {
    return this.folderRepos.includes(path);
  }

  setFolderProject(path: string, folder: boolean) {
    const has = this.folderRepos.includes(path);
    if (folder && !has) this.folderRepos = [...this.folderRepos, path];
    if (!folder && has) this.folderRepos = this.folderRepos.filter((r) => r !== path);
  }

  sessionsForRepo(path: string): SessionEntry[] {
    return this.sessions.filter((s) => s.repoPath === path);
  }

  /** `among`: the projects listed with it, which its name is to be told
   *  apart from (projectName). */
  repoDisplayName(path: string, among?: readonly string[]): string {
    return projectName(path, among);
  }

  /** The name of a project a thread works in, among all it does. */
  nameInThread(sessionId: string, repoPath: string): string {
    const thread = this.sessions.find((s) => s.id === sessionId);
    return projectName(repoPath, thread && [thread.repoPath, ...(thread.linkedRepos ?? [])]);
  }

  addSession(entry: SessionEntry, focus = true) {
    // Apply any pending status that arrived before addSession (race condition
    // where SESSION_STATUS fires before the renderer has added the session).
    const pending = this.pendingStatuses.get(entry.id);
    if (pending) {
      entry = { ...entry, status: pending };
      this.pendingStatuses.delete(entry.id);
    }
    this.sessions = [...this.sessions, entry];
    if (focus) {
      this.activeSessionId = entry.id;
    }
    // Ensure the repo is tracked when a session is added
    this.addRepo(entry.repoPath);
  }

  removeSession(id: string) {
    this.sessions = this.sessions.filter((s) => s.id !== id);
    this.removeFromRecentlyClosed(id);
    this.clearNeedsAttention(id);
    this.clearDeferredResume(id);
    if (this.awayOpen.includes(id)) this.awayOpen = this.awayOpen.filter((x) => x !== id);
    if (this.awayUnread.includes(id)) this.awayUnread = this.awayUnread.filter((x) => x !== id);
    // Back to the landing screen rather than jumping into another conversation.
    if (this.activeSessionId === id) this.activeSessionId = null;
    this.lastLeftAt.delete(id);
    this.history.forget(id);
  }

  updateStatus(id: string, status: SessionStatus) {
    const exists = this.sessions.some((s) => s.id === id);
    if (!exists) {
      // Session not in store yet — buffer the status so addSession can apply it.
      this.pendingStatuses.set(id, status);
      return;
    }
    this.sessions = this.sessions.map((s) =>
      s.id === id ? { ...s, status } : s
    );
  }

  /** The projects a thread also works in changed (linked or unlinked). */
  setLinkedRepos(id: string, repos: string[]): void {
    const entry = this.sessions.find((s) => s.id === id);
    if (!entry) return;
    if (repos.length > 0) entry.linkedRepos = [...repos];
    else delete entry.linkedRepos;
  }

  /** Fill in what main decided for a thread added before main replied
   *  (draftStore.start): its branch, its agent and whether it has git.
   *  `status` applies only while the row still shows 'starting', so a status
   *  main sent meanwhile (an error, say) isn't overwritten. */
  confirmSession(id: string, info: { branch: string; agentType: string; noGit: boolean; status?: SessionStatus }) {
    this.sessions = this.sessions.map((s) => {
      if (s.id !== id) return s;
      const next: SessionEntry = { ...s, branch: info.branch, agentType: info.agentType };
      if (info.noGit) next.noGit = true;
      else delete next.noGit;
      if (info.status && s.status === 'starting') next.status = info.status;
      return next;
    });
  }

  updateBranch(id: string, branch: string) {
    this.sessions = this.sessions.map((s) =>
      s.id === id ? { ...s, branch } : s
    );
  }

  /** Pick up a branch switch made outside the app: the agent (or a terminal)
   *  ran `git checkout` in the checkout. The main process records the branch
   *  the checkout is on now, and every conversation sharing it follows. */
  async syncBranch(sessionId: string): Promise<void> {
    try {
      const result = await window.groveBench.syncBranch(sessionId);
      if (!result) return;
      for (const id of result.sessionIds) {
        const s = this.sessions.find((x) => x.id === id);
        if (s && s.branch !== result.branch) this.updateBranch(id, result.branch);
      }
    } catch (e) {
      console.error('Failed to sync branch:', e);
    }
  }

  updateLastActive(id: string) {
    const now = Date.now();
    this.sessions = this.sessions.map((s) =>
      s.id === id ? { ...s, lastActiveAt: now } : s
    );
  }

  updateDisplayName(id: string, displayName: string | null) {
    this.sessions = this.sessions.map((s) =>
      s.id === id ? { ...s, displayName } : s
    );
  }

  /** Mark a session as needing attention (turn completed while not focused). */
  markNeedsAttention(id: string) {
    if (!this.needsAttention[id]) {
      this.needsAttention = { ...this.needsAttention, [id]: true };
    }
  }

  /** Clear the needs-attention flag (e.g. when the session is focused). */
  clearNeedsAttention(id: string) {
    if (this.needsAttention[id]) {
      const next = { ...this.needsAttention };
      delete next[id];
      this.needsAttention = next;
    }
  }

  pushRecentlyClosed(id: string) {
    // Don't duplicate the top of stack
    if (this.recentlyClosedStack[this.recentlyClosedStack.length - 1] === id) return;
    this.recentlyClosedStack.push(id);
    // Cap at 20 entries
    if (this.recentlyClosedStack.length > 20) {
      this.recentlyClosedStack = this.recentlyClosedStack.slice(-20);
    }
  }

  popRecentlyClosed(): string | null {
    return this.recentlyClosedStack.pop() ?? null;
  }

  removeFromRecentlyClosed(id: string) {
    this.recentlyClosedStack = this.recentlyClosedStack.filter((s) => s !== id);
  }

  setError(msg: string | null) {
    this.error = msg;
    this.errorCount++;
  }

  clearError() {
    this.error = null;
  }
}

export const store = new SessionStore();
