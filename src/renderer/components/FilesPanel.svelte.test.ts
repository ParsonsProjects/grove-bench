import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, within, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { messageStore } from '../stores/messages.svelte.js';
import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
import { buildContentBlock } from '../../shared/prompt-text.js';

import FilesPanel from './FilesPanel.svelte';
import { threadItemsStore } from '../stores/threadItems.svelte.js';
import type { ThreadFile } from '../../shared/thread-items.js';

const SID = 's1';
const FILES: ThreadFile[] = [
  { kind: 'made', made: { path: 'out/report.pdf', kind: 'pdf', size: 2048 }, eventIndex: 9 },
  { kind: 'image', from: 'tool', image: { file: 'b.png' }, toolName: 'Screenshot', eventIndex: 8 },
  { kind: 'file', file: { file: 'c.pdf', name: 'spec.pdf', mediaType: 'application/pdf', size: 10 }, eventIndex: 5 },
  { kind: 'image', from: 'user', image: { file: 'a.png', name: 'mock.png' }, eventIndex: 2 },
  { kind: 'text', name: 'notes.ts', size: 3, place: 0, eventIndex: 2 },
];

// The lightbox loads its code the first time an image or its menu opens. Load
// it before the tests, so none waits for it to compile.
beforeAll(async () => { await import('./ImageLightbox.svelte'); }, 30_000);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  messageStore.destroyAllSessions();
  threadItemsStore.destroy(SID);
  markdownPreviewStore.close();
});

/** The tab, with these files in the thread. */
async function openPanel(files: ThreadFile[] = FILES) {
  mockGroveBench.getThreadItems.mockResolvedValueOnce({ tasks: [], tasksEventIndex: null, files });
  render(FilesPanel, { sessionId: SID });
  const panel = screen.getByRole('region', { name: 'Files' });
  await waitFor(() => expect(within(panel).queryAllByRole('listitem').length || within(panel).queryByText('No files yet')).toBeTruthy());
  return panel;
}

