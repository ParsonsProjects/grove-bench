import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
import { threadItemsStore } from '../stores/threadItems.svelte.js';

import StatusBarActivity from './StatusBarActivity.svelte';
import type { ThreadItems } from '../../shared/thread-items.js';

const ACTIVE = 's-active';

// The lightbox loads on first use (LazyImageLightbox). Load it here once,
// since transforming it cold can take longer than a test waits for the
// dialog on a slow runner, as with Help (TitleBar.svelte.test.ts).
beforeAll(async () => { await import('./ImageLightbox.svelte'); }, 30_000);
const HIDDEN = 's-hidden';

const ITEMS: ThreadItems = {
  tasks: [
    { id: '0', content: 'Read the code', status: 'completed' },
    { id: '1', content: 'Ship it', status: 'pending' },
  ],
  tasksEventIndex: 1,
  files: [
    { kind: 'made', made: { path: 'a.pdf', kind: 'pdf', size: 1 }, eventIndex: 2 },
    { kind: 'image', from: 'user', image: { file: 'a.png', name: 'mock.png' }, eventIndex: 3 },
  ],
};

beforeEach(() => {
  store.activeSessionId = ACTIVE;
  mockGroveBench.getThreadItems.mockReset();
  mockGroveBench.getThreadItems.mockResolvedValue(ITEMS);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.activeSessionId = null;
  threadItemsStore.destroy(ACTIVE);
  threadItemsStore.destroy(HIDDEN);
  messageStore.destroyAllSessions();
});

/** Open the lozenge's popup. */
async function openPopup() {
  await fireEvent.click(screen.getAllByTestId('activity')[0]);
  return screen.getByRole('dialog', { name: 'Activity' });
}

describe('StatusBarActivity', () => {
  it('says Ready when the agent is idle', () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    expect(screen.getByTestId('activity')).toHaveAccessibleName('Activity: Ready');
  });

  it('says Error after a turn that failed, until the next', async () => {
    const failed = { kind: 'result', id: 'r1', subtype: 'error_during_execution', isError: true };
    messageStore.messagesBySession = { [ACTIVE]: [{ kind: 'user', id: 'u1', text: 'go' }, failed] } as never;
    render(StatusBarActivity, { sessionId: ACTIVE });
    expect(screen.getByTestId('activity').textContent?.trim()).toBe('Error');
    messageStore.messagesBySession = { [ACTIVE]: [{ kind: 'user', id: 'u1', text: 'go' }, failed, { kind: 'user', id: 'u2', text: 'again' }] } as never;
    await vi.waitFor(() => expect(screen.getByTestId('activity')).toHaveAccessibleName('Activity: Ready'));
  });

  it('loads the tasks and files of the open thread only', async () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    render(StatusBarActivity, { sessionId: HIDDEN });
    const popup = await openPopup();
    expect(await within(popup).findByRole('button', { name: /Tasks\s*1 of 2 done/ })).toBeInTheDocument();
    expect(within(popup).getByRole('button', { name: /Files\s*2 files/ })).toBeInTheDocument();
    expect(mockGroveBench.getThreadItems).toHaveBeenCalledTimes(1);
    expect(mockGroveBench.getThreadItems).toHaveBeenCalledWith(ACTIVE);
  });

  it('opens the task list in the popup, with a way back', async () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    const popup = await openPopup();
    await fireEvent.click(await within(popup).findByRole('button', { name: /Tasks/ }));
    expect(within(popup).getAllByRole('listitem').map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Done: Read the code',
      'To do: Ship it',
    ]);

    await fireEvent.click(within(popup).getByRole('button', { name: 'Activity' }));
    expect(within(popup).getByTestId('activity-now')).toHaveTextContent('Ready');
  });

  it('starts from the summary each time it opens', async () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    let popup = await openPopup();
    await fireEvent.click(await within(popup).findByRole('button', { name: /Tasks/ }));
    expect(within(popup).queryByTestId('activity-now')).toBeNull();

    await fireEvent.click(screen.getByTestId('activity'));
    popup = await openPopup();
    expect(within(popup).getByTestId('activity-now')).toBeInTheDocument();
  });

  it('opens the Files tab from its row, and closes', async () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    const popup = await openPopup();
    await fireEvent.click(await within(popup).findByRole('button', { name: /Files/ }));
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    expect(messageStore.getActiveTab(ACTIVE)).toBe('files');
  });

  it('leaves the rows out when the thread has no tasks or files', async () => {
    mockGroveBench.getThreadItems.mockResolvedValue({ tasks: [], tasksEventIndex: null, files: [] });
    render(StatusBarActivity, { sessionId: ACTIVE });
    const popup = await openPopup();
    await vi.waitFor(() => expect(mockGroveBench.getThreadItems).toHaveBeenCalled());
    expect(within(popup).queryByRole('button', { name: /Tasks|Files/ })).toBeNull();
  });

  it('keeps the keyboard in the popup as it turns to the tasks and back', async () => {
    render(StatusBarActivity, { sessionId: ACTIVE });
    const popup = await openPopup();
    const tasks = await within(popup).findByRole('button', { name: /Tasks/ });
    tasks.focus();
    await fireEvent.click(tasks);
    const back = within(popup).getByRole('button', { name: 'Activity' });
    await vi.waitFor(() => expect(back).toHaveFocus());
    await fireEvent.click(back);
    await vi.waitFor(() => expect(within(popup).getByRole('button', { name: /Tasks/ })).toHaveFocus());
  });

  it('goes to the next task as one is dismissed, then to its own button', async () => {
    const task = { status: 'completed', totalTokens: 0, toolUses: 0, durationMs: 0 } as const;
    backgroundTaskStore.tasksBySession = { [ACTIVE]: {
      a: { ...task, taskId: 'a', description: 'first' }, b: { ...task, taskId: 'b', description: 'second' },
    } };
    render(StatusBarActivity, { sessionId: ACTIVE });
    const popup = await openPopup();
    const dismiss = () => within(popup).getAllByRole('button', { name: 'Dismiss' });
    dismiss()[0].focus();
    await fireEvent.click(dismiss()[0]);
    await vi.waitFor(() => expect(dismiss()).toHaveLength(1));
    await vi.waitFor(() => expect(dismiss()[0]).toHaveFocus());
    await fireEvent.click(dismiss()[0]);
    await vi.waitFor(() => expect(screen.getByTestId('activity')).toHaveFocus());
    backgroundTaskStore.tasksBySession = {};
  });

  it('Show puts the keyboard on the request', async () => {
    messageStore.messagesBySession = { [ACTIVE]: [{ kind: 'permission', id: 'p1', resolved: false }] } as never;
    const request = document.body.appendChild(document.createElement('div'));
    request.dataset.waiting = ACTIVE;
    request.innerHTML = '<button>Allow</button><button data-waiting-focus>Deny</button>';
    render(StatusBarActivity, { sessionId: ACTIVE });
    const show = within(await openPopup()).getByRole('button', { name: 'Show' });
    show.focus();
    await fireEvent.click(show);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Deny' })).toHaveFocus());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByRole('button', { name: 'Deny' })).toHaveFocus();
    request.remove();
  });
});
