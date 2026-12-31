import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyOs } from './os-notify.js';
import { ANNOUNCED_MS, announcer } from '../stores/announcer.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

const said = () => announcer.lines.map((l) => l.text);

describe('notifyOs, for a screen reader', () => {
  const settings = settingsStore.current;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    announcer.lines = [];
    store.sessions = [
      { id: 'a', branch: 'feat-a', repoPath: '/repo', status: 'running' },
      { id: 'b', branch: 'feat-b', displayName: 'Fix the login', repoPath: '/repo', status: 'running' },
      { id: 'closed', branch: 'feat-c', repoPath: '/repo', status: 'stopped' },
    ];
    store.activeSessionId = 'a';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    announcer.lines = [];
    settingsStore.current = settings;
    store.sessions = [];
    store.activeSessionId = null;
  });

  it('says what happened in another thread, by its name', () => {
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    notifyOs('permission_request', 'b', 'The agent wants to run a command');
    expect(said()).toEqual(['Fix the login: Agent finished a turn', 'Fix the login: The agent wants to run a command']);
  });

  it('leaves the open thread its own requests to say, and says the rest without its name', () => {
    notifyOs('permission_request', 'a', 'The agent wants to run a command');
    notifyOs('turn_complete', 'a', 'Agent finished a turn');
    expect(said()).toEqual(['Agent finished a turn']);
  });

  it('leaves it to the desktop notification while another window has the focus', () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    mockGroveBench.notify.mockClear();
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    expect(said()).toEqual([]);
    expect(mockGroveBench.notify).toHaveBeenCalledTimes(1);
  });

  it('says nothing of a kind turned off, a closed thread, or plan usage, whose toast is read out', () => {
    settingsStore.current = { ...settings, notifyOnTurnComplete: false };
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    notifyOs('permission_request', 'closed', 'The agent wants to run a command');
    notifyOs('plan_usage', 'b', 'Plan usage: 5-hour at 80%');
    expect(said()).toEqual([]);
  });

  it('says the same words twice as two lines, and drops each after a while', () => {
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    vi.advanceTimersByTime(ANNOUNCED_MS - 1);
    notifyOs('turn_complete', 'b', 'Agent finished a turn');
    expect(said()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(said()).toHaveLength(1);
    vi.advanceTimersByTime(ANNOUNCED_MS);
    expect(said()).toEqual([]);
  });
});
