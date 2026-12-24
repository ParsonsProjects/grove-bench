import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, screen, fireEvent, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import MemoryPanel from './MemoryPanel.svelte';
import { memoryStore } from '../stores/memory.svelte.js';
import { store } from '../stores/sessions.svelte.js';

beforeEach(() => {
  vi.clearAllMocks();
  mockGroveBench.memoryList.mockResolvedValue([]);
  mockGroveBench.memoryListArchived.mockResolvedValue([]);
  store.repos = ['/repo-a', '/repo-b'];
  store.sessions = [
    { id: 'a1', branch: 'x', repoPath: '/repo-a', status: 'running' },
    { id: 'b1', branch: 'y', repoPath: '/repo-b', status: 'running' },
  ] as never;
  store.activeSessionId = 'a1';
  // As the Sidebar renders it: open={memoryStore.panelOpen}
  memoryStore.panelOpen = true;
});

afterEach(() => {
  cleanup();
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
  memoryStore.closeCompactPreview();
  memoryStore.panelOpen = false;
  memoryStore.compactSteps = [];
  memoryStore.compactStepsRepo = null;
});

describe('MemoryPanel', () => {
  it("names its project and folder pickers, whose role doesn't take a name from their text", async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    expect(await screen.findByRole('combobox', { name: 'Project' })).toHaveTextContent('repo-a');

    await fireEvent.click(screen.getByRole('button', { name: 'New memory file' }));
    expect(await screen.findByRole('combobox', { name: 'Folder' })).toBeInTheDocument();
  });

  describe('Archived folder', () => {
    const NOTE = {
      relativePath: '_pruned-sessions/1775001600000-sessions__fix-ipc.md',
      originalPath: 'sessions/fix-ipc.md',
      title: 'Fix IPC timeout',
      description: 'Preload waited forever',
      updatedAt: '2026-03-02T00:00:00.000Z',
      archivedAt: '2026-04-01T00:00:00.000Z',
    };

    it('lists archived notes, closed until opened', async () => {
      mockGroveBench.memoryListArchived.mockResolvedValue([NOTE]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      const folder = await screen.findByText('archived/ (1)');
      expect(mockGroveBench.memoryListArchived).toHaveBeenCalledWith('/repo-a');
      expect(screen.queryByRole('button', { name: 'Fix IPC timeout' })).not.toBeInTheDocument();

      await fireEvent.click(folder);
      expect(await screen.findByRole('button', { name: 'Fix IPC timeout' })).toBeInTheDocument();
    });

    it('shows an archived note read-only, and deletes it only once confirmed', async () => {
      mockGroveBench.memoryListArchived.mockResolvedValue([NOTE]);
      mockGroveBench.memoryRead.mockResolvedValueOnce('# Fix IPC timeout\nThe preload waited.');
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await fireEvent.click(await screen.findByText('archived/ (1)'));
      await fireEvent.click(await screen.findByRole('button', { name: 'Fix IPC timeout' }));

      expect(await screen.findByText(/The preload waited/)).toBeInTheDocument();
      expect(mockGroveBench.memoryRead).toHaveBeenCalledWith('/repo-a', NOTE.relativePath);
      expect(screen.getByText(/was sessions\/fix-ipc\.md/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

      await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('Delete Archived Note?')).toBeInTheDocument();
      expect(mockGroveBench.memoryDeleteArchived).not.toHaveBeenCalled();
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();

      mockGroveBench.memoryListArchived.mockResolvedValue([]);
      const dialog = screen.getByRole('dialog', { name: 'Delete Archived Note?' });
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(mockGroveBench.memoryDeleteArchived).toHaveBeenCalledWith('/repo-a', NOTE.relativePath));
      await waitFor(() => expect(screen.queryByText('archived/ (1)')).not.toBeInTheDocument());
      expect(memoryStore.selectedFile).toBeNull();
    });

    it('shows the folder when the archive is all there is', async () => {
      mockGroveBench.memoryListArchived.mockResolvedValue([NOTE]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      expect(await screen.findByText('archived/ (1)')).toBeInTheDocument();
      expect(screen.queryByText(/No memory files yet/)).not.toBeInTheDocument();
    });
  });

  it('opens on the open conversation\'s project', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenCalledWith('/repo-a'));
    expect(memoryStore.activeRepo).toBe('/repo-a');
  });

  it('keeps an open file when another conversation changes status', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(1));
    memoryStore.selectedFile = { path: 'repo/notes.md', content: 'being edited' };

    store.updateStatus('b1', 'sleeping');
    store.updateDisplayName('b1', 'Renamed');
    await new Promise((r) => setTimeout(r, 0));

    expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(1);
    expect(memoryStore.selectedFile?.content).toBe('being edited');
  });

  it('shows what Compact would run, and runs nothing until Start', async () => {
    mockGroveBench.memoryList.mockResolvedValue([
      { relativePath: 'repo/a.md', title: 'A', updatedAt: '', folder: 'repo' },
    ]);
    mockGroveBench.memoryCompactPreview.mockResolvedValueOnce({
      agentId: 'claude-code', agentName: 'Claude Agent', model: 'claude-haiku-4-5', fileCount: 1, totalBytes: 200,
      maxGroups: 6, parallelMerges: 3, plan: { systemPrompt: 'You are planning A CLEAN-UP', userMessage: 'Plan the clean-up.' },
      planDigest: 'digest-1',
    });
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    const compact = await screen.findByRole('button', { name: 'Compact' });
    await waitFor(() => expect(compact).toBeEnabled());

    await fireEvent.click(compact);

    expect(await screen.findByText('You are planning A CLEAN-UP')).toBeInTheDocument();
    expect(mockGroveBench.memoryCompactPreview).toHaveBeenCalledWith('/repo-a');
    expect(mockGroveBench.memoryCompact).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(mockGroveBench.memoryCompact).toHaveBeenCalledWith('/repo-a', { agentId: 'claude-code', planDigest: 'digest-1' }));
  });

  it("lists the last run's model calls and shows each one's prompt", async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
    memoryStore.compactStepsRepo = '/repo-a';
    memoryStore.compactSteps = [{
      index: 1, label: 'Merge 1: repo/a.md, repo/b.md', state: 'rejected', detail: 'repo/a.md changed during the step',
      model: 'claude-haiku-4-5', systemPrompt: 'You are a memory compaction assistant. MERGE PROMPT', userMessage: 'Compact the memory files above.',
      startedAt: 0, startupMs: 1500, durationMs: 31_500, inputBytes: 30 * 1024, outputBytes: 4 * 1024,
    }];

    await fireEvent.click(await screen.findByText(/Last run's model calls/));
    expect(screen.getByText('repo/a.md changed during the step')).toBeInTheDocument();
    expect(screen.getByText('agent up 1.5s · reply 30.0s · 30 KB in · 4 KB out')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Show the prompt of Merge 1: repo/a.md, repo/b.md' }));
    expect(await screen.findByText('You are a memory compaction assistant. MERGE PROMPT')).toBeInTheDocument();
  });

  it("hides another project's steps", async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
    memoryStore.compactStepsRepo = '/repo-b';
    memoryStore.compactSteps = [{
      index: 0, label: 'Planning', state: 'done', model: null, systemPrompt: '', userMessage: '', startedAt: 0, inputBytes: 10,
    }];
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText(/Last run's model calls/)).not.toBeInTheDocument();
  });

  it('follows the open conversation to another project', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(1));

    store.activeSessionId = 'b1';

    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenLastCalledWith('/repo-b'));
  });
});
