import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import WhatNext from './WhatNext.svelte';
import StatusBarBranch from './StatusBarBranch.svelte';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { threadActionsStore } from '../stores/threadActions.svelte.js';

const ID = 's1';
const reply = { kind: 'text', id: 't', text: 'All done' };
const shown = () => screen.queryByTestId('what-next');

beforeEach(() => {
  store.sessions = [{ id: ID, branch: 'feat', repoPath: '/repo', status: 'running' }] as never;
  store.activeSessionId = ID;
  messageStore.messagesBySession = { [ID]: [reply] } as never;
  gitStatusStore.statusBySession = { [ID]: { entries: [{ path: 'a.ts' }, { path: 'b.ts' }] } } as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  threadActionsStore.branchPopup = null;
  gitStatusStore.statusBySession = {};
  messageStore.setIsRunning(ID, false);
  messageStore.destroyAllSessions();
  store.sessions = [];
  store.activeSessionId = null;
});

/** The branch's next step, as the ship track gives it. */
function next(action: string, actionable = true) {
  vi.restoreAllMocks();
  vi.spyOn(prStore, 'branchShip').mockReturnValue({
    ...prStore.branchShip(ID),
    track: { steps: [], stage: { icon: 'branch', state: 'todo' }, summary: '', actionable, next: { step: 'push', headline: '2 commits not pushed', action, tone: 'act' } },
  } as never);
}

describe('WhatNext', () => {
  it('offers the changed files, until they are open', async () => {
    render(WhatNext, { sessionId: ID });
    await fireEvent.click(screen.getByRole('button', { name: 'Look at 2 changed files' }));
    expect(messageStore.getActiveTab(ID)).toBe('changes');
    expect(shown()).toBeNull();
  });

  it('is there only once the agent has finished, and not while it waits on you', () => {
    messageStore.setIsRunning(ID, true);
    render(WhatNext, { sessionId: ID });
    expect(shown()).toBeNull();
    messageStore.setIsRunning(ID, false);
    flushSync();
    expect(shown()).not.toBeNull();
    messageStore.messagesBySession = { [ID]: [reply, { kind: 'question', id: 'q1', requestId: 'r1', toolUseId: 'tu1', questions: [], resolved: false }] } as never;
    flushSync();
    expect(shown()).toBeNull();
  });

  it('is not there on a new thread', () => {
    messageStore.messagesBySession = { [ID]: [] };
    render(WhatNext, { sessionId: ID });
    expect(shown()).toBeNull();
  });

  it("offers the branch's next step, which opens its popup", async () => {
    next('push');
    render(WhatNext, { sessionId: ID });
    render(StatusBarBranch, { sessionId: ID });
    await fireEvent.click(screen.getByRole('button', { name: 'Push…' }));
    expect(await screen.findByTestId('branch-popup')).toBeInTheDocument();
    expect(threadActionsStore.branchPopup).toBeNull();
  });

  it.each([['auto-merge', false], ['tidy', true]] as const)('leaves out %s, which needs nothing from you or is what Done is for', (action, actionable) => {
    next(action, actionable);
    render(WhatNext, { sessionId: ID });
    expect(screen.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Look at 2 changed files']);
  });
});
