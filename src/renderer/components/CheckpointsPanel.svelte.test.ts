import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/svelte';

import { mockGroveBench } from '../__mocks__/setup.js';
import CheckpointsPanel from './CheckpointsPanel.svelte';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { checkpointStore } from '../stores/checkpoints.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { reviewStore } from '../stores/review.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { panelStore } from '../stores/panels.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import type { AgentEvent, GitStatusResult } from '../../shared/types.js';

const SID = 'cp-session';

beforeEach(() => {
  vi.clearAllMocks();
  panelStore.collapsed = {};
  checkpointStore.clear(SID);
  reviewStore.clear(SID);
  localStorage.clear();
  messageStore.messagesBySession = { [SID]: [] };
  // The panel under test is on screen.
  store.activeSessionId = SID;
  messageStore.setActiveTab(SID, 'checkpoints');
  checkpointStore.checkpointsBySession = {
    [SID]: [
      { uuid: 'u2', turn: 2, ref: 'r2', text: 'Add polling' },
      { uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change' },
    ],
  };
});

afterEach(() => cleanup());

describe('CheckpointsPanel on the shared review panel', () => {
  it('lists the files of the selected checkpoint and shows their diff', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false, contentHash: 'h1', additions: 1, deletions: 1 }] });
    mockGroveBench.getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old line\n+new line\n' });

    const { container, getByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));

    await waitFor(() => expect(container.querySelector('[data-file-key="src/a.ts:false"]')).not.toBeNull());
    expect(mockGroveBench.getCheckpointFiles).toHaveBeenCalledWith(SID, 'u2', 'turn');
    await waitFor(() => expect(container.textContent).toContain('new line'));
    expect(mockGroveBench.getCheckpointFileDiff).toHaveBeenCalledWith(SID, 'u2', 'turn', 'src/a.ts', undefined);
    expect(getByText('Changed this turn')).toBeInTheDocument();
    // No git-client actions on a checkpoint comparison.
    expect(container.textContent).not.toContain('Stage');
    expect(container.textContent).not.toContain('Revert');
  });

  it("asks for a renamed file's diff with the name it had", async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/new.ts', origPath: 'src/old.ts', status: 'renamed', staged: false }] });
    const { getByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    await waitFor(() => expect(mockGroveBench.getCheckpointFileDiff).toHaveBeenCalledWith(SID, 'u2', 'turn', 'src/new.ts', 'src/old.ts'));
  });

  it('shows a message with no snapshot as a gap, and says whose turns the changes are from', async () => {
    checkpointStore.checkpointsBySession = {
      [SID]: [
        { uuid: 'u4', turn: 4, ref: 'r4', text: 'Newest' },
        { uuid: 'u3', turn: 2, ref: '', text: 'Not captured', missing: true },
        { uuid: 'u2', turn: 2, ref: 'r2', text: 'Add polling' },
      ],
    };
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] });
    const { getByText, queryByText, findByText } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText('2 checkpoints')).toBeInTheDocument();
    expect(getByText('Not captured').closest('button')).toBeNull();
    expect(getByText('No snapshot')).toBeInTheDocument();

    await fireEvent.click(getByText('Add polling'));
    expect(await findByText('Changed in 2 turns')).toBeInTheDocument();
    expect(getByText(/The next message has no snapshot, as git failed then, so this shows what its turn changed too/)).toBeInTheDocument();
    await fireEvent.click(getByText('Newest'));
    expect(await findByText('Changed this turn')).toBeInTheDocument();
    expect(queryByText(/The next message has no snapshot/)).toBeNull();
  });

  it('offers to reopen a follow-up the turns finished with the files, not with the thread alone', async () => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running' }];
    checkpointStore.checkpointsBySession = { [SID]: [{ uuid: 'u2', turn: 2, ref: 'r2', text: 'Add polling', at: 200 }] };
    followUpsStore.list = [{ id: 'f1', repoPath: '/repo', title: 'Poll it', details: '', createdAt: 0, doneAt: 250, doneBySessionId: SID }];
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] });
    const { getByText, findByLabelText, queryByLabelText, getByRole, findByRole } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    await fireEvent.click(await findByRole('button', { name: 'Thread only' }));
    expect(getByRole('button', { name: 'Rewind thread' })).toBeInTheDocument();
    expect(queryByLabelText(/^Reopen/)).toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    expect(await findByLabelText('Reopen the follow-up this thread marked done since then: Poll it')).toBeChecked();
    await waitFor(() => expect(getByRole('button', { name: 'Rewind' })).toBeEnabled());
    await fireEvent.click(getByRole('button', { name: 'Rewind' }));
    await waitFor(() => expect(mockGroveBench.setFollowUpDone).toHaveBeenCalledWith('f1', false));
    followUpsStore.list = [];
    store.sessions = [];
  });

  it('names what checkpoints leave out, and why', () => {
    const leftOut = [{ path: 'demo', why: 'no-commits' }, { path: 'app.mdf', why: 'unreadable' }, { path: 'a.iso', why: 'too-large' }, { path: 'b.iso', why: 'too-large' }] as const;
    checkpointStore.historyBySession = { [SID]: { entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 }, leftOut: [...leftOut] } };
    const { getByText } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText(/Checkpoints leave out demo: a git repository with no commits yet/)).toBeInTheDocument();
    expect(getByText(/Checkpoints leave out app\.mdf, which couldn't be read: another program may have it open/)).toBeInTheDocument();
    expect(getByText(/Checkpoints leave out a\.iso and b\.iso, as files over 100 MB that git doesn't track/)).toBeInTheDocument();
  });

  it('says a file is ignored now, rather than show all of it as deleted', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'build/big.js', status: 'deleted', staged: false, nowIgnored: true }] });
    const { getByText, findByText, findAllByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    expect(await findByText(/Git ignores this file now.*It is still on disk/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect((await findAllByText('Now ignored'))[0]).toBeInTheDocument();
    expect(mockGroveBench.getCheckpointFileDiff).not.toHaveBeenCalled();
  });

  it('labels an old checkpoint that stored attached file content with the message text instead', () => {
    checkpointStore.checkpointsBySession = {
      [SID]: [{ uuid: 'u3', turn: 3, ref: 'r3', text: '<file path="a.ts"> const secret = 1; </file>  fix it' }],
    };
    messageStore.messagesBySession = { [SID]: [{ kind: 'user', id: 'm3', text: '[a.ts] fix it', uuid: 'u3' }] };
    const { getByText, queryByText } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText('[a.ts] fix it')).toBeInTheDocument();
    expect(queryByText(/const secret/)).toBeNull();
  });

  it('shows the empty state for a turn without file changes', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [] });
    const { getByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Initial change'));
    await waitFor(() => expect(getByText('No file changes in this turn')).toBeInTheDocument());
  });

  it('keeps the file sidebar for a turn without file changes, so switching turns does not move the layout', async () => {
    mockGroveBench.getCheckpointFiles.mockImplementation(async (_sid: string, uuid: string) =>
      uuid === 'u2' ? { entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] } : { entries: [] });
    mockGroveBench.getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old line\n+new line\n' });
    const { container, getByText, getByLabelText, queryByText } = render(CheckpointsPanel, { sessionId: SID });

    await fireEvent.click(getByText('Initial change'));
    await waitFor(() => expect(getByText('No file changes in this turn')).toBeInTheDocument());
    const sidebar = getByLabelText('Changed files');
    expect(getByText('0 changes')).toBeInTheDocument();
    expect(sidebar.contains(getByText('No file changes in this turn'))).toBe(false);

    await fireEvent.click(getByText('Add polling'));
    await waitFor(() => expect(container.textContent).toContain('new line'));
    // Same sidebar element: it was not torn down and rebuilt.
    expect(getByLabelText('Changed files')).toBe(sidebar);
    expect(sidebar.querySelector('[data-file-key="src/a.ts:false"]')).not.toBeNull();
    expect(queryByText('No file changes in this turn')).toBeNull();
  });

  it('shows the file sidebar while the first diff loads', async () => {
    let resolveFiles: ((v: GitStatusResult) => void) | undefined;
    mockGroveBench.getCheckpointFiles.mockImplementation(() => new Promise((res) => { resolveFiles = res; }));
    const { container, getByText, getByLabelText } = render(CheckpointsPanel, { sessionId: SID });

    await fireEvent.click(getByText('Add polling'));
    await waitFor(() => expect(getByText('Loading diff…')).toBeInTheDocument());
    const sidebar = getByLabelText('Changed files');

    resolveFiles!({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] });
    await waitFor(() => expect(container.querySelector('[data-file-key="src/a.ts:false"]')).not.toBeNull());
    expect(getByLabelText('Changed files')).toBe(sidebar);
  });

  it('folds the turn list to a rail of turn numbers that still selects turns', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [] });
    const { getByLabelText, getByTitle, queryByText, container } = render(CheckpointsPanel, { sessionId: SID });

    await fireEvent.click(getByLabelText('Collapse checkpoint list'));
    expect(mockGroveBench.setCollapsedPanels).toHaveBeenCalledWith({ checkpointList: true });
    expect(queryByText('Add polling')).toBeNull();

    await fireEvent.click(getByTitle('#1: Initial change'));
    expect(mockGroveBench.getCheckpointFiles).toHaveBeenCalledWith(SID, 'u1', 'turn');
    expect(container.querySelector('[data-turn="1"]')!.className).toContain('border-l-primary');
    // The turn's file list keeps its own flag, so it is still open.
    await waitFor(() => expect(getByLabelText('Collapse file list')).toBeInTheDocument());

    await fireEvent.click(getByLabelText('Expand checkpoint list'));
    expect(queryByText('Add polling')).not.toBeNull();
  });

  it('tags review comments with the checkpoint they were written against', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] });
    mockGroveBench.getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old line\n+new line\n' });
    const { container, getByText, getByPlaceholderText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    await waitFor(() => expect(container.textContent).toContain('new line'));

    await fireEvent.click(container.querySelector('button[data-side="new"][data-line="1"]')!);
    await fireEvent.input(getByPlaceholderText('What should the agent change here?'), { target: { value: 'Why this?' } });
    await fireEvent.click(getByText('Add comment'));

    const [c] = reviewStore.getComments(SID);
    expect(c.context).toBe('checkpoint #2, this turn');
  });
});

