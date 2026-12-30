import type { ChangedFile, DiffScope, GitOperation, GitStatusEntry, GitStatusResult } from '../../shared/types.js';
import { store as sessionStore } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { ipcErrorText } from '../lib/mcp-errors.js';
import { filesIn, openingScope } from '../lib/changes-tabs.js';

export interface ScopeState {
  scope: DiffScope;
  /** The default, not picked by the user: each time the Changes tab opens,
   *  the one with something in it (openingScope). */
  auto?: boolean;
}

/** What a branch is compared with. `asPr`: the base of its open PR, compared
 *  as GitHub does (GitStatusOptions). */
interface Base {
  base: string;
  asPr?: boolean;
}

/** A status as read: which scope its entries are of, and the base it was
 *  compared with. */
export interface ReadStatus extends GitStatusResult, Partial<Base> {
  scope?: DiffScope;
}

const THROTTLE_MS = 500;
const NONE: ChangedFile[] = [];

class GitStatusStore {
  statusBySession = $state<Record<string, ReadStatus>>({});
  loadingBySession = $state<Record<string, boolean>>({});
  /** Which of its tabs each session's Changes shows: Committed or Uncommitted. */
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
  /** Sessions whose Changes tab was opened and waits for a read, and whether
   *  there was a status to pick its tab by meanwhile. */
  private opening = new Map<string, boolean>();

  /** Suppress refresh triggers for a session (call before replaying its history). */
  suppressRefresh(sessionId: string): void {
    this.suppressedSessions.add(sessionId);
  }

  /** Re-enable refresh triggers for a session (call after replay completes). */
  unsuppressRefresh(sessionId: string): void {
    this.suppressedSessions.delete(sessionId);
  }

  getStatus(sessionId: string): ReadStatus {
    return this.statusBySession[sessionId] ?? { entries: [] };
  }

  /** The files the tab shown lists, or null until they have been read. */
  getEntries(sessionId: string): GitStatusEntry[] | null {
    const status = this.statusBySession[sessionId];
    return status && (status.scope ?? this.getScope(sessionId).scope) === this.getScope(sessionId).scope ? status.entries : null;
  }

  /** Every file changed on the branch, committed or not, each once,
   *  whichever tab is shown. */
  getChanged(sessionId: string): ChangedFile[] {
    return this.statusBySession[sessionId]?.changed ?? NONE;
  }

  /** Whether a status has been read for this session yet: until then an
   *  empty list means "not read", not "no changes". */
  hasStatus(sessionId: string): boolean {
    return sessionId in this.statusBySession;
  }

  getScope(sessionId: string): ScopeState {
    return this.scopeBySession[sessionId] ?? { scope: 'working', auto: true };
  }

  /** Where the open PR's base comes from. */
  setPrBaseSource(source: (sessionId: string) => string | undefined): void {
    this.prBase = source;
  }

  /** The session's open PR changed: a status that has been read is read
   *  again against the new base. */
  prBaseChanged(sessionId: string): void {
    if (this.hasStatus(sessionId)) this.scheduleRefresh(sessionId);
  }

  /** What to compare with: the open PR's base branch (so Committed is the
   *  PR's diff), else the one in Settings, else the repo's default branch. */
  private async baseOf(sessionId: string): Promise<Base> {
    const prBase = this.prBase?.(sessionId);
    if (prBase) return { base: prBase, asPr: true };
    const chosen = settingsStore.current.defaultBaseBranch?.trim();
    if (chosen) return { base: chosen };
    const repoPath = sessionStore.sessions.find((s) => s.id === sessionId)?.repoPath;
    // Not listed yet: guess, and look it up properly next time.
    if (!repoPath) return { base: 'main' };
    let lookup = this.detectedBases.get(sessionId);
    if (!lookup) {
      lookup = window.groveBench.getDefaultBranch(repoPath).then((b) => b?.trim() || 'main', () => 'main');
      this.detectedBases.set(sessionId, lookup);
    }
    return { base: await lookup };
  }

