import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { memoryStore } from './memory.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import type { MemoryCompactionPreview, MemoryCompactionStatus, MemoryCompactionStep, MemoryEntry } from '../../shared/types.js';

const DAY = 86_400_000;

const daysAgo = (days: number | null) => (days === null ? '' : new Date(Date.now() - days * DAY).toISOString());

function entry(relativePath: string, ageDays: number | null): MemoryEntry {
  return {
    relativePath,
    title: relativePath.split('/').pop()!.replace('.md', ''),
    updatedAt: daysAgo(ageDays),
    touchedAt: daysAgo(ageDays),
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
  memoryStore.message = null;
  memoryStore.runProblem = null;
  memoryStore.dismissCompaction();
  memoryStore.backupPreviewId = null;
  memoryStore.backupPreviewFiles = [];
  memoryStore.backupPreviewFile = null;
  memoryStore.panelOpen = true;
  memoryStore.toast = null;
});

describe('notesOlderThan', () => {
  const paths = (days: number | null) => memoryStore.notesOlderThan(days).map((n) => n.path);

  it('returns only thread notes past the cutoff, oldest first', () => {
    memoryStore.files = [
      entry('sessions/recent.md', 5),
      entry('sessions/old.md', 60),
      entry('sessions/ancient.md', 200),
      entry('repo/overview.md', 300), // not a thread note, never included
    ];
    expect(paths(30)).toEqual(['sessions/ancient.md', 'sessions/old.md']);
    expect(paths(365)).toEqual([]);
  });

  it('goes by when a note was last touched, not by the date written in it', () => {
    memoryStore.files = [
      { ...entry('sessions/just-rewritten.md', 200), touchedAt: daysAgo(0) },
      { ...entry('sessions/no-date-inside.md', null), touchedAt: daysAgo(1) },
    ];
    expect(paths(30)).toEqual([]);
  });

  it('lists notes with no known date first', () => {
    memoryStore.files = [entry('sessions/old.md', 60), entry('sessions/undated.md', null)];
    expect(paths(30)).toEqual(['sessions/undated.md', 'sessions/old.md']);
    expect(memoryStore.notesOlderThan(30)[0].ts).toBe(0);
  });

  it('includes archived notes, under the path they had', () => {
    memoryStore.archived = [{
      relativePath: '_pruned-sessions/1-sessions__a.md', originalPath: 'sessions/a.md', title: 'A', description: '',
      updatedAt: daysAgo(90), archivedAt: daysAgo(60),
    }];
    expect(memoryStore.notesOlderThan(30)).toMatchObject([{ path: '_pruned-sessions/1-sessions__a.md', shownPath: 'sessions/a.md', archived: true }]);
    expect(paths(120)).toEqual([]);
  });

  it.each([null, 0, -30, NaN])('lists nothing for a cutoff of %s', (days) => {
    memoryStore.files = [entry('sessions/a.md', 1), entry('sessions/old.md', 60)];
    expect(paths(days)).toEqual([]);
  });
});