describe('CheckpointsPanel with grove characters', () => {
  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/r', status: 'running' }] as any;
  });

  afterEach(() => {
    store.sessions = [];
    settingsStore.current.groveCharacters = true;
  });

  it("puts the conversation's agent on its bench when there are no checkpoints yet", () => {
    checkpointStore.checkpointsBySession = { [SID]: [] };
    const { getByText, getByRole, container } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText('No checkpoints yet')).toBeInTheDocument();
    expect(getByText(/Each message you send saves one/)).toBeInTheDocument();
    expect(getByRole('img', { name: 'Ready' })).toBeInTheDocument();
    expect(container.querySelector('[data-scenery="flag"]')).not.toBeNull();
  });

  it('puts it next to the list until a checkpoint is picked, and above an empty turn', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [] });
    const { getByText, getByRole } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText('Select a checkpoint to view changes')).toBeInTheDocument();
    expect(getByRole('img', { name: 'Ready' })).toBeInTheDocument();

    await fireEvent.click(getByText('Initial change'));
    await waitFor(() => expect(getByText('No file changes in this turn')).toBeInTheDocument());
    expect(getByRole('img', { name: 'Ready' })).toBeInTheDocument();
    // The shared diff panel draws the Checkpoints tab's flag, not Changes' can.
    expect(document.querySelector('[data-scenery="flag"]')).not.toBeNull();
    expect(document.querySelector('[data-scenery="watering-can"]')).toBeNull();
  });

  it('shows only the message when grove characters are off', () => {
    settingsStore.current.groveCharacters = false;
    checkpointStore.checkpointsBySession = { [SID]: [] };
    const { getByText, queryByRole } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText(/No checkpoints yet/)).toBeInTheDocument();
    expect(queryByRole('img', { name: 'Ready' })).toBeNull();
  });
});

