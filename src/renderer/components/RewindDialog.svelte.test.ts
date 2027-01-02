import { describe, it, expect, beforeEach, afterEach, type Mock } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
import RewindDialog from './RewindDialog.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import type { GroveBenchAPI } from '../../shared/types.js';

const SID = 'rewind-dialog-session';
const groveBench = () => (window as any).groveBench as { getCheckpointDiff: Mock<GroveBenchAPI['getCheckpointDiff']>; rewindSession: Mock<GroveBenchAPI['rewindSession']> };

beforeEach(() => {
  messageStore.messagesBySession = {
    [SID]: [
      { kind: 'user', id: 'u1', text: 'first prompt', uuid: 'uuid-1' },
      { kind: 'user', id: 'u2', text: 'second prompt', uuid: 'uuid-2' },
    ],
  };
  messageStore.closeRewindDialog(SID);
  groveBench().getCheckpointDiff.mockClear();
  groveBench().getCheckpointDiff.mockResolvedValue('diff --git a/x b/x');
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
      expect(groveBench().getCheckpointDiff).toHaveBeenCalledWith(SID, 'uuid-1');
    });
    const selected = document.querySelector('button[aria-pressed="true"]');
    expect(selected).not.toBeNull();
    expect(selected!.textContent).toContain('first prompt');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rewind' })).toBeEnabled());
  });

  it('puts no files back before the preview shows what that changes', async () => {
    let finish!: (preview: string) => void;
    groveBench().getCheckpointDiff.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    await screen.findByText('Loading diff preview…');
    const rewind = screen.getByRole('button', { name: 'Rewind' });
    expect(rewind).toBeDisabled();
    // The thread alone needs no preview.
    await fireEvent.click(screen.getByLabelText(/Thread only/));
    expect(rewind).toBeEnabled();
    await fireEvent.click(screen.getByLabelText(/Thread only/));
    expect(rewind).toBeDisabled();
    finish('what it changes');
    await screen.findByText('what it changes');
    expect(rewind).toBeEnabled();
  });

  it("names the other threads in the folder, whose changes go back too, unless files stay", async () => {
    const session = { branch: 'main', repoPath: '/repo', status: 'running' as const, direct: true };
    store.sessions = [
      { ...session, id: SID, displayName: 'Mine' },
      { ...session, id: 'other', displayName: 'Fix login' },
      { ...session, id: 'elsewhere', displayName: 'Not here' },
    ];
    mockGroveBench.getCheckoutSharers.mockResolvedValue([SID, 'other']);
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');

    expect(await screen.findByTestId('rewind-others')).toHaveTextContent('Fix login works in this folder too, so what it changed goes back as well.');
    await fireEvent.click(screen.getByLabelText(/Thread only/));
    expect(screen.queryByTestId('rewind-others')).toBeNull();
    mockGroveBench.getCheckoutSharers.mockImplementation((id: string) => Promise.resolve([id]));
  });

  it('says it stops the background agents, if any are working', async () => {
    store.sessions = [{ id: SID, branch: 'main', repoPath: '/repo', status: 'running', displayName: 'Mine' }];
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-1');
    await screen.findByText('first prompt');
    expect(screen.queryByTestId('rewind-stops-agents')).toBeNull();
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    try {
      expect(await screen.findByTestId('rewind-stops-agents')).toHaveTextContent('the rewind stops them');
    } finally {
      backgroundTaskStore.destroy(SID);
    }
  });

  it('keeps the preview of the message picked last when an earlier one arrives after it', async () => {
    let finishFirst!: (preview: string) => void;
    groveBench().getCheckpointDiff
      .mockImplementationOnce(() => new Promise<string>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce('preview of the second');
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID);

    await fireEvent.click(await screen.findByText('first prompt'));
    await fireEvent.click(screen.getByText('second prompt'));
    expect(await screen.findByText('preview of the second')).toBeInTheDocument();
    finishFirst('preview of the first');
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('preview of the first')).toBeNull();
    expect(screen.getByText('preview of the second')).toBeInTheDocument();
  });

  it('opens with nothing selected when launched without a target (/rewind)', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID);

    await waitFor(() => {
      expect(document.querySelector('button[aria-pressed="false"]')).not.toBeNull();
    });
    expect(document.querySelector('button[aria-pressed="true"]')).toBeNull();
    expect(groveBench().getCheckpointDiff).not.toHaveBeenCalled();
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
    expect(groveBench().getCheckpointDiff).not.toHaveBeenCalled();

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
    groveBench().getCheckpointDiff.mockRejectedValueOnce(new Error("Error invoking remote method 'agent:checkpointDiff': Error: git timed out"));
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
    expect(await screen.findByText('diff --git a/x b/x')).toBeInTheDocument();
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

    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true'));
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