describe('deleteFiles', () => {
  const target = (path: string, archived = false) => ({ path, shownPath: path, archived });

  it('deletes each file, reads the project again, and says so', async () => {
    const remaining = [entry('sessions/kept.md', 1)];
    mockGroveBench.memoryList.mockResolvedValueOnce(remaining);

    await memoryStore.deleteFiles('/repo', [target('sessions/a.md'), target('_pruned-sessions/1-b.md', true)]);

    expect(mockGroveBench.memoryDelete.mock.calls).toEqual([['/repo', 'sessions/a.md']]);
    expect(mockGroveBench.memoryDeleteArchived.mock.calls).toEqual([['/repo', '_pruned-sessions/1-b.md']]);
    expect(memoryStore.files).toEqual(remaining);
    expect(mockGroveBench.memoryStats).toHaveBeenCalledWith('/repo');
    expect(memoryStore.message).toBe('Deleted 2 notes.');
  });

  it('clears the selected file when it was among those deleted', async () => {
    memoryStore.selectedFile = { path: 'sessions/a.md', content: 'x' };
    await memoryStore.deleteFiles('/repo', [target('sessions/a.md')]);
    expect(memoryStore.selectedFile).toBeNull();
  });

  it('carries on past a file it cannot delete, and names it', async () => {
    mockGroveBench.memoryDelete.mockRejectedValueOnce(new Error("Error invoking remote method 'memory:delete': Error: EBUSY: locked"));
    memoryStore.selectedFile = { path: 'sessions/a.md', content: 'x' };
    await memoryStore.deleteFiles('/repo', [target('sessions/a.md'), target('sessions/b.md')]);
    expect(memoryStore.error).toBe("Couldn't delete sessions/a.md (EBUSY: locked).");
    expect(memoryStore.message).toBe('Deleted 1 note.');
    expect(memoryStore.selectedFile?.path).toBe('sessions/a.md');
    expect(mockGroveBench.memoryList).toHaveBeenCalledWith('/repo');
  });

  it('says nothing was deleted when nothing was', async () => {
    mockGroveBench.memoryDelete.mockRejectedValueOnce(new Error('EBUSY'));
    await memoryStore.deleteFiles('/repo', [target('repo/a.md')]);
    expect(memoryStore.message).toBeNull();
    expect(memoryStore.error).toContain('repo/a.md (EBUSY)');
  });

  it('says what it could not delete once the panel is closed, and when it is opened again', async () => {
    memoryStore.panelOpen = false;
    mockGroveBench.memoryDelete.mockRejectedValueOnce(new Error('EBUSY: locked'));
    await memoryStore.deleteFiles('/repo', [{ path: 'sessions/a.md', shownPath: 'sessions/a.md', archived: false }]);
    expect(memoryStore.toast?.message).toBe("repo: Couldn't delete sessions/a.md (EBUSY: locked).");
    memoryStore.panelOpen = true;
    await memoryStore.loadForRepo('/repo');
    expect(memoryStore.runProblem?.text).toBe("Couldn't delete sessions/a.md (EBUSY: locked).");
  });

  it('deletes in the project it was asked for, not the one shown by now', async () => {
    memoryStore.activeRepo = '/other';
    memoryStore.selectedFile = { path: 'repo/a.md', content: 'x' };
    await memoryStore.deleteFiles('/repo', [target('repo/a.md')]);
    expect(mockGroveBench.memoryDelete).toHaveBeenCalledWith('/repo', 'repo/a.md');
    expect(memoryStore.selectedFile?.path).toBe('repo/a.md');
    expect(mockGroveBench.memoryList).not.toHaveBeenCalled();
  });
});

