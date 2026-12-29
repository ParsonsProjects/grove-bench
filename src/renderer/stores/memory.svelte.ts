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
import { errorMessage } from '../../shared/error-message.js';
import { ipcErrorText } from '../lib/mcp-errors.js';
import { store } from './sessions.svelte.js';
import { modalCount } from '../lib/keyboard-shortcuts.js';

export interface MemoryToast {
  kind: 'success' | 'info' | 'error';
  message: string;
  /** Offer a "View" action that opens the memory panel. */
  showView?: boolean;
  /** Offer a "Review" action that opens the finished compaction's summary
   *  (memoryStore.reviewCompaction). Its Undo is only in that dialog, so a
   *  key meant for something else can't press it. */
  review?: boolean;
}

/** The keyboard is in something being filled in. */
function typing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea'));
}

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
  compactMessage = $state<string | null>(null);
  backups = $state<MemoryBackupInfo[]>([]);
  stats = $state<MemoryStatsResult | null>(null);
  /** Result of the last manual compaction, until it is kept or undone: drives
   *  the change-summary dialog and its Undo. */
  lastCompaction = $state<MemoryCompactionStatus | null>(null);
  /** The change-summary dialog is open. It opens by itself only in the memory
   *  panel with nothing being typed; otherwise a toast and a line in the
   *  panel offer it, so it never takes keys meant for something else. */
  compactionReviewOpen = $state(false);
  /** Project lastCompaction belongs to, which its Undo restores. */
  lastCompactionRepo = $state<string | null>(null);
  undoing = $state(false);
  /** Preview of one backup snapshot's contents, keyed to backupPreviewId. */
  backupPreviewId = $state<string | null>(null);
  backupPreviewFiles = $state<MemoryBackupFile[]>([]);
  backupPreviewFile = $state<{ path: string; content: string } | null>(null);

  /** Whether the memory panel dialog is open — global so the status bar and toasts can open it. */
  panelOpen = $state(false);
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
  private compactPreviewRepo: string | null = null;
  /** The dialog was reopened because memory changed after it first opened:
   *  the run sent nothing, and the prompt shown now is the new one. */
  compactPreviewChanged = $state(false);
  /** Transient notification shown by MemoryToast — survives the panel being closed. */
  toast = $state<MemoryToast | null>(null);

  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private eventsSubscribed = false;

  /** Seconds since the manual compaction started — the panel's "still alive" ticker. */
  get compactElapsedSeconds(): number {
    return this.compactStartedAt === null ? 0 : Math.max(0, Math.floor((this.compactNow - this.compactStartedAt) / 1000));
  }

  /** Subscribe to main-process compaction events. Call once at app startup. */
  init() {
    if (this.eventsSubscribed) return;
    this.eventsSubscribed = true;
    window.groveBench.onMemoryCompactEvent((e) => this.handleCompactionEvent(e));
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
   * Session notes last updated before the cutoff, oldest first.
   * Notes without a parseable updatedAt get ts=0 and are listed first as "unknown date" —
   * they are surfaced for the user to decide on, never silently excluded.
   */
  sessionNotesOlderThan(days: number): Array<MemoryEntry & { ts: number }> {
    const cutoff = Date.now() - days * 86_400_000;
    return this.files
      .filter(f => f.folder.startsWith('sessions'))
      .map(f => ({ ...f, ts: Date.parse(f.updatedAt) || 0 }))
      .filter(f => f.ts < cutoff)
      .sort((a, b) => a.ts - b.ts);
  }

  async loadForRepo(repoPath: string) {
    if (repoPath !== this.compactPreviewRepo) this.closeCompactPreview();
    this.activeRepo = repoPath;
    this.loading = true;
    this.error = null;
    this.selectedFile = null;
    this.compactMessage = null;
    this.backups = [];
    this.archived = [];
    try {
      this.files = await window.groveBench.memoryList(repoPath);
    } catch (e) {
      this.error = errorMessage(e);
    } finally {
      this.loading = false;
    }
    await Promise.all([this.loadStats(), this.loadArchived(repoPath)]);
  }

  /** The Archived folder's notes, for `repo` (the panel's project). A failure
   *  leaves the folder empty rather than putting an error over the panel's
   *  own files, and an answer for a project the panel has left is dropped. */
  async loadArchived(repo = this.activeRepo) {
    if (!repo) return;
    try {
      const notes = await window.groveBench.memoryListArchived(repo);
      if (this.activeRepo === repo) this.archived = notes;
    } catch {
      if (this.activeRepo === repo) this.archived = [];
    }
  }

  async loadStats() {
    if (!this.activeRepo) return;
    try {
      this.stats = await window.groveBench.memoryStats(this.activeRepo);
    } catch {
      this.stats = null; // meter is decorative — never surface an error for it
    }
  }

  async readFile(relativePath: string) {
    if (!this.activeRepo) return;
    this.loading = true;
    this.error = null;
    try {
      const content = await window.groveBench.memoryRead(this.activeRepo, relativePath);
      this.selectedFile = { path: relativePath, content: content ?? '' };
    } catch (e) {
      this.error = errorMessage(e);
    } finally {
      this.loading = false;
    }
  }

  /** Show an archived thread note, read-only. */
  async readArchivedNote(relativePath: string) {
    await this.readFile(relativePath);
    if (this.selectedFile?.path === relativePath) this.selectedFile = { ...this.selectedFile, archived: true };
  }

  /** Delete an archived thread note: the only copy, as backups don't hold them. */
  async deleteArchivedNote(relativePath: string) {
    const repo = this.activeRepo;
    if (!repo) return;
    this.error = null;
    try {
      await window.groveBench.memoryDeleteArchived(repo, relativePath);
      if (this.selectedFile?.path === relativePath) this.selectedFile = null;
      await this.loadArchived(repo);
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  /** Save a file and show it. `before` is what the file must still hold
   *  (null: there must be no such file); without it, it's written over
   *  whatever is there. 'refused' when that isn't so, and 'failed', with
   *  `error` set, when it couldn't be written. */
  async writeFile(relativePath: string, content: string, before?: string | null): Promise<'saved' | 'refused' | 'failed'> {
    const repo = this.activeRepo;
    if (!repo) return 'failed';
    this.saving = true;
    this.error = null;
    try {
      if (!(await window.groveBench.memoryWrite(repo, relativePath, content, before))) return 'refused';
    } catch (e) {
      this.error = `Couldn't save ${relativePath}: ${ipcErrorText(e)}`;
      return 'failed';
    } finally {
      this.saving = false;
    }
    if (this.activeRepo !== repo) return 'saved';
    this.selectedFile = { path: relativePath, content };
    try {
      this.files = await window.groveBench.memoryList(repo);
    } catch (e) {
      this.error = ipcErrorText(e);
    }
    return 'saved';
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
      this.error = errorMessage(e);
    } finally {
      this.compactPreviewLoading = false;
    }
  }

  closeCompactPreview() {
    this.compactPreview = null;
    this.compactPreviewRepo = null;
    this.compactPreviewChanged = false;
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
    this.compactMessage = null;
    this.dismissCompaction();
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
      } else if (status.compacted) {
        this.lastCompaction = status;
        this.lastCompactionRepo = repo;
        this.compactionReviewOpen = this.panelOpen && !typing() && modalCount() <= 1; // the panel is one
        // The panel offers it too, but only while it shows this project.
        if (!this.compactionReviewOpen && !(this.panelOpen && this.compactionIsHere)) {
          this.toast = { kind: 'success', message: this.compactionSummary, review: true };
        }
      } else if (status.error) {
        const message = `Compaction failed: ${status.error}`;
        if (this.panelOpen) this.error = message;
        else this.toast = { kind: 'error', message };
      } else if (status.skippedReason === 'cancelled') {
        if (this.panelOpen) this.compactMessage = 'Compaction cancelled';
        else this.toast = { kind: 'info', message: 'Compaction cancelled' };
      } else {
        const message = `Nothing to compact${status.skippedReason ? ` (${status.skippedReason})` : ''}`;
        if (this.panelOpen) this.compactMessage = message;
        else this.toast = { kind: 'info', message };
      }
      // Refresh the view only if it still shows this project.
      if (this.activeRepo === repo) {
        this.selectedFile = null;
        this.files = await window.groveBench.memoryList(repo);
        await Promise.all([this.loadStats(), this.loadArchived(repo)]);
      }
    } catch (e) {
      if (this.panelOpen) this.error = errorMessage(e);
      else this.toast = { kind: 'error', message: errorMessage(e) };
    } finally {
      this.stopElapsedTimer();
      this.compacting = false;
      this.compactingRepo = null;
    }
    // Memory changed while the dialog was open: show it again with the new
    // prompt, which runs only once confirmed.
    if (outdated && this.panelOpen && this.activeRepo === repo) {
      await this.openCompactPreview();
      if (this.compactPreview) this.compactPreviewChanged = true;
    }
  }

  /** The name of the project the last compaction was for. */
  get compactionProject(): string {
    return this.lastCompactionRepo ? store.repoDisplayName(this.lastCompactionRepo) : '';
  }

  /** The last compaction was for the project the panel shows. */
  get compactionIsHere(): boolean {
    return !!this.lastCompaction && this.lastCompactionRepo === this.activeRepo;
  }

  /** What the last compaction did, in one line. */
  get compactionSummary(): string {
    const count = this.lastCompaction?.filesChanged.length ?? 0;
    const where = this.compactionProject ? ` for ${this.compactionProject}` : '';
    return `Memory compacted${where}: ${count} ${count === 1 ? 'file' : 'files'} changed.`;
  }

  /** Open the last compaction's summary, over the memory panel. */
  reviewCompaction() {
    this.toast = null;
    if (!this.lastCompaction) return;
    this.panelOpen = true;
    this.compactionReviewOpen = true;
  }

  /** Close the summary and keep what the compaction did. */
  dismissCompaction() {
    this.lastCompaction = null;
    this.compactionReviewOpen = false;
  }

  /** Ask the main process to abort the running compaction pass. */
  async cancelCompact() {
    const repo = this.compactingRepo;
    if (!repo || !this.compacting) return;
    try {
      await window.groveBench.memoryCompactCancel(repo);
      // compact()'s pending promise resolves with the cancelled status
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  /** Roll back the last manual compaction via its pre-apply snapshot. */
  async undoCompaction() {
    const backupId = this.lastCompaction?.backupId;
    const repo = this.lastCompactionRepo;
    if (!repo || !backupId || this.undoing) return;
    this.undoing = true;
    this.error = null;
    try {
      const status = await window.groveBench.memoryRestoreBackup(repo, backupId);
      if (status.restored) {
        const where = this.activeRepo === repo ? '' : ` for ${this.compactionProject}`;
        this.dismissCompaction();
        this.compactMessage = `Compaction undone${where}`;
        if (this.activeRepo === repo) {
          this.selectedFile = null;
          this.files = await window.groveBench.memoryList(repo);
          await this.loadStats();
        }
      } else {
        this.error = status.error ?? 'Undo failed';
      }
    } catch (e) {
      this.error = errorMessage(e);
    } finally {
      this.undoing = false;
    }
  }

  async previewBackup(backupId: string) {
    if (!this.activeRepo) return;
    if (this.backupPreviewId === backupId) {
      // Toggle off
      this.backupPreviewId = null;
      this.backupPreviewFiles = [];
      this.backupPreviewFile = null;
      return;
    }
    this.error = null;
    try {
      this.backupPreviewFiles = await window.groveBench.memoryBackupPreview(this.activeRepo, backupId);
      this.backupPreviewId = backupId;
      this.backupPreviewFile = null;
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  async readBackupFile(backupId: string, path: string) {
    if (!this.activeRepo) return;
    try {
      const content = await window.groveBench.memoryReadBackupFile(this.activeRepo, backupId, path);
      this.backupPreviewFile = { path, content: content ?? '(unreadable)' };
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  async loadBackups() {
    if (!this.activeRepo) return;
    this.error = null;
    this.backupPreviewId = null;
    this.backupPreviewFiles = [];
    this.backupPreviewFile = null;
    try {
      this.backups = await window.groveBench.memoryListBackups(this.activeRepo);
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  async restoreBackup(backupId: string) {
    if (!this.activeRepo) return;
    this.error = null;
    this.compactMessage = null;
    try {
      const status = await window.groveBench.memoryRestoreBackup(this.activeRepo, backupId);
      if (status.restored) {
        this.compactMessage = `Restored ${status.filesChanged.length} files from backup`;
        this.selectedFile = null;
        this.files = await window.groveBench.memoryList(this.activeRepo);
        this.backups = await window.groveBench.memoryListBackups(this.activeRepo);
        await this.loadStats();
      } else {
        this.error = status.error ?? 'Restore failed';
      }
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  async deleteFile(relativePath: string) {
    if (!this.activeRepo) return;
    this.error = null;
    try {
      await window.groveBench.memoryDelete(this.activeRepo, relativePath);
      if (this.selectedFile?.path === relativePath) {
        this.selectedFile = null;
      }
      this.files = await window.groveBench.memoryList(this.activeRepo);
    } catch (e) {
      this.error = errorMessage(e);
    }
  }

  async deleteFiles(relativePaths: string[]) {
    if (!this.activeRepo || relativePaths.length === 0) return;
    this.error = null;
    this.compactMessage = null;
    try {
      for (const p of relativePaths) {
        await window.groveBench.memoryDelete(this.activeRepo, p);
      }
      if (this.selectedFile && relativePaths.includes(this.selectedFile.path)) {
        this.selectedFile = null;
      }
      this.files = await window.groveBench.memoryList(this.activeRepo);
      this.compactMessage = `Deleted ${relativePaths.length} thread ${relativePaths.length === 1 ? 'note' : 'notes'}`;
      await this.loadStats();
    } catch (e) {
      this.error = errorMessage(e);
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
