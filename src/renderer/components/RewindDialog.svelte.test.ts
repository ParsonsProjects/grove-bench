import { describe, it, expect, beforeEach, afterEach, type Mock } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/svelte';

import RewindDialog from './RewindDialog.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import type { GitStatusEntry, GitStatusResult, GroveBenchAPI } from '../../shared/types.js';

const SID = 'rewind-dialog-session';
const groveBench = () => (window as any).groveBench as { getCheckpointFiles: Mock<GroveBenchAPI['getCheckpointFiles']>; getCheckpointFileDiff: Mock<GroveBenchAPI['getCheckpointFileDiff']>; rewindSession: Mock<GroveBenchAPI['rewindSession']> };

const changed = (filePath: string, more: Partial<GitStatusEntry> = {}): GitStatusEntry => ({ filePath, status: 'modified', staged: false, additions: 2, deletions: 1, ...more });

beforeEach(() => {
  messageStore.messagesBySession = {
    [SID]: [
      { kind: 'user', id: 'u1', text: 'first prompt', uuid: 'uuid-1' },
      { kind: 'user', id: 'u2', text: 'second prompt', uuid: 'uuid-2' },
    ],
  };
  messageStore.closeRewindDialog(SID);
  groveBench().getCheckpointFiles.mockClear();
  groveBench().getCheckpointFileDiff.mockClear();
  groveBench().getCheckpointFiles.mockResolvedValue({ entries: [changed('x.ts')] });
});

afterEach(() => {
  messageStore.closeRewindDialog(SID);
  cleanup();
  store.sessions = [];
});

describe('RewindDialog', () => {
  it('opens preselected on the message it was launched from and loads its preview', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');

    await waitFor(() => {
      expect(groveBench().getCheckpointFiles).toHaveBeenCalledWith(SID, 'uuid-1', 'since');
    });
    const selected = document.querySelector('button[aria-pressed="true"]');
    expect(selected).not.toBeNull();
    expect(selected!.textContent).toContain('first prompt');
    // The confirm button is enabled straight away
    const rewindBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Rewind');
    expect(rewindBtn).toBeDefined();
    expect(rewindBtn!).not.toBeDisabled();
  });

  it('keeps the preview of the message picked last when an earlier one arrives after it', async () => {
    let finishFirst!: (preview: GitStatusResult) => void;
    groveBench().getCheckpointFiles
      .mockImplementationOnce(() => new Promise<GitStatusResult>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce({ entries: [changed('second.ts')] });
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID);

    await fireEvent.click(await screen.findByText('first prompt'));
    await fireEvent.click(screen.getByText('second prompt'));
    expect(await screen.findByText('second.ts')).toBeInTheDocument();
    finishFirst({ entries: [changed('first.ts')] });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('first.ts')).toBeNull();
    expect(screen.getByText('second.ts')).toBeInTheDocument();
  });

  it('lists the files with their line counts, and shows a change in one when clicked', async () => {
    groveBench().getCheckpointFiles.mockResolvedValue({ entries: [changed('src/a.ts'), changed('src/new.ts', { status: 'untracked', additions: 5, deletions: 0 })] });
    groveBench().getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: '@@ -1 +1 @@\n-const old = 1;\n+const fresh = 2;' });
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');

    const files = await screen.findByTestId('rewind-files');
    expect(files).toHaveTextContent('2 files changed since this message +7 −1');
    expect(screen.getByRole('button', { name: /src\/new\.ts/ })).toHaveTextContent('new, will be removed');
    expect(groveBench().getCheckpointFileDiff).not.toHaveBeenCalled();

    const file = screen.getByRole('button', { name: /src\/a\.ts/ });
    await fireEvent.click(file);
    expect(groveBench().getCheckpointFileDiff).toHaveBeenCalledWith(SID, 'uuid-1', 'since', 'src/a.ts', undefined);
    await waitFor(() => expect(files).toHaveTextContent('const fresh = 2;'));
    expect(file).toHaveAttribute('aria-expanded', 'true');

    // Only the thread goes back: the files don't matter.
    await fireEvent.click(document.getElementById('conversation-only')!);
    expect(screen.queryByTestId('rewind-files')).toBeNull();
  });

  it('says where a renamed file goes back to, and compares it with that', async () => {
    groveBench().getCheckpointFiles.mockResolvedValue({ entries: [changed('src/new.ts', { status: 'renamed', origPath: 'src/old.ts', additions: 0, deletions: 0 })] });
    groveBench().getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: 'similarity index 100%\nrename from src/old.ts\nrename to src/new.ts\n' });
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    const file = await screen.findByRole('button', { name: /src\/new\.ts/ });
    expect(file).toHaveTextContent('renamed, goes back to old.ts');
    await fireEvent.click(file);
    expect(groveBench().getCheckpointFileDiff).toHaveBeenLastCalledWith(SID, 'uuid-1', 'since', 'src/new.ts', 'src/old.ts');
    expect(await screen.findByText('Only its name changed.')).toBeInTheDocument();
  });

  it('holds a very large diff back until asked for', async () => {
    const added = Array.from({ length: 2_001 }, (_, i) => `+line ${i}`).join('\n');
    groveBench().getCheckpointFiles.mockResolvedValue({ entries: [changed('package-lock.json', { additions: 2_001, deletions: 0 })] });
    groveBench().getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: `@@ -0,0 +1,2001 @@\n${added}` });
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    await fireEvent.click(await screen.findByRole('button', { name: /package-lock/ }));
    const show = await screen.findByRole('button', { name: 'Show diff of package-lock.json' });
    expect(screen.queryByText('line 7')).toBeNull();
    await fireEvent.click(show);
    expect(await screen.findByText('line 7')).toBeInTheDocument();
  });

  it("says so when no file changed, and counts a checkpoint it can't find as no preview", async () => {
    groveBench().getCheckpointFiles.mockResolvedValueOnce({ entries: [] }).mockResolvedValueOnce({ entries: [], scopeError: 'No checkpoint found for this message' });
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    expect(await screen.findByText('No files changed since this message.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rewind' })).toBeEnabled();

    await fireEvent.click(screen.getByText('second prompt'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No checkpoint found for this message');
    expect(screen.getByRole('button', { name: 'Rewind' })).toBeDisabled();
  });

  it('opens with nothing selected when launched without a target (/rewind)', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID);

    await waitFor(() => {
      expect(document.querySelector('button[aria-pressed="false"]')).not.toBeNull();
    });
    expect(document.querySelector('button[aria-pressed="true"]')).toBeNull();
    expect(groveBench().getCheckpointFiles).not.toHaveBeenCalled();
  });

  it('says a copy of the files is kept, and that the files stay once Thread only is ticked', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    await waitFor(() => expect(document.getElementById('conversation-only')).not.toBeNull());
    expect(document.body.textContent).toContain('Files go back to how they were before it: your own changes go too, and new files are removed, but the thread keeps a copy of them as they are now, so you can bring them back.');

    await fireEvent.click(document.getElementById('conversation-only')!);
    await waitFor(() => expect(document.body.textContent).toContain('files stay as they are'));
    expect(document.body.textContent).not.toContain('keeps a copy');
  });

  it('rewinds only the conversation in a folder without git, with no file preview', async () => {
    store.sessions = [{ id: SID, branch: '', repoPath: '/notes', status: 'running', direct: true, noGit: true }] as any;
    groveBench().rewindSession.mockClear();
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');

    await waitFor(() => expect(document.querySelector('button[aria-pressed="true"]')).not.toBeNull());
    expect(document.body.textContent).toContain('This thread runs without git, so files on disk stay as');
    expect(document.getElementById('conversation-only')).toBeNull();
    expect(groveBench().getCheckpointFiles).not.toHaveBeenCalled();

    const rewindBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Rewind')!;
    rewindBtn.click();
    await waitFor(() => expect(groveBench().rewindSession).toHaveBeenCalledWith(SID, 'uuid-1', { conversationOnly: true }));
  });

  it("says up front when the agent can't forget part of a thread, and only then", async () => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running', agentType: 'gemini-cli' }] as any;
    agentsStore.list = [{ id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: { rewind: false } }];
    try {
      render(RewindDialog, { sessionId: SID });
      messageStore.openRewindDialog(SID);
      await waitFor(() => expect(screen.getByTestId('rewind-starts-afresh')).toBeInTheDocument());
      expect(screen.getByTestId('rewind-starts-afresh').textContent).toContain("Gemini CLI can't forget part of a thread");
      cleanup();
      agentsStore.list = [{ id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: { rewind: true } }];
      render(RewindDialog, { sessionId: SID });
      messageStore.openRewindDialog(SID);
      await waitFor(() => expect(document.querySelector('button[aria-pressed]')).not.toBeNull());
      expect(screen.queryByTestId('rewind-starts-afresh')).toBeNull();
    } finally {
      agentsStore.list = [];
    }
  });
});