describe('reading and switching project', () => {
  it('drops a read that answers after the panel moved to another project', async () => {
    let answer!: (text: string) => void;
    mockGroveBench.memoryRead.mockReturnValueOnce(new Promise<string>((r) => { answer = r; }));
    const reading = memoryStore.readFile('repo/overview.md');
    await memoryStore.loadForRepo('/other');
    answer('text of /repo');
    await reading;
    expect(memoryStore.selectedFile).toBeNull();
    expect(memoryStore.loading).toBe(false);
  });

  it('never shows the last project\'s files when the next one\'s can\'t be listed', async () => {
    memoryStore.files = [entry('repo/a.md', 1)];
    mockGroveBench.memoryList.mockRejectedValueOnce(new Error('disk gone'));
    await memoryStore.loadForRepo('/other');
    expect(memoryStore.files).toEqual([]);
    expect(memoryStore.error).toContain('disk gone');
  });

  it('says a file is gone instead of opening it blank', async () => {
    memoryStore.files = [entry('repo/a.md', 1)];
    mockGroveBench.memoryRead.mockResolvedValueOnce(null);
    await memoryStore.readFile('repo/a.md');
    expect(memoryStore.selectedFile).toBeNull();
    expect(memoryStore.error).toContain("Couldn't read repo/a.md");
    expect(memoryStore.files).toEqual([]);
  });

  it('reads the meter again after a save and a delete', async () => {
    await memoryStore.writeFile('conventions/a.md', 'x', 'y');
    expect(mockGroveBench.memoryStats).toHaveBeenCalledTimes(1);
    await memoryStore.deleteFiles('/repo', [{ path: 'conventions/a.md', shownPath: 'conventions/a.md', archived: false }]);
    expect(mockGroveBench.memoryStats).toHaveBeenCalledTimes(2);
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
    expect(memoryStore.message).toBeNull();
  });

  it('offers the summary in a toast when the panel is closed, and keeps it until reviewed', async () => {
    await openPreview();
    memoryStore.panelOpen = false;
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' });

    await memoryStore.compact();
    expect(memoryStore.compactionReviewOpen).toBe(false);
    expect(memoryStore.toast).toEqual({ kind: 'success', message: 'Memory compacted for repo: 1 file changed.', repo: '/repo', review: true });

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
      compacted: false, skippedReason: 'nothing to merge or describe', filesChanged: [], archivedNotes: ['sessions/a.md'],
    });

    await confirmAndCompact();

    expect(memoryStore.lastCompaction).toBeNull();
    expect(memoryStore.message).toBe('Nothing to compact: no files overlap or lack a description. 1 old thread note was archived.');
    expect(memoryStore.runProblem).toBeNull();
  });

  it.each([
    [{ rejectedMerges: 2, skippedReason: '2 merge results were rejected' }, 'Nothing was changed: 2 merges were rejected.'],
    [{ skippedReason: 'unparseable plan' }, "Nothing was changed: the agent's plan couldn't be read."],
  ])('shows a refused result as a problem, not as nothing to compact: %o', async (status, text) => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: false, filesChanged: [], ...status });
    await confirmAndCompact();
    expect(memoryStore.message).toBeNull();
    expect(memoryStore.runProblem?.text).toContain(text);
  });

  it('keeps why a run failed when the panel is opened again, until the next run', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: false, error: 'planning timed out after 300s', filesChanged: [] });
    await confirmAndCompact();
    await memoryStore.loadForRepo('/repo');
    expect(memoryStore.runProblem).toEqual({ repo: '/repo', text: 'Compaction failed: planning timed out after 300s.' });
    await confirmAndCompact();
    expect(memoryStore.runProblem).toBeNull();
  });

  it('shows an error, not "Nothing to compact", when the pass failed', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, error: 'compaction timed out after 300s', filesChanged: [],
    });

    await confirmAndCompact();

    expect(memoryStore.lastCompaction).toBeNull();
    expect(memoryStore.message).toBeNull();
    expect(memoryStore.runProblem?.text).toContain('timed out');
  });

  it('reports a cancelled pass as "Compaction cancelled", not as nothing-to-compact', async () => {
    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, skippedReason: 'cancelled', filesChanged: [],
    });

    await confirmAndCompact();

    expect(memoryStore.message).toContain('Compaction cancelled');
    expect(memoryStore.error).toBeNull();
  });

  it('routes skip and failure feedback to a toast when the panel is closed', async () => {
    // Started from the dialog, then the panel closed while it ran.
    await openPreview();
    memoryStore.panelOpen = false;

    mockGroveBench.memoryCompact.mockResolvedValueOnce({
      compacted: false, skippedReason: 'nothing to merge or describe', filesChanged: [],
    });
    await memoryStore.compact();
    expect(memoryStore.message).toBeNull();
    expect(memoryStore.toast).toMatchObject({ kind: 'info', repo: '/repo' });
    expect(memoryStore.toast?.message).toContain('repo: Nothing to compact');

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

  it("opens the panel on the run's project to review it", async () => {
    await openPreview();
    memoryStore.panelOpen = false;
    mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' });
    await memoryStore.compact();

    sessionStore.repos = ['/other', '/repo'];
    memoryStore.reviewCompaction();
    expect(memoryStore.panelOpen).toBe(true);
    expect(memoryStore.takeRequestedRepo()).toBe('/repo');
    expect(memoryStore.takeRequestedRepo()).toBeNull();
    sessionStore.repos = [];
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

      mockGroveBench.memoryUndoCompaction.mockResolvedValueOnce({ restored: true, filesChanged: ['repo/a.md'] });
      await memoryStore.undoCompaction();
      expect(mockGroveBench.memoryUndoCompaction).toHaveBeenCalledWith('/repo-a', 'bk-a');
      expect(memoryStore.message).toContain('repo-a: Compaction undone');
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

      await memoryStore.compact('claude-sonnet-4-5');

      expect(memoryStore.compactPreviewModel).toBe('claude-sonnet-4-5');
      expect(memoryStore.compactPreview).toEqual(fresh);
      expect(memoryStore.compactPreviewChanged).toBe(true);
      expect(memoryStore.message).toBeNull();
      expect(memoryStore.compacting).toBe(false);
    });
  });

  describe('undoCompaction', () => {
    beforeEach(async () => {
      mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' });
      await confirmAndCompact();
    });

    it('undoes that run and names the files it left alone', async () => {
      mockGroveBench.memoryUndoCompaction.mockResolvedValueOnce({ restored: true, filesChanged: ['repo/a.md'], keptNewer: ['repo/b.md'] });
      await memoryStore.undoCompaction();
      expect(mockGroveBench.memoryUndoCompaction).toHaveBeenCalledWith('/repo', 'snap-1');
      expect(memoryStore.lastCompaction).toBeNull();
      expect(memoryStore.message).toBe('Compaction undone: 1 file put back. Kept as it is now, because it changed after the run: repo/b.md.');
    });

    it('says why it failed where Undo was pressed, and can be tried again', async () => {
      mockGroveBench.memoryUndoCompaction.mockResolvedValueOnce({ restored: false, error: 'Unknown backup: snap-1', filesChanged: [] });
      await memoryStore.undoCompaction();
      expect(memoryStore.undoError).toContain('Unknown backup');
      expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
    });

    it('is still offered after another run that changed nothing', async () => {
      mockGroveBench.memoryCompact.mockResolvedValueOnce({ compacted: false, filesChanged: [], skippedReason: 'cancelled' });
      await confirmAndCompact();
      expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
      expect(memoryStore.compactionReviewOpen).toBe(false);
    });

    it('is still offered after the panel loads a project again', async () => {
      await memoryStore.loadForRepo('/other');
      expect(memoryStore.lastCompaction?.backupId).toBe('snap-1');
    });
  });

  it('undoCompaction is a no-op without a backupId', async () => {
    memoryStore.lastCompaction = { compacted: true, filesChanged: [] };
    await memoryStore.undoCompaction();
    expect(mockGroveBench.memoryUndoCompaction).not.toHaveBeenCalled();
  });
});

