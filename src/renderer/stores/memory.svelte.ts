import type {
  ArchivedMemoryNote,
  MemoryEntry,
  MemoryBackupInfo,
  MemoryBackupFile,
  MemoryCompactionEvent,
  MemoryCompactionPreview,
  MemoryCompactionStage,
  MemoryCompactionStatus,
  MemoryCompactionStep,
  MemoryCompactionStepUpdate,
  MemoryStatsResult,
} from '../../shared/types.js';
import { ipcErrorText } from '../lib/mcp-errors.js';
import { store as sessionStore } from './sessions.svelte.js';
import { modalCount } from '../lib/keyboard-shortcuts.js';

export interface MemoryToast {
  kind: 'success' | 'info' | 'error';
  message: string;
  /** The project it is about, which View opens the memory panel on. */
  repo: string;
  /** Offer "Review", which opens the finished compaction's summary
   *  (memoryStore.reviewCompaction), instead of "View". Its Undo is only in
   *  that dialog, so a key meant for something else can't press it. */
  review?: boolean;
}

/** The keyboard is in something being filled in. */
function typing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea'));
}

/** A thread note in Clean up notes: one still in sessions/, or an archived one. */
export interface OldNote {
  path: string;
  title: string;
  /** Where it is, or for an archived note, where it was. */
  shownPath: string;
  archived: boolean;
  /** When it was last touched (epoch ms), or 0 when nothing says. */
  ts: number;
}

/** What a run that changed nothing says in place of main's short reasons.
 *  The rest (nothing to merge, no files) aren't problems. */
