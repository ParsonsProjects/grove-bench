import type { CheckpointDiffScope, CheckpointListItem, DiffHistoryEntry, DiffHistoryResult, FileDiffResult, FileLinesResult, GitStatusEntry, GitStatusResult } from '../../shared/types.js';
import { ipcErrorText } from '../lib/mcp-errors.js';

const THROTTLE_MS = 500;

/** Sentinel selection for the cumulative full-thread diff (all turns). */
export const FULL_THREAD_UUID = '__full_thread__';

/** Which diff to show for a selected checkpoint:
 *  'turn' = what that turn changed; 'since' = everything changed since it (rewind preview). */
export type CheckpointDiffMode = 'turn' | 'since';

const EMPTY_HISTORY: DiffHistoryResult = {
  entries: [],
  total: { filesChanged: 0, additions: 0, deletions: 0 },
};

class CheckpointStore {
  checkpointsBySession = $state<Record<string, CheckpointListItem[]>>({});
  loadingBySession = $state<Record<string, boolean>>({});
  /** Why the list, or the counts beside it, couldn't be read, until they are. */
  errorBySession = $state<Record<string, string>>({});
  selectedBySession = $state<Record<string, string | null>>({});
  /** Files changed across the selected comparison (for the review panel). */
  filesBySession = $state<Record<string, GitStatusResult | null>>({});
  diffLoadingBySession = $state<Record<string, boolean>>({});
  historyBySession = $state<Record<string, DiffHistoryResult>>({});
  diffModeBySession = $state<Record<string, CheckpointDiffMode>>({});

  private lastFetch = new Map<string, number>();
  private pendingTimeout = new Map<string, ReturnType<typeof setTimeout>>();
  /** Latest list request per session: an older, slower reply is dropped. */
  private requestSeq = new Map<string, number>();
  /** The same for the selected comparison's files. */
  private filesSeq = new Map<string, number>();

  /** The threads whose By turn is on screen, and those with only its count
   *  on screen (beside Overall). Counting what each turn changed takes git a
   *  while in a long thread, so nothing is read for the others: they are
   *  `behind`, and read once they show. */
  private shown = new Set<string>();
  private countShown = new Set<string>();
  private behind = new Set<string>();

  /** By turn is on screen until the returned function is called. Reads what
   *  it lacks. Not while a first read is out: one that started before the
   *  tab mounted (its code can take longer than the throttle) would be read
   *  twice. */
  watch(sessionId: string): () => void {
    this.shown.add(sessionId);
    if (this.behind.has(sessionId) || (!this.hasLoaded(sessionId) && !this.isLoading(sessionId))) void this.refresh(sessionId);
    return () => { this.shown.delete(sessionId); };
  }

  /** The same for how many there are. */
  watchCount(sessionId: string): () => void {
    this.countShown.add(sessionId);
    if (this.behind.has(sessionId) || !this.hasLoaded(sessionId)) void this.readCount(sessionId);
    return () => { this.countShown.delete(sessionId); };
  }

  private async readCount(sessionId: string): Promise<void> {
    // The rest of it is still to read.
    this.behind.add(sessionId);
    const seq = this.requestSeq.get(sessionId);
    try {
      const list = await window.groveBench.listCheckpoints(sessionId);
      // Not over a read of it all that began since.
      if (this.requestSeq.get(sessionId) === seq) this.checkpointsBySession = { ...this.checkpointsBySession, [sessionId]: list };
    } catch (e) {
      console.warn('Failed to count checkpoints:', e);
    }
  }

  getCheckpoints(sessionId: string): CheckpointListItem[] {
    return this.checkpointsBySession[sessionId] ?? [];
  }

  /** Whether the list has been read yet: until then an empty one means
   *  "not read", not "none". */
  hasLoaded(sessionId: string): boolean {
    return sessionId in this.checkpointsBySession;
  }

  isLoading(sessionId: string): boolean {
    return this.loadingBySession[sessionId] ?? false;
  }

  getError(sessionId: string): string | null {
    return this.errorBySession[sessionId] ?? null;
  }

  getSelected(sessionId: string): string | null {
    return this.selectedBySession[sessionId] ?? null;
  }

  getFiles(sessionId: string): GitStatusResult | null {
    return this.filesBySession[sessionId] ?? null;
  }

  /** The main-process scope for the current selection + mode. */
  getScope(sessionId: string): CheckpointDiffScope {
    if (this.getSelected(sessionId) === FULL_THREAD_UUID) return 'full';
    return this.getDiffMode(sessionId);
  }

  /** Identity of the current comparison, for the review panel's caches. */
  getSourceKey(sessionId: string): string {
    return `cp:${this.getSelected(sessionId) ?? ''}:${this.getScope(sessionId)}`;
  }