describe('backup preview', () => {
  it('loads a snapshot file list and toggles off on second call', async () => {
    mockGroveBench.memoryBackupPreview.mockResolvedValue([{ path: 'repo/a.md', bytes: 100 }]);

    await memoryStore.previewBackup('/repo', 'snap-1');
    expect(memoryStore.backupPreviewId).toBe('snap-1');
    expect(memoryStore.backupPreviewFiles).toHaveLength(1);

    await memoryStore.previewBackup('/repo', 'snap-1');
    expect(memoryStore.backupPreviewId).toBeNull();
    expect(memoryStore.backupPreviewFiles).toEqual([]);
  });

  it('reads a single snapshot file for display', async () => {
    mockGroveBench.memoryReadBackupFile.mockResolvedValueOnce('archived content');
    await memoryStore.readBackupFile('/repo', 'snap-1', 'repo/a.md');
    expect(mockGroveBench.memoryReadBackupFile).toHaveBeenCalledWith('/repo', 'snap-1', 'repo/a.md');
    expect(memoryStore.backupPreviewFile).toEqual({ path: 'repo/a.md', content: 'archived content' });
  });

  it('shows a snapshot file it cannot read as unreadable', async () => {
    mockGroveBench.memoryReadBackupFile.mockResolvedValueOnce(null);
    await memoryStore.readBackupFile('/repo', 'snap-1', 'repo/a.md');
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
    await memoryStore.readFile(NOTE.relativePath, true);
    expect(memoryStore.selectedFile).toEqual({ path: NOTE.relativePath, content: 'old text', archived: true });
  });

  it('deletes one through the archive call, never the ordinary delete', async () => {
    memoryStore.archived = [NOTE];
    memoryStore.selectedFile = { path: NOTE.relativePath, content: 'x', archived: true };
    mockGroveBench.memoryListArchived.mockResolvedValueOnce([]);
    await memoryStore.deleteFiles('/repo', [{ path: NOTE.relativePath, shownPath: NOTE.originalPath, archived: true }]);
    expect(mockGroveBench.memoryDeleteArchived).toHaveBeenCalledWith('/repo', NOTE.relativePath);
    expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    expect(memoryStore.selectedFile).toBeNull();
    expect(memoryStore.archived).toEqual([]);
  });

  it('says why when a delete fails, and keeps the note shown', async () => {
    memoryStore.archived = [NOTE];
    memoryStore.selectedFile = { path: NOTE.relativePath, content: 'x', archived: true };
    mockGroveBench.memoryDeleteArchived.mockRejectedValueOnce(new Error('EBUSY: resource busy or locked'));
    mockGroveBench.memoryListArchived.mockResolvedValueOnce([NOTE]);
    await memoryStore.deleteFiles('/repo', [{ path: NOTE.relativePath, shownPath: NOTE.originalPath, archived: true }]);
    expect(memoryStore.error).toContain('EBUSY');
    expect(memoryStore.selectedFile).toEqual({ path: NOTE.relativePath, content: 'x', archived: true });
    expect(memoryStore.archived).toEqual([NOTE]);
  });
});

