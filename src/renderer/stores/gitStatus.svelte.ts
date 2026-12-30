import type { DiffScope, GitOperation, GitStatusResult } from '../../shared/types.js';
import { store as sessionStore } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { ipcErrorText } from '../lib/mcp-errors.js';

export interface ScopeState {
  scope: DiffScope;
  base?: string;
  /** The default, not picked by the user: its base follows the open PR and
   *  the settings, and it shows the uncommitted changes when there's no
   *  branch view to draw (no commits yet, or no such base branch). */
  auto?: boolean;
}

const THROTTLE_MS = 500;

class GitStatusStore {
  statusBySession = $state<Record<string, GitStatusResult>>({});
  loadingBySession = $state<Record<string, boolean>>({});
  /** What each session's Changes tab compares against. By default the whole
   *  branch since its base, worked out on each refresh (see autoBase). */
  scopeBySession = $state<Record<string, ScopeState>>({});

  /** Sessions whose refreshes are currently suppressed (e.g. during history
   *  replay). Per-session rather than a single flag so concurrently-mounting
   *  panes can't clear each other's suppression. */
  private suppressedSessions = new Set<string>();

  private lastFetch = new Map<string, number>();
  /** Latest request per session. A slower, older response (the previous
   *  scope, or a conversation deleted meanwhile) is dropped. */
  private requestSeq = new Map<string, number>();
  private pendingTimeout = new Map<string, ReturnType<typeof setTimeout>>();
  /** Each session's repo default branch, looked up once. */
  private detectedBases = new Map<string, Promise<string>>();
  /** The base of the session's open PR, if any (set by the PR store). */
  private prBase: ((sessionId: string) => string | undefined) | null = null;

  /** Suppress refresh triggers for a session (call before replaying its history). */
  suppressRefresh(sessionId: string): void {
    this.suppressedSessions.add(sessionId);
  }

  /** Re-enable refresh triggers for a session (call after replay completes). */
  unsuppressRefresh(sessionId: string): void {
    this.suppressedSessions.delete(sessionId);
  }

  getStatus(sessionId: string): GitStatusResult {
    return this.statusBySession[sessionId] ?? { entries: [] };
  }

  /** Whether a status has been read for this session yet: until then an
   *  empty list means "not read", not "no changes". */
  hasStatus(sessionId: string): boolean {
    return sessionId in this.statusBySession;
  }

  getScope(sessionId: string): ScopeState {
    return this.scopeBySession[sessionId] ?? { scope: 'branch', auto: true };
  }

  /** Where the default branch view gets the open PR's base from. */
  setPrBaseSource(source: (sessionId: string) => string | undefined): void {
    this.prBase = source;
  }

  /** The session's open PR changed: a default view that has been shown
   *  re-reads against the new base. */
  prBaseChanged(sessionId: string): void {
    if (this.getScope(sessionId).auto && sessionId in this.statusBySession) this.scheduleRefresh(sessionId);
  }

  /** The default view's base: the open PR's base branch (so the view is the
   *  PR's diff), else the one in Settings, else the repo's default branch. */
  private autoBase(sessionId: string): Promise<string> {
    const chosen = this.prBase?.(sessionId) || settingsStore.current.defaultBaseBranch?.trim();
    if (chosen) return Promise.resolve(chosen);
    const repoPath = sessionStore.sessions.find((s) => s.id === sessionId)?.repoPath;
    // Not listed yet: guess, and look it up properly next time.
    if (!repoPath) return Promise.resolve('main');
    let lookup = this.detectedBases.get(sessionId);
    if (!lookup) {
      lookup = window.groveBench.getDefaultBranch(repoPath).then((b) => b?.trim() || 'main', () => 'main');
      this.detectedBases.set(sessionId, lookup);
    }
    return lookup;
  }

