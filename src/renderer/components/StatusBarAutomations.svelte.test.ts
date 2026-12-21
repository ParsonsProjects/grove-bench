import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import StatusBarAutomations from './StatusBarAutomations.svelte';
import { settingsStore } from '../stores/settings.svelte.js';
import { schedulesStore } from '../stores/schedules.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { usageStore } from '../stores/usage.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import type { SkillSchedule } from '../../shared/skill-schedules.js';

const schedule = { id: 'sc', repoPath: '/repo', agentId: 'claude-code', skill: 'triage', note: '', start: 'new', permissionMode: '',
  timing: { kind: 'every', hours: 2 }, maxOpen: 1, paused: false, scheduledFrom: 0, checkedThrough: 0, sessionIds: ['t1'] } as SkillSchedule;

beforeEach(() => {
  settingsStore.current = { ...settingsStore.current, automationsPaused: false, maxAutomationThreads: 2, automationFiveHourPercent: 60, automationWeeklyPercent: 70 };
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Code', capabilities: { usage: true }, isDefault: true }] as typeof agentsStore.list;
  agentsStore.loaded = true;
  usageStore.reset();
});

afterEach(() => {
  cleanup();
  schedulesStore.list = [];
  store.sessions = [];
  messageStore.isRunning = {};
  settingsStore.current = { ...settingsStore.current, automationsPaused: false };
});

describe('StatusBarAutomations', () => {
  it('is left out with nothing automatic to hold', () => {
    render(StatusBarAutomations);
    expect(screen.queryByTestId('automations')).toBeNull();
  });

  it('counts the running automation threads against the cap, and lists them', async () => {
    schedulesStore.list = [schedule];
    store.sessions = [{ id: 't1', branch: 'b', repoPath: '/repo', status: 'running', displayName: 'Nightly triage', agentType: 'claude-code' }] as never;
    messageStore.isRunning = { t1: true };
    render(StatusBarAutomations);
    expect(screen.getByTestId('automations')).toHaveAccessibleName('Automatic work: 1 of 2 threads running');
    await fireEvent.click(screen.getByTestId('automations'));
    expect(screen.getByText('Nightly triage')).toBeInTheDocument();
  });

  it("shows each plan account's windows against their limits, marking one that holds work", async () => {
    schedulesStore.list = [schedule];
    usageStore.byProvider = { 'claude-code': { available: true, fetchedAt: Date.now(), windows: [
      { id: 'five_hour', label: '5-hour', utilization: 0.72, resetsAt: Math.floor(Date.now() / 1000) + 600 },
      { id: 'seven_day', label: 'Weekly', utilization: 0.2 },
    ] } };
    render(StatusBarAutomations);
    await fireEvent.click(screen.getByTestId('automations'));
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(screen.getByText(/Holding new work, until it resets/)).toBeInTheDocument();
    expect(screen.getAllByText(/Holding new work/)).toHaveLength(1);
  });

  it('pauses and resumes, saved at once', async () => {
    schedulesStore.list = [schedule];
    render(StatusBarAutomations);
    await fireEvent.click(screen.getByTestId('automations'));
    await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(mockGroveBench.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ automationsPaused: true }));
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByTestId('automations')).toHaveAccessibleName('Automatic work paused');
  });

  it('lists what waits to start, with why, and shows one in Follow-ups', async () => {
    store.repos = ['/repo'];
    schedulesStore.list = [{ ...schedule, trigger: { kind: 'githubLabel', label: 'agent-ready' }, sessionIds: [] }];
    followUpsStore.list = [{
      id: 'f1', repoPath: '/repo', title: 'Crash on save', details: '', createdAt: 5,
      source: { kind: 'github', key: 'acme/app#12', url: 'u', number: 12, author: 'o', labelledBy: 'm', automationId: 'sc' },
    }];
    schedulesStore.waiting = { sc: '1 thread from it is still open' };
    render(StatusBarAutomations);
    const item = screen.getByTestId('automations');
    expect(item).toHaveAccessibleName('Automatic work: 0 of 2 threads running, 1 waiting to start');
    await fireEvent.click(item);
    expect(screen.getByText('Waiting to start')).toBeInTheDocument();
    expect(screen.getByText(/: 1 thread from it is still open/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: '#12 Crash on save' }));
    expect(followUpsStore.drawerOpen).toBe(true);
    expect(followUpsStore.revealId).toBe('f1');
    followUpsStore.toggleDrawer(false);
    followUpsStore.list = [];
    schedulesStore.waiting = {};
    store.repos = [];
  });
});
