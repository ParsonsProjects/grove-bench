import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { memoryStore } from './memory.svelte.js';
import type { MemoryCompactionPreview, MemoryCompactionStatus, MemoryCompactionStep, MemoryEntry } from '../../shared/types.js';

const DAY = 86_400_000;

function entry(relativePath: string, ageDays: number | null): MemoryEntry {
  return {
    relativePath,
    title: relativePath.split('/').pop()!.replace('.md', ''),
    updatedAt: ageDays === null ? '' : new Date(Date.now() - ageDays * DAY).toISOString(),
    folder: relativePath.split('/')[0],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  memoryStore.files = [];
  memoryStore.archived = [];
  memoryStore.selectedFile = null;
  memoryStore.activeRepo = '/repo';
  memoryStore.error = null;
  memoryStore.compactMessage = null;
  memoryStore.dismissCompaction();
  memoryStore.backupPreviewId = null;
  memoryStore.backupPreviewFiles = [];
  memoryStore.backupPreviewFile = null;
  memoryStore.panelOpen = true;
  memoryStore.toast = null;
});

describe('sessionNotesOlderThan', () => {
  it('returns only session notes past the cutoff, oldest first', () => {
    memoryStore.files = [
      entry('sessions/recent.md', 5),
      entry('sessions/old.md', 60),
      entry('sessions/ancient.md', 200),
      entry('repo/overview.md', 300), // non-session, never included
    ];

    const result = memoryStore.sessionNotesOlderThan(30);

    expect(result.map(n => n.relativePath)).toEqual(['sessions/ancient.md', 'sessions/old.md']);
  });

  it('includes notes with unparseable timestamps, listed first', () => {
    memoryStore.files = [
      entry('sessions/old.md', 60),
      entry('sessions/undated.md', null),
    ];

    const result = memoryStore.sessionNotesOlderThan(30);

    expect(result.map(n => n.relativePath)).toEqual(['sessions/undated.md', 'sessions/old.md']);
    expect(result[0].ts).toBe(0);
  });

  it('returns an empty list when nothing is old enough', () => {
    memoryStore.files = [entry('sessions/recent.md', 2)];
    expect(memoryStore.sessionNotesOlderThan(30)).toEqual([]);
  });
});

describe('deleteFiles', () => {
  it('deletes each path, refreshes the list, and reports a message', async () => {
    const remaining = [entry('sessions/kept.md', 1)];
    mockGroveBench.memoryList.mockResolvedValueOnce(remaining);

    await memoryStore.deleteFiles(['sessions/a.md', 'sessions/b.md']);

    expect(mockGroveBench.memoryDelete).toHaveBeenCalledTimes(2);
    expect(mockGroveBench.memoryDelete).toHaveBeenCalledWith('/repo', 'sessions/a.md');
    expect(mockGroveBench.memoryDelete).toHaveBeenCalledWith('/repo', 'sessions/b.md');
    expect(memoryStore.files).toEqual(remaining);
    expect(memoryStore.compactMessage).toBe('Deleted 2 thread notes');
  });

  it('clears the selected file when it was among those deleted', async () => {
    memoryStore.selectedFile = { path: 'sessions/a.md', content: 'x' };
    await memoryStore.deleteFiles(['sessions/a.md']);
    expect(memoryStore.selectedFile).toBeNull();
  });

  it('does nothing for an empty list', async () => {
    await memoryStore.deleteFiles([]);
    expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    expect(mockGroveBench.memoryList).not.toHaveBeenCalled();
  });

  it('surfaces IPC errors', async () => {
    mockGroveBench.memoryDelete.mockRejectedValueOnce(new Error('disk gone'));
    await memoryStore.deleteFiles(['sessions/a.md']);
    expect(memoryStore.error).toBe('disk gone');
  });
});