describe('RewindDialog: follow-ups the turns finished', () => {
  const ended = (id: string, extra: object) => ({ id, repoPath: '/repo', title: `Work ${id}`, details: '', createdAt: 0, ...extra });
  const rewind = () => fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));

  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running' }];
    messageStore.messagesBySession = {
      [SID]: [
        { kind: 'user', id: 'u1', text: 'first prompt', uuid: 'uuid-1', sentAt: 100 },
        { kind: 'user', id: 'u2', text: 'second prompt', uuid: 'uuid-2', sentAt: 200 },
      ],
    };
    followUpsStore.list = [
      ended('early', { doneAt: 150, doneBySessionId: SID }),
      ended('late', { doneAt: 250, doneBySessionId: SID }),
      ended('dropped', { closedAt: 260, closedBySessionId: SID }),
      ended('yours', { doneAt: 270 }),
      ended('other', { doneAt: 270, doneBySessionId: 's2' }),
      ended('linked', { repoPath: '/linked', doneAt: 270, doneBySessionId: SID }),
      ended('open', {}),
    ];
    mockGroveBench.setFollowUpDone.mockClear();
    groveBench().rewindSession.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { followUpsStore.list = []; });

  it('offers to reopen them, ticked, and does so once the rewind worked', async () => {
    let finish!: () => void;
    groveBench().rewindSession.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-2');
    expect(await screen.findByLabelText('Reopen the 2 follow-ups this thread marked done or closed since then: Work late and Work dropped')).toBeChecked();
    await rewind();
    expect(mockGroveBench.setFollowUpDone).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(mockGroveBench.setFollowUpDone.mock.calls).toEqual([['late', false], ['dropped', false]]));
  });

  it('leaves them as they are when the box is unticked, or the rewind fails', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-2');
    groveBench().rewindSession.mockRejectedValueOnce(new Error('git failed'));
    await screen.findByLabelText(/^Reopen/);
    await rewind();
    expect(await screen.findByText('git failed')).toBeInTheDocument();
    await fireEvent.click(screen.getByLabelText(/^Reopen/));
    await rewind();
    await waitFor(() => expect(messageStore.rewindDialogOpen[SID]).toBe(false));
    expect(mockGroveBench.setFollowUpDone).not.toHaveBeenCalled();
  });

  it('says nothing of them while the files stay, or when there are none', async () => {
    render(RewindDialog, { sessionId: SID });
    messageStore.openRewindDialog(SID, 'uuid-2');
    await screen.findByLabelText(/^Reopen/);
    await fireEvent.click(screen.getByLabelText(/Thread only/));
    expect(screen.queryByLabelText(/^Reopen/)).toBeNull();
    await rewind();
    await waitFor(() => expect(messageStore.rewindDialogOpen[SID]).toBe(false));
    expect(mockGroveBench.setFollowUpDone).not.toHaveBeenCalled();

    followUpsStore.list = [];
    messageStore.openRewindDialog(SID, 'uuid-2');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rewind' })).toBeEnabled());
    expect(screen.queryByLabelText(/^Reopen/)).toBeNull();
  });
});