const RUN_PROBLEMS: Record<string, string> = {
  'already in progress': 'a compaction of this project is already running',
  'agent gone': "its agent isn't available any more",
  'adapter cannot generate text': "its agent can't run compaction",
  'unparseable plan': "the agent's plan couldn't be read",
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

class MemoryStore {
  files = $state<MemoryEntry[]>([]);
  /** Archived thread notes, most recently archived first: the panel's
   *  Archived folder. Read-only; Delete is the one thing they offer. */
  archived = $state<ArchivedMemoryNote[]>([]);
  /** `archived` when the file shown is an archived thread note. */
  selectedFile = $state<{ path: string; content: string; archived?: boolean } | null>(null);
  activeRepo = $state<string | null>(null);
  loading = $state(false);
  saving = $state(false);
  error = $state<string | null>(null);
  compacting = $state(false);
  /** Project the running manual compaction is for. The panel can switch
   *  projects meanwhile; cancel, progress, the result and its Undo stay
   *  with this one. */
  compactingRepo = $state<string | null>(null);
  /** What the last action in the panel came to, when it went well. */
  message = $state<string | null>(null);
  /** Why the last run failed, or was refused, and its project, or an undo,
   *  restore or delete that failed out of sight. Kept until it is dismissed
   *  or another run starts, so it's there when the panel is opened again
   *  after the toast has gone. */
  runProblem = $state<{ repo: string; text: string } | null>(null);
  backups = $state<MemoryBackupInfo[]>([]);
  backupsLoading = $state(false);
  /** A backup is being restored. Kept here, as closing the dialog doesn't stop
   *  it: opened again, it offers no second one. */
  restoring = $state(false);
  /** What went wrong in the Backups dialog, shown there: the panel's own
   *  error is behind it. */
  backupsError = $state<string | null>(null);
  /** The project whose Backups dialog is open. */
  private backupsRepo: string | null = null;
  stats = $state<MemoryStatsResult | null>(null);
  /** Result of the last manual compaction, until it is kept or undone: drives
   *  the summary dialog and its Undo. */
  lastCompaction = $state<MemoryCompactionStatus | null>(null);
  /** The summary dialog is open. It opens by itself only in the memory panel
   *  with nothing being typed; otherwise a toast and a line in the panel
   *  offer it, so it never takes keys meant for something else. */
  compactionReviewOpen = $state(false);
  /** Project lastCompaction belongs to, which its Undo restores. */
  lastCompactionRepo = $state<string | null>(null);
  undoing = $state(false);
  /** Why Undo failed, shown in the summary dialog it was pressed in. Once
   *  that is closed, the panel says it instead (runProblem). */
  undoError = $state<string | null>(null);
  /** Preview of one backup snapshot's contents, keyed to backupPreviewId. */
  backupPreviewId = $state<string | null>(null);
  backupPreviewFiles = $state<MemoryBackupFile[]>([]);
  backupPreviewFile = $state<{ path: string; content: string } | null>(null);

  /** Whether the memory panel dialog is open — global so the status bar and toasts can open it. */
  panelOpen = $state(false);
  /** The project the panel should open on, set by openPanelOn and used once. */
  private requestedRepo: string | null = null;
  /** Current stage of the running compaction pass, from main-process events. */
  compactStage = $state<MemoryCompactionStage | null>(null);
  /** How many merge steps of how many have ended, while compactStage is 'merging'. */
  compactProgress = $state<{ done: number; total: number } | null>(null);
  /** The model calls of the running or last run, with their prompts and
   *  timings, for the project in compactStepsRepo. */
  compactSteps = $state<MemoryCompactionStep[]>([]);
  compactStepsRepo = $state<string | null>(null);
  /** The clock a running compaction is read against (epoch ms), ticking
   *  every second while it runs: its elapsed time and its steps'. */
  compactNow = $state(Date.now());
  /** When the running compaction started (epoch ms). */
  private compactStartedAt = $state<number | null>(null);
  /** What the next run would use (agent, model, planning prompt), while its
   *  confirm dialog is open. */
  compactPreview = $state<MemoryCompactionPreview | null>(null);
  compactPreviewLoading = $state(false);
  /** Project compactPreview is for. */
  compactPreviewRepo = $state<string | null>(null);
  /** The model picked for the run the reopened dialog replaces. */
  compactPreviewModel = $state<string | undefined>(undefined);
  /** The dialog was reopened because memory changed after it first opened:
   *  the run sent nothing, and the prompt shown now is the new one. */
  compactPreviewChanged = $state(false);
  /** Transient notification shown by MemoryToast — survives the panel being closed. */
  toast = $state<MemoryToast | null>(null);

  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private eventsSubscribed = false;
  /** Counts file reads and project switches, so a read that answers late is
   *  dropped: its text could be another project's file of the same name. */
  private reads = 0;
  /** Counts readings of the file list, so a slow one never replaces what a
   *  later one found. */
  private refreshes = 0;
  /** Counts what the Backups dialog asked for, so only the answer to the last
   *  thing asked shows. */
  private backupReads = 0;
  /** Deletes the user asked for that are still going. */
  private deleting = 0;

  /** Seconds since the manual compaction started — the panel's "still alive" ticker. */
  get compactElapsedSeconds(): number {
    return this.compactStartedAt === null ? 0 : Math.max(0, Math.floor((this.compactNow - this.compactStartedAt) / 1000));
  }

  /** Subscribe to main-process events: compaction runs and changed memory.
   *  Call once at app startup. */
  init() {
    if (this.eventsSubscribed) return;
    this.eventsSubscribed = true;
    window.groveBench.onMemoryCompactEvent((e) => this.handleCompactionEvent(e));
    const { onMemoryChanged } = window.groveBench as { onMemoryChanged?: (cb: (repoPath: string) => void) => () => void };
    onMemoryChanged?.((repo) => void this.follow(repo));
  }

  /** The project being read again because its memory changed, and whether it
   *  has changed once more since: many changes at once are read as one. */
  private following: { repo: string; again: boolean } | null = null;

  /** An agent changed a project's memory: show it as it is now, if the panel
   *  is open on it. What is selected, being edited or said stays. */
  private async follow(repo: string) {
    // Closed, it reads everything again when it opens. A clean-up does when
    // it's done, not after each of its notes.
    if (!this.panelOpen || this.activeRepo !== repo || this.deleting > 0) return;
    if (this.following?.repo === repo) {
      this.following.again = true;
      return;
    }
    const turn = { repo, again: false };
    this.following = turn;
    do {
      turn.again = false;
      await this.refresh(repo);
      await this.rereadSelected(repo);
    } while (turn.again && this.activeRepo === repo);
    if (this.following === turn) this.following = null;
  }

  /** Show the selected file as it is now. */
  private async rereadSelected(repo: string) {
    const file = this.selectedFile;
    if (!file || this.activeRepo !== repo) return;
    const read = this.reads;
    let content: string | null;
    try {
      content = await window.groveBench.memoryRead(repo, file.path);
    } catch {
      return; // It stays as it was last read; opening it again says why.
    }
    if (read !== this.reads || this.selectedFile !== file || content === file.content) return;
    this.selectedFile = content === null ? null : { ...file, content };
    if (content === null) this.message = `${file.archived ? 'The archived note' : file.path} is gone: it was deleted or archived just now.`;
  }

  private handleCompactionEvent(e: MemoryCompactionEvent) {
    // A run is finalized by the compact() promise itself.
    if (e.kind === 'done' || e.repoPath !== this.compactingRepo) return;
    if (e.kind === 'stage') {
      this.compactStage = e.stage;
      this.compactProgress = e.done !== undefined && e.total !== undefined ? { done: e.done, total: e.total } : null;
      return;
    }
    this.compactSteps = mergeStep(this.compactSteps, e.step);
  }

  private startElapsedTimer() {
    this.compactNow = Date.now();
    this.compactStartedAt = this.compactNow;
    this.elapsedTimer = setInterval(() => { this.compactNow = Date.now(); }, 1000);
  }

  private stopElapsedTimer() {
    if (this.elapsedTimer) clearInterval(this.elapsedTimer);
    this.elapsedTimer = null;
    this.compactStartedAt = null;
    this.compactStage = null;
    this.compactProgress = null;
  }

  /** Group files by folder for tree display */
  get filesByFolder(): Record<string, MemoryEntry[]> {
    const groups: Record<string, MemoryEntry[]> = {};
    for (const file of this.files) {
      const folder = file.folder || '.';
      if (!groups[folder]) groups[folder] = [];
      groups[folder].push(file);
    }
    return groups;
  }

  get folders(): string[] {
    return Object.keys(this.filesByFolder).sort();
  }

  /**
   * Thread notes, current and archived, last touched more than `days` ago,
   * oldest first. Ones with no known date come first, at ts 0: the user
   * decides on those. None when `days` isn't a positive number, so a field
   * cleared to type a new one never means every note.
   */
  notesOlderThan(days: number | null): OldNote[] {
    if (days === null || !(days > 0)) return [];
    const cutoff = Date.now() - days * 86_400_000;
    const current = this.files
      .filter((f) => f.folder.startsWith('sessions'))
      .map((f) => ({ path: f.relativePath, title: f.title, shownPath: f.relativePath, archived: false, ts: Date.parse(f.touchedAt) || 0 }));
    const archived = this.archived
      .map((n) => ({ path: n.relativePath, title: n.title, shownPath: n.originalPath, archived: true, ts: Date.parse(n.updatedAt || n.archivedAt) || 0 }));
    return [...current, ...archived].filter((n) => n.ts < cutoff).sort((a, b) => a.ts - b.ts);
  }

  /** Open the panel on a project, instead of the one it would pick itself. */
  openPanelOn(repo: string | null) {
    this.requestedRepo = repo;
    this.panelOpen = true;
  }

  /** The project openPanelOn asked for, once. */
  takeRequestedRepo(): string | null {
    const repo = this.requestedRepo;
    this.requestedRepo = null;
    return repo !== null && sessionStore.repos.includes(repo) ? repo : null;
  }

  async loadForRepo(repoPath: string) {
    if (repoPath !== this.compactPreviewRepo) this.closeCompactPreview();
    if (repoPath !== this.activeRepo) {
      // Never another project's files, even while its own load or fail to.
      this.files = [];
      this.stats = null;
    }
    const read = ++this.reads;
    this.activeRepo = repoPath;
    this.loading = true;
    this.error = null;
    this.selectedFile = null;
    this.message = null;
    this.backups = [];
    this.archived = [];
    await this.refresh(repoPath);
    if (read === this.reads) this.loading = false;
  }

  /** Read a project's files, archive and meter again, if the panel shows it.
   *  An answer is dropped once the panel has left the project, or has asked
   *  again. */
  private async refresh(repo: string) {
    if (this.activeRepo !== repo) return;
    const turn = ++this.refreshes;
    const current = () => turn === this.refreshes && this.activeRepo === repo;
    try {
      const files = await window.groveBench.memoryList(repo);
      if (current()) this.files = files;
    } catch (e) {
      if (current()) this.error = `Couldn't list the memory files: ${ipcErrorText(e)}`;
    }
    await Promise.all([this.loadStats(repo, current), this.loadArchived(repo, current)]);
  }

  /** The Archived folder's notes. A failure leaves the folder empty rather
   *  than putting an error over the panel's own files. */
  private async loadArchived(repo: string, current: () => boolean) {
    const notes = await window.groveBench.memoryListArchived(repo).catch(() => []);
    if (current()) this.archived = notes;
  }

  private async loadStats(repo: string, current: () => boolean) {
    // The meter is only a guide, so a failure hides it without an error.
    const stats = await window.groveBench.memoryStats(repo).catch(() => null);
    if (current()) this.stats = stats;
  }

  async readFile(relativePath: string, archived = false) {
    const repo = this.activeRepo;
    if (!repo) return;
    const read = ++this.reads;
    this.loading = true;
    this.error = null;
    this.message = null;
    try {
      const content = await window.groveBench.memoryRead(repo, relativePath);
      if (read !== this.reads) return;
      if (content !== null) {
        this.selectedFile = { path: relativePath, content, ...(archived ? { archived } : {}) };
      } else {
        // An agent may have deleted it, or it was archived, since the list was read.
        this.selectedFile = null;
        this.error = `Couldn't read ${relativePath}. It may have been deleted or archived just now.`;
        await this.refresh(repo);
      }
    } catch (e) {
      if (read === this.reads) this.error = `Couldn't read ${relativePath}: ${ipcErrorText(e)}`;
    } finally {
      if (read === this.reads) this.loading = false;
    }
  }

  /** Save a file and show it. `before` is what the file must still hold
   *  (null: there must be no such file); without it, it's written over
   *  whatever is there. 'refused' when that isn't so, and 'failed', with
   *  `error` set, when it couldn't be written. */
  async writeFile(relativePath: string, content: string, before?: string | null): Promise<'saved' | 'refused' | 'failed'> {
    const repo = this.activeRepo;
    if (!repo) return 'failed';
    const read = this.reads;
    this.saving = true;
    this.error = null;
    this.message = null;
    try {
      if (!(await window.groveBench.memoryWrite(repo, relativePath, content, before))) return 'refused';
    } catch (e) {
      this.error = this.named(repo, `Couldn't save ${relativePath}: ${ipcErrorText(e)}`);
      return 'failed';
    } finally {
      this.saving = false;
    }
    // Another file opened while this one was being saved stays open.
    if (read === this.reads) {
      this.reads++;
      this.loading = false;
      this.selectedFile = { path: relativePath, content };
    }
    await this.refresh(repo);
    return 'saved';
  }

  /** What a file the user asked to delete holds now, if that isn't what they
   *  were shown; null when it is, or it's gone. */
  async changedSince(repo: string, path: string, shown: string): Promise<string | null> {
    const content = await window.groveBench.memoryRead(repo, path).catch(() => shown);
    return content === null || content === shown ? null : content;
  }

  /**
   * Delete files of `repo`: the project shown when the user was asked, which
   * the panel may have left since. An archived note is the only copy, and has
   * its own call. One that is already gone counts as deleted.
   */
  async deleteFiles(repo: string, targets: Array<Pick<OldNote, 'path' | 'shownPath' | 'archived'>>) {
    this.error = null;
    this.message = null;
    const failed: string[] = [];
    this.deleting++;
    for (const { path, shownPath, archived } of targets) {
      try {
        await (archived ? window.groveBench.memoryDeleteArchived(repo, path) : window.groveBench.memoryDelete(repo, path));
        if (this.activeRepo === repo && this.selectedFile?.path === path) this.selectedFile = null;
      } catch (e) {
        failed.push(`${shownPath} (${ipcErrorText(e)})`);
      }
    }
    this.deleting--;
    await this.refresh(repo);
    const deleted = targets.length - failed.length;
    if (deleted > 0) this.message = this.named(repo, `Deleted ${targets.length === 1 ? targets[0].shownPath : count(deleted, 'note')}.`);
    if (failed.length > 0) this.sayFailed(repo, `Couldn't delete ${failed.join(', ')}.`);
  }

  /** Show what a run would use (agent, model, planning prompt) before it
   *  starts: the Compact button's confirm dialog. */
  async openCompactPreview() {
    const repo = this.activeRepo;
    if (!repo || this.compacting || this.compactPreviewLoading) return;
    this.compactPreviewLoading = true;
    this.error = null;
    try {
      const preview = await window.groveBench.memoryCompactPreview(repo);
      // The panel may have closed or moved to another project meanwhile.
      if (this.panelOpen && this.activeRepo === repo) {
        this.compactPreview = preview;
        this.compactPreviewRepo = repo;
      }
    } catch (e) {
      if (this.activeRepo === repo) this.error = `Couldn't prepare the compaction: ${ipcErrorText(e)}`;
    } finally {
      this.compactPreviewLoading = false;
    }
  }

  closeCompactPreview() {
    this.compactPreview = null;
    this.compactPreviewRepo = null;
    this.compactPreviewChanged = false;
    this.compactPreviewModel = undefined;
  }

  /** Run what the confirm dialog shows: its project, its agent and its
   *  planning prompt, with `model` for this run only (omitted: the model it
   *  showed). Nothing runs without the dialog. */
  async compact(model?: string) {
    const preview = this.compactPreview;
    const repo = this.compactPreviewRepo;
    if (!preview?.planDigest || !repo || this.compacting) return;
    this.closeCompactPreview();
    this.compacting = true;
    this.compactingRepo = repo;
    this.error = null;
    this.message = null;
    this.runProblem = null;
    // The last run can still be undone, unless this one changes something.
    this.closeReview();
    this.toast = null;
    this.compactSteps = [];
    this.compactStepsRepo = repo;
    this.startElapsedTimer();
    let outdated = false;
    try {
      const status = await window.groveBench.memoryCompact(repo, {
        agentId: preview.agentId,
        planDigest: preview.planDigest,
        ...(model ? { model } : {}),
      });
      if (status.previewOutdated) {
        // Nothing was sent: the dialog opens again below, on the prompt
        // that would be sent now.
        outdated = true;
        this.compactSteps = [];
        this.compactStepsRepo = null;
      } else {
        this.finishRun(repo, status);
      }
      if (this.activeRepo === repo) {
        const gone = [...status.filesChanged, ...(status.archivedNotes ?? [])];
        if (this.selectedFile && gone.includes(this.selectedFile.path)) this.selectedFile = null;
        await this.refresh(repo);
      }
    } catch (e) {
      this.failRun(repo, `Compaction failed: ${ipcErrorText(e)}`);
    } finally {
      this.stopElapsedTimer();
      this.compacting = false;
      this.compactingRepo = null;
    }
    // Memory changed while the dialog was open: show it again with the new
    // prompt, which runs only once confirmed.
    if (outdated && this.panelOpen && this.activeRepo === repo) {
      await this.openCompactPreview();
      if (this.compactPreview) {
        this.compactPreviewChanged = true;
        if (this.compactPreview.agentId === preview.agentId) this.compactPreviewModel = model;
      }
    }
  }

  /** Say how a run ended: in the panel, or in a toast while it's closed. */
  private finishRun(repo: string, status: MemoryCompactionStatus) {
    const archived = status.archivedNotes?.length ?? 0;
    const also = (archived > 0 ? ` ${count(archived, 'old thread note')} ${archived === 1 ? 'was' : 'were'} archived.` : '')
      + (status.tooLarge?.length ? ` Too large to merge: ${status.tooLarge.join(', ')}.` : '');
    const reason = status.skippedReason;
    const rejected = status.rejectedMerges ?? 0;
    if (status.compacted) {
      this.lastCompaction = status;
      this.lastCompactionRepo = repo;
      this.compactionReviewOpen = this.panelOpen && !typing() && modalCount() <= 1; // the panel is one
      // The panel offers it too, but only while it shows this project.
      if (!this.compactionReviewOpen && !(this.panelOpen && this.compactionIsHere)) {
        this.toast = { kind: 'success', message: this.compactionSummary, repo, review: true };
      }
    } else if (status.error) {
      this.failRun(repo, `Compaction failed: ${status.error}${/[.!?]$/.test(status.error) ? '' : '.'}${also}`);
    } else if (reason === 'cancelled') {
      this.sayRun(repo, `Compaction cancelled. Nothing was changed.${also}`);
    } else if (rejected > 0) {
      this.failRun(repo, `Nothing was changed: ${count(rejected, 'merge')} ${rejected === 1 ? 'was' : 'were'} rejected. The model calls say why.${also}`);
    } else if (reason && RUN_PROBLEMS[reason]) {
      this.failRun(repo, `Nothing was changed: ${RUN_PROBLEMS[reason]}.${also}`);
    } else {
      this.sayRun(repo, `Nothing to compact: ${reason === 'no memory files' ? reason : 'no files overlap or lack a description'}.${also}`);
    }
  }

  private failRun(repo: string, text: string) {
    this.runProblem = { repo, text };
    if (!this.panelOpen) this.showToast(repo, 'error', text);
  }

  /** Something the user asked for failed: in the panel, or, if that has been
   *  closed since, as a failed run is. */
  private sayFailed(repo: string, text: string) {
    if (this.panelOpen) this.error = this.named(repo, text);
    else this.failRun(repo, text);
  }

  private sayRun(repo: string, text: string) {
    if (this.panelOpen) this.message = this.named(repo, text);
    else this.showToast(repo, 'info', text);
  }

  private showToast(repo: string, kind: MemoryToast['kind'], text: string) {
    this.toast = { kind, message: `${sessionStore.repoDisplayName(repo)}: ${text}`, repo };
  }

  /** `text`, opening with the project's name when the panel shows another one. */
  named(repo: string, text: string): string {
    return repo === this.activeRepo ? text : `${sessionStore.repoDisplayName(repo)}: ${text}`;
  }

  /** The last compaction was for the project the panel shows. */
  get compactionIsHere(): boolean {
    return !!this.lastCompaction && this.lastCompactionRepo === this.activeRepo;
  }

  /** What the last compaction did, in one line. */
  get compactionSummary(): string {
    const where = this.lastCompactionRepo ? ` for ${sessionStore.repoDisplayName(this.lastCompactionRepo)}` : '';
    return `Memory compacted${where}: ${count(this.lastCompaction?.filesChanged.length ?? 0, 'file')} changed.`;
  }

  /** Open the last compaction's summary, over the memory panel. */
  reviewCompaction() {
    this.toast = null;
    if (!this.lastCompaction) return;
    if (!this.panelOpen) this.openPanelOn(this.lastCompactionRepo);
    this.compactionReviewOpen = true;
  }

  /** Close the summary without deciding: the panel goes on offering it. */
  closeReview() {
    this.compactionReviewOpen = false;
    this.undoError = null;
  }

  /** Keep what the compaction did, or it has been undone: Undo goes. */
  dismissCompaction() {
    this.lastCompaction = null;
    this.closeReview();
  }

  /** Ask the main process to abort the running compaction pass. */
  async cancelCompact() {
    const repo = this.compactingRepo;
    if (!repo || !this.compacting) return;
    try {
      await window.groveBench.memoryCompactCancel(repo);
      // compact()'s pending promise resolves with the cancelled status
    } catch (e) {
      this.error = this.named(repo, `Couldn't cancel the compaction: ${ipcErrorText(e)}`);
    }
  }

  /** Put back what the last run changed. Files changed again since then are
   *  left alone, and named. */
  async undoCompaction() {
    const backupId = this.lastCompaction?.backupId;
    const repo = this.lastCompactionRepo;
    if (!repo || !backupId || this.undoing) return;
    const undone = this.lastCompaction;
    this.undoing = true;
    this.undoError = null;
    this.error = null;
    try {
      const status = await window.groveBench.memoryUndoCompaction(repo, backupId);
      if (!status.restored) {
        this.undoFailed(repo, status.error ?? 'no reason given');
        return;
      }
      // Unless another run has ended since, whose own summary is showing
      if (this.lastCompaction === undone) this.dismissCompaction();
      const kept = status.keptNewer ?? [];
      this.message = this.named(repo, `Compaction undone: ${count(status.filesChanged.length, 'file')} put back.${
        kept.length > 0 ? ` Kept as ${kept.length === 1 ? 'it is now, because it' : 'they are now, because they'} changed after the run: ${kept.join(', ')}.` : ''}`);
      if (status.failed?.length) this.sayFailed(repo, `Couldn't put back ${status.failed.join(', ')}.`);
      if (this.activeRepo === repo) {
        this.selectedFile = null;
        await this.refresh(repo);
      }
    } catch (e) {
      this.undoFailed(repo, ipcErrorText(e));
    } finally {
      this.undoing = false;
    }
  }

  /** In the summary, or in the panel once that has been closed. */
  private undoFailed(repo: string, why: string) {
    if (this.panelOpen && this.compactionReviewOpen) this.undoError = `Couldn't undo: ${why}`;
    else this.failRun(repo, `Couldn't undo the compaction: ${why}`);
  }

  async previewBackup(repo: string, backupId: string) {
    const hide = this.backupPreviewId === backupId;
    this.backupPreviewId = null;
    this.backupPreviewFiles = [];
    this.backupPreviewFile = null;
    this.backupsError = null;
    const asked = ++this.backupReads;
    if (hide) return;
    try {
      const files = await window.groveBench.memoryBackupPreview(repo, backupId);
      if (asked !== this.backupReads) return;
      this.backupPreviewFiles = files;
      this.backupPreviewId = backupId;
    } catch (e) {
      if (asked === this.backupReads) this.backupsError = `Couldn't open the backup: ${ipcErrorText(e)}`;
    }
  }

  async readBackupFile(repo: string, backupId: string, path: string) {
    const asked = ++this.backupReads;
    this.backupsError = null;
    try {
      const content = await window.groveBench.memoryReadBackupFile(repo, backupId, path);
      if (asked === this.backupReads) this.backupPreviewFile = { path, content: content ?? '(unreadable)' };
    } catch (e) {
      if (asked === this.backupReads) this.backupsError = `Couldn't read ${path}: ${ipcErrorText(e)}`;
    }
  }

  async loadBackups(repo: string) {
    const asked = ++this.backupReads;
    this.backupsRepo = repo;
    this.backups = [];
    this.backupsLoading = true;
    this.backupsError = null;
    this.backupPreviewId = null;
    this.backupPreviewFiles = [];
    this.backupPreviewFile = null;
    try {
      const backups = await window.groveBench.memoryListBackups(repo);
      if (asked === this.backupReads) this.backups = backups;
    } catch (e) {
      if (asked === this.backupReads) this.backupsError = `Couldn't list the backups: ${ipcErrorText(e)}`;
    } finally {
      if (asked === this.backupReads) this.backupsLoading = false;
    }
  }

  /** The Backups dialog is gone: what ends now is said in the panel. */
  closeBackups() {
    this.backupsRepo = null;
    this.backupReads++;
    this.backupsLoading = false;
  }

  /** In the Backups dialog, or in the panel once that has been closed. */
  private restoreFailed(repo: string, why: string) {
    const text = `Couldn't restore the backup: ${why}`;
    if (this.backupsRepo === repo) this.backupsError = text;
    else this.failRun(repo, text);
  }

  /** Whether it was restored; if not, it says why. */
  async restoreBackup(repo: string, backupId: string): Promise<boolean> {
    if (this.restoring) return false;
    this.restoring = true;
    this.backupsError = null;
    this.error = null;
    this.message = null;
    try {
      const status = await window.groveBench.memoryRestoreBackup(repo, backupId);
      if (!status.restored) {
        this.restoreFailed(repo, status.error ?? 'no reason given');
        return false;
      }
      this.message = this.named(repo, `Backup restored: ${count(status.filesChanged.length, 'file')} changed.`);
      if (status.failed?.length) this.sayFailed(repo, `Couldn't restore ${status.failed.join(', ')}.`);
      if (this.activeRepo === repo) {
        this.selectedFile = null;
        await this.refresh(repo);
      }
      return true;
    } catch (e) {
      this.restoreFailed(repo, ipcErrorText(e));
      return false;
    } finally {
      this.restoring = false;
    }
  }
}

/** The steps with one step's event in: a new step added in index order, an
 *  ended one updated, keeping the prompts it started with. */
function mergeStep(steps: MemoryCompactionStep[], update: MemoryCompactionStepUpdate): MemoryCompactionStep[] {
  const before = steps.find((s) => s.index === update.index);
  const step: MemoryCompactionStep = {
    ...update,
    systemPrompt: update.systemPrompt ?? before?.systemPrompt ?? '',
    userMessage: update.userMessage ?? before?.userMessage ?? '',
  };
  return [...steps.filter((s) => s.index !== update.index), step].sort((a, b) => a.index - b.index);
}

export const memoryStore = new MemoryStore();