/** What a confirm dialog shows, as the main process would preview it. */
const PREVIEW: MemoryCompactionPreview = {
  agentId: 'claude-work', agentName: 'Claude (work)', model: 'haiku', fileCount: 2, totalBytes: 900,
  maxGroups: 6, parallelMerges: 3, plan: { systemPrompt: 'You are planning', userMessage: 'Plan the clean-up.' },
  planDigest: 'digest-1',
};

/** Open the confirm dialog for the shown project, as Compact does. */
async function openPreview(preview: MemoryCompactionPreview = PREVIEW): Promise<void> {
  mockGroveBench.memoryCompactPreview.mockResolvedValueOnce(preview);
  await memoryStore.openCompactPreview();
}

/** Compact from the confirm dialog: open it, then press Start. */
async function confirmAndCompact(model?: string): Promise<void> {
  await openPreview();
  await memoryStore.compact(model);
}

describe('compact result and undo', () => {
  it('stores the compaction result for the summary dialog when files changed', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: true,
      filesChanged: ['repo/a.md', 'repo/b.md'],
      changes: [{ action: 'delete', path: 'repo/b.md', reason: 'merged into a' }],
      backupId: 'snap-1',
    });

    await confirmAndCompact();

    expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
    expect(memoryStore.compactionReviewOpen).toBe(true);
    expect(memoryStore.toast).toBeNull();
    expect(memoryStore.compactMessage).toBeNull();
  });

  it('offers the summary in a toast when the panel is closed, and keeps it until reviewed', async () => {
    await openPreview();
    memoryStore.panelOpen = false;
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' });

    await memoryStore.compact();
    expect(memoryStore.compactionReviewOpen).toBe(false);
    expect(memoryStore.toast).toEqual({ kind: 'success', message: 'Memory compacted for repo: 1 file changed.', review: true });

    memoryStore.reviewCompaction();
    expect(memoryStore.toast).toBeNull();
    expect(memoryStore.panelOpen).toBe(true);
    expect(memoryStore.compactionReviewOpen).toBe(true);
    await memoryStore.loadForRepo('/repo'); // the panel loads its project as it opens
    expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
  });

  it("doesn't open the summary over something being typed in the panel", async () => {
    const box = document.body.appendChild(document.createElement('textarea'));
    await openPreview();
    box.focus();
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' });

    await memoryStore.compact();
    box.remove();
    expect(memoryStore.compactionReviewOpen).toBe(false);
    expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
    expect(memoryStore.toast).toBeNull(); // the panel offers it
  });

  it('is only offered in the panel of its own project, and says which one it was', async () => {
    const box = document.body.appendChild(document.createElement('textarea'));
    await openPreview();
    mockGroveBench.memoryCompact.mockImplementationOnce(async () => {
      await memoryStore.loadForRepo('/other'); // switched while it ran
      memoryStore.panelOpen = true;
      box.focus();
      return { compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' };
    });

    await memoryStore.compact();
    box.remove();
    expect(memoryStore.compactionIsHere).toBe(false);
    expect(memoryStore.toast?.message).toBe('Memory compacted for repo: 1 file changed.');
    await memoryStore.loadForRepo('/repo');
    expect(memoryStore.compactionIsHere).toBe(true);
  });

  it('shows a message instead of the dialog when nothing was compacted', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, skippedReason: 'below threshold', filesChanged: [],
    });

    await confirmAndCompact();

    expect(memoryStore.lastCompaction).toBeNull();
    expect(memoryStore.compactMessage).toContain('below threshold');
  });

  it('shows an error, not "Nothing to compact", when the pass failed', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, error: 'compaction timed out after 300s', filesChanged: [],
    });

    await confirmAndCompact();

    expect(memoryStore.lastCompaction).toBeNull();
    expect(memoryStore.compactMessage).toBeNull();
    expect(memoryStore.error).toContain('timed out');
  });

  it('reports a cancelled pass as "Compaction cancelled", not as nothing-to-compact', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, skippedReason: 'cancelled', filesChanged: [],
    });

    await confirmAndCompact();

    expect(memoryStore.compactMessage).toBe('Compaction cancelled');
    expect(memoryStore.error).toBeNull();
  });

  it('routes skip and failure feedback to a toast when the panel is closed', async () => {
    // Started from the dialog, then the panel closed while it ran.
    await openPreview();
    memoryStore.panelOpen = false;

    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, skippedReason: 'below threshold', filesChanged: [],
    });
    await memoryStore.compact();
    expect(memoryStore.compactMessage).toBeNull();
    expect(memoryStore.toast?.kind).toBe('info');
    expect(memoryStore.toast?.message).toContain('below threshold');

    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, error: 'compaction timed out after 300s', filesChanged: [],
    });
    memoryStore.panelOpen = true;
    await openPreview();
    memoryStore.panelOpen = false;
    await memoryStore.compact();
    expect(memoryStore.error).toBeNull();
    expect(memoryStore.toast?.kind).toBe('error');
    expect(memoryStore.toast?.message).toContain('timed out');
  });

  it('cancelCompact forwards to the main process while a pass is running', async () => {
    memoryStore.compacting = true;
    memoryStore.compactingRepo = '/repo';
    await memoryStore.cancelCompact();
    expect(mockGroveBench.memoryCompactCancel).toHaveBeenCalledWith('/repo');
    memoryStore.compacting = false;
    memoryStore.compactingRepo = null;
  });

  describe('after switching project mid-compaction', () => {
    async function startOnA() {
      let finish!: (status: MemoryCompactionStatus) => void;
      mockGroveBench.memoryCompact.mockReturnValueOnce(new Promise<MemoryCompactionStatus>((r) => { finish = r; }));
      memoryStore.activeRepo = '/repo-a';
      await openPreview();
      const running = memoryStore.compact();
      memoryStore.activeRepo = '/repo-b'; // the panel now shows another project
      memoryStore.files = [entry('repo/b.md', 1)];
      return { running, finish };
    }

    it('cancels the project the compaction is running on', async () => {
      const { running, finish } = await startOnA();
      await memoryStore.cancelCompact();
      expect(mockGroveBench.memoryCompactCancel).toHaveBeenCalledWith('/repo-a');
      finish({ compacted: false, skippedReason: 'cancelled', filesChanged: [] });
      await running;
    });

    it('shows its progress only for that project', async () => {
      const { running, finish } = await startOnA();
      (memoryStore as any).handleCompactionEvent({ kind: 'stage', repoPath: '/repo-a', stage: 'planning' });
      expect(memoryStore.compactStage).toBe('planning');
      expect(memoryStore.compactingRepo).toBe('/repo-a');
      finish({ compacted: false, skippedReason: 'nothing to merge or describe', filesChanged: [] });
      await running;
      expect(memoryStore.compactingRepo).toBeNull();
    });

    it('undoes it in its own project and leaves the shown list alone', async () => {
      const { running, finish } = await startOnA();
      finish({ compacted: true, backupId: 'bk-a', filesChanged: ['repo/a.md'] });
      await running;
      expect(mockGroveBench.memoryList).not.toHaveBeenCalled();
      expect(memoryStore.files.map((f) => f.relativePath)).toEqual(['repo/b.md']);

      mockGroveBench.memoryRestoreBackup.mockResolvedValueOnce({ restored: true, filesChanged: ['repo/a.md'] });
      await memoryStore.undoCompaction();
      expect(mockGroveBench.memoryRestoreBackup).toHaveBeenCalledWith('/repo-a', 'bk-a');
      expect(mockGroveBench.memoryList).not.toHaveBeenCalled();
    });
  });

  it('cancelCompact is a no-op when nothing is running', async () => {
    memoryStore.compacting = false;
    await memoryStore.cancelCompact();
    expect(mockGroveBench.memoryCompactCancel).not.toHaveBeenCalled();
  });

  it('tracks compaction stages and merge progress for the project being compacted', () => {
    memoryStore.compactingRepo = '/repo';
    (memoryStore as any).handleCompactionEvent({ kind: 'stage', repoPath: '/repo', stage: 'planning' });
    expect(memoryStore.compactStage).toBe('planning');
    expect(memoryStore.compactProgress).toBeNull();

    (memoryStore as any).handleCompactionEvent({ kind: 'stage', repoPath: '/repo', stage: 'merging', done: 2, total: 5 });
    expect(memoryStore.compactStage).toBe('merging');
    expect(memoryStore.compactProgress).toEqual({ done: 2, total: 5 });
    memoryStore.compactStage = null;
    memoryStore.compactProgress = null;

    // Stage events for a different repo are ignored
    (memoryStore as any).handleCompactionEvent({ kind: 'stage', repoPath: '/other', stage: 'merging', done: 1, total: 1 });
    expect(memoryStore.compactStage).toBeNull();
    memoryStore.compactingRepo = null;
  });

  describe('steps', () => {
    const step = (index: number, state: MemoryCompactionStep['state'], extra: Partial<MemoryCompactionStep> = {}): MemoryCompactionStep => ({
      index, label: index === 0 ? 'Planning' : `Merge ${index}`, state, model: 'haiku',
      systemPrompt: `prompt ${index}`, userMessage: 'JSON only', startedAt: 1000, inputBytes: 100, ...extra,
    });

    afterEach(() => {
      memoryStore.compactingRepo = null;
      memoryStore.compactSteps = [];
      memoryStore.compactStepsRepo = null;
    });

    it('lists each model call in order, replacing a step when it ends', () => {
      memoryStore.compactingRepo = '/repo';
      const event = (s: MemoryCompactionStep, repoPath = '/repo') =>
        (memoryStore as any).handleCompactionEvent({ kind: 'step', repoPath, step: s });

      event(step(0, 'running'));
      event(step(0, 'done', { durationMs: 4000, startupMs: 900 }));
      event(step(2, 'running'));
      event(step(1, 'running'));
      event(step(1, 'rejected', { detail: 'repo/a.md changed during the step' }));
      event(step(3, 'running'), '/other');

      expect(memoryStore.compactSteps.map((s) => [s.index, s.state])).toEqual([[0, 'done'], [1, 'rejected'], [2, 'running']]);
      expect(memoryStore.compactSteps[0].startupMs).toBe(900);
    });

    it('starts a run with no steps, kept for its project after it ends', async () => {
      memoryStore.activeRepo = '/repo';
      memoryStore.compactSteps = [step(0, 'done')];
      memoryStore.compactStepsRepo = '/old';
      let finish!: (s: MemoryCompactionStatus) => void;
      mockGroveBench.memoryCompact.mockReturnValueOnce(new Promise<MemoryCompactionStatus>((r) => { finish = r; }));
      await openPreview();

      const running = memoryStore.compact();
      expect(memoryStore.compactSteps).toEqual([]);
      expect(memoryStore.compactStepsRepo).toBe('/repo');
      (memoryStore as any).handleCompactionEvent({ kind: 'step', repoPath: '/repo', step: step(0, 'done') });
      finish({ compacted: false, skippedReason: 'nothing to merge or describe', filesChanged: [] });
      await running;

      expect(memoryStore.compactSteps).toHaveLength(1);
      expect(memoryStore.compactStepsRepo).toBe('/repo');
    });
  });

  describe('confirm dialog', () => {
    const preview = PREVIEW;

    afterEach(() => memoryStore.closeCompactPreview());

    it('loads what the run would use without starting it', async () => {
      memoryStore.activeRepo = '/repo';
      mockGroveBench.memoryCompactPreview.mockResolvedValueOnce(preview);

      await memoryStore.openCompactPreview();

      expect(mockGroveBench.memoryCompactPreview).toHaveBeenCalledWith('/repo');
      expect(memoryStore.compactPreview).toEqual(preview);
      expect(mockGroveBench.memoryCompact).not.toHaveBeenCalled();
    });

    it('drops a preview for a project the panel has left', async () => {
      memoryStore.activeRepo = '/repo-a';
      let answer!: (p: MemoryCompactionPreview) => void;
      mockGroveBench.memoryCompactPreview.mockReturnValueOnce(new Promise<MemoryCompactionPreview>((r) => { answer = r; }));

      const opening = memoryStore.openCompactPreview();
      memoryStore.activeRepo = '/repo-b';
      answer(preview);
      await opening;

      expect(memoryStore.compactPreview).toBeNull();
    });

    it('runs on the agent it showed, with the model picked for this run', async () => {
      memoryStore.activeRepo = '/repo';
      mockGroveBench.memoryCompactPreview.mockResolvedValueOnce(preview);
      await memoryStore.openCompactPreview();

      await memoryStore.compact('claude-sonnet-4-5');

      expect(mockGroveBench.memoryCompact).toHaveBeenCalledWith('/repo', { agentId: 'claude-work', planDigest: 'digest-1', model: 'claude-sonnet-4-5' });
      expect(memoryStore.compactPreview).toBeNull();
    });

    it("sends no model when Default is kept, so the run uses the preview's", async () => {
      memoryStore.activeRepo = '/repo';
      mockGroveBench.memoryCompactPreview.mockResolvedValueOnce(preview);
      await memoryStore.openCompactPreview();

      await memoryStore.compact();

      expect(mockGroveBench.memoryCompact).toHaveBeenCalledWith('/repo', { agentId: 'claude-work', planDigest: 'digest-1' });
    });

    it('runs nothing without the dialog', async () => {
      await memoryStore.compact();
      expect(mockGroveBench.memoryCompact).not.toHaveBeenCalled();
    });

    it('drops a preview that arrives after the panel closed', async () => {
      let answer!: (p: MemoryCompactionPreview) => void;
      mockGroveBench.memoryCompactPreview.mockReturnValueOnce(new Promise<MemoryCompactionPreview>((r) => { answer = r; }));

      const opening = memoryStore.openCompactPreview();
      memoryStore.panelOpen = false;
      answer(preview);
      await opening;

      expect(memoryStore.compactPreview).toBeNull();
    });

    it('opens again on the new prompt when memory changed after it opened', async () => {
      await openPreview();
      mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: false, previewOutdated: true, skippedReason: 'memory changed since the preview', filesChanged: [] });
      const fresh = { ...preview, plan: { systemPrompt: 'You are planning NEW', userMessage: 'Plan the clean-up.' }, planDigest: 'digest-2' };
      mockGroveBench.memoryCompactPreview.mockResolvedValueOnce(fresh);

      await memoryStore.compact();

      expect(memoryStore.compactPreview).toEqual(fresh);
      expect(memoryStore.compactPreviewChanged).toBe(true);
      expect(memoryStore.compactMessage).toBeNull();
      expect(memoryStore.compacting).toBe(false);
    });
  });

  it('undoCompaction restores the recorded snapshot and clears the result', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1',
    });
    await confirmAndCompact();
    mockGroveBench.memoryRestoreBackup.mockResolvedValueOnce({ restored: true, filesChanged: ['repo/a.md'] });

    await memoryStore.undoCompaction();

    expect(mockGroveBench.memoryRestoreBackup).toHaveBeenCalledWith('/repo', 'snap-1');
    expect(memoryStore.lastCompaction).toBeNull();
    expect(memoryStore.compactMessage).toBe('Compaction undone');
  });

  it('undoCompaction is a no-op without a backupId', async () => {
    memoryStore.lastCompaction = { compacted: true, filesChanged: [] };
    await memoryStore.undoCompaction();
    expect(mockGroveBench.memoryRestoreBackup).not.toHaveBeenCalled();
  });
});

