import type { ChangedFile, DiffScope, GitOperation, GitStatusEntry, GitStatusResult } from '../../shared/types.js';
import { store as sessionStore } from './sessions.svelte.js';
import { chosenBaseBranch, projectSettings } from '../../shared/project-settings.js';
import { settingsStore } from './settings.svelte.js';
import { ipcErrorText } from '../lib/mcp-errors.js';
import { filesIn, openingScope } from '../lib/changes-tabs.js';
import { parseCheckoutId, threadOf } from '../../shared/checkout-id.js';

export interface ScopeState {
  scope: DiffScope;
  /** The one commit Committed shows, by its id. All of them without. */
  commit?: string;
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

/** The Changes tab's status of each checkout, by its id (checkout-id.ts):
 *  the thread's own project's is kept under the thread's id, and a linked
 *  project's, read only while it is shown, beside it. */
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
  /** Reads are numbered as they ask git, over all threads, so an older answer
   *  never replaces a newer one (show). */
  private lastRead = 0;
  /** The number of each checkout's latest read, and of the one shown. */
  private latest = new Map<string, number>();
  private shown = new Map<string, number>();
  /** Reads that haven't asked git yet. Whoever asks for one meanwhile shares it. */
  private starting = new Map<string, Promise<ReadStatus | null>>();
  /** Checkouts whose next read someone waits on (GitStatusOptions.waiting). */
  private awaited = new Set<string>();
  private pendingTimeout = new Map<string, ReturnType<typeof setTimeout>>();
  /** Checkouts whose files changed while the window was hidden, not read since. */
  private unseen = new Set<string>();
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
    const { scope, commit } = this.getScope(sessionId);
    if (!status || (status.scope ?? scope) !== scope) return null;
    return scope === 'branch' && status.commit !== commit ? null : status.entries;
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
   *  PR's diff), else the one in Settings (the project's own first), else the
   *  repo's default branch. Rejects when git can't say which that is. */
  private async baseOf(id: string): Promise<Base> {
    const prBase = this.prBase?.(id);
    if (prBase) return { base: prBase, asPr: true };
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const repoPath = linkedRepo ?? sessionStore.sessions.find((s) => s.id === threadId)?.repoPath;
    // A linked project goes by its own, else its default branch, as its branch
    // was made (main's linkBase).
    const chosen = linkedRepo
      ? projectSettings(settingsStore.current, linkedRepo).baseBranch?.trim()
      : chosenBaseBranch(settingsStore.current, repoPath ?? '');
    if (chosen) return { base: chosen };
    // Not listed yet: guess, and look it up properly next time.
    if (!repoPath) return { base: 'main' };
    let lookup = this.detectedBases.get(id);
    if (!lookup) {
      const asked = window.groveBench.getDefaultBranch(repoPath).then((b) => b?.trim() || 'main');
      this.detectedBases.set(id, lookup = asked);
      // Asked again by the next read, rather than taken for 'main' from now on.
      asked.catch(() => { if (this.detectedBases.get(id) === asked) this.detectedBases.delete(id); });
    }
    return { base: await lookup };
  }

  /** The user picked a tab: it stays theirs from now on. Committed goes on
   *  with the commit it showed. */
  async setScope(sessionId: string, scope: DiffScope): Promise<void> {
    const { commit } = this.getScope(sessionId);
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope, ...(commit ? { commit } : {}) } };
    await this.reload(sessionId);
  }

  /** Show one of the branch's commits in Committed, or all of them. */
  async setCommit(sessionId: string, commit?: string): Promise<void> {
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope: 'branch', ...(commit ? { commit } : {}) } };
    await this.reload(sessionId);
  }

  /** Show all of a tab, without the user having picked it. */
  async showScope(sessionId: string, scope: DiffScope): Promise<void> {
    const { auto } = this.getScope(sessionId);
    this.scopeBySession = { ...this.scopeBySession, [sessionId]: { scope, ...(auto ? { auto } : {}) } };
    await this.reload(sessionId);
  }

  /** The Changes tab was opened: read the status, and show the tab with
   *  something in it, unless the user has picked one. By what is known now,
   *  and once more by the read under way; after that it never moves by
   *  itself. The tab does this however it is opened, so whatever opens it
   *  doesn't read the status too. */
  opened(sessionId: string): void {
    const { scope, auto } = this.getScope(sessionId);
    const status = this.statusBySession[sessionId];
    const known = !!status && status.error === undefined;
    if (auto) this.opening.set(sessionId, known);
    this.awaited.add(sessionId);
    const next = auto && known ? openingScope(status, !!this.prBase?.(sessionId)) : scope;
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
    await this.readAndShare(sessionId);
  }

  /** Refresh now, however soon after the last, in place of one scheduled
   *  (which would start another). For a refresh someone asked for (Try
   *  again, the refresh button). Settles with what git said after this was
   *  asked, or null if that failed. */
  async reload(sessionId: string): Promise<ReadStatus | null> {
    clearTimeout(this.pendingTimeout.get(sessionId));
    this.pendingTimeout.delete(sessionId);
    this.awaited.add(sessionId);
    return this.readAndShare(sessionId);
  }

  private async readAndShare(sessionId: string): Promise<ReadStatus | null> {
    if (this.suppressedSessions.has(sessionId)) return null;
    const status = await this.read(sessionId);
    if (status) void this.shareStatus(sessionId);
    return status;
  }

  private read(id: string): Promise<ReadStatus | null> {
    const starting = this.starting.get(id);
    if (starting) return starting;
    this.lastFetch.set(id, Date.now());
    this.unseen.delete(id);
    this.loadingBySession = { ...this.loadingBySession, [id]: true };
    // Whatever changed the files may have switched branches too.
    if (!parseCheckoutId(id).linkedRepo) void sessionStore.syncBranch(id);
    const read: Promise<ReadStatus | null> = this.baseOf(id).then((base) => {
      if (this.starting.get(id) !== read) return null; // cleared
      this.starting.delete(id);
      return this.askGit(id, base);
    }, (e: unknown) => {
      if (this.starting.get(id) !== read) return null; // cleared
      this.starting.delete(id);
      this.awaited.delete(id);
      const number = ++this.lastRead;
      this.latest.set(id, number);
      this.readFailed(id, number, this.getScope(id), e);
      this.loadingBySession = { ...this.loadingBySession, [id]: false };
      return null;
    });
    this.starting.set(id, read);
    return read;
  }

  private async askGit(id: string, base: Base): Promise<ReadStatus | null> {
    const number = ++this.lastRead;
    this.latest.set(id, number);
    const { scope, commit } = this.getScope(id);
    const { threadId, linkedRepo } = parseCheckoutId(id);
    const waiting = this.awaited.delete(id);
    try {
      const result = await window.groveBench.getGitStatus(threadId, { scope, ...base, ...(waiting ? { waiting } : {}), ...(scope === 'branch' && commit ? { commit } : {}), ...(linkedRepo ? { linkedRepo } : {}) });
      // Cleared meanwhile, or a later read was faster.
      if (number < (this.shown.get(id) ?? 0)) return this.statusBySession[id] ?? null;
      // A failed read doesn't say whether the branch still has the commit.
      const status: ReadStatus = { ...result, ...base, scope, commit: result.error === undefined ? result.commit : commit };
      // For a tab or commit left meanwhile, which has a read of its own coming.
      const now = this.getScope(id);
      if (now.scope !== scope || now.commit !== commit) return status;
      // Amended or rebased away: git gave all of them.
      if (scope === 'branch' && commit && !status.commit) {
        this.scopeBySession = { ...this.scopeBySession, [id]: { scope } };
      }
      const picked = this.opening.get(id);
      if (picked !== undefined && result.error === undefined) {
        this.opening.delete(id);
        // Opened before anything was read, or on a tab that turns out empty.
        const next = picked && filesIn(result, scope) ? scope : openingScope(result, !!this.prBase?.(id));
        if (next !== scope && this.getScope(id).auto) {
          this.scopeBySession = { ...this.scopeBySession, [id]: { scope: next, auto: true } };
          this.awaited.add(id);
          return await this.read(id);
        }
      }
      this.show(id, status, number);
      return status;
    } catch (e) {
      this.readFailed(id, number, { scope, commit }, e);
      return null;
    } finally {
      if (this.latest.get(id) === number && !this.starting.has(id)) {
        this.loadingBySession = { ...this.loadingBySession, [id]: false };
      }
    }
  }

  /** The last status stays (it was right a moment ago), but with none yet the
   *  tab would wait on it for good: say why there isn't one. */
  private readFailed(id: string, number: number, { scope, commit }: ScopeState, e: unknown): void {
    console.error('Failed to fetch git status:', e);
    if (this.latest.get(id) !== number || this.getEntries(id)) return;
    this.statusBySession = { ...this.statusBySession, [id]: { ...this.getStatus(id), entries: [], error: ipcErrorText(e), scope, commit } };
  }

  private show(id: string, status: ReadStatus, number: number): void {
    this.shown.set(id, number);
    this.statusBySession = { ...this.statusBySession, [id]: status };
  }

  /** Give the status just read to the threads in the same folder that show
   *  one: it has changed for them too. One that compares against something
   *  else reads its own, which goes no further. */
  private async shareStatus(sessionId: string): Promise<void> {
    const self = sessionStore.sessions.find((s) => s.id === sessionId);
    // Only a thread without a worktree of its own shares a folder.
    const near = sessionStore.sessions.filter((s) => self && s.id !== sessionId && s.repoPath === self.repoPath
      && (s.direct || self.direct) && this.hasStatus(s.id));
    if (near.length === 0) return;
    const sharers = await window.groveBench.getCheckoutSharers(sessionId).catch((): string[] => []);
    // A newer read is out, and shares its own.
    if (this.isLoading(sessionId)) return;
    const status = this.statusBySession[sessionId];
    const number = this.shown.get(sessionId);
    if (!status || number === undefined) return;
    for (const { id } of near) {
      if (!sharers.includes(id) || !this.hasStatus(id) || this.suppressedSessions.has(id)) continue;
      // It has asked git since, or been given a later answer.
      if (Math.max(this.latest.get(id) ?? 0, this.shown.get(id) ?? 0) > number) continue;
      const theirs = this.getStatus(id);
      const shows = this.getScope(id);
      const same = shows.scope === status.scope && (shows.scope !== 'branch' || shows.commit === status.commit) && theirs.base === status.base && theirs.asPr === status.asPr;
      if (same) this.show(id, status, number);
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
        void this.readAndShare(sessionId);
      }, delayMs),
    );
  }

  /** A tool call changed files mid-turn: read the status again soon. Not
   *  while the window is hidden, where nobody sees it: then as the turn ends
   *  (its own refresh), or the window shows again (refreshOnFocus). */
  filesChanged(sessionId: string): void {
    if (this.suppressedSessions.has(sessionId)) return;
    if (document.hidden) this.unseen.add(sessionId);
    else this.scheduleRefresh(sessionId);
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
   *  commit in an editor, say). And for every thread whose files changed
   *  while the window was hidden, once it shows. Returns a function that
   *  stops it. */
  refreshOnFocus(onScreen: () => string | null): () => void {
    const stopFocus = window.groveBench.onWindowFocus(() => {
      const sessionId = onScreen();
      if (sessionId && this.hasGit(sessionId)) void this.refresh(sessionId);
    });
    const onVisibilityChange = () => {
      if (document.hidden) return;
      // A moment later: the focus that comes with it reads the thread on
      // screen, which would be read twice.
      setTimeout(() => { for (const id of [...this.unseen]) void this.refresh(id); }, 100);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopFocus();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }

  // ── Git write actions (proxy the CLI via IPC, then refresh status) ──

  private refreshAfterAction(sessionId: string): void {
    this.awaited.add(sessionId);
    this.scheduleRefresh(sessionId, 100);
  }

  /** Revert a file via git checkout, or undo a rename (`renamedFrom`, its old
   *  path). `shownDeleted`: its row said deleted, so main refuses if it no
   *  longer is. */
  async revertFile(sessionId: string, filePath: string, staged?: boolean, renamedFrom?: string, shownDeleted?: boolean, shown?: (string | undefined)[]): Promise<void> {
    // Refreshed even when it fails: a rename may be half undone, or the
    // file may have changed under the list.
    try {
      await window.groveBench.revertFile(sessionId, filePath, staged, renamedFrom, shownDeleted, shown);
    } finally {
      this.refreshAfterAction(sessionId);
    }
  }

  /** Stage a file (git add). Refreshed even when it fails: the file may have
   *  changed under the list. */
  async stageFile(sessionId: string, filePath: string): Promise<void> {
    try {
      await window.groveBench.stageFile(sessionId, filePath);
    } finally {
      this.refreshAfterAction(sessionId);
    }
  }

  /** Unstage a file (git reset HEAD) */
  async unstageFile(sessionId: string, filePath: string): Promise<void> {
    try {
      await window.groveBench.unstageFile(sessionId, filePath);
    } finally {
      this.refreshAfterAction(sessionId);
    }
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
    this.refreshAfterAction(sessionId);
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

  /** Forget a thread, its linked projects too. */
  clear(sessionId: string): void {
    const linked = [...Object.keys(this.scopeBySession), ...Object.keys(this.loadingBySession)]
      .filter((id) => parseCheckoutId(id).linkedRepo && threadOf(id) === sessionId);
    for (const id of new Set([sessionId, ...linked])) this.clearCheckout(id);
  }

  private clearCheckout(id: string): void {
    clearTimeout(this.pendingTimeout.get(id));
    this.pendingTimeout.delete(id);
    this.lastFetch.delete(id);
    this.starting.delete(id);
    this.latest.delete(id);
    // A read still out is older than this, so its answer isn't shown.
    this.shown.set(id, ++this.lastRead);
    this.detectedBases.delete(id);
    this.unseen.delete(id);
    this.suppressedSessions.delete(id);
    this.opening.delete(id);
    this.awaited.delete(id);
    const { [id]: _s, ...restStatus } = this.statusBySession;
    this.statusBySession = restStatus;
    const { [id]: _l, ...restLoading } = this.loadingBySession;
    this.loadingBySession = restLoading;
    const { [id]: _sc, ...restScope } = this.scopeBySession;
    this.scopeBySession = restScope;
  }
}

export const gitStatusStore = new GitStatusStore();