describe('answers that come late', () => {
  /** A call that answers when told to, in place of a mock's next one. */
  function later<T>() {
    let answer!: (value: T) => void;
    const promise = new Promise<T>((r) => { answer = r; });
    return { promise, answer };
  }
  const backup = (id: string) => ({ id, createdAt: '2026-08-29T09:15:02.000Z', fileCount: 1 });

  beforeEach(() => {
    memoryStore.backups = [];
    memoryStore.backupsError = null;
  });

  it("never lists one project's backups under another", async () => {
    const slow = later<ReturnType<typeof backup>[]>();
    mockGroveBench.memoryListBackups.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([backup('b')]);
    const first = memoryStore.loadBackups('/repo');
    await memoryStore.loadBackups('/other');
    slow.answer([backup('a')]);
    await first;
    expect(memoryStore.backups.map((b) => b.id)).toEqual(['b']);
  });

  it('shows the backup, and the file in it, that was asked for last', async () => {
    const slowList = later<{ path: string; bytes: number }[]>();
    mockGroveBench.memoryBackupPreview.mockReturnValueOnce(slowList.promise).mockResolvedValueOnce([{ path: 'repo/new.md', bytes: 1 }]);
    const first = memoryStore.previewBackup('/repo', 'old');
    await memoryStore.previewBackup('/repo', 'new');
    slowList.answer([{ path: 'repo/old.md', bytes: 1 }]);
    await first;
    expect(memoryStore.backupPreviewId).toBe('new');
    expect(memoryStore.backupPreviewFiles.map((f) => f.path)).toEqual(['repo/new.md']);

    const slowFile = later<string | null>();
    mockGroveBench.memoryReadBackupFile.mockReturnValueOnce(slowFile.promise);
    const read = memoryStore.readBackupFile('/repo', 'new', 'repo/new.md');
    mockGroveBench.memoryBackupPreview.mockResolvedValueOnce([]);
    await memoryStore.previewBackup('/repo', 'older');
    slowFile.answer('text of the other backup');
    await read;
    expect(memoryStore.backupPreviewFile).toBeNull();
  });

  it('restores one backup at a time', async () => {
    const slow = later<{ restored: boolean; filesChanged: string[] }>();
    mockGroveBench.memoryRestoreBackup.mockReturnValueOnce(slow.promise);
    const first = memoryStore.restoreBackup('/repo', 'a');
    expect(memoryStore.restoring).toBe(true);
    expect(await memoryStore.restoreBackup('/repo', 'a')).toBe(false);
    slow.answer({ restored: true, filesChanged: [] });
    expect(await first).toBe(true);
    expect(mockGroveBench.memoryRestoreBackup).toHaveBeenCalledTimes(1);
    expect(memoryStore.restoring).toBe(false);
  });

  it('keeps the newest list when an older one answers after it', async () => {
    const slow = later<MemoryEntry[]>();
    mockGroveBench.memoryList.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([entry('repo/new.md', 0)]);
    const first = memoryStore.loadForRepo('/repo');
    await memoryStore.loadForRepo('/repo');
    slow.answer([entry('repo/deleted.md', 1)]);
    await first;
    expect(memoryStore.files.map((f) => f.relativePath)).toEqual(['repo/new.md']);
  });

  it('leaves the file opened while another was being saved', async () => {
    const slow = later<boolean>();
    mockGroveBench.memoryWrite.mockReturnValueOnce(slow.promise);
    const save = memoryStore.writeFile('repo/a.md', 'mine', 'before');
    mockGroveBench.memoryRead.mockResolvedValueOnce('text of b');
    await memoryStore.readFile('repo/b.md');
    slow.answer(true);
    expect(await save).toBe('saved');
    expect(memoryStore.selectedFile).toEqual({ path: 'repo/b.md', content: 'text of b' });
  });

  it('names the project when the panel has moved on to another one', async () => {
    const slow = later<{ restored: boolean; filesChanged: string[]; failed: string[] }>();
    mockGroveBench.memoryRestoreBackup.mockReturnValueOnce(slow.promise);
    const restore = memoryStore.restoreBackup('/repo', 'a');
    await memoryStore.loadForRepo('/other');
    slow.answer({ restored: true, filesChanged: ['repo/a.md'], failed: ['repo/b.md'] });
    await restore;
    expect(memoryStore.message).toBe('repo: Backup restored: 1 file changed.');
    expect(memoryStore.error).toBe("repo: Couldn't restore repo/b.md.");

    await memoryStore.deleteFiles('/repo', [{ path: 'sessions/a.md', shownPath: 'sessions/a.md', archived: false }]);
    expect(memoryStore.message).toBe('repo: Deleted sessions/a.md.');
  });
});