describe('backup preview', () => {
  it('loads a snapshot file list and toggles off on second call', async () => {
    mockGroveBench.memoryBackupPreview.mockResolvedValue([{ path: 'repo/a.md', bytes: 100 }]);

    await memoryStore.previewBackup('snap-1');
    expect(memoryStore.backupPreviewId).toBe('snap-1');
    expect(memoryStore.backupPreviewFiles).toHaveLength(1);

    await memoryStore.previewBackup('snap-1');
    expect(memoryStore.backupPreviewId).toBeNull();
    expect(memoryStore.backupPreviewFiles).toEqual([]);
  });

  it('reads a single snapshot file for display', async () => {
    mockGroveBench.memoryReadBackupFile.mockResolvedValueOnce('archived content');
    await memoryStore.readBackupFile('snap-1', 'repo/a.md');
    expect(mockGroveBench.memoryReadBackupFile).toHaveBeenCalledWith('/repo', 'snap-1', 'repo/a.md');
    expect(memoryStore.backupPreviewFile).toEqual({ path: 'repo/a.md', content: 'archived content' });
  });

  it('shows a snapshot file it cannot read as unreadable', async () => {
    mockGroveBench.memoryReadBackupFile.mockResolvedValueOnce(null);
    await memoryStore.readBackupFile('snap-1', 'repo/a.md');
    expect(memoryStore.backupPreviewFile).toEqual({ path: 'repo/a.md', content: '(unreadable)' });
  });
});