describe('RewindDialog with no preview', () => {
  it("says so, and won't put files back until it can show the change", async () => {
    groveBench().getCheckpointFiles.mockRejectedValueOnce(new Error("Error invoking remote method 'checkpoint:files': Error: git timed out"));
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't show what this would change in your files: git timed out");
    const rewind = screen.getByRole('button', { name: 'Rewind' });
    expect(rewind).toBeDisabled();

    // The thread alone can still go back.
    await fireEvent.click(screen.getByLabelText('Thread only (keep file changes on disk)'));
    expect(rewind).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    await fireEvent.click(screen.getByLabelText('Thread only (keep file changes on disk)'));

    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('x.ts')).toBeInTheDocument();
    expect(rewind).toBeEnabled();
  });
});

describe('RewindDialog while it rewinds', () => {
  it('stays open until the rewind answers, so a failure is seen', async () => {
    let fail!: (e: Error) => void;
    groveBench().rewindSession.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    await fireEvent.click(await screen.findByRole('button', { name: 'Rewind' }));

    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeDisabled();
    await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(messageStore.rewindDialogOpen[SID]).toBe(true);

    fail(new Error('The worktree is locked'));
    expect(await screen.findByText('The worktree is locked')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(messageStore.rewindDialogOpen[SID]).toBeFalsy();
  });
});

describe('RewindDialog with linked projects', () => {
  it("says the linked projects' files stay, unless only the thread is rewound", async () => {
    store.repos = ['/repo/a', '/repo/b'];
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/repo/a', status: 'running', linkedRepos: ['/repo/b'] }];
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID);

    expect((await screen.findByTestId('rewind-linked-stay')).textContent).toContain('Changes in b stay as they are');
    await fireEvent.click(screen.getByLabelText('Thread only (keep file changes on disk)'));
    await waitFor(() => expect(screen.queryByTestId('rewind-linked-stay')).toBeNull());
    store.repos = [];
  });
});