  loadFileDiff(sessionId: string, entry: GitStatusEntry): Promise<FileDiffResult> {
    const selected = this.getSelected(sessionId);
    if (!selected) return Promise.resolve({ kind: 'text', patch: '' });
    return window.groveBench.getCheckpointFileDiff(sessionId, selected, this.getScope(sessionId), entry.filePath, entry.status === 'renamed' ? entry.origPath : undefined);
  }

  loadFileLines(sessionId: string, entry: GitStatusEntry): Promise<FileLinesResult> {
    const selected = this.getSelected(sessionId);
    if (!selected) return Promise.resolve(null);
    return window.groveBench.getCheckpointFileLines(sessionId, selected, this.getScope(sessionId), entry.filePath);
  }

  isDiffLoading(sessionId: string): boolean {
    return this.diffLoadingBySession[sessionId] ?? false;
  }

  getHistory(sessionId: string): DiffHistoryResult {
    return this.historyBySession[sessionId] ?? EMPTY_HISTORY;
  }

  getHistoryEntry(sessionId: string, uuid: string): DiffHistoryEntry | undefined {
    return this.getHistory(sessionId).entries.find(e => e.uuid === uuid);
  }

  getDiffMode(sessionId: string): CheckpointDiffMode {
    return this.diffModeBySession[sessionId] ?? 'turn';
  }

  /** Read it all again: the list, its counts and the selected comparison's
   *  files. What's on screen stays until the new is in. Soon after the last
   *  read, it waits for the end of the throttle. */
  async refresh(sessionId: string): Promise<void> {
    const now = Date.now();
    const wait = (this.lastFetch.get(sessionId) ?? 0) + THROTTLE_MS - now;
    if (wait > 0) {
      if (!this.pendingTimeout.has(sessionId)) this.runLater(sessionId, () => this.reload(sessionId), wait);
      return;
    }

    this.lastFetch.set(sessionId, now);
    this.behind.delete(sessionId);
    await Promise.all([this.readList(sessionId), this.loadFiles(sessionId)]);
  }

  private async readList(sessionId: string): Promise<void> {
    const seq = (this.requestSeq.get(sessionId) ?? 0) + 1;
    this.requestSeq.set(sessionId, seq);
    this.loadingBySession = { ...this.loadingBySession, [sessionId]: true };

    try {
      const [result, history] = await Promise.all([
        window.groveBench.listCheckpoints(sessionId),
        window.groveBench.getDiffHistory(sessionId).catch((e: unknown) => ({ failed: e })),
      ]);
      if (this.requestSeq.get(sessionId) !== seq) return;
      this.checkpointsBySession = { ...this.checkpointsBySession, [sessionId]: result };
      // The list still stands, with the counts read last.
      if ('failed' in history) throw history.failed;
      this.historyBySession = { ...this.historyBySession, [sessionId]: history };
      if (sessionId in this.errorBySession) {
        const { [sessionId]: _fixed, ...rest } = this.errorBySession;
        this.errorBySession = rest;
      }
    } catch (e) {
      console.error('Failed to fetch checkpoints:', e);
      // The list read last stays on screen, with this said above it.
      if (this.requestSeq.get(sessionId) === seq) {
        this.errorBySession = { ...this.errorBySession, [sessionId]: ipcErrorText(e) };
      }
    } finally {
      if (this.requestSeq.get(sessionId) === seq) {
        this.loadingBySession = { ...this.loadingBySession, [sessionId]: false };
      }
    }
  }

  /** Refresh now, however soon after the last, in place of one scheduled
   *  (Try again, the refresh button). */
  reload(sessionId: string): Promise<void> {
    const pending = this.pendingTimeout.get(sessionId);
    if (pending) clearTimeout(pending);
    this.pendingTimeout.delete(sessionId);
    this.lastFetch.delete(sessionId);
    return this.refresh(sessionId);
  }

  /** Something changed what it shows: read it again soon, or once it's on
   *  screen. */
  scheduleRefresh(sessionId: string, delayMs = 500): void {
    this.runLater(sessionId, () => {
      if (this.shown.has(sessionId)) return this.reload(sessionId);
      if (this.countShown.has(sessionId)) return this.readCount(sessionId);
      this.behind.add(sessionId);
    }, delayMs);
  }

  private runLater(sessionId: string, run: () => Promise<void> | undefined, delayMs: number): void {
    const existing = this.pendingTimeout.get(sessionId);
    if (existing) clearTimeout(existing);

    this.pendingTimeout.set(
      sessionId,
      setTimeout(() => {
        this.pendingTimeout.delete(sessionId);
        void run();
      }, delayMs),
    );
  }