describe('FilesPanel', () => {
  it('groups the files: yours, the agent\'s, then from tools', async () => {
    const panel = await openPanel();
    const sections = within(panel).getAllByRole('list').map((list) => list.closest('section')!);
    expect(sections.map((s) => within(s).getAllByRole('listitem').map((li) => li.querySelector('.font-mono')?.textContent))).toEqual([
      ['spec.pdf', 'mock.png', 'notes.ts'],
      ['out/report.pdf'],
      ['Image from Screenshot'],
    ]);
    expect(within(sections[0]).getByText('You attached')).toBeInTheDocument();
    expect(within(sections[1]).getByText('Made by the agent')).toBeInTheDocument();
    expect(within(sections[2]).getByText('From tools')).toBeInTheDocument();
    expect(within(sections[1]).getByText('2 KB')).toBeInTheDocument();
  });

  it('marks the first file still there for the keyboard to land on', async () => {
    mockGroveBench.openAttachedFile.mockResolvedValueOnce(false);
    const panel = await openPanel();
    const marked = () => [...panel.querySelectorAll('[data-region-focus]')].map((el) => el.querySelector('.font-mono')?.textContent);
    expect(marked()).toEqual(['spec.pdf']);
    await fireEvent.click(panel.querySelector('[data-region-focus]')!);
    await waitFor(() => expect(marked()).toEqual(['mock.png']));
  });

  it('opens an attached file and a made one as their chips do', async () => {
    const panel = await openPanel();
    await fireEvent.click(within(panel).getByTitle(/^Open spec\.pdf/));
    expect(mockGroveBench.openAttachedFile).toHaveBeenCalledWith(SID, 'c.pdf');
    await fireEvent.click(within(panel).getByTitle(/^Open out\/report\.pdf/));
    expect(mockGroveBench.openWorktreeFile).toHaveBeenCalledWith(SID, 'out/report.pdf');
  });

  it('opens the location of every file but attached text, which has no file of its own', async () => {
    const panel = await openPanel();
    const names = within(panel).getAllByRole('button', { name: /^Open the location of/ }).map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['spec.pdf', 'mock.png', 'out/report.pdf', 'Image from Screenshot'].map((n) => `Open the location of ${n}`));

    await fireEvent.click(within(panel).getByRole('button', { name: 'Open the location of spec.pdf' }));
    expect(mockGroveBench.showAttachedFileInFolder).toHaveBeenCalledWith(SID, 'c.pdf');
    await fireEvent.click(within(panel).getByRole('button', { name: 'Open the location of mock.png' }));
    expect(mockGroveBench.showImageInFolder).toHaveBeenCalledWith(SID, { kind: 'stored', file: 'a.png' });

    mockGroveBench.showWorktreeFileInFolder.mockResolvedValueOnce(false);
    await fireEvent.click(within(panel).getByRole('button', { name: 'Open the location of out/report.pdf' }));
    expect(mockGroveBench.showWorktreeFileInFolder).toHaveBeenCalledWith(SID, 'out/report.pdf');
    await waitFor(() => expect(within(panel).getByTitle('out/report.pdf is no longer available')).toBeDisabled());
    expect(within(panel).queryByRole('button', { name: 'Open the location of out/report.pdf' })).toBeNull();
  });

  it('marks a file that is gone', async () => {
    mockGroveBench.openAttachedFile.mockResolvedValueOnce(false);
    const panel = await openPanel();
    await fireEvent.click(within(panel).getByTitle(/^Open spec\.pdf/));
    await waitFor(() => expect(within(panel).getByTitle('spec.pdf is no longer available')).toBeDisabled());
  });

  it('has a file that was gone back once the agent makes it again', async () => {
    mockGroveBench.showWorktreeFileInFolder.mockResolvedValueOnce(false);
    const panel = await openPanel();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Open the location of out/report.pdf' }));
    await waitFor(() => expect(within(panel).getByTitle('out/report.pdf is no longer available')).toBeDisabled());
    mockGroveBench.getThreadItems.mockResolvedValueOnce({ tasks: [], tasksEventIndex: null, files: [{ ...FILES[0], eventIndex: 12 }, ...FILES.slice(1)] });
    await threadItemsStore.load(SID);
    await waitFor(() => expect(within(panel).getByTitle(/^Open out\/report\.pdf/)).toBeEnabled());
  });

  it('opens an image full size, stepping through every image listed', async () => {
    const panel = await openPanel();
    await fireEvent.click(within(panel).getByTitle(/^Open mock\.png/));
    const dialog = await screen.findByRole('dialog', { name: /mock\.png/ });
    expect(within(dialog).getByText(/1 of 2/)).toBeInTheDocument();
  });

  it("offers an image's own menu, to save it to Downloads", async () => {
    const panel = await openPanel();
    await fireEvent.contextMenu(within(panel).getByTitle(/^Open mock\.png/));
    await fireEvent.click(await screen.findByText('Download'));
    expect(mockGroveBench.downloadImage).toHaveBeenCalledWith(SID, { kind: 'stored', file: 'a.png' }, 'mock.png');
  });

  it('says what will be listed when there is nothing yet', async () => {
    const panel = await openPanel([]);
    expect(within(panel).getByText('No files yet')).toBeInTheDocument();
  });

  it('opens an attached text file in the Focus panel as numbered lines', async () => {
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [{ type: 'user_message', text: `${buildContentBlock('file', 'notes.ts', 'x()')}\n\nLook` }],
      totalCount: 10,
      startIndex: 2,
    } as never);
    const panel = await openPanel();
    await fireEvent.click(within(panel).getByTitle(/^Open notes\.ts/));
    await waitFor(() => expect(markdownPreviewStore.open).toBe(true));
    expect(markdownPreviewStore).toMatchObject({ title: 'notes.ts', content: 'x()', code: { path: 'notes.ts', lines: null } });
  });

  it('opens an attached Markdown file as it reads', async () => {
    mockGroveBench.getEventHistoryPage.mockResolvedValueOnce({
      events: [{ type: 'user_message', text: `${buildContentBlock('file', 'plan.md', '# Plan')}\n\nLook` }],
      totalCount: 10,
      startIndex: 2,
    } as never);
    await openPanel([{ kind: 'text', name: 'plan.md', size: 6, place: 0, eventIndex: 2 }]);
    await fireEvent.click(screen.getByTitle(/^Open plan\.md/));
    await waitFor(() => expect(markdownPreviewStore.open).toBe(true));
    expect(markdownPreviewStore).toMatchObject({ title: 'plan.md', content: '# Plan', code: null });
  });

  it('shows the message a file came with, closing the tab only when it covers the thread', async () => {
    messageStore.setActiveTab(SID, 'files');
    messageStore.setBeside(SID, true);
    const panel = await openPanel();
    const jump = within(panel).getByRole('button', { name: 'Show out/report.pdf in the thread' });
    await fireEvent.click(jump);
    expect(messageStore.pendingJumpBySession[SID]).toEqual({ eventIndex: 9, uuid: null, bookmarkId: '' });
    expect(messageStore.getActiveTab(SID)).toBe('files');

    messageStore.setBeside(SID, false);
    await fireEvent.click(jump);
    expect(messageStore.getActiveTab(SID)).toBe('activity');
  });
});
