import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgentSpriteState } from '../lib/agent-sprite.js';

const sprite: { states: Record<string, AgentSpriteState> } = vi.hoisted(() => ({ states: {} }));
vi.mock('../lib/session-sprite-state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/session-sprite-state.js')>();
  return { ...actual, sessionSpriteState: (s: { id: string }, ...rest: [boolean?]) => sprite.states[s.id] ?? actual.sessionSpriteState(s as never, ...rest) };
});
import { mockGroveBench } from '../__mocks__/setup.js';
import { automationGate } from './automationGate.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { usageStore } from './usage.svelte.js';
import { store as sessionStore } from './sessions.svelte.js';
import { messageStore } from './messages.svelte.js';

describe('the automation threads counted as running', () => {
  afterEach(() => {
    sessionStore.sessions = [];
    sprite.states = {};
    vi.restoreAllMocks();
  });

  it("counts one working or waiting on your answer, not one that failed or was cut off", () => {
    const ids = ['work', 'ask', 'failed', 'cut', 'idle'];
    sessionStore.sessions = ids.map((id) => ({ id, branch: 'b', repoPath: '/repo', status: 'running' as const }));
    sprite.states = { work: 'working', ask: 'permission', failed: 'error', cut: 'permission', idle: 'ready' };
    vi.spyOn(messageStore, 'needsInput').mockImplementation((id) => id === 'ask');
    expect(automationGate.running(new Set(ids))).toEqual(['work', 'ask']);
  });
});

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
