import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENTS_ENDED_MS, notifyAgentEnded, notifyOs, notifyScheduleFailed, sayError } from './os-notify.js';
import { ANNOUNCED_MS, announcer } from '../stores/announcer.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

/** What was said, once main has answered. */
const said = async () => {
  await vi.advanceTimersByTimeAsync(0);
  return announcer.lines.map((l) => l.text);
};

describe('notifyOs, for a screen reader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockGroveBench.notify.mockReset().mockResolvedValue(true);
    announcer.lines = [];
    store.sessions = [
      { id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running' },
      { id: 'b', branch: 'feat-b', displayName: 'Fix the login', repoPath: '/repo', status: 'running' },
      { id: 'closed', branch: 'feat-c', repoPath: '/repo', status: 'stopped' },
    ];
    store.activeSessionId = 'a';
  });
  afterEach(() => {
    mockGroveBench.notify.mockReset().mockResolvedValue(false);
    vi.useRealTimers();
    announcer.lines = [];
    store.sessions = [];
    store.activeSessionId = null;
  });

  it('says what happened in another thread, by its name', async () => {
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    notifyOs('permission_request', 'b', 'The agent wants to run a command');
    expect(await said()).toEqual(['Fix the login: Agent finished a turn', 'Fix the login: The agent wants to run a command']);
  });

  it('leaves the open thread its own requests to say, and says the rest without its name', async () => {
    notifyOs('permission_request', 'a', 'The agent wants to run a command');
    notifyOs('turn_complete', 'a', 'Agent finished a turn');
    expect(await said()).toEqual(['Agent finished a turn']);
  });

  it('says nothing when main says not to: another window has the focus, or the kind is off', async () => {
    mockGroveBench.notify.mockResolvedValue(false);
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    expect(await said()).toEqual([]);
    expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);
  });

  it('says nothing of a closed thread, or of plan usage, whose toast is read out', async () => {
    notifyOs('permission_request', 'closed', 'The agent wants to run a command');
    notifyOs('plan_usage', 'b', 'Plan usage: 5-hour at 80%');
    expect(await said()).toEqual([]);
  });

  it("says an error in the open thread, and not the agent's end that follows it as well", async () => {
    sayError('a', 'The agent stopped before it finished.');
    notifyAgentEnded('a');
    await vi.advanceTimersByTimeAsync(AGENTS_ENDED_MS);
    expect(await said()).toEqual(['The agent stopped before it finished.']);
    // The notification, for when the window isn't in front, comes all the same.
    expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);
  });

  it("says the agent's end when no error came just before it, or other threads ended too", async () => {
    sayError('a', 'The message was not delivered');
    await vi.advanceTimersByTimeAsync(ANNOUNCED_MS);
    notifyAgentEnded('a');
    await vi.advanceTimersByTimeAsync(AGENTS_ENDED_MS);
    expect(await said()).toEqual(['The agent stopped before it finished']);
    announcer.lines = [];

    sayError('a', 'The agent crashed');
    notifyAgentEnded('a');
    notifyAgentEnded('b');
    await vi.advanceTimersByTimeAsync(AGENTS_ENDED_MS);
    expect(await said()).toEqual(['The agent crashed', 'The agent stopped before it finished, and so did 1 other thread']);
  });

  it("leaves an error in another thread to the line about that thread's turn", async () => {
    sayError('b', 'The agent crashed');
    notifyAgentEnded('b');
    await vi.advanceTimersByTimeAsync(AGENTS_ENDED_MS);
    expect(await said()).toEqual(['Fix the login: The agent stopped before it finished']);
  });

  it("says that a scheduled run started no thread, unless an error in the app does", async () => {
    notifyScheduleFailed('Scheduled skill "tidy"', "Didn't start a thread: 3 threads from it failed.");
    notifyScheduleFailed('Scheduled skill "other"', "Didn't start a thread: no agent.", { said: true });
    expect(await said()).toEqual(['Scheduled skill "tidy": Didn\'t start a thread: 3 threads from it failed.']);
  });

  it('says the same words twice as two lines, and drops each after a while', async () => {
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    expect(await said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ANNOUNCED_MS - 1);
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    expect(await said()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ANNOUNCED_MS);
    expect(await said()).toEqual([]);
  });
});
