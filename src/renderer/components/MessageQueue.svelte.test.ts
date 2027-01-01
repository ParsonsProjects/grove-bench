import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/svelte';

import MessageQueue from './MessageQueue.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

const SID = 'q1';

beforeEach(() => {
  messageStore.queuedBySession = {};
  messageStore.queuePausedBySession = {};
  messageStore.isRunning = {};
  messageStore.messagesBySession = {};
  messageStore.promptInsertBySession = {};
  messageStore.queuedEditBySession = {};
  messageStore.destroyAllSessions();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function queueTwo() {
  messageStore.setIsRunning(SID, true);
  messageStore.submitMessage(SID, { displayText: 'update the README\nwith details', outgoing: 'update the README\nwith details' });
  messageStore.submitCommand(SID, '/compact');
}

describe('MessageQueue', () => {
  it('renders nothing when the queue is empty', () => {
    render(MessageQueue, { props: { sessionId: SID } });
    expect(screen.queryByTestId('message-queue')).not.toBeInTheDocument();
  });

  it('lists queued items in order, first line only, with a count', () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    expect(screen.getByTestId('message-queue')).toBeInTheDocument();
    expect(screen.getByText(/2 queued/)).toBeInTheDocument();
    expect(screen.getByText('update the README')).toBeInTheDocument();
    expect(screen.queryByText(/with details/)).not.toBeInTheDocument();
    expect(screen.getByText('/compact')).toBeInTheDocument();
    expect(screen.getByText(/sends when the agent is free/)).toBeInTheDocument();
  });

  it("says when some of what waits won't be there after a restart, and which messages came back without their files", async () => {
    const note = /too big to save, so they won't be there if Grove Bench closes before the agent gets them/;
    messageStore.setIsRunning(SID, true);
    const image = { type: 'image' as const, name: 'shot.png', dataUrl: `data:image/png;base64,${'A'.repeat(5_300_000)}` };
    messageStore.submitMessage(SID, { displayText: '[shot.png] look', outgoing: 'look', typed: { text: 'look', attachments: [image] } });
    messageStore.submitMessage(SID, { displayText: 'more', outgoing: 'more' });
    render(MessageQueue, { props: { sessionId: SID } });
    expect(screen.getByText(note)).toBeInTheDocument();

    await fireEvent.click(screen.getAllByLabelText('Remove queued message')[0]);
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    expect(screen.queryByText('files gone')).not.toBeInTheDocument();

    messageStore.queuedBySession = { [SID]: [{ id: '1', displayText: '[shot.png] look', outgoing: 'look', lost: ['shot.png'] }] };
    expect(await screen.findByText('files gone')).toHaveAttribute('title', expect.stringContaining('shot.png'));
  });

  it('remove button drops just that item', async () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    const removeButtons = screen.getAllByLabelText('Remove queued message');
    await fireEvent.click(removeButtons[0]);

    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['/compact']);
    expect(screen.queryByText('update the README')).not.toBeInTheDocument();
    expect(screen.getByText(/1 queued/)).toBeInTheDocument();
  });

  it('Clear queue empties the queue, hides the panel and offers Undo', async () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    await fireEvent.click(screen.getByText('Clear queue'));

    expect(messageStore.getQueue(SID)).toEqual([]);
    expect(screen.queryByTestId('message-queue')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Queue cleared.');

    await fireEvent.click(screen.getByText('Undo'));

    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['update the README\nwith details', '/compact']);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows Merge and Clear queue only for two or more messages', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
    render(MessageQueue, { props: { sessionId: SID } });

    expect(screen.queryByText('Merge')).not.toBeInTheDocument();
    expect(screen.queryByText('Clear queue')).not.toBeInTheDocument();
  });

  it('shows five of a long queue, the rest on Show all, and one moved past the fifth', async () => {
    messageStore.setIsRunning(SID, true);
    for (let i = 1; i <= 7; i++) messageStore.submitMessage(SID, { displayText: `m${i}`, outgoing: `m${i}` });
    render(MessageQueue, { props: { sessionId: SID } });
    const shown = () => screen.getAllByText(/^m\d$/).map((el) => el.textContent);
    expect(shown()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);

    await fireEvent.click(screen.getByText('Show all 7'));
    expect(shown()).toHaveLength(7);
    await fireEvent.click(screen.getByText('Show the first 5'));
    await fireEvent.click(screen.getAllByLabelText('Move down')[4]);
    expect(shown()).toEqual(['m1', 'm2', 'm3', 'm4', 'm6', 'm5', 'm7']);
  });

  it('shows the message being edited, wherever it is in a long queue', () => {
    messageStore.setIsRunning(SID, true);
    for (let i = 1; i <= 7; i++) messageStore.submitMessage(SID, { displayText: `m${i}`, outgoing: `m${i}` });
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[6].id);
    render(MessageQueue, { props: { sessionId: SID } });
    expect(within(screen.getByText('m7').closest('li')!).getByText('editing')).toBeInTheDocument();
  });

  it("can't merge a queue with a command in it, and says why", () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    const merge = screen.getByText('Merge').closest('button')!;
    expect(merge).toBeDisabled();
    expect(merge).toHaveAttribute('title', "Commands can't be merged with other messages");
  });

  it('Merge joins the messages into one', async () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'first', outgoing: 'first' });
    messageStore.submitMessage(SID, { displayText: 'second', outgoing: 'second' });
    render(MessageQueue, { props: { sessionId: SID } });

    await fireEvent.click(screen.getByText('Merge'));

    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['first\n\nsecond']);
    expect(screen.getByRole('status')).toHaveTextContent('2 messages merged into one.');
  });

  it('Edit opens the message in the box and keeps it in its place', async () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    await fireEvent.click(screen.getAllByText('Edit')[0]);

    expect(messageStore.getQueue(SID)).toHaveLength(2);
    expect(messageStore.getQueuedEdit(SID)).toMatchObject({ position: 1 });
    expect(messageStore.promptInsertBySession[SID]?.text).toBe('update the README\nwith details');
    expect(screen.getByText('editing')).toBeInTheDocument();
  });

  it('the arrows change the order, and the end ones are disabled', async () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });

    const ups = screen.getAllByLabelText('Move up');
    const downs = screen.getAllByLabelText('Move down');
    expect(ups[0]).toBeDisabled();
    expect(downs[1]).toBeDisabled();

    await fireEvent.click(downs[0]);

    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['/compact', 'update the README\nwith details']);
  });

  it('clicking a message shows the whole of it', async () => {
    queueTwo();
    render(MessageQueue, { props: { sessionId: SID } });
    expect(screen.getByText('+1 line')).toBeInTheDocument();

    await fireEvent.click(screen.getByText('update the README'));

    expect(screen.getByText(/update the README\s+with details/)).toBeInTheDocument();
    expect(screen.queryByText('+1 line')).not.toBeInTheDocument();
  });

  it('Send sends one message now while the agent is idle; the rest stay paused', async () => {
    queueTwo();
    messageStore.markSessionStopped(SID);
    render(MessageQueue, { props: { sessionId: SID } });

    await fireEvent.click(screen.getAllByText('Send')[1]);

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, '/compact', undefined, undefined, { uuid: expect.any(String) });
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['update the README\nwith details']);
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });

  it('marks a message the agent never read', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
    messageStore.queuedBySession = { [SID]: [{ ...messageStore.getQueue(SID)[0], notRead: true }] };
    render(MessageQueue, { props: { sessionId: SID } });

    expect(screen.getByText('not read')).toBeInTheDocument();
  });

  it('marks a message the usage limit turned away, which waits rather than steers', () => {
    messageStore.setIsRunning(SID, true);
    messageStore.submitMessage(SID, { displayText: 'one', outgoing: 'one' });
    expect(messageStore.canSteerQueued(messageStore.getQueue(SID)[0])).toBe(true);
    messageStore.queuedBySession = { [SID]: [{ ...messageStore.getQueue(SID)[0], turnedAway: ['u1'] }] };
    render(MessageQueue, { props: { sessionId: SID } });

    expect(screen.getByText('usage limit')).toBeInTheDocument();
    expect(messageStore.canSteerQueued(messageStore.getQueue(SID)[0])).toBe(false);
  });

  it('shows paused state after Stop and Resume sends the next item', async () => {
    queueTwo();
    messageStore.markSessionStopped(SID);
    render(MessageQueue, { props: { sessionId: SID } });

    expect(screen.getByText(/paused/)).toBeInTheDocument();
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByText('Resume'));

    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(SID, 'update the README\nwith details', undefined, undefined, { uuid: expect.any(String) });
    expect(messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['/compact']);
    expect(screen.queryByText('Resume')).not.toBeInTheDocument();
  });

  it('offers Resume at reset only when a usage limit holds the queue, and to take it back', async () => {
    queueTwo();
    messageStore.markSessionStopped(SID);
    render(MessageQueue, { props: { sessionId: SID } });
    expect(screen.queryByRole('button', { name: 'Resume at reset' })).not.toBeInTheDocument();

    messageStore.ingestEvent(SID, { type: 'rate_limit', status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.now() / 1000 + 3600 });
    const button = await screen.findByRole('button', { name: 'Resume at reset' });
    expect(screen.getByText(/, limit resets \d/)).toBeInTheDocument();
    button.focus();
    await fireEvent.click(button);
    expect(screen.getByText(/· resumes \d/)).toBeInTheDocument();
    expect(screen.queryByText(/· paused/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep paused' })).toHaveFocus();

    await fireEvent.click(screen.getByRole('button', { name: 'Keep paused' }));
    expect(screen.getByRole('button', { name: 'Resume at reset' })).toBeInTheDocument();
    expect(messageStore.isQueuePaused(SID)).toBe(true);
  });

  describe('keeps the keyboard', () => {
    function queue(...texts: string[]) {
      messageStore.setIsRunning(SID, true);
      for (const t of texts) messageStore.submitMessage(SID, { displayText: t, outgoing: t });
      render(MessageQueue, { props: { sessionId: SID } });
    }
    const inRow = (text: string, name: string) =>
      within(screen.getByText(text).closest('li')!).getByRole('button', { name });
    async function press(button: HTMLElement) {
      button.focus();
      await fireEvent.click(button);
    }

    beforeEach(() => { store.activeSessionId = SID; store.messageBoxFocus = null; });
    afterEach(() => { store.activeSessionId = null; store.messageBoxFocus = null; });

    it('on the message moved, on the other arrow once it is at the end', async () => {
      queue('one', 'two', 'three');
      await press(inRow('three', 'Move up'));
      await waitFor(() => expect(inRow('three', 'Move up')).toHaveFocus());
      await press(inRow('three', 'Move up'));
      await waitFor(() => expect(inRow('three', 'Move down')).toHaveFocus());
    });

    it('on the next message when one is removed, and in the message box after the last', async () => {
      queue('one', 'two');
      await press(inRow('one', 'Remove queued message'));
      await waitFor(() => expect(inRow('two', 'Remove queued message')).toHaveFocus());
      await press(inRow('two', 'Remove queued message'));
      await waitFor(() => expect(store.messageBoxFocus).toBe(SID));
    });

    it('when a message goes by itself', async () => {
      queue('one', 'two');
      inRow('one', 'Edit').focus();
      messageStore.removeQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
      await waitFor(() => expect(inRow('two', 'Edit')).toHaveFocus());
    });

    it('in the message box after Clear queue and after Undo', async () => {
      queue('one', 'two');
      await press(screen.getByText('Clear queue'));
      await waitFor(() => expect(store.messageBoxFocus).toBe(SID));
      store.messageBoxFocus = null;
      await press(screen.getByText('Undo'));
      await waitFor(() => expect(store.messageBoxFocus).toBe(SID));
    });
  });
});
