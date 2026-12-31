import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, screen, fireEvent, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { tick } from 'svelte';
import MemoryPanel from './MemoryPanel.svelte';
import { memoryStore } from '../stores/memory.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import type { ArchivedMemoryNote, MemoryCompactionStatus } from '../../shared/types.js';

beforeEach(() => {
  vi.clearAllMocks();
  mockGroveBench.memoryList.mockResolvedValue([]);
  mockGroveBench.memoryListArchived.mockResolvedValue([]);
  mockGroveBench.memoryRead.mockReset().mockResolvedValue(null);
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
  memoryStore.dismissCompaction();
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

  it('says beside a convention when a change to it reaches open threads', async () => {
    const entry = (relativePath: string) => ({ relativePath, title: relativePath, folder: relativePath.split('/')[0], updatedAt: '', touchedAt: '' });
    mockGroveBench.memoryList.mockResolvedValue([entry('conventions/css.md'), entry('repo/overview.md')]);
    mockGroveBench.memoryRead.mockImplementation((_repo: string, path: string) => Promise.resolve(`text of ${path}`));
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    const open = async (path: string) => {
      await fireEvent.click(await waitFor(() => {
        const row = document.querySelector(`[data-path="${path}"]`);
        if (!row) throw new Error(`${path} isn't listed yet`);
        return row;
      }));
      await screen.findByText(`text of ${path}`);
    };
    const note = /A thread that is open gets a change with its next message after a \/clear/;

    await open('repo/overview.md');
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    await open('conventions/css.md');
    expect(screen.getByText(note)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('textbox', { name: 'Edit conventions/css.md' })).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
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
      expect(screen.queryByRole('button', { name: 'Fix IPC timeout sessions/fix-ipc.md' })).not.toBeInTheDocument();

      await fireEvent.click(folder);
      expect(await screen.findByRole('button', { name: 'Fix IPC timeout sessions/fix-ipc.md' })).toBeInTheDocument();
    });

    it('shows an archived note read-only, and deletes it only once confirmed', async () => {
      mockGroveBench.memoryListArchived.mockResolvedValue([NOTE]);
      mockGroveBench.memoryRead.mockResolvedValueOnce('# Fix IPC timeout\nThe preload waited.');
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await fireEvent.click(await screen.findByText('archived/ (1)'));
      await fireEvent.click(await screen.findByRole('button', { name: 'Fix IPC timeout sessions/fix-ipc.md' }));

      expect(await screen.findByText(/The preload waited/)).toBeInTheDocument();
      expect(mockGroveBench.memoryRead).toHaveBeenCalledWith('/repo-a', NOTE.relativePath);
      expect(screen.getByText(/Read-only/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

      await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('Delete archived note?')).toBeInTheDocument();
      expect(mockGroveBench.memoryDeleteArchived).not.toHaveBeenCalled();
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();

      mockGroveBench.memoryListArchived.mockResolvedValue([]);
      const dialog = screen.getByRole('dialog', { name: 'Delete archived note?' });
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
      { relativePath: 'repo/a.md', title: 'A', updatedAt: '', touchedAt: '', folder: 'repo' },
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

    await fireEvent.click(screen.getByRole('button', { name: 'Start compacting' }));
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

  it('starts a finished compaction\'s summary on Keep changes, not Undo', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
    memoryStore.lastCompaction = { compacted: true, filesChanged: ['repo/a.md'], backupId: 'snap-1' };
    // Another project's isn't this panel's to offer
    memoryStore.lastCompactionRepo = '/repo-b';
    await tick();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    memoryStore.lastCompactionRepo = '/repo-a';
    // It finished with the panel closed, or over something being typed
    await fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep changes' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    expect(screen.getByText(/^repo-a: 1 file changed/)).toBeInTheDocument();
  });

  it('follows the open conversation to another project', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(1));

    store.activeSessionId = 'b1';

    await waitFor(() => expect(mockGroveBench.memoryList).toHaveBeenLastCalledWith('/repo-b'));
  });

  describe('editing', () => {
    const FILES = ['notes', 'other'].map((n) => ({ relativePath: `repo/${n}.md`, title: n, updatedAt: '', touchedAt: '', folder: 'repo' }));

    async function startEdit(text?: string) {
      mockGroveBench.memoryList.mockResolvedValue(FILES);
      mockGroveBench.memoryRead.mockImplementation((_repo: string, path: string) => Promise.resolve(`text of ${path}`));
      const onclose = vi.fn();
      render(MemoryPanel, { open: true, onclose });
      await fireEvent.click(await screen.findByRole('button', { name: 'notes' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      if (text !== undefined) await fireEvent.input(box(), { target: { value: text } });
      return onclose;
    }
    const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Edit repo/notes.md' });
    const button = (name: string) => screen.getByRole('button', { name });

    afterEach(() => {
      mockGroveBench.memoryWrite.mockReset().mockResolvedValue(true);
      memoryStore.selectedFile = null;
      memoryStore.error = null;
    });

    it('moves the keyboard to the text on Edit, and back to Edit on Save or Cancel', async () => {
      await startEdit();
      await waitFor(() => expect(box()).toHaveFocus());
      await fireEvent.click(button('Cancel'));
      await waitFor(() => expect(button('Edit')).toHaveFocus());

      await fireEvent.click(button('Edit'));
      await fireEvent.click(button('Save'));
      await waitFor(() => expect(button('Edit')).toHaveFocus());
    });

    it('saves on Ctrl+S, but not while a question is open', async () => {
      await startEdit('mine');
      await fireEvent.keyDown(box(), { key: 's', code: 'KeyS', ctrlKey: true });
      await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
      expect(mockGroveBench.memoryWrite).toHaveBeenCalledWith('/repo-a', 'repo/notes.md', 'mine', 'text of repo/notes.md');

      await fireEvent.click(button('Edit'));
      await fireEvent.input(box(), { target: { value: 'more' } });
      await fireEvent.keyDown(box(), { key: 'Escape' });
      await screen.findByRole('alert');
      await fireEvent.keyDown(box(), { key: 's', code: 'KeyS', ctrlKey: true });
      expect(mockGroveBench.memoryWrite).toHaveBeenCalledTimes(1);
    });

    it('moves on to the next file after a delete, and back to Delete after Cancel', async () => {
      await startEdit();
      await fireEvent.click(button('Cancel'));
      const ask = async (answer: string) => {
        button('Delete').focus();
        await fireEvent.click(button('Delete'));
        const dialog = within(await screen.findByRole('dialog', { name: 'Delete memory file?' }));
        await fireEvent.click(dialog.getByRole('button', { name: answer }));
      };
      await ask('Cancel');
      await waitFor(() => expect(button('Delete')).toHaveFocus());

      mockGroveBench.memoryList.mockResolvedValue(FILES.slice(1));
      await ask('Delete');
      await waitFor(() => expect(button('other')).toHaveFocus());
    });

    it('saves against the text the edit started from', async () => {
      await startEdit('mine');
      await fireEvent.click(button('Save'));
      await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
      expect(mockGroveBench.memoryWrite).toHaveBeenCalledWith('/repo-a', 'repo/notes.md', 'mine', 'text of repo/notes.md');
      expect(screen.getByText('mine')).toBeInTheDocument();
    });

    it('keeps the edit when the save fails', async () => {
      mockGroveBench.memoryWrite.mockRejectedValue(new Error("Error invoking remote method 'memory:write': Error: EBUSY: file is locked"));
      await startEdit('mine');
      await fireEvent.click(button('Save'));
      expect(await screen.findByText("Couldn't save repo/notes.md: EBUSY: file is locked")).toBeInTheDocument();
      expect(box().value).toBe('mine');
    });

    it('asks before saving over a file that changed meanwhile', async () => {
      mockGroveBench.memoryWrite.mockResolvedValueOnce(false);
      await startEdit('mine');
      await fireEvent.click(button('Save'));
      expect(await screen.findByRole('alert')).toHaveTextContent('repo/notes.md was changed or removed while you were editing it.');
      expect(box().value).toBe('mine');
      await fireEvent.click(button('Save over it'));
      await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
      expect(mockGroveBench.memoryWrite).toHaveBeenLastCalledWith('/repo-a', 'repo/notes.md', 'mine', undefined);
    });

    it('asks before another file replaces unsaved changes', async () => {
      await startEdit('mine');
      await fireEvent.click(button('other'));
      expect(screen.getByRole('alert')).toHaveTextContent('Discard your changes to repo/notes.md?');
      expect(box().value).toBe('mine');
      await fireEvent.click(button('Discard'));
      expect(await screen.findByText('text of repo/other.md')).toBeInTheDocument();
    });

    it('asks before Escape closes the panel, and a second Escape goes back to the edit', async () => {
      const onclose = await startEdit('mine');
      await fireEvent.keyDown(box(), { key: 'Escape' });
      expect(await screen.findByRole('alert')).toHaveTextContent('Discard your changes');
      await fireEvent.keyDown(box(), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(onclose).not.toHaveBeenCalled();
      expect(box().value).toBe('mine');

      await fireEvent.keyDown(box(), { key: 'Escape' });
      await fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
      expect(onclose).toHaveBeenCalledTimes(1);
    });

    it('asks nothing when nothing changed', async () => {
      const onclose = await startEdit();
      await fireEvent.keyDown(box(), { key: 'Escape' });
      await waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps the edit when a compaction finishes or the open conversation changes project', async () => {
      await startEdit('mine');
      memoryStore.selectedFile = null; // as a finished compaction leaves it
      store.activeSessionId = 'b1';
      await new Promise((r) => setTimeout(r, 0));
      expect(box().value).toBe('mine');
      expect(memoryStore.activeRepo).toBe('/repo-a');
    });

    it("doesn't create a file over one with the same name", async () => {
      mockGroveBench.memoryWrite.mockResolvedValueOnce(false);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await fireEvent.click(await screen.findByRole('button', { name: 'New memory file' }));
      const name = await screen.findByRole('textbox', { name: 'File name' });
      await fireEvent.input(name, { target: { value: 'overview' } });
      await fireEvent.keyDown(name, { key: 'Enter' });
      expect(await screen.findByRole('alert')).toHaveTextContent('repo/overview.md already exists. Choose another name.');
      expect(mockGroveBench.memoryWrite).toHaveBeenCalledWith('/repo-a', 'repo/overview.md', expect.any(String), null);

      await fireEvent.input(name, { target: { value: 'overview-2' } });
      await fireEvent.keyDown(name, { key: 'Enter' });
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'File name' })).toBeNull());
      expect(memoryStore.selectedFile?.path).toBe('repo/overview-2.md');
    });
  });

  /** Files as main lists them: last touched `age` days ago. */
  const file = (relativePath: string, age: number | null = 1) => {
    const touchedAt = age === null ? '' : new Date(Date.now() - age * 86_400_000).toISOString();
    return { relativePath, title: relativePath.split('/').pop()!.replace('.md', ''), updatedAt: touchedAt, touchedAt, folder: relativePath.split('/')[0] };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const byName = (name: string | RegExp) => screen.findByRole('button', { name });

  /** Start a run that ends when told to. */
  async function startRun() {
    mockGroveBench.memoryCompactPreview.mockResolvedValueOnce({
      agentId: 'c', agentName: 'C', model: 'haiku', fileCount: 1, totalBytes: 9, maxGroups: 6, parallelMerges: 3,
      plan: { systemPrompt: 'P', userMessage: 'M' }, planDigest: 'd',
    });
    let finish!: (status: MemoryCompactionStatus) => void;
    mockGroveBench.memoryCompact.mockReturnValueOnce(new Promise<MemoryCompactionStatus>((r) => { finish = r; }));
    await memoryStore.openCompactPreview();
    const run = memoryStore.compact();
    return { finish: async (status: Partial<MemoryCompactionStatus>) => { finish({ compacted: false, filesChanged: [], ...status }); await run; await settle(); } };
  }

  afterEach(() => {
    memoryStore.dismissCompaction();
    memoryStore.runProblem = null;
    memoryStore.error = null;
    memoryStore.selectedFile = null;
  });

  it('deletes the file it asked about, even when a thread of another project opens meanwhile', async () => {
    mockGroveBench.memoryList.mockResolvedValue([file('repo/overview.md')]);
    mockGroveBench.memoryRead.mockResolvedValueOnce('text');
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await fireEvent.click(await byName('overview'));
    await fireEvent.click(await byName('Delete'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete memory file?' });
    expect(dialog).toHaveTextContent('Delete repo/overview.md from repo-a?');

    store.activeSessionId = 'b1';
    await settle();
    expect(memoryStore.activeRepo).toBe('/repo-a');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockGroveBench.memoryDelete.mock.calls).toEqual([['/repo-a', 'repo/overview.md']]));
  });

  it('puts the keyboard in the text on Edit, on Edit after Save, and on the next file after Delete', async () => {
    mockGroveBench.memoryList.mockResolvedValue([file('repo/a.md'), file('repo/b.md')]);
    mockGroveBench.memoryRead.mockResolvedValueOnce('text');
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await fireEvent.click(await byName('a'));
    expect(await byName('a')).toHaveAttribute('aria-current', 'true');
    await fireEvent.click(await byName('Edit'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Edit repo/a.md' })).toHaveFocus());
    await fireEvent.click(await byName('Save'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus());

    await fireEvent.click(await byName('Delete'));
    mockGroveBench.memoryList.mockResolvedValue([file('repo/b.md')]);
    await fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete memory file?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'b' })).toHaveFocus());
  });

  it('dates a saved edit, and saves again against what it wrote', async () => {
    mockGroveBench.memoryList.mockResolvedValue([file('repo/a.md')]);
    mockGroveBench.memoryRead.mockResolvedValueOnce('---\ntitle: "A"\nupdatedAt: "2020-01-01T00:00:00.000Z"\n---\n\nbody\n');
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await fireEvent.click(await byName('a'));
    await fireEvent.click(await byName('Edit'));
    await fireEvent.click(await byName('Save'));
    await waitFor(() => expect(mockGroveBench.memoryWrite).toHaveBeenCalledTimes(1));
    const written = memoryStore.selectedFile!.content;
    expect(written).toContain(`updatedAt: "${new Date().getUTCFullYear()}`);
    await fireEvent.click(await byName('Edit'));
    await fireEvent.click(await byName('Save'));
    await waitFor(() => expect(mockGroveBench.memoryWrite).toHaveBeenLastCalledWith('/repo-a', 'repo/a.md', expect.any(String), written));
  });

  it('refuses a file name Windows would hide', async () => {
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await fireEvent.click(await byName('New memory file'));
    const name = await screen.findByRole('textbox', { name: 'File name' });
    await fireEvent.input(name, { target: { value: 'Release: steps' } });
    await fireEvent.keyDown(name, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent("File names can't contain");
    expect(mockGroveBench.memoryWrite).not.toHaveBeenCalled();
  });

  it('keeps Cancel and the progress beside an error', async () => {
    mockGroveBench.memoryList.mockResolvedValue([file('repo/a.md')]);
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    await byName('a');
    const run = await startRun();
    mockGroveBench.memoryWrite.mockRejectedValueOnce(new Error('EBUSY'));
    await memoryStore.writeFile('repo/a.md', 'x', 'y');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save repo/a.md: EBUSY");
    await fireEvent.click(await byName('Cancel the compaction of repo-a'));
    expect(mockGroveBench.memoryCompactCancel).toHaveBeenCalledWith('/repo-a');
    await run.finish({ skippedReason: 'cancelled' });
  });

  it('names the conventions too long to be loaded in full', async () => {
    const stats = { promptBytes: 100, budgetBytes: 16_384, fileCount: 3, sessionNoteCount: 0, fullFiles: ['conventions/css.md'], unlistedFiles: [], lastCompactedAt: null };
    mockGroveBench.memoryStats
      .mockResolvedValueOnce({ ...stats, unloadedConventions: ['conventions/tests.md', 'conventions/git.md'] })
      .mockResolvedValueOnce({ ...stats, unloadedConventions: [] });
    render(MemoryPanel, { open: true, onclose: vi.fn() });
    expect(await screen.findByText('2 conventions are too long to be loaded in full')).toBeInTheDocument();
    expect(screen.getByText(/conventions\/tests\.md, conventions\/git\.md/)).toBeInTheDocument();
    await memoryStore.loadForRepo('/repo-b');
    await waitFor(() => expect(screen.queryByText(/too long to be loaded/)).toBeNull());
  });

  describe('the filter over the files', () => {
    const NOTE = {
      relativePath: '_pruned-sessions/1-sessions__spike.md', originalPath: 'sessions/spike.md', title: 'Spike', description: 'Tried worker threads',
      updatedAt: '', archivedAt: '2026-04-01T00:00:00.000Z',
    };
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-path]')].map((row) => row.dataset.path);
    const search = () => screen.findByRole('searchbox', { name: 'Filter memory files' });

    async function openPanel() {
      mockGroveBench.memoryList.mockResolvedValue([
        { ...file('architecture/ipc.md'), title: 'How the bridge works' },
        { ...file('repo/overview.md'), description: 'Worker threads and what they do' },
        file('sessions/fix.md'),
      ]);
      mockGroveBench.memoryListArchived.mockResolvedValue([NOTE]);
      const onclose = vi.fn();
      render(MemoryPanel, { open: true, onclose });
      await screen.findByText('archived/ (1)');
      return onclose;
    }

    it('finds files by name, title and description, archived ones too', async () => {
      await openPanel();
      expect(rows()).toHaveLength(3);
      await fireEvent.input(await search(), { target: { value: 'IPC' } });
      expect(rows()).toEqual(['architecture/ipc.md']);
      await fireEvent.input(await search(), { target: { value: 'bridge how' } });
      expect(rows()).toEqual(['architecture/ipc.md']);
      await fireEvent.input(await search(), { target: { value: 'threads' } });
      expect(rows()).toEqual(['repo/overview.md', NOTE.relativePath]);
      await fireEvent.input(await search(), { target: { value: 'nothing like it' } });
      expect(rows()).toEqual([]);
      expect(screen.getByText(/No file has all those words/)).toBeInTheDocument();
    });

    it('is cleared by Escape before the panel closes, and leaves the archive closed again', async () => {
      const onclose = await openPanel();
      const box = await search();
      box.focus();
      await fireEvent.input(box, { target: { value: 'threads' } });
      await fireEvent.keyDown(box, { key: 'Escape' });
      expect(onclose).not.toHaveBeenCalled();
      expect(box).toHaveValue('');
      expect(rows()).toEqual(['architecture/ipc.md', 'repo/overview.md', 'sessions/fix.md']);
      await fireEvent.keyDown(box, { key: 'Escape' });
      expect(onclose).toHaveBeenCalled();
    });
  });

  describe('while an agent changes the memory', () => {
    /** What main sends when a project's memory changed. */
    let changed: (repoPath: string) => void = () => {};
    beforeEach(() => {
      mockGroveBench.onMemoryChanged.mockImplementationOnce((cb) => { changed = cb; return () => {}; });
      // Subscribes once in the app's life, whatever ran before this
      (memoryStore as unknown as { eventsSubscribed: boolean }).eventsSubscribed = false;
      memoryStore.init();
    });

    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-path]')].map((row) => row.dataset.path);
    async function openOn(content: string) {
      mockGroveBench.memoryList.mockResolvedValue([file('repo/a.md')]);
      mockGroveBench.memoryRead.mockResolvedValueOnce(content);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await fireEvent.click(await byName('a'));
      await screen.findByText(content);
    }

    it('lists what is new and shows the open file as it is now', async () => {
      await openOn('old text');
      mockGroveBench.memoryList.mockResolvedValue([file('repo/a.md'), file('repo/new.md')]);
      mockGroveBench.memoryRead.mockResolvedValueOnce('text by an agent');
      changed('/repo-a');
      expect(await screen.findByText('text by an agent')).toBeInTheDocument();
      expect(rows()).toEqual(['repo/a.md', 'repo/new.md']);
      expect(document.querySelector('[data-path="repo/a.md"]')).toHaveAttribute('aria-current', 'true');
    });

    it('leaves an edit alone, and another project', async () => {
      await openOn('old text');
      await fireEvent.click(await byName('Edit'));
      await fireEvent.input(screen.getByRole('textbox', { name: 'Edit repo/a.md' }), { target: { value: 'mine' } });
      const lists = mockGroveBench.memoryList.mock.calls.length;
      changed('/repo-b');
      await settle();
      expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(lists);
      mockGroveBench.memoryList.mockResolvedValue([]);
      mockGroveBench.memoryRead.mockResolvedValueOnce(null);
      changed('/repo-a');
      await waitFor(() => expect(rows()).toEqual([]));
      await settle();
      expect(screen.getByRole('textbox', { name: 'Edit repo/a.md' })).toHaveValue('mine');
    });

    it('reads many changes at once as one', async () => {
      await openOn('old text');
      const lists = mockGroveBench.memoryList.mock.calls.length;
      for (let i = 0; i < 20; i++) changed('/repo-a');
      await settle();
      expect(mockGroveBench.memoryList).toHaveBeenCalledTimes(lists + 2);
    });

    it('asks again before deleting a file that is no longer what was shown', async () => {
      await openOn('old text');
      await fireEvent.click(await byName('Delete'));
      const dialog = await screen.findByRole('dialog', { name: 'Delete memory file?' });
      mockGroveBench.memoryRead.mockResolvedValueOnce('a rule worth keeping');
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(dialog).toHaveTextContent('a rule worth keeping'));
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());

      mockGroveBench.memoryRead.mockResolvedValueOnce('a rule worth keeping');
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(mockGroveBench.memoryDelete.mock.calls).toEqual([['/repo-a', 'repo/a.md']]));
    });

    it('leaves a note written to since out of a clean-up', async () => {
      mockGroveBench.memoryList.mockResolvedValue([file('sessions/old.md', 60), file('sessions/older.md', 90)]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.files).toHaveLength(2));
      await fireEvent.click(await byName('Clean up notes'));
      await fireEvent.click(await byName('Delete 2 notes'));
      mockGroveBench.memoryList.mockResolvedValue([file('sessions/old.md', 0), file('sessions/older.md', 90)]);
      changed('/repo-a');
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Delete 1 note for good?'));
      await fireEvent.click(await byName('Delete'));
      await waitFor(() => expect(mockGroveBench.memoryDelete.mock.calls).toEqual([['/repo-a', 'sessions/older.md']]));
    });
  });

  describe('Clean up notes', () => {
    const ticked = () => screen.getAllByRole('checkbox').filter((b) => b.getAttribute('aria-checked') === 'true').length;

    async function openCleanup(files: ReturnType<typeof file>[], archived: ArchivedMemoryNote[] = []) {
      mockGroveBench.memoryList.mockImplementation(() => Promise.resolve(files.map((f) => ({ ...f }))));
      mockGroveBench.memoryListArchived.mockResolvedValue(archived);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.files).toHaveLength(files.length));
      await waitFor(() => expect(memoryStore.archived).toHaveLength(archived.length));
      await fireEvent.click(await byName('Clean up notes'));
      await screen.findByRole('dialog', { name: 'Clean up thread notes' });
    }

    it('keeps a note unticked when a run ends and the files are read again', async () => {
      await openCleanup([file('sessions/keep.md', 60), file('sessions/old.md', 90)]);
      const run = await startRun();
      await byName('Delete 2 notes');
      await fireEvent.click(screen.getByRole('checkbox', { name: /keep/ }));
      await byName('Delete 1 note');
      await run.finish({ skippedReason: 'nothing to merge or describe' });
      expect(ticked()).toBe(1);

      await fireEvent.click(await byName('Delete 1 note'));
      await fireEvent.click(await byName('Delete'));
      await waitFor(() => expect(mockGroveBench.memoryDelete.mock.calls).toEqual([['/repo-a', 'sessions/old.md']]));
    });

    it.each(['', '-30', '0', '1.5'])('lists and deletes nothing for a cutoff of "%s"', async (value) => {
      await openCleanup([file('sessions/today.md', 0.01), file('sessions/old.md', 90)]);
      await byName('Delete 1 note');
      await fireEvent.input(screen.getByRole('spinbutton', { name: 'Older than, in days' }), { target: { value } });
      expect(await byName('Delete 0 notes')).toBeDisabled();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.getByText('Enter a whole number of days, 1 or more.')).toBeInTheDocument();
    });

    it('puts the keyboard back on Delete when the question is cancelled', async () => {
      await openCleanup([file('sessions/old.md', 90)]);
      await fireEvent.click(await byName('Delete 1 note'));
      await screen.findByRole('alert');
      await fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0]);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Delete 1 note' })).toHaveFocus());
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    });

    it('ticks and unticks every note at once', async () => {
      await openCleanup([file('sessions/undated.md', null), file('sessions/old.md', 90), file('sessions/older.md', 99)]);
      expect(ticked()).toBe(2);
      await fireEvent.click(await byName('Select none'));
      expect(ticked()).toBe(0);
      expect(await byName('Delete 0 notes')).toBeDisabled();
      await fireEvent.click(await byName('Select all'));
      expect(ticked()).toBe(3);
      expect(await byName('Delete 3 notes')).toBeEnabled();
    });

    it('goes back from the question on Escape, and closes on the next one', async () => {
      await openCleanup([file('sessions/old.md', 90)]);
      await fireEvent.click(await byName('Delete 1 note'));
      await fireEvent.keyDown(await screen.findByRole('alert'), { key: 'Escape' });
      const button = await byName('Delete 1 note');
      await waitFor(() => expect(button).toHaveFocus());
      await fireEvent.keyDown(button, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Clean up thread notes' })).toBeNull());
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    });

    it('leaves a note with no known date unticked', async () => {
      await openCleanup([file('sessions/undated.md', null)]);
      expect(await byName('Delete 0 notes')).toBeDisabled();
      expect(screen.getByText(/unknown date/)).toBeInTheDocument();
    });

    it('lists archived notes too, marked, and deletes them through the archive', async () => {
      const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
      const path = '_pruned-sessions/1-sessions__spike.md';
      await openCleanup([file('sessions/recent.md', 10)], [
        { relativePath: path, originalPath: 'sessions/spike.md', title: 'Spike', description: '', updatedAt: at(45), archivedAt: at(15) },
      ]);
      expect(screen.getByRole('checkbox', { name: /Spike.*sessions\/spike\.md.*archived/s })).toBeInTheDocument();
      // 90 and 180 would list nothing.
      expect(screen.getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['7', '30']);

      await fireEvent.click(await byName('Delete 1 note'));
      expect(screen.getByRole('alert')).toHaveTextContent('Delete 1 note (1 archived) for good?');
      await fireEvent.click(await byName('Delete'));
      await waitFor(() => expect(mockGroveBench.memoryDeleteArchived.mock.calls).toEqual([['/repo-a', path]]));
      expect(mockGroveBench.memoryDelete).not.toHaveBeenCalled();
    });
  });

  describe('when a run ends', () => {
    const DONE: Partial<MemoryCompactionStatus> = {
      compacted: true,
      backupId: 'snap-1',
      filesChanged: ['repo/a.md', 'repo/b.md', 'repo/c.md', 'sessions/old.md'],
      changes: [{ action: 'update', path: 'repo/a.md', reason: 'took in b' }, { action: 'delete', path: 'repo/b.md', reason: '' }],
      describedFiles: ['repo/a.md', 'repo/c.md'],
      archivedNotes: ['sessions/old.md'],
      rejectedMerges: 1,
      tooLarge: ['architecture/log.md'],
    };

    it('opens nothing over the thread while the panel is closed', async () => {
      const { rerender } = render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      const run = await startRun();
      memoryStore.panelOpen = false;
      await rerender({ open: false });
      await run.finish(DONE);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(memoryStore.toast?.message).toBe('Memory compacted for repo-a: 4 files changed.');

      await rerender({ open: true });
      expect(screen.queryByRole('dialog', { name: 'Memory compacted' })).toBeNull();
      await fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
      expect(await screen.findByRole('dialog', { name: 'Memory compacted' })).toBeInTheDocument();
    });

    it('lists everything it did, never with the keyboard on Undo', async () => {
      // tabbable needs a layout, which jsdom has none of, to find the buttons.
      const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 1, height: 1 }] as never);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await (await startRun()).finish(DONE);
      const dialog = await screen.findByRole('dialog', { name: 'Memory compacted' });
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Keep changes' })).toHaveFocus());
      rects.mockRestore();

      expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
        'rewritten repo/a.md View took in b', 'removed repo/b.md View', 'described repo/c.md View', 'archived sessions/old.md',
      ]);
      expect(dialog).toHaveTextContent('repo-a: 4 files changed.');
      expect(dialog).toHaveTextContent("It doesn't bring back archived notes.");
      expect(dialog).toHaveTextContent('1 merge was rejected');
      expect(dialog).toHaveTextContent('Too large to merge, left as they are: architecture/log.md.');
    });
  });

  describe("a run's summary", () => {
    async function openSummary() {
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await (await startRun()).finish({
        compacted: true, backupId: 'snap-1', filesChanged: ['repo/a.md'], changes: [{ action: 'update', path: 'repo/a.md', reason: '' }],
      });
      return screen.findByRole('dialog', { name: 'Memory compacted' });
    }
    const gone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Memory compacted' })).toBeNull());

    it.each(['Escape', 'the X'])('still offers Undo after %s, and gives it up on Keep changes', async (how) => {
      const dialog = await openSummary();
      if (how === 'Escape') await fireEvent.keyDown(dialog, { key: 'Escape' });
      else await fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await gone();

      await fireEvent.click(await byName('Review'));
      const again = await screen.findByRole('dialog', { name: 'Memory compacted' });
      await fireEvent.click(within(again).getByRole('button', { name: 'Keep changes' }));
      await gone();
      expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    });

    it('says in the panel why an undo failed once the summary is closed, and offers it again', async () => {
      const dialog = await openSummary();
      let undone!: (status: { restored: boolean; error: string; filesChanged: string[] }) => void;
      mockGroveBench.memoryUndoCompaction.mockReturnValueOnce(new Promise((r) => { undone = r; }));
      await fireEvent.click(within(dialog).getByRole('button', { name: 'Undo' }));
      await fireEvent.keyDown(dialog, { key: 'Escape' });
      await gone();
      undone({ restored: false, error: 'EBUSY: locked', filesChanged: [] });
      expect(await screen.findByText("Couldn't undo the compaction: EBUSY: locked")).toBeInTheDocument();
      expect(await byName('Review')).toBeInTheDocument();
    });

    it('shows what changed in a file it rewrote', async () => {
      const dialog = await openSummary();
      mockGroveBench.memoryReadBackupFile.mockResolvedValueOnce('kept line\nold line\n');
      mockGroveBench.memoryRead.mockResolvedValueOnce('kept line\nnew line\n');
      await fireEvent.click(within(dialog).getByRole('button', { name: 'View what changed in repo/a.md' }));
      await waitFor(() => expect(dialog).toHaveTextContent('old line'));
      expect(dialog).toHaveTextContent('new line');
      expect(mockGroveBench.memoryReadBackupFile).toHaveBeenCalledWith('/repo-a', 'snap-1', 'repo/a.md');

      await fireEvent.click(within(dialog).getByRole('button', { name: 'Hide what changed in repo/a.md' }));
      expect(dialog).not.toHaveTextContent('old line');
    });
  });

  describe('Backups', () => {
    const BACKUP = { id: 'b1', createdAt: '2026-08-29T09:15:02.000Z', fileCount: 2 };
    const date = new Date(BACKUP.createdAt).toLocaleString();

    it('says when they could not be listed, and tries again', async () => {
      mockGroveBench.memoryListBackups.mockRejectedValueOnce(new Error('EACCES: no access')).mockResolvedValueOnce([BACKUP]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await fireEvent.click(await byName('Backups'));
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't list the backups: EACCES: no access");
      expect(screen.queryByText(/No backups yet/)).toBeNull();
      await fireEvent.click(await byName('Try again'));
      expect(await byName(`Restore the backup from ${date}`)).toBeEnabled();

      await fireEvent.click(await byName(`Restore the backup from ${date}`));
      await fireEvent.click(within(screen.getByText(/Replace the current/).parentElement!).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.getByRole('button', { name: `Restore the backup from ${date}` })).toHaveFocus());
    });

    it("can't be restored during a run, and says so in the dialog when a restore fails", async () => {
      mockGroveBench.memoryListBackups.mockResolvedValueOnce([BACKUP]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      const run = await startRun();
      await fireEvent.click(await byName('Backups'));
      const restore = await byName(`Restore the backup from ${date}`);
      expect(restore).toBeDisabled();
      await run.finish({ skippedReason: 'cancelled' });
      expect(restore).toBeEnabled();

      await fireEvent.click(restore);
      mockGroveBench.memoryRestoreBackup.mockResolvedValueOnce({ restored: false, error: 'Backup is empty', filesChanged: [] });
      await fireEvent.click(await byName('Restore'));
      expect(await screen.findByText("Couldn't restore the backup: Backup is empty")).toBeInTheDocument();
      expect(mockGroveBench.memoryRestoreBackup).toHaveBeenCalledWith('/repo-a', 'b1');
    });

    it("doesn't close another project's backups when a restore ends", async () => {
      mockGroveBench.memoryListBackups.mockResolvedValue([BACKUP]);
      let restored!: (status: { restored: boolean; filesChanged: string[] }) => void;
      mockGroveBench.memoryRestoreBackup.mockReturnValueOnce(new Promise((r) => { restored = r; }));
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await fireEvent.click(await byName('Backups'));
      await fireEvent.click(await byName(`Restore the backup from ${date}`));
      await fireEvent.click(await byName('Restore'));
      await fireEvent.click(within(await screen.findByRole('dialog', { name: 'Memory backups' })).getAllByRole('button', { name: 'Close' })[0]);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Memory backups' })).toBeNull());

      await memoryStore.loadForRepo('/repo-b');
      await fireEvent.click(await byName('Backups'));
      // The first is still going
      const restore = await byName(`Restore the backup from ${date}`);
      expect(restore).toHaveAttribute('aria-busy', 'true');
      restored({ restored: true, filesChanged: [] });
      await waitFor(() => expect(restore).not.toHaveAttribute('aria-busy'));
      expect(screen.getByRole('dialog', { name: 'Memory backups' })).toBeInTheDocument();
    });

    it('says in the panel why a restore failed once the dialog is closed', async () => {
      mockGroveBench.memoryListBackups.mockResolvedValueOnce([BACKUP]);
      let restored!: (status: { restored: boolean; error: string; filesChanged: string[] }) => void;
      mockGroveBench.memoryRestoreBackup.mockReturnValueOnce(new Promise((r) => { restored = r; }));
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await fireEvent.click(await byName('Backups'));
      await fireEvent.click(await byName(`Restore the backup from ${date}`));
      await fireEvent.click(await byName('Restore'));
      const dialog = await screen.findByRole('dialog', { name: 'Memory backups' });
      await fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Memory backups' })).toBeNull());
      restored({ restored: false, error: 'EBUSY: locked', filesChanged: [] });
      expect(await screen.findByText("Couldn't restore the backup: EBUSY: locked")).toBeInTheDocument();
    });

    it('goes back from the question on Escape', async () => {
      mockGroveBench.memoryListBackups.mockResolvedValueOnce([BACKUP]);
      render(MemoryPanel, { open: true, onclose: vi.fn() });
      await waitFor(() => expect(memoryStore.activeRepo).toBe('/repo-a'));
      await fireEvent.click(await byName('Backups'));
      await fireEvent.click(await byName(`Restore the backup from ${date}`));
      await fireEvent.keyDown(await screen.findByRole('alert'), { key: 'Escape' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('dialog', { name: 'Memory backups' })).toBeInTheDocument();
    });
  });
});