describe('archived notes', () => {
  const NOTE = {
    relativePath: '_pruned-sessions/1775001600000-sessions__a.md',
    originalPath: 'sessions/a.md',
    title: 'A',
    description: '',
    updatedAt: '',
    archivedAt: '2026-04-01T00:00:00.000Z',
  };

  it('loads with the project', async () => {
    mockGroveBench.memoryListArchived.mockResolvedValueOnce([NOTE]);
    await memoryStore.loadForRepo('/repo');
    expect(mockGroveBench.memoryListArchived).toHaveBeenCalledWith('/repo');
    expect(memoryStore.archived).toEqual([NOTE]);
  });

  it('leaves the folder empty, with no error, when the archive can\'t be listed', async () => {
    mockGroveBench.memoryListArchived.mockRejectedValueOnce(new Error('disk gone'));
    await memoryStore.loadForRepo('/repo');
    expect(memoryStore.archived).toEqual([]);
    expect(memoryStore.error).toBeNull();
  });

  it('keeps a slow answer for another project out', async () => {
    let answer!: (notes: typeof NOTE[]) => void;
    mockGroveBench.memoryListArchived.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const first = memoryStore.loadForRepo('/repo');
    memoryStore.activeRepo = '/other';
    answer([NOTE]);
    await first;
    expect(memoryStore.archived).toEqual([]);
  });

  it('reads one as an archived file', async () => {
    mockGroveBench.memoryRead.mockResolvedValueOnce('old text');
    await memoryStore.readArchivedNote(NOTE.relativePath);
    expect(memoryStore.selectedFile).toEqual({ path: NOTE.relativePath, content: 'old text', archived: true });
  });

  it('deletes one through the archive call, never the ordinary delete', async () => {
    memoryStore.archived = [NOTE];
    memoryStore.selectedFile = { path: NOTE.relativePath, content: 'x', archived: true };
    mockGroveBench.memoryListArchived.mockResolvedValueOnce([]);
    await memoryStore.deleteArchivedNote(NOTE.relativePath);
    expect(mockGroveBench.memoryDeleteArchived).toHaveBeenCalledWith('/repo', NOTE.relativePath);
    expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    expect(memoryStore.selectedFile).toBeNull();
    expect(memoryStore.archived).toEqual([]);
  });

  it('says why when a delete fails, and keeps the note shown', async () => {
    memoryStore.archived = [NOTE];
    memoryStore.selectedFile = { path: NOTE.relativePath, content: 'x', archived: true };
    mockGroveBench.memoryDeleteArchived.mockRejectedValueOnce(new Error('EBUSY: resource busy or locked'));
    await memoryStore.deleteArchivedNote(NOTE.relativePath);
    expect(memoryStore.error).toContain('EBUSY');
    expect(memoryStore.selectedFile).toEqual({ path: NOTE.relativePath, content: 'x', archived: true });
    expect(memoryStore.archived).toEqual([NOTE]);
  });
});