  async selectCheckpoint(sessionId: string, uuid: string): Promise<void> {
    // Another comparison: its files aren't the last one's, so the panel says
    // it's loading rather than list those under the new heading meanwhile.
    if (this.getSelected(sessionId) !== uuid) this.dropFiles(sessionId);
    this.selectedBySession = { ...this.selectedBySession, [sessionId]: uuid };
    return this.loadFiles(sessionId);
  }

  /** Select the cumulative full-thread diff (all changes across all turns). */
  async selectFullThread(sessionId: string): Promise<void> {
    return this.selectCheckpoint(sessionId, FULL_THREAD_UUID);
  }

  /** Switch between per-turn and since-checkpoint diffs, reloading the current one. */
  async setDiffMode(sessionId: string, mode: CheckpointDiffMode): Promise<void> {
    if (this.getDiffMode(sessionId) === mode) return;
    this.diffModeBySession = { ...this.diffModeBySession, [sessionId]: mode };
    const selected = this.getSelected(sessionId);
    if (selected && selected !== FULL_THREAD_UUID) {
      this.dropFiles(sessionId);
      return this.loadFiles(sessionId);
    }
  }

  /** Show what a rewind to the selected checkpoint would undo, read now: the
   *  files on screen may be from before the latest changes. */
  async showSinceNow(sessionId: string): Promise<void> {
    this.diffModeBySession = { ...this.diffModeBySession, [sessionId]: 'since' };
    this.dropFiles(sessionId);
    return this.loadFiles(sessionId);
  }

  private dropFiles(sessionId: string): void {
    if (this.filesBySession[sessionId]) this.filesBySession = { ...this.filesBySession, [sessionId]: null };
  }

  private async loadFiles(sessionId: string): Promise<void> {
    const selected = this.getSelected(sessionId);
    if (!selected) return;
    const scope = this.getScope(sessionId);
    const seq = (this.filesSeq.get(sessionId) ?? 0) + 1;
    this.filesSeq.set(sessionId, seq);
    // Stale once the selection or mode has changed, or a newer read is out.
    const current = () => this.filesSeq.get(sessionId) === seq && this.getSelected(sessionId) === selected && this.getScope(sessionId) === scope;

    this.diffLoadingBySession = { ...this.diffLoadingBySession, [sessionId]: true };

    try {
      const files = await window.groveBench.getCheckpointFiles(sessionId, selected, scope);
      if (!current()) return;
      this.filesBySession = { ...this.filesBySession, [sessionId]: files };
    } catch (e) {
      console.error('Failed to load checkpoint files:', e);
      if (current()) {
        this.filesBySession = { ...this.filesBySession, [sessionId]: { entries: [], error: ipcErrorText(e) } };
      }
    } finally {
      if (current()) {
        this.diffLoadingBySession = { ...this.diffLoadingBySession, [sessionId]: false };
      }
    }
  }

  clearSelection(sessionId: string): void {
    this.selectedBySession = { ...this.selectedBySession, [sessionId]: null };
    this.filesBySession = { ...this.filesBySession, [sessionId]: null };
    this.diffLoadingBySession = { ...this.diffLoadingBySession, [sessionId]: false };
  }

  clear(sessionId: string): void {
    const timeout = this.pendingTimeout.get(sessionId);
    if (timeout) clearTimeout(timeout);
    this.pendingTimeout.delete(sessionId);
    this.lastFetch.delete(sessionId);
    this.behind.delete(sessionId);
    // Bumped, not deleted: a read still in flight then sees it is stale.
    this.requestSeq.set(sessionId, (this.requestSeq.get(sessionId) ?? 0) + 1);
    const { [sessionId]: _c, ...restCheckpoints } = this.checkpointsBySession;
    this.checkpointsBySession = restCheckpoints;
    const { [sessionId]: _l, ...restLoading } = this.loadingBySession;
    this.loadingBySession = restLoading;
    const { [sessionId]: _e, ...restErrors } = this.errorBySession;
    this.errorBySession = restErrors;
    const { [sessionId]: _s, ...restSelected } = this.selectedBySession;
    this.selectedBySession = restSelected;
    const { [sessionId]: _d, ...restFiles } = this.filesBySession;
    this.filesBySession = restFiles;
    const { [sessionId]: _dl, ...restDiffLoading } = this.diffLoadingBySession;
    this.diffLoadingBySession = restDiffLoading;
    const { [sessionId]: _h, ...restHistory } = this.historyBySession;
    this.historyBySession = restHistory;
    const { [sessionId]: _m, ...restMode } = this.diffModeBySession;
    this.diffModeBySession = restMode;
  }
}

export const checkpointStore = new CheckpointStore();
