import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { automationGate } from './automationGate.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { usageStore } from './usage.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';

describe('an automatic turn after a start', () => {
  beforeEach(() => {
    usageStore.reset();
    agentsStore.list = [];
    agentsStore.loaded = false;
    sessionStore.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'running', agentType: 'claude-code' }] as typeof sessionStore.sessions;
  });

  afterEach(() => {
    sessionStore.sessions = [];
  });

  it("waits until the agents and the account's saved figures are read, which may say it's over a limit", async () => {
    mockGroveBench.listAdapters.mockResolvedValueOnce([
      { id: 'claude-code', displayName: 'Claude Code', capabilities: { usage: true }, isDefault: true },
    ]);
    mockGroveBench.getCachedUsage.mockResolvedValueOnce({
      available: true, fetchedAt: Date.now(), windows: [{ id: 'five_hour', label: '5-hour', utilization: 0.95, resetsAt: Math.floor(Date.now() / 1000) + 3600 }],
    });
    expect(automationGate.checkTurn('s1')).toEqual({ open: false, reason: 'loading' });
    await automationGate.warm();
    expect(automationGate.checkTurn('s1')).toMatchObject({ open: false, reason: 'plan', percent: 95 });
  });

  it("holds a thread with no agent type by the default agent's limits", async () => {
    sessionStore.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo', status: 'running' }] as typeof sessionStore.sessions;
    mockGroveBench.listAdapters.mockResolvedValueOnce([
      { id: 'claude-code', displayName: 'Claude Code', capabilities: { usage: true }, isDefault: true },
    ]);
    mockGroveBench.getCachedUsage.mockResolvedValueOnce({
      available: true, fetchedAt: Date.now(), windows: [{ id: 'five_hour', label: '5-hour', utilization: 0.95, resetsAt: Math.floor(Date.now() / 1000) + 3600 }],
    });
    await automationGate.warm();
    expect(automationGate.checkTurn('s1')).toMatchObject({ open: false, reason: 'plan', percent: 95 });
  });
});