  /** The user picked a tab: it stays theirs from now on. */
  setScope(sessionId: string, scope: DiffScope): Promise<void> {
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope } };
    return this.reload(sessionId);
  }

  /** Show a tab without the user having picked it. */
  showScope(sessionId: string, scope: DiffScope): Promise<void> {
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { ...this.getScope(sessionId), scope } };
    return this.reload(sessionId);
  }

  /** The Changes tab was opened: show the tab with something in it, unless
   *  the user has picked one. By what is known now, and once more by the
   *  read under way (refresh); after that it never moves by itself. */
  opened(sessionId: string): void {
    const { scope, auto } = this.getScope(sessionId);
    if (!auto) return;
    const status = this.statusBySession[sessionId];
    const known = !!status && status.error === undefined;
    this.opening.set(sessionId, known);
    const next = known ? openingScope(status, !!this.prBase?.(sessionId)) : scope;
    if (next !== scope) void this.showScope(sessionId, next);
    else void this.refresh(sessionId);
    // Read just now, so there is no other read to wait for.
    if (known && !this.isLoading(sessionId)) this.opening.delete(sessionId);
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
  private async read(sessionId: string): Promise<ReadStatus | null> {
    this.lastFetch.set(sessionId, Date.now());
    const seq = (this.requestSeq.get(sessionId) ?? 0) + 1;
    this.requestSeq.set(sessionId, seq);
    this.loadingBySession = { ...this.loadingBySession, [sessionId]: true };
    // Whatever changed the files may have switched branches too.
    void sessionStore.syncBranch(sessionId);

    let { scope } = this.getScope(sessionId);
    try {
      const base = await this.baseOf(sessionId);
      if (this.requestSeq.get(sessionId) !== seq) return null;
      let result = await window.groveBench.getGitStatus(sessionId, { scope, ...base });
      if (this.requestSeq.get(sessionId) !== seq) return null;
      const picked = this.opening.get(sessionId);
      if (picked !== undefined && result.error === undefined) {
        this.opening.delete(sessionId);
        // Opened before anything was read, or on a tab that turns out empty.
        const next = picked && filesIn(result, scope) ? scope : openingScope(result, !!this.prBase?.(sessionId));
        if (next !== scope && this.getScope(sessionId).auto) {
          scope = next;
          this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope, auto: true } };
          result = await window.groveBench.getGitStatus(sessionId, { scope, ...base });
          if (this.requestSeq.get(sessionId) !== seq) return null;
        }
      }
      const status: ReadStatus = { ...result, ...base, scope };
      this.statusBySession = { ...this.statusBySession, [sessionId]: status };
      return status;
    } catch (e) {
      console.error('Failed to fetch git status:', e);
      // The last status stays (it was right a moment ago), but with none
      // yet the tab would wait on it for good: say why there isn't one.
      if (this.requestSeq.get(sessionId) === seq && !this.getEntries(sessionId)) {
        this.statusBySession = { ...this.statusBySession, [sessionId]: { ...this.getStatus(sessionId), entries: [], error: ipcErrorText(e), scope } };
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
  private async shareStatus(sessionId: string, result: ReadStatus): Promise<void> {
    const self = sessionStore.sessions.find((s) => s.id === sessionId);
    // Only a thread without a worktree of its own shares a folder.
    const near = sessionStore.sessions.filter((s) => self && s.id !== sessionId && s.repoPath === self.repoPath
      && (s.direct || self.direct) && this.hasStatus(s.id));
    if (near.length === 0) return;
    const seq = this.requestSeq.get(sessionId);
    const sharers = await window.groveBench.getCheckoutSharers(sessionId).catch((): string[] => []);
    // A newer read is out, and shares its own.
    if (this.requestSeq.get(sessionId) !== seq) return;
    for (const { id } of near) {
      if (!sharers.includes(id) || !this.hasStatus(id) || this.suppressedSessions.has(id)) continue;
      const theirs = this.getStatus(id);
      const same = this.getScope(id).scope === result.scope && theirs.base === result.base && theirs.asPr === result.asPr;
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
   *  has changed since; the list is read again before the error says how.
   *  Returns what to say when what is staged couldn't be brought up to date
   *  after the commit. */
  async commit(sessionId: string, message: string): Promise<string | undefined> {
    let note: string | undefined;
    try {
      note = await window.groveBench.commit(sessionId, message, this.getStatus(sessionId).stagedAs ?? '');
    } catch (e) {
      await this.reload(sessionId);
      throw e;
    }
    this.scheduleRefresh(sessionId, 100);
    return note;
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
    this.opening.delete(sessionId);
    const { [sessionId]: _s, ...restStatus } = this.statusBySession;
    this.statusBySession = restStatus;
    const { [sessionId]: _l, ...restLoading } = this.loadingBySession;
    this.loadingBySession = restLoading;
    const { [sessionId]: _sc, ...restScope } = this.scopeBySession;
    this.scopeBySession = restScope;
  }
}

export const gitStatusStore = new GitStatusStore();