  /** Update the default view, unless the user has picked a scope meanwhile. */
  private setAutoScope(sessionId: string, next: ScopeState): void {
    const current = this.scopeBySession[sessionId];
    if (current && (!current.auto || (current.scope === next.scope && current.base === next.base))) return;
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { ...next, auto: true } };
  }

  /** Switch scope and refetch right away (bypassing the throttle). */
  async setScope(sessionId: string, scope: DiffScope, base?: string): Promise<void> {
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope, base } };
    this.lastFetch.delete(sessionId);
    await this.refresh(sessionId);
  }

  isLoading(sessionId: string): boolean {
    return this.loadingBySession[sessionId] ?? false;
  }

  async refresh(sessionId: string): Promise<void> {
    if (this.suppressedSessions.has(sessionId)) return;

    // Throttle: soon after the last one, wait for the end of the throttle,
    // as whatever asked may have changed something since that one read.
    const now = Date.now();
    const wait = (this.lastFetch.get(sessionId) ?? 0) + THROTTLE_MS - now;
    if (wait > 0) {
      if (!this.pendingTimeout.has(sessionId)) this.scheduleRefresh(sessionId, wait);
      return;
    }
    const result = await this.read(sessionId);
    if (result) void this.shareStatus(sessionId, result);
  }

  /** Read a thread's status now. Null when it failed, or a newer read has
   *  started. */
  private async read(sessionId: string): Promise<GitStatusResult | null> {
    this.lastFetch.set(sessionId, Date.now());
    const seq = (this.requestSeq.get(sessionId) ?? 0) + 1;
    this.requestSeq.set(sessionId, seq);
    this.loadingBySession = { ...this.loadingBySession, [sessionId]: true };
    // Whatever changed the files may have switched branches too.
    void sessionStore.syncBranch(sessionId);

    try {
      const state = this.getScope(sessionId);
      let { scope, base } = state;
      if (state.auto) {
        const wanted = await this.autoBase(sessionId);
        if (this.requestSeq.get(sessionId) !== seq) return null;
        // After falling back to the uncommitted view, try the branch view
        // again only once there's a different base to try.
        if (scope === 'branch' || wanted !== base) {
          scope = 'branch';
          base = wanted;
          this.setAutoScope(sessionId, { scope, base });
        }
      }
      let result = scope === 'branch'
        ? await window.groveBench.getGitStatus(sessionId, { scope, base })
        : await window.groveBench.getGitStatus(sessionId);
      if (this.requestSeq.get(sessionId) !== seq) return null;
      if (state.auto && scope === 'branch' && result.scopeError) {
        // No branch view here: show the uncommitted changes rather than
        // only an error, as the tab did before the branch view was default.
        this.setAutoScope(sessionId, { scope: 'working', base });
        result = await window.groveBench.getGitStatus(sessionId);
        if (this.requestSeq.get(sessionId) !== seq) return null;
      }
      this.statusBySession = { ...this.statusBySession, [sessionId]: result };
      return result;
    } catch (e) {
      console.error('Failed to fetch git status:', e);
      // The last status stays (it was right a moment ago), but with none
      // yet the tab would wait on it for good: say why there isn't one.
      if (this.requestSeq.get(sessionId) === seq && !this.hasStatus(sessionId)) {
        this.statusBySession = { ...this.statusBySession, [sessionId]: { entries: [], error: ipcErrorText(e) } };
      }
      return null;
    } finally {
      if (this.requestSeq.get(sessionId) === seq) {
        this.loadingBySession = { ...this.loadingBySession, [sessionId]: false };
      }
    }
  }

  /** Give a status just read to the threads in the same folder that show
   *  one: it has changed for them too. One that compares against something
   *  else reads its own, which goes no further. */
  private async shareStatus(sessionId: string, result: GitStatusResult): Promise<void> {
    const self = sessionStore.sessions.find((s) => s.id === sessionId);
    // Only a thread without a worktree of its own shares a folder.
    const near = sessionStore.sessions.filter((s) => self && s.id !== sessionId && s.repoPath === self.repoPath
      && (s.direct || self.direct) && this.hasStatus(s.id));
    if (near.length === 0) return;
    const seq = this.requestSeq.get(sessionId);
    const sharers = await window.groveBench.getCheckoutSharers(sessionId).catch((): string[] => []);
    // A newer read is out, and shares its own.
    if (this.requestSeq.get(sessionId) !== seq) return;
    const mine = this.getScope(sessionId);
    for (const { id } of near) {
      if (!sharers.includes(id) || !this.hasStatus(id) || this.suppressedSessions.has(id)) continue;
      const theirs = this.getScope(id);
      const same = theirs.scope === mine.scope && (mine.scope === 'working' || theirs.base === mine.base);
      if (same && !this.isLoading(id)) this.statusBySession = { ...this.statusBySession, [id]: result };
      else void this.read(id);
    }
  }

  scheduleRefresh(sessionId: string, delayMs = 300): void {
    if (this.suppressedSessions.has(sessionId)) return;

    // Debounce: cancel any pending refresh and schedule a new one
    const existing = this.pendingTimeout.get(sessionId);
    if (existing) clearTimeout(existing);

    this.pendingTimeout.set(
      sessionId,
      setTimeout(() => {
        this.pendingTimeout.delete(sessionId);
        void this.reload(sessionId);
      }, delayMs),
    );
  }

  /** Whether a thread runs on git, so has a status to read. */
  hasGit(sessionId: string): boolean {
    const session = sessionStore.sessions.find((s) => s.id === sessionId);
    return !!session && !session.noGit;
  }

  /** Read the status again for a thread that comes on screen, as its files
   *  may have changed since it was last there. Its first is read as its pane
   *  opens. */
  refreshShown(sessionId: string | null): void {
    if (sessionId && this.hasGit(sessionId) && this.hasStatus(sessionId)) void this.refresh(sessionId);
  }

  /** Read the status again, for the thread on screen, when the window comes
   *  back into focus: git may have changed in another app meanwhile (a
   *  commit in an editor, say). Returns a function that stops it. */
  refreshOnFocus(onScreen: () => string | null): () => void {
    return window.groveBench.onWindowFocus(() => {
      const sessionId = onScreen();
      if (sessionId && this.hasGit(sessionId)) void this.refresh(sessionId);
    });
  }

  // ── Git write actions (proxy the CLI via IPC, then refresh status) ──

  /** Revert a file via git checkout, or undo a rename (`renamedFrom`, its old
   *  path). `shownDeleted`: its row said deleted, so main refuses if it no
   *  longer is. */
  async revertFile(sessionId: string, filePath: string, staged?: boolean, renamedFrom?: string, shownDeleted?: boolean): Promise<void> {
    // Refreshed even when it fails: a rename may be half undone, or the
    // file may have changed under the list.
    try {
      await window.groveBench.revertFile(sessionId, filePath, staged, renamedFrom, shownDeleted);
    } finally {
      this.scheduleRefresh(sessionId, 100);
    }
  }

  /** Stage a file (git add) */
  async stageFile(sessionId: string, filePath: string): Promise<void> {
    await window.groveBench.stageFile(sessionId, filePath);
    this.scheduleRefresh(sessionId, 100);
  }

  /** Unstage a file (git reset HEAD) */
  async unstageFile(sessionId: string, filePath: string): Promise<void> {
    await window.groveBench.unstageFile(sessionId, filePath);
    this.scheduleRefresh(sessionId, 100);
  }

  /** Commit what the list shows as staged. Main commits nothing when that
   *  has changed since; the list is read again before the error says how. */
  async commit(sessionId: string, message: string): Promise<void> {
    try {
      await window.groveBench.commit(sessionId, message, this.getStatus(sessionId).stagedAs ?? '');
    } catch (e) {
      await this.reload(sessionId);
      throw e;
    }
    this.scheduleRefresh(sessionId, 100);
  }

  /** Continue or abort a rebase, cherry-pick or revert (abort a merge too)
   *  git stopped part way. Settles once the status is reloaded, even when it
   *  fails: it may have stopped again, at the next step, or ended. */
  async continueOperation(sessionId: string, kind: GitOperation['kind']): Promise<void> {
    try {
      await window.groveBench.continueGitOperation(sessionId, kind);
    } finally {
      await this.reload(sessionId);
    }
  }

  async abortOperation(sessionId: string, kind: GitOperation['kind']): Promise<void> {
    try {
      await window.groveBench.abortGitOperation(sessionId, kind);
    } finally {
      await this.reload(sessionId);
    }
  }

  /** Refresh now, however soon after the last, in place of one scheduled
   *  (which would start another, and could overtake this one). For a
   *  refresh someone asked for (Try again, the refresh button). */
  reload(sessionId: string): Promise<void> {
    const pending = this.pendingTimeout.get(sessionId);
    if (pending) clearTimeout(pending);
    this.pendingTimeout.delete(sessionId);
    this.lastFetch.delete(sessionId);
    return this.refresh(sessionId);
  }

  clear(sessionId: string): void {
    const timeout = this.pendingTimeout.get(sessionId);
    if (timeout) clearTimeout(timeout);
    this.pendingTimeout.delete(sessionId);
    this.lastFetch.delete(sessionId);
    // Bumped, not deleted: a refresh still in flight then sees its number is
    // stale, even once a new one has started from 1 again.
    this.requestSeq.set(sessionId, (this.requestSeq.get(sessionId) ?? 0) + 1);
    this.detectedBases.delete(sessionId);
    this.suppressedSessions.delete(sessionId);
    const { [sessionId]: _s, ...restStatus } = this.statusBySession;
    this.statusBySession = restStatus;
    const { [sessionId]: _l, ...restLoading } = this.loadingBySession;
    this.loadingBySession = restLoading;
    const { [sessionId]: _sc, ...restScope } = this.scopeBySession;
    this.scopeBySession = restScope;
  }
}

export const gitStatusStore = new GitStatusStore();