// A rewind discards work that nothing else keeps (the checkpoint is from
// before the turn, and later ones are pruned), so each one asks first.
describe('CheckpointsPanel rewinds', () => {
  const REPLACED = 'your own changes go too, and new files are removed, but the thread keeps a copy of them as they are now, so you can bring them back';
  const THREAD = 'This turn and later ones leave the thread, and the checkpoints after it are deleted.';

  afterEach(() => {
    store.sessions = [];
    agentsStore.list = [];
  });

  async function pick(text: string) {
    const view = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(view.getByText(text));
    return view;
  }

  it('asks before Rewind all, says what it discards, then rewinds files and thread', async () => {
    const { getByRole, queryByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));

    expect(mockGroveBench.rewindSession).not.toHaveBeenCalled();
    expect(getByRole('alert')).toHaveTextContent(`Rewind to #2? Files go back to before this turn: ${REPLACED}. ${THREAD}`);
    await fireEvent.click(getByRole('button', { name: 'Rewind' }));
    await waitFor(() => expect(mockGroveBench.rewindSession).toHaveBeenCalledWith(SID, 'u2', undefined));
    expect(queryByRole('alert')).toBeNull();
  });

  it('shows what a rewind of the files would undo while it asks', async () => {
    const { getByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Thread only' }));
    expect(checkpointStore.getDiffMode(SID)).toBe('turn');

    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    expect(checkpointStore.getDiffMode(SID)).toBe('since');
  });

  it('reads what a rewind would undo each time it asks, and waits for it', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/old.ts', status: 'modified', staged: false }] });
    const { container, getByRole, findByText } = await pick('Add polling');
    await fireEvent.click(getByRole('radio', { name: 'Since here' }));
    await waitFor(() => expect(container.querySelector('[data-file-key="src/old.ts:false"]')).not.toBeNull());

    let resolve!: (v: GitStatusResult) => void;
    mockGroveBench.getCheckpointFiles.mockReturnValueOnce(new Promise<GitStatusResult>((r) => { resolve = r; }));
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    expect(container.querySelector('[data-file-key="src/old.ts:false"]')).toBeNull();
    expect(getByRole('button', { name: 'Rewind' })).toBeDisabled();
    resolve({ entries: [{ filePath: 'src/new.ts', status: 'untracked', staged: false }] });
    await waitFor(() => expect(container.querySelector('[data-file-key="src/new.ts:false"]')).not.toBeNull());
    expect(getByRole('button', { name: 'Rewind' })).toBeEnabled();
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));

    // It can't be read: said, and the files aren't put back unseen.
    mockGroveBench.getCheckpointFiles.mockRejectedValueOnce(new Error('git host stopped'));
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    expect(await findByText(/Couldn't show what this would change in your files, so they can't be put back yet: git host stopped/)).toBeInTheDocument();
    expect(getByRole('button', { name: 'Rewind' })).toBeDisabled();
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(getByRole('button', { name: 'Thread only' }));
    expect(getByRole('button', { name: 'Rewind thread' })).toBeEnabled();
  });

  it('rewinds nothing on Cancel', async () => {
    const { getByRole, queryByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));

    expect(queryByRole('alert')).toBeNull();
    expect(mockGroveBench.rewindSession).not.toHaveBeenCalled();
  });

  it('gives the keyboard back to the button that asked, on Cancel and Escape', async () => {
    const { getByRole, queryByRole } = await pick('Add polling');
    const ask = getByRole('button', { name: 'Rewind all' });
    for (const close of [
      () => fireEvent.click(getByRole('button', { name: 'Cancel' })),
      () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }),
    ]) {
      ask.focus();
      await fireEvent.click(ask);
      expect(getByRole('button', { name: 'Cancel' })).toHaveFocus();
      await close();
      expect(queryByRole('alert')).toBeNull();
      await waitFor(() => expect(ask).toHaveFocus());
    }
    expect(mockGroveBench.rewindSession).not.toHaveBeenCalled();
  });

  it('says which checkpoint is picked, and marks the file the keyboard lands on', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [{ filePath: 'src/a.ts', status: 'modified', staged: false }] });
    const { container, getByText } = await pick('Add polling');
    expect(getByText('Add polling', { selector: 'button span' }).closest('button')).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(container.querySelector('[data-region-focus]')).toHaveAttribute('data-file-key'));
    expect(container.querySelectorAll('[data-region-focus]')).toHaveLength(1);
  });

  it('drops the question when another checkpoint is picked, or its own leaves the list', async () => {
    const { getByRole, getByText, queryByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    await fireEvent.click(getByText('Initial change'));
    expect(queryByRole('alert')).toBeNull();

    await fireEvent.click(getByText('Add polling'));
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    // A rewind from the Thread tab pruned it
    checkpointStore.checkpointsBySession = { [SID]: [{ uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change' }] };
    await waitFor(() => expect(queryByRole('alert')).toBeNull());
  });

  it('says Thread only keeps the files', async () => {
    const { getByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Thread only' }));

    expect(getByRole('alert')).toHaveTextContent(`Rewind the thread to #2? ${THREAD} Files stay as they are.`);
    await fireEvent.click(getByRole('button', { name: 'Rewind thread' }));
    await waitFor(() => expect(mockGroveBench.rewindSession).toHaveBeenCalledWith(SID, 'u2', { conversationOnly: true }));
  });

  it("says when the agent can't forget part of a thread", async () => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running', agentType: 'gemini-cli' }] as any;
    agentsStore.list = [{ id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: { rewind: false } }];
    const { getByRole } = await pick('Add polling');
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));

    expect(getByRole('alert')).toHaveTextContent("Gemini CLI can't forget part of a thread, so it starts afresh from there");
  });

  it('names the other threads in the folder when files go back, not for the thread only', async () => {
    const session = { branch: 'main', repoPath: '/repo', status: 'running' as const, direct: true };
    store.sessions = [{ ...session, id: SID, displayName: 'Mine' }, { ...session, id: 'b', displayName: 'Fix login' }, { ...session, id: 'c', displayName: 'Tidy up' }];
    mockGroveBench.getCheckoutSharers.mockResolvedValue([SID, 'b', 'c']);
    const { getByRole } = await pick('Add polling');

    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    await waitFor(() => expect(getByRole('alert')).toHaveTextContent('Fix login and Tidy up work in this folder too, so what they changed goes back as well.'));
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(getByRole('button', { name: 'Thread only' }));
    expect(getByRole('alert')).not.toHaveTextContent('Fix login');
    store.sessions = [];
    mockGroveBench.getCheckoutSharers.mockImplementation((id: string) => Promise.resolve([id]));
  });

  it("says the linked projects' files stay when files go back, and not for the thread only", async () => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running', linkedRepos: ['/api', '/web'] }];
    const { getByRole, findByRole } = await pick('Initial change');
    const stay = "Only this project's files go back. Changes in api, web stay as they are.";
    await fireEvent.click(getByRole('button', { name: 'Rewind all' }));
    expect(getByRole('alert')).toHaveTextContent(stay);
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(getByRole('button', { name: 'Thread only' }));
    expect(getByRole('alert')).not.toHaveTextContent(stay);
    await fireEvent.click(getByRole('button', { name: 'Cancel' }));
    checkpointStore.checkpointsBySession = { [SID]: [{ uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change', inThread: false }] };
    await fireEvent.click(await findByRole('button', { name: 'Restore files' }));
    expect(getByRole('alert')).toHaveTextContent(stay);
    store.sessions = [];
  });

  it('says a rewind stops the background agents, and waits for them to restore files alone', async () => {
    store.sessions = [{ id: SID, branch: 'b', repoPath: '/repo', status: 'running' }];
    backgroundTaskStore.start(SID, { type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    try {
      const { getByRole, findByRole } = await pick('Initial change');
      for (const name of ['Rewind all', 'Thread only']) {
        await fireEvent.click(getByRole('button', { name }));
        expect(getByRole('alert')).toHaveTextContent("This thread's background agents are still working, and the rewind stops them.");
        await fireEvent.click(getByRole('button', { name: 'Cancel' }));
      }
      checkpointStore.checkpointsBySession = { [SID]: [{ uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change', inThread: false }] };
      expect(await findByRole('button', { name: 'Restore files' })).toBeDisabled();
    } finally {
      backgroundTaskStore.destroy(SID);
      store.sessions = [];
    }
  });

  // Main restores only the files of these (rewindFiles), so the tab offers
  // only that, before a /clear or after an earlier rewind took the message.
  it.each([
    ['from before a /clear', { beforeClear: true }],
    ['whose message has left the thread', { inThread: false as const }],
  ])('asks before restoring the files of a checkpoint %s', async (_name, flag) => {
    checkpointStore.checkpointsBySession = {
      [SID]: [{ uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change', ...flag }],
    };
    const { getByRole, queryByRole } = await pick('Initial change');
    expect(queryByRole('button', { name: 'Rewind all' })).toBeNull();
    expect(queryByRole('button', { name: 'Thread only' })).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Restore files' }));

    expect(getByRole('alert')).toHaveTextContent(`Restore files to #1? They go back to before this turn: ${REPLACED}.`);
    expect(mockGroveBench.rewindSession).not.toHaveBeenCalled();
    await fireEvent.click(getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(mockGroveBench.rewindSession).toHaveBeenCalledWith(SID, 'u1', { filesOnly: true }));
  });
});

describe('CheckpointsPanel: before and when the list is read', () => {
  afterEach(() => {
    mockGroveBench.listCheckpoints.mockReset();
    mockGroveBench.listCheckpoints.mockResolvedValue([]);
  });

  it('says it is loading until the list is read, then that there are none', async () => {
    checkpointStore.clear(SID);
    let answer: ((v: never[]) => void) | undefined;
    mockGroveBench.listCheckpoints.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const { getByText, queryByText, findByText } = render(CheckpointsPanel, { sessionId: SID });

    expect(getByText('Loading checkpoints…')).toBeInTheDocument();
    expect(queryByText(/No checkpoints yet/)).toBeNull();
    answer!([]);
    expect(await findByText(/No checkpoints yet/)).toBeInTheDocument();
  });

  it("doesn't flash Loading over an empty list it has read when it reads again", async () => {
    checkpointStore.checkpointsBySession = { [SID]: [] };
    mockGroveBench.listCheckpoints.mockReturnValueOnce(new Promise(() => {}));
    const { getByText, queryByText } = render(CheckpointsPanel, { sessionId: SID });
    void checkpointStore.reload(SID);
    await Promise.resolve();
    expect(checkpointStore.isLoading(SID)).toBe(true);
    expect(getByText(/No checkpoints yet/)).toBeInTheDocument();
    expect(queryByText('Loading checkpoints…')).toBeNull();
  });

  it("says why the list couldn't be read, and Try again reads it", async () => {
    checkpointStore.clear(SID);
    mockGroveBench.listCheckpoints.mockRejectedValueOnce(new Error("Error invoking remote method 'checkpoint:list': Error: git lock held"));
    const { findByText, getByRole, queryByText } = render(CheckpointsPanel, { sessionId: SID });

    expect(await findByText("Couldn't load the checkpoints")).toBeInTheDocument();
    expect(queryByText(/No checkpoints yet/)).toBeNull();
    expect(await findByText('git lock held')).toBeInTheDocument();

    mockGroveBench.listCheckpoints.mockResolvedValueOnce([{ uuid: 'u1', turn: 1, ref: 'r1', text: 'Initial change' }]);
    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    expect(await findByText('Initial change')).toBeInTheDocument();
    expect(queryByText("Couldn't load the checkpoints")).toBeNull();
  });

  it('keeps the list read last when reading it again fails, and says so above it', async () => {
    mockGroveBench.listCheckpoints.mockRejectedValueOnce(new Error('git lock held'));
    const { getByText, findByText } = render(CheckpointsPanel, { sessionId: SID });
    await checkpointStore.reload(SID);
    expect(await findByText("Couldn't refresh the checkpoints: git lock held")).toBeInTheDocument();
    expect(getByText('Add polling')).toBeInTheDocument();
  });

  it("says why a checkpoint's files couldn't be read", async () => {
    mockGroveBench.getCheckpointFiles.mockRejectedValueOnce(new Error('bad ref'));
    const { getByText, findByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    expect(await findByText("Couldn't read the changes")).toBeInTheDocument();
    expect(getByText('bad ref')).toBeInTheDocument();
  });
});

describe('CheckpointsPanel: the first read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockGroveBench.listCheckpoints.mockReset();
    mockGroveBench.listCheckpoints.mockResolvedValue([]);
  });

  it("doesn't read the list again on mount while the tab's own read is still out", async () => {
    checkpointStore.clear(SID);
    mockGroveBench.listCheckpoints.mockReturnValueOnce(new Promise(() => {}));
    void checkpointStore.refresh(SID); // the tab opening (WorkspacePane)
    // Its code took longer than the throttle to load.
    const later = Date.now() + 2000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    render(CheckpointsPanel, { sessionId: SID });
    expect(mockGroveBench.listCheckpoints).toHaveBeenCalledTimes(1);
  });

  it('shows an error with no words as an error, not as loading for good', () => {
    checkpointStore.clear(SID);
    checkpointStore.errorBySession = { [SID]: '' };
    const { getByText, queryByText } = render(CheckpointsPanel, { sessionId: SID });
    expect(getByText("Couldn't load the checkpoints")).toBeInTheDocument();
    expect(queryByText('Loading checkpoints…')).toBeNull();
  });
});

describe('CheckpointsPanel: keeping up', () => {
  const file = (filePath: string) => ({ filePath, status: 'modified' as const, staged: false });
  const key = (container: HTMLElement, path: string) => container.querySelector(`[data-file-key="${path}:false"]`);

  beforeEach(() => {
    store.sessions = [{ id: SID, branch: 'feat', repoPath: '/r', status: 'running' }] as any;
    gitStatusStore.clear(SID);
    gitStatusStore.scopeBySession = { [SID]: { scope: 'working' } };
    mockGroveBench.listCheckpoints.mockImplementation(async () => checkpointStore.getCheckpoints(SID));
    mockGroveBench.getCheckpointFileDiff.mockResolvedValue({ kind: 'text', patch: '' });
  });
  afterEach(() => {
    gitStatusStore.clear(SID);
    checkpointStore.clear(SID);
    store.sessions = [];
    mockGroveBench.listCheckpoints.mockResolvedValue([]);
  });

  it.each<[string, AgentEvent]>([
    ['a turn ends', { type: 'result', subtype: 'success', result: '', isError: false, totalCostUsd: 0, durationMs: 1 }],
    ['the agent stops', { type: 'process_exit' }],
  ])('reads the list, the counts and the turn on screen again when %s, and keeps what is picked', async (_name, event) => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [file('a.ts'), file('b.ts')] });
    const { container, getByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    await waitFor(() => expect(key(container, 'b.ts')).not.toBeNull());
    await fireEvent.click(key(container, 'b.ts')!);
    const row = key(container, 'b.ts');

    let resolve!: (v: GitStatusResult) => void;
    mockGroveBench.getCheckpointFiles.mockReturnValueOnce(new Promise<GitStatusResult>((r) => { resolve = r; }));
    mockGroveBench.getDiffHistory.mockResolvedValueOnce({ entries: [{ uuid: 'u2', turn: 2, filesChanged: 3, additions: 42, deletions: 0 }], total: { filesChanged: 3, additions: 42, deletions: 0 } });
    messageStore.ingestEvent(SID, event);
    await waitFor(() => expect(mockGroveBench.getCheckpointFiles).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(key(container, 'b.ts')).toBe(row);
    resolve({ entries: [file('a.ts'), file('b.ts'), file('c.ts')] });
    await waitFor(() => expect(key(container, 'c.ts')).not.toBeNull());
    expect(key(container, 'b.ts')).toBe(row);
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(container.textContent).toContain('+42');
    expect(checkpointStore.getSelected(SID)).toBe('u2');
  });

  it('says how many files are left out as a merge brought them in', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [file('a.ts')], broughtIn: 3 });
    const { findByText, getByText } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    expect(await findByText('3 files left out: a merge, pull or rebase made all the changes in them. Since here shows them.')).toBeInTheDocument();
    await fireEvent.click(getByText('All turns'));
    expect(await findByText(/Since here, on a turn, shows them\.$/)).toBeInTheDocument();
  });

  it('reads nothing again while another tab is open', async () => {
    render(CheckpointsPanel, { sessionId: SID });
    messageStore.setActiveTab(SID, 'activity');
    await gitStatusStore.reload(SID);
    await new Promise((r) => setTimeout(r, 700));
    expect(mockGroveBench.getDiffHistory).not.toHaveBeenCalled();
  });

  it('has a Refresh button for a turn with no file changes', async () => {
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [] });
    const { container, getByText, findByRole } = render(CheckpointsPanel, { sessionId: SID });
    await fireEvent.click(getByText('Add polling'));
    const refresh = await findByRole('button', { name: 'Refresh' });
    mockGroveBench.getCheckpointFiles.mockResolvedValue({ entries: [file('late.ts')] });
    await fireEvent.click(refresh);
    await waitFor(() => expect(key(container, 'late.ts')).not.toBeNull());
    expect(mockGroveBench.listCheckpoints).toHaveBeenCalled();
  });
});
